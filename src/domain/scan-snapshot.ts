import { scanTimeframes, type LevelWatchResponse, type ScanResponse } from './coin-scan';
import type { HeatScanPayload } from './market-heat';
import {
  isMarketDataSource,
  isScanScope,
  type MarketDataSource,
  type ScanScope,
} from './scan-scope';

/**
 * A saved Instrument Scan result. The server owns the latest snapshot per
 * method; the page restores it instead of making the reviewer wait for another
 * whole-pool scan. All context needed to render the result and restore the form
 * travels with the snapshot — never derive it from the live form controls.
 */
export const SCAN_SNAPSHOT_VERSION = 1 as const;

export const SCAN_SNAPSHOT_METHODS = ['shrink', 'watch', 'heat'] as const;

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

export type ScanSnapshot =
  | (ScanSnapshotBase & { method: 'shrink'; data: ScanResponse })
  | (ScanSnapshotBase & { method: 'watch'; data: LevelWatchResponse })
  | (ScanSnapshotBase & { method: 'heat'; data: HeatScanPayload });

/** Latest snapshot per method; a missing key means that method has none. */
export type ScanSnapshots = Partial<Record<ScanSnapshotMethod, ScanSnapshot>>;

export type ScanSnapshotsResponse = { snapshots: ScanSnapshots };

const MARKET_TIERS = ['hot', 'warm', 'neutral', 'cool', 'cold'] as const;
const ALERT_STATES = ['alert', 'watch', 'far'] as const;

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

function isOptionalStringArray(value: unknown): boolean {
  return value === undefined || isStringArray(value);
}

/** The subset of a LevelAlert the results surface reads (the line payload is opaque here). */
function isAlertOrNull(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value)) return false;
  return isFiniteNumber(value.distancePct)
    && isFiniteNumber(value.scalePct)
    && isFiniteNumber(value.ratio)
    && typeof value.state === 'string'
    && (ALERT_STATES as readonly string[]).includes(value.state);
}

function isScanRow(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value.instrument !== 'string') return false;
  if (!isFiniteNumber(value.lastPrice) || !isFiniteNumber(value.change24h) || !isFiniteNumber(value.quoteVolume24h)) return false;
  if (!isFiniteNumber(value.drawnLineCount)) return false;
  if (!isRecord(value.levelAlerts)) return false;
  for (const timeframe of scanTimeframes) {
    if (!isAlertOrNull(value.levelAlerts[timeframe])) return false;
  }
  if (!isStringArray(value.alertTimeframes) || !isStringArray(value.drawnTimeframes)) return false;
  if (value.coarse !== undefined) {
    if (!isRecord(value.coarse)) return false;
    if (!isFiniteNumber(value.coarse.rangePct) || !isFiniteNumber(value.coarse.netPct) || !isFiniteNumber(value.coarse.posRange)) return false;
    if (!isFiniteNumber(value.coarse.rangePctThreshold) || !isFiniteNumber(value.coarse.netPctThreshold)) return false;
  }
  return true;
}

function isScanRows(value: unknown): boolean {
  return Array.isArray(value) && value.every(isScanRow);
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
  if (value.method === 'shrink') {
    if (!isRecord(data.params) || data.params.method !== 'shrink') return false;
    if (data.params.scope !== value.scope || data.params.source !== value.source || data.params.anchor !== value.anchor) return false;
    if (!isFiniteNumber(data.params.minQuoteVolume24h)) return false;
    if (data.params.topN !== undefined && !isFiniteNumber(data.params.topN)) return false;
    if (!isScanRows(data.scanned)) return false;
    return isOptionalStringArray(data.warnings)
      && isOptionalStringArray(data.skippedInstruments)
      && isOptionalStringArray(data.failedInstruments)
      && isOptionalStringArray(data.levelScaleNotes);
  }
  if (value.method === 'watch') {
    if (!isRecord(data.params) || data.params.method !== 'watch') return false;
    if (data.params.source !== value.source || data.params.anchor !== value.anchor) return false;
    if (!isScanRows(data.scanned)) return false;
    return isOptionalStringArray(data.warnings)
      && isOptionalStringArray(data.failedInstruments)
      && isOptionalStringArray(data.missingInstruments)
      && isOptionalStringArray(data.levelScaleNotes);
  }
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
 * Parses the `/api/scan/snapshots` envelope defensively. Unknown/malformed
 * entries are skipped; a malformed envelope is reported separately so the page
 * can show a non-blocking warning while still allowing a new scan.
 */
export function readScanSnapshots(value: unknown): { snapshots: ScanSnapshots; malformed: boolean } {
  if (!isRecord(value) || !isRecord(value.snapshots)) return { snapshots: {}, malformed: true };
  const snapshots: ScanSnapshots = {};
  let malformed = false;
  for (const [key, raw] of Object.entries(value.snapshots)) {
    if (!isScanSnapshotMethod(key)) {
      malformed = true;
      continue;
    }
    if (isScanSnapshot(raw) && raw.method === key) {
      snapshots[key] = raw;
    } else {
      malformed = true;
    }
  }
  return { snapshots, malformed };
}
