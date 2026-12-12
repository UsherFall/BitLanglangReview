import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { VisualAnalysisTimeframe } from '../src/domain/visual-analysis';
import { BitgetCandleSource } from '../src/server/bitget-candles';
import { CandlestickStore } from '../src/server/candlestick-store';
import { resolveDataPath } from '../src/server/data-root';
import {
  PiVisualAgentRunner,
  safeEvidenceValue,
  safeVisualAgentError,
  VISUAL_AGENT_DEFAULT_TIMEOUT_MS,
  type PersistedVisualChart,
  type VisualAgentModelIdentity,
  type VisualAgentRunResult,
} from '../src/server/pi-visual-agent';
import { VisualAnalysisStore, type VisualAnalysisViewRecord } from '../src/server/visual-analysis-store';
import { VisualCandleWindowReader } from '../src/server/visual-candle-window';
import { VisualChartRenderer, visualPngDimensions, type RenderedVisualChart } from '../src/server/visual-chart-renderer';

const ORIGINAL_RUN_ID = '6f138feb-9d91-4f23-be8e-5e8463bed7ef';
const SOURCE = 'bitget' as const;
const INSTRUMENT = 'SANTOSUSDT';
const ANCHOR = 1797086590652;
const RESEARCH_DIR = path.resolve('.trellis/tasks/12-12-selection-visual-market-analysis/research');
const CACHE_INSTRUCTIONS = `This is a single-item real-market timeout regression replay. The host has durable real Bitget PNGs for these exact windows: 1D/250, 4H/200, 1H/200, 15m/200, 4H/80, and 1H/80.
Reuse those windows when useful; they are returned as actual image tool results, not textual substitutes. You may request another window if needed. Inspect the returned PNGs and finish through save_market_analysis exactly once.`;

type CachedViewRow = {
  id: string;
  timeframe: VisualAnalysisTimeframe;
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

function cachedChart(row: CachedViewRow): RenderedVisualChart {
  const imageRoot = resolveDataPath('visual-analysis');
  const imagePath = path.resolve(imageRoot, row.image_path);
  const relative = path.relative(imageRoot, imagePath);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Original visual-analysis cache path is unsafe');
  }
  const png = fs.readFileSync(imagePath);
  const sha256 = createHash('sha256').update(png).digest('hex');
  const dimensions = visualPngDimensions(png);
  if (sha256 !== row.sha256 || png.length !== row.bytes || dimensions.width !== row.width || dimensions.height !== row.height) {
    throw new Error(`Original cached PNG failed its byte/hash/dimension audit: ${row.id}`);
  }
  return {
    png,
    sha256,
    width: row.width,
    height: row.height,
    rendererVersion: row.renderer_version,
    metadata: {
      viewId: row.id,
      source: SOURCE,
      instrument: INSTRUMENT,
      timeframe: row.timeframe,
      requestedBars: row.requested_bars,
      actualBars: row.actual_bars,
      analysisAnchor: row.analysis_anchor,
      firstTimestamp: row.first_timestamp,
      lastTimestamp: row.last_timestamp,
      warning: row.warning ?? undefined,
      rendererVersion: row.renderer_version,
    },
  };
}

function persistedChart(view: VisualAnalysisViewRecord, png: Buffer): PersistedVisualChart {
  return {
    imageRef: view.imagePath,
    chart: {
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
    },
  };
}

async function main(): Promise<void> {
  const replayId = randomUUID();
  const outputDir = path.join(RESEARCH_DIR, 'out', 'real-item-timeout', `${new Date().toISOString().replace(/[:.]/g, '-')}-${replayId.slice(0, 8)}`);
  fs.mkdirSync(outputDir, { recursive: true });
  const evidencePath = path.join(outputDir, 'evidence.json');
  const originalDb = new Database(resolveDataPath('review.sqlite'), { readonly: true, fileMustExist: true });
  const store = new VisualAnalysisStore(path.join(outputDir, 'review.sqlite'), { imageRoot: path.join(outputDir, 'images') });
  const candleStore = new CandlestickStore(path.join(outputDir, 'market-cache.sqlite'));
  const renderer = new VisualChartRenderer();
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  let result: VisualAgentRunResult | undefined;
  let model: VisualAgentModelIdentity | undefined;
  let failure: string | undefined;
  let saveCallbacks = 0;
  let cacheSeedCount = 0;
  let freshRenderCount = 0;

  try {
    const originalRun = originalDb.prepare('select source, anchor from visual_analysis_runs where id = ?').get(ORIGINAL_RUN_ID) as { source?: string; anchor?: number } | undefined;
    if (originalRun?.source !== SOURCE || originalRun.anchor !== ANCHOR) throw new Error('Original run identity does not match the requested replay');
    const originalItem = originalDb.prepare('select id from visual_analysis_items where run_id = ? and instrument = ?').get(ORIGINAL_RUN_ID, INSTRUMENT) as { id?: string } | undefined;
    if (!originalItem?.id) throw new Error('Original SANTOSUSDT item was not found');
    const cachedRows = originalDb.prepare('select * from visual_analysis_views where run_id = ? and item_id = ? order by created_at, id').all(ORIGINAL_RUN_ID, originalItem.id) as CachedViewRow[];
    if (cachedRows.length !== 6) throw new Error(`Expected six original SANTOSUSDT views, found ${cachedRows.length}`);

    const runner = new PiVisualAgentRunner({ cwd: process.cwd() });
    model = await runner.preflight();
    store.createRun({
      id: replayId,
      source: SOURCE,
      anchor: ANCHOR,
      heatLimit: 5,
      model,
      promptVersion: model.promptVersion,
      items: [{ key: `${SOURCE}:${INSTRUMENT}`, asset: null, source: SOURCE, instrument: INSTRUMENT, origins: ['heat'], status: 'pending' }],
    });
    const item = store.listItems(replayId)[0];
    store.updateRun(replayId, { status: 'running', startedAt });
    store.updateItem(item.id, { status: 'running', startedAt });
    store.appendEvent({ runId: replayId, itemId: item.id, type: 'item_started', payload: { instrument: INSTRUMENT, replayOf: ORIGINAL_RUN_ID } });

    // Copy real evidence into an isolated replay store. The original DB and PNGs are read-only inputs.
    for (const row of cachedRows) {
      store.persistView({ runId: replayId, itemId: item.id, viewId: row.id, chart: cachedChart(row) });
      cacheSeedCount += 1;
    }
    store.appendEvent({ runId: replayId, itemId: item.id, type: 'replay_cache_seeded', payload: { sourceRunId: ORIGINAL_RUN_ID, views: cacheSeedCount } });

    const bitget = new BitgetCandleSource(candleStore);
    const reader = new VisualCandleWindowReader({ bitget, binance: bitget, okx: bitget });
    result = await runner.run({
      source: SOURCE,
      instrument: INSTRUMENT,
      anchor: ANCHOR,
      instructions: CACHE_INSTRUCTIONS,
      hasCachedChart: ({ timeframe, bars }) => store.findView({ runId: replayId, itemId: item.id, timeframe, bars, anchor: ANCHOR }) !== null,
      renderChart: async (request) => {
        const cached = store.findView({ runId: replayId, itemId: item.id, timeframe: request.timeframe, bars: request.bars, anchor: ANCHOR });
        if (cached) {
          const persisted = store.readViewImage(cached.id);
          if (!persisted) throw new Error('Replay cached view disappeared');
          return persistedChart(persisted.view, persisted.png);
        }
        const window = await reader.read({
          source: SOURCE, instrument: INSTRUMENT, timeframe: request.timeframe, bars: request.bars, anchor: ANCHOR,
        });
        const chart = await renderer.render({
          viewId: request.viewId,
          source: SOURCE,
          instrument: INSTRUMENT,
          timeframe: request.timeframe,
          requestedBars: request.bars,
          analysisAnchor: ANCHOR,
          candles: window.candles,
          warning: window.warning,
        });
        const view = store.persistView({ runId: replayId, itemId: item.id, viewId: request.viewId, chart });
        freshRenderCount += 1;
        store.appendEvent({ runId: replayId, itemId: item.id, type: 'view_persisted', payload: { viewId: view.id, timeframe: view.timeframe, bars: view.requestedBars, freshRender: true } });
        return persistedChart(view, chart.png);
      },
      saveAnalysis: (saved) => {
        saveCallbacks += 1;
        store.updateItem(item.id, { analysis: saved.analysis, viewsUsed: saved.viewsUsed });
        store.appendEvent({ runId: replayId, itemId: item.id, type: 'analysis_save_requested', payload: saved });
      },
    });

    const successfulSaveEvents = result.toolEvents.filter((event) => (
      event.phase === 'end' && event.toolName === 'save_market_analysis' && !event.isError && event.terminate === true
    ));
    const saved = result.status === 'completed' && result.saved && saveCallbacks === 1 && successfulSaveEvents.length === 1;
    store.updateItem(item.id, {
      status: saved ? 'completed' : 'failed',
      analysis: result.saved?.analysis,
      viewsUsed: result.saved?.viewsUsed ?? [...new Set(result.views.map((view) => view.viewId))],
      rawText: result.assistantMessages,
      endPayload: result.endPayload,
      model: result.model,
      promptVersion: result.promptVersion,
      usage: result.usage,
      errorCode: saved ? undefined : result.error?.code ?? 'missing_save',
      error: saved ? undefined : result.error?.message ?? 'Real replay did not complete its save tool',
      finishedAt: new Date().toISOString(),
    });
    store.appendEvent({ runId: replayId, itemId: item.id, type: 'agent_session', payload: {
      status: result.status, error: result.error, model: result.model, activeTools: result.activeTools,
      callableTools: result.callableTools, registeredTools: result.registeredTools, resources: result.resources,
    } });
    for (const event of result.toolEvents) store.appendEvent({ runId: replayId, itemId: item.id, type: 'agent_tool', payload: event });
    store.appendEvent({ runId: replayId, itemId: item.id, type: 'item_finished', payload: { status: saved ? 'completed' : 'failed', saved: Boolean(saved) } });
    store.updateRun(replayId, {
      status: saved ? 'completed' : 'failed',
      model: result.model,
      promptVersion: result.promptVersion,
      usage: result.usage,
      rendererVersions: [...new Set(store.listViews(replayId).map((view) => view.rendererVersion))],
      error: saved ? undefined : result.error?.message ?? 'Real replay did not save',
      finishedAt: new Date().toISOString(),
    });
    store.appendEvent({ runId: replayId, type: 'run_finished', payload: { status: saved ? 'completed' : 'failed' } });
    if (!saved) failure = result.error?.message ?? 'Real model did not successfully terminate through save_market_analysis';
  } catch (error) {
    failure = safeVisualAgentError(error);
  } finally {
    try {
      await renderer.dispose();
    } catch (error) {
      failure ??= safeVisualAgentError(error);
    }
  }

  const item = store.listItems(replayId)[0];
  const run = store.getRun(replayId);
  const views = store.listViews(replayId);
  const events = store.listEvents(replayId);
  const persistedSaveEvents = events.filter((event) => event.type === 'analysis_save_requested');
  const successfulImageEvents = result?.toolEvents.filter((event) => (
    event.phase === 'end' && event.toolName === 'get_kline_chart' && !event.isError
    && event.contentTypes?.includes('image') && (event.imageCount ?? 0) > 0
  )) ?? [];
  const gates = {
    oneRealItem: run?.observationPool.length === 1 && run.observationPool[0].instrument === INSTRUMENT,
    sameSourceAndAnchor: run?.source === SOURCE && run.anchor === ANCHOR,
    defaultBudget300Seconds: VISUAL_AGENT_DEFAULT_TIMEOUT_MS === 300_000,
    runnerCompleted: result?.status === 'completed',
    actualImagesReturned: successfulImageEvents.length >= 2,
    saveToolTerminated: result?.toolEvents.some((event) => event.phase === 'end' && event.toolName === 'save_market_analysis' && !event.isError && event.terminate === true) === true,
    saveCallbackPersisted: saveCallbacks === 1 && persistedSaveEvents.length === 1,
    durableCompletedResult: item?.status === 'completed' && item.analysis !== undefined && item.viewsUsed.length > 0 && run?.status === 'completed',
    allUsedViewsDurable: item?.viewsUsed.every((viewId) => views.some((view) => view.id === viewId)) === true,
  };
  if (!failure && Object.values(gates).some((passed) => !passed)) failure = 'One or more real replay evidence gates failed';
  const evidence = {
    schemaVersion: 1,
    replayId,
    originalRunId: ORIGINAL_RUN_ID,
    status: failure ? 'failed' : 'completed',
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedMs,
    source: SOURCE,
    instrument: INSTRUMENT,
    anchor: ANCHOR,
    anchorIso: new Date(ANCHOR).toISOString(),
    defaultItemTimeoutMs: VISUAL_AGENT_DEFAULT_TIMEOUT_MS,
    cacheSeedCount,
    freshRenderCount,
    saveCallbacks,
    model: result?.model ?? model,
    runnerStatus: result?.status,
    runnerError: result?.error,
    failure,
    gates,
    run,
    item,
    views: views.map((view) => ({ ...view, evidenceImagePath: path.posix.join('images', ...view.imagePath.split('/')) })),
    toolEvents: result?.toolEvents ?? [],
    assistantMessages: result?.assistantMessages ?? [],
    savedAnalysis: result?.saved,
    endPayload: result?.endPayload,
    usage: result?.usage,
    securityPolicy: 'The original database was opened readonly. No authentication values or request headers are included.',
  };
  fs.writeFileSync(evidencePath, `${JSON.stringify(safeEvidenceValue(evidence), null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  originalDb.close();
  candleStore.close();
  store.close();

  if (failure) {
    console.error(`Real SANTOSUSDT replay failed: ${failure}`);
    console.error(`Safe failure evidence: ${path.relative(process.cwd(), evidencePath)}`);
    process.exitCode = 1;
  } else {
    console.log(`Real SANTOSUSDT replay passed: ${result?.views.length ?? 0} observed views, saveCallbacks=${saveCallbacks}, durationMs=${evidence.durationMs}.`);
    console.log(`Safe evidence: ${path.relative(process.cwd(), evidencePath)}`);
  }
}

await main();
