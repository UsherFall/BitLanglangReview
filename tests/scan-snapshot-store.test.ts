import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SCAN_SNAPSHOT_VERSION,
  isScanSnapshot,
  type ScanSnapshot,
} from '../src/domain/scan-snapshot';
import type { MarketDataSource, ScanScope } from '../src/domain/scan-scope';
import { ScanSnapshotStore } from '../src/server/scan-snapshot-store';

const anchor = Date.UTC(2026, 11, 28, 12, 0);
const scannedAt = new Date(anchor + 2_000).toISOString();
const savedAt = new Date(anchor + 3_000).toISOString();

type SnapshotOptions = {
  source?: MarketDataSource;
  scope?: ScanScope;
  anchor?: number;
  anchorExplicit?: boolean;
  scannedAt?: string;
  savedAt?: string;
};

type SnapshotHeader = {
  version: typeof SCAN_SNAPSHOT_VERSION;
  scope: ScanScope;
  source: MarketDataSource;
  anchor: number;
  anchorExplicit: boolean;
  scannedAt: string;
  savedAt: string;
};

function header(options: SnapshotOptions = {}): SnapshotHeader {
  return {
    version: SCAN_SNAPSHOT_VERSION,
    scope: options.scope ?? 'crypto',
    source: options.source ?? 'bitget',
    anchor: options.anchor ?? anchor,
    anchorExplicit: options.anchorExplicit ?? false,
    scannedAt: options.scannedAt ?? scannedAt,
    savedAt: options.savedAt ?? savedAt,
  };
}

function shrink(options: SnapshotOptions = {}): ScanSnapshot {
  const h = header(options);
  return {
    ...h,
    method: 'shrink',
    data: {
      scanned: [],
      qualifiedCount: 0,
      params: {
        method: 'shrink',
        scope: h.scope,
        source: h.source,
        minQuoteVolume24h: 100_000,
        anchor: h.anchor,
      },
      scannedAt: h.scannedAt,
    },
  };
}

function watch(options: SnapshotOptions = {}): ScanSnapshot {
  const h = header(options);
  return {
    ...h,
    method: 'watch',
    data: {
      scanned: [],
      params: { method: 'watch', source: h.source, anchor: h.anchor },
      scannedAt: h.scannedAt,
    },
  };
}

function heat(options: SnapshotOptions = {}): ScanSnapshot {
  const h = header({ ...options, scope: 'crypto' });
  return {
    ...h,
    method: 'heat',
    data: {
      source: h.source,
      anchor: h.anchor,
      scannedAt: h.scannedAt,
      tier: 'neutral',
      stats: { poolSize: 0, coveredCount: 0, medianChangePct: 0, upCount: 0, downCount: 0, volatileCount: 0 },
      topGainers: [],
      topLosers: [],
      reviewCoin: null,
      skipped: { closedCount: 0, noDataCount: 0, unmappedReviewInstrument: false },
      warnings: [],
    },
  };
}

function fixtures() {
  return { shrink: shrink(), watch: watch(), heat: heat() };
}

function later(): SnapshotOptions {
  const nextAnchor = anchor + 60_000;
  return {
    anchor: nextAnchor,
    anchorExplicit: true,
    scannedAt: new Date(nextAnchor + 1_000).toISOString(),
    savedAt: new Date(nextAnchor + 2_000).toISOString(),
  };
}

describe('ScanSnapshotStore', () => {
  let directory: string;
  let databasePath: string;
  let store: ScanSnapshotStore;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-snapshot-store-'));
    databasePath = path.join(directory, 'review.sqlite');
    store = new ScanSnapshotStore(databasePath);
  });

  afterEach(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('uses WAL and creates only its own table without modifying existing business tables', () => {
    store.close();
    const seed = new Database(databasePath);
    seed.exec('create table existing_business_rows (id text primary key, value text)');
    seed.prepare('insert into existing_business_rows values (?, ?)').run('keep', 'unchanged');
    seed.close();

    store = new ScanSnapshotStore(databasePath);
    store.save(shrink());

    const db = new Database(databasePath, { readonly: true });
    const tables = (db.prepare("select name from sqlite_master where type = 'table'").all() as Array<{ name: string }>)
      .map((row) => row.name)
      .sort();
    expect(tables).toEqual(['existing_business_rows', 'scan_snapshots']);
    expect(db.prepare('select * from existing_business_rows').get()).toEqual({ id: 'keep', value: 'unchanged' });
    expect(db.prepare('select method, version, saved_at from scan_snapshots').get()).toEqual({
      method: 'shrink',
      version: SCAN_SNAPSHOT_VERSION,
      saved_at: savedAt,
    });
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
  });

  it('round-trips all three methods and still reads them after reopening the database', () => {
    const expected = fixtures();
    expect(isScanSnapshot(expected.shrink)).toBe(true);
    expect(isScanSnapshot(expected.watch)).toBe(true);
    expect(isScanSnapshot(expected.heat)).toBe(true);

    store.save(expected.shrink);
    store.save(expected.watch);
    store.save(expected.heat);
    expect(store.list()).toEqual(expected);

    store.close();
    store = new ScanSnapshotStore(databasePath);
    expect(store.list()).toEqual(expected);
  });

  it('overwrites only the same method and stores each method as a single row', () => {
    const first = fixtures();
    store.save(first.shrink);
    store.save(first.watch);
    store.save(first.heat);

    const nextShrink = shrink(later());
    store.save(nextShrink);

    const listed = store.list();
    expect(listed.shrink).toEqual(nextShrink);
    expect(listed.watch).toEqual(first.watch);
    expect(listed.heat).toEqual(first.heat);

    const db = new Database(databasePath, { readonly: true });
    expect(db.prepare('select method, version, saved_at from scan_snapshots order by method').all()).toEqual([
      { method: 'heat', version: SCAN_SNAPSHOT_VERSION, saved_at: first.heat.savedAt },
      { method: 'shrink', version: SCAN_SNAPSHOT_VERSION, saved_at: nextShrink.savedAt },
      { method: 'watch', version: SCAN_SNAPSHOT_VERSION, saved_at: first.watch.savedAt },
    ]);
    db.close();
  });

  it('skips a corrupt-JSON row, keeps the other methods and does not delete the bad row', () => {
    const expected = fixtures();
    store.save(expected.shrink);
    store.save(expected.watch);
    store.save(expected.heat);

    const db = new Database(databasePath);
    db.prepare('update scan_snapshots set snapshot_json = ? where method = ?').run('{not-json', 'shrink');
    db.close();

    expect(store.list()).toEqual({ watch: expected.watch, heat: expected.heat });

    const check = new Database(databasePath, { readonly: true });
    expect(check.prepare('select snapshot_json from scan_snapshots where method = ?').get('shrink')).toEqual({
      snapshot_json: '{not-json',
    });
    expect(check.prepare('select count(*) as count from scan_snapshots').get()).toEqual({ count: 3 });
    check.close();

    // The next successful scan for that method replaces the bad row.
    const replacement = shrink(later());
    store.save(replacement);
    expect(store.list()).toEqual({ shrink: replacement, watch: expected.watch, heat: expected.heat });
  });

  it('skips rows whose column version or embedded payload version is not current', () => {
    const expected = fixtures();
    store.save(expected.shrink);
    store.save(expected.watch);
    store.save(expected.heat);

    const db = new Database(databasePath);
    db.prepare('update scan_snapshots set version = ? where method = ?').run(SCAN_SNAPSHOT_VERSION + 1, 'shrink');
    expect(store.list()).toEqual({ watch: expected.watch, heat: expected.heat });
    db.prepare('update scan_snapshots set version = ? where method = ?').run(SCAN_SNAPSHOT_VERSION, 'shrink');
    db.prepare('update scan_snapshots set snapshot_json = ? where method = ?')
      .run(JSON.stringify({ ...expected.heat, version: SCAN_SNAPSHOT_VERSION + 1 }), 'heat');
    db.close();

    expect(store.list()).toEqual({ shrink: expected.shrink, watch: expected.watch });
  });

  it('skips a valid-JSON row whose payload fails the snapshot guard while keeping the other methods', () => {
    const expected = fixtures();
    store.save(expected.shrink);
    store.save(expected.watch);
    store.save(expected.heat);

    const db = new Database(databasePath);
    db.prepare('update scan_snapshots set snapshot_json = ? where method = ?')
      .run(JSON.stringify({ ...expected.shrink, anchor: 0 }), 'shrink');
    db.close();

    expect(store.list()).toEqual({ watch: expected.watch, heat: expected.heat });
  });

  it('skips a row when its stored payload belongs to a different method than its primary key', () => {
    const expected = fixtures();
    store.save(expected.shrink);
    store.save(expected.watch);
    store.save(expected.heat);

    const db = new Database(databasePath);
    // A valid watch snapshot stored under the heat primary key must never be
    // returned as heat (or as anything else).
    db.prepare('update scan_snapshots set snapshot_json = ? where method = ?')
      .run(JSON.stringify(expected.watch), 'heat');
    db.prepare('update scan_snapshots set snapshot_json = ? where method = ?')
      .run(JSON.stringify(expected.shrink), 'watch');
    db.close();

    expect(store.list()).toEqual({ shrink: expected.shrink });

    const count = new Database(databasePath, { readonly: true });
    expect(count.prepare('select count(*) as count from scan_snapshots').get()).toEqual({ count: 3 });
    count.close();

    const replacement = heat(later());
    store.save(replacement);
    expect(store.list()).toEqual({ shrink: expected.shrink, heat: replacement });
  });

  it('rejects invalid snapshots before writing and keeps the existing row', () => {
    const previous = shrink();
    store.save(previous);

    const badScannedAt = { ...previous, scannedAt: 'not-a-date' } as ScanSnapshot;
    expect(() => store.save(badScannedAt)).toThrow(/invalid scan snapshot/i);

    const wrongMethod = { ...previous, method: 'box' } as unknown as ScanSnapshot;
    expect(() => store.save(wrongMethod)).toThrow(/invalid scan snapshot/i);

    expect(store.list()).toEqual({ shrink: previous });
  });

  it('propagates database write failures and leaves the previous row untouched', () => {
    const previous = shrink();
    store.save(previous);
    const trigger = new Database(databasePath);
    trigger.exec(`
      create trigger reject_scan_snapshot_update
      before update on scan_snapshots
      begin select raise(ABORT, 'snapshot write rejected'); end;
    `);
    trigger.close();

    const next = shrink(later());
    expect(() => store.save(next)).toThrow('snapshot write rejected');
    expect(store.list()).toEqual({ shrink: previous });
  });

  it('propagates database read/write failures after close and tolerates repeated close', () => {
    store.save(shrink());
    store.close();
    store.close();
    expect(() => store.list()).toThrow();
    expect(() => store.save(shrink(later()))).toThrow();
  });
});
