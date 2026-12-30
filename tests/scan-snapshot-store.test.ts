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

function heat(options: SnapshotOptions = {}): Extract<ScanSnapshot, { method: 'heat' }> {
  const scope = options.scope ?? 'crypto';
  const source = options.source ?? 'bitget';
  const snapshotAnchor = options.anchor ?? anchor;
  const snapshotScannedAt = options.scannedAt ?? scannedAt;
  const snapshotSavedAt = options.savedAt ?? savedAt;
  return {
    version: SCAN_SNAPSHOT_VERSION,
    method: 'heat',
    scope,
    source,
    anchor: snapshotAnchor,
    anchorExplicit: options.anchorExplicit ?? false,
    scannedAt: snapshotScannedAt,
    savedAt: snapshotSavedAt,
    data: {
      source,
      anchor: snapshotAnchor,
      scannedAt: snapshotScannedAt,
      tier: 'neutral',
      stats: { poolSize: 1, coveredCount: 1, medianChangePct: 0.2, upCount: 1, downCount: 0, volatileCount: 0 },
      topGainers: [],
      topLosers: [],
      activityCandidates: [],
      activityPoolSize: 0,
      reviewCoin: null,
      skipped: { closedCount: 0, noDataCount: 0, unmappedReviewInstrument: false },
      warnings: [],
    },
  };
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

/** A snapshot in the legacy shrink/watch shape, for old rows and invalid-save checks. */
function legacy(method: 'shrink' | 'watch') {
  const base = {
    version: SCAN_SNAPSHOT_VERSION,
    method,
    scope: 'crypto',
    source: 'bitget',
    anchor,
    anchorExplicit: false,
    scannedAt,
    savedAt,
  };
  return method === 'shrink'
    ? {
        ...base,
        data: {
          scanned: [],
          qualifiedCount: 0,
          params: { method, scope: 'crypto', source: 'bitget', minQuoteVolume24h: 100_000, anchor },
          scannedAt,
        },
      }
    : {
        ...base,
        data: { scanned: [], params: { method, source: 'bitget', anchor }, scannedAt },
      };
}

const LEGACY_TABLE_SQL = `
  create table scan_snapshots (
    method text primary key check (method in ('shrink', 'watch', 'heat')),
    version integer not null,
    saved_at text not null,
    snapshot_json text not null
  );
`;

function insertRow(db: Database.Database, method: string, version: number, saved: string, json: string) {
  db.prepare('insert into scan_snapshots (method, version, saved_at, snapshot_json) values (?, ?, ?, ?)')
    .run(method, version, saved, json);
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

  /** Close the live store and remove its database files so a legacy schema can be seeded. */
  function resetDatabaseFiles() {
    store.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${databasePath}${suffix}`, { force: true });
  }

  function seedLegacyDatabase(rows: Array<{ method: 'shrink' | 'watch' | 'heat'; version?: number; savedAt?: string; json: string }>) {
    resetDatabaseFiles();
    const seed = new Database(databasePath);
    seed.exec(LEGACY_TABLE_SQL);
    for (const row of rows) insertRow(seed, row.method, row.version ?? SCAN_SNAPSHOT_VERSION, row.savedAt ?? savedAt, row.json);
    seed.close();
  }

  function readSchemaSql(db: Database.Database): string {
    const row = db.prepare("select sql from sqlite_master where type = 'table' and name = 'scan_snapshots'").get() as { sql: string } | undefined;
    expect(row?.sql).toBeTruthy();
    return row?.sql ?? '';
  }

  it('uses WAL and creates only its own table without modifying existing business tables', () => {
    store.close();
    const seed = new Database(databasePath);
    seed.exec('create table existing_business_rows (id text primary key, value text)');
    seed.prepare('insert into existing_business_rows values (?, ?)').run('keep', 'unchanged');
    seed.close();

    store = new ScanSnapshotStore(databasePath);
    store.save(heat());

    const db = new Database(databasePath, { readonly: true });
    const tables = (db.prepare("select name from sqlite_master where type = 'table'").all() as Array<{ name: string }>)
      .map((row) => row.name)
      .sort();
    expect(tables).toEqual(['existing_business_rows', 'scan_snapshots']);
    expect(db.prepare('select * from existing_business_rows').get()).toEqual({ id: 'keep', value: 'unchanged' });
    expect(db.prepare('select method, version, saved_at from scan_snapshots').get()).toEqual({
      method: 'heat',
      version: SCAN_SNAPSHOT_VERSION,
      saved_at: savedAt,
    });
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
  });

  it('round-trips heat snapshots in both scopes and still reads them after reopening the database', () => {
    const crypto = heat();
    const equity = heat({ scope: 'equity', source: 'okx', anchorExplicit: true });
    expect(isScanSnapshot(crypto)).toBe(true);
    expect(isScanSnapshot(equity)).toBe(true);

    store.save(crypto);
    expect(store.list()).toEqual({ heat: crypto });

    store.save(equity);
    expect(store.list()).toEqual({ heat: equity });

    store.close();
    store = new ScanSnapshotStore(databasePath);
    expect(store.list()).toEqual({ heat: equity });
  });

  it('keeps a single heat row and overwrites it', () => {
    const first = heat();
    store.save(first);

    const next = heat(later());
    store.save(next);

    expect(store.list()).toEqual({ heat: next });

    const db = new Database(databasePath, { readonly: true });
    expect(db.prepare('select method, version, saved_at from scan_snapshots order by method').all()).toEqual([
      { method: 'heat', version: SCAN_SNAPSHOT_VERSION, saved_at: next.savedAt },
    ]);
    expect(db.prepare('select count(*) as count from scan_snapshots').get()).toEqual({ count: 1 });
    db.close();
  });

  it('skips a corrupt-JSON row, does not delete the bad row, and lets the next save replace it', () => {
    const expected = heat();
    store.save(expected);

    const db = new Database(databasePath);
    db.prepare('update scan_snapshots set snapshot_json = ? where method = ?').run('{not-json', 'heat');
    db.close();

    expect(store.list()).toEqual({});

    const check = new Database(databasePath, { readonly: true });
    expect(check.prepare('select snapshot_json from scan_snapshots where method = ?').get('heat')).toEqual({
      snapshot_json: '{not-json',
    });
    expect(check.prepare('select count(*) as count from scan_snapshots').get()).toEqual({ count: 1 });
    check.close();

    const replacement = heat(later());
    store.save(replacement);
    expect(store.list()).toEqual({ heat: replacement });
  });

  it('skips rows whose column version or embedded payload version is not current', () => {
    const expected = heat();
    store.save(expected);

    const db = new Database(databasePath);
    db.prepare('update scan_snapshots set version = ? where method = ?').run(SCAN_SNAPSHOT_VERSION + 1, 'heat');
    expect(store.list()).toEqual({});
    db.prepare('update scan_snapshots set version = ? where method = ?').run(SCAN_SNAPSHOT_VERSION, 'heat');
    db.prepare('update scan_snapshots set snapshot_json = ? where method = ?')
      .run(JSON.stringify({ ...expected, version: SCAN_SNAPSHOT_VERSION + 1 }), 'heat');
    db.close();

    expect(store.list()).toEqual({});
  });

  it('skips a valid-JSON row whose payload fails the snapshot guard or belongs to a different method', () => {
    const expected = heat();
    store.save(expected);

    const db = new Database(databasePath);
    db.prepare('update scan_snapshots set snapshot_json = ? where method = ?')
      .run(JSON.stringify({ ...expected, anchor: 0 }), 'heat');
    expect(store.list()).toEqual({});

    // A legacy shrink payload stored under the heat primary key must never be returned as heat.
    db.prepare('update scan_snapshots set snapshot_json = ? where method = ?')
      .run(JSON.stringify(legacy('shrink')), 'heat');
    expect(store.list()).toEqual({});
    db.close();

    const check = new Database(databasePath, { readonly: true });
    expect(check.prepare('select count(*) as count from scan_snapshots').get()).toEqual({ count: 1 });
    check.close();

    const replacement = heat(later());
    store.save(replacement);
    expect(store.list()).toEqual({ heat: replacement });
  });

  it('rejects invalid snapshots before writing and keeps the existing heat row', () => {
    const previous = heat();
    store.save(previous);

    const badScannedAt = { ...previous, scannedAt: 'not-a-date' } as ScanSnapshot;
    expect(() => store.save(badScannedAt)).toThrow(/invalid scan snapshot/i);

    const wrongMethod = { ...previous, method: 'box' } as unknown as ScanSnapshot;
    expect(() => store.save(wrongMethod)).toThrow(/invalid scan snapshot/i);

    const legacyShrink = legacy('shrink') as unknown as ScanSnapshot;
    expect(() => store.save(legacyShrink)).toThrow(/invalid scan snapshot/i);

    const legacyWatch = legacy('watch') as unknown as ScanSnapshot;
    expect(() => store.save(legacyWatch)).toThrow(/invalid scan snapshot/i);

    expect(store.list()).toEqual({ heat: previous });
  });

  it('propagates database write failures and leaves the previous heat row untouched', () => {
    const previous = heat();
    store.save(previous);
    const trigger = new Database(databasePath);
    trigger.exec(`
      create trigger reject_scan_snapshot_update
      before update on scan_snapshots
      begin select raise(ABORT, 'snapshot write rejected'); end;
    `);
    trigger.close();

    const next = heat(later());
    expect(() => store.save(next)).toThrow('snapshot write rejected');
    expect(store.list()).toEqual({ heat: previous });
  });

  it('propagates database read/write failures after close and tolerates repeated close', () => {
    store.save(heat());
    store.close();
    store.close();
    expect(() => store.list()).toThrow();
    expect(() => store.save(heat(later()))).toThrow();
  });

  describe('legacy three-method table migration', () => {
    it('rebuilds the table heat-only, keeps the heat row, removes shrink/watch rows, and is idempotent', () => {
      const kept = heat({ scope: 'equity', source: 'okx' });
      seedLegacyDatabase([
        { method: 'shrink', savedAt: '2026-12-27T01:00:00.000Z', json: JSON.stringify(legacy('shrink')) },
        { method: 'watch', savedAt: '2026-12-27T02:00:00.000Z', json: JSON.stringify(legacy('watch')) },
        { method: 'heat', savedAt: kept.savedAt, json: JSON.stringify(kept) },
      ]);
      // An unrelated business table must survive the rebuild untouched.
      {
        const seed = new Database(databasePath);
        seed.exec('create table existing_business_rows (id text primary key, value text)');
        seed.prepare('insert into existing_business_rows values (?, ?)').run('keep', 'unchanged');
        seed.close();
      }

      store = new ScanSnapshotStore(databasePath);
      expect(store.list()).toEqual({ heat: kept });

      const db = new Database(databasePath, { readonly: true });
      expect(db.prepare('select method, version, saved_at from scan_snapshots order by method').all()).toEqual([
        { method: 'heat', version: SCAN_SNAPSHOT_VERSION, saved_at: kept.savedAt },
      ]);
      const tables = (db.prepare("select name from sqlite_master where type = 'table'").all() as Array<{ name: string }>)
        .map((row) => row.name)
        .sort();
      expect(tables).toEqual(['existing_business_rows', 'scan_snapshots']);
      expect(db.prepare('select * from existing_business_rows').all()).toEqual([{ id: 'keep', value: 'unchanged' }]);
      const oldSchemaSql = readSchemaSql(db);
      expect(oldSchemaSql).not.toMatch(/shrink|watch/i);
      db.close();

      // The rebuilt table only accepts heat; legacy method rows are rejected by its CHECK.
      const writer = new Database(databasePath);
      expect(() => insertRow(writer, 'shrink', SCAN_SNAPSHOT_VERSION, savedAt, JSON.stringify(legacy('shrink'))))
        .toThrow(/check constraint failed/i);
      expect(() => insertRow(writer, 'watch', SCAN_SNAPSHOT_VERSION, savedAt, JSON.stringify(legacy('watch'))))
        .toThrow(/check constraint failed/i);
      const afterRejected = writer.prepare('select method from scan_snapshots order by method').all();
      expect(afterRejected).toEqual([{ method: 'heat' }]);
      writer.close();

      // Opening the migrated database again is a no-op: same row, same heat-only schema.
      store.close();
      store = new ScanSnapshotStore(databasePath);
      expect(store.list()).toEqual({ heat: kept });

      const reopened = new Database(databasePath, { readonly: true });
      expect(reopened.prepare('select method, version, saved_at from scan_snapshots').all()).toEqual([
        { method: 'heat', version: SCAN_SNAPSHOT_VERSION, saved_at: kept.savedAt },
      ]);
      const newSchemaSql = readSchemaSql(reopened);
      expect(newSchemaSql).toBe(oldSchemaSql);
      expect(newSchemaSql).not.toMatch(/shrink|watch/i);
      expect((reopened.prepare("select name from sqlite_master where type = 'table' order by name").all() as Array<{ name: string }>)
        .map((row) => row.name)).toEqual(['existing_business_rows', 'scan_snapshots']);
      reopened.close();
    });

    it('keeps a corrupt heat row as-is during migration and skips it only when listing', () => {
      seedLegacyDatabase([
        { method: 'shrink', savedAt: '2026-12-27T01:00:00.000Z', json: JSON.stringify(legacy('shrink')) },
        { method: 'watch', savedAt: '2026-12-27T02:00:00.000Z', json: '{legacy-watch' },
        { method: 'heat', savedAt, json: '{not-json' },
      ]);

      store = new ScanSnapshotStore(databasePath);
      expect(store.list()).toEqual({});

      const db = new Database(databasePath, { readonly: true });
      expect(db.prepare('select method, snapshot_json from scan_snapshots').all()).toEqual([
        { method: 'heat', snapshot_json: '{not-json' },
      ]);
      expect(readSchemaSql(db)).not.toMatch(/shrink|watch/i);
      db.close();

      // A later successful scan replaces the corrupt heat row.
      const replacement = heat(later());
      store.save(replacement);
      expect(store.list()).toEqual({ heat: replacement });
    });

    it('migrates a legacy table with no heat row to an empty heat-only table that still accepts saves', () => {
      seedLegacyDatabase([
        { method: 'shrink', json: JSON.stringify(legacy('shrink')) },
        { method: 'watch', json: JSON.stringify(legacy('watch')) },
      ]);

      store = new ScanSnapshotStore(databasePath);
      expect(store.list()).toEqual({});

      const db = new Database(databasePath, { readonly: true });
      expect(db.prepare('select count(*) as count from scan_snapshots').get()).toEqual({ count: 0 });
      expect(readSchemaSql(db)).not.toMatch(/shrink|watch/i);
      db.close();

      const fresh = heat({ scope: 'equity' });
      store.save(fresh);
      expect(store.list()).toEqual({ heat: fresh });
    });
  });
});
