// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeatRow, HeatScanPayload } from '../src/domain/market-heat';
import { App } from '../src/ui/App';
import { makeHeatSnapshot, SNAPSHOT_ANCHOR, SNAPSHOT_SCANNED_AT, SNAPSHOT_SAVED_AT } from './scan-snapshot-fixtures';

vi.mock('../src/ui/OtherCoinChart', async () => {
  const React = await import('react');
  return {
    OtherCoinChart: (props: {
      initialInstrument?: string;
      candleSource?: string;
      entryTime?: string;
      timeframe?: string;
      drawable?: boolean;
      board?: string;
    }) => React.createElement('div', {
      'data-testid': 'mock-other-coin-chart',
      'data-instrument': props.initialInstrument ?? '',
      'data-source': props.candleSource ?? '',
      'data-entry-time': props.entryTime ?? '',
      'data-timeframe': props.timeframe ?? '',
      'data-drawable': props.drawable ? 'true' : 'false',
      'data-board': props.board ?? '',
    }),
  };
});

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

function activityRow(instrument: string, activityScore: number): HeatRow {
  return {
    instrument,
    changePct: activityScore / 2,
    windowQuoteVolume: activityScore * 1e8,
    isReviewCoin: false,
    quoteVolumeRatio20d: activityScore,
    rangeRatio20d: activityScore / 2,
    activityScore,
    recent4hVolumeIntensity: 2,
  };
}

const ROWS = [
  activityRow('ETHUSDT', 9),
  activityRow('BTCUSDT', 7),
  activityRow('SOLUSDT', 5),
];

function heatPayload(
  rows: HeatRow[],
  overrides: { source?: string; scannedAt?: string; anchor?: number } = {},
): HeatScanPayload {
  const snapshot = makeHeatSnapshot({});
  return {
    ...snapshot.data,
    source: (overrides.source ?? 'bitget') as HeatScanPayload['source'],
    anchor: overrides.anchor ?? SNAPSHOT_ANCHOR,
    scannedAt: overrides.scannedAt ?? SNAPSHOT_SCANNED_AT,
    stats: {
      ...snapshot.data.stats,
      poolSize: rows.length,
      coveredCount: rows.length,
      upCount: rows.length,
      downCount: 0,
    },
    activityCandidates: rows,
    activityPoolSize: rows.length,
  };
}

function makeAppHeatSnapshot(rows: HeatRow[] = ROWS) {
  const base = makeHeatSnapshot({
    source: 'bitget',
    anchor: SNAPSHOT_ANCHOR,
    scannedAt: SNAPSHOT_SCANNED_AT,
    savedAt: SNAPSHOT_SAVED_AT,
  });
  return {
    ...base,
    data: heatPayload(rows, {
      source: 'bitget',
      scannedAt: base.scannedAt,
      anchor: base.anchor,
    }),
  };
}

function makeFetch({
  snapshots,
  scan,
}: {
  snapshots: { snapshots: unknown };
  scan?: (url: URL) => Response | Promise<Response>;
}) {
  return vi.fn((input: RequestInfo | URL) => {
    const raw = String(input);
    const url = new URL(raw, 'http://local');
    if (url.pathname === '/api/trades') {
      return Promise.resolve(jsonResponse({ trades: [], instruments: [], tags: [], tagCounts: {}, sources: [] }));
    }
    if (url.pathname === '/api/free-replay/sessions') return Promise.resolve(jsonResponse({ sessions: [] }));
    if (url.pathname === '/api/scan/snapshots') return Promise.resolve(jsonResponse(snapshots));
    if (url.pathname === '/api/scan/config') return Promise.resolve(jsonResponse({ source: 'bitget' }));
    if (url.pathname === '/api/scan' && url.searchParams.get('method')) {
      if (scan) return Promise.resolve(scan(url));
      return Promise.resolve(jsonResponse({ error: 'unexpected scan' }, false, 500));
    }
    return Promise.resolve(jsonResponse({}));
  });
}

async function enterScan() {
  fireEvent.click(screen.getByRole('button', { name: '选品' }));
  // 选品 is heat-only now: the old 方法 <select> is a static row, so wait for
  // the remaining form input instead.
  await screen.findByLabelText('扫描时间点');
}

function reviewDrawer(): HTMLElement {
  const drawer = document.querySelector('.heat-review-drawer');
  if (!(drawer instanceof HTMLElement)) throw new Error('heat review drawer is not open');
  return drawer;
}

function chart(): HTMLElement {
  return screen.getByTestId('mock-other-coin-chart');
}

function rowFor(container: HTMLElement, instrument: string): HTMLElement {
  const row = Array.from(container.querySelectorAll<HTMLElement>('.heat-activity-table tbody tr'))
    .find((item) => item.textContent?.includes(instrument));
  if (!row) throw new Error(`row not found for ${instrument}`);
  return row;
}

function scanCalls(fetchMock: ReturnType<typeof makeFetch>): string[] {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.startsWith('/api/scan?'));
}

beforeEach(() => {
  installTestStorage();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('App heat chart review', () => {
  it('opens a frozen queue, moves through charts in place, and ends without wrapping', async () => {
    const snapshot = makeAppHeatSnapshot();
    const fetchMock = makeFetch({ snapshots: { snapshots: { heat: snapshot } } });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<App />);

    await enterScan();
    fireEvent.click(await screen.findByRole('button', { name: '开始筛图' }));

    await waitFor(() => expect(chart().dataset.instrument).toBe('ETHUSDT'));
    expect(chart().dataset.source).toBe('bitget');
    expect(chart().dataset.drawable).toBe('true');
    expect(chart().dataset.board).toBe('scan');
    const entryTime = chart().dataset.entryTime;
    expect(reviewDrawer()).toHaveTextContent('筛图 1/3');

    const drawer = reviewDrawer();
    expect(within(drawer).queryByText('结论')).not.toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: '认可' })).not.toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: '淘汰' })).not.toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: '待定' })).not.toBeInTheDocument();

    fireEvent.click(within(drawer).getByRole('button', { name: '下一只' }));
    await waitFor(() => expect(chart().dataset.instrument).toBe('BTCUSDT'));
    expect(reviewDrawer()).toHaveTextContent('筛图 2/3');
    expect(reviewDrawer()).toBeTruthy();
    expect(chart().dataset.entryTime).toBe(entryTime);

    fireEvent.click(within(reviewDrawer()).getByRole('button', { name: '下一只' }));
    await waitFor(() => expect(chart().dataset.instrument).toBe('SOLUSDT'));
    expect(reviewDrawer()).toHaveTextContent('筛图 3/3');
    expect(within(reviewDrawer()).getByRole('button', { name: '已到末尾' })).toBeDisabled();
    expect(within(reviewDrawer()).queryByRole('button', { name: '下一只' })).not.toBeInTheDocument();
    expect(scanCalls(fetchMock)).toHaveLength(0);

    fireEvent.click(within(reviewDrawer()).getByRole('button', { name: '关闭' }));
    expect(document.querySelector('.heat-review-drawer')).toBeNull();
  });

  it('uses the displayed snapshot source rather than the live form source and closes on leaving 选品', async () => {
    const snapshot = makeAppHeatSnapshot();
    const fetchMock = makeFetch({ snapshots: { snapshots: { heat: snapshot } } });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<App />);

    await enterScan();
    const sourceSwitch = Array.from(container.querySelectorAll<HTMLElement>('.coin-scan-scope'))
      .find((item) => item.textContent?.includes('OKX'));
    if (!sourceSwitch) throw new Error('source switch not found');
    fireEvent.click(within(sourceSwitch).getByRole('button', { name: 'OKX' }));

    fireEvent.click(within(rowFor(container, 'BTCUSDT')).getByRole('button', { name: '看图' }));
    await waitFor(() => expect(chart().dataset.instrument).toBe('BTCUSDT'));
    expect(chart().dataset.source).toBe('bitget');
    expect(reviewDrawer()).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '交易复盘' }));
    expect(document.querySelector('.heat-review-drawer')).toBeNull();

    await enterScan();
    await screen.findByRole('button', { name: '开始筛图' });
    expect(document.querySelector('.heat-review-drawer')).toBeNull();
    expect(scanCalls(fetchMock)).toHaveLength(0);
  });

  it('keeps the chart open on a failed rescan and closes it on a successful rescan', async () => {
    let scanMode: 'fail' | 'success' = 'fail';
    const snapshot = makeAppHeatSnapshot();
    const newScannedAt = new Date(SNAPSHOT_ANCHOR + 15 * 60_000).toISOString();
    const fetchMock = makeFetch({
      snapshots: { snapshots: { heat: snapshot } },
      scan: (url) => {
        expect(url.searchParams.get('method')).toBe('heat');
        if (scanMode === 'fail') return jsonResponse({ error: 'scan failed' }, false, 502);
        return jsonResponse(heatPayload(ROWS, { source: 'bitget', scannedAt: newScannedAt }));
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    await enterScan();
    fireEvent.click(await screen.findByRole('button', { name: '开始筛图' }));
    await waitFor(() => expect(chart().dataset.instrument).toBe('ETHUSDT'));

    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    await screen.findByText('scan failed');
    expect(reviewDrawer()).toBeTruthy();

    scanMode = 'success';
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    await waitFor(() => expect(document.querySelector('.heat-review-drawer')).toBeNull());
    expect(scanCalls(fetchMock)).toHaveLength(2);
  });

  it('keeps an open chart and the displayed result when switching 品种, and scans the chosen scope next', async () => {
    const snapshot = makeAppHeatSnapshot();
    const newScannedAt = new Date(SNAPSHOT_ANCHOR + 10 * 60_000).toISOString();
    const fetchMock = makeFetch({
      snapshots: { snapshots: { heat: snapshot } },
      scan: () => jsonResponse(heatPayload(ROWS, { source: 'bitget', scannedAt: newScannedAt })),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<App />);

    await enterScan();
    fireEvent.click(await screen.findByRole('button', { name: '开始筛图' }));
    await waitFor(() => expect(chart().dataset.instrument).toBe('ETHUSDT'));

    const scopeSwitch = Array.from(container.querySelectorAll<HTMLElement>('.coin-scan-scope'))
      .find((item) => item.textContent?.includes('股票'));
    if (!scopeSwitch) throw new Error('scope switch not found');
    fireEvent.click(within(scopeSwitch).getByRole('button', { name: '股票' }));

    // 品种 is only a recorded preference this round: no request, no closed chart, no cleared result.
    expect(reviewDrawer()).toBeTruthy();
    expect(chart().dataset.instrument).toBe('ETHUSDT');
    expect(screen.getByRole('button', { name: '开始筛图' })).toBeInTheDocument();
    expect(scanCalls(fetchMock)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    await waitFor(() => expect(scanCalls(fetchMock)).toHaveLength(1));
    const url = new URL(scanCalls(fetchMock)[0]!, 'http://local');
    expect(url.searchParams.get('method')).toBe('heat');
    expect(url.searchParams.get('scope')).toBe('equity');
    expect(url.searchParams.get('source')).toBe('bitget');
    // A successful rescan owns the display: the new snapshot closes the old chart.
    await waitFor(() => expect(document.querySelector('.heat-review-drawer')).toBeNull());
  });
});
