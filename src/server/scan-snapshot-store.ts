import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  SCAN_SNAPSHOT_VERSION,
  isScanSnapshot,
  type ScanSnapshot,
  type ScanSnapshots,
} from '../domain/scan-snapshot';
import { resolveDataPath } from './data-root';

type ScanSnapshotRow = {
  method: string;
  version: number;
  saved_at: string;
  snapshot_json: string;
};

/** 选品 now persists heat snapshots only. */
const CREATE_SCAN_SNAPSHOTS = `
  create table if not exists scan_snapshots (
    method text primary key check (method = 'heat'),
    version integer not null,
    saved_at text not null,
    snapshot_json text not null
  );
`;

/** Shape used while rebuilding a legacy three-method table (see `migrateLegacyTable`). */
const CREATE_SCAN_SNAPSHOTS_NEXT = `
  create table scan_snapshots_next (
    method text primary key check (method = 'heat'),
    version integer not null,
    saved_at text not null,
    snapshot_json text not null
  );
`;

/**
 * Persists the latest Instrument Scan snapshot in its own `scan_snapshots`
 * table. Only the heat method exists now; a legacy table that still allows
 * `shrink`/`watch` is rebuilt heat-only by the constructor, keeping its heat
 * rows. Existing review/candle/drawing/visual-analysis tables are never
 * touched: this store only creates, migrates and upserts its own table.
 */
export class ScanSnapshotStore {
  private readonly db: Database.Database;
  private closed = false;

  constructor(filename = resolveDataPath('review.sqlite')) {
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new Database(filename);
    this.db.pragma('journal_mode = WAL');
    try {
      this.migrateLegacyTable();
      this.db.exec(CREATE_SCAN_SNAPSHOTS);
    } catch (error) {
      // Never leave a half-open handle behind when migration/DDL fails; the
      // error still propagates so the caller sees the failure.
      this.db.close();
      throw error;
    }
  }

  /**
   * Rebuilds a legacy `scan_snapshots` table whose CHECK still allows
   * `shrink`/`watch` into the heat-only shape, keeping only the heat rows.
   *
   * Runs inside ONE transaction: create the next table → copy the heat rows →
   * drop the old table → rename. Rows are copied by `method` only and their
   * JSON is never parsed, so a corrupt heat row survives for `list()` to skip
   * (never deleting data here beyond the retired methods). A failure rolls the
   * whole rebuild back and propagates. Idempotent: a heat-only or absent table
   * is left alone.
   */
  private migrateLegacyTable(): void {
    const existing = this.db
      .prepare("select sql from sqlite_master where type = 'table' and name = 'scan_snapshots'")
      .get() as { sql?: string | null } | undefined;
    const sql = existing?.sql ?? '';
    if (!sql || (!sql.includes("'shrink'") && !sql.includes("'watch'"))) return;
    this.db.transaction(() => {
      this.db.exec('drop table if exists scan_snapshots_next');
      this.db.exec(CREATE_SCAN_SNAPSHOTS_NEXT);
      this.db.exec(`
        insert into scan_snapshots_next (method, version, saved_at, snapshot_json)
        select method, version, saved_at, snapshot_json from scan_snapshots where method = 'heat'
      `);
      this.db.exec('drop table scan_snapshots');
      this.db.exec('alter table scan_snapshots_next rename to scan_snapshots');
    })();
  }

  /**
   * Upserts the latest heat snapshot. The snapshot must already be a complete,
   * valid contract (the same guard the page uses on read); an invalid snapshot
   * throws before anything is written, so the previous row survives.
   */
  save(snapshot: ScanSnapshot): void {
    if (!isScanSnapshot(snapshot)) throw new Error('Refusing to save an invalid scan snapshot');
    this.db.prepare(`
      insert into scan_snapshots (method, version, saved_at, snapshot_json)
      values (?, ?, ?, ?)
      on conflict(method) do update set
        version = excluded.version,
        saved_at = excluded.saved_at,
        snapshot_json = excluded.snapshot_json
    `).run(snapshot.method, snapshot.version, snapshot.savedAt, JSON.stringify(snapshot));
  }

  /**
   * Returns the valid latest heat snapshot. Non-heat rows (only possible if a
   * legacy table somehow survived) are skipped, as are a corrupt JSON row, a
   * wrong version or a payload stored under another method's primary key —
   * without affecting the remaining rows. Bad rows are never deleted here; the
   * next successful scan overwrites them.
   */
  list(): ScanSnapshots {
    const rows = this.db.prepare('select method, version, saved_at, snapshot_json from scan_snapshots').all() as ScanSnapshotRow[];
    const snapshots: ScanSnapshots = {};
    for (const row of rows) {
      if (row.method !== 'heat') continue;
      if (row.version !== SCAN_SNAPSHOT_VERSION) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.snapshot_json) as unknown;
      } catch {
        continue;
      }
      if (!isScanSnapshot(parsed) || parsed.method !== row.method) continue;
      snapshots[parsed.method] = parsed;
    }
    return snapshots;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
