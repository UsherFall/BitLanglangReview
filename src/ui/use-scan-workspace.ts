import { useEffect, useRef, useState } from 'react';
import type { HeatScanPayload } from '../domain/market-heat';
import {
  readScanSnapshots,
  type ScanSnapshot,
  type ScanSnapshots,
} from '../domain/scan-snapshot';
import {
  DEFAULT_MARKET_DATA_SOURCE,
  isMarketDataSource,
  type MarketDataSource,
  type ScanScope,
} from '../domain/scan-scope';
import {
  SNAPSHOT_LOAD_WARNING,
  SNAPSHOT_PARTIAL_WARNING,
  buildScanSnapshot,
  collectScanWarnings,
  hydrateScanWorkspace,
  type ScanFormState,
} from './scan-snapshot-view';

/**
 * Workspace state for 选品: the controlled form, the currently displayed
 * heat snapshot, hydration from `/api/scan/snapshots`, and the manual scan
 * request. Heat is the only scan method.
 *
 * Hydration only reads the saved snapshot/config — it NEVER calls `/api/scan`.
 * A request runs only from the user's `scan()`, and a failed request never
 * drops the displayed result or its warnings.
 */
export type ScanWorkspace = {
  /** First snapshot read has completed (successfully or with a degraded empty result). */
  ready: boolean;
  hydrationWarning: string | null;
  /** The snapshot currently shown. */
  result: ScanSnapshot | null;
  scope: ScanScope;
  source: MarketDataSource;
  anchorInput: string;
  scanning: boolean;
  error: string | null;
  warnings: string[];
  changeScope: (scope: ScanScope) => void;
  changeSource: (source: MarketDataSource) => void;
  setAnchorInput: (value: string) => void;
  scan: () => Promise<void>;
};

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
  const [ready, setReady] = useState(false);
  const [hydrationWarning, setHydrationWarning] = useState<string | null>(null);
  const [result, setResult] = useState<ScanSnapshot | null>(null);
  const [scope, setScopeState] = useState<ScanScope>('crypto');
  const [source, setSourceState] = useState<MarketDataSource>(DEFAULT_MARKET_DATA_SOURCE);
  const [anchorInput, setAnchorInputState] = useState<string>('');
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  // Latest-value mirrors: event handlers and the async scan continuation must
  // see the values the user just chose even before the next effect flush.
  const scopeRef = useRef<ScanScope>('crypto');
  const sourceRef = useRef<MarketDataSource>(DEFAULT_MARKET_DATA_SOURCE);
  const anchorInputRef = useRef<string>('');
  // Warnings that belong to the displayed result (restored snapshot or last
  // successful scan); a failed scan restores these, even if a newer scan had
  // already cleared the visible warnings while in flight.
  const settledWarningsRef = useRef<string[]>([]);
  // Incremented for every request; only the newest request may change the
  // displayed result / error / warnings / scanning state.
  const scanTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const hydrationStartedRef = useRef(false);
  const hydrationAppliedRef = useRef(false);
  const hydrationRunRef = useRef(0);

  function commitScope(next: ScanScope): void {
    scopeRef.current = next;
    setScopeState(next);
  }

  function commitSource(next: MarketDataSource): void {
    sourceRef.current = next;
    setSourceState(next);
  }

  function commitAnchorInput(value: string): void {
    anchorInputRef.current = value;
    setAnchorInputState(value);
  }

  function commitWarnings(next: string[]): void {
    setWarnings(next);
  }

  function commitSettledWarnings(next: string[]): void {
    settledWarningsRef.current = next;
    commitWarnings(next);
  }

  /** Applies a complete restored form snapshot (hydration only). */
  function applyForm(form: ScanFormState): void {
    commitScope(form.scope);
    commitSource(form.source);
    commitAnchorInput(form.anchorInput);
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
      const hydrated = hydrateScanWorkspace({
        snapshots: snapshotOutcome.snapshots,
        configSource,
      });
      applyForm(hydrated);
      setResult(hydrated.result);
      setHydrationWarning(snapshotOutcome.warning);
      setScanning(false);
      setError(null);
      // Warnings are part of the saved result (for example rate-limit
      // backoffs), so a restored snapshot must show them exactly as before.
      commitSettledWarnings(hydrated.result ? collectScanWarnings(hydrated.result.data) : []);
      setReady(true);
    })();
    return () => {
      cancelled = true;
      if (!hydrationAppliedRef.current) hydrationStartedRef.current = false;
    };
    // Only `active` matters: hydration runs at most once per mount and never on
    // form changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  function changeScope(next: ScanScope): void {
    if (next === scopeRef.current) return;
    commitScope(next);
    // scope is only a preference for this heat scan: keep the displayed
    // result/warnings (and any open chart-review drawer) intact.
    setError(null);
  }

  function changeSource(next: MarketDataSource): void {
    if (next === sourceRef.current) return;
    commitSource(next);
    // The displayed result keeps its own source context; switching the venue
    // only changes what the next manual scan will request.
    setError(null);
  }

  async function scan(): Promise<void> {
    const scopeAtStart = scopeRef.current;
    const sourceAtStart = sourceRef.current;
    const anchorInputAtStart = anchorInputRef.current;
    // Warnings belong to the displayed result: clear them while the new scan
    // is in flight, but restore them if this request fails.
    const warningsAtStart = settledWarningsRef.current;

    const trimmedAnchor = anchorInputAtStart.trim();
    const anchorEpoch = trimmedAnchor === '' ? null : Date.parse(trimmedAnchor);
    if (trimmedAnchor !== '' && !Number.isFinite(anchorEpoch)) {
      setError('时间点无效,请检查');
      return;
    }
    const requestedAnchor = anchorEpoch !== null && Number.isFinite(anchorEpoch) ? anchorEpoch : null;

    const token = scanTokenRef.current + 1;
    scanTokenRef.current = token;
    setScanning(true);
    setError(null);
    commitWarnings([]);

    try {
      const query = new URLSearchParams({ method: 'heat', scope: scopeAtStart, source: sourceAtStart });
      if (requestedAnchor !== null) query.set('anchor', String(requestedAnchor));
      const response = await fetch(`/api/scan?${query.toString()}`);
      const payload = (await response.json()) as HeatScanPayload & { error?: string };
      if (!response.ok) throw new Error(payload.error || '扫描失败');
      if (!mountedRef.current) return;

      const savedAt = new Date().toISOString();
      const snapshot = buildScanSnapshot(
        {
          scope: scopeAtStart,
          source: sourceAtStart,
          anchor: requestedAnchor,
        },
        payload,
        savedAt,
      );

      // Only the newest request owns the display. A superseded request (or one
      // that landed after unmount) never overwrites the current result.
      if (scanTokenRef.current !== token) return;
      setResult(snapshot);
      setHydrationWarning(null);
      commitSettledWarnings(collectScanWarnings(payload));
      setError(null);
      setScanning(false);
    } catch (scanError) {
      if (!mountedRef.current) return;
      // A stale failure must not overwrite the newer request's state.
      if (scanTokenRef.current !== token) return;
      setError(scanError instanceof Error ? scanError.message : '扫描失败');
      commitWarnings(warningsAtStart);
      setScanning(false);
    }
  }

  return {
    ready,
    hydrationWarning,
    result,
    scope,
    source,
    anchorInput,
    scanning,
    error,
    warnings,
    changeScope,
    changeSource,
    setAnchorInput: commitAnchorInput,
    scan,
  };
}
