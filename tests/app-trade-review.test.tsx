// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewedTrade, TradeResponse } from '../src/domain/review-queue';
import type { ChartCandleSource } from '../src/domain/candlestick';
import type { Trade } from '../src/domain/trade';
import { App } from '../src/ui/App';

// Stub the chart like app-bitget-mode.test.tsx does; these tests exercise the
// merged 交易复盘 flow (source default/filter, control bars, per-trade candle
// venue), not chart rendering.
vi.mock('lightweight-charts', () => ({
  CandlestickSeries: 'Candlestick',
  ColorType: { Solid: 'solid' },
  CrosshairMode: { Normal: 0 },
  PriceScaleMode: { Normal: 0, Logarithmic: 1 },
  createChart: () => ({
    addSeries: () => ({ setData: vi.fn(), priceToCoordinate: vi.fn(), attachPrimitive: vi.fn() }),
    remove: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
    subscribeCrosshairMove: vi.fn(),
    unsubscribeCrosshairMove: vi.fn(),
    timeScale: () => ({
      timeToCoordinate: vi.fn(() => null),
      coordinateToTime: vi.fn(),
      getVisibleLogicalRange: vi.fn(() => ({ from: 0, to: 160 })),
      getVisibleRange: vi.fn(() => ({ from: 1000, to: 2000 })),
      options: vi.fn(() => ({ barSpacing: 6 })),
      setVisibleLogicalRange: vi.fn(),
      setVisibleRange: vi.fn(),
      subscribeVisibleLogicalRangeChange: vi.fn(),
      subscribeVisibleTimeRangeChange: vi.fn(),
      timeToIndex: vi.fn(() => 150),
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
    }),
  }),
  createSeriesMarkers: () => ({ setMarkers: vi.fn() }),
}));

const SOURCES = [
  { key: 'bitget:history-position', label: '个人 · Bitget', count: 1, candleSource: 'bitget' as const },
  { key: 'bcoin:Bit害害/Binance-3', label: 'Bit害害 · Binance-3', count: 1, candleSource: 'binance-only' as const },
  { key: 'bcoin:Bit害害/Bitget-4', label: 'Bit害害 · Bitget-4', count: 1, candleSource: 'bitget' as const },
  { key: 'xlsx:langlang', label: '浪浪 · 交割单', count: 1, candleSource: 'okx' as const },
];

function makeTrade(overrides: Partial<ReviewedTrade> & { id: string; instrument: string; sourceNote: string; entryTime: string; candleSource: ChartCandleSource }): ReviewedTrade {
  return {
    sequence: 1,
    direction: '多',
    leverage: null,
    margin: null,
    entryPrice: 100,
    exitPrice: 110,
    returnRate: 0.1,
    profit: 10,
    turnover: 1000,
    size: 1,
    maxPositionValue: null,
    fee: 1,
    exitTime: overrides.entryTime,
    holdingMinutes: 0,
    amplitude: null,
    review: null,
    ...overrides,
  };
}

const XLSX_ID = 'a'.repeat(64);
const TRADES: ReviewedTrade[] = [
  // 浪浪 xlsx: OKX-style symbol, sourceNote is 备注 ('多次卖出'), charted on OKX.
  makeTrade({ id: XLSX_ID, instrument: 'BTC-USDT-SWAP', sourceNote: '多次卖出', entryTime: '2024-05-21T10:00:00.000+08:00', candleSource: 'okx' }),
  // 个人 Bitget: bg- id, OKX-style symbol, charted on Bitget.
  makeTrade({ id: 'bg-1', instrument: 'ETH-USDT-SWAP', sourceNote: 'bitget:history-position', entryTime: '2026-07-01T10:00:00.000+08:00', candleSource: 'bitget' }),
  // 币coin 高手 Bitget-4 account: native symbol, charted on Bitget.
  makeTrade({ id: 'bc-bitget', instrument: 'BTCUSDT', sourceNote: 'bcoin:Bit害害/Bitget-4', entryTime: '2026-12-26T10:10:38.000+08:00', direction: '空', candleSource: 'bitget' }),
  // 币coin 高手 Binance-3 account: native face-value symbol, charted on Binance only.
  makeTrade({ id: 'bc-binance', instrument: '1000PEPEUSDT', sourceNote: 'bcoin:Bit害害/Binance-3', entryTime: '2025-08-05T01:02:03.000+08:00', candleSource: 'binance-only' }),
];

/** Server behaviour: absent source = product default (个人 · Bitget); `all` = everything. */
function queueFor(rawSource: string | null): TradeResponse {
  const source = rawSource ?? 'bitget:history-position';
  const keyOf = (trade: ReviewedTrade) => (trade.id.startsWith('bg-') ? 'bitget:history-position' : trade.id.startsWith('bc-') ? trade.sourceNote : 'xlsx:langlang');
  const trades = TRADES
    .filter((trade) => source === 'all' || keyOf(trade) === source)
    .sort((a, b) => a.entryTime.localeCompare(b.entryTime));
  return {
    trades,
    instruments: [...new Set(TRADES.map((trade) => trade.instrument))].sort(),
    configured: true,
    sources: SOURCES,
    tags: [],
    tagCounts: {},
  };
}

function makeFetch() {
  return vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const parsed = new URL(url, 'http://local');
    if (parsed.pathname === '/api/bitget/config' && !init?.method) {
      return new Response(JSON.stringify({ configured: true }));
    }
    if (parsed.pathname === '/api/bcoin/status' && !init?.method) {
      return new Response(JSON.stringify({ loggedIn: true, uid: 90026738, phone: '13800000000', syncedAt: '2026-12-26T14:10:00.000Z' }));
    }
    if (parsed.pathname === '/api/bcoin/sync' || parsed.pathname === '/api/bitget/sync') {
      return new Response(JSON.stringify({ ok: true, ops: 402, leaders: SOURCES.slice(1, 3), output: 'done', fetchedRows: 1, uniqueRows: 1 }));
    }
    if (parsed.pathname === '/api/trades') {
      return new Response(JSON.stringify(queueFor(parsed.searchParams.get('source'))));
    }
    if (parsed.pathname === '/api/candles') return new Response(JSON.stringify({ candles: [] }));
    if (parsed.pathname === '/api/drawings') return new Response(JSON.stringify({ drawings: [] }));
    if (parsed.pathname === '/api/free-replay/sessions') return new Response(JSON.stringify({ sessions: [] }));
    if (parsed.pathname === '/api/free-replay/instruments') return new Response(JSON.stringify({ instruments: [] }));
    if (parsed.pathname === '/api/reviews') return new Response(JSON.stringify({ review: JSON.parse(init?.body ?? '{}'), tags: [], tagCounts: {} }));
    return new Response(JSON.stringify({}));
  });
}

/** The queue row's instrument cell (`<strong>`), distinct from the filter `<option>`s. */
function findInstrumentCell(instrument: string): HTMLElement {
  return screen.getAllByText((content, element) => element?.tagName === 'STRONG' && content === instrument)[0];
}

/** A queue row's meta line containing the given text. */
function findRowMeta(label: string): HTMLElement {
  return screen.getAllByText((content, element) => element?.classList.contains('trade-meta') === true && content.includes(label))[0];
}

/** Candles URLs fetched so far for the active chart. */
function candleSources(fetchMock: ReturnType<typeof makeFetch>): string[] {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.startsWith('/api/candles'))
    .map((url) => new URL(url, 'http://local').searchParams.get('source') ?? '');
}

function tradeQueries(fetchMock: ReturnType<typeof makeFetch>): string[] {
  return fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith('/api/trades'));
}

describe('交易复盘 merged review module', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('defaults to 个人 · Bitget and lists every source in the 来源 dropdown', async () => {
    const fetchMock = makeFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: '交易复盘' }));
    await waitFor(() => expect(findInstrumentCell('ETH-USDT-SWAP')).toBeInTheDocument());

    // Product default: the queue request carries no source param (server applies
    // the default), and the 来源 select shows my own source selected.
    const firstQuery = new URL(tradeQueries(fetchMock)[0], 'http://local');
    expect(firstQuery.searchParams.has('source')).toBe(false);
    const select = screen.getByRole('combobox', { name: '来源' }) as HTMLSelectElement;
    expect(select.value).toBe('bitget:history-position');
    // 来源选择在侧栏最上面的来源栏里，不属于「筛选」区。
    expect(select.closest('.toolbar')).toBeNull();
    expect(select.closest('.source-select-bar')).not.toBeNull();
    expect(screen.getByRole('button', { name: '交易复盘' }).compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const optionTexts = [...select.options].map((option) => option.textContent);
    expect(optionTexts).toEqual([
      '个人 · Bitget (1)',
      'Bit害害 · Binance-3 (1)',
      'Bit害害 · Bitget-4 (1)',
      '浪浪 · 交割单 (1)',
      '全部来源',
    ]);
    // Only my own trade is shown; no 高手 / 浪浪 rows leak into the default queue.
    const strongCells = (text: string) => screen.queryAllByText((content, element) => element?.tagName === 'STRONG' && content === text);
    expect(strongCells('BTCUSDT')).toHaveLength(0);
    expect(strongCells('1000PEPEUSDT')).toHaveLength(0);
    expect(strongCells('BTC-USDT-SWAP')).toHaveLength(0);

    // Choosing 浪浪 re-queries with that source key.
    fireEvent.change(select, { target: { value: 'xlsx:langlang' } });
    await waitFor(() => expect(tradeQueries(fetchMock).some((url) => url.includes('source=xlsx%3Alanglang'))).toBe(true));
    await waitFor(() => expect(findInstrumentCell('BTC-USDT-SWAP')).toBeInTheDocument());
    vi.unstubAllGlobals();
  });

  it('shows only the data-source bar matching the chosen 来源, and syncs the chosen source', async () => {
    const fetchMock = makeFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    const sourceSelect = () => screen.getByRole('combobox', { name: '来源' });

    fireEvent.click(screen.getByRole('button', { name: '交易复盘' }));
    await waitFor(() => expect(findInstrumentCell('ETH-USDT-SWAP')).toBeInTheDocument());
    // 默认 个人 · Bitget：只出现「个人 Bitget 仓位」同步栏，币coin 登录/同步栏不出现。
    expect(screen.getByText('个人 Bitget 仓位')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '同步仓位' })).toBeInTheDocument();
    expect(screen.queryByText('币coin 订阅实盘（Bit害害）')).toBeNull();
    expect(screen.queryByRole('button', { name: '同步订阅数据' })).toBeNull();

    // 选 Bit害害账户 → 只出现币coin 订阅栏；同步订阅数据后合并队列刷新。
    fireEvent.change(sourceSelect(), { target: { value: 'bcoin:Bit害害/Bitget-4' } });
    await waitFor(() => expect(findInstrumentCell('BTCUSDT')).toBeInTheDocument());
    expect(screen.getByText('币coin 订阅实盘（Bit害害）')).toBeInTheDocument();
    expect(screen.queryByText('个人 Bitget 仓位')).toBeNull();
    expect(screen.queryByRole('button', { name: '同步仓位' })).toBeNull();
    const queueFetchesBefore = tradeQueries(fetchMock).length;
    fireEvent.click(screen.getByRole('button', { name: '同步订阅数据' }));
    await waitFor(() => expect(screen.getByText(/同步完成：402 条高手操作/)).toBeInTheDocument());
    expect(fetchMock.mock.calls.some(([url, init]) => String(url) === '/api/bcoin/sync' && init?.method === 'POST')).toBe(true);
    expect(tradeQueries(fetchMock).length).toBeGreaterThan(queueFetchesBefore);

    // 选 浪浪 · 交割单 → 两条同步栏都不出现，只有只读工作簿提示。
    fireEvent.change(sourceSelect(), { target: { value: 'xlsx:langlang' } });
    await waitFor(() => expect(findInstrumentCell('BTC-USDT-SWAP')).toBeInTheDocument());
    expect(screen.queryByText('个人 Bitget 仓位')).toBeNull();
    expect(screen.queryByText('币coin 订阅实盘（Bit害害）')).toBeNull();
    expect(screen.getByText(/只读工作簿/)).toBeInTheDocument();

    // 全部来源 → 两条数据源栏都出现（个人同步 + 币coin 登录/同步）。
    fireEvent.change(sourceSelect(), { target: { value: 'all' } });
    await waitFor(() => expect(findRowMeta('浪浪 · 交割单')).toBeInTheDocument());
    expect(screen.getByText('个人 Bitget 仓位')).toBeInTheDocument();
    expect(screen.getByText('币coin 订阅实盘（Bit害害）')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('charts each active trade against the venue the backend assigned to its source', async () => {
    const fetchMock = makeFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '交易复盘' }));

    // 个人 · Bitget → Bitget candles; header names source + venue.
    await waitFor(() => expect(findInstrumentCell('ETH-USDT-SWAP')).toBeInTheDocument());
    await waitFor(() => expect(candleSources(fetchMock)).toContain('bitget'));
    expect(screen.getByText(/个人 · Bitget · K线 Bitget/)).toBeInTheDocument();

    // 浪浪 xlsx → OKX candles (even though the symbol is the OKX-style BTC-USDT-SWAP).
    fireEvent.change(screen.getByRole('combobox', { name: '来源' }), { target: { value: 'xlsx:langlang' } });
    await waitFor(() => expect(findInstrumentCell('BTC-USDT-SWAP')).toBeInTheDocument());
    await waitFor(() => expect(candleSources(fetchMock)).toContain('okx'));
    expect(screen.getByText(/浪浪 · 交割单 · K线 OKX/)).toBeInTheDocument();

    // Bit害害 · Bitget-4 → Bitget candles on the native symbol BTCUSDT.
    fireEvent.change(screen.getByRole('combobox', { name: '来源' }), { target: { value: 'bcoin:Bit害害/Bitget-4' } });
    await waitFor(() => expect(findInstrumentCell('BTCUSDT')).toBeInTheDocument());
    await waitFor(() => expect(candleSources(fetchMock).filter((source) => source === 'bitget').length).toBeGreaterThanOrEqual(2));
    expect(screen.getByText(/Bit害害 · Bitget-4 · K线 Bitget/)).toBeInTheDocument();

    // Bit害害 · Binance-3 → Binance-only candles (face-value symbol 1000PEPEUSDT).
    fireEvent.change(screen.getByRole('combobox', { name: '来源' }), { target: { value: 'bcoin:Bit害害/Binance-3' } });
    await waitFor(() => expect(findInstrumentCell('1000PEPEUSDT')).toBeInTheDocument());
    await waitFor(() => expect(candleSources(fetchMock)).toContain('binance-only'));
    expect(screen.getByText(/Bit害害 · Binance-3 · K线 Binance/)).toBeInTheDocument();

    // 全部来源: rows name their source; selecting a row switches the chart venue.
    fireEvent.change(screen.getByRole('combobox', { name: '来源' }), { target: { value: 'all' } });
    await waitFor(() => expect(findRowMeta('浪浪 · 交割单')).toBeInTheDocument());
    expect(findRowMeta('Bit害害 · Binance-3')).toBeInTheDocument();
    expect(findRowMeta('Bit害害 · Bitget-4')).toBeInTheDocument();
    expect(findRowMeta('个人 · Bitget')).toBeInTheDocument();

    fireEvent.click(findInstrumentCell('1000PEPEUSDT'));
    await waitFor(() => expect(screen.getByText(/Bit害害 · Binance-3 · K线 Binance/)).toBeInTheDocument());
    fireEvent.click(findInstrumentCell('BTCUSDT'));
    await waitFor(() => expect(screen.getByText(/Bit害害 · Bitget-4 · K线 Bitget/)).toBeInTheDocument());
    fireEvent.click(findInstrumentCell('BTC-USDT-SWAP'));
    await waitFor(() => expect(screen.getByText(/浪浪 · 交割单 · K线 OKX/)).toBeInTheDocument());

    // 「显示全部开平仓」 only pulls the active trade's own source (same venue),
    // so another source's prices can never be plotted on this venue's chart.
    fireEvent.click(screen.getByLabelText('显示全部开平仓'));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => {
        const target = new URL(String(url), 'http://local');
        return target.pathname === '/api/trades'
          && target.searchParams.get('instrument') === 'BTC-USDT-SWAP'
          && target.searchParams.get('source') === 'xlsx:langlang';
      })).toBe(true);
    });
    vi.unstubAllGlobals();
  });

  it('resets the 来源 filter to the default when re-entering 交易复盘 from another mode', async () => {
    const fetchMock = makeFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '交易复盘' }));
    await waitFor(() => expect(findInstrumentCell('ETH-USDT-SWAP')).toBeInTheDocument());
    fireEvent.change(screen.getByRole('combobox', { name: '来源' }), { target: { value: 'xlsx:langlang' } });
    await waitFor(() => expect(tradeQueries(fetchMock).some((url) => url.includes('source=xlsx%3Alanglang'))).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '选品' }));
    fireEvent.click(screen.getByRole('button', { name: '交易复盘' }));
    await waitFor(() => expect(findInstrumentCell('ETH-USDT-SWAP')).toBeInTheDocument());
    // Latest queue request is back to the default: no source param, default select value.
    const latest = new URL(tradeQueries(fetchMock).at(-1)!, 'http://local');
    expect(latest.searchParams.has('source')).toBe(false);
    expect((screen.getByRole('combobox', { name: '来源' }) as HTMLSelectElement).value).toBe('bitget:history-position');
    vi.unstubAllGlobals();
  });
});
