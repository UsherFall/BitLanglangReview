import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import type { Candlestick } from '../src/domain/candlestick';
import { isMarketDataSource, type MarketDataSource } from '../src/domain/scan-scope';
import {
  isVisualAnalysisTimeframe,
  VISUAL_ANALYSIS_TIMEFRAMES,
  type VisualAnalysisHeatRow,
  type VisualAnalysisTimeframe,
} from '../src/domain/visual-analysis';
import { CandlestickStore } from '../src/server/candlestick-store';
import type { CandleRequest, CandleSource } from '../src/server/market-data';
import {
  PiVisualAgentRunner,
  safeEvidenceValue,
  safeVisualAgentError,
  type VisualAgentRunMetrics,
  type VisualAgentModelIdentity,
  type VisualAgentTiming,
  type VisualAgentUsage,
} from '../src/server/pi-visual-agent';
import {
  VisualAnalysisRunService,
  VISUAL_ANALYSIS_ITEM_CONCURRENCY,
  type VisualAnalysisRunSnapshot,
} from '../src/server/visual-analysis-service';
import {
  VisualAnalysisStore,
  type VisualAnalysisEventRecord,
} from '../src/server/visual-analysis-store';
import { VisualCandleWindowReader } from '../src/server/visual-candle-window';
import { VisualChartRenderer, visualPngDimensions } from '../src/server/visual-chart-renderer';

export const VISUAL_ANALYSIS_REPLAY_INSTRUMENTS = ['SANTOSUSDT', 'WOOUSDT', 'DYMUSDT', 'JOEUSDT'] as const;

type ReplayEnvironment = NodeJS.ProcessEnv;

type SourceRunRow = {
  id: string;
  source: string;
  anchor: number;
};

type SourceItemRow = {
  id: string;
  instrument: string;
  position: number;
  status: string;
  heat_row_json: string | null;
};

type SourceViewRow = {
  id: string;
  run_id: string;
  item_id: string;
  source: string;
  instrument: string;
  timeframe: string;
  requested_bars: number;
  actual_bars: number;
  analysis_anchor: number;
  first_timestamp: number;
  last_timestamp: number;
  warning: 'insufficient_history' | null;
  image_path: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  renderer_version: string;
};

type SourceCandleRow = {
  instrument: string;
  timeframe: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type ReplaySourceView = Omit<SourceViewRow, 'source' | 'timeframe' | 'image_path'> & {
  source: MarketDataSource;
  timeframe: VisualAnalysisTimeframe;
  png: Buffer;
};

export type VisualReplayCorpus = {
  db: Database.Database;
  sourceRunId: string;
  source: MarketDataSource;
  anchor: number;
  heatRows: VisualAnalysisHeatRow[];
  candles: ReadonlyMap<string, readonly Candlestick[]>;
  sourceViews: ReplaySourceView[];
  close: () => void;
};

export type VisualReplayOptions = {
  sourceDb: string;
  sourceRunId: string;
  outputDir: string;
  sourceImageRoot: string;
};

export function visualReplayOptionsFromEnv(env: ReplayEnvironment = process.env): VisualReplayOptions {
  const sourceDb = requiredEnv(env, 'VISUAL_ANALYSIS_REPLAY_SOURCE_DB');
  const sourceRunId = requiredEnv(env, 'VISUAL_ANALYSIS_REPLAY_SOURCE_RUN_ID');
  const outputDir = requiredEnv(env, 'VISUAL_ANALYSIS_REPLAY_OUTPUT_DIR');
  const resolvedSourceDb = path.resolve(sourceDb);
  return {
    sourceDb: resolvedSourceDb,
    sourceRunId,
    outputDir: path.resolve(outputDir),
    sourceImageRoot: path.resolve(env.VISUAL_ANALYSIS_REPLAY_SOURCE_IMAGE_ROOT ?? path.join(path.dirname(resolvedSourceDb), 'visual-analysis')),
  };
}

function requiredEnv(env: ReplayEnvironment, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`${key} is required`);
  return value;
}

/** Open the old run read-only and freeze exactly the four named items, their PNG bytes, and cached candles. */
export function loadVisualReplayCorpus(options: VisualReplayOptions): VisualReplayCorpus {
  const db = new Database(options.sourceDb, { readonly: true, fileMustExist: true });
  try {
    const run = db.prepare('select id, source, anchor from visual_analysis_runs where id = ?').get(options.sourceRunId) as SourceRunRow | undefined;
    const source = run?.source;
    if (!run || !isMarketDataSource(source) || !Number.isFinite(run.anchor) || run.anchor <= 0) {
      throw new Error('Replay source run is missing or has an invalid identity');
    }
    const placeholders = VISUAL_ANALYSIS_REPLAY_INSTRUMENTS.map(() => '?').join(', ');
    const rows = db.prepare(`
      select id, instrument, position, status, heat_row_json from visual_analysis_items
      where run_id = ? and instrument in (${placeholders}) order by position
    `).all(options.sourceRunId, ...VISUAL_ANALYSIS_REPLAY_INSTRUMENTS) as SourceItemRow[];
    const byInstrument = new Map(rows.map((row) => [row.instrument, row]));
    if (rows.length !== VISUAL_ANALYSIS_REPLAY_INSTRUMENTS.length || byInstrument.size !== rows.length) {
      throw new Error('Replay source must contain exactly one item for SANTOSUSDT, WOOUSDT, DYMUSDT, and JOEUSDT');
    }
    const heatRows = VISUAL_ANALYSIS_REPLAY_INSTRUMENTS.map((instrument) => {
      const item = byInstrument.get(instrument)!;
      if (item.status !== 'completed') throw new Error(`Replay source item is not completed: ${instrument}`);
      return parseSourceHeatRow(item, source);
    });

    const sourceViews: ReplaySourceView[] = [];
    for (const instrument of VISUAL_ANALYSIS_REPLAY_INSTRUMENTS) {
      const item = byInstrument.get(instrument)!;
      const views = db.prepare('select * from visual_analysis_views where run_id = ? and item_id = ? order by created_at, id')
        .all(options.sourceRunId, item.id) as SourceViewRow[];
      if (views.length === 0) throw new Error(`Replay source item has no archived views: ${instrument}`);
      for (const view of views) sourceViews.push(readSourceView(options.sourceImageRoot, view, run, item));
    }

    const candles = new Map<string, readonly Candlestick[]>();
    for (const instrument of VISUAL_ANALYSIS_REPLAY_INSTRUMENTS) {
      for (const timeframe of VISUAL_ANALYSIS_TIMEFRAMES) {
        const cacheInstrument = `${source}:${instrument}`;
        const rows = db.prepare(`
          select instrument, timeframe, timestamp, open, high, low, close, volume from candles
          where instrument = ? and timeframe = ? order by timestamp asc
        `).all(cacheInstrument, timeframe) as SourceCandleRow[];
        if (rows.length === 0) throw new Error(`Replay source has no frozen candles: ${cacheInstrument} ${timeframe}`);
        const normalized = rows.map((row) => normalizeSourceCandle(row, cacheInstrument, timeframe));
        for (let index = 1; index < normalized.length; index += 1) {
          if (normalized[index].timestamp <= normalized[index - 1].timestamp) {
            throw new Error(`Replay candles must have unique ascending timestamps: ${cacheInstrument} ${timeframe}`);
          }
        }
        candles.set(replayWindowKey(instrument, timeframe), normalized);
      }
    }

    return {
      db,
      sourceRunId: options.sourceRunId,
      source,
      anchor: run.anchor,
      heatRows,
      candles,
      sourceViews,
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function parseSourceHeatRow(item: SourceItemRow, source: MarketDataSource): VisualAnalysisHeatRow {
  const value = item.heat_row_json ? JSON.parse(item.heat_row_json) as Record<string, unknown> : null;
  if (!value || value.instrument !== item.instrument
    || typeof value.changePct !== 'number' || !Number.isFinite(value.changePct)
    || typeof value.windowQuoteVolume !== 'number' || !Number.isFinite(value.windowQuoteVolume)
    || typeof value.isReviewCoin !== 'boolean') {
    throw new Error(`Replay source item has no valid frozen heat row: ${item.instrument}`);
  }
  return {
    instrument: item.instrument,
    changePct: value.changePct,
    windowQuoteVolume: value.windowQuoteVolume,
    isReviewCoin: value.isReviewCoin,
    source,
  };
}

function readSourceView(imageRoot: string, row: SourceViewRow, run: SourceRunRow, item: SourceItemRow): ReplaySourceView {
  if (row.run_id !== run.id || row.item_id !== item.id || row.source !== run.source || row.instrument !== item.instrument
    || !isVisualAnalysisTimeframe(row.timeframe) || row.analysis_anchor !== run.anchor) {
    throw new Error(`Replay source view identity mismatch: ${row.id}`);
  }
  const pngPath = controlledSourceImagePath(imageRoot, row.image_path);
  const png = requireBuffer(pngPath);
  const sha256 = createHash('sha256').update(png).digest('hex');
  const dimensions = visualPngDimensions(png);
  if (sha256 !== row.sha256 || png.length !== row.bytes || dimensions.width !== row.width || dimensions.height !== row.height) {
    throw new Error(`Replay source PNG failed its byte/hash/dimension audit: ${row.id}`);
  }
  const { image_path: _imagePath, timeframe: _timeframe, source: _source, ...metadata } = row;
  return { ...metadata, source: run.source as MarketDataSource, timeframe: row.timeframe, png };
}

function controlledSourceImagePath(imageRoot: string, relativePath: string): string {
  if (!relativePath || path.isAbsolute(relativePath) || relativePath.includes('\0')) throw new Error('Unsafe replay source image path');
  const resolved = path.resolve(imageRoot, relativePath);
  const relative = path.relative(imageRoot, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Replay source image path escapes its controlled root');
  }
  return resolved;
}

function requireBuffer(filePath: string): Buffer {
  // Synchronous readonly input audit happens before any model/service work starts.
  return fsSync.readFileSync(filePath);
}

function normalizeSourceCandle(row: SourceCandleRow, instrument: string, timeframe: VisualAnalysisTimeframe): Candlestick {
  if (row.instrument !== instrument || row.timeframe !== timeframe || !Number.isFinite(row.timestamp)) {
    throw new Error(`Replay candle identity mismatch: ${instrument} ${timeframe}`);
  }
  if ([row.open, row.high, row.low, row.close, row.volume].some((value) => !Number.isFinite(value))) {
    throw new Error(`Replay candle contains invalid numeric data: ${instrument} ${timeframe}`);
  }
  if (row.timestamp <= 0) throw new Error(`Replay candle timestamp is invalid: ${instrument} ${timeframe}`);
  return {
    instrument: instrument.slice(instrument.indexOf(':') + 1),
    timeframe,
    timestamp: row.timestamp,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
  };
}

function replayWindowKey(instrument: string, timeframe: VisualAnalysisTimeframe): string {
  return `${instrument}:${timeframe}`;
}

/** CandleSource with no exchange/cache fallback. Every response is cloned from the frozen corpus. */
export class FrozenVisualReplayCandleSource implements CandleSource {
  private readonly candles: ReadonlyMap<string, readonly Candlestick[]>;

  constructor(private readonly corpus: Pick<VisualReplayCorpus, 'source' | 'anchor' | 'candles'>) {
    this.candles = new Map([...corpus.candles].map(([key, candles]) => [key, candles.map((candle) => ({ ...candle }))]));
  }

  async getCandlesticks(request: CandleRequest): Promise<Candlestick[]> {
    if (request.direction !== 'earlier' || request.anchor > this.corpus.anchor
      || !Number.isInteger(request.limit) || request.limit < 1 || request.limit > 501
      || !isVisualAnalysisTimeframe(request.timeframe)) {
      throw new Error('Frozen replay received an unsupported candle request');
    }
    const candles = this.candles.get(replayWindowKey(request.instrument, request.timeframe));
    if (!candles) throw new Error(`Frozen replay has no network fallback for ${request.instrument} ${request.timeframe}`);
    return candles.filter((candle) => candle.timestamp < request.anchor).slice(-request.limit).map((candle) => ({ ...candle }));
  }
}

export function createFrozenVisualCandleReader(corpus: VisualReplayCorpus): VisualCandleWindowReader {
  const frozen = new FrozenVisualReplayCandleSource(corpus);
  return new VisualCandleWindowReader({ binance: frozen, okx: frozen, bitget: frozen });
}

export type ReplayItemReport = {
  itemId: string;
  instrument: string;
  status: string;
  totalMs: number;
  timing?: VisualAgentTiming;
  metrics?: VisualAgentRunMetrics;
  viewsUsed: number;
  usage?: VisualAgentUsage;
  piEstimatedCost: number | null;
  gates: Record<string, boolean>;
};

export type VisualReplayReport = {
  schemaVersion: 1;
  sourceRunId: string;
  runId: string;
  source: MarketDataSource;
  anchor: number;
  runStatus: string;
  model?: VisualAgentModelIdentity;
  promptVersion?: string;
  runWallClockMs: number;
  itemMedianMs: number | null;
  peakItemConcurrency: number;
  itemConcurrencyLimit: 5;
  totals: {
    modelMs: number;
    toolMs: number;
    otherMs: number;
    chartCalls: number;
    successfulChartCalls: number;
    budgetRejections: number;
    viewsUsed: number;
    saveCalls: number;
  };
  usage?: VisualAgentUsage;
  piEstimatedCost: number | null;
  costBasis: 'Pi usage.cost.total estimate/report; not an actual billing statement';
  items: ReplayItemReport[];
  gates: Record<string, boolean>;
  passed: boolean;
  semanticDirectionAccuracyEvaluated: false;
};

export function buildVisualReplayReport(input: {
  snapshot: VisualAnalysisRunSnapshot;
  events: VisualAnalysisEventRecord[];
  sourceRunId: string;
  runWallClockMs: number;
  imageAudits: ReadonlyMap<string, boolean>;
}): VisualReplayReport {
  const { snapshot, events } = input;
  const runFinished = [...events].reverse().find((event) => event.type === 'run_finished');
  const runPayload = (runFinished?.payload ?? {}) as { peakItemConcurrency?: unknown };
  const peakItemConcurrency = typeof runPayload.peakItemConcurrency === 'number' ? runPayload.peakItemConcurrency : 0;
  const items = snapshot.items.map((item): ReplayItemReport => {
    const itemEvents = events.filter((event) => event.itemId === item.id);
    const session = [...itemEvents].reverse().find((event) => event.type === 'agent_session')?.payload as {
      timing?: VisualAgentTiming;
      metrics?: VisualAgentRunMetrics;
    } | undefined;
    const totalMs = item.startedAt && item.finishedAt
      ? Math.max(0, Date.parse(item.finishedAt) - Date.parse(item.startedAt))
      : 0;
    const itemViews = snapshot.views.filter((view) => view.itemId === item.id);
    const viewIds = new Set(itemViews.map((view) => view.id));
    const timeframeResults = item.analysis?.timeframeResults ?? [];
    const timeframes = new Set(timeframeResults.map((result) => result.timeframe));
    const validViewIds = timeframeResults.every((result) => result.viewIds.every((viewId) => {
      const view = itemViews.find((candidate) => candidate.id === viewId);
      return view !== undefined && view.timeframe === result.timeframe && item.viewsUsed.includes(viewId);
    }));
    const saveRequests = itemEvents.filter((event) => event.type === 'analysis_save_requested').length;
    const successfulSave = itemEvents.some((event) => {
      if (event.type !== 'agent_tool') return false;
      const payload = event.payload as { phase?: string; toolName?: string; isError?: boolean; terminate?: boolean };
      return payload.phase === 'end' && payload.toolName === 'save_market_analysis' && !payload.isError && payload.terminate === true;
    });
    const gates = {
      completed: item.status === 'completed',
      actualViews: item.viewsUsed.length > 0 && item.viewsUsed.every((viewId) => viewIds.has(viewId)),
      imagesVerified: item.viewsUsed.length > 0 && item.viewsUsed.every((viewId) => input.imageAudits.get(viewId) === true),
      fourTimeframes: timeframeResults.length === VISUAL_ANALYSIS_TIMEFRAMES.length
        && VISUAL_ANALYSIS_TIMEFRAMES.every((timeframe) => timeframes.has(timeframe)) && timeframes.size === VISUAL_ANALYSIS_TIMEFRAMES.length,
      validViewIds,
      shortOutput: (item.analysis?.summary.length ?? Number.POSITIVE_INFINITY) <= 1_200
        && timeframeResults.every((result) => result.evidence.length <= 600),
      savedOnce: saveRequests === 1 && successfulSave,
      timingCaptured: session?.timing !== undefined,
      metricsCaptured: session?.metrics !== undefined,
      usageCaptured: item.usage !== undefined,
    };
    return {
      itemId: item.id,
      instrument: item.instrument ?? item.asset ?? 'unknown',
      status: item.status,
      totalMs,
      timing: session?.timing,
      metrics: session?.metrics,
      viewsUsed: item.viewsUsed.length,
      usage: item.usage,
      piEstimatedCost: item.usage?.cost.total ?? null,
      gates,
    };
  });
  const timings = items.flatMap((item) => item.timing ? [item.timing] : []);
  const metrics = items.flatMap((item) => item.metrics ? [item.metrics] : []);
  const totals = {
    modelMs: sum(timings.map((timing) => timing.modelMs)),
    toolMs: sum(timings.map((timing) => timing.toolMs)),
    otherMs: sum(timings.map((timing) => timing.otherMs)),
    chartCalls: sum(metrics.map((metric) => metric.chartCalls)),
    successfulChartCalls: sum(metrics.map((metric) => metric.successfulChartCalls)),
    budgetRejections: sum(metrics.map((metric) => metric.budgetRejections)),
    viewsUsed: sum(metrics.map((metric) => metric.viewsUsed)),
    saveCalls: sum(metrics.map((metric) => metric.saveCalls)),
  };
  const itemTimes = items.map((item) => item.totalMs).filter((value) => value > 0).sort((a, b) => a - b);
  const itemMedianMs = median(itemTimes);
  const gates = {
    exactlyFourTargetItems: snapshot.items.length === VISUAL_ANALYSIS_REPLAY_INSTRUMENTS.length
      && snapshot.items.map((item) => item.instrument).join(',') === VISUAL_ANALYSIS_REPLAY_INSTRUMENTS.join(','),
    actualItemOverlap: peakItemConcurrency >= 2,
    boundedItemConcurrency: peakItemConcurrency <= VISUAL_ANALYSIS_ITEM_CONCURRENCY,
    terminalRun: !['queued', 'running'].includes(snapshot.run.status),
    imageModelIdentityCaptured: snapshot.run.model?.input.includes('image') === true,
    aggregateUsageCaptured: snapshot.run.usage !== undefined,
    wallClockWithin310Seconds: input.runWallClockMs <= 310_000,
    itemMedianWithin110Seconds: itemMedianMs !== null && itemMedianMs <= 110_000,
    allItemGates: items.length === 4 && items.every((item) => Object.values(item.gates).every(Boolean)),
  };
  return {
    schemaVersion: 1,
    sourceRunId: input.sourceRunId,
    runId: snapshot.run.id,
    source: snapshot.run.source,
    anchor: snapshot.run.anchor,
    runStatus: snapshot.run.status,
    model: snapshot.run.model,
    promptVersion: snapshot.run.promptVersion,
    runWallClockMs: input.runWallClockMs,
    itemMedianMs,
    peakItemConcurrency,
    itemConcurrencyLimit: VISUAL_ANALYSIS_ITEM_CONCURRENCY,
    totals,
    usage: snapshot.run.usage,
    piEstimatedCost: snapshot.run.usage?.cost.total ?? null,
    costBasis: 'Pi usage.cost.total estimate/report; not an actual billing statement',
    items,
    gates,
    passed: Object.values(gates).every(Boolean),
    semanticDirectionAccuracyEvaluated: false,
  };
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const middle = Math.floor(values.length / 2);
  return values.length % 2 === 1 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

export function visualReplayMarkdown(report: VisualReplayReport): string {
  const lines = [
    '# Visual analysis performance replay',
    '',
    `- Run: ${report.runId} (${report.runStatus}); source run: ${report.sourceRunId}`,
    `- Wall clock: ${report.runWallClockMs.toFixed(1)} ms; item median: ${report.itemMedianMs?.toFixed(1) ?? 'n/a'} ms`,
    `- Model: ${report.model ? `${report.model.provider}/${report.model.modelId}` : 'n/a'}; thinking: ${report.model?.thinkingLevel ?? 'n/a'}; prompt: ${report.promptVersion ?? 'n/a'}`,
    `- Peak item concurrency: ${report.peakItemConcurrency} / ${report.itemConcurrencyLimit}`,
    `- Model/tool/other: ${report.totals.modelMs.toFixed(1)} / ${report.totals.toolMs.toFixed(1)} / ${report.totals.otherMs.toFixed(1)} ms`,
    `- Chart calls/success/budget rejects/views/save calls: ${report.totals.chartCalls}/${report.totals.successfulChartCalls}/${report.totals.budgetRejections}/${report.totals.viewsUsed}/${report.totals.saveCalls}`,
    `- Pi estimated/reported cost: ${report.piEstimatedCost ?? 'n/a'} (not an actual billing statement)`,
    `- Direction accuracy evaluated: no`,
    '',
    '| Instrument | Status | Total ms | Model ms | Tool ms | Other ms | Views | Calls | Budget rejects | Tokens | Pi cost |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...report.items.map((item) => `| ${item.instrument} | ${item.status} | ${item.totalMs} | ${item.timing?.modelMs.toFixed(1) ?? 'n/a'} | ${item.timing?.toolMs.toFixed(1) ?? 'n/a'} | ${item.timing?.otherMs.toFixed(1) ?? 'n/a'} | ${item.viewsUsed} | ${item.metrics?.chartCalls ?? 'n/a'} | ${item.metrics?.budgetRejections ?? 'n/a'} | ${item.usage?.totalTokens ?? 'n/a'} | ${item.piEstimatedCost ?? 'n/a'} |`),
    '',
    `Overall structural/performance-evidence gates: ${report.passed ? 'PASS' : 'FAIL'}`,
  ];
  return `${lines.join('\n')}\n`;
}

export async function runVisualAnalysisPerformanceReplay(env: ReplayEnvironment = process.env): Promise<VisualReplayReport> {
  const options = visualReplayOptionsFromEnv(env);
  await fs.mkdir(options.outputDir, { recursive: true });
  if ((await fs.readdir(options.outputDir)).length > 0) throw new Error('Replay output directory must be empty');
  let corpus: VisualReplayCorpus | undefined;
  let marketCache: CandlestickStore | undefined;
  let service: VisualAnalysisRunService | undefined;
  try {
    corpus = loadVisualReplayCorpus(options);
    marketCache = new CandlestickStore(path.join(options.outputDir, 'market-cache.sqlite'));
    const cachedCandles = [...corpus.candles.values()].flatMap((candles) => candles.map((candle) => ({
      ...candle,
      instrument: `${corpus!.source}:${candle.instrument}`,
    })));
    marketCache.save(cachedCandles);
    await writeFrozenInputs(options.outputDir, corpus);

    const store = new VisualAnalysisStore(path.join(options.outputDir, 'review.sqlite'), {
      imageRoot: path.join(options.outputDir, 'images'),
    });
    const runner = new PiVisualAgentRunner({ cwd: process.cwd() });
    const renderer = new VisualChartRenderer({ projectRoot: process.cwd() });
    service = new VisualAnalysisRunService({
      store,
      candleReader: createFrozenVisualCandleReader(corpus),
      renderer,
      runner,
      baselineMappings: () => [],
    });
    const startedAt = performance.now();
    const created = await service.createRun({
      source: corpus.source,
      anchor: corpus.anchor,
      heatLimit: 5,
      heatRows: [...corpus.heatRows],
    });
    await service.waitForIdle();
    const runWallClockMs = performance.now() - startedAt;
    const snapshot = service.getRunSnapshot(created.run.id);
    if (!snapshot) throw new Error('Replay run disappeared before reporting');
    const imageAudits = new Map<string, boolean>();
    for (const view of snapshot.views) {
      const persisted = service.readImage(view.id);
      imageAudits.set(view.id, persisted !== null
        && createHash('sha256').update(persisted.png).digest('hex') === view.sha256
        && persisted.png.length === view.bytes
        && visualPngDimensions(persisted.png).width === view.width
        && visualPngDimensions(persisted.png).height === view.height);
    }
    const events = store.listEvents(created.run.id);
    const report = buildVisualReplayReport({ snapshot, events, sourceRunId: corpus.sourceRunId, runWallClockMs, imageAudits });
    await writeJson(path.join(options.outputDir, 'events.json'), events);
    await writeJson(path.join(options.outputDir, 'report.json'), report);
    await fs.writeFile(path.join(options.outputDir, 'report.md'), visualReplayMarkdown(report), { encoding: 'utf8', mode: 0o600 });
    return report;
  } catch (error) {
    await writeJson(path.join(options.outputDir, 'failure.json'), {
      status: 'failed',
      error: safeVisualAgentError(error),
      securityPolicy: 'No authentication values, provider headers, or source server paths are intentionally written.',
    });
    throw error;
  } finally {
    if (service) await service.dispose();
    marketCache?.close();
    corpus?.close();
  }
}

async function writeFrozenInputs(outputDir: string, corpus: VisualReplayCorpus): Promise<void> {
  const sourceViewsDir = path.join(outputDir, 'source-views');
  await fs.mkdir(sourceViewsDir, { recursive: true });
  for (const view of corpus.sourceViews) {
    await fs.writeFile(path.join(sourceViewsDir, `${view.id}.png`), view.png, { mode: 0o600 });
  }
  await writeJson(path.join(outputDir, 'frozen-input.json'), {
    sourceRunId: corpus.sourceRunId,
    source: corpus.source,
    anchor: corpus.anchor,
    instruments: VISUAL_ANALYSIS_REPLAY_INSTRUMENTS,
    heatRows: corpus.heatRows,
    sourceViews: corpus.sourceViews.map(({ png, ...view }) => ({
      ...view,
      evidenceImagePath: `source-views/${view.id}.png`,
      verifiedBytes: png.length,
    })),
    candles: [...corpus.candles].map(([key, candles]) => ({ key, candles })),
    networkFallback: false,
  });
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.writeFile(filePath, `${JSON.stringify(safeEvidenceValue(value), null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

async function main(): Promise<void> {
  try {
    const report = await runVisualAnalysisPerformanceReplay();
    console.log(`Visual replay ${report.passed ? 'passed' : 'failed'}: ${report.runWallClockMs.toFixed(0)}ms, item median ${report.itemMedianMs ?? 'n/a'}ms, peak ${report.peakItemConcurrency}.`);
    console.log(`Report: ${path.relative(process.cwd(), path.join(visualReplayOptionsFromEnv().outputDir, 'report.md'))}`);
    if (!report.passed) process.exitCode = 1;
  } catch (error) {
    console.error(`Visual replay failed: ${safeVisualAgentError(error)}`);
    process.exitCode = 1;
  }
}

const directEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (directEntry) void main();
