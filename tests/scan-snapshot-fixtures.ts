import type { LevelWatchResponse, ScanResponse, ScanRow } from '../src/domain/coin-scan';
import type { HeatScanPayload } from '../src/domain/market-heat';
import type { ScanSnapshot } from '../src/domain/scan-snapshot';
import type { MarketDataSource, ScanScope } from '../src/domain/scan-scope';

export const SNAPSHOT_ANCHOR = Date.parse('2026-12-28T12:00:00+08:00');
export const SNAPSHOT_SCANNED_AT = '2026-12-28T04:00:30.000Z';
export const SNAPSHOT_SAVED_AT = '2026-12-28T04:00:31.000Z';

export function makeScanRow(overrides: Partial<ScanRow> = {}): ScanRow {
  return {
    instrument: 'BTCUSDT',
    lastPrice: 100,
    change24h: 1.5,
    quoteVolume24h: 1_000_000,
    levelAlerts: { '1m': null, '5m': null, '15m': null, '1H': null, '4H': null, '1D': null, '1W': null, '1M': null },
    alertTimeframes: [],
    drawnLineCount: 0,
    drawnTimeframes: [],
    coarse: {
      pass: true,
      rangePct: 0.2,
      netPct: 0.05,
      posRange: 0.5,
      rangePctThreshold: 0.3,
      netPctThreshold: 0.1,
    },
    ...overrides,
  };
}

type SnapshotOptions = {
  anchor?: number;
  anchorExplicit?: boolean;
  scope?: ScanScope;
  source?: MarketDataSource;
  scannedAt?: string;
  savedAt?: string;
  rows?: ScanRow[];
};

function snapshotBase(options: SnapshotOptions) {
  return {
    version: 1 as const,
    scope: options.scope ?? ('crypto' as ScanScope),
    source: options.source ?? ('bitget' as MarketDataSource),
    anchor: options.anchor ?? SNAPSHOT_ANCHOR,
    anchorExplicit: options.anchorExplicit ?? false,
    scannedAt: options.scannedAt ?? SNAPSHOT_SCANNED_AT,
    savedAt: options.savedAt ?? SNAPSHOT_SAVED_AT,
  };
}

export function makeShrinkSnapshot(options: SnapshotOptions & { topN?: number; minQuoteVolume24h?: number } = {}): Extract<ScanSnapshot, { method: 'shrink' }> {
  const base = snapshotBase(options);
  const data: ScanResponse = {
    scanned: options.rows ?? [makeScanRow()],
    qualifiedCount: (options.rows ?? [makeScanRow()]).length,
    params: {
      method: 'shrink',
      scope: base.scope,
      source: base.source,
      minQuoteVolume24h: options.minQuoteVolume24h ?? 100000,
      anchor: base.anchor,
      ...(options.topN === undefined ? {} : { topN: options.topN }),
    },
    scannedAt: base.scannedAt,
    coarse: {
      windowDays: 23,
      pctRange: 0.7370689655172413,
      pctNet: 0.4849137931034483,
      poolSize: 1,
      rangePctThreshold: 0.3,
      netPctThreshold: 0.1,
      candidates: 1,
    },
  };
  return { ...base, method: 'shrink', data };
}

export function makeWatchSnapshot(options: SnapshotOptions = {}): Extract<ScanSnapshot, { method: 'watch' }> {
  const base = snapshotBase(options);
  const data: LevelWatchResponse = {
    scanned: options.rows ?? [makeScanRow({ instrument: 'BTCUSDT', coarse: undefined })],
    params: { method: 'watch', source: base.source, anchor: base.anchor },
    scannedAt: base.scannedAt,
  };
  return { ...base, method: 'watch', data };
}

export function makeHeatSnapshot(options: SnapshotOptions = {}): Extract<ScanSnapshot, { method: 'heat' }> {
  const base = snapshotBase(options);
  const data: HeatScanPayload = {
    source: base.source,
    anchor: base.anchor,
    scannedAt: base.scannedAt,
    tier: 'neutral',
    stats: {
      poolSize: 1,
      coveredCount: 1,
      medianChangePct: 0.2,
      upCount: 1,
      downCount: 0,
      volatileCount: 0,
    },
    topGainers: [],
    topLosers: [],
    activityCandidates: [],
    activityPoolSize: 0,
    reviewCoin: null,
    skipped: { closedCount: 0, noDataCount: 0, unmappedReviewInstrument: false },
    warnings: [],
  };
  return { ...base, method: 'heat', scope: 'crypto', data };
}
