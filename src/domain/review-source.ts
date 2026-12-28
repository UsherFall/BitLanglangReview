import { bcoinLeaderLabel } from './bcoin-operation';
import { BITGET_HISTORY_POSITION_SOURCE } from './bitget-position';
import type { ChartCandleSource } from './candlestick';

/**
 * 交易复盘 (Trade Review) merges THREE data origins into one review queue:
 *
 * - 浪浪's xlsx 交割单 (`xlsx:langlang`, raw sha256-hex trade ids, OKX-style
 *   instruments, charted on OKX);
 * - 个人's Bitget closed positions (`bitget:history-position`, `bg-` ids,
 *   OKX-style instruments, charted on Bitget);
 * - 币coin subscribed 高手 (Bit害害) operations (`bcoin:<高手>/<账户>`, `bc-`
 *   ids, native instruments, charted on the account's own venue).
 *
 * A trade's source is DERIVED FROM ITS ID PREFIX — never from `sourceNote`:
 * the xlsx `sourceNote` is the workbook's 备注 column (`多次卖出`/`多次买入`…),
 * not a source tag, so matching it would misclassify 浪浪's trades.
 */
export const LANGLANG_XLSX_SOURCE = 'xlsx:langlang';

/** 「全部来源」下拉项哨兵值（不是任何 Trade 的 source key）。 */
export const ALL_REVIEW_SOURCES = 'all';

/** 交易复盘默认来源：个人 Bitget 账户的已平仓仓位。 */
export const DEFAULT_TRADE_REVIEW_SOURCE = BITGET_HISTORY_POSITION_SOURCE;

/** One selectable 来源 of the 交易复盘 queue. */
export type ReviewSourceOption = {
  /** The key `reviewSourceKeyOf` returns for this source's trades. */
  key: string;
  /** Display form, e.g. `个人 · Bitget`, `Bit害害 · Bitget-4`, `浪浪 · 交割单`. */
  label: string;
  count: number;
  /**
   * The candlestick venue every trade of this source MUST chart on. The
   * backend is the authority (it attaches this to each trade and to the
   * source option); the UI never guesses a venue from the symbol.
   */
  candleSource: ChartCandleSource;
};

/**
 * Which 来源 a **Trade** belongs to, by id prefix:
 * - `bg-…` → 个人 Bitget 持仓
 * - `bc-…` → 币coin 订阅高手（sourceNote = `bcoin:<高手>/<账户>`）
 * - anything else (sha256 hex from the xlsx importer) → 浪浪交割单
 */
export function reviewSourceKeyOf(trade: { id: string; sourceNote: string }): string {
  if (trade.id.startsWith('bg-')) return BITGET_HISTORY_POSITION_SOURCE;
  if (trade.id.startsWith('bc-')) return trade.sourceNote;
  return LANGLANG_XLSX_SOURCE;
}

/**
 * 来源 → K 线数据源. The SINGLE rule for chart venue selection:
 * - 浪浪 xlsx → `okx` (its instruments are OKX-style `BTC-USDT-SWAP`);
 * - 个人 Bitget 持仓 → `bitget` (entry price came from Bitget; same price basis);
 * - 币coin Bitget-named账户 → `bitget`;
 * - 币coin Binance-named账户 → `binance-only` (native symbols such as
 *   `1000PEPEUSDT` do not exist on Bitget under that face value).
 *
 * A venue must never be swapped mid-account: OKX and Bitget differ on price and
 * contract face value, and Binance has contracts Bitget does not list. Unknown
 * keys fall back to `okx` (the historical review default).
 */
export function candleSourceForReviewSource(sourceKey: string): ChartCandleSource {
  if (sourceKey === LANGLANG_XLSX_SOURCE) return 'okx';
  if (sourceKey === BITGET_HISTORY_POSITION_SOURCE) return 'bitget';
  if (sourceKey.startsWith('bcoin:')) return sourceKey.includes('/Binance') ? 'binance-only' : 'bitget';
  return 'okx';
}

/** Display label for a 来源 key; unknown keys pass through unchanged. */
export function reviewSourceLabel(sourceKey: string): string {
  if (sourceKey === LANGLANG_XLSX_SOURCE) return '浪浪 · 交割单';
  if (sourceKey === BITGET_HISTORY_POSITION_SOURCE) return '个人 · Bitget';
  if (sourceKey.startsWith('bcoin:')) return bcoinLeaderLabel(sourceKey);
  return sourceKey;
}

/** Venue name shown in the trade detail header, so the reviewer knows whose K 线 is drawn. */
export function candleVenueLabel(source: ChartCandleSource): string {
  if (source === 'okx') return 'OKX';
  if (source === 'bitget') return 'Bitget';
  if (source === 'binance' || source === 'binance-only') return 'Binance';
  return source;
}
