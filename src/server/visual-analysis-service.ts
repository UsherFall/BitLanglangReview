import { randomUUID } from 'node:crypto';
import { isMarketDataSource, type MarketDataSource } from '../domain/scan-scope';
import {
  buildVisualAnalysisObservationPool,
  isVisualAnalysisHeatLimit,
  summarizeVisualAnalysisRunStatus,
  type VisualAnalysisHeatLimit,
  type CreateVisualAnalysisRunInput,
  type VisualAnalysisHeatRow,
  type VisualAnalysisObservationItem,
  type VisualAnalysisRunStatus,
  type VisualAnalysisTimeframe,
  type VisualBaselineMapping,
  type VisualChartRenderInput,
  type VisualMarketAnalysisResult,
} from '../domain/visual-analysis';
import {
  PiVisualAgentRunner,
  safeVisualAgentError,
  VISUAL_AGENT_MAX_CHART_CALLS,
  VISUAL_AGENT_MAX_VIEWS,
  VISUAL_AGENT_DEFAULT_TIMEOUT_MS,
  VISUAL_AGENT_PROMPT_VERSION,
  type PersistedVisualChart,
  type VisualAgentModelIdentity,
  type VisualAgentRunInput,
  type VisualAgentRunResult,
  type VisualAgentSavedAnalysis,
  type VisualAgentUsage,
} from './pi-visual-agent';
import { visualBaselineMappings } from './visual-analysis-config';
import {
  VisualAnalysisActiveRunError,
  VisualAnalysisStore,
  type VisualAnalysisItemRecord,
  type VisualAnalysisRunRecord,
  type VisualAnalysisViewRecord,
} from './visual-analysis-store';
import type { RenderedVisualChart, VisualChartRenderer } from './visual-chart-renderer';
import type { VisualCandleWindowReader } from './visual-candle-window';

export const VISUAL_ANALYSIS_ITEM_CONCURRENCY: 5 = 5;
export const VISUAL_ANALYSIS_ITEM_TIMEOUT_MS = VISUAL_AGENT_DEFAULT_TIMEOUT_MS;
export const VISUAL_ANALYSIS_RUN_TIMEOUT_MS = 30 * 60_000;
export const VISUAL_ANALYSIS_MAX_HEAT_ITEMS = 20;
export const VISUAL_ANALYSIS_MAX_BASELINE_ITEMS = 3;

export type { CreateVisualAnalysisRunInput } from '../domain/visual-analysis';

export type VisualAnalysisServiceErrorCode =
  | 'invalid_input'
  | 'active_run_conflict'
  | 'model_config'
  | 'not_found'
  | 'closed';

export class VisualAnalysisServiceError extends Error {
  constructor(readonly code: VisualAnalysisServiceErrorCode, message: string) {
    super(message);
    this.name = 'VisualAnalysisServiceError';
  }
}

class VisualAnalysisBudgetError extends Error {
  constructor(readonly code: 'chart_call_budget' | 'view_budget', message: string) {
    super(message);
    this.name = 'VisualAnalysisBudgetError';
  }
}

class VisualAnalysisAbortError extends Error {
  constructor() {
    super('Visual-analysis execution was interrupted');
    this.name = 'VisualAnalysisAbortError';
  }
}

export type VisualAnalysisRunner = Pick<PiVisualAgentRunner, 'run'> & {
  preflight?: () => Promise<VisualAgentModelIdentity>;
};

export type VisualAnalysisServiceOptions = {
  store: VisualAnalysisStore;
  candleReader: Pick<VisualCandleWindowReader, 'read'>;
  renderer: Pick<VisualChartRenderer, 'render'> & Partial<Pick<VisualChartRenderer, 'dispose'>>;
  runner: VisualAnalysisRunner;
  itemTimeoutMs?: number;
  runTimeoutMs?: number;
  maxViewsPerItem?: number;
  maxChartCallsPerItem?: number;
  /** Tool-only replay seam; production defaults to the explicit same-source baselines. */
  baselineMappings?: (source: MarketDataSource) => VisualBaselineMapping[];
  now?: () => number;
};

type ActiveItemExecution = {
  itemId: string;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  timedOut: boolean;
};

type ActiveExecution = {
  runId: string;
  controller: AbortController;
  promise: Promise<void>;
  runTimer?: ReturnType<typeof setTimeout>;
  items: Map<string, ActiveItemExecution>;
  peakItemConcurrency: number;
  cancelRequested: boolean;
  timedOut: boolean;
};

/** Strict route/service boundary: preserve only the public HeatRow snapshot fields. */
export function validateCreateVisualAnalysisRunInput(value: unknown, now = Date.now()): CreateVisualAnalysisRunInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new VisualAnalysisServiceError('invalid_input', 'A JSON object is required');
  }
  const input = value as Record<string, unknown>;
  if (!isMarketDataSource(input.source)) {
    throw new VisualAnalysisServiceError('invalid_input', 'source must be binance, okx, or bitget');
  }
  const source = input.source;
  if (typeof input.anchor !== 'number' || !Number.isFinite(input.anchor) || input.anchor <= 0 || input.anchor > now) {
    throw new VisualAnalysisServiceError('invalid_input', 'anchor must be a positive epoch-ms value that is not in the future');
  }
  if (!isVisualAnalysisHeatLimit(input.heatLimit)) {
    throw new VisualAnalysisServiceError('invalid_input', 'heatLimit must be 5, 10, or 20');
  }
  if (!Array.isArray(input.heatRows) || input.heatRows.length > input.heatLimit) {
    throw new VisualAnalysisServiceError('invalid_input', `heatRows must contain at most ${input.heatLimit} rows`);
  }
  const heatRows = input.heatRows.map((row, index) => validateHeatRow(row, index, source));
  return { source, anchor: input.anchor, heatLimit: input.heatLimit, heatRows };
}

function validateHeatRow(value: unknown, index: number, source: MarketDataSource): VisualAnalysisHeatRow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new VisualAnalysisServiceError('invalid_input', `heatRows[${index}] must be an object`);
  }
  const row = value as Record<string, unknown>;
  if (typeof row.instrument !== 'string' || !row.instrument.trim() || row.instrument !== row.instrument.trim() || row.instrument.length > 200) {
    throw new VisualAnalysisServiceError('invalid_input', `heatRows[${index}].instrument must be a trimmed native instrument`);
  }
  if (row.source !== undefined && row.source !== source) {
    throw new VisualAnalysisServiceError('invalid_input', `heatRows[${index}] belongs to a different source`);
  }
  if (typeof row.changePct !== 'number' || !Number.isFinite(row.changePct)
    || typeof row.windowQuoteVolume !== 'number' || !Number.isFinite(row.windowQuoteVolume)
    || typeof row.isReviewCoin !== 'boolean') {
    throw new VisualAnalysisServiceError('invalid_input', `heatRows[${index}] has invalid heat metrics`);
  }
  const normalized: VisualAnalysisHeatRow = {
    instrument: row.instrument,
    changePct: row.changePct,
    windowQuoteVolume: row.windowQuoteVolume,
    isReviewCoin: row.isReviewCoin,
    source,
  };
  for (const key of ['quoteVolumeRatio20d', 'rangeRatio20d', 'activityScore', 'recent4hVolumeIntensity'] as const) {
    const metric = row[key];
    if (metric !== undefined && metric !== null && (typeof metric !== 'number' || !Number.isFinite(metric))) {
      throw new VisualAnalysisServiceError('invalid_input', `heatRows[${index}].${key} must be finite, null, or omitted`);
    }
    if (metric !== undefined) normalized[key] = metric as number | null;
  }
  return normalized;
}

export class VisualAnalysisRunService {
  private readonly store: VisualAnalysisStore;
  private readonly candleReader: VisualAnalysisServiceOptions['candleReader'];
  private readonly renderer: VisualAnalysisServiceOptions['renderer'];
  private readonly runner: VisualAnalysisRunner;
  private readonly itemTimeoutMs: number;
  private readonly runTimeoutMs: number;
  private readonly maxViewsPerItem: number;
  private readonly maxChartCallsPerItem: number;
  private readonly baselineMappings: (source: MarketDataSource) => VisualBaselineMapping[];
  private readonly now: () => number;
  private active?: ActiveExecution;
  private disposing = false;
  private disposal?: Promise<void>;
  private storeClosed = false;
  private readonly evidencePromises = new Set<Promise<void>>;

  constructor(options: VisualAnalysisServiceOptions) {
    this.store = options.store;
    this.candleReader = options.candleReader;
    this.renderer = options.renderer;
    this.runner = options.runner;
    this.itemTimeoutMs = options.itemTimeoutMs ?? VISUAL_ANALYSIS_ITEM_TIMEOUT_MS;
    this.runTimeoutMs = options.runTimeoutMs ?? VISUAL_ANALYSIS_RUN_TIMEOUT_MS;
    this.maxViewsPerItem = Math.min(options.maxViewsPerItem ?? VISUAL_AGENT_MAX_VIEWS, VISUAL_AGENT_MAX_VIEWS);
    this.maxChartCallsPerItem = Math.min(options.maxChartCallsPerItem ?? VISUAL_AGENT_MAX_CHART_CALLS, VISUAL_AGENT_MAX_CHART_CALLS);
    this.baselineMappings = options.baselineMappings ?? visualBaselineMappings;
    this.now = options.now ?? Date.now;
    for (const budget of [this.itemTimeoutMs, this.runTimeoutMs, this.maxViewsPerItem, this.maxChartCallsPerItem]) {
      if (!Number.isFinite(budget) || budget <= 0) throw new Error('Visual-analysis budgets must be positive finite values');
    }
  }

  async createRun(value: CreateVisualAnalysisRunInput): Promise<VisualAnalysisRunSnapshot> {
    if (this.disposing) throw new VisualAnalysisServiceError('closed', 'Visual-analysis service is shutting down');
    if (this.active || this.store.getActiveRun()) throw new VisualAnalysisActiveRunError();
    const input = validateCreateVisualAnalysisRunInput(value, this.now());
    const items = buildVisualAnalysisObservationPool({
      ...input,
      baselineMappings: this.baselineMappings(input.source),
    });
    if (items.length > VISUAL_ANALYSIS_MAX_HEAT_ITEMS + VISUAL_ANALYSIS_MAX_BASELINE_ITEMS) {
      throw new VisualAnalysisServiceError('invalid_input', 'The visual-analysis observation pool exceeds 20 heat + 3 baseline items');
    }

    let model: VisualAgentModelIdentity | undefined;
    if (this.runner.preflight) {
      try {
        model = await this.runner.preflight();
      } catch (error) {
        throw new VisualAnalysisServiceError('model_config', safeVisualAgentError(error));
      }
    }
    const runId = randomUUID();
    const run = this.store.createRun({
      id: runId,
      source: input.source,
      anchor: input.anchor,
      heatLimit: input.heatLimit,
      items,
      model,
      promptVersion: model?.promptVersion ?? VISUAL_AGENT_PROMPT_VERSION,
    });
    const execution: ActiveExecution = {
      runId,
      controller: new AbortController(),
      promise: Promise.resolve(),
      items: new Map(),
      peakItemConcurrency: 0,
      cancelRequested: false,
      timedOut: false,
    };
    this.active = execution;
    execution.promise = Promise.resolve()
      .then(() => this.executeRun(execution))
      .catch((error) => this.bestEffortUnexpectedFailure(runId, error))
      .finally(() => {
        if (this.active === execution) this.active = undefined;
      });
    // The promise owns all errors; creation deliberately returns 202 before model work.
    void execution.promise;
    return this.getRunSnapshot(runId)!;
  }

  getRunSnapshot(runId: string): VisualAnalysisRunSnapshot | null {
    const run = this.store.getRun(runId);
    if (!run) return null;
    const items = this.store.listItems(runId);
    const views = this.store.listViews(runId);
    const current = items.find((item) => item.status === 'running');
    const runningItems = items.filter((item) => item.status === 'running');
    const terminal = new Set(['completed', 'failed', 'unavailable', 'cancelled']);
    // Durable PNGs may include a cancelled render that never reached the model.
    // The public "seen" count follows successful Agent view ownership instead.
    const viewsUsed = new Set(items.flatMap((item) => item.viewsUsed));
    const progress = {
      total: items.length,
      completed: items.filter((item) => item.status === 'completed').length,
      failed: items.filter((item) => item.status === 'failed').length,
      unavailable: items.filter((item) => item.status === 'unavailable').length,
      cancelled: items.filter((item) => item.status === 'cancelled').length,
      pending: items.filter((item) => item.status === 'pending').length,
      running: items.filter((item) => item.status === 'running').length,
      finished: items.filter((item) => terminal.has(item.status)).length,
      views: views.filter((view) => viewsUsed.has(view.id)).length,
      currentItemId: current?.id,
      currentInstrument: current?.instrument ?? undefined,
      activeItems: runningItems.map((item) => ({ itemId: item.id, instrument: item.instrument })),
      itemConcurrencyLimit: VISUAL_ANALYSIS_ITEM_CONCURRENCY,
    };
    return {
      run: publicRun(run),
      items: items.map(publicItem),
      views: views.map(publicView),
      progress,
    };
  }

  cancelRun(runId: string): VisualAnalysisRunSnapshot | null {
    const run = this.store.getRun(runId);
    if (!run) return null;
    if (!['queued', 'running'].includes(run.status)) return this.getRunSnapshot(runId);
    const execution = this.active;
    if (execution?.runId === runId) {
      execution.cancelRequested = true;
      execution.controller.abort(new Error('Visual-analysis run was cancelled'));
      abortActiveItems(execution, new Error('Visual-analysis run was cancelled'));
      for (const item of this.store.listItems(runId)) {
        if (item.status === 'pending') this.finishPendingAsCancelled(item, 'cancelled', 'Cancelled before the item started');
      }
      this.store.appendEvent({ runId, type: 'run_cancel_requested' });
      return this.getRunSnapshot(runId);
    }

    // A persisted active row without an in-process executor is stale (for example,
    // after a restart). Do not leave it blocking every future run forever.
    for (const item of this.store.listItems(runId)) {
      if (['pending', 'running'].includes(item.status)) this.finishPendingAsCancelled(item, 'cancelled', 'Cancelled without an active executor');
    }
    this.store.updateRun(runId, { status: 'cancelled', error: 'Cancelled by user', finishedAt: new Date().toISOString() });
    this.store.appendEvent({ runId, type: 'run_finished', payload: { status: 'cancelled' } });
    return this.getRunSnapshot(runId);
  }

  readImage(viewId: string): { view: VisualAnalysisViewRecord; png: Buffer } | null {
    return this.store.readViewImage(viewId);
  }

  async waitForIdle(): Promise<void> {
    const active = this.active;
    if (active) await active.promise;
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposing = true;
    this.disposal = (async () => {
      const active = this.active;
      if (active) {
        this.cancelRun(active.runId);
        await active.promise;
      }
      await this.drainEvidence();
      await this.renderer.dispose?.();
      this.storeClosed = true;
      this.store.close();
    })();
    return this.disposal;
  }

  private async executeRun(execution: ActiveExecution): Promise<void> {
    const { runId } = execution;
    this.store.updateRun(runId, { status: 'running', startedAt: new Date().toISOString() });
    this.store.appendEvent({
      runId,
      type: 'run_started',
      payload: { itemConcurrencyLimit: VISUAL_ANALYSIS_ITEM_CONCURRENCY },
    });
    execution.runTimer = setTimeout(() => {
      execution.timedOut = true;
      const reason = new Error('Visual-analysis run exceeded its 30 minute budget');
      execution.controller.abort(reason);
      abortActiveItems(execution, reason);
    }, this.runTimeoutMs);

    try {
      const queue = this.store.listItems(runId).filter((item) => item.status === 'pending');
      let nextIndex = 0;
      const worker = async (): Promise<void> => {
        while (!execution.controller.signal.aborted) {
          // Synchronous claim before the first await: workers cannot take one item twice.
          const index = nextIndex++;
          if (index >= queue.length) return;
          await this.processItem(execution, queue[index]);
        }
      };
      const workers = Array.from(
        { length: Math.min(VISUAL_ANALYSIS_ITEM_CONCURRENCY, queue.length) },
        () => worker(),
      );
      await Promise.allSettled(workers);
    } finally {
      if (execution.runTimer) clearTimeout(execution.runTimer);
      try {
        // Every worker has settled, including its own tracked evidence writes.
        this.finalizeRun(execution);
      } finally {
        try {
          // The shared lazy browser is always the last run resource to be released.
          await this.renderer.dispose?.();
        } catch (error) {
          this.store.appendEvent({ runId, type: 'renderer_cleanup_error', payload: { error: safeVisualAgentError(error) } });
        }
      }
    }
  }

  private async processItem(execution: ActiveExecution, item: VisualAnalysisItemRecord): Promise<void> {
    if (!item.instrument) {
      this.store.updateItem(item.id, {
        status: 'unavailable', errorCode: 'unavailable', error: item.unavailableReason ?? 'No explicit same-source instrument mapping',
        finishedAt: new Date().toISOString(),
      });
      return;
    }
    const run = this.store.getRun(execution.runId)!;
    const itemController = new AbortController();
    const itemExecution: ActiveItemExecution = {
      itemId: item.id,
      controller: itemController,
      timedOut: false,
    };
    execution.items.set(item.id, itemExecution);
    execution.peakItemConcurrency = Math.max(execution.peakItemConcurrency, execution.items.size);
    const abortFromRun = () => itemController.abort(execution.controller.signal.reason);
    if (execution.controller.signal.aborted) abortFromRun();
    else execution.controller.signal.addEventListener('abort', abortFromRun, { once: true });
    itemExecution.timer = setTimeout(() => {
      itemExecution.timedOut = true;
      itemController.abort(new Error(`Visual-analysis item exceeded its ${this.itemTimeoutMs}ms budget`));
    }, this.itemTimeoutMs);
    this.store.updateItem(item.id, { status: 'running', startedAt: new Date().toISOString() });
    this.store.appendEvent({
      runId: run.id,
      itemId: item.id,
      type: 'item_started',
      payload: {
        instrument: item.instrument,
        activeItemCount: execution.items.size,
        itemConcurrencyLimit: VISUAL_ANALYSIS_ITEM_CONCURRENCY,
      },
    });

    let chartCalls = 0;
    let evidence: Promise<void> | undefined;
    const pendingOperations = new Set<Promise<unknown>>();
    const trackOperation = <T>(operation: Promise<T>): Promise<T> => {
      pendingOperations.add(operation);
      void operation.then(
        () => { pendingOperations.delete(operation); },
        () => { pendingOperations.delete(operation); },
      );
      return raceWithAbort(operation, itemController.signal);
    };
    const assertActive = () => {
      if (this.active !== execution || execution.items.get(item.id)?.controller !== itemController || itemController.signal.aborted) {
        throw new VisualAnalysisAbortError();
      }
    };
    const cachedView = (timeframe: VisualAnalysisTimeframe, bars: number) => this.store.findView({
      runId: run.id, itemId: item.id, timeframe, bars, anchor: run.anchor,
    });
    const renderChart = async (request: Parameters<VisualAgentRunInput['renderChart']>[0]): Promise<PersistedVisualChart> => {
      assertActive();
      if (request.source !== item.source || request.instrument !== item.instrument || request.anchor !== run.anchor) {
        throw new Error('Chart request escaped its bound run/item identity');
      }
      chartCalls += 1;
      if (chartCalls > this.maxChartCallsPerItem) {
        throw new VisualAnalysisBudgetError('chart_call_budget', `Chart call budget ${this.maxChartCallsPerItem} reached; save with the evidence already returned`);
      }
      const cached = cachedView(request.timeframe, request.bars);
      if (cached) {
        const persisted = this.store.readViewImage(cached.id);
        if (!persisted) throw new Error('Cached visual-analysis view disappeared');
        return persistedChart(persisted.view, persisted.png);
      }
      if (this.store.listViews(run.id, item.id).length >= this.maxViewsPerItem) {
        throw new VisualAnalysisBudgetError('view_budget', `Effective view budget ${this.maxViewsPerItem} reached; save with the evidence already returned`);
      }

      const window = await trackOperation(this.candleReader.read({
        source: item.source,
        instrument: item.instrument!,
        timeframe: request.timeframe,
        bars: request.bars,
        anchor: run.anchor,
      }));
      assertActive();
      const renderInput: VisualChartRenderInput = {
        viewId: request.viewId,
        source: item.source,
        instrument: item.instrument!,
        timeframe: request.timeframe,
        requestedBars: request.bars,
        analysisAnchor: run.anchor,
        candles: window.candles,
        warning: window.warning,
      };
      const chart = await trackOperation(this.renderer.render(renderInput));
      assertActive();
      const view = this.store.persistView({ runId: run.id, itemId: item.id, viewId: request.viewId, chart });
      this.store.appendEvent({
        runId: run.id, itemId: item.id, type: 'view_persisted',
        payload: { viewId: view.id, timeframe: view.timeframe, bars: view.requestedBars, sha256: view.sha256 },
      });
      // This return happens only after both the PNG and its durable row exist.
      return persistedChart(view, chart.png);
    };
    const saveAnalysis = async (saved: VisualAgentSavedAnalysis) => {
      assertActive();
      this.store.updateItem(item.id, { analysis: saved.analysis, viewsUsed: saved.viewsUsed });
      this.store.appendEvent({ runId: run.id, itemId: item.id, type: 'analysis_save_requested', payload: saved });
    };

    try {
      if (itemController.signal.aborted) throw new VisualAnalysisAbortError();
      if (item.origins.includes('baseline') && !item.origins.includes('heat')) {
        try {
          await trackOperation(this.candleReader.read({
            source: item.source, instrument: item.instrument, timeframe: '1D', bars: 1, anchor: run.anchor,
          }));
          assertActive();
        } catch (error) {
          if (itemController.signal.aborted) throw error;
          const reason = `Baseline asset unavailable on ${item.source}: ${safeVisualAgentError(error)}`;
          this.store.updateItem(item.id, {
            status: 'unavailable', errorCode: 'unavailable', error: reason, finishedAt: new Date().toISOString(),
          });
          this.store.appendEvent({
            runId: run.id,
            itemId: item.id,
            type: 'item_finished',
            payload: {
              status: 'unavailable',
              error: reason,
              activeItemCount: Math.max(0, execution.items.size - 1),
              itemConcurrencyLimit: VISUAL_ANALYSIS_ITEM_CONCURRENCY,
            },
          });
          return;
        }
      }

      const runnerPromise = Promise.resolve().then(() => this.runner.run({
        source: item.source,
        instrument: item.instrument!,
        anchor: run.anchor,
        asset: item.asset ?? undefined,
        signal: itemController.signal,
        timeoutMs: this.itemTimeoutMs,
        renderChart,
        hasCachedChart: ({ timeframe, bars }) => cachedView(timeframe, bars) !== null,
        saveAnalysis,
      }));
      // Preserve raw text/tool events even when the outer budget race wins on
      // cancellation. Late evidence updates only this old run/item, never a new one.
      evidence = this.trackAgentEvidence(run.id, item.id, runnerPromise);
      const result = await raceWithAbort(runnerPromise, itemController.signal);
      await evidence;

      if (execution.cancelRequested || result.status === 'cancelled') {
        this.finishItem(item.id, 'cancelled', 'cancelled', 'Item cancelled; completed views and text remain available');
      } else if (execution.timedOut) {
        this.finishItem(item.id, 'failed', 'run_timeout', 'Run timeout reached before this item completed');
      } else if (itemExecution.timedOut || result.status === 'timeout') {
        this.finishItem(item.id, 'failed', 'item_timeout', `Item exceeded its ${this.itemTimeoutMs}ms timeout`);
      } else if (result.status === 'completed' && result.saved) {
        if (result.saved.viewsUsed.length === 0) {
          this.finishItem(item.id, 'failed', 'no_visual_evidence', 'Agent saved without any successfully observed chart; no market regime was inferred');
        } else {
          this.store.updateItem(item.id, {
            status: 'completed', analysis: result.saved.analysis, viewsUsed: result.saved.viewsUsed,
            finishedAt: new Date().toISOString(),
          });
          this.store.appendEvent({
            runId: run.id,
            itemId: item.id,
            type: 'item_finished',
            payload: {
              status: 'completed',
              views: result.saved.viewsUsed,
              activeItemCount: Math.max(0, execution.items.size - 1),
              itemConcurrencyLimit: VISUAL_ANALYSIS_ITEM_CONCURRENCY,
            },
          });
        }
      } else {
        this.finishItem(item.id, 'failed', result.error?.code ?? 'agent_error', result.error?.message ?? 'Agent failed without a structured result');
      }
    } catch (error) {
      if (execution.cancelRequested) {
        this.finishItem(item.id, 'cancelled', 'cancelled', 'Item cancelled; no new item will start');
      } else if (execution.timedOut) {
        this.finishItem(item.id, 'failed', 'run_timeout', 'Run timeout interrupted this item');
      } else if (itemExecution.timedOut) {
        this.finishItem(item.id, 'failed', 'item_timeout', `Item exceeded its ${this.itemTimeoutMs}ms timeout`);
      } else if (error instanceof VisualAnalysisBudgetError) {
        this.finishItem(item.id, 'failed', error.code, error.message);
      } else {
        this.finishItem(item.id, 'failed', 'agent_error', safeVisualAgentError(error));
      }
    } finally {
      if (itemExecution.timer) clearTimeout(itemExecution.timer);
      execution.controller.signal.removeEventListener('abort', abortFromRun);
      // A worker is not finished until its evidence and any abort-detached
      // CandleReader/Renderer operations have settled. In particular, the
      // Renderer promise resolves only after its Page finally/close completes.
      try {
        if (evidence) await evidence;
      } finally {
        try {
          await Promise.allSettled([...pendingOperations]);
        } finally {
          execution.items.delete(item.id);
        }
      }
    }
  }

  private trackAgentEvidence(runId: string, itemId: string, runner: Promise<VisualAgentRunResult>): Promise<void> {
    let tracked: Promise<void>;
    tracked = runner.then((result) => {
      if (!this.storeClosed) this.persistAgentEvidence(runId, itemId, result);
    }).catch((error) => {
      if (!this.storeClosed) {
        this.store.appendEvent({ runId, itemId, type: 'agent_runner_error', payload: { error: safeVisualAgentError(error) } });
      }
    }).finally(() => {
      this.evidencePromises.delete(tracked);
    });
    this.evidencePromises.add(tracked);
    return tracked;
  }

  private async drainEvidence(): Promise<void> {
    const pending = [...this.evidencePromises];
    if (pending.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, 1_000); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private persistAgentEvidence(runId: string, itemId: string, result: VisualAgentRunResult): void {
    this.store.appendEvent({
      runId,
      itemId,
      type: 'agent_session',
      payload: {
        status: result.status,
        error: result.error,
        requestedModel: result.requestedModel,
        model: result.model,
        modelFallbackMessage: result.modelFallbackMessage,
        promptVersion: result.promptVersion,
        timing: result.timing,
        metrics: result.metrics,
        activeTools: result.activeTools,
        callableTools: result.callableTools,
        registeredTools: result.registeredTools,
        resources: result.resources,
      },
    });
    this.store.updateItem(itemId, {
      rawText: result.assistantMessages,
      endPayload: result.endPayload,
      model: result.model,
      promptVersion: result.promptVersion,
      usage: result.usage,
      analysis: result.saved?.analysis,
      // A failed/timed-out Agent can still have successfully received PNGs.
      // Runner views are validated successful ImageContent calls; unlike the
      // durable view table, they exclude renders that never reached the model.
      viewsUsed: result.saved?.viewsUsed ?? [...new Set(result.views.map((view) => view.viewId))],
    });
    for (const event of result.toolEvents) {
      this.store.appendEvent({ runId, itemId, type: 'agent_tool', payload: event });
    }
    if (result.model || result.promptVersion) {
      const run = this.store.getRun(runId);
      this.store.updateRun(runId, {
        model: result.model,
        promptVersion: result.promptVersion,
        usage: run && !['queued', 'running'].includes(run.status)
          ? aggregateUsage(this.store.listItems(runId).map((item) => item.usage))
          : undefined,
      });
    }
  }

  private finishItem(itemId: string, status: 'failed' | 'cancelled', errorCode: string, error: string): void {
    this.store.updateItem(itemId, { status, errorCode, error, finishedAt: new Date().toISOString() });
    const item = this.store.getItem(itemId);
    if (item) {
      const execution = this.active?.runId === item.runId ? this.active : undefined;
      this.store.appendEvent({
        runId: item.runId,
        itemId,
        type: 'item_finished',
        payload: {
          status,
          errorCode,
          error,
          ...(execution ? {
            activeItemCount: Math.max(0, execution.items.size - (execution.items.has(itemId) ? 1 : 0)),
            itemConcurrencyLimit: VISUAL_ANALYSIS_ITEM_CONCURRENCY,
          } : {}),
        },
      });
    }
  }

  private finishPendingAsCancelled(item: VisualAnalysisItemRecord, errorCode: string, error: string): void {
    this.store.updateItem(item.id, { status: 'cancelled', errorCode, error, finishedAt: new Date().toISOString() });
    const execution = this.active?.runId === item.runId ? this.active : undefined;
    this.store.appendEvent({
      runId: item.runId,
      itemId: item.id,
      type: 'item_finished',
      payload: {
        status: 'cancelled',
        errorCode,
        ...(execution ? {
          activeItemCount: execution.items.size,
          itemConcurrencyLimit: VISUAL_ANALYSIS_ITEM_CONCURRENCY,
        } : {}),
      },
    });
  }

  private finalizeRun(execution: ActiveExecution): void {
    const { runId } = execution;
    let items = this.store.listItems(runId);
    if (execution.cancelRequested) {
      for (const item of items) {
        if (['pending', 'running'].includes(item.status)) this.finishPendingAsCancelled(item, 'cancelled', 'Run cancelled before this item completed');
      }
    } else if (execution.timedOut) {
      for (const item of items) {
        if (item.status === 'running') this.finishItem(item.id, 'failed', 'run_timeout', 'Run timeout interrupted this item');
        if (item.status === 'pending') this.finishPendingAsCancelled(item, 'run_timeout', 'Run timeout reached before this item started');
      }
    } else {
      for (const item of items) {
        if (['pending', 'running'].includes(item.status)) this.finishItem(item.id, 'failed', 'not_processed', 'Item did not produce a completed analysis');
      }
    }
    items = this.store.listItems(runId);
    const status: VisualAnalysisRunStatus = summarizeVisualAnalysisRunStatus(items, execution.cancelRequested);
    const usage = aggregateUsage(items.map((item) => item.usage));
    const rendererVersions = [...new Set(this.store.listViews(runId).map((view) => view.rendererVersion))];
    this.store.updateRun(runId, {
      status,
      usage,
      rendererVersions,
      error: execution.cancelRequested
        ? 'Cancelled by user'
        : execution.timedOut ? `Run exceeded its ${this.runTimeoutMs}ms timeout` : undefined,
      finishedAt: new Date().toISOString(),
    });
    this.store.appendEvent({
      runId,
      type: 'run_finished',
      payload: {
        status,
        completed: items.filter((item) => item.status === 'completed').length,
        failed: items.filter((item) => item.status === 'failed').length,
        unavailable: items.filter((item) => item.status === 'unavailable').length,
        cancelled: items.filter((item) => item.status === 'cancelled').length,
        peakItemConcurrency: execution.peakItemConcurrency,
        itemConcurrencyLimit: VISUAL_ANALYSIS_ITEM_CONCURRENCY,
        usage,
      },
    });
  }

  private bestEffortUnexpectedFailure(runId: string, error: unknown): void {
    try {
      for (const item of this.store.listItems(runId)) {
        if (['pending', 'running'].includes(item.status)) this.finishItem(item.id, 'failed', 'service_error', safeVisualAgentError(error));
      }
      const items = this.store.listItems(runId);
      this.store.updateRun(runId, {
        status: summarizeVisualAnalysisRunStatus(items),
        error: safeVisualAgentError(error),
        finishedAt: new Date().toISOString(),
      });
      this.store.appendEvent({ runId, type: 'run_service_error', payload: { error: safeVisualAgentError(error) } });
    } catch {
      // The original persistence/executor failure is not silently presented as success.
    }
  }
}

export type VisualAnalysisRunSnapshot = {
  run: Omit<VisualAnalysisRunRecord, 'observationPool'> & { observationPool: VisualAnalysisObservationItem[] };
  items: Array<Omit<VisualAnalysisItemRecord, 'rawText' | 'endPayload'>>;
  views: Array<Omit<VisualAnalysisViewRecord, 'imagePath'> & { imageUrl: string }>;
  progress: {
    total: number;
    completed: number;
    failed: number;
    unavailable: number;
    cancelled: number;
    pending: number;
    running: number;
    finished: number;
    views: number;
    currentItemId?: string;
    currentInstrument?: string;
    activeItems: Array<{ itemId: string; instrument: string | null }>;
    itemConcurrencyLimit: typeof VISUAL_ANALYSIS_ITEM_CONCURRENCY;
  };
};

function publicRun(run: VisualAnalysisRunRecord): VisualAnalysisRunSnapshot['run'] {
  return { ...run, observationPool: run.observationPool.map((item) => ({ ...item, origins: [...item.origins] })) };
}

function publicItem(item: VisualAnalysisItemRecord): VisualAnalysisRunSnapshot['items'][number] {
  const { rawText: _rawText, endPayload: _endPayload, ...visible } = item;
  return visible;
}

function publicView(view: VisualAnalysisViewRecord): VisualAnalysisRunSnapshot['views'][number] {
  const { imagePath: _imagePath, ...visible } = view;
  return { ...visible, imageUrl: `/api/visual-analysis/image?id=${encodeURIComponent(view.id)}` };
}

function persistedChart(view: VisualAnalysisViewRecord, png: Buffer): PersistedVisualChart {
  const chart: RenderedVisualChart = {
    png,
    sha256: view.sha256,
    width: view.width,
    height: view.height,
    rendererVersion: view.rendererVersion,
    metadata: {
      viewId: view.id,
      source: view.source,
      instrument: view.instrument,
      timeframe: view.timeframe,
      requestedBars: view.requestedBars,
      actualBars: view.actualBars,
      analysisAnchor: view.analysisAnchor,
      firstTimestamp: view.firstTimestamp,
      lastTimestamp: view.lastTimestamp,
      warning: view.warning,
      rendererVersion: view.rendererVersion,
    },
  };
  return { chart, imageRef: view.imagePath };
}

function abortActiveItems(execution: ActiveExecution, reason: unknown): void {
  for (const item of execution.items.values()) item.controller.abort(reason);
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new VisualAnalysisAbortError();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new VisualAnalysisAbortError());
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) reject(new VisualAnalysisAbortError());
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

function aggregateUsage(usages: Array<VisualAgentUsage | undefined>): VisualAgentUsage | undefined {
  const present = usages.filter((usage): usage is VisualAgentUsage => Boolean(usage));
  if (present.length === 0) return undefined;
  const total = JSON.parse(JSON.stringify(present[0])) as VisualAgentUsage;
  for (const usage of present.slice(1)) {
    total.input += usage.input;
    total.output += usage.output;
    total.cacheRead += usage.cacheRead;
    total.cacheWrite += usage.cacheWrite;
    total.totalTokens += usage.totalTokens;
    if (total.reasoning !== undefined || usage.reasoning !== undefined) total.reasoning = (total.reasoning ?? 0) + (usage.reasoning ?? 0);
    if (total.cacheWrite1h !== undefined || usage.cacheWrite1h !== undefined) total.cacheWrite1h = (total.cacheWrite1h ?? 0) + (usage.cacheWrite1h ?? 0);
    if (total.imageOutput !== undefined || usage.imageOutput !== undefined) total.imageOutput = (total.imageOutput ?? 0) + (usage.imageOutput ?? 0);
    total.cost.input += usage.cost.input;
    total.cost.output += usage.cost.output;
    total.cost.cacheRead += usage.cost.cacheRead;
    total.cost.cacheWrite += usage.cost.cacheWrite;
    total.cost.total += usage.cost.total;
    total.cost.totalFromProvider = total.cost.totalFromProvider === true && usage.cost.totalFromProvider === true;
  }
  return total;
}
