import { afterEach, describe, expect, it } from 'vitest';
import { LANGLANG_XLSX_SOURCE } from '../src/domain/review-source';
import type { Trade } from '../src/domain/trade';
import { registerReviewRoutes, type ReviewRoutesDependencies } from '../src/server/review-routes';
import { ReviewStore } from '../src/server/review-store';
import { captureRoutes, invokeRoute } from './route-test-utils';

let store: ReviewStore | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
});

const XLSX_ID = 'a'.repeat(64);
const XLSX_TRADE = makeTrade({
  id: XLSX_ID,
  instrument: 'BTC-USDT-SWAP',
  // 浪浪 xlsx 的 sourceNote 是工作簿「备注」列，不是来源标识。
  sourceNote: '多次卖出',
  entryTime: '2024-05-21T10:00:00.000+08:00',
  exitTime: '2024-05-21T10:05:00.000+08:00',
  profit: -10,
});
const MY_BITGET_TRADE = makeTrade({
  id: 'bg-1',
  instrument: 'ETH-USDT-SWAP',
  sourceNote: 'bitget:history-position',
  entryTime: '2026-07-01T10:00:00.000+08:00',
  exitTime: '2026-07-01T11:00:00.000+08:00',
  profit: 190,
});
const BCOIN_BINANCE_TRADE = makeTrade({
  id: 'bc-binance',
  instrument: '1000PEPEUSDT',
  sourceNote: 'bcoin:Bit害害/Binance-3',
  entryTime: '2025-08-05T01:02:03.000+08:00',
  exitTime: '2025-08-05T01:02:03.000+08:00',
  profit: 5,
});
const BCOIN_BITGET_TRADE = makeTrade({
  id: 'bc-bitget',
  instrument: 'BTCUSDT',
  sourceNote: 'bcoin:Bit害害/Bitget-4',
  entryTime: '2026-12-26T10:10:38.000+08:00',
  exitTime: '2026-12-26T10:10:38.000+08:00',
  profit: 56.41,
});

function register(overrides: Partial<ReviewRoutesDependencies> = {}) {
  store = new ReviewStore(':memory:');
  const deps: ReviewRoutesDependencies = {
    trades: [XLSX_TRADE],
    reviewStore: store,
    loadMyBitgetTrades: () => [MY_BITGET_TRADE],
    loadBcoinTrades: () => [BCOIN_BINANCE_TRADE, BCOIN_BITGET_TRADE],
    bitgetConfigured: () => true,
    scopedReviewsForModule: (module) => {
      if (module === 'paper') return store!.listReviews().filter((review) => review.tradeId.startsWith('paper:'));
      // app-plugin's real scoping: trade/bitget = all merged ids.
      return store!.listReviews();
    },
    ...overrides,
  };
  const { handlers, order } = captureRoutes((server) => registerReviewRoutes(server, deps));
  return { handlers, order, handler: handlers.get('/api/trades')! };
}

describe('registerReviewRoutes', () => {
  it('registers the review workflow in order and composes a scoped save response', async () => {
    const { handlers, order } = register();
    expect(order).toEqual(['/api/trades', '/api/reviews', '/api/tags/rename', '/api/tags/delete']);

    const saved = await invokeRoute(handlers.get('/api/reviews')!, {
      method: 'POST',
      body: { tradeId: 'paper:BTCUSDT:2024-05-21 10:00:position-1', tags: ['zeta', 'alpha'], note: '', module: 'paper' },
    });
    expect(saved.status).toBe(200);
    expect(saved.json.review.tradeId).toBe('paper:BTCUSDT:2024-05-21 10:00:position-1');
    expect(saved.json.tags).toEqual(['alpha', 'zeta']);
    expect(saved.json.tagCounts).toEqual({ alpha: 1, zeta: 1 });
    expect(saved.headers['content-type']).toBe('application/json; charset=utf-8');

    const wrongMethod = await invokeRoute(handlers.get('/api/reviews')!, { method: 'GET' });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.json).toEqual({ error: 'Method not allowed' });
  });

  it('defaults the merged queue to 个人 · Bitget and lists every source with its count and chart venue', async () => {
    const { handler } = register();
    const response = await invokeRoute(handler);

    expect(response.status).toBe(200);
    // The product default: only my own Bitget positions.
    expect(response.json.trades.map((trade: { id: string }) => trade.id)).toEqual(['bg-1']);
    expect(response.json.trades[0].candleSource).toBe('bitget');
    // The dropdown lists 个人, the 高手 accounts, and 浪浪's xlsx — each with its own venue.
    expect(response.json.sources).toEqual([
      { key: 'bitget:history-position', label: '个人 · Bitget', count: 1, candleSource: 'bitget' },
      { key: 'bcoin:Bit害害/Binance-3', label: 'Bit害害 · Binance-3', count: 1, candleSource: 'binance-only' },
      { key: 'bcoin:Bit害害/Bitget-4', label: 'Bit害害 · Bitget-4', count: 1, candleSource: 'bitget' },
      { key: LANGLANG_XLSX_SOURCE, label: '浪浪 · 交割单', count: 1, candleSource: 'okx' },
    ]);
    expect(response.json.instruments).toEqual(['1000PEPEUSDT', 'BTC-USDT-SWAP', 'BTCUSDT', 'ETH-USDT-SWAP']);
    expect(response.json.configured).toBe(true);
  });

  it('filters by 来源: all sources, 浪浪 xlsx, and each 高手 account', async () => {
    const { handler } = register();

    const all = await invokeRoute(handler, { url: '/?source=all' });
    // Merged chronological order (entry time ascending), each with the venue its origin requires.
    expect(all.json.trades.map((trade: { id: string; candleSource: string }) => [trade.id, trade.candleSource])).toEqual([
      [XLSX_ID, 'okx'],
      ['bc-binance', 'binance-only'],
      ['bg-1', 'bitget'],
      ['bc-bitget', 'bitget'],
    ]);

    const xlsx = await invokeRoute(handler, { url: '/?source=xlsx%3Alanglang' });
    expect(xlsx.json.trades.map((trade: { id: string }) => trade.id)).toEqual([XLSX_ID]);
    expect(xlsx.json.trades[0].candleSource).toBe('okx');

    const bitget4 = await invokeRoute(handler, { url: '/?source=bcoin%3ABit%E5%AE%B3%E5%AE%B3%2FBitget-4' });
    expect(bitget4.json.trades.map((trade: { id: string }) => trade.id)).toEqual(['bc-bitget']);
    expect(bitget4.json.trades[0].candleSource).toBe('bitget');

    // Filtering by a 备注 value (not a source key) matches nothing.
    const note = await invokeRoute(handler, { url: '/?source=%E5%A4%9A%E6%AC%A1%E5%8D%96%E5%87%BA' });
    expect(note.json.trades).toEqual([]);
  });

  it('scopes tag counts to the whole merged module (all three sources), independent of the 来源 filter', async () => {
    const { handler, handlers } = register();
    store!.saveReview({ tradeId: 'bg-1', tags: ['我的标签'], note: '' });
    store!.saveReview({ tradeId: XLSX_ID, tags: ['浪浪标签'], note: '' });
    store!.saveReview({ tradeId: 'bc-binance', tags: ['高手标签'], note: '' });

    const all = await invokeRoute(handler, { url: '/?source=all' });
    expect(all.json.tags).toEqual(['我的标签', '浪浪标签', '高手标签'].sort());
    expect(all.json.tagCounts).toEqual({ 我的标签: 1, 浪浪标签: 1, 高手标签: 1 });

    // Same counts while viewing only one source: tag counts are module-scoped,
    // exactly like the pre-merge modules (not chased by queue filters).
    const mine = await invokeRoute(handler);
    expect(mine.json.tagCounts).toEqual({ 我的标签: 1, 浪浪标签: 1, 高手标签: 1 });

    // Saving from the UI sends module=trade and gets the merged tag payload back.
    const saved = await invokeRoute(handlers.get('/api/reviews')!, {
      method: 'POST',
      body: { tradeId: 'bc-bitget', tags: ['高手标签', '新标签'], note: '检查', module: 'trade' },
    });
    expect(saved.json.review.tradeId).toBe('bc-bitget');
    expect(saved.json.tagCounts).toEqual({ 我的标签: 1, 浪浪标签: 1, 高手标签: 2, 新标签: 1 });
  });

  it('reports unconfigured Bitget with no 个人 positions while keeping the 高手 sources available', async () => {
    const { handler } = register({ loadMyBitgetTrades: () => [], bitgetConfigured: () => false });

    const response = await invokeRoute(handler, { url: '/?source=all' });

    expect(response.json.configured).toBe(false);
    expect(response.json.trades.map((trade: { id: string }) => trade.id)).toEqual([XLSX_ID, 'bc-binance', 'bc-bitget']);
    expect(response.json.sources[0]).toEqual({ key: 'bitget:history-position', label: '个人 · Bitget', count: 0, candleSource: 'bitget' });
  });

  it('rejects non-GET queue requests', async () => {
    const { handler } = register();
    const response = await invokeRoute(handler, { method: 'POST' });
    expect(response.status).toBe(405);
  });
});

function makeTrade(overrides: Partial<Trade> & Pick<Trade, 'id'>): Trade {
  return {
    sequence: 1,
    instrument: 'BTC-USDT-SWAP',
    direction: '多',
    leverage: 10,
    margin: 100,
    entryPrice: 100,
    exitPrice: 110,
    returnRate: 0.1,
    profit: 10,
    turnover: 1000,
    size: 1,
    maxPositionValue: 1000,
    fee: 1,
    entryTime: '2026-01-01T00:00:00.000+08:00',
    exitTime: '2026-01-01T01:00:00.000+08:00',
    holdingMinutes: 60,
    amplitude: null,
    sourceNote: '',
    ...overrides,
  };
}
