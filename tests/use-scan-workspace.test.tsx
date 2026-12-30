// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { StrictMode, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeatScanPayload } from '../src/domain/market-heat';
import { isScanSnapshot } from '../src/domain/scan-snapshot';
import type { MarketDataSource } from '../src/domain/scan-scope';
import {
  SNAPSHOT_LOAD_WARNING,
  SNAPSHOT_PARTIAL_WARNING,
  toLocalDateTimeInput,
} from '../src/ui/scan-snapshot-view';
import { useScanWorkspace } from '../src/ui/use-scan-workspace';
import {
  SNAPSHOT_ANCHOR,
  SNAPSHOT_SAVED_AT,
  SNAPSHOT_SCANNED_AT,
  makeHeatSnapshot,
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

/** Mirrors what the server returns for a heat request reflected by `query`. */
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

/**
 * Raw legacy snapshot envelopes as they may still sit in old SQLite rows /
 * stale clients. 选品 no longer reads shrink/watch, so these must be ignored
 * silently (not treated as malformed).
 */
function legacyEnvelope(method: 'shrink' | 'watch') {
  return {
    version: 1,
    method,
    scope: 'crypto',
    source: 'bitget',
    anchor: SNAPSHOT_ANCHOR,
    anchorExplicit: false,
    scannedAt: SNAPSHOT_SCANNED_AT,
    savedAt: SNAPSHOT_SAVED_AT,
    data: {
      scanned: [],
      qualifiedCount: 0,
      params: { method, source: 'bitget', anchor: SNAPSHOT_ANCHOR },
      scannedAt: SNAPSHOT_SCANNED_AT,
    },
  };
}

function snapshotBody(snapshots: Record<string, unknown>) {
  return jsonResponse({ snapshots });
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

describe('useScanWorkspace · single-method shape', () => {
  it('only exposes the heat workspace: no method picker, no shrink params', async () => {
    stubApi();
    const { result } = await readyWorkspace();

    for (const legacy of ['method', 'changeMethod', 'topN', 'minQuoteVolume24h', 'setTopN', 'setMinQuoteVolume24h'] as const) {
      expect(legacy in result.current).toBe(false);
    }
    expect(typeof result.current.changeScope).toBe('function');
    expect(typeof result.current.changeSource).toBe('function');
    expect(typeof result.current.setAnchorInput).toBe('function');
    expect(typeof result.current.scan).toBe('function');
    expect(result.current.scope).toBe('crypto');
    expect(result.current.anchorInput).toBe('');
    expect(result.current.result).toBeNull();
  });
});

describe('useScanWorkspace · hydration', () => {
  it('restores the heat snapshot form/service/result/warnings without issuing a scan request', async () => {
    // A stale legacy method pointer must be ignored too.
    window.localStorage.setItem('scan-active-method', 'watch');
    const snapshot = makeHeatSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      scope: 'equity',
      source: 'okx',
      savedAt: '2026-12-28T02:00:00.000Z',
    });
    snapshot.data.warnings = ['限频退避：等待权重窗口'];
    const fetchMock = stubApi({
      snapshots: () => snapshotBody({ heat: snapshot }),
      config: () => jsonResponse({ source: 'binance' }),
      scan: () => {
        throw new Error('must not auto-scan');
      },
    });

    const { result } = await readyWorkspace();

    expect(scanUrls(fetchMock)).toEqual([]);
    expect(allUrls(fetchMock).sort()).toEqual(['/api/scan/config', '/api/scan/snapshots']);
    expect(result.current.result).toBe(snapshot);
    // The snapshot's own scope/source win; the live config source is ignored.
    expect(result.current.scope).toBe('equity');
    expect(result.current.source).toBe('okx');
    expect(result.current.anchorInput).toBe(toLocalDateTimeInput(LOCAL_ANCHOR));
    expect(result.current.ready).toBe(true);
    expect(result.current.hydrationWarning).toBeNull();
    expect(result.current.error).toBeNull();
    // Warnings are part of the saved result and come back with it.
    expect(result.current.warnings).toEqual(['限频退避：等待权重窗口']);
    expect(result.current.scanning).toBe(false);
  });

  it('restores a realtime heat snapshot with an empty anchor input while keeping the response anchor on the result', async () => {
    const snapshot = makeHeatSnapshot({ anchor: SNAPSHOT_ANCHOR, anchorExplicit: false });
    stubApi({ snapshots: () => snapshotBody({ heat: snapshot }) });

    const { result } = await readyWorkspace();

    expect(result.current.anchorInput).toBe('');
    expect(result.current.result?.anchor).toBe(SNAPSHOT_ANCHOR);
    expect(result.current.result?.anchorExplicit).toBe(false);
  });

  it('uses the config source and crypto defaults when there is no heat snapshot', async () => {
    const fetchMock = stubApi({ config: () => jsonResponse({ source: 'okx' }) });

    const { result } = await readyWorkspace();

    expect(result.current.scope).toBe('crypto');
    expect(result.current.source).toBe('okx');
    expect(result.current.anchorInput).toBe('');
    expect(result.current.result).toBeNull();
    expect(result.current.warnings).toEqual([]);
    expect(result.current.hydrationWarning).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.ready).toBe(true);
    expect(scanUrls(fetchMock)).toEqual([]);
    expect(allUrls(fetchMock).sort()).toEqual(['/api/scan/config', '/api/scan/snapshots']);
  });

  it('keeps the shared default source when /api/scan/config fails', async () => {
    stubApi({ config: () => Promise.reject(new Error('offline')) });

    const { result } = await readyWorkspace();

    expect(result.current.source).toBe('bitget');
    expect(result.current.scope).toBe('crypto');
    expect(result.current.ready).toBe(true);
    expect(result.current.result).toBeNull();
    expect(result.current.hydrationWarning).toBeNull();
  });

  it('degrades to an empty workspace with a warning when the snapshots read fails, and still scans', async () => {
    const fetchMock = stubApi({
      snapshots: () => Promise.reject(new Error('offline')),
      config: () => jsonResponse({ source: 'okx' }),
      scan: (_url, query) => jsonResponse(heatPayloadFor(query)),
    });

    const { result } = await readyWorkspace();

    expect(result.current.ready).toBe(true);
    expect(result.current.result).toBeNull();
    expect(result.current.hydrationWarning).toBe(SNAPSHOT_LOAD_WARNING);
    expect(result.current.source).toBe('okx');

    await act(async () => {
      await result.current.scan();
    });
    expect(scanUrls(fetchMock)).toHaveLength(1);
    expect(result.current.result?.method).toBe('heat');
    expect(result.current.error).toBeNull();
    expect(result.current.hydrationWarning).toBeNull();
  });

  it('treats a non-OK snapshots response as a failed read', async () => {
    stubApi({ snapshots: () => jsonResponse({ error: 'db down' }, false, 500) });

    const { result } = await readyWorkspace();

    expect(result.current.ready).toBe(true);
    expect(result.current.result).toBeNull();
    expect(result.current.hydrationWarning).toBe(SNAPSHOT_LOAD_WARNING);
  });

  it('silently ignores legacy shrink/watch snapshot entries without a hydration warning', async () => {
    const fetchMock = stubApi({
      snapshots: () => snapshotBody({
        shrink: legacyEnvelope('shrink'),
        watch: legacyEnvelope('watch'),
      }),
      scan: () => {
        throw new Error('must not auto-scan');
      },
    });

    const { result } = await readyWorkspace();

    expect(result.current.ready).toBe(true);
    expect(result.current.result).toBeNull();
    // Old rows are ignored, NOT reported as invalid: no 「部分上次扫描结果无效」.
    expect(result.current.hydrationWarning).toBeNull();
    expect(result.current.warnings).toEqual([]);
    expect(result.current.scope).toBe('crypto');
    expect(result.current.source).toBe('bitget');
    expect(result.current.anchorInput).toBe('');
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('restores the valid heat entry even when legacy shrink/watch entries are present', async () => {
    const heat = makeHeatSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      scope: 'equity',
      source: 'okx',
    });
    stubApi({
      snapshots: () => snapshotBody({
        shrink: legacyEnvelope('shrink'),
        watch: legacyEnvelope('watch'),
        heat,
      }),
      config: () => jsonResponse({ source: 'binance' }),
    });

    const { result } = await readyWorkspace();

    expect(result.current.result).toBe(heat);
    expect(result.current.scope).toBe('equity');
    expect(result.current.source).toBe('okx');
    expect(result.current.anchorInput).toBe(toLocalDateTimeInput(LOCAL_ANCHOR));
    expect(result.current.hydrationWarning).toBeNull();
    expect(result.current.warnings).toEqual([]);
  });

  it('mixes a malformed heat entry with legacy rows: only the bad heat is reported', async () => {
    stubApi({
      snapshots: () => snapshotBody({
        shrink: legacyEnvelope('shrink'),
        heat: { version: 99, method: 'heat' },
      }),
    });

    const { result } = await readyWorkspace();

    expect(result.current.result).toBeNull();
    // The malformed heat entry is the only thing that triggers the warning.
    expect(result.current.hydrationWarning).toBe(SNAPSHOT_PARTIAL_WARNING);
  });

  it('degrades a malformed snapshots envelope to empty with a warning', async () => {
    stubApi({ snapshots: () => jsonResponse({ snapshots: 'not-an-object' }) });

    const { result } = await readyWorkspace();

    expect(result.current.result).toBeNull();
    expect(result.current.ready).toBe(true);
    expect(result.current.hydrationWarning).toBe(SNAPSHOT_PARTIAL_WARNING);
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
    const heat = makeHeatSnapshot();
    const fetchMock = stubApi({ snapshots: () => snapshotBody({ heat }) });
    const { result, rerender } = await readyWorkspace(true);

    act(() => {
      result.current.setAnchorInput('2026-01-01T10:00');
    });
    const before = allUrls(fetchMock).length;
    rerender({ active: false });
    rerender({ active: true });
    await act(async () => {
      await Promise.resolve();
    });

    expect(allUrls(fetchMock)).toHaveLength(before);
    expect(result.current.ready).toBe(true);
    expect(result.current.result).toBe(heat);
    // An unsaved form edit survives a leave / re-enter within the same mount.
    expect(result.current.anchorInput).toBe('2026-01-01T10:00');
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('applies hydration under StrictMode effect replay (and never auto-scans)', async () => {
    const heat = makeHeatSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      source: 'okx',
      scope: 'equity',
    });
    heat.data.warnings = ['限频退避'];
    const fetchMock = stubApi({ snapshots: () => snapshotBody({ heat }) });

    const { result } = await readyWorkspace(true, { strict: true });

    expect(result.current.ready).toBe(true);
    expect(result.current.result).toBe(heat);
    expect(result.current.scope).toBe('equity');
    expect(result.current.source).toBe('okx');
    expect(result.current.anchorInput).toBe(toLocalDateTimeInput(LOCAL_ANCHOR));
    expect(result.current.warnings).toEqual(['限频退避']);
    expect(scanUrls(fetchMock)).toEqual([]);
  });
});

describe('useScanWorkspace · scope / source changes', () => {
  it('changeScope keeps the displayed result, warnings, source and anchor; it only switches scope and clears error', async () => {
    const heat = makeHeatSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      scope: 'crypto',
      source: 'bitget',
    });
    heat.data.warnings = ['限频退避'];
    const fetchMock = stubApi({ snapshots: () => snapshotBody({ heat }) });
    const { result } = await readyWorkspace();
    expect(result.current.warnings).toEqual(['限频退避']);

    // Leave an error behind via the anchor validation.
    act(() => {
      result.current.setAnchorInput('not-a-date');
    });
    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('时间点无效,请检查');

    act(() => {
      result.current.changeScope('equity');
    });

    expect(result.current.scope).toBe('equity');
    // 品种 is only a form preference this iteration: the heat result stays on screen.
    expect(result.current.result).toBe(heat);
    expect(result.current.warnings).toEqual(['限频退避']);
    expect(result.current.source).toBe('bitget');
    expect(result.current.anchorInput).toBe('not-a-date');
    expect(result.current.error).toBeNull();
    expect(result.current.scanning).toBe(false);
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('changeSource keeps the displayed result and warnings and only changes what the next scan will request', async () => {
    const heat = makeHeatSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      scope: 'crypto',
      source: 'bitget',
    });
    heat.data.warnings = ['限频退避'];
    const fetchMock = stubApi({ snapshots: () => snapshotBody({ heat }) });
    const { result } = await readyWorkspace();

    act(() => {
      result.current.setAnchorInput('not-a-date');
    });
    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('时间点无效,请检查');

    act(() => {
      result.current.changeSource('okx');
    });

    expect(result.current.source).toBe('okx');
    expect(result.current.scope).toBe('crypto');
    // The old result (and its bitget context) stays on screen until the next scan.
    expect(result.current.result).toBe(heat);
    expect(result.current.warnings).toEqual(['限频退避']);
    expect(result.current.anchorInput).toBe('not-a-date');
    expect(result.current.error).toBeNull();
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('a scope/source switch while a scan is in flight does not invalidate its response', async () => {
    const pending = deferred<Response>();
    const fetchMock = stubApi({ scan: () => pending.promise });
    const { result } = await readyWorkspace();

    let scanPromise!: Promise<void>;
    act(() => {
      scanPromise = result.current.scan();
    });
    expect(result.current.scanning).toBe(true);

    act(() => {
      result.current.changeScope('equity');
      result.current.changeSource('okx');
    });
    expect(result.current.scope).toBe('equity');
    expect(result.current.source).toBe('okx');
    // The request was not cancelled by the form edits.
    expect(result.current.scanning).toBe(true);
    expect(result.current.error).toBeNull();

    await act(async () => {
      pending.resolve(jsonResponse(heatPayloadFor(queryOf(scanUrls(fetchMock)[0]), { warnings: ['限频退避'] })));
      await scanPromise;
    });

    // The scan lands under the request's own context; the live form stays as chosen.
    expect(result.current.scope).toBe('equity');
    expect(result.current.source).toBe('okx');
    const shown = result.current.result;
    expect(shown).not.toBeNull();
    expect(shown?.method).toBe('heat');
    expect(shown?.scope).toBe('crypto');
    expect(shown?.source).toBe('bitget');
    expect(result.current.warnings).toEqual(['限频退避']);
    expect(result.current.error).toBeNull();
    expect(result.current.scanning).toBe(false);
  });
});

describe('useScanWorkspace · manual scan', () => {
  it('sends exactly method=heat&scope&source (no anchor, no legacy params) and stores a complete snapshot', async () => {
    const fetchMock = stubApi({ scan: (_url, query) => jsonResponse(heatPayloadFor(query)) });
    const { result } = await readyWorkspace();

    await act(async () => {
      await result.current.scan();
    });

    const urls = scanUrls(fetchMock);
    expect(urls).toHaveLength(1);
    const query = queryOf(urls[0]);
    expect(query.get('method')).toBe('heat');
    expect(query.get('scope')).toBe('crypto');
    expect(query.get('source')).toBe('bitget');
    expect([...query.keys()].sort()).toEqual(['method', 'scope', 'source']);
    expect(query.has('anchor')).toBe(false);
    expect(query.has('topN')).toBe(false);
    expect(query.has('minQuoteVolume24h')).toBe(false);
    expect(query.has('minScore')).toBe(false);

    const snapshot = result.current.result;
    expect(snapshot).not.toBeNull();
    expect(isScanSnapshot(snapshot!)).toBe(true);
    expect(snapshot).toMatchObject({
      version: 1,
      method: 'heat',
      scope: 'crypto',
      source: 'bitget',
      anchor: SNAPSHOT_ANCHOR,
      anchorExplicit: false,
      scannedAt: SNAPSHOT_SCANNED_AT,
    });
    expect(typeof snapshot!.savedAt).toBe('string');
    expect(Number.isFinite(Date.parse(snapshot!.savedAt))).toBe(true);
    expect(result.current.scanning).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.warnings).toEqual([]);
    expect(result.current.hydrationWarning).toBeNull();
    expect(result.current.anchorInput).toBe('');
  });

  it('sends scope=equity, the chosen source and an explicit anchor; the snapshot keeps scope=equity', async () => {
    const fetchMock = stubApi({
      config: () => jsonResponse({ source: 'okx' }),
      scan: (_url, query) => jsonResponse(heatPayloadFor(query)),
    });
    const { result } = await readyWorkspace();

    act(() => {
      result.current.changeScope('equity');
      result.current.changeSource('okx');
      result.current.setAnchorInput('2026-12-28T09:05');
    });
    await act(async () => {
      await result.current.scan();
    });

    const query = queryOf(scanUrls(fetchMock)[0]);
    expect(query.get('method')).toBe('heat');
    expect(query.get('scope')).toBe('equity');
    expect(query.get('source')).toBe('okx');
    expect(query.get('anchor')).toBe(String(LOCAL_ANCHOR));
    expect([...query.keys()].sort()).toEqual(['anchor', 'method', 'scope', 'source']);

    const snapshot = result.current.result;
    expect(snapshot).toMatchObject({
      version: 1,
      method: 'heat',
      scope: 'equity',
      source: 'okx',
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      scannedAt: SNAPSHOT_SCANNED_AT,
    });
    expect(isScanSnapshot(snapshot!)).toBe(true);
    expect(result.current.scope).toBe('equity');
    expect(result.current.source).toBe('okx');
    expect(result.current.anchorInput).toBe('2026-12-28T09:05');
    expect(result.current.warnings).toEqual([]);
  });

  it('treats a whitespace-only anchor input as realtime and sends no anchor', async () => {
    const fetchMock = stubApi({ scan: (_url, query) => jsonResponse(heatPayloadFor(query)) });
    const { result } = await readyWorkspace();

    act(() => {
      result.current.setAnchorInput('   ');
    });
    await act(async () => {
      await result.current.scan();
    });

    const query = queryOf(scanUrls(fetchMock)[0]);
    expect(query.has('anchor')).toBe(false);
    expect(result.current.result?.anchorExplicit).toBe(false);
    expect(result.current.result?.anchor).toBe(SNAPSHOT_ANCHOR);
    expect(result.current.error).toBeNull();
  });

  it('surfaces data warnings + snapshotWarning while stripping snapshotWarning from the stored snapshot', async () => {
    const warning = '本次结果未能保存，刷新后可能只看到上次结果';
    const fetchMock = stubApi({
      config: () => jsonResponse({ source: 'okx' }),
      scan: (_url, query) => jsonResponse(heatPayloadFor(query, { warnings: ['限频退避'], snapshotWarning: warning })),
    });
    const { result } = await readyWorkspace();

    await act(async () => {
      await result.current.scan();
    });

    const snapshot = result.current.result;
    expect(snapshot?.method).toBe('heat');
    expect(isScanSnapshot(snapshot!)).toBe(true);
    expect(snapshot).toMatchObject({
      scope: 'crypto',
      source: 'okx',
      anchor: SNAPSHOT_ANCHOR,
      anchorExplicit: false,
      scannedAt: SNAPSHOT_SCANNED_AT,
    });
    expect('snapshotWarning' in (snapshot!.data as object)).toBe(false);
    expect(snapshot!.data.warnings).toEqual(['限频退避']);
    expect(result.current.warnings).toEqual(['限频退避', warning]);
    expect(result.current.error).toBeNull();
    expect(result.current.hydrationWarning).toBeNull();
  });

  it('rejects an invalid anchor before any request and keeps the old result and warnings', async () => {
    const old = makeHeatSnapshot({ scope: 'crypto', source: 'bitget' });
    old.data.warnings = ['旧警告'];
    const fetchMock = stubApi({ snapshots: () => snapshotBody({ heat: old }) });
    const { result } = await readyWorkspace();
    expect(result.current.result).toBe(old);
    expect(result.current.warnings).toEqual(['旧警告']);

    act(() => {
      result.current.setAnchorInput('not-a-date');
    });
    await act(async () => {
      await result.current.scan();
    });

    expect(result.current.error).toBe('时间点无效,请检查');
    expect(result.current.result).toBe(old);
    expect(result.current.warnings).toEqual(['旧警告']);
    expect(result.current.scanning).toBe(false);
    expect(scanUrls(fetchMock)).toEqual([]);
  });

  it('a failed scan keeps the old result and warnings and reports HTTP and network errors', async () => {
    const old = makeHeatSnapshot({ scope: 'crypto', source: 'bitget' });
    old.data.warnings = ['旧警告'];
    let mode: 'http' | 'network' = 'http';
    const fetchMock = stubApi({
      snapshots: () => snapshotBody({ heat: old }),
      scan: () => (mode === 'http' ? jsonResponse({ error: '扫不动' }, false, 502) : Promise.reject(new Error('网络断了'))),
    });
    const { result } = await readyWorkspace();
    expect(result.current.warnings).toEqual(['旧警告']);

    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('扫不动');
    expect(result.current.result).toBe(old);
    expect(result.current.warnings).toEqual(['旧警告']);
    expect(result.current.scanning).toBe(false);
    expect(scanUrls(fetchMock)).toHaveLength(1);

    mode = 'network';
    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.error).toBe('网络断了');
    expect(result.current.result).toBe(old);
    expect(result.current.warnings).toEqual(['旧警告']);
    expect(result.current.scanning).toBe(false);
    expect(scanUrls(fetchMock)).toHaveLength(2);
  });

  it('keeps the old result and clears prior warnings while a scan is in flight, then shows the success', async () => {
    const initial = makeHeatSnapshot();
    const pending = deferred<Response>();
    let call = 0;
    const fetchMock = stubApi({
      snapshots: () => snapshotBody({ heat: initial }),
      scan: (_url, query) => {
        call += 1;
        if (call === 1) {
          return jsonResponse(heatPayloadFor(query, { warnings: ['第一次警告'], snapshotWarning: '第一次未保存' }));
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
    expect(result.current.error).toBeNull();
    // Prior warnings are cleared while the new request is in flight.
    expect(result.current.warnings).toEqual([]);

    await act(async () => {
      pending.resolve(jsonResponse(heatPayloadFor(queryOf(scanUrls(fetchMock)[1]), { warnings: ['第二次'] })));
      await scanPromise;
    });
    expect(result.current.scanning).toBe(false);
    expect(result.current.warnings).toEqual(['第二次']);
    expect(result.current.result).not.toBe(afterFirst);
    expect(result.current.result?.method).toBe('heat');
    expect(result.current.error).toBeNull();
  });

  it('a failed in-flight scan keeps the old result and restores the previous warnings', async () => {
    const old = makeHeatSnapshot();
    old.data.warnings = ['旧警告'];
    const pending = deferred<Response>();
    stubApi({
      snapshots: () => snapshotBody({ heat: old }),
      scan: () => pending.promise,
    });
    const { result } = await readyWorkspace();
    expect(result.current.warnings).toEqual(['旧警告']);

    let scanPromise!: Promise<void>;
    act(() => {
      scanPromise = result.current.scan();
    });
    expect(result.current.scanning).toBe(true);
    expect(result.current.result).toBe(old);
    expect(result.current.warnings).toEqual([]);

    await act(async () => {
      pending.reject(new Error('网络断了'));
      await scanPromise;
    });
    expect(result.current.scanning).toBe(false);
    expect(result.current.error).toBe('网络断了');
    expect(result.current.result).toBe(old);
    expect(result.current.warnings).toEqual(['旧警告']);
  });
});

describe('useScanWorkspace · stale responses', () => {
  it('a newer scan supersedes an older in-flight scan: the stale success never overwrites it', async () => {
    const first = deferred<Response>();
    let call = 0;
    const fetchMock = stubApi({
      scan: (_url, query) => {
        call += 1;
        if (call === 1) return first.promise;
        return jsonResponse(heatPayloadFor(query, { warnings: ['第二次'] }));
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
    expect(result.current.scanning).toBe(false);
    const secondResult = result.current.result;
    expect(secondResult).not.toBeNull();
    expect(result.current.warnings).toEqual(['第二次']);

    await act(async () => {
      first.resolve(jsonResponse(heatPayloadFor(queryOf(scanUrls(fetchMock)[0]), { warnings: ['第一次'] })));
      await firstPromise;
    });

    expect(result.current.result).toBe(secondResult);
    expect(result.current.warnings).toEqual(['第二次']);
    expect(result.current.error).toBeNull();
    expect(result.current.scanning).toBe(false);
    expect(scanUrls(fetchMock)).toHaveLength(2);
  });

  it('a stale success cannot overwrite the error/result of a newer failed scan', async () => {
    const initial = makeHeatSnapshot();
    const first = deferred<Response>();
    let call = 0;
    const fetchMock = stubApi({
      snapshots: () => snapshotBody({ heat: initial }),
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
      first.resolve(jsonResponse(heatPayloadFor(queryOf(scanUrls(fetchMock)[0]))));
      await firstPromise;
    });

    expect(result.current.error).toBe('第二次失败');
    expect(result.current.result).toBe(initial);
    expect(result.current.scanning).toBe(false);
    expect(scanUrls(fetchMock)).toHaveLength(2);
  });

  it('drops a late response after unmount without throwing', async () => {
    const pending = deferred<Response>();
    const fetchMock = stubApi({ scan: () => pending.promise });
    const { result, unmount } = await readyWorkspace();

    let scanPromise!: Promise<void>;
    act(() => {
      scanPromise = result.current.scan();
    });
    unmount();
    await act(async () => {
      pending.resolve(jsonResponse(heatPayloadFor(queryOf(scanUrls(fetchMock)[0]))));
      await scanPromise;
    });
    await expect(scanPromise).resolves.toBeUndefined();
  });
});

describe('useScanWorkspace · restored warnings', () => {
  it('restores data warnings with the snapshot and keeps them across scope/source switches', async () => {
    const heat = makeHeatSnapshot({ scope: 'equity', source: 'okx' });
    heat.data.warnings = ['限频退避：等待权重窗口'];
    stubApi({ snapshots: () => snapshotBody({ heat }) });
    const { result } = await readyWorkspace();

    expect(result.current.result).toBe(heat);
    expect(result.current.warnings).toEqual(['限频退避：等待权重窗口']);

    act(() => {
      result.current.changeScope('crypto');
    });
    expect(result.current.result).toBe(heat);
    expect(result.current.warnings).toEqual(['限频退避：等待权重窗口']);

    act(() => {
      result.current.changeSource('binance');
    });
    expect(result.current.result).toBe(heat);
    expect(result.current.warnings).toEqual(['限频退避：等待权重窗口']);
  });

  it('clears the hydration warning after a successful scan', async () => {
    stubApi({
      snapshots: () => jsonResponse({ snapshots: {} }, false, 500),
      scan: (_url, query) => jsonResponse(heatPayloadFor(query)),
    });
    const { result } = await readyWorkspace();
    expect(result.current.hydrationWarning).toBe(SNAPSHOT_LOAD_WARNING);
    expect(result.current.result).toBeNull();

    await act(async () => {
      await result.current.scan();
    });
    expect(result.current.hydrationWarning).toBeNull();
    expect(result.current.warnings).toEqual([]);
    expect(result.current.result?.method).toBe('heat');
    expect(result.current.error).toBeNull();
  });
});
