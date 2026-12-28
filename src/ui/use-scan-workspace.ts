import { useEffect, useRef, useState } from 'react';
import type { LevelWatchResponse, ScanResponse } from '../domain/coin-scan';
import type { HeatScanPayload } from '../domain/market-heat';
import {
  readScanSnapshots,
  type ScanSnapshot,
  type ScanSnapshotMethod,
  type ScanSnapshots,
} from '../domain/scan-snapshot';
import {
  DEFAULT_MARKET_DATA_SOURCE,
  defaultScanParams,
  isMarketDataSource,
  type MarketDataSource,
  type ScanScope,
} from '../domain/scan-scope';
import {
  SCAN_ACTIVE_METHOD_STORAGE_KEY,
  SNAPSHOT_LOAD_WARNING,
  SNAPSHOT_PARTIAL_WARNING,
  buildScanSnapshot,
  collectScanWarnings,
  formFromSnapshot,
  hydrateScanWorkspace,
  snapshotForMethod,
  type ScanFormState,
} from './scan-snapshot-view';

/**
 * Workspace state for 选品: the controlled form, the currently displayed
 * snapshot, the per-method snapshot map, hydration from
 * `/api/scan/snapshots`, and the manual scan request.
 *
 * Hydration only reads the saved snapshots/config — it NEVER calls
 * `/api/scan`. A request runs only from the user's `scan()`, and a failed
 * request never drops the displayed result or the local snapshot map.
 */
export type ScanWorkspace = {
  /** First snapshot read has completed (successfully or with a degraded empty map). */
  ready: boolean;
  hydrationWarning: string | null;
  snapshots: ScanSnapshots;
  /** The snapshot currently shown; may differ from the latest one in `snapshots`. */
  result: ScanSnapshot | null;
  method: ScanSnapshotMethod;
  scope: ScanScope;
  source: MarketDataSource;
  topN: string;
  minQuoteVolume24h: string;
  anchorInput: string;
  scanning: boolean;
  error: string | null;
  warnings: string[];
  changeMethod: (method: ScanSnapshotMethod) => void;
  changeScope: (scope: ScanScope) => void;
  changeSource: (source: MarketDataSource) => void;
  setTopN: (value: string) => void;
  setMinQuoteVolume24h: (value: string) => void;
  setAnchorInput: (value: string) => void;
  scan: () => Promise<void>;
};

function readStoredActiveMethod(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage.getItem(SCAN_ACTIVE_METHOD_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeActiveMethod(method: ScanSnapshotMethod): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, method);
  } catch {
    // Storage can be unavailable or full; the selection still works for this page.
  }
}

async function fetchScanSnapshots(): Promise<{ snapshots: ScanSnapshots; warning: string | null }> {
  try {
    const response = await fetch('/api/scan/snapshots');
    if (!response.ok) return { snapshots: {}, warning: SNAPSHOT_LOAD_WARNING };
    const body: unknown = await response.json();
    const parsed = readScanSnapshots(body);
    return {
      snapshots: parsed.snapshots,
      warning: parsed.malformed ? SNAPSHOT_PARTIAL_WARNING : null,
    };
  } catch {
    return { snapshots: {}, warning: SNAPSHOT_LOAD_WARNING };
  }
}

async function fetchConfigSource(): Promise<MarketDataSource | null> {
  try {
    const response = await fetch('/api/scan/config');
    if (!response.ok) return null;
    const body = (await response.json()) as { source?: unknown } | null;
    return isMarketDataSource(body?.source) ? body.source : null;
  } catch {
    // Offline / missing endpoint / no fetch at all: keep the shared default source.
    return null;
  }
}

export function useScanWorkspace(active: boolean): ScanWorkspace {
  const initialDefaults = defaultScanParams(DEFAULT_MARKET_DATA_SOURCE, 'crypto');
  const initialTopN = initialDefaults.topN === undefined ? '' : String(initialDefaults.topN);

  const [ready, setReady] = useState(false);
  const [hydrationWarning, setHydrationWarning] = useState<string | null>(null);
  const [snapshots, setSnapshotsState] = useState<ScanSnapshots>({});
  const [result, setResult] = useState<ScanSnapshot | null>(null);
  const [method, setMethodState] = useState<ScanSnapshotMethod>('shrink');
  const [scope, setScopeState] = useState<ScanScope>('crypto');
  const [source, setSourceState] = useState<MarketDataSource>(DEFAULT_MARKET_DATA_SOURCE);
  const [topN, setTopNState] = useState<string>(initialTopN);
  const [minQuoteVolume24h, setMinQuoteVolumeState] = useState<string>(String(initialDefaults.minQuoteVolume24h));
  const [anchorInput, setAnchorInputState] = useState<string>('');
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  // Latest-value mirrors: event handlers and the async scan continuation must
  // see the values the user just chose even before the next effect flush.
  const methodRef = useRef<ScanSnapshotMethod>('shrink');
  const scopeRef = useRef<ScanScope>('crypto');
  const sourceRef = useRef<MarketDataSource>(DEFAULT_MARKET_DATA_SOURCE);
  const topNRef = useRef<string>(initialTopN);
  const minQuoteVolumeRef = useRef<string>(String(initialDefaults.minQuoteVolume24h));
  const anchorInputRef = useRef<string>('');
  const snapshotsRef = useRef<ScanSnapshots>({});
  // Incremented for every request; only the winning token may change the
  // displayed result / error / warnings / scanning state.
  const scanTokenRef = useRef(0);
  // Newest token started for each method; an older method's response may still
  // refresh that method's snapshot map, but it can never beat a newer request
  // for the same method.
  const latestMethodTokenRef = useRef<Record<ScanSnapshotMethod, number>>({ shrink: 0, watch: 0, heat: 0 });
  const mountedRef = useRef(true);
  const hydrationStartedRef = useRef(false);
  const hydrationAppliedRef = useRef(false);
  const hydrationRunRef = useRef(0);

  function commitMethod(next: ScanSnapshotMethod): void {
    methodRef.current = next;
    setMethodState(next);
  }

  function commitScope(next: ScanScope): void {
    scopeRef.current = next;
    setScopeState(next);
  }

  function commitSource(next: MarketDataSource): void {
    sourceRef.current = next;
    setSourceState(next);
  }

  function commitSnapshots(next: ScanSnapshots): void {
    snapshotsRef.current = next;
    setSnapshotsState(next);
  }

  function commitTopN(value: string): void {
    topNRef.current = value;
    setTopNState(value);
  }

  function commitMinQuoteVolume24h(value: string): void {
    minQuoteVolumeRef.current = value;
    setMinQuoteVolumeState(value);
  }

  function commitAnchorInput(value: string): void {
    anchorInputRef.current = value;
    setAnchorInputState(value);
  }

  /** Applies a complete restored form snapshot (hydrate / 切换方法). */
  function applyForm(form: ScanFormState): void {
    commitMethod(form.method);
    commitScope(form.scope);
    commitSource(form.source);
    commitTopN(form.topN);
    commitMinQuoteVolume24h(form.minQuoteVolume24h);
    commitAnchorInput(form.anchorInput);
  }

  /** Re-derives the two shrink param inputs for the given source × scope. */
  function applyDefaults(nextSource: MarketDataSource, nextScope: ScanScope): void {
    const defaults = defaultScanParams(nextSource, nextScope);
    commitTopN(defaults.topN === undefined ? '' : String(defaults.topN));
    commitMinQuoteVolume24h(String(defaults.minQuoteVolume24h));
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // First entry into 选品: read saved snapshots + server default source in
  // parallel. The cleanup invalidates this run (StrictMode replays the effect
  // setup → cleanup → setup, so an unapplied run must let the next setup read
  // again); once applied, leaving / re-entering 选品 keeps the in-memory state
  // and does NOT read or scan again.
  useEffect(() => {
    if (!active || hydrationStartedRef.current) return;
    hydrationStartedRef.current = true;
    const run = ++hydrationRunRef.current;
    let cancelled = false;
    void (async () => {
      const [snapshotOutcome, configSource] = await Promise.all([fetchScanSnapshots(), fetchConfigSource()]);
      if (cancelled || hydrationRunRef.current !== run || !mountedRef.current) return;
      hydrationAppliedRef.current = true;
      commitSnapshots(snapshotOutcome.snapshots);
      const hydrated = hydrateScanWorkspace({
        snapshots: snapshotOutcome.snapshots,
        storedMethod: readStoredActiveMethod(),
        configSource,
      });
      applyForm(hydrated);
      setResult(hydrated.result);
      setHydrationWarning(snapshotOutcome.warning);
      setScanning(false);
      setError(null);
      // Warnings are part of the saved result (for example rate-limit
      // backoffs), so a restored snapshot must show them exactly as before.
      setWarnings(hydrated.result ? collectScanWarnings(hydrated.result.data) : []);
      setReady(true);
    })();
    return () => {
      cancelled = true;
      if (!hydrationAppliedRef.current) hydrationStartedRef.current = false;
    };
    // Only `active` matters: hydration runs at most once per mount and never on
    // form/method changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  function changeMethod(next: ScanSnapshotMethod): void {
    if (next === methodRef.current) return;
    storeActiveMethod(next);
    commitMethod(next);
    setError(null);
    setWarnings([]);
    // A scan for the old method may still be in flight in the background; it
    // will refresh its own map entry when it lands, but the new method's
    // button is not "扫描中" and can issue its own request.
    setScanning(false);
    const snapshot = snapshotForMethod(snapshotsRef.current, next);
    if (snapshot) {
      applyForm(formFromSnapshot(snapshot));
      setResult(snapshot);
      setWarnings(collectScanWarnings(snapshot.data));
      return;
    }
    const nextScope: ScanScope = next === 'heat' ? 'crypto' : scopeRef.current;
    commitScope(nextScope);
    applyDefaults(sourceRef.current, nextScope);
    commitAnchorInput('');
    setResult(null);
  }

  function changeScope(next: ScanScope): void {
    if (next === scopeRef.current) return;
    commitScope(next);
    applyDefaults(sourceRef.current, next);
    // A result belongs to the scope it was scanned in; the saved snapshots are
    // left untouched (a refresh restores the last successful scan).
    setResult(null);
    setError(null);
    setWarnings([]);
    setScanning(false);
    if (next === 'equity' && methodRef.current === 'heat') {
      // 热度 is crypto-only: switching to equities drops back to 主升浪候选.
      commitMethod('shrink');
      storeActiveMethod('shrink');
    }
  }

  function changeSource(next: MarketDataSource): void {
    if (next === sourceRef.current) return;
    commitSource(next);
    applyDefaults(next, scopeRef.current);
    // The displayed result keeps its own source context; switching the venue
    // only changes what the next manual scan will request.
    setError(null);
  }

  async function scan(): Promise<void> {
    const methodAtStart = methodRef.current;
    const scopeAtStart = scopeRef.current;
    const sourceAtStart = sourceRef.current;
    const topNAtStart = topNRef.current;
    const minQuoteAtStart = minQuoteVolumeRef.current;
    const anchorInputAtStart = anchorInputRef.current;

    if (methodAtStart === 'shrink') {
      if (minQuoteAtStart.trim() === '' || !Number.isFinite(Number(minQuoteAtStart))) {
        setError('参数无效,请检查');
        return;
      }
      // 扫描数量留空 = 全池(合法); 填了就必须是 >= 1 的有限数。
      if (topNAtStart.trim() !== '' && !(Number.isFinite(Number(topNAtStart)) && Number(topNAtStart) >= 1)) {
        setError('参数无效,请检查');
        return;
      }
    }
    const trimmedAnchor = anchorInputAtStart.trim();
    const anchorEpoch = trimmedAnchor === '' ? null : Date.parse(trimmedAnchor);
    if (trimmedAnchor !== '' && !Number.isFinite(anchorEpoch)) {
      setError('时间点无效,请检查');
      return;
    }
    const requestedAnchor = anchorEpoch !== null && Number.isFinite(anchorEpoch) ? anchorEpoch : null;

    const token = scanTokenRef.current + 1;
    scanTokenRef.current = token;
    latestMethodTokenRef.current[methodAtStart] = token;
    setScanning(true);
    setError(null);
    setWarnings([]);

    try {
      const query = new URLSearchParams({ method: methodAtStart, scope: scopeAtStart, source: sourceAtStart });
      if (methodAtStart === 'shrink') {
        // 留空 = 不发 topN = 全池。
        if (topNAtStart.trim() !== '') query.set('topN', topNAtStart);
        query.set('minQuoteVolume24h', minQuoteAtStart);
      }
      if (requestedAnchor !== null) query.set('anchor', String(requestedAnchor));
      const response = await fetch(`/api/scan?${query.toString()}`);
      const payload = (await response.json()) as (ScanResponse | LevelWatchResponse | HeatScanPayload) & { error?: string };
      if (!response.ok) throw new Error(payload.error || '扫描失败');
      if (!mountedRef.current) return;

      const savedAt = new Date().toISOString();
      const snapshot = buildScanSnapshot(
        {
          method: methodAtStart,
          scope: scopeAtStart,
          source: sourceAtStart,
          anchor: requestedAnchor,
          topN: methodAtStart === 'shrink' && topNAtStart.trim() !== '' ? Number(topNAtStart) : undefined,
          minQuoteVolume24h: methodAtStart === 'shrink' ? Number(minQuoteAtStart) : undefined,
        },
        payload,
        savedAt,
      );

      // Refresh this method's saved snapshot even when the user has already
      // switched away — unless a newer request for the SAME method started.
      if (latestMethodTokenRef.current[methodAtStart] === token) {
        commitSnapshots({ ...snapshotsRef.current, [methodAtStart]: snapshot });
      }
      // Show the result only if this is still the active request and the form
      // still describes the same method/scope. A newer request, or a method /
      // scope switch, owns the display now.
      if (scanTokenRef.current === token && methodRef.current === methodAtStart && scopeRef.current === scopeAtStart) {
        setResult(snapshot);
        setHydrationWarning(null);
        setWarnings(collectScanWarnings(payload));
        setError(null);
        setScanning(false);
      }
    } catch (scanError) {
      if (!mountedRef.current) return;
      // A stale response (superseded request or another method now shown) must
      // not overwrite the current result, error, warnings or scanning flag.
      if (scanTokenRef.current !== token) return;
      if (methodRef.current !== methodAtStart || scopeRef.current !== scopeAtStart) return;
      setError(scanError instanceof Error ? scanError.message : '扫描失败');
      setScanning(false);
    }
  }

  return {
    ready,
    hydrationWarning,
    snapshots,
    result,
    method,
    scope,
    source,
    topN,
    minQuoteVolume24h,
    anchorInput,
    scanning,
    error,
    warnings,
    changeMethod,
    changeScope,
    changeSource,
    setTopN: commitTopN,
    setMinQuoteVolume24h: commitMinQuoteVolume24h,
    setAnchorInput: commitAnchorInput,
    scan,
  };
}
