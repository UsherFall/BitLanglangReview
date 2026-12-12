import { describe, expect, it } from 'vitest';
import type { Candlestick } from '../src/domain/candlestick';
import type { HeatRow } from '../src/domain/market-heat';
import {
  buildVisualAnalysisObservationPool,
  isCompleteVisualAnalysisCandle,
  isValidVisualAnalysisBars,
  selectVisualAnalysisHeatRows,
  summarizeVisualAnalysisRunStatus,
  visualChartMetadata,
  VISUAL_CHART_RENDERER_VERSION,
  type VisualAnalysisItemStatus,
  type VisualChartRenderInput,
} from '../src/domain/visual-analysis';
import { visualBaselineMappings } from '../src/server/visual-analysis-config';

const ANCHOR = Date.UTC(2026, 0, 1, 10, 5);

function heatRow(instrument: string, activityScore = 1): HeatRow {
  return {
    instrument,
    changePct: 2,
    windowQuoteVolume: 1_000_000,
    activityScore,
    isReviewCoin: false,
  };
}

function statuses(...values: VisualAnalysisItemStatus[]) {
  return values.map((status) => ({ status }));
}

describe('visual-analysis domain bars and completed Candlesticks', () => {
  it.each([1, 17, 77, 333, 500])('accepts arbitrary integer bars %i', (bars) => {
    expect(isValidVisualAnalysisBars(bars)).toBe(true);
  });

  it.each([0, 501, 30.5, Number.NaN, Number.POSITIVE_INFINITY, '17', null])('rejects unsafe/non-integer bars %s', (bars) => {
    expect(isValidVisualAnalysisBars(bars)).toBe(false);
  });

  it('requires open < anchor AND open + timeframeMs <= anchor', () => {
    const open = Date.UTC(2026, 0, 1, 10, 0);
    expect(isCompleteVisualAnalysisCandle(open, '15m', open + 5 * 60_000)).toBe(false);
    expect(isCompleteVisualAnalysisCandle(open, '15m', open + 15 * 60_000)).toBe(true);
    expect(isCompleteVisualAnalysisCandle(open, '15m', open)).toBe(false);
  });
});

describe('visual-analysis heat selection and observation pool', () => {
  it('defaults to five heat rows', () => {
    const rows = Array.from({ length: 8 }, (_, index) => heatRow(`COIN${index}USDT`, index));
    expect(selectVisualAnalysisHeatRows(rows)).toHaveLength(5);
  });

  it.each([5, 10, 20] as const)('selects exactly the first %i rows from the supplied filtered/sorted snapshot', (limit) => {
    const rows = Array.from({ length: 25 }, (_, index) => heatRow(`COIN${index}USDT`, index));
    const selected = selectVisualAnalysisHeatRows(rows, limit);
    expect(selected.map((row) => row.instrument)).toEqual(rows.slice(0, limit).map((row) => row.instrument));
    expect(selected).not.toBe(rows);
    expect(selected[0]).not.toBe(rows[0]);
  });

  it('preserves caller filter/sort order and has no showAll/display-count input', () => {
    const filteredSorted = [heatRow('CUSDT'), heatRow('AUSDT'), heatRow('BUSDT'), heatRow('DUSDT'), heatRow('EUSDT'), heatRow('FUSDT')];
    const collapsedDisplay = selectVisualAnalysisHeatRows(filteredSorted, 5);
    const expandedDisplay = selectVisualAnalysisHeatRows(filteredSorted, 5);
    expect(collapsedDisplay.map((row) => row.instrument)).toEqual(['CUSDT', 'AUSDT', 'BUSDT', 'DUSDT', 'EUSDT']);
    expect(expandedDisplay).toEqual(collapsedDisplay);
  });

  it('merges same-source BTC by canonical instrument and retains heat + baseline origins', () => {
    const pool = buildVisualAnalysisObservationPool({
      source: 'bitget',
      anchor: ANCHOR,
      heatLimit: 5,
      heatRows: [heatRow('BTCUSDT'), heatRow('ETHUSDT')],
      baselineMappings: visualBaselineMappings('bitget'),
    });

    expect(pool).toHaveLength(4); // BTC + ETH + gold + nasdaq
    expect(pool[0]).toMatchObject({
      instrument: 'BTCUSDT',
      asset: 'bitcoin',
      origins: ['heat', 'baseline'],
      status: 'pending',
    });
    expect(pool[0].heatRow?.activityScore).toBe(1);
    expect(pool.map((item) => item.instrument)).toEqual(['BTCUSDT', 'ETHUSDT', 'XAUUSDT', 'NDX100USDT']);
  });

  it('allows an empty heat result and still attempts all three baseline assets', () => {
    const pool = buildVisualAnalysisObservationPool({
      source: 'okx',
      anchor: ANCHOR,
      heatLimit: 5,
      heatRows: [],
      baselineMappings: visualBaselineMappings('okx'),
    });
    expect(pool.map((item) => item.asset)).toEqual(['bitcoin', 'gold', 'nasdaq']);
    expect(pool.map((item) => item.instrument)).toEqual(['BTC-USDT-SWAP', 'XAU-USDT-SWAP', 'US100-USDT-SWAP']);
    expect(pool.every((item) => item.status === 'pending')).toBe(true);
  });

  it('marks an unmapped baseline unavailable without guessing SPX or changing source', () => {
    const pool = buildVisualAnalysisObservationPool({
      source: 'binance',
      anchor: ANCHOR,
      heatLimit: 5,
      heatRows: [],
      baselineMappings: visualBaselineMappings('binance'),
    });
    const nasdaq = pool.find((item) => item.asset === 'nasdaq');
    expect(nasdaq).toMatchObject({ source: 'binance', instrument: null, status: 'unavailable', origins: ['baseline'] });
    expect(nasdaq?.unavailableReason).toContain('binance');
    expect(pool.some((item) => item.instrument === 'SPXUSDT')).toBe(false);
  });

  it('rejects mixed-source heat rows and baseline mappings', () => {
    const base = { source: 'bitget', anchor: ANCHOR, heatLimit: 5 } as const;
    expect(() => buildVisualAnalysisObservationPool({
      ...base,
      heatRows: [{ ...heatRow('BTCUSDT'), source: 'okx' }],
      baselineMappings: visualBaselineMappings('bitget'),
    })).toThrow('Mixed-source heat row');
    expect(() => buildVisualAnalysisObservationPool({
      ...base,
      heatRows: [],
      baselineMappings: visualBaselineMappings('okx'),
    })).toThrow('Mixed-source baseline mapping');
  });

  it('rejects over-limit snapshots rather than silently truncating them', () => {
    expect(() => buildVisualAnalysisObservationPool({
      source: 'bitget',
      anchor: ANCHOR,
      heatLimit: 5,
      heatRows: Array.from({ length: 6 }, (_, index) => heatRow(`COIN${index}USDT`)),
      baselineMappings: [],
    })).toThrow('exceed');
  });
});

describe('visual-analysis run reduction', () => {
  it('keeps queued/running states and reports all-concluded/some-concluded/failed/cancelled', () => {
    expect(summarizeVisualAnalysisRunStatus(statuses('pending', 'unavailable'))).toBe('queued');
    expect(summarizeVisualAnalysisRunStatus(statuses('running', 'completed'))).toBe('running');
    expect(summarizeVisualAnalysisRunStatus(statuses('completed', 'completed'))).toBe('completed');
    expect(summarizeVisualAnalysisRunStatus(statuses('completed', 'failed', 'unavailable'))).toBe('partial');
    expect(summarizeVisualAnalysisRunStatus(statuses('failed', 'unavailable'))).toBe('failed');
    expect(summarizeVisualAnalysisRunStatus([])).toBe('failed');
    expect(summarizeVisualAnalysisRunStatus(statuses('completed', 'cancelled'), true)).toBe('cancelled');
  });
});

describe('visual chart metadata validation', () => {
  const open = Date.UTC(2026, 0, 1, 9, 45);
  const candlestick: Candlestick = {
    instrument: 'BTCUSDT', timeframe: '15m', timestamp: open,
    open: 100, high: 102, low: 99, close: 101, volume: 123,
  };
  const input: VisualChartRenderInput = {
    viewId: 'view-1', source: 'binance', instrument: 'BTCUSDT', timeframe: '15m',
    requestedBars: 17, analysisAnchor: ANCHOR, candles: [candlestick], warning: 'insufficient_history',
  };

  it('derives requested/actual bars and immutable identity metadata', () => {
    expect(visualChartMetadata(input)).toEqual({
      viewId: 'view-1', source: 'binance', instrument: 'BTCUSDT', timeframe: '15m',
      requestedBars: 17, actualBars: 1, analysisAnchor: ANCHOR,
      firstTimestamp: open, lastTimestamp: open,
      warning: 'insufficient_history', rendererVersion: VISUAL_CHART_RENDERER_VERSION,
    });
  });

  it('refuses future/forming Candlesticks and invalid logarithmic prices', () => {
    expect(() => visualChartMetadata({
      ...input,
      candles: [{ ...candlestick, timestamp: Date.UTC(2026, 0, 1, 10, 0) }],
    })).toThrow('incomplete');
    expect(() => visualChartMetadata({ ...input, candles: [{ ...candlestick, close: 0 }] })).toThrow('finite positive');
    expect(() => visualChartMetadata({ ...input, candles: [{ ...candlestick, high: 99 }] })).toThrow('inconsistent OHLC');
  });
});
