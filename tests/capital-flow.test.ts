import { describe, expect, it } from 'vitest';
import {
  DAY_MS,
  buildCapitalFlow,
  classifyCapitalFlow,
  classifyFearGreed,
  type FearGreedEntry,
  type StablecoinSupplyRow,
} from '../src/domain/capital-flow';

function datesFrom(start: string, count: number): string[] {
  const startMs = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length: count }, (_, index) => new Date(startMs + index * DAY_MS).toISOString().slice(0, 10));
}

function rows(start: string, totalsUsd: number[]): StablecoinSupplyRow[] {
  return datesFrom(start, totalsUsd.length).map((date, index) => ({ date, totalUsd: totalsUsd[index]! }));
}

function fng(date: string, value: number, classification: string): FearGreedEntry {
  return { date, value, classification };
}

describe('capital flow classification', () => {
  it('separates direction from level using 7D and 30D signs', () => {
    expect(classifyCapitalFlow(0.5, 1.0)).toBe('hot');
    expect(classifyCapitalFlow(-0.5, -1.0)).toBe('cold');
    expect(classifyCapitalFlow(-0.5, 1.0)).toBe('cooling');
    expect(classifyCapitalFlow(0.5, -1.0)).toBe('warming');
  });

  it('treats near-zero windows as flat instead of a reversal', () => {
    expect(classifyCapitalFlow(0.01, 0.02)).toBe('neutral');
    expect(classifyCapitalFlow(-0.04, 1.0)).toBe('hot');
    expect(classifyCapitalFlow(0.04, -1.0)).toBe('cold');
    expect(classifyCapitalFlow(0.5, null)).toBe('neutral');
  });

  it('marks only F&G values at or beyond 25 / 75 as extreme', () => {
    expect(classifyFearGreed(25)).toBe('fear');
    expect(classifyFearGreed(24)).toBe('fear');
    expect(classifyFearGreed(75)).toBe('greed');
    expect(classifyFearGreed(79)).toBe('greed');
    expect(classifyFearGreed(26)).toBeNull();
    expect(classifyFearGreed(74)).toBeNull();
  });
});

describe('buildCapitalFlow', () => {
  // 2024-05-13 → 2024-06-12. 30D ago = index 0 (5/13), 7D ago = index 23 (6/5).
  const totals = Array.from({ length: 31 }, (_, index) => {
    if (index === 0) return 109.19e9;
    if (index <= 22) return 109.5e9;
    if (index <= 29) return 110.44e9;
    return 110e9;
  });
  const usdt = rows('2024-05-13', totals);
  const usdc = rows('2024-05-13', totals.map((total) => total / 2));
  const fearGreed = [
    fng('2024-06-11', 70, 'Greed'),
    fng('2024-06-12', 72, 'Greed'),
    fng('2024-06-13', 80, 'Extreme Greed'),
  ];

  it('aligns to the entry date, computes 1D/7D/30D, and never reads a future F&G row', () => {
    const result = buildCapitalFlow({
      anchor: Date.parse('2024-06-12T21:38:00.000+08:00'),
      usdt,
      usdc,
      fearGreed,
    });

    expect(result.asOf).toBe('2024-06-12');
    expect(result.tier).toBe('cooling');
    expect(result.stats.weekNetUsd).toBeCloseTo(-0.66e9, 6);
    expect(result.stats.monthNetUsd).toBeCloseTo(1.215e9, 6);
    expect(result.stats.dayNetUsd).toBeCloseTo(-0.66e9, 6);
    expect(result.stats.weekNetPct).toBeCloseTo((-0.44 / 110.44) * 100, 8);
    expect(result.stats.monthNetPct).toBeCloseTo((0.81 / 109.19) * 100, 8);
    expect(result.stats.totalSupplyUsd).toBeCloseTo(totals[30]! * 1.5, 6);
    expect(result.history).toHaveLength(30);
    expect(result.history[0]!.date).toBe('2024-05-14');
    expect(result.history.at(-1)!.date).toBe('2024-06-12');
    expect(result.fearGreed).toMatchObject({ date: '2024-06-12', value: 72, classification: 'Greed', extreme: false });
  });

  it('uses the previous completed UTC day for an entry before 08:00 Beijing', () => {
    const result = buildCapitalFlow({
      anchor: Date.parse('2024-06-12T00:15:00.000+08:00'),
      usdt,
      usdc,
      fearGreed,
    });

    expect(result.asOf).toBe('2024-06-11');
    expect(result.stats.weekNetUsd).toBeCloseTo(1.41e9, 6);
    // 2024-06-11 is only 29 days after index 0, so the 30D window is not yet available.
    expect(result.stats.monthNetUsd).toBeNull();
    expect(result.tier).toBe('neutral');
    expect(result.fearGreed?.date).toBe('2024-06-11');
    expect(result.fearGreed?.value).toBe(70);
  });

  it('marks an extreme F&G reading at the data day', () => {
    const aprilTotals = Array.from({ length: 31 }, (_, index) => (180 + index) * 1e9);
    const result = buildCapitalFlow({
      anchor: Date.parse('2024-04-01T13:40:00.000+08:00'),
      usdt: rows('2024-03-02', aprilTotals),
      usdc: rows('2024-03-02', aprilTotals.map((total) => total / 3)),
      fearGreed: [fng('2024-04-01', 79, 'Extreme Greed')],
    });

    expect(result.asOf).toBe('2024-04-01');
    expect(result.fearGreed).toMatchObject({ extreme: true, extremeKind: 'greed', value: 79 });
  });

  it('rejects an anchor without enough stablecoin history', () => {
    expect(() => buildCapitalFlow({
      anchor: Date.parse('2022-05-24T00:00:00.000+08:00'),
      usdt: rows('2024-05-13', totals),
      usdc: rows('2024-05-13', totals.map((total) => total / 2)),
    })).toThrow('稳定币历史数据不足');
  });
});
