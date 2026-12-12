import { describe, expect, it, vi } from 'vitest';
import type { Candlestick } from '../src/domain/candlestick';
import type { MarketDataSource } from '../src/domain/scan-scope';
import type { VisualCandleWindowRequest, VisualAnalysisTimeframe } from '../src/domain/visual-analysis';
import type { CandleRequest, CandleSource } from '../src/server/market-data';
import { VisualCandleWindowReader } from '../src/server/visual-candle-window';

const STEP = 15 * 60_000;
const BASE = Date.UTC(2026, 0, 1, 10, 0);

function candle(
  timestamp: number,
  instrument = 'BTC-USDT-SWAP',
  timeframe: VisualAnalysisTimeframe = '15m',
  close = 100,
): Candlestick {
  return { instrument, timeframe, timestamp, open: close - 1, high: close + 1, low: close - 2, close, volume: 10 };
}

function ascendingSeries(count: number, anchor: number, instrument?: string): Candlestick[] {
  return Array.from({ length: count }, (_, index) => candle(anchor - (count - index) * STEP, instrument));
}

function pagedSource(all: Candlestick[], pageCap = Number.POSITIVE_INFINITY) {
  const getCandlesticks = vi.fn(async (request: CandleRequest) => {
    const eligible = all
      .filter((row) => row.timestamp < request.anchor)
      .sort((a, b) => a.timestamp - b.timestamp);
    return eligible.slice(-Math.min(request.limit, pageCap)).map((row) => ({ ...row }));
  });
  return { getCandlesticks } satisfies CandleSource;
}

function readerFor(source: CandleSource) {
  return new VisualCandleWindowReader({ okx: source, binance: source, bitget: source });
}

function request(overrides: Partial<VisualCandleWindowRequest> = {}): VisualCandleWindowRequest {
  return {
    source: 'okx',
    instrument: 'BTC-USDT-SWAP',
    timeframe: '15m',
    bars: 17,
    anchor: BASE + 5 * 60_000,
    ...overrides,
  };
}

describe('VisualCandleWindowReader completed-at-anchor boundary', () => {
  it('excludes the anchor-containing 15m bar at 10:05 and admits it at 10:15', async () => {
    const rows = [
      candle(BASE - 2 * STEP),
      candle(BASE - STEP),
      candle(BASE, 'BTC-USDT-SWAP', '15m', 999),
      candle(BASE + STEP),
    ];
    const source = pagedSource(rows);
    const reader = readerFor(source);

    const intraBar = await reader.read(request({ bars: 3 }));
    expect(intraBar.candles.map((row) => row.timestamp)).toEqual([BASE - 2 * STEP, BASE - STEP]);
    expect(intraBar.actualBars).toBe(2);
    expect(intraBar.warning).toBe('insufficient_history');
    expect(intraBar.candles.some((row) => row.close === 999)).toBe(false);

    const onBoundary = await reader.read(request({ bars: 3, anchor: BASE + STEP }));
    expect(onBoundary.candles.map((row) => row.timestamp)).toEqual([BASE - 2 * STEP, BASE - STEP, BASE]);
    expect(onBoundary.warning).toBeUndefined();
  });

  it('applies the same completed filter to a live anchor and keeps an exactly closed newest bar', async () => {
    const now = BASE + 5 * 60_000;
    const source = pagedSource([candle(BASE - STEP), candle(BASE), candle(BASE + STEP)]);
    const reader = readerFor(source);

    const live = await reader.read(request({ bars: 1, anchor: now }));
    expect(live.lastTimestamp).toBe(BASE - STEP);

    const exactClose = await reader.read(request({ bars: 1, anchor: BASE + STEP }));
    expect(exactClose.lastTimestamp).toBe(BASE);
  });
});

describe('VisualCandleWindowReader arbitrary integer windows and validation', () => {
  it.each([17, 77, 333])('returns the non-preset window %i with <=90-bar source pages', async (bars) => {
    const anchor = BASE + 1_000 * STEP;
    const source = pagedSource(ascendingSeries(700, anchor));
    const reader = readerFor(source);

    const window = await reader.read(request({ bars, anchor }));

    expect(window.actualBars).toBe(bars);
    expect(window.candles).toHaveLength(bars);
    expect(window.lastTimestamp).toBe(anchor - STEP);
    for (const call of source.getCandlesticks.mock.calls) {
      expect(call[0].limit).toBeLessThanOrEqual(90);
      expect(call[0].allowPaging).toBeUndefined();
      expect(call[0].instrument).toBe('BTC-USDT-SWAP');
    }
    expect(source.getCandlesticks.mock.calls.length).toBeGreaterThanOrEqual(Math.ceil(bars / 90));
  });

  it('accepts both resource boundaries 1 and 500', async () => {
    const anchor = BASE + 1_000 * STEP;
    const source = pagedSource(ascendingSeries(700, anchor));
    const reader = readerFor(source);

    expect((await reader.read(request({ bars: 1, anchor }))).actualBars).toBe(1);
    expect((await reader.read(request({ bars: 500, anchor }))).actualBars).toBe(500);
  });

  it.each([0, -1, 501, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects invalid bars %s before any source IO', async (bars) => {
    const source = pagedSource([]);
    await expect(readerFor(source).read(request({ bars }))).rejects.toMatchObject({ code: 'invalid_request' });
    expect(source.getCandlesticks).not.toHaveBeenCalled();
  });

  it('rejects an unsupported timeframe, non-native empty instrument and invalid anchor', async () => {
    const source = pagedSource([]);
    const reader = readerFor(source);
    await expect(reader.read(request({ timeframe: '1m' as VisualAnalysisTimeframe }))).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(reader.read(request({ instrument: ' BTC-USDT-SWAP' }))).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(reader.read(request({ anchor: Number.NaN }))).rejects.toMatchObject({ code: 'invalid_request' });
  });
});

describe('VisualCandleWindowReader exhaustion, duplicates and data holes', () => {
  it('returns the real short listing history with insufficient_history', async () => {
    const anchor = BASE + 100 * STEP;
    const source = pagedSource(ascendingSeries(12, anchor));
    const window = await readerFor(source).read(request({ bars: 77, anchor }));

    expect(window.actualBars).toBe(12);
    expect(window.requestedBars).toBe(77);
    expect(window.warning).toBe('insufficient_history');
    expect(window.firstTimestamp).toBe(anchor - 12 * STEP);
    expect(window.lastTimestamp).toBe(anchor - STEP);
    expect(source.getCandlesticks).toHaveBeenCalledTimes(2);
  });

  it('fails explicitly when no valid Candlestick exists', async () => {
    await expect(readerFor(pagedSource([])).read(request())).rejects.toMatchObject({ code: 'no_data' });
  });

  it('deduplicates overlapping timestamps without changing the requested window length', async () => {
    const anchor = BASE + 100 * STEP;
    const rows = ascendingSeries(30, anchor);
    rows.push({ ...rows[rows.length - 1], close: 123 });
    const window = await readerFor(pagedSource(rows)).read(request({ bars: 17, anchor }));

    expect(window.actualBars).toBe(17);
    expect(new Set(window.candles.map((row) => row.timestamp)).size).toBe(17);
    expect(window.candles[window.candles.length - 1].close).toBe(123);
  });

  it('rejects a repeated page instead of spinning or filling from the future', async () => {
    const anchor = BASE + 100 * STEP;
    const firstPage = ascendingSeries(20, anchor);
    const getCandlesticks = vi.fn(async (_request: CandleRequest) => firstPage.map((row) => ({ ...row })));
    const reader = readerFor({ getCandlesticks });

    await expect(reader.read(request({ bars: 30, anchor }))).rejects.toMatchObject({ code: 'non_advancing_cursor' });
    expect(getCandlesticks).toHaveBeenCalledTimes(2);
  });

  it('rejects a cursor that cannot move strictly into the past', async () => {
    const getCandlesticks = vi.fn(async (input: CandleRequest) => [candle(input.anchor)]);
    await expect(readerFor({ getCandlesticks }).read(request())).rejects.toMatchObject({ code: 'non_advancing_cursor' });
  });

  it('rejects a missing newest completed bar even when older history exists', async () => {
    const anchor = BASE + 100 * STEP;
    const rows = Array.from({ length: 29 }, (_, index) => candle(anchor - (index + 2) * STEP)).reverse();
    await expect(readerFor(pagedSource(rows)).read(request({ bars: 17, anchor }))).rejects.toMatchObject({ code: 'discontinuous_window' });
  });

  it('rejects a hole inside an otherwise full window', async () => {
    const anchor = BASE + 100 * STEP;
    const rows = ascendingSeries(30, anchor).filter((row) => row.timestamp !== anchor - 12 * STEP);
    await expect(readerFor(pagedSource(rows)).read(request({ bars: 17, anchor }))).rejects.toMatchObject({ code: 'discontinuous_window' });
  });

  it('rejects a source that silently changes the native instrument', async () => {
    const anchor = BASE + 100 * STEP;
    const source = pagedSource(ascendingSeries(20, anchor, 'DIFFERENT-USDT-SWAP'));
    await expect(readerFor(source).read(request({ anchor }))).rejects.toMatchObject({ code: 'instrument_mismatch' });
  });
});

describe('VisualCandleWindowReader source-specific paging', () => {
  it.each([
    ['okx', 'BTC-USDT-SWAP'],
    ['binance', 'BTCUSDT'],
  ] as const)('pages %s >90 bars in the Reader and preserves its native instrument', async (sourceId, instrument) => {
    const anchor = BASE + 1_000 * STEP;
    const source = pagedSource(ascendingSeries(400, anchor, instrument));
    const window = await readerFor(source).read(request({ source: sourceId, instrument, bars: 111, anchor }));

    expect(window.actualBars).toBe(111);
    expect(source.getCandlesticks.mock.calls.length).toBeGreaterThan(1);
    for (const [input] of source.getCandlesticks.mock.calls) {
      expect(input.instrument).toBe(instrument);
      expect(input.allowPaging).toBeUndefined();
    }
  });

  it('uses Bitget allowPaging for >90 1D bars in one source call', async () => {
    const sourceId: MarketDataSource = 'bitget';
    const instrument = 'BTCUSDT';
    const day = 24 * 60 * 60_000;
    const anchor = BASE + 500 * day;
    const all = Array.from({ length: 400 }, (_, index) => candle(anchor - (400 - index) * day, instrument, '1D'));
    const getCandlesticks = vi.fn(async (input: CandleRequest) => {
      const eligible = all.filter((row) => row.timestamp < input.anchor);
      const cap = input.allowPaging ? input.limit : 90;
      return eligible.slice(-Math.min(input.limit, cap));
    });
    const window = await readerFor({ getCandlesticks }).read(request({
      source: sourceId,
      instrument,
      timeframe: '1D',
      bars: 333,
      anchor,
    }));

    expect(window.actualBars).toBe(333);
    expect(getCandlesticks).toHaveBeenCalledTimes(1);
    expect(getCandlesticks).toHaveBeenCalledWith(expect.objectContaining({
      instrument,
      timeframe: '1D',
      limit: 334,
      allowPaging: true,
    }));
  });
});
