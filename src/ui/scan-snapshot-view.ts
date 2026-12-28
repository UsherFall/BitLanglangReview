import type { LevelWatchParams, LevelWatchResponse, ScanResponse, ShrinkScanParams } from '../domain/coin-scan';
import type { HeatScanPayload } from '../domain/market-heat';
import {
  SCAN_SNAPSHOT_METHODS,
  SCAN_SNAPSHOT_VERSION,
  isScanSnapshotMethod,
  type ScanSnapshot,
  type ScanSnapshotMethod,
  type ScanSnapshots,
} from '../domain/scan-snapshot';
import {
  DEFAULT_MARKET_DATA_SOURCE,
  defaultScanParams,
  isMarketDataSource,
  isScanScope,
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

export const SCAN_ACTIVE_METHOD_STORAGE_KEY = 'scan-active-method';

/** Warning shown when the snapshots endpoint cannot be read at all. */
export const SNAPSHOT_LOAD_WARNING = '上次扫描结果未能恢复，仍可手动扫描';
/** Warning shown when some persisted snapshot entries were ignored (bad/old data). */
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

export type ScanFormState = {
  scope: ScanScope;
  source: MarketDataSource;
  method: ScanSnapshotMethod;
  topN: string;
  minQuoteVolume24h: string;
  anchorInput: string;
};

function topNInput(value: number | undefined): string {
  return value === undefined ? '' : String(value);
}

function defaultsFor(source: MarketDataSource, scope: ScanScope): { topN: string; minQuoteVolume24h: string } {
  const defaults = defaultScanParams(source, scope);
  return { topN: topNInput(defaults.topN), minQuoteVolume24h: String(defaults.minQuoteVolume24h) };
}

/**
 * Rebuilds the controlled form from a snapshot. `shrink` restores its actual
 * cap / volume floor; the other methods have no visible param inputs, so they
 * keep the defaults for the snapshot's own source × scope (state only).
 * `anchorInput` is filled only for an explicit anchor — a realtime scan must
 * come back with an empty input so the next manual scan means "now".
 */
export function formFromSnapshot(snapshot: ScanSnapshot): ScanFormState {
  // 热度 only exists for crypto; an out-of-contract equity heat snapshot is
  // normalized to crypto rather than rendered under the wrong scope.
  const scope: ScanScope = snapshot.method === 'heat' ? 'crypto' : snapshot.scope;
  const source = snapshot.source;
  let topN: string;
  let minQuoteVolume24h: string;
  if (snapshot.method === 'shrink') {
    const params = snapshot.data.params;
    topN = params.topN == null ? '' : String(params.topN);
    minQuoteVolume24h = String(params.minQuoteVolume24h);
  } else {
    ({ topN, minQuoteVolume24h } = defaultsFor(source, scope));
  }
  return {
    scope,
    source,
    method: snapshot.method,
    topN,
    minQuoteVolume24h,
    anchorInput: snapshot.anchorExplicit ? toLocalDateTimeInput(snapshot.anchor) : '',
  };
}

/**
 * The snapshot usable for a method. Heat is crypto-only, so a (corrupt /
 * out-of-contract) heat snapshot recorded under equity is treated as absent
 * instead of being restored under the wrong scope.
 */
export function snapshotForMethod(snapshots: ScanSnapshots, method: ScanSnapshotMethod): ScanSnapshot | undefined {
  const snapshot = snapshots[method];
  if (!snapshot) return undefined;
  if (method === 'heat' && snapshot.scope !== 'crypto') return undefined;
  return snapshot;
}

/**
 * Initial method selection: a valid stored choice wins (remembered last-used
 * method); otherwise the newest snapshot by `savedAt`; otherwise `shrink`.
 * Heat is crypto-only, so a heat snapshot recorded under another scope is not
 * selected by recency.
 */
export function selectInitialMethod(storedMethod: string | null | undefined, snapshots: ScanSnapshots): ScanSnapshotMethod {
  if (isScanSnapshotMethod(storedMethod)) return storedMethod;
  let selected: ScanSnapshotMethod = 'shrink';
  let newest = Number.NEGATIVE_INFINITY;
  for (const method of SCAN_SNAPSHOT_METHODS) {
    const snapshot = snapshots[method];
    if (!snapshot) continue;
    if (method === 'heat' && snapshot.scope !== 'crypto') continue;
    const savedAt = Date.parse(snapshot.savedAt);
    if (Number.isFinite(savedAt) && savedAt > newest) {
      newest = savedAt;
      selected = method;
    }
  }
  return selected;
}

export type ScanHydrationInput = {
  snapshots: ScanSnapshots;
  storedMethod: string | null | undefined;
  /** `/api/scan/config` source; only used when the initial method has no snapshot. */
  configSource?: unknown;
};

export type HydratedScanState = ScanFormState & { result: ScanSnapshot | null };

/**
 * Resolves the first active entry into 选品. A snapshot for the initial method
 * restores scope/source/form/result and ignores config; otherwise the config
 * default source + default params are used and the result stays empty.
 */
export function hydrateScanWorkspace({ snapshots, storedMethod, configSource }: ScanHydrationInput): HydratedScanState {
  const method = selectInitialMethod(storedMethod, snapshots);
  const snapshot = snapshotForMethod(snapshots, method);
  if (snapshot) {
    return { ...formFromSnapshot(snapshot), result: snapshot };
  }
  const source: MarketDataSource = isMarketDataSource(configSource) ? configSource : DEFAULT_MARKET_DATA_SOURCE;
  // No persisted scope exists; a fresh workspace starts in crypto (heat is valid there).
  const scope: ScanScope = 'crypto';
  return {
    method,
    scope,
    source,
    ...defaultsFor(source, scope),
    anchorInput: '',
    result: null,
  };
}

export type ScanRequestContext = {
  method: ScanSnapshotMethod;
  scope: ScanScope;
  source: MarketDataSource;
  /** Requested anchor epoch; `null` means the request carried no explicit anchor. */
  anchor: number | null;
  /** Request parameters, used only to fill echo fields a response omitted. */
  topN?: number;
  minQuoteVolume24h?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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
 * Builds the local snapshot for a successful `/api/scan` response. The
 * snapshot envelope comes from the response where it echoes the resolved
 * context (source / scope / anchor / scannedAt); request values only fill
 * fields a response omitted. `snapshotWarning` is transient and stripped so it
 * can never be persisted later; `warnings` stay part of the result data.
 */
export function buildScanSnapshot(
  context: ScanRequestContext,
  payload: ScanResponse | LevelWatchResponse | HeatScanPayload,
  savedAt: string,
): ScanSnapshot {
  const explicitAnchor = positiveFinite(context.anchor);
  const anchorExplicit = explicitAnchor !== null;
  const fallbackSavedAt = validIsoString(savedAt) ?? new Date().toISOString();

  if (context.method === 'shrink') {
    const raw = payload as ScanResponse;
    const rawParams = (isRecord(raw.params) ? raw.params : {}) as Partial<ShrinkScanParams>;
    const scannedAt = validIsoString(raw.scannedAt) ?? fallbackSavedAt;
    const scope: ScanScope = typeof rawParams.scope === 'string' && isScanScope(rawParams.scope) ? rawParams.scope : context.scope;
    const source: MarketDataSource = isMarketDataSource(rawParams.source) ? rawParams.source : context.source;
    const anchor =
      positiveFinite(rawParams.anchor) ?? explicitAnchor ?? positiveFinite(Date.parse(scannedAt)) ?? positiveFinite(Date.parse(fallbackSavedAt)) ?? Date.now();
    const contextTopN = typeof context.topN === 'number' && Number.isFinite(context.topN) ? context.topN : undefined;
    const topN = typeof rawParams.topN === 'number' && Number.isFinite(rawParams.topN) ? rawParams.topN : contextTopN;
    const minQuoteVolume24h =
      typeof rawParams.minQuoteVolume24h === 'number' && Number.isFinite(rawParams.minQuoteVolume24h)
        ? rawParams.minQuoteVolume24h
        : typeof context.minQuoteVolume24h === 'number' && Number.isFinite(context.minQuoteVolume24h)
          ? context.minQuoteVolume24h
          : defaultScanParams(source, scope).minQuoteVolume24h;
    const params: ShrinkScanParams = {
      method: 'shrink',
      scope,
      source,
      minQuoteVolume24h,
      ...(topN === undefined ? {} : { topN }),
      anchor,
    };
    return {
      version: SCAN_SNAPSHOT_VERSION,
      method: 'shrink',
      scope,
      source,
      anchor,
      anchorExplicit,
      scannedAt,
      savedAt: fallbackSavedAt,
      data: { ...omitSnapshotWarning(raw), scannedAt, params },
    };
  }

  if (context.method === 'watch') {
    const raw = payload as LevelWatchResponse;
    const rawParams = (isRecord(raw.params) ? raw.params : {}) as Partial<LevelWatchParams>;
    const scannedAt = validIsoString(raw.scannedAt) ?? fallbackSavedAt;
    const source: MarketDataSource = isMarketDataSource(rawParams.source) ? rawParams.source : context.source;
    const anchor =
      positiveFinite(rawParams.anchor) ?? explicitAnchor ?? positiveFinite(Date.parse(scannedAt)) ?? positiveFinite(Date.parse(fallbackSavedAt)) ?? Date.now();
    const params: LevelWatchParams = { method: 'watch', source, anchor };
    return {
      version: SCAN_SNAPSHOT_VERSION,
      method: 'watch',
      scope: context.scope,
      source,
      anchor,
      anchorExplicit,
      scannedAt,
      savedAt: fallbackSavedAt,
      data: { ...omitSnapshotWarning(raw), scannedAt, params },
    };
  }

  const raw = payload as HeatScanPayload;
  const scannedAt = validIsoString(raw.scannedAt) ?? fallbackSavedAt;
  const source: MarketDataSource = isMarketDataSource(raw.source) ? raw.source : context.source;
  const anchor =
    positiveFinite(raw.anchor) ?? explicitAnchor ?? positiveFinite(Date.parse(scannedAt)) ?? positiveFinite(Date.parse(fallbackSavedAt)) ?? Date.now();
  return {
    version: SCAN_SNAPSHOT_VERSION,
    method: 'heat',
    scope: 'crypto',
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
