import { timeframeMs, type Candlestick } from './candlestick';
import { canonicalInstrument } from './instrument-symbol';
import type { HeatRow } from './market-heat';
import { isMarketDataSource, type MarketDataSource } from './scan-scope';

/** Visual analysis deliberately supports only fixed-length timeframes. */
export const VISUAL_ANALYSIS_TIMEFRAMES = ['1D', '4H', '1H', '15m'] as const;
export type VisualAnalysisTimeframe = (typeof VISUAL_ANALYSIS_TIMEFRAMES)[number];

/** Resource rails, not preset window choices: every integer in this range is valid. */
export const VISUAL_ANALYSIS_MIN_BARS = 1;
export const VISUAL_ANALYSIS_MAX_BARS = 500;

export const VISUAL_ANALYSIS_HEAT_LIMITS = [5, 10, 20] as const;
export type VisualAnalysisHeatLimit = (typeof VISUAL_ANALYSIS_HEAT_LIMITS)[number];
export const DEFAULT_VISUAL_ANALYSIS_HEAT_LIMIT: VisualAnalysisHeatLimit = 5;

export type VisualAnalysisRunStatus = 'queued' | 'running' | 'completed' | 'partial' | 'failed' | 'cancelled';
export type VisualAnalysisItemStatus = 'pending' | 'running' | 'completed' | 'failed' | 'unavailable' | 'cancelled';
export type VisualMarketRegime = 'up' | 'down' | 'range' | 'unknown';
export type VisualBaselineAssetId = 'bitcoin' | 'gold' | 'nasdaq';
export type VisualObservationOrigin = 'heat' | 'baseline';

export type VisualCandleWindowRequest = {
  source: MarketDataSource;
  instrument: string;
  timeframe: VisualAnalysisTimeframe;
  bars: number;
  anchor: number;
};

export type VisualCandleWindow = {
  candles: Candlestick[];
  requestedBars: number;
  actualBars: number;
  firstTimestamp: number;
  lastTimestamp: number;
  warning?: 'insufficient_history';
};

export type VisualChartMetadata = {
  viewId: string;
  source: MarketDataSource;
  instrument: string;
  timeframe: VisualAnalysisTimeframe;
  requestedBars: number;
  actualBars: number;
  analysisAnchor: number;
  firstTimestamp: number;
  lastTimestamp: number;
  warning?: 'insufficient_history';
  rendererVersion: string;
};

/** The only input accepted by the dedicated chart page: an already-filtered snapshot. */
export type VisualChartRenderInput = {
  viewId: string;
  source: MarketDataSource;
  instrument: string;
  timeframe: VisualAnalysisTimeframe;
  requestedBars: number;
  analysisAnchor: number;
  candles: Candlestick[];
  warning?: 'insufficient_history';
};

export type VisualTimeframeResult = {
  timeframe: VisualAnalysisTimeframe;
  regime: VisualMarketRegime;
  evidence: string;
  viewIds: string[];
};

export type VisualMarketAnalysisResult = {
  summary: string;
  timeframeResults: VisualTimeframeResult[];
};

export const VISUAL_CHART_RENDERER_VERSION = 'bare-candles-v1';
export const VISUAL_CHART_WIDTH = 1200;
export const VISUAL_CHART_HEIGHT = 680;
export const VISUAL_CHART_HEADER_HEIGHT = 88;
export const VISUAL_CHART_OUTPUT_HEIGHT = VISUAL_CHART_HEIGHT + VISUAL_CHART_HEADER_HEIGHT;

export function isVisualAnalysisTimeframe(value: unknown): value is VisualAnalysisTimeframe {
  return (VISUAL_ANALYSIS_TIMEFRAMES as readonly unknown[]).includes(value);
}

export function isValidVisualAnalysisBars(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= VISUAL_ANALYSIS_MIN_BARS
    && value <= VISUAL_ANALYSIS_MAX_BARS;
}

export function isVisualAnalysisHeatLimit(value: unknown): value is VisualAnalysisHeatLimit {
  return (VISUAL_ANALYSIS_HEAT_LIMITS as readonly unknown[]).includes(value);
}

/** A Candlestick is eligible only when it both opened before and closed by the anchor. */
export function isCompleteVisualAnalysisCandle(
  timestamp: number,
  timeframe: VisualAnalysisTimeframe,
  analysisAnchor: number,
): boolean {
  return timestamp < analysisAnchor && timestamp + timeframeMs(timeframe) <= analysisAnchor;
}

/**
 * Select from the caller's ALREADY filtered + sorted worklist. Display expansion
 * (`showAllRows`) is intentionally absent: it must never affect task selection.
 */
export function selectVisualAnalysisHeatRows<T extends HeatRow>(
  rows: readonly T[],
  limit: VisualAnalysisHeatLimit = DEFAULT_VISUAL_ANALYSIS_HEAT_LIMIT,
): T[] {
  if (!isVisualAnalysisHeatLimit(limit)) throw new Error('Invalid visual-analysis heat limit');
  return rows.slice(0, limit).map((row) => ({ ...row }));
}

export type VisualAnalysisHeatRow = HeatRow & {
  /** Optional provenance for adapters; when present it must match the run source. */
  source?: MarketDataSource;
};

export type CreateVisualAnalysisRunInput = {
  source: MarketDataSource;
  anchor: number;
  heatLimit: VisualAnalysisHeatLimit;
  heatRows: VisualAnalysisHeatRow[];
};

export type VisualBaselineMapping = {
  asset: VisualBaselineAssetId;
  source: MarketDataSource;
  /** Null is an explicit unavailable mapping, never permission to guess/fallback. */
  instrument: string | null;
};

export type VisualAnalysisObservationItem = {
  key: string;
  asset: VisualBaselineAssetId | null;
  source: MarketDataSource;
  instrument: string | null;
  origins: VisualObservationOrigin[];
  status: 'pending' | 'unavailable';
  heatRow?: HeatRow;
  unavailableReason?: string;
};

/** Browser-facing read model. Server records may carry more audit fields, but no image path is exposed. */
export type VisualAnalysisSnapshot = {
  run: {
    id: string;
    source: MarketDataSource;
    anchor: number;
    heatLimit: VisualAnalysisHeatLimit;
    status: VisualAnalysisRunStatus;
    error?: string;
  };
  items: Array<{
    id: string;
    runId: string;
    position: number;
    asset: VisualBaselineAssetId | null;
    source: MarketDataSource;
    instrument: string | null;
    origins: VisualObservationOrigin[];
    status: VisualAnalysisItemStatus;
    unavailableReason?: string;
    analysis?: VisualMarketAnalysisResult;
    viewsUsed: string[];
    errorCode?: string;
    error?: string;
  }>;
  views: Array<{
    id: string;
    runId: string;
    itemId: string;
    source: MarketDataSource;
    instrument: string;
    timeframe: VisualAnalysisTimeframe;
    requestedBars: number;
    actualBars: number;
    analysisAnchor: number;
    firstTimestamp: number;
    lastTimestamp: number;
    warning?: 'insufficient_history';
    sha256: string;
    bytes: number;
    width: number;
    height: number;
    rendererVersion: string;
    imageUrl: string;
  }>;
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
    itemConcurrencyLimit: 5;
  };
};

export type BuildVisualObservationPoolInput = {
  source: MarketDataSource;
  anchor: number;
  heatLimit: VisualAnalysisHeatLimit;
  heatRows: readonly VisualAnalysisHeatRow[];
  baselineMappings: readonly VisualBaselineMapping[];
};

/**
 * Freeze one same-source observation pool. Canonical matching is used only for
 * dedupe; the native instrument from the first heat row is retained for IO.
 */
export function buildVisualAnalysisObservationPool(input: BuildVisualObservationPoolInput): VisualAnalysisObservationItem[] {
  if (!isMarketDataSource(input.source)) throw new Error('Invalid visual-analysis source');
  if (!Number.isFinite(input.anchor) || input.anchor <= 0) throw new Error('Invalid visual-analysis anchor');
  if (!isVisualAnalysisHeatLimit(input.heatLimit)) throw new Error('Invalid visual-analysis heat limit');
  if (input.heatRows.length > input.heatLimit) throw new Error('Heat rows exceed the selected visual-analysis limit');

  const items: VisualAnalysisObservationItem[] = [];
  const byInstrument = new Map<string, VisualAnalysisObservationItem>();

  for (const row of input.heatRows) {
    if (row.source !== undefined && row.source !== input.source) {
      throw new Error(`Mixed-source heat row: ${row.instrument} belongs to ${row.source}, not ${input.source}`);
    }
    const instrument = row.instrument.trim();
    if (!instrument) throw new Error('Visual-analysis heat instrument is required');
    const canonical = canonicalInstrument(instrument);
    const key = `${input.source}:${canonical}`;
    const existing = byInstrument.get(key);
    if (existing) {
      existing.heatRow ??= { ...row };
      continue;
    }
    const item: VisualAnalysisObservationItem = {
      key,
      asset: null,
      source: input.source,
      instrument,
      origins: ['heat'],
      status: 'pending',
      heatRow: { ...row },
    };
    items.push(item);
    byInstrument.set(key, item);
  }

  for (const mapping of input.baselineMappings) {
    if (mapping.source !== input.source) {
      throw new Error(`Mixed-source baseline mapping: ${mapping.asset} belongs to ${mapping.source}, not ${input.source}`);
    }
    if (mapping.instrument === null || mapping.instrument.trim() === '') {
      items.push({
        key: `${input.source}:baseline:${mapping.asset}`,
        asset: mapping.asset,
        source: input.source,
        instrument: null,
        origins: ['baseline'],
        status: 'unavailable',
        unavailableReason: `${input.source} 没有 ${mapping.asset} 的明确基础资产映射`,
      });
      continue;
    }

    const instrument = mapping.instrument.trim();
    const canonical = canonicalInstrument(instrument);
    const key = `${input.source}:${canonical}`;
    const existing = byInstrument.get(key);
    if (existing) {
      if (!existing.origins.includes('baseline')) existing.origins.push('baseline');
      existing.asset = mapping.asset;
      continue;
    }
    const item: VisualAnalysisObservationItem = {
      key,
      asset: mapping.asset,
      source: input.source,
      instrument,
      origins: ['baseline'],
      status: 'pending',
    };
    items.push(item);
    byInstrument.set(key, item);
  }

  return items.map((item) => ({
    ...item,
    origins: [...item.origins],
    heatRow: item.heatRow ? { ...item.heatRow } : undefined,
  }));
}

/** Derive run state without hiding partial failures or turning unavailable into range. */
export function summarizeVisualAnalysisRunStatus(
  items: readonly Pick<VisualAnalysisObservationItem, 'status'>[] | readonly { status: VisualAnalysisItemStatus }[],
  cancelled = false,
): VisualAnalysisRunStatus {
  if (cancelled) return 'cancelled';
  if (items.some((item) => item.status === 'running')) return 'running';
  if (items.some((item) => item.status === 'pending')) return 'queued';
  const completed = items.filter((item) => item.status === 'completed').length;
  if (completed === 0) return 'failed';
  return completed === items.length ? 'completed' : 'partial';
}

/** Validate the render ticket and derive the exact identity metadata burned into its PNG. */
export function visualChartMetadata(input: VisualChartRenderInput): VisualChartMetadata {
  if (!input.viewId.trim()) throw new Error('Visual chart viewId is required');
  if (!isMarketDataSource(input.source)) throw new Error('Invalid visual chart source');
  if (!input.instrument.trim() || input.instrument !== input.instrument.trim()) throw new Error('Invalid visual chart instrument');
  if (!isVisualAnalysisTimeframe(input.timeframe)) throw new Error('Invalid visual chart timeframe');
  if (!isValidVisualAnalysisBars(input.requestedBars)) throw new Error('Visual chart requestedBars must be an integer from 1 to 500');
  if (!Number.isFinite(input.analysisAnchor) || input.analysisAnchor <= 0) throw new Error('Invalid visual chart analysis anchor');
  if (input.candles.length === 0) throw new Error('Visual chart requires at least one Candlestick');
  if (input.candles.length > input.requestedBars) throw new Error('Visual chart contains more Candlesticks than requested');

  let previousTimestamp = Number.NEGATIVE_INFINITY;
  for (const candle of input.candles) {
    if (candle.instrument !== input.instrument || candle.timeframe !== input.timeframe) {
      throw new Error('Visual chart Candlestick identity does not match its ticket');
    }
    if (!Number.isFinite(candle.timestamp) || candle.timestamp <= previousTimestamp) {
      throw new Error('Visual chart Candlesticks must have unique ascending timestamps');
    }
    if (!isCompleteVisualAnalysisCandle(candle.timestamp, input.timeframe, input.analysisAnchor)) {
      throw new Error('Visual chart refuses a Candlestick that was incomplete at the analysis anchor');
    }
    const prices = [candle.open, candle.high, candle.low, candle.close];
    if (prices.some((price) => !Number.isFinite(price) || price <= 0)) {
      throw new Error('Visual chart requires finite positive OHLC prices for logarithmic scale');
    }
    if (candle.high < Math.max(candle.open, candle.close) || candle.low > Math.min(candle.open, candle.close) || candle.high < candle.low) {
      throw new Error('Visual chart received inconsistent OHLC prices');
    }
    previousTimestamp = candle.timestamp;
  }

  const firstTimestamp = input.candles[0].timestamp;
  const lastTimestamp = input.candles[input.candles.length - 1].timestamp;
  return {
    viewId: input.viewId,
    source: input.source,
    instrument: input.instrument,
    timeframe: input.timeframe,
    requestedBars: input.requestedBars,
    actualBars: input.candles.length,
    analysisAnchor: input.analysisAnchor,
    firstTimestamp,
    lastTimestamp,
    warning: input.warning,
    rendererVersion: VISUAL_CHART_RENDERER_VERSION,
  };
}
