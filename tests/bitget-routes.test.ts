import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerBitgetRoutes, type BitgetRoutesDependencies } from '../src/server/bitget-routes';
import type { BitgetPositionStore } from '../src/server/bitget-position-store';
import { captureRoutes, invokeRoute } from './route-test-utils';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

afterEach(() => {
  vi.useRealTimers();
});

/** Registers config+sync with a configured key and a stubbed sync service. */
function configuredSyncRoute(maxUtime: number | null) {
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
    bitgetPositionStore: positionStore,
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
  it('owns only key config + sync; the merged queue is read from /api/trades', async () => {
    const save = vi.fn();
    const clear = vi.fn();
    const createSyncService = vi.fn();
    const deps: BitgetRoutesDependencies = {
      bitgetPositionStore: { maxUtime: vi.fn(() => null) } as unknown as BitgetPositionStore,
      keys: { load: () => null, save, clear },
      createSyncService,
    };
    const { handlers, order } = captureRoutes((server) => registerBitgetRoutes(server, deps));
    expect(order).toEqual(['/api/bitget/config', '/api/bitget/sync']);

    const status = await invokeRoute(handlers.get('/api/bitget/config')!);
    expect(status.status).toBe(200);
    expect(status.json).toEqual({ configured: false });

    const invalid = await invokeRoute(handlers.get('/api/bitget/config')!, { method: 'POST', body: {} });
    expect(invalid.status).toBe(400);
    expect(save).not.toHaveBeenCalled();

    const validKeys = { apiKey: 'key', secret: 'secret', passphrase: 'pass' };
    const saved = await invokeRoute(handlers.get('/api/bitget/config')!, { method: 'POST', body: validKeys });
    expect(saved.status).toBe(200);
    expect(saved.json).toEqual({ configured: true });
    expect(save).toHaveBeenCalledWith(validKeys);

    const cleared = await invokeRoute(handlers.get('/api/bitget/config')!, { method: 'DELETE' });
    expect(cleared.status).toBe(200);
    expect(clear).toHaveBeenCalledOnce();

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
