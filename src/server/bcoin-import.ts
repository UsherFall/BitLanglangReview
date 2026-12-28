import { createHash } from 'node:crypto';
import { bcoinDirection, bcoinLeaderKey, bcoinOperationRowKey, type BcoinOperationRow } from '../domain/bcoin-operation';
import { epochMsToShanghaiIso } from '../domain/shanghai-time';
import type { Trade } from '../domain/trade';

/**
 * Converts one 币coin 操作流水 row into the review `Trade` shape.
 *
 * Each row is one 高手 action on one instrument, so the mapping is:
 * - direction from `type` (`'1'` 多 / `'2'` 空);
 * - `entryPrice` = the position's 开仓均价 (`openPrice`), `exitPrice` = this
 *   action's 成交价 (`closePrice`) — the App's own CSV column names;
 * - `profit` = the reported 盈亏 (`minBenifit`), `returnRate` = the reported
 *   收益率 converted from percent to a fraction;
 * - `entryTime` = `exitTime` = the action time: the feed does not carry the
 *   position's open time, and inventing one would misplace the review window.
 *
 * Rows without a mappable side, prices, pnl or time are skipped (null).
 */
export function bcoinOperationToTrade(raw: unknown, sequence: number): Trade | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const row = raw as Partial<BcoinOperationRow>;
  const direction = bcoinDirection(row.type);
  const id = typeof row.id === 'string' ? row.id.trim() : '';
  const instrument = typeof row.furture === 'string' ? row.furture.trim() : '';
  const firstTime = toNumber(row.firstTime);
  const entryPrice = toNumber(row.openPrice);
  const exitPrice = toNumber(row.closePrice);
  const profit = toNumber(row.minBenifit);
  const returnRatePercent = toNumber(row.benifitRateCoin);
  if (!direction || !id || !instrument || firstTime === null || entryPrice === null || exitPrice === null || profit === null) {
    return null;
  }

  const actionTime = epochMsToShanghaiIso(Math.round(firstTime));
  return {
    id: makeBcoinTradeId({ id, _leaderId: row._leaderId, _exchange: row._exchange }),
    sequence,
    // Native symbol stays verbatim: Bitget candles accept `BTCUSDT` as-is, and
    // a Binance account's `1000PEPEUSDT` must NOT be renamed to OKX style or
    // it would lose its face value.
    instrument,
    direction,
    leverage: toNumber(row.leveager),
    margin: toNumber(row.margin),
    entryPrice,
    exitPrice,
    // 币coin already reports the rate in percent; the UI prints value×100.
    returnRate: returnRatePercent === null ? null : returnRatePercent / 100,
    profit,
    turnover: toNumber(row.tradeAmount),
    size: toNumber(row.maxPosition) ?? 0,
    maxPositionValue: toNumber(row.maxPositionPrice),
    fee: Math.abs(toNumber(row.fee) ?? 0),
    entryTime: actionTime,
    exitTime: actionTime,
    holdingMinutes: 0,
    amplitude: null,
    sourceNote: bcoinLeaderKey(row),
  };
}

/** `bc-` + sha256 of the stable content key, so reviews survive re-fetches. */
export function makeBcoinTradeId(row: Pick<BcoinOperationRow, 'id' | '_leaderId' | '_exchange'>): string {
  return `bc-${createHash('sha256').update(bcoinOperationRowKey(row)).digest('hex')}`;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
