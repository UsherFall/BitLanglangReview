// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/ui/App';
import { UI_ANALYSIS_ANCHOR, uiRunningSnapshot } from './visual-analysis-ui-fixtures';
import { makeHeatSnapshot, makeScanRow, makeShrinkSnapshot, makeWatchSnapshot, SNAPSHOT_ANCHOR, SNAPSHOT_SCANNED_AT } from './scan-snapshot-fixtures';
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

type ScanResponseOverride = Response | (() => Response);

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

async function enterScan() {
  fireEvent.click(screen.getByRole('button', { name: '选品' }));
  await screen.findByLabelText('方法');
}

beforeEach(() => {
  installTestStorage();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('App scan snapshot persistence', () => {
  it('restores the last snapshot and form on entering 选品 without requesting a new scan', async () => {
    const anchor = Date.parse('2026-12-28T09:15:00+08:00');
    const snapshot = makeShrinkSnapshot({
      rows: [makeScanRow({ instrument: 'ETHUSDT', lastPrice: 123.45 })],
      anchor,
      anchorExplicit: true,
      topN: 50,
      minQuoteVolume24h: 123456,
    });
    const fetchMock = baseFetch({ snapshots: { snapshots: { shrink: snapshot } } });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<App />);

    await enterScan();
    await waitFor(() => expect(screen.getByText('ETHUSDT')).toBeTruthy());

    expect((screen.getByLabelText('方法') as HTMLSelectElement).value).toBe('shrink');
    expect((screen.getByLabelText('扫描数量') as HTMLInputElement).value).toBe('50');
    expect((screen.getByLabelText('最低成交额') as HTMLInputElement).value).toBe('123456');
    expect((screen.getByLabelText('扫描时间点') as HTMLInputElement).value).toBe(toLocalDateTimeInput(anchor));

    const context = container.querySelector('.coin-scan-snapshot-context')?.textContent ?? '';
    expect(context).toContain('扫描于');
    expect(context).toContain('Bitget');
    expect(context).toContain('锚点');
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/scan?')).length).toBe(0);
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/scan/snapshots').length).toBe(1);
  });

  it('switches per-method snapshots and keeps the old result when a manual rescan fails', async () => {
    const shrink = makeShrinkSnapshot({ rows: [makeScanRow({ instrument: 'ETHUSDT' })] });
    const watch = makeWatchSnapshot({ rows: [makeScanRow({ instrument: 'SOLUSDT', coarse: undefined })] });
    let scanResponse: ScanResponseOverride = jsonResponse({ error: 'scan failed' }, false, 502);
    const fetchMock = baseFetch({
      snapshots: { snapshots: { shrink, watch } },
      scan: () => (typeof scanResponse === 'function' ? scanResponse() : scanResponse),
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    await enterScan();
    await waitFor(() => expect(screen.getByText('ETHUSDT')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('方法'), { target: { value: 'watch' } });
    await waitFor(() => expect(screen.getByText('SOLUSDT')).toBeTruthy());
    expect(screen.queryByText('ETHUSDT')).toBeNull();
    expect((screen.getByLabelText('扫描时间点') as HTMLInputElement).value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    await screen.findByText('scan failed');
    expect(screen.getByText('SOLUSDT')).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/scan?')).length).toBe(1);

    const newScannedAt = new Date(SNAPSHOT_ANCHOR + 60_000).toISOString();
    scanResponse = jsonResponse({
      scanned: [makeScanRow({ instrument: 'AVAXUSDT', coarse: undefined })],
      params: { method: 'watch', source: 'bitget', anchor: SNAPSHOT_ANCHOR },
      scannedAt: newScannedAt,
    });
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    await waitFor(() => expect(screen.getByText('AVAXUSDT')).toBeTruthy());
    expect(screen.queryByText('SOLUSDT')).toBeNull();
    expect(screen.queryByText('scan failed')).toBeNull();
    const scanCalls = fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/scan?'));
    expect(scanCalls).toHaveLength(2);
    const lastQuery = new URL(String(scanCalls[1][0]), 'http://local').searchParams;
    expect(lastQuery.get('method')).toBe('watch');
    expect(lastQuery.has('topN')).toBe(false);
    expect(lastQuery.has('minQuoteVolume24h')).toBe(false);
    const context = document.querySelector('.coin-scan-snapshot-context')?.textContent ?? '';
    expect(context).toContain('扫描于');
    expect(context).toContain('扫描时点');
    expect(context).not.toContain('当前');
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

    fireEvent.click(screen.getByRole('button', { name: '选品' }));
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

    fireEvent.click(screen.getByRole('button', { name: '选品' }));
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

    fireEvent.click(screen.getByRole('button', { name: '选品' }));
    await waitFor(() => expect(screen.getByLabelText('AI 行情分析面板')).toBeTruthy());
    await waitFor(() => expect(window.localStorage.getItem('visual-analysis-run-id')).toBeNull());
    await waitFor(() => expect(screen.queryByLabelText('AI 行情分析面板')).toBeNull());
    const createButton = screen.getByRole('button', { name: 'AI 行情分析' }) as HTMLButtonElement;
    expect(createButton.disabled).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/visual-analysis/runs')).toBe(false);
  });
});
