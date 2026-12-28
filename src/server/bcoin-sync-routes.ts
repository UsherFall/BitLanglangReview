import type { ViteDevServer } from 'vite';
import type { BcoinSession } from './bcoin-auth';
import type { BcoinSyncResult } from './bcoin-sync';
import { readBody, send } from './route-support';

export type BcoinSyncRoutesDependencies = {
  /** Native `POST /user/login`; throws with the API's dialog title on failure. */
  login: (phone: string, password: string) => Promise<{ token: string; uid: number | string | null }>;
  /** Reads `tools/bcoin-fetcher/session.json`; null when never logged in. */
  loadSession: () => BcoinSession | null;
  /** Runs `fetch_all.py` into `data/bcoin`; throws with a readable cause. */
  sync: () => Promise<BcoinSyncResult>;
  /** Newest ops file mtime (ISO) or null. */
  syncedAt: () => string | null;
};

/**
 * 订阅实盘（币coin）登录与同步的三个路由。登录走原生 HTTP（免签名，任何
 * 机器可用），密码只用于当次请求、从不落盘；token 存在 fetcher 的
 * session.json（git-ignored）。同步在服务端跑 `fetch_all.py`（Windows 上
 * 经 WSL+qemu 执行 arm64 签名库），结果直接落 `data/bcoin`。
 */
export function registerBcoinSyncRoutes(server: ViteDevServer, deps: BcoinSyncRoutesDependencies): void {
  const { login, loadSession, sync, syncedAt } = deps;

  server.middlewares.use('/api/bcoin/status', async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    const session = loadSession();
    send(res, 200, {
      loggedIn: session !== null,
      uid: session?.uid ?? null,
      phone: session?.phone ?? null,
      syncedAt: syncedAt(),
    });
  });

  server.middlewares.use('/api/bcoin/login', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    const parsed = JSON.parse((await readBody(req)) || '{}') as { phone?: unknown; password?: unknown };
    const phone = typeof parsed.phone === 'string' ? parsed.phone.trim() : '';
    const password = typeof parsed.password === 'string' ? parsed.password : '';
    if (!phone || !password) return send(res, 400, { error: '手机号和密码都需要填写' });
    if (phone.length > 32 || password.length > 128) return send(res, 400, { error: '手机号或密码过长' });
    try {
      const { uid } = await login(phone, password);
      send(res, 200, { ok: true, uid });
    } catch (error) {
      send(res, 502, { error: error instanceof Error ? error.message : '币coin登录失败' });
    }
  });

  server.middlewares.use('/api/bcoin/sync', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    try {
      const result = await sync();
      send(res, 200, result);
    } catch (error) {
      send(res, 502, { error: error instanceof Error ? error.message : '币coin同步失败' });
    }
  });
}
