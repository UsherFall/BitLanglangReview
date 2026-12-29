import type { Candlestick } from '../domain/candlestick';
import type { ReviewedTrade } from '../domain/review-queue';
import type { ReviewTimeframe } from '../domain/trade';
import { containingCandleTimestamp } from './chart-time';
import type { MarkerPoint } from './trade-markers';

/**
 * 交易复盘「只看开仓点及之前」的纯函数口径（对齐回溯复盘的剪刀视图）。
 *
 * 回溯的焦点单记录的是开仓 candle 的完成时刻，因此用
 * `timestamp <= floor((openTime - 1) / 1000)` 保留开档时间严格早于开仓时点的
 * 蜡烛。交易复盘的 `entryTime` 是真实成交时刻，这里沿用同一个不等式：
 * 5m 图 10:00:00 开仓会隐藏 10:00 这根（最后一根 09:55）；10:02 开仓时
 * 10:00 这根仍保留（它开档早于开仓）。
 */
export function visibleCandlesBeforeEntry(
  candles: readonly Candlestick[],
  entryTime: string,
): Candlestick[] {
  const entryMs = Date.parse(entryTime);
  if (!Number.isFinite(entryMs)) return [...candles];
  return candles.filter((candle) => candle.timestamp < entryMs);
}

/**
 * The ONE visible marker for the pre-entry view: the trade's opening point.
 *
 * Trade Review normally anchors points to the candle CONTAINING the event
 * (`containingCandleTimestamp(entryTime)`), so an on-grid 10:00 entry lives on
 * the 10:00 candle. That candle is hidden by the strict cutoff. Reuse the
 * Free Replay convention (`entryTime - 1`) here so the opening marker stays on
 * the last visible (completed) candle and never disappears with the future.
 *
 * Every close / later add / other trade is intentionally omitted: the
 * pre-entry view must not leak the outcome, including an exit that shares the
 * entry candle. When the source has per-order points, the opening order's
 * tooltip detail is kept; otherwise the trade's own entry fields are used.
 */
export function entryCutoffChartPoints(
  trade: ReviewedTrade,
  timeframe: ReviewTimeframe,
  visibleCandles: readonly Candlestick[],
): MarkerPoint[] {
  const entryMs = Date.parse(trade.entryTime);
  if (!Number.isFinite(entryMs)) return [];
  const ordered = [...visibleCandles];
  // Normally the last completed candle contains `entryTime - 1`. A month
  // boundary (nominal 30d 1M range) or a data hole can make that lookup miss;
  // clamp the opening marker to the last visible candle instead of dropping it.
  const lastVisible = ordered.reduce<number | null>((last, candle) => last === null || candle.timestamp > last ? candle.timestamp : last, null);
  const anchor = containingCandleTimestamp(entryMs - 1, timeframe, ordered)
    ?? (lastVisible !== null && lastVisible < entryMs ? lastVisible : null);
  if (anchor === null) return [];

  const openPoints = (trade.points ?? [])
    .filter((point) => point.kind === 'open')
    .slice()
    .sort((a, b) => a.timeMs - b.timeMs);
  // Several fills at the exact entry instant are one opening batch; later
  // opens are adds and stay hidden with the future. Bitget's position `ctime`
  // can trail the first fill by a few ms, so when no fill sits exactly on
  // `entryTime`, keep the whole earliest-open instant rather than one order.
  const sameInstant = openPoints.filter((point) => point.timeMs === entryMs);
  const initialInstant = sameInstant.length ? entryMs : openPoints[0]?.timeMs;
  const entryPoints = initialInstant === undefined
    ? []
    : openPoints.filter((point) => point.timeMs === initialInstant);

  if (entryPoints.length === 0) {
    return [{
      key: `${trade.id}#entry-cutoff`,
      tradeId: trade.id,
      time: Math.floor(anchor / 1000),
      timeMs: entryMs,
      price: trade.entryPrice,
      kind: 'open',
      direction: trade.direction,
      muted: false,
      detail: null,
    }];
  }

  return entryPoints.map((point, index) => ({
    key: `${trade.id}#entry-cutoff#${index}#${point.timeMs}`,
    tradeId: trade.id,
    time: Math.floor(anchor / 1000),
    timeMs: point.timeMs,
    price: point.price,
    kind: 'open',
    direction: trade.direction,
    muted: false,
    detail: point,
  }));
}
