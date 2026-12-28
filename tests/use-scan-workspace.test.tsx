// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { StrictMode, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LevelWatchResponse, ScanResponse } from '../src/domain/coin-scan';
import type { HeatScanPayload } from '../src/domain/market-heat';
import { isScanSnapshot } from '../src/domain/scan-snapshot';
import { defaultScanParams, type MarketDataSource, type ScanScope } from '../src/domain/scan-scope';
import { SCAN_ACTIVE_METHOD_STORAGE_KEY, toLocalDateTimeInput } from '../src/ui/scan-snapshot-view';
import { useScanWorkspace } from '../src/ui/use-scan-workspace';
import {
  SNAPSHOT_ANCHOR,
  SNAPSHOT_SAVED_AT,
  SNAPSHOT_SCANNED_AT,
  makeHeatSnapshot,
  makeShrinkSnapshot,
  makeWatchSnapshot,
} from './scan-snapshot-fixtures';

/** A local-time anchor, so the expected datetime-local text is timezone independent. */
const LOCAL_ANCHOR = new Date(2026, 11, 28, 9, 5, 0).getTime();

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as Response;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type StubHandlers = {
  snapshots?: () => Response | Promise<Response>;
  config?: () => Response | Promise<Response>;
  scan?: (url: string, query: URLSearchParams) => Response | Promise<Response>;
};

/** Stubs every scan-workspace call site; any other request fails loudly. */
function stubApi(handlers: StubHandlers = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/scan/snapshots') {
      return handlers.snapshots ? await handlers.snapshots() : jsonResponse({ snapshots: {} });
    }
    if (url === '/api/scan/config') {
      return handlers.config ? await handlers.config() : jsonResponse({ source: 'bitget' });
    }
    if (url.startsWith('/api/scan?')) {
      if (!handlers.scan) throw new Error(`Unexpected scan request: ${url}`);
      return await handlers.scan(url, queryOf(url));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function allUrls(fetchMock: ReturnType<typeof stubApi>): string[] {
  return fetchMock.mock.calls.map(([input]) => String(input));
}

function scanUrls(fetchMock: ReturnType<typeof stubApi>): string[] {
  return allUrls(fetchMock).filter((url) => url.startsWith('/api/scan?'));
}

function queryOf(url: string): URLSearchParams {
  return new URLSearchParams(url.slice(url.indexOf('?') + 1));
}

function snapshotEnvelope(
  ...snapshots: Array<ReturnType<typeof makeShrinkSnapshot> | ReturnType<typeof makeWatchSnapshot> | ReturnType<typeof makeHeatSnapshot>>
) {
  const map: Record<string, unknown> = {};
  for (const snapshot of snapshots) map[snapshot.method] = snapshot;
  return jsonResponse({ snapshots: map });
}

/** Mirrors what the server returns for a shrink request reflected by `query`. */
function shrinkPayloadFor(query: URLSearchParams, extra: Partial<ScanResponse> = {}): ScanResponse {
  const anchorText = query.get('anchor');
  const source = (query.get('source') ?? 'bitget') as MarketDataSource;
  const scope = (query.get('scope') ?? 'crypto') as ScanScope;
  const topNText = query.get('topN');
  return {
    ...makeShrinkSnapshot({
      anchor: anchorText === null ? SNAPSHOT_ANCHOR : Number(anchorText),
      anchorExplicit: anchorText !== null,
      source,
      scope,
      minQuoteVolume24h: Number(query.get('minQuoteVolume24h') ?? defaultScanParams(source, scope).minQuoteVolume24h),
      ...(topNText === null ? {} : { topN: Number(topNText) }),
      scannedAt: SNAPSHOT_SCANNED_AT,
      savedAt: SNAPSHOT_SAVED_AT,
    }).data,
    ...extra,
  };
}

function watchPayloadFor(query: URLSearchParams, extra: Partial<LevelWatchResponse> = {}): LevelWatchResponse {
  const anchorText = query.get('anchor');
  const source = (query.get('source') ?? 'bitget') as MarketDataSource;
  const scope = (query.get('scope') ?? 'crypto') as ScanScope;
  return {
    ...makeWatchSnapshot({
      anchor: anchorText === null ? SNAPSHOT_ANCHOR : Number(anchorText),
      anchorExplicit: anchorText !== null,
      source,
      scope,
      scannedAt: SNAPSHOT_SCANNED_AT,
    }).data,
    ...extra,
  };
}

function heatPayloadFor(query: URLSearchParams, extra: Partial<HeatScanPayload> = {}): HeatScanPayload {
  const anchorText = query.get('anchor');
  const source = (query.get('source') ?? 'bitget') as MarketDataSource;
  return {
    ...makeHeatSnapshot({
      anchor: anchorText === null ? SNAPSHOT_ANCHOR : Number(anchorText),
      anchorExplicit: anchorText !== null,
      source,
      scannedAt: SNAPSHOT_SCANNED_AT,
    }).data,
    ...extra,
  };
}

function renderWorkspace(initialActive = true, options: { strict?: boolean } = {}) {
  const wrapper = options.strict
    ? ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>
    : undefined;
  return renderHook(({ active }: { active: boolean }) => useScanWorkspace(active), {
    initialProps: { active: initialActive },
    ...(wrapper ? { wrapper } : {}),
  });
}

async function readyWorkspace(initialActive = true, options: { strict?: boolean } = {}) {
  const view = renderWorkspace(initialActive, options);
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  return view;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('useScanWorkspace · hydration', () => {
  it('restores the stored method snapshot, form and context without issuing a scan request', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'watch');
    const shrink = makeShrinkSnapshot({ savedAt: '2026-12-28T01:00:00.000Z' });
    const watch = makeWatchSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      source: 'okx',
      scope: 'equity',
      savedAt: '2026-12-28T02:00:00.000Z',
    });
    const fetchMock = stubApi({
      snapshots: () => snapshotEnvelope(shrink, watch),
      config: () => jsonResponse({ source: 'binance' }),
      scan: () => {
        throw new Error('must not auto-scan');
      },
    });

    const { result } = await readyWorkspace();

    expect(scanUrls(fetchMock)).toEqual([]);
    expect(allUrls(fetchMock).sort()).toEqual(['/api/scan/config', '/api/scan/snapshots']);
    expect(result.current.result).toBe(watch);
    expect(result.current.method).toBe('watch');
    // The snapshot's own scope/source win; the live config source is ignored.
    expect(result.current.scope).toBe('equity');
    expect(result.current.source).toBe('okx');
    expect(result.current.anchorInput).toBe(toLocalDateTimeInput(LOCAL_ANCHOR));
    expect(result.current.topN).toBe('');
    expect(result.current.minQuoteVolume24h).toBe(String(defaultScanParams('okx', 'equity').minQuoteVolume24h));
    expect(result.current.snapshots).toEqual({ shrink, watch });
    expect(result.current.ready).toBe(true);
    expect(result.current.hydrationWarning).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.warnings).toEqual([]);
    expect(result.current.scanning).toBe(false);
  });

  it('restores the shrink cap/volume/anchor and scope/source from the snapshot (config ignored)', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const anchor = new Date(2026, 11, 28, 9, 5, 0).getTime();
    const shrink = makeShrinkSnapshot({
      anchor,
      anchorExplicit: true,
      scope: 'equity',
      source: 'okx',
      topN: 300,
      minQuoteVolume24h: 123456,
    });
    const fetchMock = stubApi({
      snapshots: () => snapshotEnvelope(shrink),
      config: () => jsonResponse({ source: 'binance' }),
    });

    const { result } = await readyWorkspace();

    expect(scanUrls(fetchMock)).toEqual([]);
    expect(result.current.result).toBe(shrink);
    expect(result.current.scope).toBe('equity');
    expect(result.current.source).toBe('okx');
    expect(result.current.topN).toBe('300');
    expect(result.current.minQuoteVolume24h).toBe('123456');
    expect(result.current.anchorInput).toBe('2026-12-28T09:05');
  });

  it('restores a realtime snapshot with an empty anchor input while keeping the response anchor on the result', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const shrink = makeShrinkSnapshot({ anchor: SNAPSHOT_ANCHOR, anchorExplicit: false });
    stubApi({ snapshots: () => snapshotEnvelope(shrink) });

    const { result } = await readyWorkspace();

    expect(result.current.anchorInput).toBe('');
    expect(result.current.result?.anchor).toBe(SNAPSHOT_ANCHOR);
    expect(result.current.result?.anchorExplicit).toBe(false);
  });

  it('opens the newest snapshot method when no method was stored', async () => {
    const shrink = makeShrinkSnapshot({ savedAt: '2026-12-28T01:00:00.000Z' });
    const watch = makeWatchSnapshot({ savedAt: '2026-12-28T03:00:00.000Z' });
    const heat = makeHeatSnapshot({ savedAt: '2026-12-28T02:00:00.000Z' });
    stubApi({ snapshots: () => snapshotEnvelope(shrink, watch, heat) });

    const { result } = await readyWorkspace();

    expect(result.current.method).toBe('watch');
    expect(result.current.result).toBe(watch);
  });

  it('respects a stored method even when another snapshot is newer', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const shrink = makeShrinkSnapshot({ savedAt: '2026-12-28T01:00:00.000Z' });
    const watch = makeWatchSnapshot({ savedAt: '2026-12-28T05:00:00.000Z' });
    stubApi({ snapshots: () => snapshotEnvelope(shrink, watch) });

    const { result } = await readyWorkspace();

    expect(result.current.method).toBe('shrink');
    expect(result.current.result).toBe(shrink);
  });

  it('uses the config source and default params when the initial method has no snapshot', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const fetchMock = stubApi({ config: () => jsonResponse({ source: 'okx' }) });

    const { result } = await readyWorkspace();

    expect(result.current.method).toBe('shrink');
    expect(result.current.scope).toBe('crypto');
    expect(result.current.source).toBe('okx');
    expect(result.current.topN).toBe('');
    expect(result.current.minQuoteVolume24h).toBe(String(defaultScanParams('okx', 'crypto').minQuoteVolume24h));
    expect(result.current.anchorInput).toBe('');
    expect(result.current.result).toBeNull();
    expect(result.current.snapshots).toEqual({});
    expect(result.current.hydrationWarning).toBeNull();
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('keeps the shared default source when /api/scan/config fails', async () => {
    stubApi({ config: () => Promise.reject(new Error('offline')) });

    const { result } = await readyWorkspace();

    expect(result.current.source).toBe('bitget');
    expect(result.current.minQuoteVolume24h).toBe(String(defaultScanParams('bitget', 'crypto').minQuoteVolume24h));
    expect(result.current.ready).toBe(true);
    expect(result.current.result).toBeNull();
  });

  it('degrades to an empty map with a warning when the snapshots read fails, and still scans', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const fetchMock = stubApi({
      snapshots: () => Promise.reject(new Error('offline')),
      config: () => jsonResponse({ source: 'okx' }),
      scan: (_url, query) => jsonResponse(shrinkPayloadFor(query)),
    });

    const { result } = await readyWorkspace();

    expect(result.current.ready).toBe(true);
    expect(result.current.snapshots).toEqual({});
    expect(result.current.result).toBeNull();
    expect(result.current.hydrationWarning).toBeTruthy();
    expect(result.current.source).toBe('okx');

    await act(async () => {
      await result.current.scan();
    });
    expect(scanUrls(fetchMock)).toHaveLength(1);
    expect(result.current.result?.method).toBe('shrink');
    expect(result.current.error).toBeNull();
  });

  it('treats a non-OK snapshots response as a failed read', async () => {
    stubApi({ snapshots: () => jsonResponse({ error: 'db down' }, false, 500) });

    const { result } = await readyWorkspace();

    expect(result.current.ready).toBe(true);
    expect(result.current.snapshots).toEqual({});
    expect(result.current.result).toBeNull();
    expect(result.current.hydrationWarning).toBeTruthy();
  });

  it('ignores malformed snapshot entries but restores the valid ones, with a warning', async () => {
    const watch = makeWatchSnapshot({ savedAt: '2026-12-28T03:00:00.000Z' });
    const fetchMock = stubApi({
      snapshots: () => jsonResponse({ snapshots: { shrink: { version: 99, method: 'shrink' }, watch } }),
    });

    const { result } = await readyWorkspace();

    expect(result.current.snapshots).toEqual({ watch });
    expect(result.current.method).toBe('watch');
    expect(result.current.result).toBe(watch);
    expect(result.current.hydrationWarning).toBeTruthy();
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('degrades a malformed snapshots envelope to empty with a warning', async () => {
    stubApi({ snapshots: () => jsonResponse({ snapshots: 'not-an-object' }) });

    const { result } = await readyWorkspace();

    expect(result.current.snapshots).toEqual({});
    expect(result.current.result).toBeNull();
    expect(result.current.ready).toBe(true);
    expect(result.current.hydrationWarning).toBeTruthy();
  });

  it('does not read anything while inactive and hydrates when it becomes active', async () => {
    const fetchMock = stubApi({});
    const { result, rerender } = renderWorkspace(false);

    await act(async () => {
      await Promise.resolve();
    });
    expect(allUrls(fetchMock)).toEqual([]);
    expect(result.current.ready).toBe(false);

    rerender({ active: true });
    await waitFor(() => expect(result.current.ready).toBe(true));

    expect(allUrls(fetchMock).sort()).toEqual(['/api/scan/config', '/api/scan/snapshots']);
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('keeps its state and does not re-read when leaving and re-entering 选品', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const shrink = makeShrinkSnapshot();
    const fetchMock = stubApi({ snapshots: () => snapshotEnvelope(shrink) });
    const { result, rerender } = await readyWorkspace(true);

    act(() => {
      result.current.setTopN('777');
    });
    const before = allUrls(fetchMock).length;
    rerender({ active: false });
    rerender({ active: true });
    await act(async () => {
      await Promise.resolve();
    });

    expect(allUrls(fetchMock)).toHaveLength(before);
    expect(result.current.ready).toBe(true);
    expect(result.current.result).toBe(shrink);
    // An unsaved form edit survives a leave / re-enter within the same mount.
    expect(result.current.topN).toBe('777');
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('applies hydration under StrictMode effect replay (and never auto-scans)', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const shrink = makeShrinkSnapshot({ topN: 123 });
    const fetchMock = stubApi({ snapshots: () => snapshotEnvelope(shrink) });

    const { result } = await readyWorkspace(true, { strict: true });

    expect(result.current.ready).toBe(true);
    expect(result.current.result).toBe(shrink);
    expect(result.current.topN).toBe('123');
    expect(result.current.source).toBe('bitget');
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('tolerates unavailable localStorage for reading and writing', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    stubApi({ snapshots: () => snapshotEnvelope(makeShrinkSnapshot()) });

    const { result } = await readyWorkspace();

    expect(result.current.method).toBe('shrink');
    expect(() => {
      act(() => {
        result.current.changeMethod('watch');
      });
    }).not.toThrow();
    expect(result.current.method).toBe('watch');
  });
});

describe('useScanWorkspace · method / scope / source changes', () => {
  const shrink = makeShrinkSnapshot({
    scope: 'crypto',
    source: 'bitget',
    topN: 300,
    minQuoteVolume24h: 123456,
    savedAt: '2026-12-28T01:00:00.000Z',
  });
  const watch = makeWatchSnapshot({
    anchor: LOCAL_ANCHOR,
    anchorExplicit: true,
    source: 'okx',
    scope: 'equity',
    savedAt: '2026-12-28T02:00:00.000Z',
  });

  it('changeMethod restores that method snapshot, or clears to defaults when it has none', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const fetchMock = stubApi({ snapshots: () => snapshotEnvelope(shrink, watch) });
    const { result } = await readyWorkspace();
    expect(result.current.result).toBe(shrink);

    act(() => {
      result.current.changeMethod('watch');
    });
    expect(result.current.method).toBe('watch');
    expect(result.current.result).toBe(watch);
    expect(result.current.scope).toBe('equity');
    expect(result.current.source).toBe('okx');
    expect(result.current.anchorInput).toBe(toLocalDateTimeInput(LOCAL_ANCHOR));
    expect(window.localStorage.getItem(SCAN_ACTIVE_METHOD_STORAGE_KEY)).toBe('watch');

    // No heat snapshot → empty result; heat is crypto-only, so the scope falls back to crypto.
    act(() => {
      result.current.changeMethod('heat');
    });
    expect(result.current.method).toBe('heat');
    expect(result.current.result).toBeNull();
    expect(result.current.anchorInput).toBe('');
    expect(result.current.scope).toBe('crypto');
    expect(result.current.source).toBe('okx');
    expect(result.current.topN).toBe('');
    expect(result.current.minQuoteVolume24h).toBe(String(defaultScanParams('okx', 'crypto').minQuoteVolume24h));
    expect(window.localStorage.getItem(SCAN_ACTIVE_METHOD_STORAGE_KEY)).toBe('heat');

    act(() => {
      result.current.changeMethod('shrink');
    });
    expect(result.current.method).toBe('shrink');
    expect(result.current.result).toBe(shrink);
    expect(result.current.topN).toBe('300');
    expect(result.current.minQuoteVolume24h).toBe('123456');
    expect(window.localStorage.getItem(SCAN_ACTIVE_METHOD_STORAGE_KEY)).toBe('shrink');
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('changeScope clears the displayed result and re-derives defaults without altering snapshots', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const fetchMock = stubApi({ snapshots: () => snapshotEnvelope(shrink) });
    const { result } = await readyWorkspace();

    act(() => {
      result.current.changeScope('equity');
    });

    expect(result.current.scope).toBe('equity');
    expect(result.current.result).toBeNull();
    expect(result.current.topN).toBe('');
    expect(result.current.minQuoteVolume24h).toBe(String(defaultScanParams('bitget', 'equity').minQuoteVolume24h));
    expect(result.current.snapshots).toEqual({ shrink });
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('drops heat to shrink when switching to equities, keeping the saved heat snapshot restorable', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'heat');
    const heat = makeHeatSnapshot({ anchor: LOCAL_ANCHOR, anchorExplicit: true, source: 'okx' });
    const fetchMock = stubApi({ snapshots: () => snapshotEnvelope(heat) });
    const { result } = await readyWorkspace();
    expect(result.current.method).toBe('heat');

    act(() => {
      result.current.changeScope('equity');
    });
    expect(result.current.scope).toBe('equity');
    expect(result.current.method).toBe('shrink');
    expect(result.current.result).toBeNull();
    expect(result.current.snapshots).toEqual({ heat });
    expect(window.localStorage.getItem(SCAN_ACTIVE_METHOD_STORAGE_KEY)).toBe('shrink');
    // The anchor input is untouched by a scope change (existing behaviour).
    expect(result.current.anchorInput).toBe(toLocalDateTimeInput(LOCAL_ANCHOR));

    act(() => {
      result.current.changeMethod('heat');
    });
    expect(result.current.method).toBe('heat');
    expect(result.current.scope).toBe('crypto');
    expect(result.current.source).toBe('okx');
    expect(result.current.result).toBe(heat);
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('changeSource re-derives defaults but keeps the displayed result and saved snapshot', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const anchored = makeShrinkSnapshot({
      scope: 'crypto',
      source: 'bitget',
      topN: 300,
      minQuoteVolume24h: 123456,
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
    });
    const fetchMock = stubApi({ snapshots: () => snapshotEnvelope(anchored) });
    const { result } = await readyWorkspace();

    act(() => {
      result.current.changeSource('okx');
    });

    expect(result.current.source).toBe('okx');
    expect(result.current.topN).toBe('');
    expect(result.current.minQuoteVolume24h).toBe(String(defaultScanParams('okx', 'crypto').minQuoteVolume24h));
    // The old result (and its bitget context) stays on screen until the next scan.
    expect(result.current.result).toBe(anchored);
    expect(result.current.snapshots).toEqual({ shrink: anchored });
    expect(result.current.anchorInput).toBe(toLocalDateTimeInput(LOCAL_ANCHOR));
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('form edits touch only the form; switching away and back restores the snapshot form', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const baseShrink = makeShrinkSnapshot({ topN: 300, minQuoteVolume24h: 123456, source: 'bitget', scope: 'crypto' });
    const fetchMock = stubApi({ snapshots: () => snapshotEnvelope(baseShrink, watch) });
    const { result } = await readyWorkspace();

    act(() => {
      result.current.setTopN('777');
      result.current.setMinQuoteVolume24h('888');
      result.current.setAnchorInput('2026-01-01T10:00');
    });
    expect(result.current.topN).toBe('777');
    expect(result.current.minQuoteVolume24h).toBe('888');
    expect(result.current.anchorInput).toBe('2026-01-01T10:00');
    expect(result.current.result).toBe(baseShrink);
    expect(result.current.snapshots).toEqual({ shrink: baseShrink, watch });
    expect(scanUrls(fetchMock)).toEqual([]);

    act(() => {
      result.current.changeMethod('watch');
    });
    act(() => {
      result.current.changeMethod('shrink');
    });
    expect(result.current.result).toBe(baseShrink);
    expect(result.current.topN).toBe('300');
    expect(result.current.minQuoteVolume24h).toBe('123456');
    expect(result.current.anchorInput).toBe('');
  });

  it('changeMethod clears the previous error and warnings', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const watcher = makeWatchSnapshot();
    stubApi({
      snapshots: () => snapshotEnvelope(watcher),
      scan: (_url, query) => jsonResponse(shrinkPayloadFor(query, { warnings: ['w1'] })),
    });
    const { result } = await readyWorkspace();

    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.warnings).toEqual(['w1']);

    act(() => {
      result.current.changeMethod('watch');
    });
    expect(result.current.warnings).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(result.current.result).toBe(watcher);

    // Switching back restores the just-scanned shrink snapshot; an invalid form sets an error...
    act(() => {
      result.current.changeMethod('shrink');
    });
    expect(result.current.result?.method).toBe('shrink');
    const scanned = result.current.result;
    act(() => {
      result.current.setTopN('0');
    });
    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('参数无效,请检查');
    expect(result.current.result).toBe(scanned);

    // ...which the next method switch clears.
    act(() => {
      result.current.changeMethod('watch');
    });
    expect(result.current.error).toBeNull();
    expect(result.current.warnings).toEqual([]);
  });
});

describe('useScanWorkspace · manual scan', () => {
  it('sends the shrink query (no topN / anchor when empty) and stores + shows a complete snapshot', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const fetchMock = stubApi({ scan: (_url, query) => jsonResponse(shrinkPayloadFor(query)) });
    const { result } = await readyWorkspace();

    await act(async () => {
      await result.current.scan();
    });

    const urls = scanUrls(fetchMock);
    expect(urls).toHaveLength(1);
    const query = queryOf(urls[0]);
    expect(query.get('method')).toBe('shrink');
    expect(query.get('scope')).toBe('crypto');
    expect(query.get('source')).toBe('bitget');
    expect(query.has('topN')).toBe(false);
    expect(query.get('minQuoteVolume24h')).toBe(String(defaultScanParams('bitget', 'crypto').minQuoteVolume24h));
    expect(query.has('anchor')).toBe(false);
    expect(query.has('minScore')).toBe(false);

    const snapshot = result.current.result;
    expect(snapshot).not.toBeNull();
    expect(isScanSnapshot(snapshot!)).toBe(true);
    expect(snapshot).toMatchObject({
      version: 1,
      method: 'shrink',
      scope: 'crypto',
      source: 'bitget',
      anchor: SNAPSHOT_ANCHOR,
      anchorExplicit: false,
      scannedAt: SNAPSHOT_SCANNED_AT,
    });
    expect(typeof snapshot!.savedAt).toBe('string');
    expect(Number.isFinite(Date.parse(snapshot!.savedAt))).toBe(true);
    expect(result.current.snapshots).toEqual({ shrink: snapshot });
    expect(result.current.scanning).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.warnings).toEqual([]);
  });

  it('sends topN, minQuoteVolume24h, scope/source and an explicit anchor, and restores them from the snapshot', async () => {
    const anchor = new Date(2026, 11, 28, 9, 5, 0).getTime();
    const fetchMock = stubApi({
      config: () => jsonResponse({ source: 'okx' }),
      scan: (_url, query) => jsonResponse(shrinkPayloadFor(query)),
    });
    const { result } = await readyWorkspace();

    act(() => {
      result.current.changeScope('equity');
    });
    act(() => {
      result.current.setTopN('300');
      result.current.setMinQuoteVolume24h('123456');
      result.current.setAnchorInput('2026-12-28T09:05');
    });
    await act(async () => {
      await result.current.scan();
    });

    const query = queryOf(scanUrls(fetchMock)[0]);
    expect(query.get('method')).toBe('shrink');
    expect(query.get('scope')).toBe('equity');
    expect(query.get('source')).toBe('okx');
    expect(query.get('topN')).toBe('300');
    expect(query.get('minQuoteVolume24h')).toBe('123456');
    expect(query.get('anchor')).toBe(String(anchor));

    expect(result.current.result).toMatchObject({
      method: 'shrink',
      scope: 'equity',
      source: 'okx',
      anchor,
      anchorExplicit: true,
    });
    const shown = result.current.result;
    expect(shown?.method).toBe('shrink');
    if (!shown || shown.method !== 'shrink') throw new Error('expected a shrink snapshot');
    expect(shown.data.params).toMatchObject({ topN: 300, minQuoteVolume24h: 123456, scope: 'equity', source: 'okx' });
    expect(result.current.snapshots.shrink).toBe(result.current.result);
    expect(result.current.anchorInput).toBe('2026-12-28T09:05');
  });

  it('rejects invalid shrink params / anchor before any request and keeps the old result and snapshot', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const old = makeShrinkSnapshot({ topN: 300, minQuoteVolume24h: 123456 });
    const fetchMock = stubApi({ snapshots: () => snapshotEnvelope(old) });
    const { result } = await readyWorkspace();
    expect(result.current.result).toBe(old);

    act(() => {
      result.current.setTopN('0');
    });
    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('参数无效,请检查');
    expect(result.current.result).toBe(old);
    expect(result.current.snapshots).toEqual({ shrink: old });
    expect(scanUrls(fetchMock)).toEqual([]);

    act(() => {
      result.current.setTopN('300');
      result.current.setMinQuoteVolume24h('');
    });
    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('参数无效,请检查');
    expect(scanUrls(fetchMock)).toEqual([]);

    act(() => {
      result.current.setMinQuoteVolume24h('123456');
      result.current.setAnchorInput('not-a-date');
    });
    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('时间点无效,请检查');
    expect(result.current.result).toBe(old);
    expect(result.current.snapshots).toEqual({ shrink: old });
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('sends a watch query without shrink params (even if those hidden inputs hold junk) and stores the watch snapshot', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'watch');
    const fetchMock = stubApi({ scan: (_url, query) => jsonResponse(watchPayloadFor(query)) });
    const { result } = await readyWorkspace();
    expect(result.current.method).toBe('watch');

    act(() => {
      result.current.setTopN('0');
      result.current.setMinQuoteVolume24h('');
      result.current.setAnchorInput('');
    });
    await act(async () => {
      await result.current.scan();
    });

    const query = queryOf(scanUrls(fetchMock)[0]);
    expect(query.get('method')).toBe('watch');
    expect(query.get('scope')).toBe('crypto');
    expect(query.get('source')).toBe('bitget');
    expect(query.has('topN')).toBe(false);
    expect(query.has('minQuoteVolume24h')).toBe(false);
    expect(query.has('anchor')).toBe(false);

    const snapshot = result.current.result;
    expect(snapshot?.method).toBe('watch');
    expect(isScanSnapshot(snapshot!)).toBe(true);
    expect(snapshot).toMatchObject({ scope: 'crypto', source: 'bitget', anchorExplicit: false, scannedAt: SNAPSHOT_SCANNED_AT });
    expect(result.current.snapshots.watch).toBe(snapshot);
    expect(result.current.error).toBeNull();
  });

  it('sends a heat query (crypto-only), strips snapshotWarning from the snapshot and surfaces it in warnings', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'heat');
    const warning = '本次结果未能保存，刷新后可能只看到上次结果';
    const fetchMock = stubApi({
      config: () => jsonResponse({ source: 'okx' }),
      scan: (_url, query) => jsonResponse(heatPayloadFor(query, { warnings: ['限频退避'], snapshotWarning: warning })),
    });
    const { result } = await readyWorkspace();
    expect(result.current.method).toBe('heat');
    expect(result.current.scope).toBe('crypto');
    expect(result.current.source).toBe('okx');

    await act(async () => {
      await result.current.scan();
    });

    const query = queryOf(scanUrls(fetchMock)[0]);
    expect(query.get('method')).toBe('heat');
    expect(query.get('scope')).toBe('crypto');
    expect(query.get('source')).toBe('okx');
    expect(query.has('topN')).toBe(false);
    expect(query.has('minQuoteVolume24h')).toBe(false);
    expect(query.has('anchor')).toBe(false);

    const snapshot = result.current.result;
    expect(snapshot?.method).toBe('heat');
    expect(isScanSnapshot(snapshot!)).toBe(true);
    expect(snapshot).toMatchObject({ scope: 'crypto', source: 'okx', anchor: SNAPSHOT_ANCHOR, anchorExplicit: false });
    expect('snapshotWarning' in (snapshot!.data as object)).toBe(false);
    expect((snapshot!.data as { warnings: string[] }).warnings).toEqual(['限频退避']);
    expect(result.current.warnings).toEqual(['限频退避', warning]);
    expect(result.current.snapshots.heat).toBe(snapshot);
    expect(result.current.error).toBeNull();
  });

  it('a failed scan keeps the old result/snapshots and reports HTTP and network errors', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const old = makeShrinkSnapshot({ topN: 300, minQuoteVolume24h: 123456 });
    let mode: 'http' | 'network' = 'http';
    const fetchMock = stubApi({
      snapshots: () => snapshotEnvelope(old),
      scan: () => (mode === 'http' ? jsonResponse({ error: '扫不动' }, false, 502) : Promise.reject(new Error('网络断了'))),
    });
    const { result } = await readyWorkspace();

    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('扫不动');
    expect(result.current.result).toBe(old);
    expect(result.current.snapshots).toEqual({ shrink: old });
    expect(result.current.scanning).toBe(false);
    expect(scanUrls(fetchMock)).toHaveLength(1);

    mode = 'network';
    act(() => {
      result.current.setAnchorInput('2026-01-01T10:00');
    });
    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('网络断了');
    expect(result.current.result).toBe(old);
    expect(result.current.snapshots).toEqual({ shrink: old });
    expect(result.current.scanning).toBe(false);
  });

  it('keeps the old result on screen while a new scan is in flight, clearing prior error/warnings only at start', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const initial = makeShrinkSnapshot();
    const pending = deferred<Response>();
    let call = 0;
    const fetchMock = stubApi({
      snapshots: () => snapshotEnvelope(initial),
      scan: (_url, query) => {
        call += 1;
        if (call === 1) {
          return jsonResponse(shrinkPayloadFor(query, { warnings: ['第一次警告'], snapshotWarning: '第一次未保存' }));
        }
        return pending.promise;
      },
    });
    const { result } = await readyWorkspace();

    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.warnings).toEqual(['第一次警告', '第一次未保存']);
    const afterFirst = result.current.result!;
    expect(afterFirst).not.toBe(initial);
    expect('snapshotWarning' in (afterFirst.data as object)).toBe(false);

    let scanPromise!: Promise<void>;
    act(() => {
      scanPromise = result.current.scan();
    });
    expect(result.current.scanning).toBe(true);
    expect(result.current.result).toBe(afterFirst); // old result remains until the response lands
    expect(result.current.warnings).toEqual([]);
    expect(result.current.error).toBeNull();

    await act(async () => {
      pending.resolve(jsonResponse(shrinkPayloadFor(queryOf(scanUrls(fetchMock)[1]), { warnings: ['第二次'] })));
      await scanPromise;
    });
    expect(result.current.scanning).toBe(false);
    expect(result.current.warnings).toEqual(['第二次']);
    expect(result.current.result).not.toBe(afterFirst);
    expect(result.current.result?.method).toBe('shrink');
  });
});

describe('useScanWorkspace · stale responses', () => {
  it('a scan in flight for A does not overwrite the display after switching to B, but refreshes A\'s map entry', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const shrink = makeShrinkSnapshot({
      topN: 300,
      minQuoteVolume24h: 123456,
      savedAt: '2026-12-28T01:00:00.000Z',
    });
    const watch = makeWatchSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      source: 'okx',
      scope: 'equity',
      savedAt: '2026-12-28T02:00:00.000Z',
    });
    const pending = deferred<Response>();
    const fetchMock = stubApi({
      snapshots: () => snapshotEnvelope(shrink, watch),
      scan: () => pending.promise,
    });
    const { result } = await readyWorkspace();

    let scanPromise!: Promise<void>;
    act(() => {
      scanPromise = result.current.scan();
    });
    expect(result.current.scanning).toBe(true);

    act(() => {
      result.current.changeMethod('watch');
    });
    expect(result.current.method).toBe('watch');
    expect(result.current.result).toBe(watch);
    expect(result.current.scanning).toBe(false);

    await act(async () => {
      pending.resolve(jsonResponse(shrinkPayloadFor(queryOf(scanUrls(fetchMock)[0]))));
      await scanPromise;
    });

    // Still the watch view: the shrink response only refreshed shrink's map entry.
    expect(result.current.method).toBe('watch');
    expect(result.current.result).toBe(watch);
    expect(result.current.scope).toBe('equity');
    expect(result.current.source).toBe('okx');
    expect(result.current.anchorInput).toBe(toLocalDateTimeInput(LOCAL_ANCHOR));
    expect(result.current.scanning).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.warnings).toEqual([]);
    expect(result.current.snapshots.shrink).not.toBe(shrink);
    expect(result.current.snapshots.shrink?.method).toBe('shrink');
    expect(result.current.snapshots.shrink?.anchorExplicit).toBe(false);
    expect(result.current.snapshots.watch).toBe(watch);

    // Switching back reveals the freshly completed shrink scan.
    act(() => {
      result.current.changeMethod('shrink');
    });
    expect(result.current.result).toBe(result.current.snapshots.shrink);
    expect(result.current.result).not.toBe(shrink);
  });

  it('a scan in flight for crypto does not display under a switched equity scope', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const pending = deferred<Response>();
    const fetchMock = stubApi({ scan: () => pending.promise });
    const { result } = await readyWorkspace();

    let scanPromise!: Promise<void>;
    act(() => {
      scanPromise = result.current.scan();
    });
    act(() => {
      result.current.changeScope('equity');
    });
    expect(result.current.scope).toBe('equity');
    expect(result.current.result).toBeNull();
    expect(result.current.scanning).toBe(false);

    await act(async () => {
      pending.resolve(jsonResponse(shrinkPayloadFor(queryOf(scanUrls(fetchMock)[0]))));
      await scanPromise;
    });

    expect(result.current.scope).toBe('equity');
    expect(result.current.result).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.warnings).toEqual([]);
    expect(result.current.snapshots.shrink?.method).toBe('shrink');
    expect(result.current.snapshots.shrink?.scope).toBe('crypto');
  });

  it('a stale success cannot overwrite the error/result of a newer failed scan', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const initial = makeShrinkSnapshot({ topN: 300, minQuoteVolume24h: 123456 });
    const first = deferred<Response>();
    let call = 0;
    const fetchMock = stubApi({
      snapshots: () => snapshotEnvelope(initial),
      scan: () => {
        call += 1;
        if (call === 1) return first.promise;
        return jsonResponse({ error: '第二次失败' }, false, 502);
      },
    });
    const { result } = await readyWorkspace();

    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.scan();
    });
    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('第二次失败');
    expect(result.current.result).toBe(initial);

    await act(async () => {
      first.resolve(jsonResponse(shrinkPayloadFor(queryOf(scanUrls(fetchMock)[0]))));
      await firstPromise;
    });

    expect(result.current.error).toBe('第二次失败');
    expect(result.current.result).toBe(initial);
    expect(result.current.snapshots).toEqual({ shrink: initial });
    expect(result.current.scanning).toBe(false);
  });

  it('a failed scan for the old method does not surface its error after switching methods', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const watch = makeWatchSnapshot({ anchor: LOCAL_ANCHOR, anchorExplicit: true, source: 'okx', scope: 'equity' });
    const pending = deferred<Response>();
    const fetchMock = stubApi({
      snapshots: () => snapshotEnvelope(watch),
      scan: () => pending.promise,
    });
    const { result } = await readyWorkspace();
    expect(result.current.method).toBe('shrink');
    expect(result.current.result).toBeNull();

    let scanPromise!: Promise<void>;
    act(() => {
      scanPromise = result.current.scan();
    });
    act(() => {
      result.current.changeMethod('watch');
    });
    expect(result.current.result).toBe(watch);

    await act(async () => {
      pending.resolve(jsonResponse({ error: '旧方法失败' }, false, 502));
      await scanPromise;
    });

    expect(result.current.method).toBe('watch');
    expect(result.current.result).toBe(watch);
    expect(result.current.error).toBeNull();
    expect(result.current.scanning).toBe(false);
    expect(scanUrls(fetchMock)).toHaveLength(1);
  });

  it('drops a late response after unmount without throwing', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const pending = deferred<Response>();
    const fetchMock = stubApi({ scan: () => pending.promise });
    const { result, unmount } = await readyWorkspace();

    let scanPromise!: Promise<void>;
    act(() => {
      scanPromise = result.current.scan();
    });
    unmount();
    await act(async () => {
      pending.resolve(jsonResponse(shrinkPayloadFor(queryOf(scanUrls(fetchMock)[0]))));
      await scanPromise;
    });
    await expect(scanPromise).resolves.toBeUndefined();
  });
});

describe('useScanWorkspace 路 restored warnings', () => {
  it('restores data warnings with the snapshot and on switching back to it', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    const shrink = makeShrinkSnapshot();
    shrink.data.warnings = ['限频退避：等待权重窗口'];
    const watch = makeWatchSnapshot();
    stubApi({ snapshots: () => snapshotEnvelope(shrink, watch) });
    const { result } = await readyWorkspace();

    expect(result.current.result).toBe(shrink);
    expect(result.current.warnings).toEqual(['限频退避：等待权重窗口']);

    act(() => {
      result.current.changeMethod('watch');
    });
    expect(result.current.warnings).toEqual([]);

    act(() => {
      result.current.changeMethod('shrink');
    });
    expect(result.current.result).toBe(shrink);
    expect(result.current.warnings).toEqual(['限频退避：等待权重窗口']);
  });

  it('clears the hydration warning after a successful scan', async () => {
    window.localStorage.setItem(SCAN_ACTIVE_METHOD_STORAGE_KEY, 'shrink');
    stubApi({
      snapshots: () => jsonResponse({ snapshots: {} }, false, 500),
      scan: (_url, query) => jsonResponse(shrinkPayloadFor(query)),
    });
    const { result } = await readyWorkspace();
    expect(result.current.hydrationWarning).toBeTruthy();
    expect(result.current.result).toBeNull();

    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.hydrationWarning).toBeNull();
    expect(result.current.warnings).toEqual([]);
    expect(result.current.result?.method).toBe('shrink');
  });
});
