// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeatScanPayload } from '../src/domain/market-heat';
import type { MarketDataSource } from '../src/domain/scan-scope';
import { CoinScanPanel, type CoinScanPanelProps } from '../src/ui/CoinScanPanel';
import { HeatScanResults } from '../src/ui/HeatScanResults';
import { snapshotContextLabel } from '../src/ui/scan-snapshot-view';
import { useScanWorkspace } from '../src/ui/use-scan-workspace';
import {
  SNAPSHOT_ANCHOR,
  SNAPSHOT_SCANNED_AT,
  makeHeatSnapshot,
} from './scan-snapshot-fixtures';

/**
 * 选品面板 is a heat-only, fully controlled form: 品种 / 行情源 / 静态「方法 热度」/
 * 扫描时间点 / 扫描 + warnings/error. It owns no state and never fetches.
 *
 * The second half wires the real `useScanWorkspace` hook to the panel the same
 * way App does, so the end-to-end form contract (hydration → form → heat scan
 * request → HeatScanResults) stays covered.
 */

const HEAT_HELP =
  '市场温度看整体（成交额 Top80），活跃榜帮你先看图（Top120）：按相对自身的成交额与波幅排序；近4h只提示加速/降温，不判断买卖点。';
const RANGE_HELP =
  '热度按当前行情源的全市场活跃榜扫描（只剔除休市品种，开市的美股/韩股也在内）；「加密/股票」切换目前只记录偏好，按品种筛选待后续任务。';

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

function heatPayloadFor(query: URLSearchParams): HeatScanPayload {
  const anchorText = query.get('anchor');
  const source = (query.get('source') ?? 'bitget') as MarketDataSource;
  return makeHeatSnapshot({
    anchor: anchorText === null ? SNAPSHOT_ANCHOR : Number(anchorText),
    anchorExplicit: anchorText !== null,
    source,
    scannedAt: SNAPSHOT_SCANNED_AT,
  }).data;
}

/** Mirrors App: the controlled heat panel + HeatScanResults driven by the real hook. */
function ScanHarness() {
  const scan = useScanWorkspace(true);
  if (!scan.ready) return <div>正在恢复上次扫描…</div>;
  return (
    <>
      <CoinScanPanel
        scope={scan.scope}
        source={scan.source}
        anchorInput={scan.anchorInput}
        scanning={scan.scanning}
        error={scan.error}
        warnings={[...scan.warnings, ...(scan.hydrationWarning ? [scan.hydrationWarning] : [])]}
        onScopeChange={scan.changeScope}
        onSourceChange={scan.changeSource}
        onAnchorInputChange={scan.setAnchorInput}
        onScan={() => { void scan.scan(); }}
      />
      {scan.result ? (
        <HeatScanResults result={scan.result.data} label={snapshotContextLabel(scan.result)} />
      ) : (
        <div className="empty-state">在左侧选择参数并点击「扫描」</div>
      )}
    </>
  );
}

const panelButton = (label: string) => screen.getByRole('button', { name: label });
const datetimeInput = () =>
  document.querySelector<HTMLInputElement>('.coin-scan-params input[type="datetime-local"]')!;

function controlledProps(overrides: Partial<CoinScanPanelProps> = {}): CoinScanPanelProps {
  return {
    scope: 'crypto',
    source: 'bitget',
    anchorInput: '',
    scanning: false,
    error: null,
    warnings: [],
    onScopeChange: vi.fn(),
    onSourceChange: vi.fn(),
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
  await waitFor(() => expect(screen.getByLabelText('扫描时间点')).toBeInTheDocument());
  return view;
}

const LEGACY_COPY = ['主升浪候选', '标线监控', '标线候选', '距你标的线', '扫描数量', '最低成交额'];

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('CoinScanPanel (controlled, heat-only)', () => {
  it('renders 品种 / 行情源 / static 方法 热度 / 扫描时间点 and never offers a method select', () => {
    const { container, rerender, props } = renderPanel({ scope: 'crypto' });

    // 品种 and 行情源 stay clickable button groups.
    expect(panelButton('加密')).toHaveClass('selected');
    expect(panelButton('股票')).not.toHaveClass('selected');
    expect(panelButton('Bitget')).toHaveClass('selected');
    expect(panelButton('币安')).toBeInTheDocument();
    expect(panelButton('OKX')).toBeInTheDocument();

    // 方法 is a static row: 「方法」 then 「热度」, no <select> / no labelled control.
    const methodRow = screen.getByText('方法').closest('.coin-scan-scope-row');
    expect(methodRow).not.toBeNull();
    expect(methodRow).toHaveTextContent('热度');
    expect(container.querySelector('select')).toBeNull();
    expect(screen.queryByLabelText('方法')).toBeNull();

    // 扫描时间点 is the only parameter input left.
    expect(datetimeInput()).toBeInTheDocument();
    expect(screen.getByLabelText('扫描时间点')).toBe(datetimeInput());
    expect(container.querySelectorAll('.coin-scan-params input')).toHaveLength(1);
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(0);
    expect(screen.queryByLabelText('扫描数量')).toBeNull();
    expect(screen.queryByLabelText('最低成交额')).toBeNull();

    // The scope toggle still reflects the equity preference when driven by props.
    rerender(<CoinScanPanel {...props} scope="equity" />);
    expect(panelButton('股票')).toHaveClass('selected');
    expect(panelButton('加密')).not.toHaveClass('selected');
    // 股票 does not make the static method row disappear.
    expect(screen.getByText('方法').closest('.coin-scan-scope-row')).toHaveTextContent('热度');
  });

  it('shows the heat explanation and the honest range note, and no legacy method copy', () => {
    const { container } = renderPanel();

    const help = container.querySelector('.coin-scan-help');
    expect(help?.textContent).toContain(HEAT_HELP);
    expect(help?.textContent).toContain(RANGE_HELP);
    // The range note is honest: it must not claim the scope switch filters the heat pool.
    expect(help?.textContent).toContain('只记录偏好');
    expect(help?.textContent).toContain('按品种筛选待后续任务');
    expect(help?.textContent).not.toContain('只扫股票');
    expect(help?.textContent).not.toContain('范围 = 美股');

    const text = container.textContent ?? '';
    for (const legacy of [...LEGACY_COPY, '最近 23 根日线', '粗筛', '离这些线', '指标怎么算', '横盘']) {
      expect(text).not.toContain(legacy);
    }
  });

  it('is fully controlled: props drive the values and every edit is reported through a callback', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { container, props } = renderPanel({
      scope: 'equity',
      source: 'okx',
      anchorInput: '2026-01-01T10:00',
      error: '出错了',
      warnings: ['warn-1', 'warn-2'],
    });

    expect(panelButton('股票')).toHaveClass('selected');
    expect(panelButton('OKX')).toHaveClass('selected');
    expect(datetimeInput().value).toBe('2026-01-01T10:00');
    expect(screen.getByText('出错了')).toHaveClass('panel-status', 'bad');
    expect(screen.getByText('warn-1')).toHaveClass('panel-status', 'warn');
    expect(screen.getByText('warn-2')).toBeInTheDocument();
    expect(container.querySelectorAll('.panel-status.warn')).toHaveLength(2);

    fireEvent.click(panelButton('加密'));
    expect(props.onScopeChange).toHaveBeenCalledTimes(1);
    expect(props.onScopeChange).toHaveBeenCalledWith('crypto');
    // Controlled: the parent didn't rerender, so the prop still selects 股票.
    expect(panelButton('股票')).toHaveClass('selected');

    fireEvent.click(panelButton('币安'));
    expect(props.onSourceChange).toHaveBeenCalledTimes(1);
    expect(props.onSourceChange).toHaveBeenCalledWith('binance');

    fireEvent.change(datetimeInput(), { target: { value: '2026-01-01T11:00' } });
    expect(props.onAnchorInputChange).toHaveBeenCalledTimes(1);
    expect(props.onAnchorInputChange).toHaveBeenCalledWith('2026-01-01T11:00');

    fireEvent.click(screen.getByRole('button', { name: '扫描' }));
    expect(props.onScan).toHaveBeenCalledTimes(1);

    // A controlled panel never fetches (the hook owns all requests).
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('switching 股票 reports only the scope callback and does not touch source/time or scan', () => {
    const { container, props, rerender } = renderPanel({
      scope: 'crypto',
      source: 'okx',
      anchorInput: '2026-01-01T10:00',
    });

    fireEvent.click(panelButton('股票'));

    expect(props.onScopeChange).toHaveBeenCalledTimes(1);
    expect(props.onScopeChange).toHaveBeenCalledWith('equity');
    expect(props.onSourceChange).not.toHaveBeenCalled();
    expect(props.onAnchorInputChange).not.toHaveBeenCalled();
    expect(props.onScan).not.toHaveBeenCalled();
    // Everything except 品种 is untouched.
    expect(panelButton('OKX')).toHaveClass('selected');
    expect(datetimeInput().value).toBe('2026-01-01T10:00');
    expect(container.querySelectorAll('.coin-scan-params input')).toHaveLength(1);

    rerender(<CoinScanPanel {...props} scope="equity" />);
    expect(panelButton('股票')).toHaveClass('selected');
    expect(panelButton('加密')).not.toHaveClass('selected');
    expect(panelButton('OKX')).toHaveClass('selected');
    expect(datetimeInput().value).toBe('2026-01-01T10:00');
  });

  it('does not call the callbacks when the active scope/source is re-clicked', () => {
    const { props } = renderPanel({ scope: 'crypto', source: 'bitget' });

    fireEvent.click(panelButton('加密'));
    fireEvent.click(panelButton('Bitget'));

    expect(props.onScopeChange).not.toHaveBeenCalled();
    expect(props.onSourceChange).not.toHaveBeenCalled();
    expect(props.onScan).not.toHaveBeenCalled();
  });

  it('disables the scan button and labels it 扫描中… while a scan is in flight', () => {
    const { props } = renderPanel({ scanning: true });
    const button = screen.getByRole('button', { name: '扫描中…' });

    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(props.onScan).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '扫描' })).toBeNull();
  });

  it('renders no legacy CoinScanResults table and the module no longer exports it', async () => {
    const { container } = renderPanel();

    expect(container.querySelector('.coin-scan-table')).toBeNull();
    expect(container.querySelector('.coin-scan-table-wrap')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(container.querySelector('.coin-scan-snapshot-context')).toBeNull();
    const text = container.textContent ?? '';
    for (const legacy of ['最新价', '日线表现', '离我画的线', '选品结果']) {
      expect(text).not.toContain(legacy);
    }

    const panelModule = await import('../src/ui/CoinScanPanel');
    expect('CoinScanResults' in panelModule).toBe(false);
    expect(Object.keys(panelModule)).toContain('CoinScanPanel');
  });
});

describe('CoinScanPanel + useScanWorkspace harness (选品 = heat)', () => {
  it('hydrates from config, sends one heat query with the live scope/source/anchor and shows the result context', async () => {
    const anchorInput = '2026-12-28T09:05';
    const anchor = new Date(2026, 11, 28, 9, 5, 0).getTime();
    const fetchMock = stubApi({
      config: () => jsonResponse({ source: 'binance' }),
      scan: (query) => jsonResponse(heatPayloadFor(query)),
    });
    const { container } = await renderHarness();

    // Config source wins over the shared default; no scan happens on hydration.
    expect(panelButton('币安')).toHaveClass('selected');
    expect(panelButton('Bitget')).not.toHaveClass('selected');
    expect(scanCalls(fetchMock)).toEqual([]);
    expect(screen.getByText('在左侧选择参数并点击「扫描」')).toBeInTheDocument();

    fireEvent.click(panelButton('股票'));
    expect(panelButton('股票')).toHaveClass('selected');
    expect(scanCalls(fetchMock)).toEqual([]);

    fireEvent.click(panelButton('OKX'));
    fireEvent.change(datetimeInput(), { target: { value: anchorInput } });
    fireEvent.click(screen.getByRole('button', { name: '扫描' }));

    await waitFor(() => expect(scanCalls(fetchMock)).toHaveLength(1));
    const query = queryOf(scanCalls(fetchMock)[0]);
    expect(query.get('method')).toBe('heat');
    expect(query.get('scope')).toBe('equity');
    expect(query.get('source')).toBe('okx');
    expect(query.get('anchor')).toBe(String(anchor));
    expect(query.has('topN')).toBe(false);
    expect(query.has('minQuoteVolume24h')).toBe(false);
    expect(query.has('method')).toBe(true);

    await waitFor(() => expect(screen.getByText('选品结果 · 活跃度')).toBeInTheDocument());
    const header = container.querySelector('.detail-header');
    expect(header?.textContent).toContain('扫描于');
    expect(header?.textContent).toContain('OKX');
    expect(header?.textContent).toContain('锚点 2026-12-28 09:05');
    expect(header?.textContent).not.toContain('当前');
    // Only the heat activity results are rendered — no legacy result classes/copy.
    expect(container.textContent ?? '').not.toContain('离我画的线');
    expect(container.querySelector('.coin-scan-detail-table')).toBeNull();
    expect(container.querySelector('.coin-scan-coarse')).toBeNull();
    expect(container.querySelector('.heat-activity-table')).not.toBeNull();
  });

  it('restores a saved equity heat snapshot into the form + heat result without issuing any scan', async () => {
    const snapshot = makeHeatSnapshot({
      anchor: new Date(2026, 11, 28, 9, 5, 0).getTime(),
      anchorExplicit: true,
      scope: 'equity',
      source: 'okx',
    });
    const fetchMock = stubApi({
      snapshots: () => jsonResponse({ snapshots: { heat: snapshot } }),
      config: () => jsonResponse({ source: 'binance' }),
    });
    const { container } = await renderHarness();

    expect(panelButton('股票')).toHaveClass('selected');
    expect(panelButton('OKX')).toHaveClass('selected');
    expect(panelButton('币安')).not.toHaveClass('selected');
    expect(datetimeInput().value).toBe('2026-12-28T09:05');
    expect(screen.getByText('选品结果 · 活跃度')).toBeInTheDocument();
    const header = container.querySelector('.detail-header');
    expect(header?.textContent).toContain('扫描于');
    expect(header?.textContent).toContain('OKX');
    expect(header?.textContent).toContain('锚点 2026-12-28 09:05');
    expect(header?.textContent).not.toContain('当前');
    expect(scanCalls(fetchMock)).toEqual([]);
    expect(screen.queryByText('在左侧选择参数并点击「扫描」')).toBeNull();
  });

  it('shows the failed scan error while keeping the displayed heat result and form', async () => {
    const snapshot = makeHeatSnapshot({ scope: 'equity', source: 'okx' });
    const fetchMock = stubApi({
      snapshots: () => jsonResponse({ snapshots: { heat: snapshot } }),
      scan: () => jsonResponse({ error: '扫不动' }, false, 502),
    });
    const { container } = await renderHarness();

    fireEvent.click(screen.getByRole('button', { name: '扫描' }));

    await screen.findByText('扫不动');
    expect(scanCalls(fetchMock)).toHaveLength(1);
    // The old result/context stays on screen; the form is still usable.
    expect(screen.getByText('选品结果 · 活跃度')).toBeInTheDocument();
    expect(container.querySelector('.detail-header')?.textContent).toContain('OKX');
    expect(panelButton('股票')).toHaveClass('selected');
    expect(panelButton('OKX')).toHaveClass('selected');
    expect(screen.getByRole('button', { name: '扫描' })).not.toBeDisabled();
  });
});
