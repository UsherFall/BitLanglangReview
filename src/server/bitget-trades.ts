import { ordersForRound } from '../domain/bitget-round-orders';
import type { Trade } from '../domain/trade';
import { attachRoundOrders, historyPositionToTrade, toClosedRound } from './bitget-import';
import type { BitgetPositionStore } from './bitget-position-store';

/**
 * 个人 Bitget 账户的已平仓仓位 → 复盘 Trade，按 pos 表 ctime 升序；每个回合
 * 匹配到的逐笔订单会挂成 `points`（没有匹配订单时保持入场/出场两个点）。
 * 这一份映射既供 `/api/trades` 合并队列使用，也供模块标签作用域计算 id 列表，
 * 两处必须一致，所以只在这里维护一份。
 */
export function loadOwnBitgetTrades(positionStore: BitgetPositionStore): Trade[] {
  const ordersBySymbol = positionStore.listOrdersBySymbol();
  const trades: Trade[] = [];
  positionStore.listAll().forEach((cached, sequence) => {
    const trade = historyPositionToTrade(cached.row, sequence);
    if (!trade) return;
    const matched = ordersForRound(toClosedRound(cached.row), ordersBySymbol.get(cached.row.symbol) ?? []);
    trades.push(matched ? attachRoundOrders(trade, matched) : trade);
  });
  return trades;
}
