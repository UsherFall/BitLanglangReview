import { describe, expect, it } from 'vitest';
import type { IChartApi } from 'lightweight-charts';
import type { Candlestick } from '../src/domain/candlestick';
import { brushPath, timeForBrushCoordinate, type BrushCoordinateContext, type BrushScreenPoint } from '../src/ui/chart-brush';
import { coordinateForTime } from '../src/ui/chart-drawing';

const BASE = 1716256800;

function candle(time: number): Candlestick {
  return { instrument: 'BTC-USDT-SWAP', timeframe: '5m', timestamp: time * 1000, open: 99, high: 101, low: 98, close: 100, volume: 10 };
}

function context(times: number[] = [BASE, BASE + 300], coordinates?: (number | null)[], barSpacing = 6): BrushCoordinateContext {
  const xs = coordinates ?? times.map((_, index) => 100 + index * 6);
  const coordinatesByTime = new Map(times.map((time, index) => [time, xs[index]!]));
  const chart = {
    timeScale: () => ({
      timeToCoordinate: (time: number) => coordinatesByTime.get(time) ?? null,
      options: () => ({ barSpacing }),
    }),
  } as unknown as IChartApi;
  return { chart, timeframe: '5m', candles: times.map(candle) };
}

function point(x: number, y: number): BrushScreenPoint {
  return { x, y };
}

function coordinatePairs(path: string): number[][] {
  return [...path.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((match) => [Number(match[1]), Number(match[2])]);
}

describe('chart brush continuous coordinates', () => {
  it('keeps distinct sub-bar times and round-trips their x coordinates', () => {
    const ctx = context();
    const times = [101, 103, 105].map((x) => timeForBrushCoordinate(x, ctx));

    expect(times).toEqual([BASE + 50, BASE + 150, BASE + 250]);
    expect(new Set(times).size).toBe(3);
    for (const [index, time] of times.entries()) {
      expect(coordinateForTime(time!, ctx)).toBeCloseTo([101, 103, 105][index]!, 8);
    }
  });

  it('round-trips exact bars and nominal-grid extrapolation on both sides', () => {
    const ctx = context();
    for (const x of [94, 100, 101.5, 103, 106, 109, 112]) {
      const time = timeForBrushCoordinate(x, ctx);
      expect(time).not.toBeNull();
      expect(coordinateForTime(time!, ctx)).toBeCloseTo(x, 8);
    }
  });

  it('extrapolates from the last on-scale candle when later loaded candles are hidden', () => {
    const ctx = context([BASE, BASE + 300, BASE + 600], [100, 106, null]);
    const time = timeForBrushCoordinate(109, ctx);

    expect(time).toBe(BASE + 450);
    expect(coordinateForTime(time!, ctx)).toBeCloseTo(109, 8);
  });

  it('interpolates across an unequal time gap using actual adjacent coordinates', () => {
    const ctx = context([BASE, BASE + 300, BASE + 900]);
    const time = timeForBrushCoordinate(109, ctx);

    expect(time).toBe(BASE + 600);
    expect(coordinateForTime(time!, ctx)).toBeCloseTo(109, 8);
  });

  it('rejects inputs that cannot produce a finite continuous time', () => {
    expect(timeForBrushCoordinate(101, context([]))).toBeNull();
    expect(timeForBrushCoordinate(Number.NaN, context())).toBeNull();
    expect(timeForBrushCoordinate(112, context([BASE, BASE + 300], undefined, 0))).toBeNull();
    expect(timeForBrushCoordinate(103, context([BASE, BASE + 300], [100, 100]))).toBeNull();
  });
});

describe('chart brush path', () => {
  it('handles empty, one-point, two-point and fully duplicated input', () => {
    expect(brushPath([])).toBe('');
    expect(brushPath([point(10, 20)])).toBe('M 10,20');
    expect(brushPath([point(0, 0), point(10, 10)])).toBe('M 0,0 L 10,10');
    expect(brushPath([point(2, 2), point(2, 2), point(2, 2)])).toBe('M 2,2');
  });

  it('keeps a collinear stroke straight and preserves both endpoints', () => {
    const input = [point(0, 0), point(2, 0), point(4, 0), point(6, 0)];
    const snapshot = structuredClone(input);
    const path = brushPath(input);

    expect(path.startsWith('M 0,0')).toBe(true);
    expect(path.endsWith('L 6,0')).toBe(true);
    expect(coordinatePairs(path).every(([, y]) => Math.abs(y) < 1e-8)).toBe(true);
    expect(input).toEqual(snapshot);
  });

  it('uses mild curves without dropping an intentional turn or inventing invalid numbers', () => {
    const path = brushPath([point(0, 0), point(4, 0.2), point(8, -0.1), point(10, 0), point(10, 10)]);

    expect(path).toContain(' Q ');
    expect(path.startsWith('M 0,0')).toBe(true);
    expect(path.endsWith('L 10,10')).toBe(true);
    expect(path).not.toContain('NaN');
    expect(coordinatePairs(path).some(([x, y]) => x >= 8 && y > 0)).toBe(true);
  });
});
