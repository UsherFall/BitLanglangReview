import { describe, expect, it } from 'vitest';
import type { Candlestick } from '../src/domain/candlestick';
import type { ReviewedTrade } from '../src/domain/review-queue';
import type { TradePoint } from '../src/domain/trade';
import type { MarkerPoint } from '../src/ui/trade-markers';
import { entryCutoffChartPoints, visibleCandlesBeforeEntry } from '../src/ui/trade-entry-cutoff';

const ENTRY_10_00 = '2024-05-21T10:00:00+08:00';
const ENTRY_10_02 = '2024-05-21T10:02:00+08:00';

const ms = (time: string): number => Date.parse(time);
const seconds = (time: string): number => Date.parse(time) / 1000;

describe('visibleCandlesBeforeEntry', () => {
  it('hides the 5m candle opened at the 10:00 entry and keeps the completed prefix', () => {
    const candles = makeCandles(
      '2024-05-21T09:45:00+08:00',
      '2024-05-21T09:50:00+08:00',
      '2024-05-21T09:55:00+08:00',
      '2024-05-21T10:00:00+08:00',
      '2024-05-21T10:05:00+08:00',
    );

    const visible = visibleCandlesBeforeEntry(candles, ENTRY_10_00);

    expect(visible.map((candle) => candle.timestamp)).toEqual([
      ms('2024-05-21T09:45:00+08:00'),
      ms('2024-05-21T09:50:00+08:00'),
      ms('2024-05-21T09:55:00+08:00'),
    ]);
    // The 10:00 candle opens exactly at entryTime, so it is part of the future.
    expect(visible.some((candle) => candle.timestamp === ms(ENTRY_10_00))).toBe(false);
    expect(visible.at(-1)?.timestamp).toBe(ms('2024-05-21T09:55:00+08:00'));
    // Filtering returns a new list and leaves the loaded candles intact.
    expect(candles).toHaveLength(5);
  });

  it('keeps the 10:00 candle for a 10:02 entry because it opened before the entry', () => {
    const candles = makeCandles(
      '2024-05-21T09:55:00+08:00',
      '2024-05-21T10:00:00+08:00',
      '2024-05-21T10:05:00+08:00',
      '2024-05-21T10:10:00+08:00',
    );

    const visible = visibleCandlesBeforeEntry(candles, ENTRY_10_02);

    expect(visible.map((candle) => candle.timestamp)).toEqual([
      ms('2024-05-21T09:55:00+08:00'),
      ms('2024-05-21T10:00:00+08:00'),
    ]);
    // The 10:00 candle contains the 10:02 fill and stays; 10:05 is future.
    expect(ms('2024-05-21T10:00:00+08:00')).toBeLessThan(ms(ENTRY_10_02));
    expect(visible.at(-1)?.timestamp).toBe(ms('2024-05-21T10:00:00+08:00'));
  });

  it('filters strictly by open time across a data gap without inventing bars', () => {
    const candles = makeCandles(
      '2024-05-21T09:50:00+08:00',
      '2024-05-21T09:55:00+08:00',
      '2024-05-21T10:10:00+08:00',
      '2024-05-21T10:15:00+08:00',
    );
    const expectedPrefix = [
      ms('2024-05-21T09:50:00+08:00'),
      ms('2024-05-21T09:55:00+08:00'),
    ];

    // Entry inside the gap: the missing 10:00/10:05 bars do not reappear and
    // the next loaded bar (10:10) is still in the future.
    const throughGap = visibleCandlesBeforeEntry(candles, '2024-05-21T10:05:00+08:00');
    expect(throughGap.map((candle) => candle.timestamp)).toEqual(expectedPrefix);

    // Entry exactly on the post-gap bar hides that bar too.
    const atPostGapOpen = visibleCandlesBeforeEntry(candles, '2024-05-21T10:10:00+08:00');
    expect(atPostGapOpen.map((candle) => candle.timestamp)).toEqual(expectedPrefix);
  });

  it('compares parsed instants, so an equivalent UTC entry string gives the same cutoff', () => {
    const candles = makeCandles(
      '2024-05-21T09:55:00+08:00',
      '2024-05-21T10:00:00+08:00',
    );

    const local = visibleCandlesBeforeEntry(candles, ENTRY_10_00);
    const utc = visibleCandlesBeforeEntry(candles, '2024-05-21T02:00:00.000Z');

    expect(utc).toEqual(local);
    expect(local.map((candle) => candle.timestamp)).toEqual([ms('2024-05-21T09:55:00+08:00')]);
  });

  it('returns every candle unchanged when the entry time cannot be parsed', () => {
    const candles = makeCandles(
      '2024-05-21T09:55:00+08:00',
      '2024-05-21T10:00:00+08:00',
      '2024-05-21T10:05:00+08:00',
    );

    for (const invalid of ['', 'not-a-timestamp']) {
      expect(visibleCandlesBeforeEntry(candles, invalid)).toEqual(candles);
    }
    expect(candles).toHaveLength(3);
  });

  it('returns an empty list when there are no candles', () => {
    expect(visibleCandlesBeforeEntry([], ENTRY_10_00)).toEqual([]);
    expect(visibleCandlesBeforeEntry([], 'not-a-timestamp')).toEqual([]);
  });
});

describe('entryCutoffChartPoints', () => {
  it('places an on-grid 10:00 opening marker on the last visible 09:55 candle', () => {
    const visible = visibleCandlesBeforeEntry(fiveMinuteMorningCandles(), ENTRY_10_00);
    const opening = makePoint('open', ENTRY_10_00, 3100, { qty: 0.5, fee: 0.21, source: 'market' });
    const laterAdd = makePoint('open', '2024-05-21T10:05:00+08:00', 3150, { qty: 0.25, source: 'limit' });
    const close = makePoint('close', '2024-05-21T10:10:00+08:00', 3200, { qty: 0.75, profit: 12.5, source: 'loss_market' });
    const trade = makeTrade({
      id: 'bg-on-grid',
      entryTime: ENTRY_10_00,
      points: [opening, laterAdd, close],
    });

    const points = entryCutoffChartPoints(trade, '5m', visible);

    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      tradeId: 'bg-on-grid',
      time: seconds('2024-05-21T09:55:00+08:00'),
      timeMs: ms(ENTRY_10_00),
      price: 3100,
      kind: 'open',
      direction: '多',
      muted: false,
    });
    // The opening order's own tooltip detail is kept; later add / close are not.
    expect(points[0].detail).toEqual(opening);
    expect(points[0].detail).not.toEqual(laterAdd);
    expect(points[0].detail).not.toEqual(close);
    expectMarkerFields(points, visible, 'bg-on-grid', ENTRY_10_00);
  });

  it('keeps every opening fill at the exact 10:00 entry instant, as one opening batch', () => {
    const visible = visibleCandlesBeforeEntry(fiveMinuteMorningCandles(), ENTRY_10_00);
    const firstFill = makePoint('open', ENTRY_10_00, 3100, { qty: 0.5, fee: 0.14, source: 'market' });
    const secondFill = makePoint('open', ENTRY_10_00, 3102, { qty: 0.25, fee: 0.21, source: 'limit' });
    const laterAdd = makePoint('open', '2024-05-21T10:05:00+08:00', 3200, { source: 'market' });
    const close = makePoint('close', '2024-05-21T10:10:00+08:00', 3250, { profit: 11.2, source: 'loss_market' });
    // Deliberately out of chronological order: selection must not depend on it.
    const trade = makeTrade({
      id: 'bg-split-entry',
      entryTime: ENTRY_10_00,
      points: [laterAdd, close, secondFill, firstFill],
    });

    const points = entryCutoffChartPoints(trade, '5m', visible);

    expect(points).toHaveLength(2);
    expect(points.map((point) => point.time)).toEqual([
      seconds('2024-05-21T09:55:00+08:00'),
      seconds('2024-05-21T09:55:00+08:00'),
    ]);
    expect(points.map((point) => point.timeMs)).toEqual([ms(ENTRY_10_00), ms(ENTRY_10_00)]);
    expect(points.map((point) => point.price).sort((a, b) => a - b)).toEqual([3100, 3102]);
    // Each retained fill keeps its own detail, and neither the later add nor
    // the close leaks into the pre-entry marker set.
    expect(points.find((point) => point.price === 3100)?.detail).toEqual(firstFill);
    expect(points.find((point) => point.price === 3102)?.detail).toEqual(secondFill);
    expect(points.some((point) => point.detail === laterAdd || point.detail === close)).toBe(false);
    expect(new Set(points.map((point) => point.key)).size).toBe(2);
    expectMarkerFields(points, visible, 'bg-split-entry', ENTRY_10_00);
  });

  it('anchors a 10:02 opening marker to the containing 10:00 candle', () => {
    const visible = visibleCandlesBeforeEntry(fiveMinuteMorningCandles(), ENTRY_10_02);
    const opening = makePoint('open', ENTRY_10_02, 3110, { qty: 0.4, source: 'market' });
    const laterAdd = makePoint('open', '2024-05-21T10:04:00+08:00', 3150, { qty: 0.2, source: 'market' });
    const close = makePoint('close', '2024-05-21T10:09:00+08:00', 3200, { profit: 8.5, source: 'loss_market' });
    const trade = makeTrade({
      id: 'bg-intraday',
      entryTime: ENTRY_10_02,
      points: [laterAdd, close, opening],
    });

    const points = entryCutoffChartPoints(trade, '5m', visible);

    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      tradeId: 'bg-intraday',
      time: seconds('2024-05-21T10:00:00+08:00'),
      timeMs: ms(ENTRY_10_02),
      price: 3110,
      kind: 'open',
      direction: '多',
      muted: false,
    });
    expect(points[0].detail).toEqual(opening);
    expect(points[0].detail).not.toEqual(laterAdd);
    expect(points[0].detail).not.toEqual(close);
    // The 10:00 candle itself is visible for a 10:02 entry, so the marker sits
    // on a loaded candle rather than the hidden 10:00-open slot.
    expect(visible.some((candle) => candle.timestamp === ms('2024-05-21T10:00:00+08:00'))).toBe(true);
    expectMarkerFields(points, visible, 'bg-intraday', ENTRY_10_02);
  });

  it('keeps only the earliest opening order detail when no open matches the entry instant', () => {
    const visible = visibleCandlesBeforeEntry(fiveMinuteMorningCandles(), ENTRY_10_02);
    const earliest = makePoint('open', '2024-05-21T10:00:00+08:00', 3000, { qty: 0.5, fee: 0.1, source: 'limit' });
    const laterAdd = makePoint('open', '2024-05-21T10:07:00+08:00', 3100, { source: 'market' });
    const firstClose = makePoint('close', '2024-05-21T10:10:00+08:00', 3120, { source: 'loss_market', profit: 2.4 });
    const secondClose = makePoint('close', '2024-05-21T10:15:00+08:00', 3080, { source: 'loss_market', profit: -1.2 });
    const sourcePoints = [laterAdd, firstClose, earliest, secondClose];
    const trade = makeTrade({ id: 'bg-earliest', entryTime: ENTRY_10_02, points: sourcePoints });

    const points = entryCutoffChartPoints(trade, '5m', visible);

    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      tradeId: 'bg-earliest',
      // Anchor follows the 10:02 entry (containing 10:00 candle), while timeMs
      // and price come from the earliest opening order at 10:00.
      time: seconds('2024-05-21T10:00:00+08:00'),
      timeMs: ms('2024-05-21T10:00:00+08:00'),
      price: 3000,
      kind: 'open',
      direction: '多',
      muted: false,
    });
    expect(points[0].detail).toEqual(earliest);
    expect(points[0].detail?.source).toBe('limit');
    // Filtering/sorting works on copies: the trade's own point order is intact.
    expect(sourcePoints.map((point) => point.price)).toEqual([3100, 3120, 3000, 3080]);
    expectMarkerFields(points, visible, 'bg-earliest', ENTRY_10_02);
  });

  it('keeps every opening fill at the exact 10:02 entry instant, all on the 10:00 candle', () => {
    const visible = visibleCandlesBeforeEntry(fiveMinuteMorningCandles(), ENTRY_10_02);
    const firstFill = makePoint('open', ENTRY_10_02, 3100, { qty: 0.2, fee: 0.09, source: 'market' });
    const secondFill = makePoint('open', ENTRY_10_02, 3104, { qty: 0.3, fee: 0.11, source: 'limit' });
    const laterAdd = makePoint('open', '2024-05-21T10:06:00+08:00', 3150, { source: 'market' });
    const close = makePoint('close', '2024-05-21T10:12:00+08:00', 3200, { profit: 10, source: 'loss_market' });
    const trade = makeTrade({
      id: 'bg-intraday-split',
      entryTime: ENTRY_10_02,
      points: [laterAdd, secondFill, close, firstFill],
    });

    const points = entryCutoffChartPoints(trade, '5m', visible);

    expect(points).toHaveLength(2);
    expect(points.map((point) => point.time)).toEqual([
      seconds('2024-05-21T10:00:00+08:00'),
      seconds('2024-05-21T10:00:00+08:00'),
    ]);
    expect(points.map((point) => point.timeMs)).toEqual([ms(ENTRY_10_02), ms(ENTRY_10_02)]);
    expect(points.map((point) => point.price).sort((a, b) => a - b)).toEqual([3100, 3104]);
    expect(points.find((point) => point.price === 3100)?.detail).toEqual(firstFill);
    expect(points.find((point) => point.price === 3104)?.detail).toEqual(secondFill);
    expect(points.some((point) => point.detail === laterAdd || point.detail === close)).toBe(false);
    expect(new Set(points.map((point) => point.key)).size).toBe(2);
    expectMarkerFields(points, visible, 'bg-intraday-split', ENTRY_10_02);
  });

  it('keeps the whole earliest-open batch when entryTime trails the first fills by milliseconds', () => {
    const visible = visibleCandlesBeforeEntry(fiveMinuteMorningCandles(), ENTRY_10_02);
    const firstFill = makePoint('open', '2024-05-21T10:02:00.500+08:00', 3100, { qty: 0.2, fee: 0.09, source: 'market' });
    const secondFill = makePoint('open', '2024-05-21T10:02:00.500+08:00', 3104, { qty: 0.3, fee: 0.11, source: 'limit' });
    const laterAdd = makePoint('open', '2024-05-21T10:05:00+08:00', 3150, { source: 'market' });
    const close = makePoint('close', '2024-05-21T10:10:00+08:00', 3200, { profit: 10, source: 'loss_market' });
    const trade = makeTrade({
      id: 'bg-ctime-lag',
      entryTime: ENTRY_10_02,
      points: [laterAdd, secondFill, close, firstFill],
    });

    const points = entryCutoffChartPoints(trade, '5m', visible);

    // No fill is exactly on entryTime: both fills at the earliest open instant
    // (Bitget ctime can trail the first fill by a few ms) form the initial batch.
    expect(points).toHaveLength(2);
    expect(points.map((point) => point.time)).toEqual([
      seconds('2024-05-21T10:00:00+08:00'),
      seconds('2024-05-21T10:00:00+08:00'),
    ]);
    expect(points.map((point) => point.timeMs)).toEqual([
      ms('2024-05-21T10:02:00.500+08:00'),
      ms('2024-05-21T10:02:00.500+08:00'),
    ]);
    expect(points.map((point) => point.price).sort((a, b) => a - b)).toEqual([3100, 3104]);
    expect(points.find((point) => point.price === 3100)?.detail).toEqual(firstFill);
    expect(points.find((point) => point.price === 3104)?.detail).toEqual(secondFill);
    expect(points.some((point) => point.detail === laterAdd || point.detail === close)).toBe(false);
    expect(new Set(points.map((point) => point.key)).size).toBe(2);
    expectMarkerFields(points, visible, 'bg-ctime-lag', ENTRY_10_02);
  });

  it('never returns a close point, even one stamped at the entry instant', () => {
    const visible = visibleCandlesBeforeEntry(fiveMinuteMorningCandles(), ENTRY_10_00);
    const opening = makePoint('open', ENTRY_10_00, 3000, { source: 'market' });
    const closeAtEntry = makePoint('close', ENTRY_10_00, 3010, { profit: 1.5, source: 'loss_market' });
    const laterClose = makePoint('close', '2024-05-21T10:15:00+08:00', 3050, { profit: 5, source: 'loss_market' });
    const trade = makeTrade({
      id: 'bg-scalp',
      entryTime: ENTRY_10_00,
      exitTime: ENTRY_10_00,
      points: [closeAtEntry, laterClose, opening],
    });

    const points = entryCutoffChartPoints(trade, '5m', visible);

    expect(points).toHaveLength(1);
    expect(points[0].kind).toBe('open');
    expect(points[0].detail).toEqual(opening);
    expect(points.some((point) => point.kind === 'close')).toBe(false);
    expectMarkerFields(points, visible, 'bg-scalp', ENTRY_10_00);
  });

  it('synthesises the opening marker from trade.entryPrice when no opening order exists', () => {
    const visible = visibleCandlesBeforeEntry(fiveMinuteMorningCandles(), ENTRY_10_00);
    const closeOnly = [
      makePoint('close', '2024-05-21T10:04:00+08:00', 3300, { profit: 15, source: 'loss_market' }),
    ];

    for (const points of [undefined, [], closeOnly] as Array<TradePoint[] | undefined>) {
      const trade = makeTrade({
        id: 'xlsx-fallback',
        direction: '空',
        entryTime: ENTRY_10_00,
        entryPrice: 3100,
        exitPrice: 3300,
        points,
      });

      const markers = entryCutoffChartPoints(trade, '5m', visible);

      expect(markers).toHaveLength(1);
      expect(markers[0]).toMatchObject({
        tradeId: 'xlsx-fallback',
        time: seconds('2024-05-21T09:55:00+08:00'),
        timeMs: ms(ENTRY_10_00),
        price: 3100,
        kind: 'open',
        direction: '空',
        muted: false,
        detail: null,
      });
      // Neither the exit price nor a close-only points list leaks through.
      expect(markers.some((marker) => marker.price === 3300)).toBe(false);
      expectMarkerFields(markers, visible, 'xlsx-fallback', ENTRY_10_00);
    }
  });

  it('anchors a synthetic marker for an intra-candle entry to the containing candle', () => {
    const visible = visibleCandlesBeforeEntry(fiveMinuteMorningCandles(), ENTRY_10_02);
    const trade = makeTrade({
      id: 'xlsx-intraday',
      entryTime: ENTRY_10_02,
      entryPrice: 3125,
    });

    const markers = entryCutoffChartPoints(trade, '5m', visible);

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      tradeId: 'xlsx-intraday',
      time: seconds('2024-05-21T10:00:00+08:00'),
      timeMs: ms(ENTRY_10_02),
      price: 3125,
      kind: 'open',
      direction: '多',
      muted: false,
      detail: null,
    });
    expect(markers[0].key).toContain('xlsx-intraday');
    expectMarkerFields(markers, visible, 'xlsx-intraday', ENTRY_10_02);
  });

  it('returns no markers for empty visible candles or an invalid entry time', () => {
    const visible = visibleCandlesBeforeEntry(fiveMinuteMorningCandles(), ENTRY_10_00);
    const withPoints = makeTrade({
      id: 'bg-empty',
      entryTime: ENTRY_10_00,
      points: [makePoint('open', ENTRY_10_00, 3100)],
    });
    const withFallback = makeTrade({ id: 'xlsx-empty', entryTime: ENTRY_10_00 });
    const invalidEntry = makeTrade({
      id: 'bad-entry',
      entryTime: 'not-a-timestamp',
      points: [makePoint('open', ENTRY_10_00, 3100)],
    });

    expect(entryCutoffChartPoints(withPoints, '5m', [])).toEqual([]);
    expect(entryCutoffChartPoints(withFallback, '5m', [])).toEqual([]);
    expect(entryCutoffChartPoints(invalidEntry, '5m', visible)).toEqual([]);
    expect(entryCutoffChartPoints(invalidEntry, '5m', [])).toEqual([]);
  });

  it('returns no markers when no visible candle contains the instant before entry', () => {
    const visible = makeCandles(
      '2024-05-21T09:45:00+08:00',
      '2024-05-21T09:50:00+08:00',
    );
    const trade = makeTrade(
      { id: 'before-visible-range', entryTime: '2024-05-21T09:42:00+08:00' },
    );

    expect(entryCutoffChartPoints(trade, '5m', visible)).toEqual([]);
  });

  it('clamps the opening marker to the last visible candle when a 1M lookup misses (31-day March)', () => {
    const visible = [
      makeCandle('2024-01-01T00:00:00+08:00'),
      makeCandle('2024-02-01T00:00:00+08:00'),
      makeCandle('2024-03-01T00:00:00+08:00'),
    ];
    const trade = makeTrade({ id: 'month-boundary', entryTime: '2024-04-01T00:00:00+08:00' });

    const markers = entryCutoffChartPoints(trade, '1M', visible);

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      kind: 'open',
      time: seconds('2024-03-01T00:00:00+08:00'),
      timeMs: ms('2024-04-01T00:00:00+08:00'),
    });
  });

  it('clamps the opening marker across a data hole at the cutoff', () => {
    const visible = makeCandles(
      '2024-05-21T09:50:00+08:00',
      '2024-05-21T09:55:00+08:00',
      // 10:00 is missing from the venue history; entry is 10:05.
    );
    const trade = makeTrade({ id: 'gap-at-cutoff', entryTime: '2024-05-21T10:05:00+08:00' });

    const markers = entryCutoffChartPoints(trade, '5m', visible);

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      kind: 'open',
      time: seconds('2024-05-21T09:55:00+08:00'),
      timeMs: ms('2024-05-21T10:05:00+08:00'),
    });
  });

  it('anchors on a copy of unsorted loaded candles without mutating their order', () => {
    const visible = [
      makeCandle('2024-05-21T10:00:00+08:00'),
      makeCandle('2024-05-21T09:55:00+08:00'),
      makeCandle('2024-05-21T09:50:00+08:00'),
    ];
    const trade = makeTrade({ id: 'unsorted-candles', entryTime: ENTRY_10_00 });

    const markers = entryCutoffChartPoints(trade, '5m', visible);

    expect(markers).toHaveLength(1);
    expect(markers[0].time).toBe(seconds('2024-05-21T09:55:00+08:00'));
    expect(visible.map((candle) => candle.timestamp)).toEqual([
      ms('2024-05-21T10:00:00+08:00'),
      ms('2024-05-21T09:55:00+08:00'),
      ms('2024-05-21T09:50:00+08:00'),
    ]);
  });
});

/** Invariants every pre-entry marker must satisfy. */
function expectMarkerFields(
  points: readonly MarkerPoint[],
  visible: readonly Candlestick[],
  tradeId: string,
  entryTime: string,
): void {
  expect(points.length).toBeGreaterThan(0);
  expect(points.every((point) => point.tradeId === tradeId)).toBe(true);
  expect(points.every((point) => point.key.startsWith(`${tradeId}#`) && point.key.length > tradeId.length + 1)).toBe(true);
  // Keys are stable identities: unique within the marker set.
  expect(new Set(points.map((point) => point.key)).size).toBe(points.length);
  const visibleSeconds = new Set(visible.map((candle) => candle.timestamp / 1000));
  for (const point of points) {
    // Chart time is whole seconds, lands on a loaded visible candle, and is
    // strictly before the entry instant.
    expect(Number.isInteger(point.time)).toBe(true);
    expect(visibleSeconds.has(point.time)).toBe(true);
    expect(point.time * 1000).toBeLessThan(ms(entryTime));
    expect(Number.isFinite(point.timeMs)).toBe(true);
    expect(point.kind).toBe('open');
    expect(point.muted).toBe(false);
  }
}

function fiveMinuteMorningCandles(): Candlestick[] {
  return makeCandles(
    '2024-05-21T09:45:00+08:00',
    '2024-05-21T09:50:00+08:00',
    '2024-05-21T09:55:00+08:00',
    '2024-05-21T10:00:00+08:00',
    '2024-05-21T10:05:00+08:00',
    '2024-05-21T10:10:00+08:00',
    '2024-05-21T10:15:00+08:00',
    '2024-05-21T10:20:00+08:00',
  );
}

function makeCandles(...times: string[]): Candlestick[] {
  return times.map(makeCandle);
}

function makeCandle(time: string): Candlestick {
  return {
    instrument: 'ETH-USDT-SWAP',
    timeframe: '5m',
    timestamp: Date.parse(time),
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volume: 1,
  };
}

function makePoint(kind: 'open' | 'close', time: string, price: number, overrides: Partial<TradePoint> = {}): TradePoint {
  return {
    kind,
    time,
    timeMs: Date.parse(time),
    price,
    qty: 0.0029,
    fee: 0.14,
    profit: null,
    source: 'market',
    leverage: 30,
    ...overrides,
  };
}

function makeTrade(overrides: Partial<ReviewedTrade> = {}): ReviewedTrade {
  return {
    id: 't1',
    sequence: 1,
    instrument: 'ETH-USDT-SWAP',
    direction: '多',
    leverage: 10,
    margin: 100,
    entryPrice: 3000,
    exitPrice: 3500,
    returnRate: 0.1,
    profit: 100,
    turnover: 3000,
    size: 1,
    maxPositionValue: 3000,
    fee: 1.2,
    entryTime: ENTRY_10_00,
    exitTime: '2024-05-21T10:20:00+08:00',
    holdingMinutes: 20,
    amplitude: null,
    sourceNote: '',
    review: null,
    ...overrides,
  };
}
