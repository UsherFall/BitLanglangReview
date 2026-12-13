import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { registerVisualAnalysisRoutes, type VisualAnalysisRoutesDependencies } from '../src/server/visual-analysis-routes';
import { VisualAnalysisServiceError } from '../src/server/visual-analysis-service';
import { VisualAnalysisActiveRunError, VisualAnalysisUnsafeImagePathError } from '../src/server/visual-analysis-store';
import { captureRoutes, invokeRoute } from './route-test-utils';

const anchor = Date.UTC(2026, 5, 15, 12, 5);
const now = anchor + 1000;

function validBody() {
  return {
    source: 'okx', anchor, heatLimit: 5,
    heatRows: [{ instrument: 'BTC-USDT-SWAP', changePct: 1, windowQuoteVolume: 1000, isReviewCoin: false }],
  };
}

function snapshot() {
  return {
    run: { id: 'run-one', status: 'queued', observationPool: [] },
    items: [],
    views: [],
    progress: { total: 0, completed: 0, failed: 0, unavailable: 0, cancelled: 0, pending: 0, running: 0, finished: 0, views: 0, activeItems: [], itemConcurrencyLimit: 5 },
  };
}

function dependencies() {
  const createRun = vi.fn(async () => snapshot());
  const getRunSnapshot = vi.fn(() => snapshot());
  const cancelRun = vi.fn(() => ({ ...snapshot(), run: { ...snapshot().run, status: 'cancelled' } }));
  const readImage = vi.fn(() => null);
  const service = { createRun, getRunSnapshot, cancelRun, readImage } as unknown as VisualAnalysisRoutesDependencies['service'];
  return { service, createRun, getRunSnapshot, cancelRun, readImage };
}

async function invokeImage(handler: Parameters<typeof invokeRoute>[0], url: string, method = 'GET') {
  const req = Readable.from([]) as IncomingMessage;
  req.method = method;
  req.url = url;
  const headers: Record<string, string> = {};
  let body: Buffer | string = Buffer.alloc(0);
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) { headers[name] = value; },
    end(value?: Buffer | string) { body = value ?? ''; },
  } as ServerResponse;
  await handler(req, res);
  return { status: res.statusCode, headers, body, json: typeof body === 'string' && body ? JSON.parse(body) : undefined };
}

describe('registerVisualAnalysisRoutes', () => {
  it('registers only the four business endpoints and creates a frozen, whitelisted request with 202', async () => {
    const deps = dependencies();
    const { handlers, order } = captureRoutes((server) => registerVisualAnalysisRoutes(server, { service: deps.service, now: () => now }));
    expect(order).toEqual([
      '/api/visual-analysis/runs', '/api/visual-analysis/run', '/api/visual-analysis/cancel', '/api/visual-analysis/image',
    ]);
    const response = await invokeRoute(handlers.get('/api/visual-analysis/runs')!, {
      method: 'POST', body: { ...validBody(), apiKey: 'must-not-be-forwarded', heatRows: [{ ...validBody().heatRows[0], secret: 'must-not-be-frozen' }] },
    });

    expect(response.status).toBe(202);
    expect(response.json.runId).toBe('run-one');
    expect(deps.createRun).toHaveBeenCalledWith({
      ...validBody(), heatRows: [{ ...validBody().heatRows[0], source: 'okx' }],
    });
    expect(JSON.stringify(deps.createRun.mock.calls[0])).not.toContain('must-not-be');
  });

  it('rejects invalid source/anchor/limits/rows before calling the service', async () => {
    const deps = dependencies();
    const { handlers } = captureRoutes((server) => registerVisualAnalysisRoutes(server, { service: deps.service, now: () => now }));
    const handler = handlers.get('/api/visual-analysis/runs')!;
    const invalidBodies = [
      { ...validBody(), source: 'coinbase' },
      { ...validBody(), anchor: 0 },
      { ...validBody(), anchor: now + 1 },
      { ...validBody(), heatLimit: 6 },
      { ...validBody(), heatLimit: 5, heatRows: Array.from({ length: 6 }, () => validBody().heatRows[0]) },
      { ...validBody(), heatRows: [{ ...validBody().heatRows[0], instrument: ' ' }] },
      { ...validBody(), heatRows: [{ ...validBody().heatRows[0], source: 'binance' }] },
    ];
    for (const body of invalidBodies) {
      const response = await invokeRoute(handler, { method: 'POST', body });
      expect(response.status).toBe(400);
      expect(response.json.error).toBeTruthy();
    }
    const malformed = await invokeRoute(handler, { method: 'POST', body: undefined });
    expect(malformed.status).toBe(400);
    expect(deps.createRun).not.toHaveBeenCalled();
    expect((await invokeRoute(handler, { method: 'GET' })).status).toBe(405);
  });

  it('maps active conflicts to 409 and model configuration failures to readable 400 responses', async () => {
    const deps = dependencies();
    deps.createRun.mockRejectedValueOnce(new VisualAnalysisActiveRunError());
    deps.createRun.mockRejectedValueOnce(new VisualAnalysisServiceError('model_config', 'Configured visual model has no usable Pi authentication'));
    const { handlers } = captureRoutes((server) => registerVisualAnalysisRoutes(server, { service: deps.service, now: () => now }));
    const handler = handlers.get('/api/visual-analysis/runs')!;

    expect((await invokeRoute(handler, { method: 'POST', body: validBody() })).status).toBe(409);
    const config = await invokeRoute(handler, { method: 'POST', body: validBody() });
    expect(config.status).toBe(400);
    expect(config.json.error).toContain('no usable Pi authentication');
  });

  it('returns safe run/items/views/progress snapshots and rejects unknown ids or methods', async () => {
    const deps = dependencies();
    const secret = 'do-not-return-this-secret';
    deps.getRunSnapshot.mockReturnValueOnce({
      ...snapshot(),
      run: { ...snapshot().run, model: { apiKey: secret } },
      items: [{ error: `Bearer ${secret}` }],
      views: [{ id: 'view-one', imageUrl: '/api/visual-analysis/image?id=view-one' }],
    } as never);
    const { handlers } = captureRoutes((server) => registerVisualAnalysisRoutes(server, { service: deps.service }));
    const handler = handlers.get('/api/visual-analysis/run')!;
    const response = await invokeRoute(handler, { url: '/?id=run-one' });

    expect(response.status).toBe(200);
    expect(response.json.views[0].imageUrl).not.toContain('base64');
    expect(response.json.progress).toMatchObject({ activeItems: [], itemConcurrencyLimit: 5 });
    expect(response.text).not.toContain(secret);
    expect((await invokeRoute(handler, { url: '/' })).status).toBe(400);
    expect((await invokeRoute(handler, { method: 'POST', url: '/?id=run-one' })).status).toBe(405);
    deps.getRunSnapshot.mockReturnValueOnce(null as never);
    expect((await invokeRoute(handler, { url: '/?id=missing' })).status).toBe(404);
  });

  it('cancels by runId and handles missing/unknown cancellation targets', async () => {
    const deps = dependencies();
    const { handlers } = captureRoutes((server) => registerVisualAnalysisRoutes(server, { service: deps.service }));
    const handler = handlers.get('/api/visual-analysis/cancel')!;

    const response = await invokeRoute(handler, { method: 'POST', body: { runId: 'run-one' } });
    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ ok: true, run: { id: 'run-one', status: 'cancelled' } });
    expect(deps.cancelRun).toHaveBeenCalledWith('run-one');
    expect((await invokeRoute(handler, { method: 'POST', body: {} })).status).toBe(400);
    expect((await invokeRoute(handler, { method: 'GET' })).status).toBe(405);
    deps.cancelRun.mockReturnValueOnce(null as never);
    expect((await invokeRoute(handler, { method: 'POST', body: { runId: 'missing' } })).status).toBe(404);
  });

  it('returns actual PNG bytes by viewId and 404 for unknown, traversal-like, or unsafe persisted paths', async () => {
    const deps = dependencies();
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    deps.readImage.mockReturnValueOnce({ png, view: { id: 'view-one' } } as never);
    const { handlers } = captureRoutes((server) => registerVisualAnalysisRoutes(server, { service: deps.service }));
    const handler = handlers.get('/api/visual-analysis/image')!;

    const image = await invokeImage(handler, '/?id=view-one');
    expect(image.status).toBe(200);
    expect(image.headers['content-type']).toBe('image/png');
    expect(Buffer.isBuffer(image.body)).toBe(true);
    expect(image.body).toEqual(png);
    expect((await invokeImage(handler, '/?id=..%2F..%2Freview.sqlite')).status).toBe(404);
    expect((await invokeImage(handler, '/')).status).toBe(400);
    expect((await invokeImage(handler, '/?id=view-one', 'POST')).status).toBe(405);
    deps.readImage.mockImplementationOnce(() => { throw new VisualAnalysisUnsafeImagePathError(); });
    expect((await invokeImage(handler, '/?id=tampered')).status).toBe(404);
  });
});
