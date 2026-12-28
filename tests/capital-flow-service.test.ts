import { describe, expect, it, vi } from 'vitest';
import { DAY_MS } from '../src/domain/capital-flow';
import { CAPITAL_FLOW_URLS, CapitalFlowService, type CapitalFlowFetchJson } from '../src/server/capital-flow-service';

const START = '2024-05-13';
const ANCHOR = Date.parse('2024-06-12T21:38:00.000+08:00');

function chartPayload(): unknown[] {
  const startMs = Date.parse(`${START}T00:00:00Z`);
  return Array.from({ length: 31 }, (_, index) => ({
    date: String((startMs + index * DAY_MS) / 1000),
    totalCirculating: { peggedUSD: 100e9 + index * 0.1e9 },
  }));
}

function fngPayload(): unknown {
  return {
    data: [
      { value: '72', value_classification: 'Greed', timestamp: String(Date.parse('2024-06-12T00:00:00Z') / 1000) },
      { value: '70', value_classification: 'Greed', timestamp: String(Date.parse('2024-06-11T00:00:00Z') / 1000) },
    ],
  };
}

function fakeFetch(overrides: { usdt?: unknown; usdc?: unknown; fearGreed?: unknown } = {}): CapitalFlowFetchJson {
  return vi.fn(async (url: string) => {
    if (url === CAPITAL_FLOW_URLS.usdt) return overrides.usdt ?? chartPayload();
    if (url === CAPITAL_FLOW_URLS.usdc) return overrides.usdc ?? chartPayload();
    if (url === CAPITAL_FLOW_URLS.fearGreed) return overrides.fearGreed ?? fngPayload();
    throw new Error(`unexpected URL ${url}`);
  });
}

describe('CapitalFlowService', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');

  it('combines USDT and USDC series with F&G and caches the raw feeds', async () => {
    const fetchJson = vi.fn(fakeFetch());
    const service = new CapitalFlowService(fetchJson, () => now);

    const first = await service.getFlow(ANCHOR);
    expect(first.asOf).toBe('2024-06-12');
    expect(first.stats.usdtSupplyUsd).toBeCloseTo(103e9, 6);
    expect(first.stats.usdcSupplyUsd).toBeCloseTo(103e9, 6);
    expect(first.stats.totalSupplyUsd).toBeCloseTo(206e9, 6);
    expect(first.fearGreed).toMatchObject({ value: 72, classification: 'Greed' });
    expect(fetchJson).toHaveBeenCalledTimes(3);
    expect(new Set(fetchJson.mock.calls.map(([url]) => url))).toEqual(new Set(Object.values(CAPITAL_FLOW_URLS)));

    const second = await service.getFlow(ANCHOR);
    expect(second).toEqual(first);
    expect(fetchJson).toHaveBeenCalledTimes(3);
  });

  it('refetches after the cache TTL expires', async () => {
    let clock = now;
    const fetchJson = vi.fn(fakeFetch());
    const service = new CapitalFlowService(fetchJson, () => clock);

    await service.getFlow(ANCHOR);
    clock += 31 * 60 * 1000;
    await service.getFlow(ANCHOR);

    expect(fetchJson).toHaveBeenCalledTimes(6);
  });

  it('keeps the stablecoin reading when F&G fails and backs off before retrying it', async () => {
    const fetchJson = vi.fn(async (url: string) => {
      if (url === CAPITAL_FLOW_URLS.fearGreed) throw new Error('F&G down');
      return fakeFetch()(url);
    });
    const service = new CapitalFlowService(fetchJson, () => now);

    const first = await service.getFlow(ANCHOR);
    expect(first.stats.totalSupplyUsd).toBeGreaterThan(0);
    expect(first.fearGreed).toBeNull();
    expect(first.warnings).toContain('F&G 暂时取不到，不影响资金面主指标');

    const second = await service.getFlow(ANCHOR);
    expect(second.warnings).toContain('F&G 暂时取不到，不影响资金面主指标');
    expect(fetchJson.mock.calls.filter(([url]) => url === CAPITAL_FLOW_URLS.fearGreed)).toHaveLength(1);
  });

  it('fails with a readable message when a stablecoin feed fails or returns malformed data', async () => {
    const failing = new CapitalFlowService(fakeFetch({ usdt: Promise.reject(new Error('offline')) }), () => now);
    await expect(failing.getFlow(ANCHOR)).rejects.toThrow('稳定币数据获取失败');

    const malformed = new CapitalFlowService(fakeFetch({ usdt: [] }), () => now);
    await expect(malformed.getFlow(ANCHOR)).rejects.toThrow('USDT 没有可用数据');
  });
});
