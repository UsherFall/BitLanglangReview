import type { Direction } from './trade';

/**
 * One row of a 币coin (com.temperaturecoin) subscribed leader's 实盘操作流水 —
 * an element of the `ops_<leaderId>.json` file that `tools/bcoin-fetcher`'s
 * `fetch_all.py` drops into `data/bcoin/`.
 *
 * Field semantics were calibrated against the App's operation feed (the
 * `operationFeed.content` text of `subscriptions.json`):
 * - `type` is the SIDE, not open/close: `'1'` = 多 (开多/加仓多/平多),
 *   `'2'` = 空 (开空/加仓空/平空). The stream mixes opens and closes and does
 *   not label which is which, so each row is reviewed as one action.
 * - `openPrice` = the position's 开仓均价 at that moment; `closePrice` =
 *   this action's 成交价. For ~81% of rows `minBenifit` equals
 *   `(closePrice − openPrice) × maxPosition` on the row's side, which is how
 *   the direction mapping was verified.
 * - `firstTime` = the action's own time in epoch ms. The entry time of the
 *   underlying position is NOT in the feed, so a mapped review `Trade` keeps
 *   entry time = exit time = the action time.
 */
export type BcoinOperationRow = {
  /** `leaderId/SYMBOL/yyyy-MM-dd HH:mm:ss` — unique per leader+symbol+time. */
  id: string;
  firstTime: number;
  firstTimeStr?: string;
  /** Native exchange symbol, e.g. `BTCUSDT` (kept verbatim as the instrument). */
  furture: string;
  type: string;
  openPrice: number;
  closePrice: number;
  /** Position quantity at the action (数量). */
  maxPosition: number;
  /** Notional of the position, same units the App shows. */
  maxPositionPrice?: number;
  leveager?: number;
  margin?: number;
  /** Reported as a negative number, like Bitget. */
  fee?: number | string;
  /** Percent (33.87 means 33.87%), already side-corrected. */
  benifitRateCoin?: number;
  minBenifit: number;
  tradeAmount?: number | string;
  /** Annotations added by `fetch_all.py`. */
  _leaderId?: string;
  _exchange?: string;
  _userName?: string;
};

/** `type` → review direction. Anything but `'1'`/`'2'` cannot be mapped. */
export function bcoinDirection(type: unknown): Direction | null {
  const value = typeof type === 'string' ? type : typeof type === 'number' ? String(type) : '';
  if (value === '1') return '多';
  if (value === '2') return '空';
  return null;
}

/**
 * The module-scoped identity of one 高手账户: `bcoin:<userName>/<exchange>`.
 * It doubles as the `Trade.sourceNote` (so a 来源 filter is a source-key match)
 * and as the `sources` dropdown key. Missing names fall back to the
 * leader id, so the key is always stable and never empty.
 */
export function bcoinLeaderKey(row: Pick<BcoinOperationRow, '_leaderId' | '_exchange' | '_userName'>): string {
  const name = (row._userName ?? '').trim() || (row._leaderId ?? '').trim() || '未知高手';
  const exchange = (row._exchange ?? '').trim() || '未知账户';
  return `bcoin:${name}/${exchange}`;
}

/** `bcoin:Bit害害/Bitget-4` → `Bit害害 · Bitget-4`. Unknown prefixes pass through. */
export function bcoinLeaderLabel(leaderKey: string): string {
  return leaderKey.startsWith('bcoin:') ? leaderKey.slice('bcoin:'.length).replace('/', ' · ') : leaderKey;
}

/**
 * Deterministic content key for one operation row. The stored review id is
 * `bc-` + sha256 of this key, so re-running `fetch_all.py` keeps every
 * annotation attached (the op `id` itself already pins leader+symbol+time).
 */
export function bcoinOperationRowKey(row: Pick<BcoinOperationRow, 'id' | '_leaderId' | '_exchange'>): string {
  return [(row._leaderId ?? '').trim(), (row._exchange ?? '').trim(), row.id].join('|');
}
