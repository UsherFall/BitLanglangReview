import type { HeatScanPayload } from '../src/domain/market-heat';
import type { ScanSnapshot } from '../src/domain/scan-snapshot';
import type { MarketDataSource, ScanScope } from '../src/domain/scan-scope';

export const SNAPSHOT_ANCHOR = Date.parse('2026-12-28T12:00:00+08:00');
export const SNAPSHOT_SCANNED_AT = '2026-12-28T04:00:30.000Z';
export const SNAPSHOT_SAVED_AT = '2026-12-28T04:00:31.000Z';

type SnapshotOptions = {
  anchor?: number;
  anchorExplicit?: boolean;
  scope?: ScanScope;
  source?: MarketDataSource;
  scannedAt?: string;
  savedAt?: string;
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

/**
 * The only shared scan snapshot fixture left: 选品 is heat-only. `scope` is
 * recorded as the form preference (crypto or equity), so both are allowed.
 */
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
  return { ...base, method: 'heat', scope: base.scope, data };
}
