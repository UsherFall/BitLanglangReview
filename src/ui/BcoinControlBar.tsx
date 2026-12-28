import { useEffect, useState, type FormEvent } from 'react';

type BcoinStatus = {
  loggedIn?: boolean;
  uid?: number | string | null;
  phone?: string | null;
  syncedAt?: string | null;
};

type SyncResult = {
  ops?: number;
  leaders?: { key: string; label: string; count: number }[];
  output?: string;
  error?: string;
};

type Props = {
  /** Called after a successful sync so the merged queue refetches. */
  onDataChanged: () => void;
};

/**
 * 侧栏顶部的「币coin 订阅实盘（Bit害害）」登录/同步条，出现在交易复盘模式。
 * 登录走服务端原生的 /user/login（免签名）：密码只用于当次请求，不落盘；
 * token 存本机 tools/bcoin-fetcher/session.json。同步在服务端跑 fetch_all.py
 * （Windows 上经 WSL+qemu 执行 App 的 arm64 签名库），输出直接进 data/bcoin。
 */
export function BcoinControlBar({ onDataChanged }: Props) {
  const [status, setStatus] = useState<BcoinStatus | null>(null);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    fetch('/api/bcoin/status')
      .then((response) => response.json())
      .then((body: BcoinStatus) => {
        if (!cancelled) setStatus(body);
      })
      .catch(() => {
        if (!cancelled) setError('无法读取币coin登录状态');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function refreshStatus() {
    const body = (await fetch('/api/bcoin/status').then((response) => response.json()).catch(() => null)) as BcoinStatus | null;
    if (body) setStatus(body);
  }

  async function handleLogin(event: FormEvent) {
    event.preventDefault();
    setError('');
    setNotice('');
    if (!phone.trim() || !password) {
      setError('手机号和密码都需要填写');
      return;
    }
    setLoggingIn(true);
    try {
      const response = await fetch('/api/bcoin/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone: phone.trim(), password }),
      });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; uid?: number | string | null; error?: string } | null;
      if (!response.ok || !body?.ok) {
        setError(body?.error ?? '登录失败');
        return;
      }
      setPhone('');
      setPassword('');
      await refreshStatus();
      setNotice('登录成功，可以同步订阅数据了');
    } catch {
      setError('登录请求失败');
    } finally {
      setLoggingIn(false);
    }
  }

  async function handleSync() {
    setError('');
    setNotice('');
    setSyncing(true);
    try {
      const response = await fetch('/api/bcoin/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const body = (await response.json().catch(() => null)) as SyncResult | null;
      if (!response.ok || !body || body.error) {
        setError(body?.error ?? '同步失败');
        return;
      }
      const accounts = (body.leaders ?? []).map((leader) => `${leader.label} ${leader.count}`).join('、');
      setNotice(`同步完成：${body.ops ?? 0} 条高手操作${accounts ? `（${accounts}）` : ''}`);
      await refreshStatus();
      onDataChanged();
    } catch {
      setError('同步请求失败（首次同步可能需要一两分钟准备运行环境）');
    } finally {
      setSyncing(false);
    }
  }

  if (status === null) {
    return <div className="bitget-control bitget-status">币coin 订阅实盘 · 读取登录状态…</div>;
  }

  if (!status.loggedIn) {
    return (
      <div className="bitget-control">
        <span className="bitget-control-title">币coin 订阅实盘（Bit害害）</span>
        <form className="bitget-form" onSubmit={(event) => void handleLogin(event)}>
          <input type="text" placeholder="币coin手机号" value={phone} onChange={(event) => setPhone(event.target.value)} autoComplete="off" />
          <input type="password" placeholder="币coin密码" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" />
          <button type="submit" className="save-button" disabled={loggingIn}>{loggingIn ? '登录中…' : '登录币coin'}</button>
        </form>
        <p className="bitget-hint">订阅实盘数据源：登录会把手机 App 挤下线一次；密码不保存，只换取向 token 存本机 tools/bcoin-fetcher/session.json。</p>
        {error && <p className="bitget-error">{error}</p>}
        {notice && <p className="bitget-status">{notice}</p>}
      </div>
    );
  }

  const syncedLabel = status.syncedAt ? `上次同步 ${new Date(status.syncedAt).toLocaleString('zh-CN', { hour12: false })}` : '尚未同步';
  return (
    <div className="bitget-control">
      <span className="bitget-control-title">币coin 订阅实盘（Bit害害）</span>
      <div className="bitget-sync-row">
        <span className="bitget-status">已登录{status.phone ? ` · ${status.phone}` : ''} · {syncedLabel}</span>
        <button type="button" className="save-button" disabled={syncing} onClick={() => void handleSync()}>
          {syncing ? '同步中…' : '同步订阅数据'}
        </button>
      </div>
      {error && <p className="bitget-error">{error}</p>}
      {notice && <p className="bitget-status">{notice}</p>}
    </div>
  );
}
