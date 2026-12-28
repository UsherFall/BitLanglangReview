import { afterEach, describe, expect, it } from 'vitest';
import { bcoinSyncCommand, toWslPath } from '../src/server/bcoin-sync';

afterEach(() => {
  delete process.env.BCOIN_SYNC_COMMAND;
});

describe('toWslPath', () => {
  it('maps Windows drive paths to drvfs mounts', () => {
    expect(toWslPath('E:\\vibe\\bl-review\\data\\bcoin')).toBe('/mnt/e/vibe/bl-review/data/bcoin');
    expect(toWslPath('C:\\x')).toBe('/mnt/c/x');
  });

  it('rejects paths without a drive letter', () => {
    expect(() => toWslPath('relative/path')).toThrow('WSL');
  });
});

describe('bcoinSyncCommand', () => {
  it('runs fetch_all.py through WSL with the qemu sysroot on Windows', () => {
    const command = bcoinSyncCommand('E:\\vibe\\bl-review\\data\\bcoin');
    expect(command.file).toBe('wsl');
    expect(command.throughWsl).toBe(true);
    const script = command.args.at(-1) as string;
    // The fetcher runs from its own directory; the arm64 glibc sysroot rides
    // along as QEMU_LD_PREFIX; output lands straight in data/bcoin.
    expect(script).toContain('/mnt/e/vibe/bl-review/tools/bcoin-fetcher');
    expect(script).toContain('QEMU_LD_PREFIX=/opt/arm64-sysroot');
    expect(script).toContain('python3 fetch_all.py /mnt/e/vibe/bl-review/data/bcoin');
  });

  it('honors BCOIN_SYNC_COMMAND as an escape hatch for other machines', () => {
    process.env.BCOIN_SYNC_COMMAND = 'python3 /opt/fetch/fetch_all.py /out';
    const onWindows = bcoinSyncCommand('E:\\data\\bcoin');
    expect(onWindows.file).toBe('wsl');
    expect(onWindows.args.at(-1)).toBe('python3 /opt/fetch/fetch_all.py /out');
  });
});
