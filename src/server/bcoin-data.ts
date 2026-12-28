import fs from 'node:fs';
import path from 'node:path';
import type { BcoinOperationRow } from '../domain/bcoin-operation';
import { candleSourceForReviewSource, reviewSourceLabel, type ReviewSourceOption } from '../domain/review-source';
import type { Trade } from '../domain/trade';
import { bcoinOperationToTrade } from './bcoin-import';
import { resolveDataPath } from './data-root';

/**
 * Where the 币coin fetcher's output lives: `data/bcoin/` by default, overridable
 * with `BCOIN_DATA_DIR`. Drop `fetch_all.py`'s output there (its first CLI
 * argument is the output directory) and the merged 交易复盘 queue picks it
 * up on the next request — no server restart, nothing is copied into SQLite.
 */
export function bcoinDataDir(): string {
  return process.env.BCOIN_DATA_DIR?.trim() || resolveDataPath('bcoin');
}

/**
 * Reads every `ops_<leaderId>.json` under the data dir, in file-name order,
 * and returns the rows sorted by action time (ascending, the review queue's
 * default order). An absent or unreadable directory yields an empty list —
 * an unconfigured module must not crash the dev server. Row-level validation
 * happens in the import, so elements are only loosely typed here.
 */
export function listBcoinOperations(dir: string = bcoinDataDir()): BcoinOperationRow[] {
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((name) => /^ops_.+\.json$/i.test(name))
    .sort();
  const rows: unknown[] = [];
  for (const file of files) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (Array.isArray(parsed)) rows.push(...parsed);
    } catch {
      // One corrupt file must not take the whole module down; skip it.
    }
  }
  return rows.sort((a, b) => firstTimeOf(a) - firstTimeOf(b)) as BcoinOperationRow[];
}

/** All mappable 高手 actions as review trades (order: action time ascending). */
export function loadBcoinTrades(dir: string = bcoinDataDir()): Trade[] {
  return listBcoinOperations(dir)
    .map((row, sequence) => bcoinOperationToTrade(row, sequence))
    .filter((trade): trade is Trade => trade !== null);
}

/**
 * The 高手账户 来源 options: one entry per distinct leader key, with that
 * account's operation count and chart venue. Derived from the mapped trades so
 * the key always equals a real `Trade.sourceNote` (`bcoin:<高手>/<账户>`).
 */
export function listBcoinLeaders(trades: readonly Trade[]): ReviewSourceOption[] {
  const counts = new Map<string, number>();
  for (const trade of trades) counts.set(trade.sourceNote, (counts.get(trade.sourceNote) ?? 0) + 1);
  return [...counts.entries()].map(([key, count]) => ({
    key,
    count,
    label: reviewSourceLabel(key),
    candleSource: candleSourceForReviewSource(key),
  }));
}

/**
 * When the fetched data was last written: the newest `ops_*.json` mtime under
 * the data dir (the fetcher rewrites every file each run), or null when the
 * directory has no ops yet. Feeds the 订阅实盘 status bar.
 */
export function bcoinDataSyncedAt(dir: string = bcoinDataDir()): string | null {
  if (!fs.existsSync(dir)) return null;
  let newest = 0;
  for (const file of fs.readdirSync(dir)) {
    if (!/^ops_.+\.json$/i.test(file)) continue;
    try {
      const mtime = fs.statSync(path.join(dir, file)).mtimeMs;
      if (mtime > newest) newest = mtime;
    } catch {
      // Unstatable file: skip.
    }
  }
  return newest > 0 ? new Date(newest).toISOString() : null;
}

function firstTimeOf(row: unknown): number {
  const value = (row as { firstTime?: unknown } | null)?.firstTime;
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
