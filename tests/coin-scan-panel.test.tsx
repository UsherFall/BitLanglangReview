// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LevelWatchResponse, ScanResponse } from '../src/domain/coin-scan';
import type { HeatScanPayload } from '../src/domain/market-heat';
import type { ScanSnapshot } from '../src/domain/scan-snapshot';
import { defaultScanParams, type MarketDataSource, type ScanScope } from '../src/domain/scan-scope';
import { CoinScanPanel, CoinScanResults, type CoinScanPanelProps } from '../src/ui/CoinScanPanel';
import { HeatScanResults } from '../src/ui/HeatScanResults';
import { snapshotContextLabel, toLocalDateTimeInput } from '../src/ui/scan-snapshot-view';
import { useScanWorkspace } from '../src/ui/use-scan-workspace';
import {
  SNAPSHOT_ANCHOR,
  SNAPSHOT_SAVED_AT,
  SNAPSHOT_SCANNED_AT,
  makeHeatSnapshot,
  makeShrinkSnapshot,
  makeWatchSnapshot,
} from './scan-snapshot-fixtures';

/**
 * CoinScanPanel is now a CONTROLLED form: values + callbacks only, no state,
 * no fetch. These tests cover (a) the controlled contract itself and (b) the
 * end-to-end behaviour through a harness that wires it to the real
 * `useScanWorkspace` hook (the way App does) — so every behaviour the old
 * stateful panel tests covered is still exercised, including defaults,
 * config hydration, validation, scan queries, watch/heat and stale config.
 */

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as Response;
}

type StubHandlers = {
  snapshots?: () => Response | Promise<Response>;
  config?: () => Response | Promise<Response>;
  scan?: (query: URLSearchParams) => Response | Promise<Response>;
};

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
      return await handlers.scan(queryOf(url));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function allUrls(fetchMock: ReturnType<typeof stubApi>): string[] {
  return fetchMock.mock.calls.map(([input]) => String(input));
}

function scanCalls(fetchMock: ReturnType<typeof stubApi>): string[] {
  return allUrls(fetchMock).filter((url) => url.startsWith('/api/scan?'));
}

function queryOf(url: string): URLSearchParams {
  return new URLSearchParams(url.slice(url.indexOf('?') + 1));
}

function snapshotEnvelope(...snapshots: ScanSnapshot[]) {
  const map: Record<string, ScanSnapshot> = {};
  for (const snapshot of snapshots) map[snapshot.method] = snapshot;
  return jsonResponse({ snapshots: map });
}

function shrinkPayloadFor(query: URLSearchParams): ScanResponse {
  const anchorText = query.get('anchor');
  const source = (query.get('source') ?? 'bitget') as MarketDataSource;
  const scope = (query.get('scope') ?? 'crypto') as ScanScope;
  const topNText = query.get('topN');
  return makeShrinkSnapshot({
    anchor: anchorText === null ? SNAPSHOT_ANCHOR : Number(anchorText),
    anchorExplicit: anchorText !== null,
    source,
    scope,
    minQuoteVolume24h: Number(query.get('minQuoteVolume24h') ?? defaultScanParams(source, scope).minQuoteVolume24h),
    ...(topNText === null ? {} : { topN: Number(topNText) }),
    scannedAt: SNAPSHOT_SCANNED_AT,
    savedAt: SNAPSHOT_SAVED_AT,
  }).data;
}

function watchPayloadFor(query: URLSearchParams): LevelWatchResponse {
  const anchorText = query.get('anchor');
  const source = (query.get('source') ?? 'bitget') as MarketDataSource;
  const scope = (query.get('scope') ?? 'crypto') as ScanScope;
  return makeWatchSnapshot({
    anchor: anchorText === null ? SNAPSHOT_ANCHOR : Number(anchorText),
    anchorExplicit: anchorText !== null,
    source,
    scope,
    scannedAt: SNAPSHOT_SCANNED_AT,
  }).data;
}

function heatPayloadFor(query: URLSearchParams, anchorFor = (query: URLSearchParams): number => {
  const anchorText = query.get('anchor');
  return anchorText === null ? SNAPSHOT_ANCHOR : Number(anchorText);
}): HeatScanPayload {
  const source = (query.get('source') ?? 'bitget') as MarketDataSource;
  return makeHeatSnapshot({
    anchor: anchorFor(query),
    anchorExplicit: query.has('anchor'),
    source,
    scannedAt: SNAPSHOT_SCANNED_AT,
  }).data;
}

function HarnessResults({ result }: { result: ScanSnapshot | null }) {
  const noop = () => undefined;
  if (!result) {
    return (
      <CoinScanResults
        result={null}
        leaderCoins={[]}
        onToggleLeaderCoin={noop}
        demotedCoins={[]}
        onToggleDemotedCoin={noop}
      />
    );
  }
  if (result.method === 'heat') {
    return <HeatScanResults result={result.data} label={snapshotContextLabel(result)} />;
  }
  return (
    <CoinScanResults
      result={result.data}
      snapshot={result}
      leaderCoins={[]}
      onToggleLeaderCoin={noop}
      demotedCoins={[]}
      onToggleDemotedCoin={noop}
    />
  );
}

/** Mirrors App: the controlled panel + results driven by the real workspace hook. */
function ScanHarness() {
  const scan = useScanWorkspace(true);
  if (!scan.ready) return <div>正在恢复上次扫描…</div>;
  return (
    <>
      <CoinScanPanel
        scope={scan.scope}
        source={scan.source}
        method={scan.method}
        topN={scan.topN}
        minQuoteVolume24h={scan.minQuoteVolume24h}
        anchorInput={scan.anchorInput}
        scanning={scan.scanning}
        error={scan.error}
        warnings={scan.warnings}
        onScopeChange={scan.changeScope}
        onSourceChange={scan.changeSource}
        onMethodChange={scan.changeMethod}
        onTopNChange={scan.setTopN}
        onMinQuoteVolume24hChange={scan.setMinQuoteVolume24h}
        onAnchorInputChange={scan.setAnchorInput}
        onScan={scan.scan}
      />
      <HarnessResults result={scan.result} />
    </>
  );
}

const methodSelect = () => screen.getByLabelText('方法') as HTMLSelectElement;
/** The 品种 / 行情源 rows are both button groups, so one lookup serves both. */
const panelButton = (label: string) => screen.getByRole('button', { name: label });
const numberInputEls = () => [...document.querySelectorAll<HTMLInputElement>('.coin-scan-params input[type="number"]')];
const numberInputs = () => numberInputEls().map((input) => input.value);
const datetimeInput = () => document.querySelector<HTMLInputElement>('.coin-scan-params input[type="datetime-local"]')!;
const capInput = (source: MarketDataSource, scope: ScanScope) => {
  const topN = defaultScanParams(source, scope).topN;
  return topN === undefined ? '' : String(topN);
};

function controlledProps(overrides: Partial<CoinScanPanelProps> = {}): CoinScanPanelProps {
  return {
    scope: 'crypto',
    source: 'bitget',
    method: 'shrink',
    topN: '',
    minQuoteVolume24h: '100000',
    anchorInput: '',
    scanning: false,
    error: null,
    warnings: [],
    onScopeChange: vi.fn(),
    onSourceChange: vi.fn(),
    onMethodChange: vi.fn(),
    onTopNChange: vi.fn(),
    onMinQuoteVolume24hChange: vi.fn(),
    onAnchorInputChange: vi.fn(),
    onScan: vi.fn(),
    ...overrides,
  };
}

function renderPanel(overrides: Partial<CoinScanPanelProps> = {}) {
  const props = controlledProps(overrides);
  return { ...render(<CoinScanPanel {...props} />), props };
}

async function renderHarness() {
  const view = render(<ScanHarness />);
  await waitFor(() => expect(screen.getByLabelText('方法')).toBeInTheDocument());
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

describe('CoinScanPanel (controlled)', () => {
  it('renders the active sub-module and offers both, with 热度 only for crypto', () => {
    const { props, rerender } = renderPanel({ scope: 'crypto' });

    expect(panelButton('加密')).toHaveClass('selected');
    expect(panelButton('股票')).not.toHaveClass('selected');
    expect([...methodSelect().options].map((option) => option.value)).toEqual(['shrink', 'watch', 'heat']);
    // 10/21: 「距你标的线」→「主升浪候选」(扫什么), plus the new 标线监控 view.
    expect([...methodSelect().options].map((option) => option.textContent)).toEqual(['主升浪候选', '标线监控', '热度']);

    rerender(<CoinScanPanel {...props} scope="equity" />);
    expect(panelButton('股票')).toHaveClass('selected');
    expect(panelButton('加密')).not.toHaveClass('selected');
    expect([...methodSelect().options].map((option) => option.value)).toEqual(['shrink', 'watch']);
  });

  it('explains the candidate scan in plain language without algorithm jargon', () => {
    const { container } = renderPanel();

    const help = container.querySelector('.coin-scan-help');
    expect(help?.textContent).toContain('最近 23 根日线振幅较小、首尾变化不大');
    expect(help?.textContent).toContain('结果只是横盘候选，不代表已经启动，也不自动判断买点');
    expect(help?.textContent).toContain('你画线后，列表会显示现价离这些线还有多远');
    expect(help?.textContent).not.toContain('池内分位粗筛');
    expect(help?.textContent).not.toContain('净漂移');
    expect(help?.textContent).not.toContain('序列绝对底部');
  });

  it('is fully controlled: props drive the values and every edit is reported through a callback', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { props } = renderPanel({
      scope: 'equity',
      source: 'okx',
      method: 'shrink',
      topN: '42',
      minQuoteVolume24h: '1234',
      anchorInput: '2026-01-01T10:00',
      error: '出错了',
      warnings: ['warn-1', 'warn-2'],
    });

    expect(panelButton('股票')).toHaveClass('selected');
    expect(panelButton('OKX')).toHaveClass('selected');
    expect(methodSelect().value).toBe('shrink');
    expect(numberInputs()).toEqual(['42', '1234']);
    expect(datetimeInput().value).toBe('2026-01-01T10:00');
    expect(screen.getByText('出错了')).toHaveClass('panel-status', 'bad');
    expect(screen.getByText('warn-1')).toHaveClass('panel-status', 'warn');
    expect(screen.getByText('warn-2')).toBeInTheDocument();

    fireEvent.click(panelButton('加密'));
    expect(props.onScopeChange).toHaveBeenCalledWith('crypto');
    fireEvent.click(panelButton('币安'));
    expect(props.onSourceChange).toHaveBeenCalledWith('binance');
    fireEvent.change(methodSelect(), { target: { value: 'watch' } });
    expect(props.onMethodChange).toHaveBeenCalledWith('watch');
    fireEvent.change(numberInputEls()[0], { target: { value: '43' } });
    expect(props.onTopNChange).toHaveBeenCalledWith('43');
    fireEvent.change(numberInputEls()[1], { target: { value: '1235' } });
    expect(props.onMinQuoteVolume24hChange).toHaveBeenCalledWith('1235');
    fireEvent.change(datetimeInput(), { target: { value: '2026-01-01T11:00' } });
    expect(props.onAnchorInputChange).toHaveBeenCalledWith('2026-01-01T11:00');
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    expect(props.onScan).toHaveBeenCalledTimes(1);

    // A controlled panel never fetches (the hook owns all requests).
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not call the change callbacks when the active scope/source is re-clicked', () => {
    const { props } = renderPanel({ scope: 'crypto', source: 'bitget' });

    fireEvent.click(panelButton('加密'));
    fireEvent.click(panelButton('Bitget'));

    expect(props.onScopeChange).not.toHaveBeenCalled();
    expect(props.onSourceChange).not.toHaveBeenCalled();
  });

  it('disables the scan button and labels it 扫描中… while a scan is in flight', () => {
    const { props } = renderPanel({ scanning: true });
    const button = screen.getByRole('button', { name: '扫描中…' });

    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(props.onScan).not.toHaveBeenCalled();
  });

  it('hides the shrink params for watch/heat but keeps the anchor input', () => {
    renderPanel({ method: 'watch' });
    expect(numberInputEls()).toHaveLength(0);
    expect(datetimeInput()).toBeInTheDocument();

    // No props update is needed to inspect the heat copy of the help text.
    expect(document.querySelector('.coin-scan-help')?.textContent).not.toContain('最近 23 根日线');
  });
});

describe('CoinScanPanel + useScanWorkspace harness (选品)', () => {
  it('starts on the shared default source with the default params', async () => {
    const fetchMock = stubApi();
    await renderHarness();

    expect(panelButton('币安')).toBeInTheDocument();
    expect(panelButton('OKX')).toBeInTheDocument();
    expect(panelButton('Bitget')).toHaveClass('selected');
    expect(numberInputs()[0]).toBe(capInput('bitget', 'crypto'));
    expect(numberInputs()[1]).toBe(String(defaultScanParams('bitget', 'crypto').minQuoteVolume24h));
    expect(scanCalls(fetchMock)).toEqual([]);
  });

  it('adopts the server startup source during hydration and re-derives the defaults', async () => {
    stubApi({ config: () => jsonResponse({ source: 'binance' }) });
    await renderHarness();

    expect(panelButton('币安')).toHaveClass('selected');
    expect(panelButton('Bitget')).not.toHaveClass('selected');
    expect(numberInputs()[0]).toBe(capInput('binance', 'crypto'));
    expect(numberInputs()[1]).toBe(String(defaultScanParams('binance', 'crypto').minQuoteVolume24h));
  });

  it('keeps the default source when the config endpoint is unavailable', async () => {
    stubApi({ config: () => Promise.reject(new Error('offline')) });
    await renderHarness();

    expect(panelButton('Bitget')).toHaveClass('selected');
    expect(numberInputs()[1]).toBe(String(defaultScanParams('bitget', 'crypto').minQuoteVolume24h));
  });

  it('does not render an interactive form until hydration settles, then uses the resolved source for the scope in effect', async () => {
    let releaseSnapshots!: () => void;
    let releaseConfig!: () => void;
    const snapshotsPending = new Promise<Response>((resolve) => {
      releaseSnapshots = () => resolve(jsonResponse({ snapshots: {} }));
    });
    const configPending = new Promise<Response>((resolve) => {
      releaseConfig = () => resolve(jsonResponse({ source: 'binance' }));
    });
    stubApi({ snapshots: () => snapshotsPending, config: () => configPending });
    render(<ScanHarness />);

    expect(screen.queryByLabelText('方法')).toBeNull();

    // Config landing first must not expose a half-hydrated form.
    await act(async () => {
      releaseConfig();
      await Promise.resolve();
    });
    expect(screen.queryByLabelText('方法')).toBeNull();

    await act(async () => {
      releaseSnapshots();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByLabelText('方法')).toBeInTheDocument());

    expect(panelButton('币安')).toHaveClass('selected');
    expect(numberInputs()[1]).toBe(String(defaultScanParams('binance', 'crypto').minQuoteVolume24h));

    // After hydration the scope in effect drives the defaults (no stale mount-time scope).
    fireEvent.click(panelButton('股票'));
    expect(numberInputs()[0]).toBe(capInput('binance', 'equity'));
    expect(numberInputs()[1]).toBe(String(defaultScanParams('binance', 'equity').minQuoteVolume24h));
  });

  it('reports a scope change and resets the scope-specific parameters without scanning', async () => {
    const fetchMock = stubApi();
    await renderHarness();
    expect(numberInputs()[0]).toBe(capInput('bitget', 'crypto'));

    fireEvent.click(panelButton('股票'));

    expect(panelButton('股票')).toHaveClass('selected');
    expect(numberInputs()[0]).toBe(capInput('bitget', 'equity'));
    expect(numberInputs()[1]).toBe(String(defaultScanParams('bitget', 'equity').minQuoteVolume24h));
    expect(scanCalls(fetchMock)).toEqual([]);
  });

  it('drops back to 主升浪候选 when switching to equities with 热度 selected', async () => {
    stubApi();
    await renderHarness();

    fireEvent.change(methodSelect(), { target: { value: 'heat' } });
    expect(methodSelect().value).toBe('heat');

    fireEvent.click(panelButton('股票'));

    expect(methodSelect().value).toBe('shrink');
    expect([...methodSelect().options].map((option) => option.value)).toEqual(['shrink', 'watch']);
  });

  it('re-derives the volume floor from the selected source in the live form', async () => {
    const fetchMock = stubApi();
    await renderHarness();
    expect(numberInputs()[1]).toBe(String(defaultScanParams('bitget', 'crypto').minQuoteVolume24h));

    fireEvent.click(panelButton('OKX'));
    expect(panelButton('OKX')).toHaveClass('selected');
    expect(numberInputs()[1]).toBe(String(defaultScanParams('okx', 'crypto').minQuoteVolume24h));

    fireEvent.click(panelButton('币安'));
    expect(numberInputs()[1]).toBe(String(defaultScanParams('binance', 'crypto').minQuoteVolume24h));
    expect(scanCalls(fetchMock)).toEqual([]);
  });

  it('sends the selected source and that source\'s defaults with the scan request (exactly one scan request)', async () => {
    const fetchMock = stubApi({ scan: (query) => jsonResponse(shrinkPayloadFor(query)) });
    await renderHarness();

    fireEvent.click(panelButton('币安'));
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));

    await waitFor(() => expect(scanCalls(fetchMock)).toHaveLength(1));
    const query = queryOf(scanCalls(fetchMock)[0]);
    expect(query.get('method')).toBe('shrink');
    expect(query.get('scope')).toBe('crypto');
    expect(query.get('source')).toBe('binance');
    expect(query.get('minQuoteVolume24h')).toBe(String(defaultScanParams('binance', 'crypto').minQuoteVolume24h));
    // 10/20: the 结构强度阈值 knob was removed with the convergence detector.
    expect(query.get('minScore')).toBeNull();
    // The config/snapshots reads are not counted as scan requests.
    expect(scanCalls(fetchMock)).toHaveLength(1);
  });

  it('leaves 扫描数量 empty by default and sends NO topN (= 全池)', async () => {
    const fetchMock = stubApi({ scan: (query) => jsonResponse(shrinkPayloadFor(query)) });
    await renderHarness();

    expect(numberInputs()[0]).toBe('');
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));

    await waitFor(() => expect(scanCalls(fetchMock)).toHaveLength(1));
    const query = queryOf(scanCalls(fetchMock)[0]);
    expect(query.has('topN')).toBe(false);
    expect(query.get('minQuoteVolume24h')).toBe(String(defaultScanParams('bitget', 'crypto').minQuoteVolume24h));
  });

  it('sends 扫描数量 as an upper cap when filled and rejects a non-positive one', async () => {
    const fetchMock = stubApi({ scan: (query) => jsonResponse(shrinkPayloadFor(query)) });
    await renderHarness();

    fireEvent.change(numberInputEls()[0], { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));

    await waitFor(() => expect(scanCalls(fetchMock)).toHaveLength(1));
    expect(queryOf(scanCalls(fetchMock)[0]).get('topN')).toBe('300');

    // A cap of 0 would silently scan nothing, so it is a parameter error.
    fireEvent.change(numberInputEls()[0], { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));

    await screen.findByText('参数无效,请检查');
    expect(scanCalls(fetchMock)).toHaveLength(1);
  });

  it('sends the explicit anchor as epoch ms and shows the restored form + snapshot context after a scan', async () => {
    const fetchMock = stubApi({ scan: (query) => jsonResponse(shrinkPayloadFor(query)) });
    const { container } = await renderHarness();
    const anchor = new Date(2026, 11, 28, 9, 5, 0).getTime();

    fireEvent.change(datetimeInput(), { target: { value: '2026-12-28T09:05' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));

    await waitFor(() => expect(container.querySelector('.coin-scan-snapshot-context')).not.toBeNull());
    const query = queryOf(scanCalls(fetchMock)[0]);
    expect(query.get('anchor')).toBe(String(anchor));

    const context = container.querySelector('.coin-scan-snapshot-context')?.textContent ?? '';
    expect(context).toContain('加密');
    expect(context).toContain('扫描于');
    expect(context).toContain('Bitget');
    expect(context).toContain('锚点 2026-12-28 09:05');
    expect(context).not.toContain('当前');
    // The form keeps the explicit anchor after the scan.
    expect(datetimeInput().value).toBe('2026-12-28T09:05');
  });

  it('restores a saved snapshot into the form and results on entry without any scan request', async () => {
    const anchor = new Date(2026, 11, 28, 9, 5, 0).getTime();
    const restored = makeShrinkSnapshot({
      anchor,
      anchorExplicit: true,
      scope: 'equity',
      source: 'okx',
      topN: 300,
      minQuoteVolume24h: 123456,
    });
    const fetchMock = stubApi({
      snapshots: () => snapshotEnvelope(restored),
      config: () => jsonResponse({ source: 'binance' }),
    });
    const { container } = await renderHarness();

    expect(panelButton('股票')).toHaveClass('selected');
    expect(panelButton('OKX')).toHaveClass('selected');
    expect(methodSelect().value).toBe('shrink');
    expect(numberInputs()).toEqual(['300', '123456']);
    expect(datetimeInput().value).toBe(toLocalDateTimeInput(anchor));
    expect(screen.getByRole('heading', { level: 1, name: '选品结果 · 股票' })).toBeInTheDocument();
    const context = container.querySelector('.coin-scan-snapshot-context')?.textContent ?? '';
    expect(context).toContain('股票');
    expect(context).toContain('OKX');
    expect(context).toContain('扫描于');
    expect(context).toContain('锚点 2026-12-28 09:05');
    expect(scanCalls(fetchMock)).toEqual([]);
  });
});

describe('CoinScanPanel 标线监控 (10/21)', () => {
  it('sends method=watch with NO topN / volume floor and renders the watch result', async () => {
    const fetchMock = stubApi({ scan: (query) => jsonResponse(watchPayloadFor(query)) });
    await renderHarness();

    fireEvent.change(methodSelect(), { target: { value: 'watch' } });
    // The watch view has no pool to configure: the 扫描数量 / 最低成交额 inputs
    // disappear and only 扫描时间点 remains (a datetime, not a number).
    expect(numberInputEls()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));

    await waitFor(() => expect(screen.getByRole('heading', { name: '标线监控' })).toBeInTheDocument());
    const query = queryOf(scanCalls(fetchMock)[0]);
    expect(query.get('method')).toBe('watch');
    // topN / minQuoteVolume24h are candidate-scan parameters — a watch request
    // must not carry them.
    expect(query.has('topN')).toBe(false);
    expect(query.has('minQuoteVolume24h')).toBe(false);
    expect(query.has('anchor')).toBe(false);
  });
});

describe('CoinScanPanel 热度上下文', () => {
  it('keeps the server-returned source and actual anchor in the heat snapshot and shows them as context', async () => {
    const anchor = Date.parse('2026-01-01T10:05');
    const fetchMock = stubApi({
      config: () => jsonResponse({ source: 'bitget' }),
      scan: () => jsonResponse(makeHeatSnapshot({
        anchor,
        anchorExplicit: true,
        source: 'okx',
        scannedAt: SNAPSHOT_SCANNED_AT,
      }).data),
    });
    const { container } = await renderHarness();

    fireEvent.change(methodSelect(), { target: { value: 'heat' } });
    fireEvent.click(panelButton('OKX'));
    fireEvent.change(datetimeInput(), { target: { value: '2026-01-01T10:05' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));

    await waitFor(() => expect(screen.getByRole('heading', { name: '选品结果 · 活跃度' })).toBeInTheDocument());
    const query = queryOf(scanCalls(fetchMock)[0]);
    expect(query.get('method')).toBe('heat');
    expect(query.get('source')).toBe('okx');
    expect(query.get('anchor')).toBe(String(anchor));

    const header = container.querySelector('.detail-header');
    expect(header?.textContent).toContain('扫描于');
    expect(header?.textContent).toContain('OKX');
    expect(header?.textContent).toContain('锚点 2026-01-01 10:05');
    expect(header?.textContent).not.toContain('当前');
  });
});

describe('CoinScanPanel 行情源变更上报（10/21：画线抽屉跟着源走）', () => {
  it('reports a source switch to the caller', () => {
    const { props } = renderPanel({ source: 'bitget' });

    fireEvent.click(panelButton('币安'));

    expect(props.onSourceChange).toHaveBeenCalledWith('binance');
  });

  it('follows the hook source in the harness (the drawer reads the same source)', async () => {
    await renderHarness();
    expect(panelButton('Bitget')).toHaveClass('selected');

    fireEvent.click(panelButton('币安'));

    expect(panelButton('币安')).toHaveClass('selected');
    expect(panelButton('Bitget')).not.toHaveClass('selected');
  });
});
