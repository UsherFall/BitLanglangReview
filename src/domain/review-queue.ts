import type { ChartCandleSource } from './candlestick';
import type { ReviewSourceOption } from './review-source';
import type { Trade } from './trade';
import type { TradeReview } from './review';

export type ReviewedTrade = Trade & {
  review: TradeReview | null;
  /**
   * K 线数据源 the backend assigned to this trade from its 来源 (see
   * `candleSourceForReviewSource`). `/api/trades` always fills it; optional so
   * other routes and hand-built fixtures stay valid (the client falls back to
   * the same domain rule).
   */
  candleSource?: ChartCandleSource;
};

/** Shared `/api/trades` response contract (交易复盘 merged queue). */
export type TradeResponse = {
  trades: ReviewedTrade[];
  instruments: string[];
  tags: string[];
  tagCounts: Record<string, number>;
  /** Whether 个人's Bitget API key is configured (its positions are hidden otherwise). */
  configured?: boolean;
  /**
   * The selectable 来源 list for the 交易复盘 dropdown: 个人 Bitget + each
   * 币coin 高手账户 + 浪浪交割单, each with its trade count and chart venue.
   */
  sources?: ReviewSourceOption[];
};

export type SortField = 'entryTime' | 'returnRate' | 'profit' | 'holdingMinutes';
export type SortDirection = 'asc' | 'desc';

export type ReviewQueueOptions = {
  instrument?: string;
  direction?: Trade['direction'];
  startDate?: string;
  endDate?: string;
  result?: 'profit' | 'loss' | 'flat';
  tag?: string;
  starred?: 'yes' | 'no';
  noteState?: 'withNote' | 'withoutNote';
  /**
   * 来源 filter: exact key from `reviewSourceKeyOf` (e.g.
   * `bitget:history-position`, `bcoin:Bit害害/Bitget-4`, `xlsx:langlang`).
   * Absent, empty, or `all` means no source filtering.
   */
  source?: string;
  sortField?: SortField;
  sortDirection?: SortDirection;
};
