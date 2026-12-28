import type { ViteDevServer } from 'vite';
import { buildReviewQueue } from '../domain/build-review-queue';
import { BITGET_HISTORY_POSITION_SOURCE } from '../domain/bitget-position';
import { scopeReviewsToTrades, type TradeReview } from '../domain/review';
import {
  candleSourceForReviewSource,
  DEFAULT_TRADE_REVIEW_SOURCE,
  LANGLANG_XLSX_SOURCE,
  reviewSourceKeyOf,
  reviewSourceLabel,
  type ReviewSourceOption,
} from '../domain/review-source';
import type { TradeResponse } from '../domain/review-queue';
import type { Trade } from '../domain/trade';
import { listBcoinLeaders } from './bcoin-data';
import type { ReviewStore } from './review-store';
import { readBody, send, tagPayload, toQueueOptions } from './route-support';

export type ReviewRoutesDependencies = {
  /** 浪浪的 xlsx 交割单（启动时从只读工作簿载入）。 */
  trades: Trade[];
  reviewStore: ReviewStore;
  /**
   * 个人 Bitget 账户的已平仓仓位（`bg-` ids）。没有配置 API key 时返回
   * `[]`，与旧行为一致（未配置时不展示我的 Bitget 仓位）。
   */
  loadMyBitgetTrades: () => Trade[];
  /**
   * 币coin 订阅高手的操作（`bc-` ids，data/bcoin，按请求重读）。高手数据不受
   * Bitget key 影响，没有配置 key 也能复盘。
   */
  loadBcoinTrades: () => Trade[];
  /** Whether 个人's Bitget key is configured (reported as `configured`). */
  bitgetConfigured: () => boolean;
  /** 模块作用域内的 reviews（`trade` = 整个交易复盘；`paper` 由回放路由用） */
  scopedReviewsForModule: (module?: string) => TradeReview[];
};

/**
 * 交易复盘 (Trade Review) — 一个工作台、一个合并队列，三个数据来源：
 * - 浪浪的 xlsx 交割单（本文件持有的 `trades`）
 * - 个人 Bitget 账户的已平仓仓位（SQLite 缓存，`bg-`）
 * - 币coin 订阅高手 Bit害害 的操作流水（data/bcoin，`bc-`）
 *
 * 队列与批注路由：
 * - `GET /api/trades` 返回合并队列；`source=<来源 key>` 按来源筛选，缺省
 *   `个人 · Bitget`（产品默认），`source=all` 才是全部来源混排。
 * - 每笔返回的 Trade 带 `candleSource`（后端按来源定 K 线源，见
 *   `candleSourceForReviewSource`），并返回 `sources` 下拉项（含笔数、行情源）。
 * - 标签计数按整个合并模块作用域（像旧模块一样，不受队列筛选影响）；
 *   标签名仍然全局，重命名/删除走 `/api/tags/*` 作用到所有模块。
 */
export function registerReviewRoutes(server: ViteDevServer, deps: ReviewRoutesDependencies): void {
  const { trades: langlangTrades, reviewStore, loadMyBitgetTrades, loadBcoinTrades, bitgetConfigured, scopedReviewsForModule } = deps;

  server.middlewares.use('/api/trades', async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    const url = new URL(req.url ?? '', 'http://local');
    const options = toQueueOptions(url.searchParams);
    // 产品默认来源 = 个人 Bitget；`source=all` 是显式的全部来源视图。
    if (!options.source) options.source = DEFAULT_TRADE_REVIEW_SOURCE;
    try {
      const reviews = reviewStore.listReviews();
      const myBitgetTrades = loadMyBitgetTrades();
      const bcoinTrades = loadBcoinTrades().map((trade, index) => ({
        ...trade,
        sequence: langlangTrades.length + myBitgetTrades.length + index,
      }));
      const mergedTrades = [...langlangTrades, ...myBitgetTrades, ...bcoinTrades];
      // 后端定 K 线源：每笔 Trade 拿到的 candleSource 只由它的来源决定，
      // 前端原样传给 /api/candles?source=，不自己猜交易所。
      const queue = buildReviewQueue(mergedTrades, reviews, options).map((trade) => ({
        ...trade,
        candleSource: candleSourceForReviewSource(reviewSourceKeyOf(trade)),
      }));
      const sources: ReviewSourceOption[] = [
        {
          key: BITGET_HISTORY_POSITION_SOURCE,
          label: reviewSourceLabel(BITGET_HISTORY_POSITION_SOURCE),
          count: myBitgetTrades.length,
          candleSource: candleSourceForReviewSource(BITGET_HISTORY_POSITION_SOURCE),
        },
        ...listBcoinLeaders(bcoinTrades),
        {
          key: LANGLANG_XLSX_SOURCE,
          label: reviewSourceLabel(LANGLANG_XLSX_SOURCE),
          count: langlangTrades.length,
          candleSource: candleSourceForReviewSource(LANGLANG_XLSX_SOURCE),
        },
      ];
      const mergedReviews = scopeReviewsToTrades(reviews, mergedTrades.map((trade) => trade.id));
      const response: TradeResponse = {
        trades: queue,
        instruments: [...new Set(mergedTrades.map((trade) => trade.instrument))].sort(),
        configured: bitgetConfigured(),
        sources,
        ...tagPayload(reviewStore, mergedReviews),
      };
      send(res, 200, response);
    } catch (error) {
      send(res, 502, { error: error instanceof Error ? error.message : 'Failed to load trades' });
    }
  });

  server.middlewares.use('/api/reviews', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    const body = await readBody(req);
    const parsed = JSON.parse(body || '{}') as { tradeId?: string; tags?: string[]; note?: string; starred?: boolean; module?: string };
    if (!parsed.tradeId) return send(res, 400, { error: 'tradeId is required' });
    const review = reviewStore.saveReview({ tradeId: parsed.tradeId, tags: parsed.tags ?? [], note: parsed.note ?? '', starred: parsed.starred ?? false });
    send(res, 200, { review, ...tagPayload(reviewStore, scopedReviewsForModule(parsed.module)) });
  });

  server.middlewares.use('/api/tags/rename', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    const parsed = JSON.parse((await readBody(req)) || '{}') as { from?: string; to?: string; module?: string };
    const from = parsed.from?.trim() ?? '';
    const to = parsed.to?.trim() ?? '';
    if (!from || !to) return send(res, 400, { error: 'from and to are required' });
    const affected = reviewStore.renameTag(from, to);
    send(res, 200, { affected, ...tagPayload(reviewStore, scopedReviewsForModule(parsed.module)) });
  });

  server.middlewares.use('/api/tags/delete', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    const parsed = JSON.parse((await readBody(req)) || '{}') as { tag?: string; module?: string };
    const tag = parsed.tag?.trim() ?? '';
    if (!tag) return send(res, 400, { error: 'tag is required' });
    const affected = reviewStore.deleteTag(tag);
    send(res, 200, { affected, ...tagPayload(reviewStore, scopedReviewsForModule(parsed.module)) });
  });
}
