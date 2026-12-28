import { describe, expect, it, vi } from 'vitest';
import { registerBcoinSyncRoutes } from '../src/server/bcoin-sync-routes';
import { captureRoutes, invokeRoute } from './route-test-utils';

function registerRoutes(overrides: Partial<Parameters<typeof registerBcoinSyncRoutes>[1]> = {}) {
  const login = vi.fn(async () => ({ token: 'tok', uid: 90026738 }));
  const sync = vi.fn(async () => ({ ops: 402, leaders: [{ key: 'bcoin:Bit害害/Bitget-4', label: 'Bit害害 · Bitget-4', count: 260 }], output: 'done' }));
  const deps = {
    login,
    sync,
    loadSession: () => null,
    syncedAt: () => null,
    ...overrides,
  };
  const { handlers, order } = captureRoutes((server) => registerBcoinSyncRoutes(server, deps));
  return { handlers, order, login, sync };
}

describe('registerBcoinSyncRoutes', () => {
  it('serves login state on status', async () => {
    const { handlers } = registerRoutes({
      loadSession: () => ({ token: 't', uid: 9, phone: '13800000000' }),
      syncedAt: () => '2026-12-26T14:10:00.000Z',
    });

    const response = await invokeRoute(handlers.get('/api/bcoin/status')!);

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ loggedIn: true, uid: 9, phone: '13800000000', syncedAt: '2026-12-26T14:10:00.000Z' });

    const loggedOut = await invokeRoute(registerRoutes().handlers.get('/api/bcoin/status')!);
    expect(loggedOut.json).toEqual({ loggedIn: false, uid: null, phone: null, syncedAt: null });
  });

  it('validates the login body and proxies failures with their dialog title', async () => {
    const { handlers, login } = registerRoutes();
    const handler = handlers.get('/api/bcoin/login')!;

    const missing = await invokeRoute(handler, { method: 'POST', body: { phone: '', password: '' } });
    expect(missing.status).toBe(400);
    expect(missing.json.error).toContain('手机号');
    expect(login).not.toHaveBeenCalled();

    const failed = await invokeRoute(handler, { method: 'POST', body: { phone: '13800000000', password: 'bad' } });
    expect(failed.status).toBe(200);
    expect(failed.json).toEqual({ ok: true, uid: 90026738 });
    expect(login).toHaveBeenCalledWith('13800000000', 'bad');

    const upstream = await invokeRoute(registerRoutes({
      login: async () => { throw new Error('币coin登录失败(1004): 密码错误'); },
    }).handlers.get('/api/bcoin/login')!, { method: 'POST', body: { phone: '13800000000', password: 'x' } });
    expect(upstream.status).toBe(502);
    expect(upstream.json.error).toContain('密码错误');
  });

  it('runs the fetcher sync and reports ops, leaders and output', async () => {
    const { handlers, sync } = registerRoutes();

    const response = await invokeRoute(handlers.get('/api/bcoin/sync')!, { method: 'POST', body: {} });

    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ ops: 402, output: 'done' });
    expect(sync).toHaveBeenCalledOnce();
  });

  it('maps sync failures to 502 with the readable cause', async () => {
    const { handlers } = registerRoutes({
      sync: async () => { throw new Error('抓到 0 条操作：token 可能已过期，请在左侧重新登录'); },
    });

    const response = await invokeRoute(handlers.get('/api/bcoin/sync')!, { method: 'POST', body: {} });

    expect(response.status).toBe(502);
    expect(response.json.error).toContain('重新登录');
  });

  it('registers the three routes and rejects wrong methods', async () => {
    const { order, handlers } = registerRoutes();
    expect(order).toEqual(['/api/bcoin/status', '/api/bcoin/login', '/api/bcoin/sync']);
    const status = await invokeRoute(handlers.get('/api/bcoin/status')!, { method: 'POST' });
    expect(status.status).toBe(405);
  });
});
