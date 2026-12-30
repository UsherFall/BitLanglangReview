// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Candlestick, ChartCandleSource } from '../src/domain/candlestick';
import type { ReviewedTrade } from '../src/domain/review-queue';
import type { TradePoint } from '../src/domain/trade';
import { App } from '../src/ui/App';
import { entryVisibleRange } from '../src/ui/chart-time';
import type { DrawnPoint, TradeMarkerPrimitive } from '../src/ui/trade-marker-primitive';
import type { MarkerPoint } from '../src/ui/trade-markers';

/**
 * App-level coverage for clicking open/close markers in Trade Review.
 *
 * Everything here drives the REAL App and the REAL TradeMarkerPrimitive: the
 * lightweight-charts mock wires `subscribeClick`, makes `timeToCoordinate` /
 * `priceToCoordinate` return deterministic numbers, and calls
 * `primitive.attached(...)` when the primitive is attached — so
 * `drawnPoints()` yields the actual dot coordinates that a click on the canvas
 * would hit. Clicks are delivered both as the `.chart` pointer-down (arming the
 * drag guard) and as the chart's `subscribeClick` callback with those dot
 * coordinates.
 */
type ClickHandler = (param: { point?: { x: number; y: number } | null }) => void;

const chartMocks = vi.hoisted(() => ({
  barsInLogicalRange: vi.fn(() => ({ barsBefore: 100, barsAfter: 100 })),
  coordinateToPrice: vi.fn(() => 110),
  crosshairHandlers: [] as Array<(param: unknown) => void>,
  subscribeCrosshairMove: vi.fn((handler: (param: unknown) => void) => {
    chartMocks.crosshairHandlers.push(handler);
  }),
  /** Click handlers registered through the chart's `subscribeClick`. */
  clickHandlers: [] as ClickHandler[],
  subscribeClick: vi.fn((handler: ClickHandler) => {
    chartMocks.clickHandlers.push(handler);
  }),
  unsubscribeClick: vi.fn((handler: ClickHandler) => {
    const index = chartMocks.clickHandlers.indexOf(handler);
    if (index >= 0) chartMocks.clickHandlers.splice(index, 1);
  }),
  getVisibleLogicalRange: vi.fn(() => ({ from: 0, to: 160 })),
  getVisibleRange: vi.fn(() => ({ from: 1000, to: 2000 })),
  setData: vi.fn(),
  priceScaleApplyOptions: vi.fn(),
  setVisibleLogicalRange: vi.fn(),
  setVisibleRange: vi.fn(),
  subscribeVisibleLogicalRangeChange: vi.fn(),
  timeToIndex: vi.fn(() => 150),
  timeScaleOptions: vi.fn(() => ({ barSpacing: 6 })),
  /**
   * Deterministic chart coordinates. A 5m candle time maps to a distinct x
   * (40px per candle, well outside the 16px hit radius) and a price maps to a
   * deterministic y, so every dot drawn by the real primitive is clickable.
   */
  timeToCoordinate: vi.fn((time: number) => 100 + (Math.floor(Number(time) / 300) % 50) * 40),
  priceToCoordinate: vi.fn((price: number) => 320 - (price - 100) * 2),
  /** The trade-marker primitives attached to the candlestick series. */
  primitives: [] as TradeMarkerPrimitive[],
  attachPrimitive: vi.fn((primitive: TradeMarkerPrimitive) => {
    chartMocks.primitives.push(primitive);
  }),
}));

vi.mock('lightweight-charts', () => {
  const createMockChart = () => {
    let chart: Record<string, unknown> = {};
    let series: Record<string, unknown> = {};
    const timeScale = {
      timeToCoordinate: chartMocks.timeToCoordinate,
      coordinateToTime: vi.fn(),
      getVisibleLogicalRange: chartMocks.getVisibleLogicalRange,
      getVisibleRange: chartMocks.getVisibleRange,
      options: chartMocks.timeScaleOptions,
      setVisibleLogicalRange: chartMocks.setVisibleLogicalRange,
      setVisibleRange: chartMocks.setVisibleRange,
      subscribeVisibleLogicalRangeChange: chartMocks.subscribeVisibleLogicalRangeChange,
      subscribeVisibleTimeRangeChange: vi.fn(),
      timeToIndex: chartMocks.timeToIndex,
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
      unsubscribeVisibleTimeRangeChange: vi.fn(),
      width: vi.fn(() => 600),
    };
    series = {
      setData: chartMocks.setData,
      priceToCoordinate: chartMocks.priceToCoordinate,
      coordinateToPrice: chartMocks.coordinateToPrice,
      barsInLogicalRange: chartMocks.barsInLogicalRange,
      attachPrimitive: (primitive: TradeMarkerPrimitive) => {
        chartMocks.attachPrimitive(primitive);
        // The real LWC calls `attached()` when a primitive is attached. That is
        // what hands the real TradeMarkerPrimitive the chart/series it needs to
        // compute `drawnPoints()` from timeToCoordinate/priceToCoordinate.
        primitive.attached({
          chart,
          series,
          requestUpdate: () => undefined,
        } as unknown as Parameters<TradeMarkerPrimitive['attached']>[0]);
      },
    };
    chart = {
      addSeries: () => series,
      remove: vi.fn(),
      priceScale: () => ({ applyOptions: chartMocks.priceScaleApplyOptions }),
      subscribeCrosshairMove: chartMocks.subscribeCrosshairMove,
      unsubscribeCrosshairMove: vi.fn(),
      subscribeClick: chartMocks.subscribeClick,
      unsubscribeClick: chartMocks.unsubscribeClick,
      timeScale: () => timeScale,
    };
    return chart;
  };
  return {
    CandlestickSeries: 'Candlestick',
    ColorType: { Solid: 'solid' },
    CrosshairMode: { Normal: 0 },
    PriceScaleMode: { Normal: 0, Logarithmic: 1 },
    createChart: () => createMockChart(),
    createSeriesMarkers: () => ({ setMarkers: vi.fn() }),
  };
});

const DATE = '2024-05-21';
const TZ = '+08:00';
const NOTICE_TEXT = '该单被当前筛选条件隐藏，调整筛选后可查看';
const CLOCK_TIMES = ['09:30', '09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20'];
const POINTER_ID = 1;

/** Milliseconds of a Shanghai-time `HH:mm` clock on the fixture date. */
function msAt(clock: string): number {
  return Date.parse(`${DATE}T${clock}:00${TZ}`);
}

function candlesAt(clocks: string[], instrument = 'BTC-USDT-SWAP'): Candlestick[] {
  return clocks.map((clock, index) => ({
    instrument,
    timeframe: '5m',
    timestamp: msAt(clock),
    open: 100 + index,
    high: 110 + index,
    low: 90 + index,
    close: 100 + index,
    volume: 1,
  }));
}

function makeTrade(overrides: Partial<ReviewedTrade> & Pick<ReviewedTrade, 'id' | 'entryTime' | 'exitTime'>): ReviewedTrade {
  return {
    sequence: 1,
    instrument: 'BTC-USDT-SWAP',
    direction: '多',
    leverage: 2,
    margin: 100,
    entryPrice: 100,
    exitPrice: 110,
    returnRate: 0.1,
    profit: 10,
    turnover: 1000,
    size: 1,
    maxPositionValue: null,
    fee: 1,
    holdingMinutes: 30,
    amplitude: null,
    sourceNote: '',
    review: null,
    candleSource: 'bitget',
    ...overrides,
  };
}

/** One order-level action (加仓/减仓 rounds expose these instead of the entry/exit pair). */
function makePoint(kind: 'open' | 'close', clock: string, price: number): TradePoint {
  const timeMs = msAt(clock);
  return {
    kind,
    time: new Date(timeMs).toISOString(),
    timeMs,
    price,
    qty: 1,
    fee: 0.1,
    profit: kind === 'close' ? 1 : null,
    source: 'market',
    leverage: 2,
  };
}

/** Two 个人 · Bitget trades whose markers sit on distinct 5m candles. */
function makeScenario(): { active: ReviewedTrade; other: ReviewedTrade; candles: Candlestick[] } {
  return {
    active: makeTrade({
      id: 'bg-1',
      sequence: 1,
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:10:00.000${TZ}`,
      entryPrice: 100,
      exitPrice: 110,
      returnRate: 0.1,
      profit: 10,
      holdingMinutes: 10,
    }),
    other: makeTrade({
      id: 'bg-2',
      sequence: 2,
      direction: '空',
      entryTime: `${DATE}T09:40:00.000${TZ}`,
      exitTime: `${DATE}T09:50:00.000${TZ}`,
      entryPrice: 90,
      exitPrice: 95,
      returnRate: -0.2,
      profit: -20,
      holdingMinutes: 10,
    }),
    candles: candlesAt(CLOCK_TIMES),
  };
}

type CandleRequest = {
  mode: string;
  timeframe: string;
  instrument: string;
  entryTime: string;
  source: string;
};

type FetchSpy = { mock: { calls: ReadonlyArray<readonly unknown[]> } };

function makeFetch(options: {
  /** Queue answer for `/api/trades` calls without `instrument`. */
  trades: ReviewedTrade[];
  /** Answer for the「显示全部开平仓」query (`/api/trades?instrument=…&source=…`). */
  allTrades?: ReviewedTrade[];
  candles?: (request: CandleRequest) => Candlestick[];
}) {
  return vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const parsed = new URL(url, 'http://local');
    if (parsed.pathname === '/api/trades') {
      const trades = parsed.searchParams.has('instrument') ? options.allTrades ?? options.trades : options.trades;
      return new Response(JSON.stringify({
        trades,
        instruments: [...new Set(options.trades.map((trade) => trade.instrument))],
        configured: true,
        sources: [],
        tags: [],
        tagCounts: {},
      }));
    }
    if (parsed.pathname === '/api/candles') {
      const candles = options.candles
        ? options.candles({
            mode: parsed.searchParams.get('mode') ?? 'initial',
            timeframe: parsed.searchParams.get('timeframe') ?? '',
            instrument: parsed.searchParams.get('instrument') ?? '',
            entryTime: parsed.searchParams.get('entryTime') ?? '',
            source: parsed.searchParams.get('source') ?? '',
          })
        : [];
      return new Response(JSON.stringify({ candles }));
    }
    if (parsed.pathname === '/api/drawings') return new Response(JSON.stringify({ drawings: [] }));
    if (parsed.pathname === '/api/bitget/config') return new Response(JSON.stringify({ configured: false }));
    if (parsed.pathname === '/api/bcoin/status') return new Response(JSON.stringify({ loggedIn: false }));
    if (parsed.pathname === '/api/reviews') return new Response(JSON.stringify({ review: null, tags: [], tagCounts: {} }));
    if (parsed.pathname === '/api/free-replay/sessions') return new Response(JSON.stringify({ sessions: [] }));
    if (parsed.pathname === '/api/free-replay/instruments') return new Response(JSON.stringify({ instruments: [] }));
    return new Response(JSON.stringify({}));
  });
}

function urlsOf(fetchMock: FetchSpy): URL[] {
  return fetchMock.mock.calls.map(([url]) => new URL(String(url), 'http://local'));
}

/** Queue requests: `/api/trades` carrying only the sidebar filters (no `instrument`). */
function queueTradeUrls(fetchMock: FetchSpy): URL[] {
  return urlsOf(fetchMock).filter((url) => url.pathname === '/api/trades' && !url.searchParams.has('instrument'));
}

/**「显示全部开平仓」requests: `/api/trades?instrument=…&source=…`. */
function allTradeUrls(fetchMock: FetchSpy): URL[] {
  return urlsOf(fetchMock).filter((url) => url.pathname === '/api/trades' && url.searchParams.has('instrument'));
}

function candleUrls(fetchMock: FetchSpy): URL[] {
  return urlsOf(fetchMock).filter((url) => url.pathname === '/api/candles');
}

function initialCandleUrls(fetchMock: FetchSpy): URL[] {
  return candleUrls(fetchMock).filter((url) => url.searchParams.get('mode') === 'initial');
}

function chartElement(): HTMLElement {
  const element = document.querySelector('.chart');
  expect(element).not.toBeNull();
  return element as HTMLElement;
}

/** Points currently handed to the newest mounted chart's marker primitive. */
function markerPoints(): readonly MarkerPoint[] {
  return chartMocks.primitives.at(-1)?.currentPoints() ?? [];
}

/** Real dot coordinates computed by the real primitive from the mock chart APIs. */
function drawnPoints(): DrawnPoint[] {
  return chartMocks.primitives.at(-1)?.drawnPoints() ?? [];
}

function drawnFor(tradeId: string, kind: 'open' | 'close'): DrawnPoint {
  const matches = drawnPoints().filter((drawn) => drawn.point.tradeId === tradeId && drawn.point.kind === kind);
  expect(matches, `expected exactly one drawn ${kind} marker for ${tradeId}`).toHaveLength(1);
  return matches[0];
}

/** One specific action's marker, for trades with several opens (加仓). */
function drawnByKey(key: string): DrawnPoint {
  const matches = drawnPoints().filter((drawn) => drawn.point.key === key);
  expect(matches, `expected exactly one drawn marker for ${key}`).toHaveLength(1);
  return matches[0];
}

function tradeRowButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll('.trade-row-main')) as HTMLButtonElement[];
}

function activeRowIndex(): number {
  return Array.from(document.querySelectorAll('.trade-row')).findIndex((row) => row.classList.contains('active'));
}

function detailHeaderText(): string {
  return document.querySelector('.detail-header')?.textContent ?? '';
}

function metricsText(): string {
  const metrics = document.querySelector('.review-panel .metrics');
  expect(metrics).not.toBeNull();
  return metrics?.textContent ?? '';
}

function filterControlValues(): string[] {
  return Array.from(document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.toolbar select, .toolbar input'))
    .map((control) => control.value);
}

/** The hidden-trade notice by its accessible role and copy (null when absent). */
function hiddenNotice(): HTMLElement | null {
  return screen.queryAllByRole('status').find((element) => element.textContent?.includes('该单被当前筛选条件隐藏')) ?? null;
}

function pressAt(x: number, y: number): void {
  fireEvent.pointerDown(chartElement(), {
    pointerId: POINTER_ID,
    button: 0,
    buttons: 1,
    isPrimary: true,
    clientX: x,
    clientY: y,
  });
}

function movePointerTo(x: number, y: number): void {
  fireEvent.pointerMove(chartElement(), {
    pointerId: POINTER_ID,
    button: -1,
    buttons: 1,
    isPrimary: true,
    clientX: x,
    clientY: y,
  });
}

/** Deliver the chart's `subscribeClick` callback at chart coordinates `(x, y)`. */
function fireChartClick(x: number, y: number): void {
  const handler = chartMocks.clickHandlers.at(-1);
  if (!handler) throw new Error('expected the chart to subscribe a click handler');
  act(() => {
    handler({ point: { x, y } });
  });
}

/** A real click: pointer-down arms the drag guard, then the chart click lands. */
function clickChartAt(x: number, y: number): void {
  pressAt(x, y);
  fireChartClick(x, y);
}

function clickMarker(tradeId: string, kind: 'open' | 'close'): DrawnPoint {
  const drawn = drawnFor(tradeId, kind);
  clickChartAt(drawn.x, drawn.y);
  return drawn;
}

async function mountLoadedReview(options: {
  trades: ReviewedTrade[];
  allTrades?: ReviewedTrade[];
  candles?: (request: CandleRequest) => Candlestick[];
}): Promise<ReturnType<typeof makeFetch>> {
  const fetchMock = makeFetch(options);
  vi.stubGlobal('fetch', fetchMock);
  render(<App />);
  // The active trade's own open + close markers only appear once the initial
  // candle window has loaded and been drawn by the real primitive.
  await waitFor(() => expect(markerPoints()).toHaveLength(2));
  return fetchMock;
}

/** Toggle「显示全部开平仓」and wait for the all-trades marker set to be drawn. */
async function enableShowAll(fetchMock: FetchSpy, expectedMarkers: number): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: '显示全部开平仓' }));
  await waitFor(() => expect(markerPoints()).toHaveLength(expectedMarkers));
  expect(allTradeUrls(fetchMock)).toHaveLength(1);
}

const scrollIntoView = vi.fn();

beforeEach(() => {
  window.localStorage.clear();
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
  chartMocks.barsInLogicalRange.mockReset();
  chartMocks.barsInLogicalRange.mockReturnValue({ barsBefore: 100, barsAfter: 100 });
  chartMocks.clickHandlers.length = 0;
  chartMocks.subscribeClick.mockClear();
  chartMocks.unsubscribeClick.mockClear();
  chartMocks.coordinateToPrice.mockReset();
  chartMocks.coordinateToPrice.mockReturnValue(110);
  chartMocks.crosshairHandlers.length = 0;
  chartMocks.subscribeCrosshairMove.mockClear();
  chartMocks.getVisibleLogicalRange.mockReset();
  chartMocks.getVisibleLogicalRange.mockReturnValue({ from: 0, to: 160 });
  chartMocks.getVisibleRange.mockReset();
  chartMocks.getVisibleRange.mockReturnValue({ from: 1000, to: 2000 });
  chartMocks.primitives.length = 0;
  chartMocks.attachPrimitive.mockClear();
  chartMocks.priceScaleApplyOptions.mockClear();
  chartMocks.setData.mockReset();
  chartMocks.setVisibleLogicalRange.mockReset();
  chartMocks.setVisibleRange.mockReset();
  chartMocks.subscribeVisibleLogicalRangeChange.mockReset();
  chartMocks.timeToIndex.mockReset();
  chartMocks.timeToIndex.mockReturnValue(150);
  chartMocks.timeScaleOptions.mockReset();
  chartMocks.timeScaleOptions.mockReturnValue({ barSpacing: 6 });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('Trade Review marker click-to-jump', () => {
  it("clicking another trade's open marker jumps to it: active row + scroll, switched details, candles for its entryTime, show-all stays on", async () => {
    const { active, other, candles } = makeScenario();
    const fetchMock = await mountLoadedReview({
      trades: [active, other],
      allTrades: [active, other],
      candles: () => candles,
    });
    await enableShowAll(fetchMock, 4);
    expect(markerPoints().map((point) => point.tradeId)).toEqual([active.id, active.id, other.id, other.id]);
    // The all-markers query carries this trade's source (个人 Bitget), not a hardcoded 浪浪 one.
    expect(allTradeUrls(fetchMock)[0].searchParams.get('instrument')).toBe('BTC-USDT-SWAP');
    expect(allTradeUrls(fetchMock)[0].searchParams.get('source')).toBe('bitget:history-position');
    expect(activeRowIndex()).toBe(0);
    expect(tradeRowButtons()).toHaveLength(2);
    const initialCandlesBefore = initialCandleUrls(fetchMock).length;
    scrollIntoView.mockClear();

    clickMarker(other.id, 'open');

    // Details header and metrics switch to the clicked trade.
    await waitFor(() => expect(detailHeaderText()).toContain('2024-05-21 09:40 到 2024-05-21 09:50'));
    const metrics = metricsText();
    expect(metrics).toContain('空');
    expect(metrics).toContain('90');
    expect(metrics).toContain('95');
    expect(metrics).toContain('-20.00%');
    expect(metrics).toContain('-20.00 USDT');
    expect(metrics).toContain('10 分钟');
    // The corresponding sidebar row turns active and is scrolled into view.
    await waitFor(() => expect(activeRowIndex()).toBe(1));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' }));
    // The chart reloads its initial window for the target's entry time.
    await waitFor(() => {
      const initial = initialCandleUrls(fetchMock);
      expect(initial).toHaveLength(initialCandlesBefore + 1);
      expect(initial.at(-1)?.searchParams.get('entryTime')).toBe(other.entryTime);
      expect(initial.at(-1)?.searchParams.get('instrument')).toBe(other.instrument);
      expect(initial.at(-1)?.searchParams.get('mode')).toBe('initial');
    });
    // The refetched window is actually anchored on the target's opening candle
    // (not merely fetched with the right entryTime).
    await waitFor(() => {
      expect(chartMocks.setVisibleRange).toHaveBeenCalledWith(entryVisibleRange(other.entryTime, '5m'));
    });
    //「显示全部开平仓」stays pressed and the marker set still covers both trades,
    // with ownership flipped to the newly selected trade.
    expect(screen.getByRole('button', { name: '隐藏全部开平仓' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: '显示全部开平仓' })).not.toBeInTheDocument();
    await waitFor(() => {
      const points = markerPoints();
      expect(points).toHaveLength(4);
      expect(points.filter((point) => point.tradeId === other.id)).toHaveLength(2);
      expect(points.filter((point) => point.tradeId === active.id)).toHaveLength(2);
      expect(points.find((point) => point.tradeId === other.id && point.kind === 'open')?.muted).toBe(false);
      expect(points.find((point) => point.tradeId === active.id && point.kind === 'open')?.muted).toBe(true);
    });
    // Same instrument + same source: the all-markers set is not fetched again.
    expect(allTradeUrls(fetchMock)).toHaveLength(1);
    // A successful jump does not touch the sidebar queue and never shows the hidden notice.
    expect(queueTradeUrls(fetchMock)).toHaveLength(1);
    expect(hiddenNotice()).toBeNull();
  });

  it("selects the same trade from its close marker and clicking the newly active trade's own marker refetches nothing", async () => {
    const { active, other, candles } = makeScenario();
    const fetchMock = await mountLoadedReview({
      trades: [active, other],
      allTrades: [active, other],
      candles: () => candles,
    });
    await enableShowAll(fetchMock, 4);

    clickMarker(other.id, 'close');

    await waitFor(() => expect(detailHeaderText()).toContain('2024-05-21 09:40 到 2024-05-21 09:50'));
    await waitFor(() => expect(activeRowIndex()).toBe(1));
    await waitFor(() => {
      expect(initialCandleUrls(fetchMock).filter((url) => url.searchParams.get('entryTime') === other.entryTime)).toHaveLength(1);
    });
    await waitFor(() => {
      const points = markerPoints();
      expect(points).toHaveLength(4);
      expect(points.find((point) => point.tradeId === other.id && point.kind === 'close')?.muted).toBe(false);
      expect(points.find((point) => point.tradeId === active.id && point.kind === 'close')?.muted).toBe(true);
    });
    expect(hiddenNotice()).toBeNull();
    const initialCandlesAfterJump = initialCandleUrls(fetchMock).length;
    const allTradesAfterJump = allTradeUrls(fetchMock).length;
    const queueTradesAfterJump = queueTradeUrls(fetchMock).length;
    const headerAfterJump = detailHeaderText();

    // The same trade's own open marker resolves to the same tradeId: no state
    // change, no extra data requests, no exception and no notice.
    clickMarker(other.id, 'open');

    expect(activeRowIndex()).toBe(1);
    expect(detailHeaderText()).toBe(headerAfterJump);
    expect(initialCandleUrls(fetchMock)).toHaveLength(initialCandlesAfterJump);
    expect(allTradeUrls(fetchMock)).toHaveLength(allTradesAfterJump);
    expect(queueTradeUrls(fetchMock)).toHaveLength(queueTradesAfterJump);
    expect(hiddenNotice()).toBeNull();
  });

  it("selects the same trade from every open, add (加仓) and close action marker", async () => {
    const active = makeTrade({
      id: 'bg-1',
      sequence: 1,
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:10:00.000${TZ}`,
      entryPrice: 100,
      exitPrice: 110,
      holdingMinutes: 10,
    });
    // 个人 Bitget rounds expose one point per order: first open, add (加仓), close.
    const other = makeTrade({
      id: 'bg-2',
      sequence: 2,
      direction: '空',
      entryTime: `${DATE}T09:40:00.000${TZ}`,
      exitTime: `${DATE}T09:50:00.000${TZ}`,
      entryPrice: 90,
      exitPrice: 95,
      returnRate: -0.2,
      profit: -20,
      holdingMinutes: 10,
      points: [
        makePoint('open', '09:40', 90),
        makePoint('open', '09:45', 91),
        makePoint('close', '09:50', 95),
      ],
    });
    const candles = candlesAt(CLOCK_TIMES);
    const fetchMock = await mountLoadedReview({
      trades: [active, other],
      allTrades: [active, other],
      candles: () => candles,
    });
    // active's fallback entry/exit pair + other's open/add/close actions.
    await enableShowAll(fetchMock, 5);
    expect(markerPoints().filter((point) => point.tradeId === other.id)).toHaveLength(3);

    const openKey = `${other.id}#${msAt('09:40')}#open`;
    const addKey = `${other.id}#${msAt('09:45')}#open`;
    const closeKey = `${other.id}#${msAt('09:50')}#close`;
    const addMarker = drawnByKey(addKey);

    // Clicking the 加仓 marker selects its owning trade.
    clickChartAt(addMarker.x, addMarker.y);
    await waitFor(() => expect(activeRowIndex()).toBe(1));
    await waitFor(() => expect(detailHeaderText()).toContain('2024-05-21 09:40 到 2024-05-21 09:50'));
    await waitFor(() => expect(markerPoints()).toHaveLength(5));
    const initialAfterAdd = initialCandleUrls(fetchMock).length;
    const allTradesAfterAdd = allTradeUrls(fetchMock).length;

    // The first open and the close (减仓) of the same trade resolve to the same
    // tradeId: selection stays put and nothing is refetched.
    for (const key of [openKey, closeKey]) {
      const drawn = drawnByKey(key);
      clickChartAt(drawn.x, drawn.y);
      expect(activeRowIndex()).toBe(1);
      expect(detailHeaderText()).toContain('2024-05-21 09:40 到 2024-05-21 09:50');
    }
    expect(initialCandleUrls(fetchMock)).toHaveLength(initialAfterAdd);
    expect(allTradeUrls(fetchMock)).toHaveLength(allTradesAfterAdd);
    expect(queueTradeUrls(fetchMock)).toHaveLength(1);
    expect(hiddenNotice()).toBeNull();
  });

  it('picks the nearest trade when several markers are stacked on the same candle and side', async () => {
    // Both long entries open on the 10:00 candle, so their entry dots share one
    // x and stack below the candle inside each other's 16px hit radius.
    const active = makeTrade({
      id: 'bg-1',
      sequence: 1,
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:10:00.000${TZ}`,
      entryPrice: 100,
      exitPrice: 110,
      holdingMinutes: 10,
    });
    const other = makeTrade({
      id: 'bg-2',
      sequence: 2,
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:15:00.000${TZ}`,
      entryPrice: 100,
      exitPrice: 111,
      returnRate: 0.11,
      profit: 11,
      holdingMinutes: 15,
    });
    const candles = candlesAt(CLOCK_TIMES);
    const fetchMock = await mountLoadedReview({
      trades: [active, other],
      allTrades: [active, other],
      candles: () => candles,
    });
    await enableShowAll(fetchMock, 4);

    const activeOpen = drawnFor(active.id, 'open');
    const otherOpen = drawnFor(other.id, 'open');
    expect(otherOpen.x).toBe(activeOpen.x);
    expect(otherOpen.y).toBeGreaterThan(activeOpen.y);
    // Both dots lie within the 16px hit radius of a click on either dot.
    expect(otherOpen.y - activeOpen.y).toBeLessThan(16);

    // Clicking the lower dot is in range of both, but nearest to bg-2.
    clickChartAt(otherOpen.x, otherOpen.y);
    await waitFor(() => expect(detailHeaderText()).toContain('2024-05-21 10:00 到 2024-05-21 10:15'));
    await waitFor(() => expect(activeRowIndex()).toBe(1));
    await waitFor(() => expect(markerPoints()).toHaveLength(4));

    // The stack order follows the all-markers point order, so the upper dot
    // still belongs to bg-1. Clicking it (within range of both) picks bg-1.
    const activeOpenAfter = drawnFor(active.id, 'open');
    const otherOpenAfter = drawnFor(other.id, 'open');
    expect(otherOpenAfter.x).toBe(activeOpenAfter.x);
    expect(otherOpenAfter.y).toBeGreaterThan(activeOpenAfter.y);
    clickChartAt(activeOpenAfter.x, activeOpenAfter.y);
    await waitFor(() => expect(detailHeaderText()).toContain('2024-05-21 10:00 到 2024-05-21 10:10'));
    await waitFor(() => expect(activeRowIndex()).toBe(0));
    expect(hiddenNotice()).toBeNull();
  });

  it('ignores a drag beyond 5px and clicks on empty chart space, while a press within 5px still selects', async () => {
    const { active, other, candles } = makeScenario();
    const fetchMock = await mountLoadedReview({
      trades: [active, other],
      allTrades: [active, other],
      candles: () => candles,
    });
    await enableShowAll(fetchMock, 4);
    const activeHeader = detailHeaderText();
    const queueTradesBefore = queueTradeUrls(fetchMock).length;
    const allTradesBefore = allTradeUrls(fetchMock).length;
    const candlesBefore = candleUrls(fetchMock).length;
    const otherOpen = drawnFor(other.id, 'open');
    const allDrawn = drawnPoints();
    const blank = {
      x: Math.max(...allDrawn.map((drawn) => drawn.x)) + 200,
      y: Math.max(...allDrawn.map((drawn) => drawn.y)) + 200,
    };

    // Empty chart area: press + click there hits no marker.
    clickChartAt(blank.x, blank.y);
    expect(activeRowIndex()).toBe(0);
    expect(detailHeaderText()).toBe(activeHeader);
    expect(hiddenNotice()).toBeNull();

    // Press on a marker, drag 6px, release: the click callback must be ignored.
    pressAt(otherOpen.x, otherOpen.y);
    movePointerTo(otherOpen.x + 6, otherOpen.y);
    fireChartClick(otherOpen.x, otherOpen.y);
    expect(activeRowIndex()).toBe(0);
    expect(detailHeaderText()).toBe(activeHeader);
    expect(hiddenNotice()).toBeNull();

    // Neither ignored gesture selected a trade, showed a notice, or fetched data.
    expect(queueTradeUrls(fetchMock)).toHaveLength(queueTradesBefore);
    expect(allTradeUrls(fetchMock)).toHaveLength(allTradesBefore);
    expect(candleUrls(fetchMock)).toHaveLength(candlesBefore);
    expect(initialCandleUrls(fetchMock).every((url) => url.searchParams.get('entryTime') === active.entryTime)).toBe(true);

    // A movement within the 5px threshold is still a click: a fresh press on the
    // same marker followed by a 5px move selects the other trade.
    pressAt(otherOpen.x, otherOpen.y);
    movePointerTo(otherOpen.x + 5, otherOpen.y);
    fireChartClick(otherOpen.x, otherOpen.y);
    await waitFor(() => expect(activeRowIndex()).toBe(1));
    expect(detailHeaderText()).toContain('2024-05-21 09:40 到 2024-05-21 09:50');
    expect(hiddenNotice()).toBeNull();
  });

  it('keeps selection, filters, queue and chart untouched when the clicked marker belongs to a filtered-out trade, and shows a self-dismissing notice', async () => {
    const { active, candles } = makeScenario();
    // The queue only contains the active trade; the all-markers set also holds
    // the hidden one — exactly what the sidebar filters can produce.
    const hidden = makeTrade({
      id: 'bg-hidden',
      sequence: 3,
      direction: '空',
      entryTime: `${DATE}T09:45:00.000${TZ}`,
      exitTime: `${DATE}T09:55:00.000${TZ}`,
      entryPrice: 80,
      exitPrice: 85,
      returnRate: -0.3,
      profit: -30,
      holdingMinutes: 10,
    });
    const fetchMock = await mountLoadedReview({
      trades: [active],
      allTrades: [active, hidden],
      candles: () => candles,
    });
    expect(tradeRowButtons()).toHaveLength(1);
    await enableShowAll(fetchMock, 4);
    expect(markerPoints().filter((point) => point.tradeId === hidden.id)).toHaveLength(2);
    const hiddenOpen = drawnFor(hidden.id, 'open');
    const hiddenClose = drawnFor(hidden.id, 'close');
    expect(hiddenOpen.point.muted).toBe(true);

    const headerBefore = detailHeaderText();
    const filtersBefore = filterControlValues();
    const fetchCallsBefore = fetchMock.mock.calls.map(([url]) => String(url));
    const queueTradesBefore = queueTradeUrls(fetchMock).length;
    const candleCallsBefore = candleUrls(fetchMock).length;
    expect(queueTradesBefore).toBe(1);
    expect(candleCallsBefore).toBe(1);
    scrollIntoView.mockClear();

    // Freeze time only after the queue/chart have loaded, then drive the notice.
    vi.useFakeTimers();

    clickChartAt(hiddenOpen.x, hiddenOpen.y);

    // The notice appears; selection, sidebar rows, filters and data stay put.
    expect(hiddenNotice()).not.toBeNull();
    expect(hiddenNotice()).toHaveTextContent(NOTICE_TEXT);
    // The notice is an absolute overlay inside the chart wrapper, never a new
    // `.workspace` grid row that would push or squeeze the chart.
    expect(hiddenNotice()?.closest('.chart-wrap')).not.toBeNull();
    expect(activeRowIndex()).toBe(0);
    expect(tradeRowButtons()).toHaveLength(1);
    expect(detailHeaderText()).toBe(headerBefore);
    expect(filterControlValues()).toEqual(filtersBefore);
    // No selection change either: the active row is never re-scrolled into view.
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(queueTradeUrls(fetchMock)).toHaveLength(queueTradesBefore);
    expect(allTradeUrls(fetchMock)).toHaveLength(1);
    expect(candleUrls(fetchMock)).toHaveLength(candleCallsBefore);
    // No `?id=` fetch, no filter rewrite, no queue re-fetch: no new request at all.
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(fetchCallsBefore);

    // The notice auto-dismisses after about 3 seconds.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2999);
    });
    expect(hiddenNotice()).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(hiddenNotice()).toBeNull();

    // Clicking the hidden trade's close marker shows the notice again.
    clickChartAt(hiddenClose.x, hiddenClose.y);
    expect(hiddenNotice()).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(hiddenNotice()).not.toBeNull();

    // A repeat click while the notice is visible restarts its 3-second timer:
    // 4s after the first click of this round it must still be visible.
    clickChartAt(hiddenOpen.x, hiddenOpen.y);
    expect(hiddenNotice()).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(hiddenNotice()).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(hiddenNotice()).toBeNull();

    // Still nothing was selected, filtered, inserted or refetched by any click.
    expect(activeRowIndex()).toBe(0);
    expect(tradeRowButtons()).toHaveLength(1);
    expect(detailHeaderText()).toBe(headerBefore);
    expect(filterControlValues()).toEqual(filtersBefore);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(queueTradeUrls(fetchMock)).toHaveLength(queueTradesBefore);
    expect(candleUrls(fetchMock)).toHaveLength(candleCallsBefore);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(fetchCallsBefore);

    // R9: a successful jump clears the notice immediately, even for the trade
    // that is already selected.
    vi.useRealTimers();
    clickChartAt(hiddenOpen.x, hiddenOpen.y);
    expect(hiddenNotice()).not.toBeNull();
    clickMarker(active.id, 'open');
    expect(hiddenNotice()).toBeNull();
    expect(activeRowIndex()).toBe(0);

    // R9: changing a filter clears the notice (and still does not select the
    // hidden trade or add it to the queue).
    clickChartAt(hiddenOpen.x, hiddenOpen.y);
    expect(hiddenNotice()).not.toBeNull();
    const directionSelect = Array.from(document.querySelectorAll<HTMLSelectElement>('.toolbar select'))
      .find((select) => Array.from(select.options).some((option) => option.value === '空'));
    expect(directionSelect).toBeDefined();
    fireEvent.change(directionSelect as HTMLSelectElement, { target: { value: '空' } });
    expect(hiddenNotice()).toBeNull();
    expect(activeRowIndex()).toBe(0);
    expect(tradeRowButtons()).toHaveLength(1);

    // R9: leaving 交易复盘 drops the notice and unsubscribes the chart click handler.
    clickChartAt(hiddenOpen.x, hiddenOpen.y);
    expect(hiddenNotice()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '选品' }));
    expect(hiddenNotice()).toBeNull();
    expect(chartMocks.clickHandlers).toHaveLength(0);
  });

  it('still switches the selected trade when the sidebar is collapsed, without reopening it or rendering rows', async () => {
    window.localStorage.setItem('sidebar-config', JSON.stringify({ width: 390, collapsed: true, filterCollapsed: false }));
    const { active, other, candles } = makeScenario();
    const fetchMock = await mountLoadedReview({
      trades: [active, other],
      allTrades: [active, other],
      candles: () => candles,
    });
    await enableShowAll(fetchMock, 4);
    // Collapsed sidebar: no rows are mounted, so nothing can be scrolled to.
    expect(document.querySelector('.sidebar')?.classList.contains('collapsed')).toBe(true);
    expect(tradeRowButtons()).toHaveLength(0);
    scrollIntoView.mockClear();

    clickMarker(other.id, 'open');

    await waitFor(() => expect(detailHeaderText()).toContain('2024-05-21 09:40 到 2024-05-21 09:50'));
    await waitFor(() => {
      expect(initialCandleUrls(fetchMock).some((url) => url.searchParams.get('entryTime') === other.entryTime)).toBe(true);
    });
    // The selection switched (details/metrics follow it) ...
    expect(metricsText()).toContain('空');
    // ... while the user's collapsed layout is preserved: still collapsed, no
    // rows rendered, no auto-expand, and the layout choice stays persisted.
    expect(document.querySelector('.sidebar')?.classList.contains('collapsed')).toBe(true);
    expect(document.querySelector('.sidebar-expand')).not.toBeNull();
    expect(tradeRowButtons()).toHaveLength(0);
    expect(JSON.parse(window.localStorage.getItem('sidebar-config') ?? 'null')).toMatchObject({ collapsed: true });
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(hiddenNotice()).toBeNull();
  });
});

const SOURCE_CASES: Array<{
  label: string;
  sourceKey: string;
  candleSource: ChartCandleSource;
  active: ReviewedTrade;
  other: ReviewedTrade;
}> = [
  {
    label: '浪浪 OKX workbook',
    sourceKey: 'xlsx:langlang',
    candleSource: 'okx',
    active: makeTrade({
      id: 'a'.repeat(64),
      instrument: 'BTC-USDT-SWAP',
      sourceNote: '多次卖出',
      candleSource: 'okx',
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:10:00.000${TZ}`,
    }),
    other: makeTrade({
      id: 'b'.repeat(64),
      instrument: 'BTC-USDT-SWAP',
      sourceNote: '多次买入',
      candleSource: 'okx',
      entryTime: `${DATE}T09:40:00.000${TZ}`,
      exitTime: `${DATE}T09:50:00.000${TZ}`,
    }),
  },
  {
    label: '币coin Binance-only subscription',
    sourceKey: 'bcoin:Bit害害/Binance-3',
    candleSource: 'binance-only',
    active: makeTrade({
      id: 'bc-active',
      instrument: '1000PEPEUSDT',
      sourceNote: 'bcoin:Bit害害/Binance-3',
      candleSource: 'binance-only',
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:10:00.000${TZ}`,
    }),
    other: makeTrade({
      id: 'bc-other',
      instrument: '1000PEPEUSDT',
      sourceNote: 'bcoin:Bit害害/Binance-3',
      candleSource: 'binance-only',
      entryTime: `${DATE}T09:40:00.000${TZ}`,
      exitTime: `${DATE}T09:50:00.000${TZ}`,
    }),
  },
];

describe('Trade Review marker click-to-jump across trade sources', () => {
  it.each(SOURCE_CASES)('queries and jumps within $label using its own source key, not a hardcoded 浪浪 source', async ({ sourceKey, candleSource, active, other }) => {
    const candles = candlesAt(CLOCK_TIMES, active.instrument);
    const fetchMock = await mountLoadedReview({
      trades: [active, other],
      allTrades: [active, other],
      candles: () => candles,
    });
    await enableShowAll(fetchMock, 4);
    // The all-markers query derives source from reviewSourceKeyOf(trade).
    const allTradesRequest = allTradeUrls(fetchMock)[0];
    expect(allTradesRequest.searchParams.get('source')).toBe(sourceKey);
    expect(allTradesRequest.searchParams.get('instrument')).toBe(active.instrument);

    clickMarker(other.id, 'open');

    await waitFor(() => expect(detailHeaderText()).toContain('2024-05-21 09:40 到 2024-05-21 09:50'));
    await waitFor(() => expect(activeRowIndex()).toBe(1));
    await waitFor(() => {
      const initial = initialCandleUrls(fetchMock);
      expect(initial.some((url) => url.searchParams.get('entryTime') === other.entryTime)).toBe(true);
      // The chart keeps using the trade's own candle source after the jump.
      expect(initial.every((url) => url.searchParams.get('source') === candleSource)).toBe(true);
    });
    expect(hiddenNotice()).toBeNull();
  });
});
