import fs from 'node:fs';
import path from 'node:path';
import { ProxyAgent, fetch as fetchWithDispatcher } from 'undici';
import { resolveDataPath } from './data-root';
import { resolveProxyUrl } from './http';

/** The checked-in fetcher package the sync shell runs (`tools/bcoin-fetcher`). */
export function bcoinFetcherDir(): string {
  // resolveDataPath() = <projectRoot>/data → its dirname is the project root.
  return path.join(path.dirname(resolveDataPath()), 'tools', 'bcoin-fetcher');
}

/** Login token store — the same file the fetcher's python reads/writes. */
export function bcoinSessionPath(): string {
  return path.join(bcoinFetcherDir(), 'session.json');
}

/** Shape of `tools/bcoin-fetcher/session.json` (python `save_session` compatible). */
export type BcoinSession = {
  token: string;
  uid?: number | string | null;
  phone?: string | null;
  areaCode?: string;
  at?: string;
};

export function loadBcoinSession(sessionPath: string = bcoinSessionPath()): BcoinSession | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const token = (parsed as { token?: unknown }).token;
    if (typeof token !== 'string' || !token.trim()) return null;
    return parsed as BcoinSession;
  } catch {
    return null;
  }
}

/** Minimal request/response surface login needs (decoupled from fetch impl types). */
type LoginFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; dispatcher?: unknown },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * `POST https://i.bicoin.com.cn/user/login` — the one 币coin endpoint that
 * needs neither signature nor decryption, so login runs natively on ANY
 * machine (only the data fetch needs the arm64 shim). The password is used
 * for this request and never stored; the returned token is written to the
 * fetcher's `session.json` for later syncs.
 */
export async function loginBcoin(
  phone: string,
  password: string,
  options: {
    fetchImpl?: LoginFetch;
    sessionPath?: string;
    baseUrl?: string;
  } = {},
): Promise<{ token: string; uid: number | string | null }> {
  const fetchImpl = options.fetchImpl ?? defaultLoginFetch;
  const proxyUrl = resolveProxyUrl();
  const dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : undefined;
  let response: { ok: boolean; status: number; json(): Promise<unknown> };
  try {
    response = await fetchImpl(`${options.baseUrl ?? 'https://i.bicoin.com.cn'}/user/login`, {
      method: 'POST',
      headers: {
        // The App's own client headers (see tools/bcoin-fetcher/API.md).
        'User-Agent': 'okhttp/3.12.0',
        versionNum: '541',
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({ phone, password, areaCode: '86' }),
      ...(dispatcher ? { dispatcher } : {}),
    });
  } catch (error) {
    throw new Error(`币coin登录请求失败: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new Error(`币coin登录失败: HTTP ${response.status}`);
  const body = (await response.json().catch(() => null)) as
    | { code?: unknown; data?: { token?: unknown; userData?: { id?: unknown } | null }; dialog?: { title?: unknown } | null }
    | null;
  if (!body || body.code !== 0) {
    const dialogTitle = typeof body?.dialog?.title === 'string' ? body.dialog.title : '';
    const code = body?.code ?? '无响应';
    throw new Error(`币coin登录失败(${code})${dialogTitle ? `: ${dialogTitle}` : ''}`);
  }
  const token = body.data?.token;
  if (typeof token !== 'string' || !token.trim()) throw new Error('币coin登录失败: 响应缺少 token');
  const uidRaw = body.data?.userData?.id;
  const uid = typeof uidRaw === 'number' || typeof uidRaw === 'string' ? uidRaw : null;
  saveBcoinSession({ token, uid, phone, areaCode: '86' }, options.sessionPath);
  return { token, uid };
}

/** The production fetch: undici with the shared proxy resolution. */
const defaultLoginFetch: LoginFetch = (url, init) =>
  fetchWithDispatcher(url, init as Parameters<typeof fetchWithDispatcher>[1]);

/** Writes the session in the python fetcher's exact shape, 0600 where supported. */
export function saveBcoinSession(session: BcoinSession, sessionPath: string = bcoinSessionPath()): void {
  const payload: BcoinSession = {
    token: session.token,
    uid: session.uid ?? null,
    phone: session.phone ?? null,
    areaCode: session.areaCode ?? '86',
    at: session.at ?? new Date().toISOString().replace('T', ' ').slice(0, 19),
  };
  fs.mkdirSync(path.dirname(sessionPath), { recursive: true });
  fs.writeFileSync(sessionPath, `${JSON.stringify(payload, null, 1)}\n`, { encoding: 'utf8' });
  try {
    fs.chmodSync(sessionPath, 0o600);
  } catch {
    // Windows: chmod is a no-op at best; the file is local-only either way.
  }
}
