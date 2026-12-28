import type { ViteDevServer } from 'vite';
import type { BitgetKeyConfig } from './bitget-keys';
import type { BitgetPositionStore } from './bitget-position-store';
import type { BitgetSyncResult } from './bitget-sync';
import { readBody, send } from './route-support';

const BITGET_HISTORY_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;

export type BitgetRoutesDependencies = {
  bitgetPositionStore: BitgetPositionStore;
  keys: {
    load: () => BitgetKeyConfig | null;
    save: (config: BitgetKeyConfig) => void;
    clear: () => void;
  };
  createSyncService: (keys: BitgetKeyConfig) => {
    sync: (input: { fromMs: number; wipe?: boolean }) => Promise<BitgetSyncResult>;
  };
};

function trimOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 个人 Bitget 账户的密钥配置与同步路由。
 *
 * 队列读取已并入交易复盘的 `GET /api/trades`（所有来源一个入口，见
 * `review-routes.ts`）；这里只保留：
 * - `/api/bitget/config` 保存/清除本机密钥（只读 key，永不回显）；
 * - `/api/bitget/sync` 拉取历史仓位到 SQLite；同步完成后前端刷新 `/api/trades`。
 */
export function registerBitgetRoutes(server: ViteDevServer, deps: BitgetRoutesDependencies): void {
  const { bitgetPositionStore, keys, createSyncService } = deps;

  server.middlewares.use('/api/bitget/config', async (req, res) => {
    const url = new URL(req.url ?? '', 'http://local');
    if (req.method === 'GET') {
      return send(res, 200, { configured: keys.load() !== null });
    }
    if (req.method === 'POST') {
      const parsed = JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
      const apiKey = trimOrEmpty(parsed.apiKey);
      const secret = trimOrEmpty(parsed.secret);
      const passphrase = trimOrEmpty(parsed.passphrase);
      if (!apiKey || !secret || !passphrase || apiKey.length > 256 || secret.length > 256 || passphrase.length > 256) {
        return send(res, 400, { error: 'apiKey, secret, and passphrase are all required (≤256 chars)' });
      }
      try {
        keys.save({ apiKey, secret, passphrase });
        return send(res, 200, { configured: true });
      } catch (error) {
        return send(res, 500, { error: error instanceof Error ? error.message : 'Failed to save Bitget API key' });
      }
    }
    if (req.method === 'DELETE') {
      keys.clear();
      return send(res, 200, { configured: false });
    }
    return send(res, 405, { error: 'Method not allowed' });
  });

  server.middlewares.use('/api/bitget/sync', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    const configuredKeys = keys.load();
    if (!configuredKeys) return send(res, 400, { error: '尚未配置 Bitget API key' });
    const parsed = JSON.parse((await readBody(req)) || '{}') as { startTime?: unknown; wipe?: unknown };
    const explicitFromMs = typeof parsed.startTime === 'number' && Number.isFinite(parsed.startTime)
      ? parsed.startTime
      : null;
    const retentionFloor = Date.now() - BITGET_HISTORY_LOOKBACK_MS;
    const fromMs = explicitFromMs ?? Math.max(bitgetPositionStore.maxUtime() ?? retentionFloor, retentionFloor);
    if (fromMs < 0) return send(res, 400, { error: 'Invalid startTime' });
    try {
      const result = await createSyncService(configuredKeys).sync({ fromMs, wipe: parsed.wipe === true });
      send(res, 200, result);
    } catch (error) {
      send(res, 502, { error: error instanceof Error ? error.message : 'Bitget sync failed' });
    }
  });
}
