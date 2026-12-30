import type { HeatScanPayload } from '../domain/market-heat';
import {
  SCAN_SNAPSHOT_VERSION,
  type ScanSnapshot,
  type ScanSnapshots,
} from '../domain/scan-snapshot';
import {
  DEFAULT_MARKET_DATA_SOURCE,
  isMarketDataSource,
  type MarketDataSource,
  type ScanScope,
} from '../domain/scan-scope';

/**
 * Pure view/label helpers for scan snapshots. A restored scan must describe
 * itself from the snapshot — never from the live form controls — so all of
 * these functions take the snapshot (or the response about to become one) and
 * never read React state or `Date.now()` for the "when" labels.
 */

export const SCAN_SCOPE_LABELS: Record<ScanScope, string> = { crypto: '加密', equity: '股票' };
export const SCAN_SOURCE_LABELS: Record<MarketDataSource, string> = { binance: '币安', okx: 'OKX', bitget: 'Bitget' };

/** Warning shown when the snapshots endpoint cannot be read at all. */
export const SNAPSHOT_LOAD_WARNING = '上次扫描结果未能恢复，仍可手动扫描';
/** Warning shown when some persisted snapshot entries were ignored (bad data). */
export const SNAPSHOT_PARTIAL_WARNING = '部分上次扫描结果无效，已忽略';

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local `YYYY-MM-DD HH:mm` — the same wall-clock format the old panel showed. */
export function localDateTimeLabel(epochMs: number): string {
  const date = new Date(epochMs);
  if (!Number.isFinite(date.getTime())) return '—';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Value of an `<input type="datetime-local">` for an epoch, in local time. */
export function toLocalDateTimeInput(epochMs: number): string {
  const date = new Date(epochMs);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export type SnapshotAnchorView = Pick<ScanSnapshot, 'anchor' | 'anchorExplicit'>;
export type SnapshotContextView = Pick<ScanSnapshot, 'scannedAt' | 'source' | 'anchor' | 'anchorExplicit'>;

/**
 * How the scan's time is described: an explicit anchor stays an anchor, a
 * realtime scan becomes its actual "扫描时点". The old 「当前」 wording is gone
 * on purpose — a restored result must never read as a freshly scanned one.
 */
export function anchorScanLabel(snapshot: SnapshotAnchorView): string {
  const stamp = localDateTimeLabel(snapshot.anchor);
  return snapshot.anchorExplicit ? `锚点 ${stamp}` : `扫描时点 ${stamp}`;
}

/**
 * One-line, self-describing context for a result:
 * `扫描于 <scannedAt> · <source> · <锚点/扫描时点>`. The time always comes from
 * `snapshot.scannedAt`; `Date.now()` is never used here.
 */
export function snapshotContextLabel(snapshot: SnapshotContextView): string {
  const scannedAt = Date.parse(snapshot.scannedAt);
  const source = SCAN_SOURCE_LABELS[snapshot.source] ?? snapshot.source;
  return `扫描于 ${localDateTimeLabel(scannedAt)} · ${source} · ${anchorScanLabel(snapshot)}`;
}

/** The controlled 选品 form: heat is the only method, scope is a recorded preference. */
export type ScanFormState = {
  scope: ScanScope;
  source: MarketDataSource;
  anchorInput: string;
};

/**
 * Rebuilds the controlled form from the heat snapshot. `scope` is restored
 * as recorded (it is a preference, not a filter); `anchorInput` is filled only
 * for an explicit anchor — a realtime scan must come back with an empty input
 * so the next manual scan means "now".
 */
export function formFromSnapshot(snapshot: ScanSnapshot): ScanFormState {
  return {
    scope: snapshot.scope,
    source: snapshot.source,
    anchorInput: snapshot.anchorExplicit ? toLocalDateTimeInput(snapshot.anchor) : '',
  };
}

export type ScanHydrationInput = {
  snapshots: ScanSnapshots;
  /** `/api/scan/config` source; only used when there is no heat snapshot. */
  configSource?: unknown;
};

export type HydratedScanState = ScanFormState & { result: ScanSnapshot | null };

/**
 * Resolves the first active entry into 选品. A saved heat snapshot restores
 * scope/source/form/result and ignores config; otherwise the config default
 * source is used and the result stays empty.
 */
export function hydrateScanWorkspace({ snapshots, configSource }: ScanHydrationInput): HydratedScanState {
  const snapshot = snapshots.heat;
  if (snapshot) {
    return { ...formFromSnapshot(snapshot), result: snapshot };
  }
  const source: MarketDataSource = isMarketDataSource(configSource) ? configSource : DEFAULT_MARKET_DATA_SOURCE;
  return {
    scope: 'crypto',
    source,
    anchorInput: '',
    result: null,
  };
}

export type ScanRequestContext = {
  /** The scope selected for the request; recorded in the snapshot envelope. */
  scope: ScanScope;
  source: MarketDataSource;
  /** Requested anchor epoch; `null` means the request carried no explicit anchor. */
  anchor: number | null;
};

function positiveFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function validIsoString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value)) ? value : null;
}

function omitSnapshotWarning<T extends { snapshotWarning?: unknown }>(data: T): Omit<T, 'snapshotWarning'> {
  const { snapshotWarning: _snapshotWarning, ...rest } = data;
  return rest;
}

/**
 * Builds the local snapshot for a successful `/api/scan` heat response. The
 * snapshot envelope comes from the response where it echoes the resolved
 * context (source / anchor / scannedAt); request values fill fields a response
 * omitted. `scope` always records the form preference the request was sent
 * with. `snapshotWarning` is transient and stripped so it can never be
 * persisted later; `warnings` stay part of the result data.
 */
export function buildScanSnapshot(
  context: ScanRequestContext,
  payload: HeatScanPayload,
  savedAt: string,
): ScanSnapshot {
  const explicitAnchor = positiveFinite(context.anchor);
  const anchorExplicit = explicitAnchor !== null;
  const fallbackSavedAt = validIsoString(savedAt) ?? new Date().toISOString();
  const raw = payload;
  const scannedAt = validIsoString(raw.scannedAt) ?? fallbackSavedAt;
  const source: MarketDataSource = isMarketDataSource(raw.source) ? raw.source : context.source;
  const anchor =
    positiveFinite(raw.anchor) ?? explicitAnchor ?? positiveFinite(Date.parse(scannedAt)) ?? positiveFinite(Date.parse(fallbackSavedAt)) ?? Date.now();
  return {
    version: SCAN_SNAPSHOT_VERSION,
    method: 'heat',
    scope: context.scope,
    source,
    anchor,
    anchorExplicit,
    scannedAt,
    savedAt: fallbackSavedAt,
    data: { ...omitSnapshotWarning(raw), scannedAt, source, anchor },
  };
}

/** `data.warnings` followed by the transient `snapshotWarning` (if any). */
export function collectScanWarnings(payload: { warnings?: unknown; snapshotWarning?: unknown }): string[] {
  const warnings: string[] = [];
  if (Array.isArray(payload.warnings)) {
    for (const warning of payload.warnings) {
      if (typeof warning === 'string') warnings.push(warning);
    }
  }
  if (typeof payload.snapshotWarning === 'string' && payload.snapshotWarning.trim() !== '') {
    warnings.push(payload.snapshotWarning);
  }
  return warnings;
}
