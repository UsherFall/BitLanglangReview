import type { HeatScanPayload } from './market-heat';
import {
  isMarketDataSource,
  isScanScope,
  type MarketDataSource,
  type ScanScope,
} from './scan-scope';

/**
 * A saved Instrument Scan result. The server owns the latest snapshot; the
 * page restores it instead of making the reviewer wait for another whole-pool
 * scan. All context needed to render the result and restore the form travels
 * with the snapshot — never derive it from the live form controls.
 *
 * 选品 now has a single method (`heat`). Legacy `shrink`/`watch` snapshots are
 * ignored silently on read and removed by the SQLite store migration.
 */
export const SCAN_SNAPSHOT_VERSION = 1 as const;

export const SCAN_SNAPSHOT_METHODS = ['heat'] as const;

export type ScanSnapshotMethod = (typeof SCAN_SNAPSHOT_METHODS)[number];

type ScanSnapshotBase = {
  version: typeof SCAN_SNAPSHOT_VERSION;
  scope: ScanScope;
  source: MarketDataSource;
  /** Resolved scan anchor (epoch ms). Always positive and finite. */
  anchor: number;
  /** True only when the request carried a valid explicit anchor. */
  anchorExplicit: boolean;
  /** When the result was produced; equals the response's scannedAt. */
  scannedAt: string;
  /** When the server stored this snapshot. */
  savedAt: string;
};

export type ScanSnapshot = ScanSnapshotBase & { method: 'heat'; data: HeatScanPayload };

/** Latest snapshot per method; a missing key means that method has none. */
export type ScanSnapshots = Partial<Record<ScanSnapshotMethod, ScanSnapshot>>;

export type ScanSnapshotsResponse = { snapshots: ScanSnapshots };

const MARKET_TIERS = ['hot', 'warm', 'neutral', 'cool', 'cold'] as const;

export function isScanSnapshotMethod(value: unknown): value is ScanSnapshotMethod {
  return typeof value === 'string' && (SCAN_SNAPSHOT_METHODS as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isNullableMetric(value: unknown): boolean {
  return value === null || value === undefined || isFiniteNumber(value);
}

function isHeatRow(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value.instrument !== 'string') return false;
  if (!isFiniteNumber(value.changePct) || !isFiniteNumber(value.windowQuoteVolume)) return false;
  if (typeof value.isReviewCoin !== 'boolean') return false;
  return isNullableMetric(value.quoteVolumeRatio20d)
    && isNullableMetric(value.rangeRatio20d)
    && isNullableMetric(value.activityScore)
    && isNullableMetric(value.recent4hVolumeIntensity);
}

function isHeatRows(value: unknown): boolean {
  return Array.isArray(value) && value.every(isHeatRow);
}

/**
 * Runtime guard for a persisted/API-delivered snapshot. It checks the complete
 * envelope and the fields the UI branches on; nested market values remain the
 * server-computed payload. A version mismatch or method/data mismatch is
 * rejected so old or corrupt snapshots can never be rendered under a wrong
 * heading.
 */
export function isScanSnapshot(value: unknown): value is ScanSnapshot {
  if (!isRecord(value)) return false;
  if (value.version !== SCAN_SNAPSHOT_VERSION) return false;
  if (!isScanSnapshotMethod(value.method)) return false;
  if (typeof value.scope !== 'string' || !isScanScope(value.scope)) return false;
  if (!isMarketDataSource(value.source)) return false;
  if (typeof value.anchor !== 'number' || !Number.isFinite(value.anchor) || value.anchor <= 0) return false;
  if (typeof value.anchorExplicit !== 'boolean') return false;
  if (!isTimestamp(value.scannedAt) || !isTimestamp(value.savedAt)) return false;
  const data = value.data;
  if (!isRecord(data)) return false;
  if (data.scannedAt !== value.scannedAt) return false;
  if (typeof data.tier !== 'string' || !(MARKET_TIERS as readonly string[]).includes(data.tier)) return false;
  if (!isRecord(data.stats) || !Array.isArray(data.topGainers) || !Array.isArray(data.topLosers)) return false;
  if (!isRecord(data.skipped) || !Array.isArray(data.warnings)) return false;
  for (const field of ['poolSize', 'coveredCount', 'medianChangePct', 'upCount', 'downCount', 'volatileCount']) {
    if (!isFiniteNumber(data.stats[field])) return false;
  }
  for (const field of ['closedCount', 'noDataCount']) {
    if (!isFiniteNumber(data.skipped[field])) return false;
  }
  if (typeof data.skipped.unmappedReviewInstrument !== 'boolean') return false;
  if (!isStringArray(data.warnings)) return false;
  if (!isHeatRows(data.topGainers) || !isHeatRows(data.topLosers)) return false;
  if (data.reviewCoin !== null && !isHeatRow(data.reviewCoin)) return false;
  if (data.source !== value.source || data.anchor !== value.anchor) return false;
  if (data.activityCandidates !== undefined && !isHeatRows(data.activityCandidates)) return false;
  if (data.activityPoolSize !== undefined && !isFiniteNumber(data.activityPoolSize)) return false;
  return true;
}

/**
 * Parses the `/api/scan/snapshots` envelope defensively. Only `heat` is a
 * current method: legacy `shrink`/`watch` keys (from an older server or
 * database) are ignored silently and never reported as malformed. A malformed
 * envelope or malformed heat entry is reported separately so the page can show
 * a non-blocking warning while still allowing a new scan.
 */
export function readScanSnapshots(value: unknown): { snapshots: ScanSnapshots; malformed: boolean } {
  if (!isRecord(value) || !isRecord(value.snapshots)) return { snapshots: {}, malformed: true };
  const snapshots: ScanSnapshots = {};
  let malformed = false;
  for (const [key, raw] of Object.entries(value.snapshots)) {
    if (!isScanSnapshotMethod(key)) continue;
    if (isScanSnapshot(raw) && raw.method === key) {
      snapshots[key] = raw;
    } else {
      malformed = true;
    }
  }
  return { snapshots, malformed };
}
