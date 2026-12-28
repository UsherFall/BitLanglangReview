import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { bcoinFetcherDir, loadBcoinSession } from './bcoin-auth';
import { bcoinDataDir, listBcoinLeaders, loadBcoinTrades } from './bcoin-data';

const execFileAsync = promisify(execFile);

/**
 * 订阅实盘同步：把 `tools/bcoin-fetcher`（币coin App 逆向抓取包）在
 * 本机可执行的环境里跑一遍 `fetch_all.py`，输出直接落进 `data/bcoin/`。
 *
 * 抓取的签名/解密在 App 自带的 arm64 原生库 `libns.so` 里，所以执行层是：
 * - Windows：WSL2 里 qemu-user（binfmt）执行 arm64 shim，glibc 用
 *   `/opt/arm64-sysroot`（QEMU_LD_PREFIX 指过去）——本模块会在首次同步时
 *   自动安装这一层（需要 WSL，root 免密）。
 * - 其他机器：设 `BCOIN_SYNC_COMMAND`（一条 bash 命令，自己调
 *   `python3 fetch_all.py <data/bcoin>`，例如在 arm64 Linux 或手机 proot 里）。
 */
const QEMU_SYSROOT = '/opt/arm64-sysroot';
const RUNTIME_CHECK_TIMEOUT_MS = 30_000;
const BOOTSTRAP_TIMEOUT_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 5 * 60_000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

export type BcoinSyncResult = {
  /** Mappable operations now in data/bcoin (after the run). */
  ops: number;
  /** The 高手账户 the fresh data covers, with per-account counts. */
  leaders: { key: string; label: string; count: number }[];
  /** fetch_all.py's own progress lines (shown verbatim in the UI notice). */
  output: string;
};

/** `E:\a\b` → `/mnt/e/a/b` (drvfs path used inside WSL). */
export function toWslPath(windowsPath: string): string {
  const normalized = windowsPath.replace(/\\/g, '/');
  const drive = normalized[0]?.toLowerCase();
  if (!drive || normalized[1] !== ':') throw new Error(`无法转换 WSL 路径: ${windowsPath}`);
  return `/mnt/${drive}${normalized.slice(2)}`;
}

/**
 * The command one sync runs. Windows builds a `wsl` invocation of the fetcher
 * (qemu prefix included); `BCOIN_SYNC_COMMAND` replaces it wholesale elsewhere.
 * Pure and exported so the wiring is unit-testable without WSL.
 */
export function bcoinSyncCommand(dataDir: string): { file: string; args: string[]; throughWsl: boolean } {
  const custom = process.env.BCOIN_SYNC_COMMAND?.trim();
  if (custom) {
    return process.platform === 'win32'
      ? { file: 'wsl', args: ['-e', 'bash', '-c', custom], throughWsl: true }
      : { file: 'bash', args: ['-c', custom], throughWsl: false };
  }
  if (process.platform !== 'win32') {
    throw new Error('本机不是 Windows：请设置 BCOIN_SYNC_COMMAND 指向一条能在本机运行 tools/bcoin-fetcher/fetch_all.py 的 bash 命令');
  }
  const fetcher = toWslPath(bcoinFetcherDir());
  const output = toWslPath(dataDir);
  const script = `cd ${fetcher} && QEMU_LD_PREFIX=${QEMU_SYSROOT} python3 fetch_all.py ${output}`;
  return { file: 'wsl', args: ['-e', 'bash', '-c', script], throughWsl: true };
}

let runtimeReady: boolean | null = null;

/** Runs one sync: ensure the arm64 runtime, run fetch_all.py, reload the data. */
export async function runBcoinSync(dataDir?: string): Promise<BcoinSyncResult> {
  const command = bcoinSyncCommand(dataDir ?? bcoinDataDir());
  if (command.throughWsl) await ensureBcoinRuntime();
  let output = '';
  try {
    const result = await execFileAsync(command.file, command.args, {
      timeout: FETCH_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
    });
    output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`币coin抓取执行失败: ${trimCommandNoise(detail)}`);
  }
  const trades = loadBcoinTrades(dataDir);
  if (trades.length === 0) {
    const hadSession = loadBcoinSession() !== null;
    throw new Error(hadSession
      ? '抓到 0 条操作：token 可能已过期，请在左侧重新登录（会把手机 App 挤下线一次）再同步'
      : '抓到 0 条操作，且本机没有币coin登录态：请先在左侧登录');
  }
  return { ops: trades.length, leaders: listBcoinLeaders(trades), output: output.split('\n').slice(-4).join('\n') };
}

/**
 * Verifies the WSL arm64 execution layer (qemu + sysroot), installing it once
 * if missing. Idempotent, root via `wsl -u root` (passwordless on WSL).
 */
export async function ensureBcoinRuntime(): Promise<void> {
  if (runtimeReady === true) return;
  const check = 'test -x /usr/bin/qemu-aarch64 && test -e /opt/arm64-sysroot/lib/ld-linux-aarch64.so.1';
  try {
    await execFileAsync('wsl', ['-e', 'bash', '-c', check], { timeout: RUNTIME_CHECK_TIMEOUT_MS, windowsHide: true });
    runtimeReady = true;
    return;
  } catch {
    // fall through to bootstrap
  }
  const bootstrap = `set -e
if ! command -v qemu-aarch64 >/dev/null 2>&1; then apt-get install -y -qq qemu-user qemu-user-binfmt; fi
if [ ! -e ${QEMU_SYSROOT}/lib/ld-linux-aarch64.so.1 ]; then
  dpkg --add-architecture arm64
  apt-get update -qq
  mkdir -p ${QEMU_SYSROOT} /tmp/arm64-deb && cd /tmp/arm64-deb
  apt-get download -qq libc6:arm64
  dpkg-deb -x libc6_*_arm64.deb ${QEMU_SYSROOT}
  mkdir -p ${QEMU_SYSROOT}/lib
  ln -sf ../usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1 ${QEMU_SYSROOT}/lib/ld-linux-aarch64.so.1
fi`;
  try {
    await execFileAsync('wsl', ['-u', 'root', '-e', 'bash', '-c', bootstrap], {
      timeout: BOOTSTRAP_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
    });
    runtimeReady = true;
  } catch (error) {
    runtimeReady = null;
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`准备 WSL arm64 运行层失败（qemu-user + arm64 glibc）：${trimCommandNoise(detail)}`);
  }
}

/** Drops the execFile noise (stack lines) so the UI shows the actual cause. */
function trimCommandNoise(message: string): string {
  const firstLine = message.split('\n')[0] ?? message;
  return firstLine.slice(0, 300);
}
