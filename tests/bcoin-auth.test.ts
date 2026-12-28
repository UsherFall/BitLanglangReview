import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loginBcoin, loadBcoinSession, saveBcoinSession, bcoinSessionPath } from '../src/server/bcoin-auth';

let sessionFile: string | undefined;

afterEach(() => {
  if (sessionFile) fs.rmSync(path.dirname(sessionFile), { recursive: true, force: true });
  sessionFile = undefined;
  delete process.env.HTTPS_PROXY;
  delete process.env.http_proxy;
});

function makeSessionFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcoin-auth-'));
  sessionFile = path.join(dir, 'session.json');
  return sessionFile;
}

type LoginFetch = Parameters<typeof loginBcoin>[2] extends { fetchImpl?: infer F } ? F : never;

function okLogin(): { ok: boolean; status: number; json: () => Promise<unknown> } {
  return {
    ok: true,
    status: 200,
    json: async () => ({ code: 0, data: { token: 'tok-123', userData: { id: 90026738 } } }),
  };
}

describe('loginBcoin', () => {
  it('posts the App-shaped login and persists the token in the fetcher-compatible session shape', async () => {
    const sessionPath = makeSessionFile();
    const fetchImpl = vi.fn(async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
      expect(url).toBe('https://i.bicoin.com.cn/user/login');
      expect(init?.method).toBe('POST');
      expect(init?.headers?.versionNum).toBe('541');
      expect(JSON.parse(String(init?.body))).toEqual({ phone: '13800000000', password: 'pw', areaCode: '86' });
      return okLogin();
    }) as LoginFetch;

    const result = await loginBcoin('13800000000', 'pw', { fetchImpl, sessionPath });

    expect(result).toEqual({ token: 'tok-123', uid: 90026738 });
    // Python save_session shape: the fetcher reads the same file.
    expect(JSON.parse(fs.readFileSync(sessionPath, 'utf8'))).toMatchObject({
      token: 'tok-123',
      uid: 90026738,
      phone: '13800000000',
      areaCode: '86',
    });
  });

  it('surfaces the API dialog title on a business failure and writes nothing', async () => {
    const sessionPath = makeSessionFile();
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ code: 1004, dialog: { title: '密码错误' } }),
    })) as unknown as LoginFetch;

    await expect(loginBcoin('13800000000', 'bad', { fetchImpl, sessionPath }))
      .rejects.toThrow('1004');
    await expect(loginBcoin('13800000000', 'bad', { fetchImpl, sessionPath }))
      .rejects.toThrow('密码错误');
    expect(fs.existsSync(sessionPath)).toBe(false);
  });

  it('rejects a non-OK HTTP status without parsing', async () => {
    const sessionPath = makeSessionFile();
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 502, json: async () => null })) as unknown as LoginFetch;
    await expect(loginBcoin('138', 'pw', { fetchImpl, sessionPath }))
      .rejects.toThrow('HTTP 502');
  });
});

describe('loadBcoinSession', () => {
  it('reads the default fetcher session path and tolerates absent/corrupt files', () => {
    expect(bcoinSessionPath().endsWith(path.join('tools', 'bcoin-fetcher', 'session.json'))).toBe(true);
    expect(loadBcoinSession(path.join(os.tmpdir(), 'bcoin-auth-missing.json'))).toBeNull();

    const sessionPath = makeSessionFile();
    saveBcoinSession({ token: 'tok', uid: 1 }, sessionPath);
    expect(loadBcoinSession(sessionPath)?.token).toBe('tok');
    fs.writeFileSync(sessionPath, 'not json');
    expect(loadBcoinSession(sessionPath)).toBeNull();
    fs.writeFileSync(sessionPath, JSON.stringify({ uid: 1 }));
    expect(loadBcoinSession(sessionPath)).toBeNull();
  });
});
