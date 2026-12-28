import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { scopeReviewsToPaperRounds } from '../domain/paper-round';
import { scopeReviewsToTrades, type TradeReview } from '../domain/review';
import { loginBcoin, loadBcoinSession } from './bcoin-auth';
import { bcoinDataDir, bcoinDataSyncedAt, loadBcoinTrades } from './bcoin-data';
import { registerBcoinSyncRoutes } from './bcoin-sync-routes';
import { runBcoinSync } from './bcoin-sync';
import {
  DEFAULT_MARKET_DATA_SOURCE,
  isMarketDataSource,
  type MarketDataSource,
} from '../domain/scan-scope';
import { BinanceCandleSource } from './binance-candles';
import { BitgetCandleSource, purgeBitgetCandleCacheOnce } from './bitget-candles';
import { bitgetInstrumentMetadata } from './bitget-instrument-metadata';
import { BitgetTickerSource } from './bitget-tickers';
import { resolveDataPath } from './data-root';
import { binanceInstrumentMetadata } from './binance-instrument-metadata';
import { BinanceTickerSource } from './binance-tickers';
import { BitgetClient } from './bitget-client';
import { clearBitgetKeys, loadBitgetKeys, saveBitgetKeys } from './bitget-keys';
import { BitgetPositionStore } from './bitget-position-store';
import { loadOwnBitgetTrades } from './bitget-trades';
import type { Trade } from '../domain/trade';
import { registerBitgetRoutes, type BitgetRoutesDependencies } from './bitget-routes';
import { BitgetSyncService } from './bitget-sync';
import { CandlestickService } from './candlestick-service';
import { registerCandleRoutes, registerDrawingRoutes, type ChartRoutesDependencies } from './chart-routes';
import { CoinScanService } from './coin-scan-service';
import { CandlestickStore } from './candlestick-store';
import { CapitalFlowService } from './capital-flow-service';
import { registerCapitalFlowRoutes } from './capital-flow-routes';
import { DrawingStore } from './drawing-store';
import { FreeReplaySessionStore } from './free-replay-session-store';
import { registerFreeReplayInstrumentRoutes, registerFreeReplaySessionRoutes } from './free-replay-routes';
import { MarketHeatService } from './market-heat-service';
import { OkxInstrumentService } from './okx-instrument-service';
import { OkxTickerSource } from './okx-tickers';
import { PiVisualAgentRunner } from './pi-visual-agent';
import { ReviewStore } from './review-store';
import { registerReviewRoutes } from './review-routes';
import { registerScanRoutes } from './scan-routes';
import { ScanSnapshotStore } from './scan-snapshot-store';
import { loadTradesFromWorkbook } from './trade-import';
import { VisualAnalysisRunService } from './visual-analysis-service';
import { VisualAnalysisStore } from './visual-analysis-store';
import { registerVisualAnalysisRoutes } from './visual-analysis-routes';
import { VisualCandleWindowReader } from './visual-candle-window';
import { VisualChartRenderer } from './visual-chart-renderer';
import { binanceRateGate, bitgetMarketRateGate, type RateGate } from './http';
import type { CandleSource, TickerSource } from './market-data';

const workbookPath = findSourceWorkbook();

export type TradingReviewApiPluginOptions = {
  /** Coin-scan ticker + candle data source. Defaults to `MARKET_DATA_SOURCE`, then Bitget. */
  marketDataSource?: MarketDataSource;
};

export function tradingReviewApiPlugin(options: TradingReviewApiPluginOptions = {}): Plugin {
  let visualAnalysisService: VisualAnalysisRunService | undefined;
  let scanSnapshotStore: ScanSnapshotStore | undefined;
  return {
    name: 'trading-review-api',
    async closeBundle() {
      // Vite awaits closeBundle during server.close(). The direct httpServer
      // listener below covers callers that close only the listening socket.
      await visualAnalysisService?.dispose();
      visualAnalysisService = undefined;
      scanSnapshotStore?.close();
      scanSnapshotStore = undefined;
    },
    configureServer(server) {
      fs.mkdirSync(resolveDataPath(), { recursive: true });
      const trades = loadTradesFromWorkbook(workbookPath);
      const reviewStore = new ReviewStore(resolveDataPath('review.sqlite'));
      const candleStore = new CandlestickStore(resolveDataPath('review.sqlite'));
      // One-time cache purge: the marker makes this a per-database operation.
      purgeBitgetCandleCacheOnce(candleStore);
      const candleService = new CandlestickService(candleStore);
      // Startup default only; scan resolves its source again per request.
      const requestedSource = options.marketDataSource ?? process.env.MARKET_DATA_SOURCE;
      const defaultSource: MarketDataSource = isMarketDataSource(requestedSource) ? requestedSource : DEFAULT_MARKET_DATA_SOURCE;

      const binanceTickerSource = new BinanceTickerSource(undefined, binanceInstrumentMetadata());
      const binanceCandleSource = new BinanceCandleSource(candleStore);
      const bitgetTickerSource = new BitgetTickerSource(undefined, bitgetInstrumentMetadata());
      const bitgetCandleSource = new BitgetCandleSource(candleStore);
      const okxTickerSource = new OkxTickerSource();
      // One ticker/candle/gate trio per source. OKX shares Binance's gate.
      const marketSources: Record<MarketDataSource, { tickerSource: TickerSource; candleSource: CandleSource; gate: RateGate; dailyGrid: 'utc' | 'shanghai' }> = {
        binance: { tickerSource: binanceTickerSource, candleSource: binanceCandleSource, gate: binanceRateGate, dailyGrid: 'utc' },
        okx: { tickerSource: okxTickerSource, candleSource: candleService, gate: binanceRateGate, dailyGrid: 'shanghai' },
        bitget: { tickerSource: bitgetTickerSource, candleSource: bitgetCandleSource, gate: bitgetMarketRateGate, dailyGrid: 'shanghai' },
      };
      const drawingStore = new DrawingStore(resolveDataPath('review.sqlite'));
      const scanSnapshots = new ScanSnapshotStore(resolveDataPath('review.sqlite'));
      scanSnapshotStore = scanSnapshots;
      const coinScanServices = buildPerSource((source) => {
        const { tickerSource, candleSource, gate } = marketSources[source];
        return new CoinScanService(tickerSource, candleSource, gate, drawingStore);
      });
      const marketHeatServices = buildPerSource((source) => {
        const { tickerSource, candleSource, gate, dailyGrid } = marketSources[source];
        return new MarketHeatService(tickerSource, candleSource, gate, dailyGrid);
      });
      const freeReplaySessionStore = new FreeReplaySessionStore(resolveDataPath('review.sqlite'));
      const bitgetPositionStore = new BitgetPositionStore(resolveDataPath('review.sqlite'));
      const okxInstrumentService = new OkxInstrumentService();

      // 交易复盘 is ONE module spanning 浪浪 xlsx + 个人 Bitget 仓位 + 币coin
      // 订阅高手(Bit害害)操作: tag counts cover all three (module-scoped, like
      // every module before), while tag NAMES stay global. `bitget` remains a
      // legacy alias so an already-open old tab's save still lands in the scope.
      const loadMyBitgetTrades = (): Trade[] => (loadBitgetKeys() === null ? [] : loadOwnBitgetTrades(bitgetPositionStore));
      const loadBcoinQueueTrades = (): Trade[] => loadBcoinTrades();
      const scopedReviewsForModule = (module?: string): TradeReview[] => {
        const allReviews = reviewStore.listReviews();
        if (module === 'paper') return scopeReviewsToPaperRounds(allReviews);
        if (module === 'trade' || module === 'bitget') {
          const ids = [
            ...trades.map((trade) => trade.id),
            ...loadMyBitgetTrades().map((trade) => trade.id),
            ...loadBcoinQueueTrades().map((trade) => trade.id),
          ];
          return scopeReviewsToTrades(allReviews, ids);
        }
        return allReviews;
      };

      // Registration order is an HTTP contract (Connect prefix matching), not
      // incidental file layout. Keep it in sync with the workflow Modules.
      registerReviewRoutes(server, {
        trades,
        reviewStore,
        scopedReviewsForModule,
        loadMyBitgetTrades,
        loadBcoinTrades: loadBcoinQueueTrades,
        bitgetConfigured: () => loadBitgetKeys() !== null,
      });
      registerFreeReplayInstrumentRoutes(server, {
        createBinanceInstruments: binanceInstrumentMetadata,
        okxInstruments: okxInstrumentService,
        bitgetSymbols: async () => (await bitgetTickerSource.listTickers()).map((ticker) => ticker.instrument),
      });

      const chartDependencies: ChartRoutesDependencies = {
        candleService,
        binanceCandleSource,
        bitgetCandleSource,
        binanceMetadata: binanceInstrumentMetadata,
        drawingStore,
      };
      registerCandleRoutes(server, chartDependencies);
      registerDrawingRoutes(server, chartDependencies);

      registerFreeReplaySessionRoutes(server, { freeReplaySessionStore, reviewStore, scopedReviewsForModule });
      registerScanRoutes(server, { defaultSource, coinScanServices, marketHeatServices, scanSnapshots });

      const bitgetDependencies: BitgetRoutesDependencies = {
        bitgetPositionStore,
        keys: { load: loadBitgetKeys, save: saveBitgetKeys, clear: clearBitgetKeys },
        createSyncService: (keys) => new BitgetSyncService(new BitgetClient(keys), bitgetPositionStore),
      };
      registerBitgetRoutes(server, bitgetDependencies);

      // 订阅实盘（币coin）登录/同步 — the fetcher's arm64 native lib runs via
      // WSL+qemu on Windows; see src/server/bcoin-sync.ts.
      registerBcoinSyncRoutes(server, {
        login: (phone, password) => loginBcoin(phone, password),
        loadSession: () => loadBcoinSession(),
        sync: () => runBcoinSync(bcoinDataDir()),
        syncedAt: () => bcoinDataSyncedAt(),
      });

      // 资金面 feeds the review-detail panel from two keyless public series
      // (DefiLlama USDT+USDC supply and Alternative.me F&G). It is derived on
      // demand and never persisted; registration stays before visual analysis
      // so that the existing "visual last" route order remains intact.
      const capitalFlowService = new CapitalFlowService();
      registerCapitalFlowRoutes(server, { getFlow: (anchor) => capitalFlowService.getFlow(anchor) });

      // Visual analysis is deliberately appended after every existing route.
      // Constructing the Renderer does not launch Chromium; its first render does.
      const visualAnalysisStore = new VisualAnalysisStore(resolveDataPath('review.sqlite'));
      const visualAnalysisRenderer = new VisualChartRenderer();
      const visualAnalysisRunner = new PiVisualAgentRunner({ cwd: process.cwd() });
      const visualCandleReader = new VisualCandleWindowReader({
        binance: binanceCandleSource,
        okx: candleService,
        bitget: bitgetCandleSource,
      });
      visualAnalysisService = new VisualAnalysisRunService({
        store: visualAnalysisStore,
        candleReader: visualCandleReader,
        renderer: visualAnalysisRenderer,
        runner: visualAnalysisRunner,
      });
      registerVisualAnalysisRoutes(server, { service: visualAnalysisService });
      server.httpServer?.once('close', () => {
        void visualAnalysisService?.dispose();
        scanSnapshots.close();
      });
    },
  };
}

/** Builds one value per market-data source with exhaustive keys. */
function buildPerSource<T>(build: (source: MarketDataSource) => T): Record<MarketDataSource, T> {
  return {
    binance: build('binance'),
    okx: build('okx'),
    bitget: build('bitget'),
  };
}

function findSourceWorkbook(): string {
  const xlsx = fs.readdirSync(process.cwd()).find((name) => name.toLowerCase().endsWith('.xlsx'));
  if (!xlsx) throw new Error('No source workbook found in the project folder.');
  return path.resolve(xlsx);
}
