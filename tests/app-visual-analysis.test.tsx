// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/ui/App';
import type { VisualAnalysisSnapshot } from '../src/domain/visual-analysis';
import { UI_ANALYSIS_ANCHOR, uiHeatPayload, uiHeatRow, uiRunningSnapshot, uiVisualSnapshot } from './visual-analysis-ui-fixtures';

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

async function openHeatScan() {
  fireEvent.click(screen.getByRole('button', { name: '选品' }));
  // 选品 is heat-only now: no method <select> to pick; wait for the panel form.
  await waitFor(() => expect(screen.getByLabelText('扫描时间点')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: '扫描' }));
  await waitFor(() => expect(screen.getByText('选品结果 · 活跃度')).toBeTruthy());
}

beforeEach(() => {
  installTestStorage();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('App visual-analysis integration', () => {
  it('creates once through the real API, preserves current run across module switches, and resumes viewing it', async () => {
    const createDeferred = (() => {
      let resolve!: (response: Response) => void;
      const promise = new Promise<Response>((res) => { resolve = res; });
      return { promise, resolve };
    })();
    const heat = uiHeatPayload(Array.from({ length: 8 }, (_, index) => uiHeatRow(index)));
    const running = uiRunningSnapshot();
    let runId = '';
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/trades?')) return Promise.resolve(jsonResponse({ trades: [], instruments: [], tags: [], tagCounts: {} }));
      if (url === '/api/free-replay/sessions') return Promise.resolve(jsonResponse([]));
      if (url === '/api/scan/config') return Promise.resolve(jsonResponse({ source: 'binance' }));
      if (url === '/api/scan/snapshots') return Promise.resolve(jsonResponse({ snapshots: {} }));
      if (url.startsWith('/api/scan?')) return Promise.resolve(jsonResponse(heat));
      if (url === '/api/visual-analysis/runs') return createDeferred.promise;
      if (url.startsWith('/api/visual-analysis/run?')) {
        expect(url).toContain(`id=${runId}`);
        return Promise.resolve(jsonResponse(running));
      }
      if (url === '/api/visual-analysis/cancel') return Promise.resolve(jsonResponse({ ok: true, ...uiVisualSnapshot('cancelled') }));
      return Promise.reject(new Error(`Unexpected request: ${url} ${init?.method ?? 'GET'}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await openHeatScan();
    const entry = screen.getByRole('button', { name: 'AI 行情分析' });
    fireEvent.click(entry);
    fireEvent.click(entry);
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/visual-analysis/runs')).toHaveLength(1);

    runId = 'run-ui-1';
    await act(async () => {
      createDeferred.resolve(jsonResponse({ runId, ...running }, true, 202));
      await createDeferred.promise;
    });
    expect(window.localStorage.getItem('visual-analysis-run-id')).toBe(JSON.stringify(runId));
    await waitFor(() => expect(screen.getByLabelText('AI 行情分析面板')).toBeTruthy());
    const createCall = fetchMock.mock.calls.find(([url]) => String(url) === '/api/visual-analysis/runs');
    const request = JSON.parse(String(createCall?.[1]?.body));
    expect(request).toMatchObject({ source: 'binance', anchor: UI_ANALYSIS_ANCHOR, heatLimit: 5 });
    expect(request.heatRows).toHaveLength(5);
    expect(request.heatRows[0].instrument).toBe('COIN7USDT');
    expect((screen.getByRole('button', { name: 'AI 行情分析' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '交易复盘' }));
    expect(screen.queryByLabelText('AI 行情分析面板')).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/visual-analysis/cancel')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '选品' }));
    await waitFor(() => expect(screen.getByLabelText('AI 行情分析面板')).toBeTruthy());
    expect(screen.getByText('BTCUSDT', { selector: '.visual-analysis-active-list li' })).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/visual-analysis/runs')).toHaveLength(1);
  });

  it('shows API creation errors and re-enables entry after a terminal poll', async () => {
    const heat = uiHeatPayload([uiHeatRow(1)]);
    let failCreate = true;
    let snapshot: VisualAnalysisSnapshot = uiRunningSnapshot();
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/trades?')) return Promise.resolve(jsonResponse({ trades: [], instruments: [], tags: [], tagCounts: {} }));
      if (url === '/api/free-replay/sessions') return Promise.resolve(jsonResponse([]));
      if (url === '/api/scan/config') return Promise.resolve(jsonResponse({ source: 'binance' }));
      if (url === '/api/scan/snapshots') return Promise.resolve(jsonResponse({ snapshots: {} }));
      if (url.startsWith('/api/scan?')) return Promise.resolve(jsonResponse(heat));
      if (url === '/api/visual-analysis/runs') {
        if (failCreate) return Promise.resolve(jsonResponse({ error: '视觉模型配置无效' }, false, 400));
        return Promise.resolve(jsonResponse({ runId: 'run-ui-1', ...snapshot }, true, 202));
      }
      if (url.startsWith('/api/visual-analysis/run?')) return Promise.resolve(jsonResponse(snapshot));
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await openHeatScan();
    fireEvent.click(screen.getByRole('button', { name: 'AI 行情分析' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('视觉模型配置无效'));
    expect(screen.queryByLabelText('AI 行情分析面板')).toBeNull();
    expect((screen.getByRole('button', { name: 'AI 行情分析' }) as HTMLButtonElement).disabled).toBe(false);

    failCreate = false;
    snapshot = uiVisualSnapshot('partial');
    fireEvent.click(screen.getByRole('button', { name: 'AI 行情分析' }));
    await waitFor(() => expect(screen.getByLabelText('AI 行情分析面板')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('总进度 3/3')).toBeTruthy());
    expect((screen.getByRole('button', { name: 'AI 行情分析' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
