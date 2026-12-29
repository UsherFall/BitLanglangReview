// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Candlestick, ChartCandleSource } from '../src/domain/candlestick';
import type { ReviewedTrade } from '../src/domain/review-queue';
import type { ReviewTimeframe, TradePoint } from '../src/domain/trade';
import { App } from '../src/ui/App';

/**
 * App-level coverage for the Trade Review「隐藏开仓点后的 K 线」scissors view.
 *
 * The lightweight-charts mock captures the actual `series.setData` payload
 * (real candles carry OHLC, hidden timeline slots only carry `time`) and the
 * trade-marker primitive's point set, so these tests assert what would really
 * be drawn instead of only clicking the toggle.
 */
const chartMocks = vi.hoisted(() => ({
  barsInLogicalRange: vi.fn(() => ({ barsBefore: 100, barsAfter: 100 })),
  coordinateToPrice: vi.fn(() => 110),
  /** Crosshair handlers registered by the chart (`subscribeCrosshairMove`). */
  crosshairHandlers: [] as Array<(param: unknown) => void>,
  subscribeCrosshairMove: vi.fn((handler: (param: unknown) => void) => {
    chartMocks.crosshairHandlers.push(handler);
  }),
  getVisibleLogicalRange: vi.fn(() => ({ from: 0, to: 160 })),
  getVisibleRange: vi.fn(() => ({ from: 1000, to: 2000 })),
  /** Every `series.setData` payload, in call order. */
  setData: vi.fn(),
  priceScaleApplyOptions: vi.fn(),
  setVisibleLogicalRange: vi.fn(),
  setVisibleRange: vi.fn(),
  subscribeVisibleLogicalRangeChange: vi.fn(),
  timeToIndex: vi.fn(() => 150),
  timeScaleOptions: vi.fn(() => ({ barSpacing: 6 })),
  /** Trade-marker primitives attached to the candlestick series. */
  primitives: [] as { currentPoints: () => readonly unknown[] }[],
  attachPrimitive: vi.fn((primitive: { currentPoints: () => readonly unknown[] }) => {
    chartMocks.primitives.push(primitive);
  }),
}));

vi.mock('lightweight-charts', () => ({
  CandlestickSeries: 'Candlestick',
  ColorType: { Solid: 'solid' },
  CrosshairMode: { Normal: 0 },
  PriceScaleMode: { Normal: 0, Logarithmic: 1 },
  createChart: () => ({
    addSeries: () => ({
      setData: chartMocks.setData,
      priceToCoordinate: vi.fn(() => 100),
      coordinateToPrice: chartMocks.coordinateToPrice,
      attachPrimitive: chartMocks.attachPrimitive,
      barsInLogicalRange: chartMocks.barsInLogicalRange,
    }),
    remove: vi.fn(),
    priceScale: () => ({ applyOptions: chartMocks.priceScaleApplyOptions }),
    subscribeCrosshairMove: chartMocks.subscribeCrosshairMove,
    unsubscribeCrosshairMove: vi.fn(),
    timeScale: () => ({
      timeToCoordinate: vi.fn(() => null),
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
    }),
  }),
  createSeriesMarkers: () => ({ setMarkers: vi.fn() }),
}));

const DATE = '2024-05-21';
const TZ = '+08:00';

/** Milliseconds of a Shanghai-time `HH:mm` clock on the fixture date. */
function msAt(clock: string): number {
  return Date.parse(`${DATE}T${clock}:00${TZ}`);
}

/** Seconds (chart time) of a Shanghai-time `HH:mm` clock on the fixture date. */
function secAt(clock: string): number {
  return msAt(clock) / 1000;
}

function candlesAt(
  clocks: string[],
  options: { timeframe?: ReviewTimeframe; instrument?: string; override?: (clock: string) => Partial<Candlestick> | undefined } = {},
): Candlestick[] {
  return clocks.map((clock, index) => ({
    instrument: options.instrument ?? 'BTC-USDT-SWAP',
    timeframe: options.timeframe ?? '5m',
    timestamp: msAt(clock),
    open: 100 + index,
    high: 110 + index,
    low: 90 + index,
    close: 100 + index,
    volume: 1,
    ...(options.override?.(clock) ?? {}),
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

function makePoint(kind: 'open' | 'close', clock: string, price: number, overrides: Partial<TradePoint> = {}): TradePoint {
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
    ...overrides,
  };
}

function timesOf(candles: readonly Candlestick[]): number[] {
  return candles.map((candle) => candle.timestamp / 1000);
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
  trades: ReviewedTrade[];
  /** Answer for the「显示全部开平仓」query (`/api/trades?instrument=…&source=…`). */
  allTrades?: ReviewedTrade[];
  candles?: (request: CandleRequest) => Candlestick[] | Promise<Candlestick[]>;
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
        ? await options.candles({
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

function candleUrls(fetchMock: FetchSpy): URL[] {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.startsWith('/api/candles'))
    .map((url) => new URL(url, 'http://local'));
}

function modeUrls(fetchMock: FetchSpy, mode: string): URL[] {
  return candleUrls(fetchMock).filter((url) => url.searchParams.get('mode') === mode);
}

function pagingUrls(fetchMock: FetchSpy): URL[] {
  return candleUrls(fetchMock).filter((url) => ['earlier', 'later'].includes(url.searchParams.get('mode') ?? ''));
}

type SetDataItem = { time: number; open?: number; high?: number; low?: number; close?: number };

/** Payload of the newest `series.setData` call (`time` + real OHLC or a whitespace slot). */
function lastSetDataPayload(): SetDataItem[] {
  const calls = chartMocks.setData.mock.calls;
  return (calls.at(-1)?.[0] ?? []) as SetDataItem[];
}

/** Real candle times in the newest `series.setData` payload (whitespace slots carry no `open`). */
function lastRealTimes(): number[] {
  return lastSetDataPayload().filter((item) => item.open !== undefined).map((item) => Number(item.time));
}

/** Every timeline slot in the newest `series.setData` payload, including the 200-bar pads. */
function lastTimelineTimes(): number[] {
  return lastSetDataPayload().map((item) => Number(item.time));
}

/** Timeline slots between two clock times (drops the chart's 200-bar pads on each side). */
function timelineBetween(fromClock: string, toClock: string): number[] {
  const from = secAt(fromClock);
  const to = secAt(toClock);
  return lastTimelineTimes().filter((time) => time >= from && time <= to);
}

type CapturedMarker = {
  key: string;
  tradeId: string;
  time: number;
  timeMs: number;
  price: number;
  kind: 'open' | 'close';
  direction: string;
  muted: boolean;
};

/** Points currently held by the newest mounted chart's marker primitive. */
function markerPoints(): readonly CapturedMarker[] {
  const primitive = chartMocks.primitives[chartMocks.primitives.length - 1];
  return (primitive ? primitive.currentPoints() : []) as readonly CapturedMarker[];
}

function logicalRangeHandler(): (range: unknown) => void {
  const handler = chartMocks.subscribeVisibleLogicalRangeChange.mock.calls.at(-1)?.[0];
  expect(handler).toBeTypeOf('function');
  return handler as (range: unknown) => void;
}

function readoutText(): string {
  return document.querySelector('.candlestick-readout')?.textContent ?? '';
}

function metricsText(): string {
  const metrics = document.querySelector('.review-panel .metrics');
  expect(metrics).not.toBeNull();
  return metrics?.textContent ?? '';
}

function tradeRowButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll('.trade-row-main')) as HTMLButtonElement[];
}

function tick(ms = 0): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** A promise whose settlement is controlled by the test (for in-flight responses). */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('Trade Review hide-after-entry chart view', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    chartMocks.barsInLogicalRange.mockReset();
    chartMocks.barsInLogicalRange.mockReturnValue({ barsBefore: 100, barsAfter: 100 });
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
    vi.unstubAllGlobals();
  });

  it('toggles an on-grid entry view with a strict cutoff, keeps the full timeline and viewport, and never leaks the hidden OHLC', async () => {
    const clocks = ['09:30', '09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20'];
    const full = candlesAt(clocks, {
      override: (clock) => {
        if (clock === '09:55') return { open: 100, high: 110, low: 90, close: 105 };
        if (clock === '10:05') return { open: 501, high: 502, low: 503, close: 504 };
        return undefined;
      },
    });
    const fullTimes = timesOf(full);
    const visibleTimes = timesOf(full.filter((candle) => candle.timestamp < msAt('10:00')));
    const trade = makeTrade({
      id: 'bg-1',
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:10:00.000${TZ}`,
      entryPrice: 100,
      exitPrice: 110,
      returnRate: 0.1,
      profit: 10,
      holdingMinutes: 30,
    });
    const fetchMock = makeFetch({ trades: [trade], candles: ({ mode }) => (mode === 'initial' ? full : []) });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));

    // R1: the scissors starts off with the agreed label / aria-pressed contract.
    expect(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('button', { name: '查看本单结果' })).not.toBeInTheDocument();

    const crosshair = chartMocks.crosshairHandlers.at(-1);
    expect(crosshair).toBeTypeOf('function');
    // Sanity: in the normal result view the readout does show the future candle.
    act(() => crosshair?.({ time: secAt('10:05'), point: { x: 0, y: 0 } }));
    expect(readoutText()).toContain('504');

    const timelineBeforeToggle = lastTimelineTimes();
    const entryRange = chartMocks.setVisibleRange.mock.calls.at(-1)?.[0] as { from: number; to: number };
    const preToggleRange = { from: secAt('09:35'), to: secAt('10:12') };
    chartMocks.getVisibleRange.mockReturnValue(preToggleRange);
    chartMocks.setVisibleRange.mockClear();
    chartMocks.setVisibleLogicalRange.mockClear();
    const initialRequestsBeforeToggle = modeUrls(fetchMock, 'initial').length;
    const pagingBaseline = pagingUrls(fetchMock).length;
    const loadRangeHandler = logicalRangeHandler();
    // Mimic real LWC: a full setData emits a logical-range notification while it
    // runs. If auto-load is not suppressed before setData, the edge bars would
    // immediately trigger a page and move the viewport the user is looking at.
    const emitEdgeRangeDuringSetData = () => {
      chartMocks.barsInLogicalRange.mockReturnValue({ barsBefore: 5, barsAfter: 5 });
      chartMocks.setData.mockImplementationOnce(() => {
        loadRangeHandler({ from: 0, to: 160 });
      });
    };

    emitEdgeRangeDuringSetData();
    fireEvent.click(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' }));

    // R2 / AC2: 5m 10:00:00 entry -> real candles through 09:55, strictly < entryTime.
    await waitFor(() => expect(lastRealTimes()).toEqual(visibleTimes));
    expect(lastRealTimes()).not.toContain(secAt('10:00'));
    // R4: the full timeline (incl. hidden slots) is retained; hidden slots are whitespace (no OHLC).
    expect(lastTimelineTimes()).toEqual(timelineBeforeToggle);
    const hiddenPayload = lastSetDataPayload();
    for (const clock of ['10:00', '10:05', '10:10', '10:15', '10:20']) {
      const slot = hiddenPayload.find((item) => Number(item.time) === secAt(clock));
      expect(slot).toBeDefined();
      expect(slot?.open).toBeUndefined();
    }
    for (const clock of ['09:30', '09:45', '09:55']) {
      expect(hiddenPayload.find((item) => Number(item.time) === secAt(clock))?.open).toBeDefined();
    }
    // R1: toggled label / aria-pressed.
    expect(screen.getByRole('button', { name: '查看本单结果' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: '隐藏开仓点后的 K 线' })).not.toBeInTheDocument();
    // R4: the viewport is restored to what the user was looking at — not re-anchored to entry.
    expect(chartMocks.setVisibleRange).toHaveBeenLastCalledWith(preToggleRange);
    expect(chartMocks.setVisibleRange).not.toHaveBeenCalledWith(entryRange);
    expect(chartMocks.setVisibleLogicalRange).not.toHaveBeenCalled();
    await tick();
    expect(modeUrls(fetchMock, 'initial')).toHaveLength(initialRequestsBeforeToggle);
    expect(pagingUrls(fetchMock)).toHaveLength(pagingBaseline);

    // R5: hovering a hidden slot must not leak the future OHLC; the visible prefix still reads.
    act(() => crosshair?.({ time: secAt('10:05'), point: { x: 0, y: 0 } }));
    expect(readoutText()).not.toContain('504');
    expect(readoutText()).not.toContain('10:05');
    act(() => crosshair?.({ time: secAt('09:55'), point: { x: 0, y: 0 } }));
    expect(readoutText()).toContain('105');
    expect(readoutText()).toContain('09:55');

    // R8 / AC8: review-panel metrics and header timestamps remain visible while hidden.
    expect(metricsText()).toContain('平仓');
    expect(metricsText()).toContain('110');
    expect(metricsText()).toContain('10.00%');
    expect(metricsText()).toContain('10.00 USDT');
    expect(metricsText()).toContain('30 分钟');
    expect(document.querySelector('.detail-header')?.textContent).toContain('2024-05-21 10:00 到 2024-05-21 10:10');

    // Restore: full window back, same timeline, same preserved viewport, still no data request.
    chartMocks.getVisibleRange.mockReturnValue(preToggleRange);
    chartMocks.setVisibleRange.mockClear();
    chartMocks.setVisibleLogicalRange.mockClear();
    emitEdgeRangeDuringSetData();
    fireEvent.click(screen.getByRole('button', { name: '查看本单结果' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));
    expect(lastTimelineTimes()).toEqual(timelineBeforeToggle);
    expect(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' })).toHaveAttribute('aria-pressed', 'false');
    expect(chartMocks.setVisibleRange).toHaveBeenLastCalledWith(preToggleRange);
    expect(chartMocks.setVisibleRange).not.toHaveBeenCalledWith(entryRange);
    expect(chartMocks.setVisibleLogicalRange).not.toHaveBeenCalled();
    await tick();
    expect(modeUrls(fetchMock, 'initial')).toHaveLength(initialRequestsBeforeToggle);
    expect(pagingUrls(fetchMock)).toHaveLength(pagingBaseline);

    // R5: after restoring, the readout sees the future candle again.
    act(() => crosshair?.({ time: secAt('10:05'), point: { x: 0, y: 0 } }));
    expect(readoutText()).toContain('504');
  });

  it('keeps the candle that opened before an off-grid entry (10:02 -> through 10:00) and anchors the opening marker on it', async () => {
    const clocks = ['09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20'];
    const full = candlesAt(clocks);
    const fullTimes = timesOf(full);
    const visibleTimes = timesOf(full.filter((candle) => candle.timestamp < msAt('10:02')));
    expect(visibleTimes).toEqual([secAt('09:50'), secAt('09:55'), secAt('10:00')]);
    const trade = makeTrade({
      id: 'bg-1',
      entryTime: `${DATE}T10:02:00.000${TZ}`,
      exitTime: `${DATE}T10:12:00.000${TZ}`,
      holdingMinutes: 10,
    });
    const fetchMock = makeFetch({ trades: [trade], candles: ({ mode }) => (mode === 'initial' ? full : []) });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));
    // Normal view: the entry/exit pair, snapped onto the candles containing each instant.
    expect(markerPoints().map((point) => point.kind)).toEqual(['open', 'close']);
    expect(markerPoints().map((point) => point.time)).toEqual([secAt('10:00'), secAt('10:10')]);
    const timelineBeforeToggle = lastTimelineTimes();

    fireEvent.click(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(visibleTimes));
    // 10:00 opened at 10:00 < 10:02, so it stays; 10:05 and later are future.
    expect(lastRealTimes()).toContain(secAt('10:00'));
    expect(lastRealTimes()).not.toContain(secAt('10:05'));
    expect(lastTimelineTimes()).toEqual(timelineBeforeToggle);
    // The opening marker is re-anchored onto the last visible candle (entryMs - 1ms),
    // and the exit marker is gone while hidden.
    const points = markerPoints();
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      kind: 'open',
      tradeId: 'bg-1',
      time: secAt('10:00'),
      timeMs: msAt('10:02'),
      price: 100,
    });

    fireEvent.click(screen.getByRole('button', { name: '查看本单结果' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));
    expect(markerPoints().map((point) => point.kind)).toEqual(['open', 'close']);
    expect(markerPoints().map((point) => point.time)).toEqual([secAt('10:00'), secAt('10:10')]);
  });

  it('shows only the active trade opening points while hidden (same-instant opens kept, adds/closes dropped) and restores the original marker set', async () => {
    const clocks = ['09:30', '09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20', '10:25'];
    const full = candlesAt(clocks);
    const fullTimes = timesOf(full);
    const visibleTimes = timesOf(full.filter((candle) => candle.timestamp < msAt('10:00')));
    const trade = makeTrade({
      id: 'bg-1',
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:20:00.000${TZ}`,
      entryPrice: 100,
      exitPrice: 90,
      returnRate: -0.1,
      profit: -10,
      holdingMinutes: 20,
      points: [
        makePoint('open', '10:00', 100),
        makePoint('open', '10:00', 100.5),
        makePoint('open', '10:05', 103),
        makePoint('close', '10:10', 105),
        makePoint('close', '10:20', 90),
      ],
    });
    const fetchMock = makeFetch({ trades: [trade], candles: ({ mode }) => (mode === 'initial' ? full : []) });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));
    const originalKinds = ['open', 'open', 'open', 'close', 'close'];
    const originalTimes = [secAt('10:00'), secAt('10:00'), secAt('10:05'), secAt('10:10'), secAt('10:20')];
    expect(markerPoints().map((point) => point.kind)).toEqual(originalKinds);
    expect(markerPoints().map((point) => point.time)).toEqual(originalTimes);

    fireEvent.click(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(visibleTimes));

    // Only the two opening fills at the entry instant survive (the later add and
    // both closes — including the one inside the entry candle — are gone).
    const hiddenPoints = markerPoints();
    expect(hiddenPoints).toHaveLength(2);
    expect(hiddenPoints.map((point) => point.kind)).toEqual(['open', 'open']);
    expect(hiddenPoints.map((point) => point.tradeId)).toEqual(['bg-1', 'bg-1']);
    expect(hiddenPoints.map((point) => point.time)).toEqual([secAt('09:55'), secAt('09:55')]);
    expect(hiddenPoints.map((point) => point.timeMs)).toEqual([msAt('10:00'), msAt('10:00')]);
    expect(hiddenPoints.map((point) => point.price)).toEqual([100, 100.5]);
    expect(hiddenPoints.some((point) => point.timeMs > msAt('10:00'))).toBe(false);
    // R3: the scissors must not flip the user's「显示全部开平仓」choice.
    expect(screen.getByRole('button', { name: '显示全部开平仓' })).toHaveAttribute('aria-pressed', 'false');

    // The eye toggle still hides/shows the (filtered) marker set while hidden.
    fireEvent.click(screen.getByLabelText('隐藏开平仓标记'));
    expect(markerPoints()).toHaveLength(0);
    fireEvent.click(screen.getByLabelText('显示开平仓标记'));
    expect(markerPoints()).toHaveLength(2);
    expect(markerPoints().map((point) => point.kind)).toEqual(['open', 'open']);

    // Restoring brings back the complete original set (opens, adds and closes).
    fireEvent.click(screen.getByRole('button', { name: '查看本单结果' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));
    expect(markerPoints().map((point) => point.kind)).toEqual(originalKinds);
    expect(markerPoints().map((point) => point.time)).toEqual(originalTimes);
  });

  it('keeps「显示全部开平仓」selected while hidden, drops other trades and closes, and restores every traded marker afterwards', async () => {
    const clocks = ['09:30', '09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20', '10:25'];
    const full = candlesAt(clocks);
    const fullTimes = timesOf(full);
    const visibleTimes = timesOf(full.filter((candle) => candle.timestamp < msAt('10:00')));
    const activeTrade = makeTrade({
      id: 'bg-1',
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:20:00.000${TZ}`,
      entryPrice: 100,
      exitPrice: 90,
      profit: -10,
      returnRate: -0.1,
      holdingMinutes: 20,
      points: [
        makePoint('open', '10:00', 100),
        makePoint('open', '10:00', 100.5),
        makePoint('open', '10:05', 103),
        makePoint('close', '10:10', 105),
        makePoint('close', '10:20', 90),
      ],
    });
    const otherTrade = makeTrade({
      id: 'bg-2',
      entryTime: `${DATE}T09:50:00.000${TZ}`,
      exitTime: `${DATE}T10:10:00.000${TZ}`,
      entryPrice: 50,
      exitPrice: 40,
      profit: -10,
      returnRate: -0.2,
      holdingMinutes: 20,
    });
    const fetchMock = makeFetch({
      trades: [activeTrade, otherTrade],
      allTrades: [activeTrade, otherTrade],
      candles: ({ mode }) => (mode === 'initial' ? full : []),
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));
    // Default (show-all off): only the active trade's own five points.
    expect(markerPoints()).toHaveLength(5);

    fireEvent.click(screen.getByRole('button', { name: '显示全部开平仓' }));
    await waitFor(() => expect(markerPoints()).toHaveLength(7));
    expect(markerPoints().filter((point) => point.tradeId === 'bg-1')).toHaveLength(5);
    expect(markerPoints().filter((point) => point.tradeId === 'bg-2')).toHaveLength(2);
    expect(screen.getByRole('button', { name: '隐藏全部开平仓' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(visibleTimes));
    await waitFor(() => expect(markerPoints()).toHaveLength(2));
    // R3: even with show-all on, hidden mode keeps only the active entry batch.
    for (const point of markerPoints()) {
      expect(point).toMatchObject({ kind: 'open', tradeId: 'bg-1', time: secAt('09:55') });
    }
    expect(markerPoints().some((point) => point.tradeId === 'bg-2')).toBe(false);
    // The show-all toggle stays selected (not auto-flipped by the scissors).
    expect(screen.getByRole('button', { name: '隐藏全部开平仓' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: '显示全部开平仓' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '查看本单结果' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));
    await waitFor(() => expect(markerPoints()).toHaveLength(7));
    expect(markerPoints().filter((point) => point.tradeId === 'bg-1')).toHaveLength(5);
    expect(markerPoints().filter((point) => point.tradeId === 'bg-2')).toHaveLength(2);
    expect(screen.getByRole('button', { name: '隐藏全部开平仓' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('never pages later while hidden, still pages earlier, and re-enables later after restoring', async () => {
    const clocks = ['09:30', '09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20'];
    const full = candlesAt(clocks);
    const earlierCandles = candlesAt(['09:15', '09:20', '09:25']);
    const laterCandles = candlesAt(['10:25', '10:30']);
    const fullTimes = timesOf(full);
    const visibleTimes = timesOf(full.filter((candle) => candle.timestamp < msAt('10:00')));
    const earlierVisibleTimes = timesOf([...earlierCandles, ...full].filter((candle) => candle.timestamp < msAt('10:00')));
    const trade = makeTrade({
      id: 'bg-1',
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:10:00.000${TZ}`,
      holdingMinutes: 10,
    });
    const fetchMock = makeFetch({
      trades: [trade],
      candles: ({ mode }) => {
        if (mode === 'initial') return full;
        if (mode === 'earlier') return earlierCandles;
        if (mode === 'later') return laterCandles;
        return [];
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));

    fireEvent.click(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(visibleTimes));
    await tick(); // let the toggle's suppress-auto-load timer expire
    expect(modeUrls(fetchMock, 'later')).toHaveLength(0);

    // R6: right-edge drag frames (tiny barsAfter, visible range at the right edge)
    // must not fire mode=later while the real series never grows past the cutoff.
    chartMocks.getVisibleRange.mockReturnValue({ from: secAt('09:50'), to: secAt('10:15') });
    chartMocks.barsInLogicalRange.mockReturnValue({ barsBefore: 100, barsAfter: 5 });
    const handler = logicalRangeHandler();
    handler({ from: 0, to: 160 });
    handler({ from: 1, to: 161 });
    handler({ from: 2, to: 162 });
    await tick(60);
    expect(modeUrls(fetchMock, 'later')).toHaveLength(0);

    // R6: paging earlier still works while hidden and the cutoff / timeline stay intact.
    chartMocks.getVisibleRange.mockReturnValue({ from: secAt('09:20'), to: secAt('09:50') });
    chartMocks.barsInLogicalRange.mockReturnValue({ barsBefore: 5, barsAfter: 100 });
    handler({ from: -20, to: 140 }); // differs from the toggle-restored logical range {0,160}
    await waitFor(() => expect(modeUrls(fetchMock, 'earlier')).toHaveLength(1));
    await waitFor(() => expect(lastRealTimes()).toEqual(earlierVisibleTimes));
    expect(lastRealTimes()).not.toContain(secAt('10:00'));
    expect(timelineBetween('09:15', '10:20')).toEqual(timesOf([...earlierCandles, ...full]));
    expect(modeUrls(fetchMock, 'later')).toHaveLength(0);
    expect(screen.getByRole('button', { name: '查看本单结果' })).toHaveAttribute('aria-pressed', 'true');
    await tick();

    // R6: after restoring, right-edge paging works again.
    fireEvent.click(screen.getByRole('button', { name: '查看本单结果' }));
    const loadedFullTimes = timesOf([...earlierCandles, ...full]);
    await waitFor(() => expect(lastRealTimes()).toEqual(loadedFullTimes));
    await tick();
    chartMocks.getVisibleRange.mockReturnValue({ from: secAt('10:05'), to: secAt('10:20') });
    chartMocks.barsInLogicalRange.mockReturnValue({ barsBefore: 100, barsAfter: 5 });
    handler({ from: 3, to: 163 });
    await waitFor(() => expect(modeUrls(fetchMock, 'later')).toHaveLength(1));
    await waitFor(
      () => expect(lastRealTimes()).toEqual(timesOf([...earlierCandles, ...full, ...laterCandles])),
      { timeout: 3000 },
    );
  });

  it('does not leak a later page that was already in flight when the view is hidden', async () => {
    const clocks = ['09:30', '09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20'];
    const full = candlesAt(clocks);
    const laterCandles = candlesAt(['10:25', '10:30']);
    const fullTimes = timesOf(full);
    const visibleTimes = timesOf(full.filter((candle) => candle.timestamp < msAt('10:00')));
    const trade = makeTrade({
      id: 'bg-1',
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:10:00.000${TZ}`,
      holdingMinutes: 10,
    });
    const baseFetch = makeFetch({
      trades: [trade],
      candles: ({ mode }) => {
        if (mode === 'initial') return full;
        if (mode === 'later') return laterCandles;
        return [];
      },
    });
    const laterResponse = deferred<Response>();
    const fetchMock = vi.fn((url: string, init?: unknown) => {
      const parsed = new URL(url, 'http://local');
      if (parsed.pathname === '/api/candles' && parsed.searchParams.get('mode') === 'later') return laterResponse.promise;
      return baseFetch(url, init as { method?: string; body?: string });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));

    // Start a later page while the normal result view is on; hold its response.
    chartMocks.getVisibleRange.mockReturnValue({ from: secAt('10:00'), to: secAt('10:20') });
    chartMocks.barsInLogicalRange.mockReturnValue({ barsBefore: 100, barsAfter: 5 });
    const handler = logicalRangeHandler();
    handler({ from: 0, to: 160 });
    await waitFor(() => expect(modeUrls(fetchMock, 'later')).toHaveLength(1));

    // Hide while the later request is still unresolved.
    fireEvent.click(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(visibleTimes));
    expect(screen.getByRole('button', { name: '查看本单结果' })).toHaveAttribute('aria-pressed', 'true');

    // A fresh right-edge attempt while hidden must not open a second later request.
    chartMocks.getVisibleRange.mockReturnValue({ from: secAt('10:05'), to: secAt('10:20') });
    handler({ from: 1, to: 161 });
    await tick(30);
    expect(modeUrls(fetchMock, 'later')).toHaveLength(1);

    // The in-flight page lands after the toggle; the 250ms delayed render must
    // still apply the cutoff (no future OHLC back on the series).
    laterResponse.resolve(new Response(JSON.stringify({ candles: laterCandles })));
    await tick(450);
    expect(lastRealTimes()).toEqual(visibleTimes);
    // The late candles were absorbed into the loaded window and stay whitespace while hidden.
    expect(timelineBetween('09:30', '10:30')).toEqual(timesOf([...full, ...laterCandles]));
    expect(screen.getByRole('button', { name: '查看本单结果' })).toHaveAttribute('aria-pressed', 'true');

    // Restoring reveals the now-loaded later page.
    fireEvent.click(screen.getByRole('button', { name: '查看本单结果' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(timesOf([...full, ...laterCandles])));
  });

  it('keeps the hidden view across a same-trade timeframe switch and resets it when another trade is selected', async () => {
    const btc5 = candlesAt(['09:30', '09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20']);
    const btc15 = candlesAt(['09:00', '09:15', '09:30', '09:45', '10:00', '10:15', '10:30'], { timeframe: '15m' });
    const eth5 = candlesAt(['09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15'], { instrument: 'ETH-USDT-SWAP' });
    const btc5Visible = btc5.filter((candle) => candle.timestamp < msAt('10:00'));
    const btc15Visible = btc15.filter((candle) => candle.timestamp < msAt('10:00'));
    const btcTrade = makeTrade({
      id: 'bg-1',
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:10:00.000${TZ}`,
      holdingMinutes: 10,
    });
    const ethTrade = makeTrade({
      id: 'bg-2',
      instrument: 'ETH-USDT-SWAP',
      entryTime: `${DATE}T09:50:00.000${TZ}`,
      exitTime: `${DATE}T10:05:00.000${TZ}`,
      holdingMinutes: 15,
    });
    const fetchMock = makeFetch({
      trades: [btcTrade, ethTrade],
      candles: ({ timeframe, instrument }) => {
        if (instrument === 'ETH-USDT-SWAP') return eth5;
        return timeframe === '15m' ? btc15 : btc5;
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await waitFor(() => expect(lastRealTimes()).toEqual(timesOf(btc5)));

    fireEvent.click(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(timesOf(btc5Visible)));
    expect(screen.getByRole('button', { name: '查看本单结果' })).toHaveAttribute('aria-pressed', 'true');

    // Same trade, new timeframe: hidden stays on and is recomputed for 15m
    // (10:00 15m candle opens at the entry instant -> last visible is 09:45).
    fireEvent.click(screen.getByRole('button', { name: '15m' }));
    expect(screen.getByRole('button', { name: '查看本单结果' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(modeUrls(fetchMock, 'initial').some((url) => (
      url.searchParams.get('timeframe') === '15m' && url.searchParams.get('entryTime') === btcTrade.entryTime
    ))).toBe(true));
    await waitFor(() => expect(lastRealTimes()).toEqual(timesOf(btc15Visible)));
    expect(lastRealTimes()).not.toContain(secAt('10:00'));
    expect(screen.getByRole('button', { name: '查看本单结果' })).toHaveAttribute('aria-pressed', 'true');

    // Back to 5m: still hidden, recomputed against the 5m window.
    fireEvent.click(screen.getByRole('button', { name: '5m' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(timesOf(btc5Visible)));
    expect(screen.getByRole('button', { name: '查看本单结果' })).toHaveAttribute('aria-pressed', 'true');

    // Another trade: the scissors resets to off and its whole window renders.
    fireEvent.click(tradeRowButtons()[1]);
    expect(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('button', { name: '查看本单结果' })).not.toBeInTheDocument();
    await waitFor(() => expect(lastRealTimes()).toEqual(timesOf(eth5)));
    expect(tradeRowButtons()[1].closest('.trade-row')?.className).toContain('active');
    expect(modeUrls(fetchMock, 'initial').some((url) => url.searchParams.get('instrument') === 'ETH-USDT-SWAP')).toBe(true);
  });
});

type SourceCase = {
  label: string;
  trade: ReviewedTrade;
  clocks: string[];
  /** Last clock that must remain a real candle while hidden. */
  visibleEndClock: string;
  source: ChartCandleSource;
};

const SOURCE_CASES: SourceCase[] = [
  {
    label: '浪浪 OKX workbook',
    // 开 10:00，平 10:02：平仓与开仓落在同一根 5m K 线里，隐藏态必须连它一起藏掉。
    trade: makeTrade({
      id: 'a'.repeat(64),
      instrument: 'BTC-USDT-SWAP',
      sourceNote: '多次卖出',
      candleSource: 'okx',
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:02:00.000${TZ}`,
      holdingMinutes: 2,
    }),
    clocks: ['09:30', '09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20'],
    visibleEndClock: '09:55',
    source: 'okx',
  },
  {
    label: '个人 Bitget position',
    trade: makeTrade({
      id: 'bg-1',
      entryTime: `${DATE}T10:00:00.000${TZ}`,
      exitTime: `${DATE}T10:15:00.000${TZ}`,
      holdingMinutes: 15,
    }),
    clocks: ['09:30', '09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20'],
    visibleEndClock: '09:55',
    source: 'bitget',
  },
  {
    label: '币coin Binance-only subscription',
    // 币coin 单 entryTime === exitTime === 动作时刻：10:10:38 的 10:10 那根已开档，保留；
    // 同一时点的开/平标记里，隐藏态只留开仓点。
    trade: makeTrade({
      id: 'bc-binance',
      instrument: '1000PEPEUSDT',
      direction: '空',
      sourceNote: 'bcoin:Bit害害/Binance-3',
      candleSource: 'binance-only',
      entryTime: `${DATE}T10:10:38.000${TZ}`,
      exitTime: `${DATE}T10:10:38.000${TZ}`,
      holdingMinutes: 0,
    }),
    clocks: ['09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20', '10:25'],
    visibleEndClock: '10:10',
    source: 'binance-only',
  },
];

describe('Trade Review hide-after-entry across all three trade sources', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    chartMocks.barsInLogicalRange.mockReset();
    chartMocks.barsInLogicalRange.mockReturnValue({ barsBefore: 100, barsAfter: 100 });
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
    vi.unstubAllGlobals();
  });

  it.each(SOURCE_CASES)('hides post-entry candles and non-entry markers for $label', async (testCase) => {
    const full = candlesAt(testCase.clocks, { instrument: testCase.trade.instrument });
    const fullTimes = timesOf(full);
    const entryMs = Date.parse(testCase.trade.entryTime);
    const visible = full.filter((candle) => candle.timestamp < entryMs);
    const visibleTimes = timesOf(visible);
    expect(visible[visible.length - 1].timestamp).toBe(msAt(testCase.visibleEndClock));
    const fetchMock = makeFetch({ trades: [testCase.trade], candles: ({ mode }) => (mode === 'initial' ? full : []) });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));
    const initial = modeUrls(fetchMock, 'initial');
    expect(initial).toHaveLength(1);
    expect(initial[0].searchParams.get('source')).toBe(testCase.source);
    expect(initial[0].searchParams.get('entryTime')).toBe(testCase.trade.entryTime);
    // The normal view draws the entry + exit pair, both anchored inside the entry candle for bcoin/xlsx.
    expect(markerPoints().map((point) => point.kind)).toEqual(['open', 'close']);
    const timelineBeforeToggle = lastTimelineTimes();

    fireEvent.click(screen.getByRole('button', { name: '隐藏开仓点后的 K 线' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(visibleTimes));
    // R2: every remaining real candle opened strictly before the entry instant.
    expect(lastRealTimes().every((time) => time * 1000 < entryMs)).toBe(true);
    expect(lastRealTimes()).toContain(secAt(testCase.visibleEndClock));
    // R4: same full timeline; the hidden suffix survives only as whitespace.
    expect(lastTimelineTimes()).toEqual(timelineBeforeToggle);
    // R3: only this trade's opening marker, anchored on the last visible candle.
    const points = markerPoints();
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      kind: 'open',
      tradeId: testCase.trade.id,
      direction: testCase.trade.direction,
      time: secAt(testCase.visibleEndClock),
      timeMs: entryMs,
      price: testCase.trade.entryPrice,
    });

    fireEvent.click(screen.getByRole('button', { name: '查看本单结果' }));
    await waitFor(() => expect(lastRealTimes()).toEqual(fullTimes));
    expect(markerPoints().map((point) => point.kind)).toEqual(['open', 'close']);
  });
});
