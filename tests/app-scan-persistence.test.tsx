// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeatRow, HeatScanPayload } from '../src/domain/market-heat';
import type { MarketDataSource, ScanScope } from '../src/domain/scan-scope';
import { App } from '../src/ui/App';
import { UI_ANALYSIS_ANCHOR, uiRunningSnapshot } from './visual-analysis-ui-fixtures';
import { makeHeatSnapshot, SNAPSHOT_ANCHOR } from './scan-snapshot-fixtures';
import { toLocalDateTimeInput } from '../src/ui/scan-snapshot-view';

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as Response;
}

function installTestStorage() {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, String(value)),
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
}

function activityRow(instrument: string): HeatRow {
  return {
    instrument,
    changePct: 1.25,
    windowQuoteVolume: 1e9,
    isReviewCoin: false,
    quoteVolumeRatio20d: 2.4,
    rangeRatio20d: 1.8,
    activityScore: 7.5,
    recent4hVolumeIntensity: 1.4,
  };
}

/**
 * A guard-valid heat snapshot whose activity list holds real rows, so the App
 * tests can assert the restored result is the one actually displayed.
 */
function snapshotWithRows(options: {
  scope?: ScanScope;
  source?: MarketDataSource;
  anchor?: number;
  anchorExplicit?: boolean;
  savedAt?: string;
  rows?: string[];
} = {}) {
  const rows = (options.rows ?? ['ETHUSDT']).map(activityRow);
  const base = makeHeatSnapshot({
    scope: options.scope,
    source: options.source,
    anchor: options.anchor,
    anchorExplicit: options.anchorExplicit,
    savedAt: options.savedAt,
  });
  return {
    ...base,
    data: {
      ...base.data,
      stats: {
        ...base.data.stats,
        poolSize: rows.length,
        coveredCount: rows.length,
        upCount: rows.length,
        downCount: 0,
      },
      activityCandidates: rows,
      activityPoolSize: rows.length,
    },
  };
}

function payloadFor(
  rows: string[],
  overrides: { source?: MarketDataSource; anchor?: number; scannedAt?: string } = {},
): HeatScanPayload {
  const data = snapshotWithRows({ rows, source: overrides.source, anchor: overrides.anchor }).data;
  return {
    ...data,
    ...(overrides.scannedAt === undefined ? {} : { scannedAt: overrides.scannedAt }),
  };
}

function baseFetch(handlers: {
  snapshots: unknown;
  configSource?: string;
  scan?: (url: URL) => Response | Promise<Response>;
  visualRun?: (runId: string) => Response | Promise<Response>;
  onUnexpected?: (url: string) => void;
}) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const parsed = new URL(url, 'http://local');
    if (parsed.pathname === '/api/trades') return Promise.resolve(jsonResponse({ trades: [], instruments: [], tags: [], tagCounts: {}, sources: [] }));
    if (parsed.pathname === '/api/free-replay/sessions') return Promise.resolve(jsonResponse({ sessions: [] }));
    if (parsed.pathname === '/api/scan/snapshots') return Promise.resolve(jsonResponse(handlers.snapshots));
    if (parsed.pathname === '/api/scan/config') return Promise.resolve(jsonResponse({ source: handlers.configSource ?? 'bitget' }));
    if (parsed.pathname === '/api/scan' && parsed.searchParams.get('method')) {
      if (handlers.scan) return Promise.resolve(handlers.scan(parsed));
      handlers.onUnexpected?.(url);
      return Promise.resolve(jsonResponse({ error: 'unexpected scan' }, false, 500));
    }
    if (parsed.pathname === '/api/visual-analysis/run' && parsed.searchParams.has('id')) {
      const id = parsed.searchParams.get('id') ?? '';
      if (handlers.visualRun) return Promise.resolve(handlers.visualRun(id));
      return Promise.resolve(jsonResponse({ error: 'Visual-analysis run not found' }, false, 404));
    }
    if (parsed.pathname === '/api/visual-analysis/runs') {
      handlers.onUnexpected?.(url);
      return Promise.resolve(jsonResponse({ error: 'unexpected create' }, false, 500));
    }
    handlers.onUnexpected?.(url);
    return Promise.resolve(jsonResponse({}));
  });
}

function enterScanButton() {
  fireEvent.click(screen.getByRole('button', { name: '选品' }));
}

async function enterScan() {
  enterScanButton();
  // The method <select> is gone; the panel is ready once 扫描时间点 is rendered.
  await screen.findByLabelText('扫描时间点');
}

function panelOf(container: HTMLElement): HTMLElement {
  const panel = container.querySelector('.coin-scan-panel');
  if (!(panel instanceof HTMLElement)) throw new Error('coin scan panel not found');
  return panel;
}

function scanCalls(fetchMock: ReturnType<typeof baseFetch>): string[] {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.startsWith('/api/scan?'));
}

function snapshotCalls(fetchMock: ReturnType<typeof baseFetch>): string[] {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url === '/api/scan/snapshots');
}

function queryOfScan(url: string): URLSearchParams {
  return new URL(url, 'http://local').searchParams;
}

function headerText(container: HTMLElement): string {
  return container.querySelector('.detail-header')?.textContent ?? '';
}

/** Raw legacy rows that old SQLite databases / stale clients could still return. */
function legacyEntry(method: 'shrink' | 'watch') {
  return {
    version: 1,
    method,
    scope: 'crypto',
    source: 'bitget',
    anchor: SNAPSHOT_ANCHOR,
    anchorExplicit: false,
    scannedAt: '2026-12-28T04:00:30.000Z',
    savedAt: '2026-12-28T04:00:31.000Z',
    data: {
      scanned: [],
      qualifiedCount: 0,
      params: { method, source: 'bitget', anchor: SNAPSHOT_ANCHOR },
      scannedAt: '2026-12-28T04:00:30.000Z',
    },
  };
}

beforeEach(() => {
  installTestStorage();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('App scan snapshot persistence (heat-only)', () => {
  it('restores the last heat snapshot and form on entering 选品 without requesting a new scan', async () => {
    const anchor = new Date(2026, 11, 28, 9, 15, 0).getTime();
    const snapshot = snapshotWithRows({
      anchor,
      anchorExplicit: true,
      scope: 'crypto',
      source: 'okx',
      rows: ['ETHUSDT'],
    });
    const fetchMock = baseFetch({ snapshots: { snapshots: { heat: snapshot } } });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<App />);

    await enterScan();
    await waitFor(() => expect(screen.getByText('ETHUSDT')).toBeTruthy());

    const panel = panelOf(container);
    expect(within(panel).getByRole('button', { name: '加密' })).toHaveClass('selected');
    expect(within(panel).getByRole('button', { name: 'OKX' })).toHaveClass('selected');
    expect(within(panel).getByRole('button', { name: 'Bitget' })).not.toHaveClass('selected');
    expect(within(panel).getByText('方法').closest('.coin-scan-scope-row')).toHaveTextContent('热度');
    expect(screen.getByLabelText('扫描时间点')).toHaveValue(toLocalDateTimeInput(anchor));

    expect(screen.getByText('选品结果 · 活跃度')).toBeTruthy();
    const header = headerText(container);
    expect(header).toContain('扫描于');
    expect(header).toContain('OKX');
    expect(header).toContain('锚点');
    expect(header).not.toContain('当前');
    expect(screen.queryByText('在左侧选择参数并点击「扫描」')).toBeNull();

    expect(scanCalls(fetchMock)).toEqual([]);
    expect(snapshotCalls(fetchMock)).toHaveLength(1);

    // The legacy method UI is gone from the whole page.
    const pageText = container.textContent ?? '';
    for (const legacy of ['主升浪候选', '标线监控', '扫描数量', '最低成交额']) {
      expect(pageText).not.toContain(legacy);
    }
    // The only table on the page is the heat activity list — no legacy 距线/粗筛 columns.
    expect(container.querySelector('.coin-scan-detail-table')).toBeNull();
    expect(container.querySelector('.coin-scan-coarse')).toBeNull();
    expect(container.querySelector('.heat-activity-table')).not.toBeNull();
  });

  it('restores an equity-scoped heat snapshot and its 股票 preference after a refresh without auto scanning', async () => {
    const anchor = new Date(2026, 11, 28, 9, 30, 0).getTime();
    const snapshot = snapshotWithRows({
      anchor,
      anchorExplicit: true,
      scope: 'equity',
      source: 'okx',
      rows: ['SOLUSDT'],
    });
    // The live config source (binance) must be ignored in favour of the snapshot's OKX.
    const fetchMock = baseFetch({ snapshots: { snapshots: { heat: snapshot } }, configSource: 'binance' });
    vi.stubGlobal('fetch', fetchMock);

    const first = render(<App />);
    await enterScan();
    await waitFor(() => expect(screen.getByText('SOLUSDT')).toBeTruthy());
    const firstPanel = panelOf(first.container);
    expect(within(firstPanel).getByRole('button', { name: '股票' })).toHaveClass('selected');
    expect(within(firstPanel).getByRole('button', { name: 'OKX' })).toHaveClass('selected');
    expect(screen.getByLabelText('扫描时间点')).toHaveValue(toLocalDateTimeInput(anchor));
    first.unmount();

    // Simulate a browser refresh: a fresh App mount reads the same snapshots again.
    const second = render(<App />);
    await enterScan();
    await waitFor(() => expect(screen.getByText('SOLUSDT')).toBeTruthy());
    const secondPanel = panelOf(second.container);
    expect(within(secondPanel).getByRole('button', { name: '股票' })).toHaveClass('selected');
    expect(within(secondPanel).getByRole('button', { name: '加密' })).not.toHaveClass('selected');
    expect(within(secondPanel).getByRole('button', { name: 'OKX' })).toHaveClass('selected');
    expect(screen.getByLabelText('扫描时间点')).toHaveValue(toLocalDateTimeInput(anchor));
    expect(screen.getByText('选品结果 · 活跃度')).toBeTruthy();
    expect(headerText(second.container)).toContain('扫描于');
    expect(headerText(second.container)).toContain('OKX');
    expect(headerText(second.container)).toContain('锚点');

    expect(scanCalls(fetchMock)).toEqual([]);
    expect(snapshotCalls(fetchMock)).toHaveLength(2);
  });

  it('silently ignores legacy shrink/watch snapshot rows: no invalid-result warning and a heat scan still works', async () => {
    const fetchMock = baseFetch({
      snapshots: { snapshots: { shrink: legacyEntry('shrink'), watch: legacyEntry('watch') } },
      scan: () => jsonResponse(payloadFor(['BTCUSDT'], { source: 'bitget', anchor: SNAPSHOT_ANCHOR })),
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    await enterScan();

    // Old rows are ignored silently: no 「部分上次扫描结果无效」 and no load warning.
    expect(screen.queryByText(/部分上次扫描结果无效/)).toBeNull();
    expect(screen.queryByText(/上次扫描结果未能恢复/)).toBeNull();
    expect(screen.getByText('在左侧选择参数并点击「扫描」')).toBeTruthy();
    expect(screen.queryByText('选品结果 · 活跃度')).toBeNull();
    expect(scanCalls(fetchMock)).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    await waitFor(() => expect(screen.getByText('BTCUSDT')).toBeTruthy());

    expect(scanCalls(fetchMock)).toHaveLength(1);
    const query = queryOfScan(scanCalls(fetchMock)[0]);
    expect(query.get('method')).toBe('heat');
    expect(query.has('topN')).toBe(false);
    expect(query.has('minQuoteVolume24h')).toBe(false);
    expect(screen.queryByText(/部分上次扫描结果无效/)).toBeNull();
    expect(document.body.textContent ?? '').not.toContain('主升浪候选');
    expect(document.body.textContent ?? '').not.toContain('标线监控');
  });

  it('restores the heat snapshot from a mixed legacy/heat envelope without any partial warning', async () => {
    const heat = snapshotWithRows({ scope: 'equity', source: 'okx', rows: ['ADAUSDT'] });
    const fetchMock = baseFetch({
      snapshots: { snapshots: { shrink: legacyEntry('shrink'), watch: legacyEntry('watch'), heat } },
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<App />);

    await enterScan();
    await waitFor(() => expect(screen.getByText('ADAUSDT')).toBeTruthy());

    expect(within(panelOf(container)).getByRole('button', { name: '股票' })).toHaveClass('selected');
    expect(screen.getByText('选品结果 · 活跃度')).toBeTruthy();
    expect(screen.queryByText(/部分上次扫描结果无效/)).toBeNull();
    expect(screen.queryByText(/上次扫描结果未能恢复/)).toBeNull();
    expect(scanCalls(fetchMock)).toEqual([]);
  });

  it('keeps the displayed heat result when a rescan fails, then shows the successful heat rescan', async () => {
    const snapshot = snapshotWithRows({ anchor: SNAPSHOT_ANCHOR, anchorExplicit: false, rows: ['ETHUSDT'] });
    let failScan = true;
    const newScannedAt = new Date(SNAPSHOT_ANCHOR + 15 * 60_000).toISOString();
    const fetchMock = baseFetch({
      snapshots: { snapshots: { heat: snapshot } },
      scan: () => (failScan
        ? jsonResponse({ error: 'scan failed' }, false, 502)
        : jsonResponse(payloadFor(['SOLUSDT'], { source: 'bitget', anchor: SNAPSHOT_ANCHOR, scannedAt: newScannedAt }))),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<App />);

    await enterScan();
    await waitFor(() => expect(screen.getByText('ETHUSDT')).toBeTruthy());
    expect(screen.getByLabelText('扫描时间点')).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    await screen.findByText('scan failed');
    // The old result is still on screen and no legacy snapshot switch exists.
    expect(screen.getByText('ETHUSDT')).toBeTruthy();
    expect(screen.getByText('选品结果 · 活跃度')).toBeTruthy();
    expect(scanCalls(fetchMock)).toHaveLength(1);
    let query = queryOfScan(scanCalls(fetchMock)[0]);
    expect(query.get('method')).toBe('heat');
    expect(query.get('scope')).toBe('crypto');
    expect(query.get('source')).toBe('bitget');
    expect(query.has('anchor')).toBe(false);

    failScan = false;
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    await waitFor(() => expect(screen.getByText('SOLUSDT')).toBeTruthy());
    expect(screen.queryByText('ETHUSDT')).toBeNull();
    expect(screen.queryByText('scan failed')).toBeNull();
    expect(scanCalls(fetchMock)).toHaveLength(2);
    query = queryOfScan(scanCalls(fetchMock)[1]);
    expect(query.get('method')).toBe('heat');
    expect(query.get('scope')).toBe('crypto');
    expect(query.get('source')).toBe('bitget');
    expect(query.has('anchor')).toBe(false);

    const header = headerText(container);
    expect(header).toContain('扫描于');
    expect(header).toContain('扫描时点');
    expect(header).not.toContain('当前');
    expect(screen.getByLabelText('扫描时间点')).toHaveValue('');
  });

  it('switching 品种 to 股票 keeps the displayed heat result and the next scan sends scope=equity', async () => {
    const snapshot = snapshotWithRows({ anchor: SNAPSHOT_ANCHOR, anchorExplicit: false, rows: ['ETHUSDT'] });
    const newScannedAt = new Date(SNAPSHOT_ANCHOR + 60_000).toISOString();
    const fetchMock = baseFetch({
      snapshots: { snapshots: { heat: snapshot } },
      scan: () => jsonResponse(
        payloadFor(['ETHUSDT', 'SOLUSDT'], { source: 'bitget', anchor: SNAPSHOT_ANCHOR, scannedAt: newScannedAt }),
      ),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<App />);

    await enterScan();
    await waitFor(() => expect(screen.getByText('ETHUSDT')).toBeTruthy());
    const headerBefore = headerText(container);

    const panel = panelOf(container);
    fireEvent.click(within(panel).getByRole('button', { name: '股票' }));

    // No error, no method switch, no cleared result and no scan request.
    expect(within(panel).getByRole('button', { name: '股票' })).toHaveClass('selected');
    expect(screen.getByText('ETHUSDT')).toBeTruthy();
    expect(screen.getByText('选品结果 · 活跃度')).toBeTruthy();
    expect(screen.queryByText('在左侧选择参数并点击「扫描」')).toBeNull();
    expect(screen.queryByText('时间点无效,请检查')).toBeNull();
    expect(scanCalls(fetchMock)).toEqual([]);
    // The displayed result still describes its own snapshot context (realtime).
    expect(headerText(container)).toBe(headerBefore);
    expect(headerText(container)).toContain('扫描时点');

    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    await waitFor(() => expect(screen.getByText('SOLUSDT')).toBeTruthy());

    expect(scanCalls(fetchMock)).toHaveLength(1);
    const query = queryOfScan(scanCalls(fetchMock)[0]);
    expect(query.get('method')).toBe('heat');
    expect(query.get('scope')).toBe('equity');
    expect(query.get('source')).toBe('bitget');
    expect([...query.keys()].sort()).toEqual(['method', 'scope', 'source']);
    expect(query.has('anchor')).toBe(false);
    // The scan succeeded under the chosen scope; the result refreshes and the form keeps 股票.
    expect(screen.getByText('ETHUSDT')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: '股票' })).toHaveClass('selected');
    const headerAfter = headerText(container);
    expect(headerAfter).toContain('扫描于');
    expect(headerAfter).toContain('Bitget');
    expect(headerAfter).not.toContain('当前');
    expect(screen.queryByText(/部分上次扫描结果无效/)).toBeNull();
  });

  it('restores the persisted background AI run after a reload and never creates a new run just to reveal it', async () => {
    installTestStorage();
    window.localStorage.setItem('visual-analysis-run-id', JSON.stringify('run-ui-1'));
    const heat = makeHeatSnapshot({
      source: 'binance',
      anchor: UI_ANALYSIS_ANCHOR,
      scannedAt: new Date(UI_ANALYSIS_ANCHOR + 1000).toISOString(),
    });
    const fetchMock = baseFetch({
      snapshots: { snapshots: { heat } },
      visualRun: () => jsonResponse(uiRunningSnapshot()),
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    enterScanButton();
    await waitFor(() => expect(screen.getByLabelText('AI 行情分析面板')).toBeTruthy());
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/visual-analysis/run?id=run-ui-1'))).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/visual-analysis/runs')).toBe(false);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/scan?')).length).toBe(0);
  });

  it('does not fire a duplicate AI create before the restored run has been verified', async () => {
    installTestStorage();
    window.localStorage.setItem('visual-analysis-run-id', JSON.stringify('run-ui-1'));
    const heat = makeHeatSnapshot({
      source: 'binance',
      anchor: UI_ANALYSIS_ANCHOR,
      scannedAt: new Date(UI_ANALYSIS_ANCHOR + 1000).toISOString(),
    });
    let releaseRun!: (response: Response) => void;
    const pendingRun = new Promise<Response>((resolve) => { releaseRun = resolve; });
    const fetchMock = baseFetch({
      snapshots: { snapshots: { heat } },
      visualRun: () => pendingRun,
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    enterScanButton();
    await waitFor(() => expect(screen.getByLabelText('AI 行情分析面板')).toBeTruthy());
    const createButton = screen.getByRole('button', { name: 'AI 行情分析' }) as HTMLButtonElement;
    expect(createButton.disabled).toBe(true);
    fireEvent.click(createButton);
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/visual-analysis/runs')).toBe(false);

    releaseRun(jsonResponse(uiRunningSnapshot()));
    await waitFor(() => expect(createButton.disabled).toBe(true));
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/visual-analysis/runs')).toBe(false);
  });

  it('clears a stale restored AI run pointer on 404 and keeps the AI entry usable', async () => {
    installTestStorage();
    window.localStorage.setItem('visual-analysis-run-id', JSON.stringify('run-missing'));
    const heat = makeHeatSnapshot({
      source: 'binance',
      anchor: UI_ANALYSIS_ANCHOR,
      scannedAt: new Date(UI_ANALYSIS_ANCHOR + 1000).toISOString(),
    });
    const fetchMock = baseFetch({ snapshots: { snapshots: { heat } } });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    enterScanButton();
    await waitFor(() => expect(screen.getByLabelText('AI 行情分析面板')).toBeTruthy());
    await waitFor(() => expect(window.localStorage.getItem('visual-analysis-run-id')).toBeNull());
    await waitFor(() => expect(screen.queryByLabelText('AI 行情分析面板')).toBeNull());
    const createButton = screen.getByRole('button', { name: 'AI 行情分析' }) as HTMLButtonElement;
    expect(createButton.disabled).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/visual-analysis/runs')).toBe(false);
  });
});
