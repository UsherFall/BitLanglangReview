import type { HeatRow, HeatScanPayload } from '../src/domain/market-heat';
import { timeframeMs } from '../src/domain/candlestick';
import type { VisualAnalysisRunStatus, VisualAnalysisSnapshot } from '../src/domain/visual-analysis';

export const UI_ANALYSIS_ANCHOR = Date.UTC(2026, 5, 15, 12, 5);

export function uiHeatRow(index: number, overrides: Partial<HeatRow> = {}): HeatRow {
  return {
    instrument: `COIN${index}USDT`,
    changePct: index % 2 === 0 ? index : -index,
    windowQuoteVolume: (index + 1) * 1e8,
    isReviewCoin: false,
    quoteVolumeRatio20d: 30 - index,
    rangeRatio20d: index / 5,
    activityScore: index,
    recent4hVolumeIntensity: index % 3 === 0 ? 0.5 : 2,
    ...overrides,
  };
}

export function uiHeatPayload(rows: HeatRow[]): HeatScanPayload {
  return {
    source: 'binance',
    anchor: UI_ANALYSIS_ANCHOR,
    scannedAt: new Date(UI_ANALYSIS_ANCHOR + 1000).toISOString(),
    tier: 'hot',
    stats: {
      poolSize: rows.length,
      coveredCount: rows.length,
      medianChangePct: 2.1,
      upCount: rows.length,
      downCount: 0,
      volatileCount: 0,
    },
    topGainers: [],
    topLosers: [],
    reviewCoin: null,
    skipped: { closedCount: 0, noDataCount: 0, unmappedReviewInstrument: false },
    warnings: [],
    activityPoolSize: rows.length,
    activityCandidates: rows,
  };
}

export function uiVisualSnapshot(status: VisualAnalysisRunStatus = 'partial'): VisualAnalysisSnapshot {
  return {
    run: {
      id: 'run-ui-1',
      source: 'binance',
      anchor: UI_ANALYSIS_ANCHOR,
      heatLimit: 5,
      status,
      error: status === 'partial' ? '部分品种未完成' : undefined,
    },
    items: [
      {
        id: 'item-btc',
        runId: 'run-ui-1',
        position: 0,
        asset: 'bitcoin',
        source: 'binance',
        instrument: 'BTCUSDT',
        origins: ['heat', 'baseline'],
        status: 'completed',
        viewsUsed: ['view-1d', 'view-4h', 'view-1h'],
        analysis: {
          summary: '综合摘要：不同周期存在冲突，不压缩为单一方向。',
          timeframeResults: [
            { timeframe: '1D', regime: 'up', evidence: '1D 实看证据', viewIds: ['view-1d'] },
            { timeframe: '4H', regime: 'down', evidence: '4H 实看证据', viewIds: ['view-4h'] },
            { timeframe: '1H', regime: 'range', evidence: '1H 实看证据', viewIds: ['view-1h'] },
            { timeframe: '15m', regime: 'unknown', evidence: '未观察 15m，信息不足。', viewIds: [] },
          ],
        },
      },
      {
        id: 'item-failed',
        runId: 'run-ui-1',
        position: 1,
        asset: null,
        source: 'binance',
        instrument: 'FAILUSDT',
        origins: ['heat'],
        status: 'failed',
        viewsUsed: [],
        errorCode: 'model_failed',
        error: '模型调用失败，未生成结论',
      },
      {
        id: 'item-nasdaq',
        runId: 'run-ui-1',
        position: 2,
        asset: 'nasdaq',
        source: 'binance',
        instrument: null,
        origins: ['baseline'],
        status: 'unavailable',
        viewsUsed: [],
        unavailableReason: 'binance 没有 nasdaq 的明确基础资产映射',
      },
    ],
    views: [
      uiView('view-1d', '1D', 173),
      uiView('view-4h', '4H', 61),
      uiView('view-1h', '1H', 53),
    ],
    progress: {
      total: 3,
      completed: 1,
      failed: 1,
      unavailable: 1,
      cancelled: 0,
      pending: 0,
      running: 0,
      finished: 3,
      views: 3,
      activeItems: [],
      itemConcurrencyLimit: 5,
    },
  };
}

export function uiRunningSnapshot(runId = 'run-ui-1'): VisualAnalysisSnapshot {
  return {
    run: { id: runId, source: 'binance', anchor: UI_ANALYSIS_ANCHOR, heatLimit: 5, status: 'running' },
    items: [{
      id: `item-${runId}`,
      runId,
      position: 0,
      asset: 'bitcoin',
      source: 'binance',
      instrument: runId === 'run-old' ? 'OLDUSDT' : 'BTCUSDT',
      origins: ['heat', 'baseline'],
      status: 'running',
      viewsUsed: [],
    }],
    views: [],
    progress: {
      total: 1,
      completed: 0,
      failed: 0,
      unavailable: 0,
      cancelled: 0,
      pending: 0,
      running: 1,
      finished: 0,
      views: 0,
      currentItemId: `item-${runId}`,
      currentInstrument: runId === 'run-old' ? 'OLDUSDT' : 'BTCUSDT',
      activeItems: [{ itemId: `item-${runId}`, instrument: runId === 'run-old' ? 'OLDUSDT' : 'BTCUSDT' }],
      itemConcurrencyLimit: 5,
    },
  };
}

export function uiView(
  id: string,
  timeframe: '1D' | '4H' | '1H' | '15m',
  bars: number,
  itemId = 'item-btc',
  instrument = 'BTCUSDT',
): VisualAnalysisSnapshot['views'][number] {
  const step = timeframeMs(timeframe);
  const lastTimestamp = Math.floor(UI_ANALYSIS_ANCHOR / step) * step - step;
  return {
    id,
    runId: 'run-ui-1',
    itemId,
    source: 'binance',
    instrument,
    timeframe,
    requestedBars: bars,
    actualBars: bars,
    analysisAnchor: UI_ANALYSIS_ANCHOR,
    firstTimestamp: lastTimestamp - (bars - 1) * step,
    lastTimestamp,
    sha256: `${id}-sha256`,
    bytes: 12345,
    width: 1200,
    height: 768,
    rendererVersion: 'bare-candles-v1',
    imageUrl: `/api/visual-analysis/image?id=${encodeURIComponent(id)}`,
  };
}
