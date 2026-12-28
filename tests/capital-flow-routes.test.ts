import { describe, expect, it, vi } from 'vitest';
import type { CapitalFlowResult } from '../src/domain/capital-flow';
import { registerCapitalFlowRoutes } from '../src/server/capital-flow-routes';
import { captureRoutes, invokeRoute } from './route-test-utils';

const ANCHOR = Date.parse('2024-06-12T21:38:00.000+08:00');

function sample(anchor: number): CapitalFlowResult {
  return {
    anchor,
    asOf: '2024-06-12',
    asOfMs: Date.parse('2024-06-12T00:00:00Z'),
    tier: 'cooling',
    stats: {
      usdtSupplyUsd: 169.4e9,
      usdcSupplyUsd: 69.3e9,
      totalSupplyUsd: 238.7e9,
      dayNetUsd: 0.03e9,
      weekNetUsd: -0.44e9,
      monthNetUsd: 0.81e9,
      dayNetPct: 0.02,
      weekNetPct: -0.31,
      monthNetPct: 0.56,
    },
    history: [],
    fearGreed: null,
    warnings: [],
  };
}

describe('capital-flow routes', () => {
  it('registers /api/capital-flow and passes the numeric anchor to the service', async () => {
    const getFlow = vi.fn(async (anchor: number) => sample(anchor));
    const { handlers, order } = captureRoutes((server) => registerCapitalFlowRoutes(server, { getFlow }));
    expect(order).toEqual(['/api/capital-flow']);

    const response = await invokeRoute(handlers.get('/api/capital-flow')!, {
      url: `/api/capital-flow?anchor=${ANCHOR}`,
    });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(getFlow).toHaveBeenCalledWith(ANCHOR);
    expect(response.json).toMatchObject({ anchor: ANCHOR, tier: 'cooling' });
  });

  it('rejects missing, non-numeric and non-positive anchors', async () => {
    const getFlow = vi.fn(async (anchor: number) => sample(anchor));
    const { handlers } = captureRoutes((server) => registerCapitalFlowRoutes(server, { getFlow }));
    const handler = handlers.get('/api/capital-flow')!;

    for (const url of ['/api/capital-flow', '/api/capital-flow?anchor=', '/api/capital-flow?anchor=nope', '/api/capital-flow?anchor=0', '/api/capital-flow?anchor=-1']) {
      const response = await invokeRoute(handler, { url });
      expect(response.status).toBe(400);
      expect(response.json).toEqual({ error: 'anchor is required' });
    }
    expect(getFlow).not.toHaveBeenCalled();
  });

  it('rejects non-GET methods and exposes service errors as 502', async () => {
    const getFlow = vi.fn(async (anchor: number) => {
      throw new Error('稳定币数据获取失败：offline');
    });
    const { handlers } = captureRoutes((server) => registerCapitalFlowRoutes(server, { getFlow }));
    const handler = handlers.get('/api/capital-flow')!;

    const method = await invokeRoute(handler, { method: 'POST', url: `/api/capital-flow?anchor=${ANCHOR}` });
    expect(method.status).toBe(405);

    const failed = await invokeRoute(handler, { url: `/api/capital-flow?anchor=${ANCHOR}` });
    expect(failed.status).toBe(502);
    expect(failed.json).toEqual({ error: '稳定币数据获取失败：offline' });
  });
});
