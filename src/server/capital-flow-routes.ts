import type { ViteDevServer } from 'vite';
import type { CapitalFlowResult } from '../domain/capital-flow';
import { send } from './route-support';

export type CapitalFlowRoutesDependencies = {
  /** Injectable for route tests; production uses CapitalFlowService. */
  getFlow: (anchor: number) => Promise<CapitalFlowResult>;
};

/**
 * 资金面 (Capital Flow) for one trade-review entry anchor.
 *
 * The anchor is required: it is the trade's entry time, so historical reviews
 * read the stablecoin supply as of the last complete UTC day at/before entry.
 * The route is deliberately side-effect free: no snapshot is persisted.
 */
export function registerCapitalFlowRoutes(server: ViteDevServer, deps: CapitalFlowRoutesDependencies): void {
  server.middlewares.use('/api/capital-flow', async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    const url = new URL(req.url ?? '', 'http://local');
    const rawAnchor = url.searchParams.get('anchor');
    const anchor = rawAnchor === null || rawAnchor.trim() === '' ? NaN : Number(rawAnchor);
    if (!Number.isFinite(anchor) || anchor <= 0) {
      return send(res, 400, { error: 'anchor is required' });
    }
    try {
      const result = await deps.getFlow(anchor);
      send(res, 200, result);
    } catch (error) {
      send(res, 502, { error: error instanceof Error ? error.message : '资金面计算失败' });
    }
  });
}
