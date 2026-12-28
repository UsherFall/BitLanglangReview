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

/**
 * Persists the latest Instrument Scan result per method in its own
 * `scan_snapshots` table. Existing review/candle/drawing/visual-analysis tables
 * are never touched: this store only creates and upserts its own table.
 */
export class ScanSnapshotStore {
  private readonly db: Database.Database;
  private closed = false;

  constructor(filename = resolveDataPath('review.sqlite')) {
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new Database(filename);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      create table if not exists scan_snapshots (
        method text primary key check (method in ('shrink', 'watch', 'heat')),
        version integer not null,
        saved_at text not null,
        snapshot_json text not null
      );
    `);
  }

  /**
   * Upserts the latest snapshot for its method. The snapshot must already be a
   * complete, valid contract (the same guard the page uses on read); an invalid
   * snapshot throws before anything is written, so the previous row survives.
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
   * Returns the valid latest snapshot per method. A corrupt JSON row, a wrong
   * version or a payload stored under another method's primary key is skipped
   * without affecting the remaining methods. Bad rows are never deleted here;
   * the next successful scan for that method overwrites them.
   */
  list(): ScanSnapshots {
    const rows = this.db.prepare('select method, version, saved_at, snapshot_json from scan_snapshots').all() as ScanSnapshotRow[];
    const snapshots: ScanSnapshots = {};
    for (const row of rows) {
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
