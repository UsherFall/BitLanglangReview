import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerBitgetRoutes } from '../src/server/bitget-routes';
import type { BitgetPositionStore } from '../src/server/bitget-position-store';
import { ReviewStore } from '../src/server/review-store';
import { captureRoutes, invokeRoute } from './route-test-utils';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

let reviewStore: ReviewStore | undefined;
afterEach(() => {
  reviewStore?.close();
  reviewStore = undefined;
  vi.useRealTimers();
});

function configuredSyncRoute(maxUtime: number | null) {
  reviewStore = new ReviewStore(':memory:');
  const sync = vi.fn(async (input: { fromMs: number; wipe?: boolean }) => ({
    fetchedRows: 0,
    uniqueRows: 0,
    ordersFetched: 0,
    ordersError: null,
    fromMs: input.fromMs,
    toMs: NOW,
  }));
  const readMaxUtime = vi.fn(() => maxUtime);
  const positionStore = { maxUtime: readMaxUtime } as unknown as BitgetPositionStore;
  const { handlers } = captureRoutes((server) => registerBitgetRoutes(server, {
    reviewStore: reviewStore!,
    bitgetPositionStore: positionStore,
    scopedReviewsForModule: () => [],
    keys: {
      load: () => ({ apiKey: 'key', secret: 'secret', passphrase: 'pass' }),
      save: vi.fn(),
      clear: vi.fn(),
    },
    createSyncService: () => ({ sync }),
  }));
  return { handler: handlers.get('/api/bitget/sync')!, sync, readMaxUtime };
}

describe('registerBitgetRoutes', () => {
  it('isolates key/sync Adapters and returns an empty unconfigured queue', async () => {
    reviewStore = new ReviewStore(':memory:');
    const save = vi.fn();
    const clear = vi.fn();
    const createSyncService = vi.fn();
    const listAll = vi.fn(() => { throw new Error('unconfigured queue must not list positions'); });
    const positionStore = {
      listAll,
      listOrdersBySymbol: vi.fn(() => new Map()),
    } as unknown as BitgetPositionStore;
    const { handlers, order } = captureRoutes((server) => registerBitgetRoutes(server, {
      reviewStore: reviewStore!,
      bitgetPositionStore: positionStore,
      scopedReviewsForModule: () => [],
      keys: { load: () => null, save, clear },
      createSyncService,
    }));
    expect(order).toEqual(['/api/bitget/config', '/api/bitget/sync', '/api/bitget/trades']);

    const queue = await invokeRoute(handlers.get('/api/bitget/trades')!);
    expect(queue.status).toBe(200);
    expect(queue.json).toMatchObject({ trades: [], instruments: [], configured: false, tags: [], tagCounts: {} });
    expect(listAll).not.toHaveBeenCalled();

    const invalid = await invokeRoute(handlers.get('/api/bitget/config')!, { method: 'POST', body: {} });
    expect(invalid.status).toBe(400);
    expect(save).not.toHaveBeenCalled();

    const validKeys = { apiKey: 'key', secret: 'secret', passphrase: 'pass' };
    const saved = await invokeRoute(handlers.get('/api/bitget/config')!, { method: 'POST', body: validKeys });
    expect(saved.status).toBe(200);
    expect(saved.json).toEqual({ configured: true });
    expect(save).toHaveBeenCalledWith(validKeys);

    const sync = await invokeRoute(handlers.get('/api/bitget/sync')!, { method: 'POST', body: {} });
    expect(sync.status).toBe(400);
    expect(createSyncService).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'recent cached close', cachedCloseMs: NOW - 10 * DAY, expectedFromMs: NOW - 10 * DAY },
    { name: 'empty cache', cachedCloseMs: null, expectedFromMs: NOW - 90 * DAY },
    { name: 'stale cached close', cachedCloseMs: NOW - 120 * DAY, expectedFromMs: NOW - 90 * DAY },
  ])('uses the automatic incremental boundary for $name', async ({ cachedCloseMs, expectedFromMs }) => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { handler, sync, readMaxUtime } = configuredSyncRoute(cachedCloseMs);

    const response = await invokeRoute(handler, { method: 'POST', body: {} });

    expect(response.status).toBe(200);
    expect(readMaxUtime).toHaveBeenCalledOnce();
    expect(sync).toHaveBeenCalledWith({ fromMs: expectedFromMs, wipe: false });
  });

  it('keeps an explicit range ahead of the cached incremental boundary', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { handler, sync, readMaxUtime } = configuredSyncRoute(NOW - DAY);
    const startTime = NOW - 7 * DAY;

    const response = await invokeRoute(handler, { method: 'POST', body: { startTime, wipe: true } });

    expect(response.status).toBe(200);
    expect(readMaxUtime).not.toHaveBeenCalled();
    expect(sync).toHaveBeenCalledWith({ fromMs: startTime, wipe: true });
  });
});
