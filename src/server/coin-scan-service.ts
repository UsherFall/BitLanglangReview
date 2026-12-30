import {
  SQUEEZE_LOOKBACKS,
  SQUEEZE_MAX_RUN,
  detectBoxBrace,
  type BoxBrace,
} from '../domain/box-brace';
import { isCandleInSession, isMarketOpen } from '../domain/market-session';
import { isScannable } from '../domain/scan-pool';
import { scanScopeOf, type MarketDataSource, type ScanScope } from '../domain/scan-scope';
import { timeframeMs } from './candlestick-service';
import type { CandleSource, Ticker, TickerSource } from './market-data';
import { binanceRateGate, type RateGate } from './http';

/** Concurrency cap for the per-instrument candle fetches. */
const SCAN_CONCURRENCY = 5;

/** Parameters of the box-braces method (see `detectBoxBrace`). */
export type BoxBraceScanParams = {
  scope?: ScanScope;
  /** Echoed only: the route resolves and validates the source. */
  source?: MarketDataSource;
  minQuoteVolume24h: number;
  /** Scan anchor (epoch ms); absent → now, and the candles are refreshed. */
  anchor?: number;
  /** Box length bounds and the height/travel ceiling, defaulted by `detectBoxBrace`. */
  minRun?: number;
  maxRun?: number;
  maxHeightRatio?: number;
};

/** One row of the box-braces scan. */
export type BoxBraceRow = {
  instrument: string;
  lastPrice: number;
  change24h: number;
  quoteVolume24h: number;
  /** 1-based rank inside this scan's open pool (24h volume order). */
  volumeRank: number;
  box: BoxBrace;
};

/** Response of the box-braces scan: the rows plus the scan's footnotes. */
export type BoxBraceScanResponse = {
  rows: BoxBraceRow[];
  params: BoxBraceScanParams & { scope: ScanScope; anchor: number };
  scannedAt: string;
  /** Open pool size the scan ran on. */
  scanned: number;
  warnings?: string[];
  skippedInstruments?: string[];
  failedInstruments?: string[];
  metadataUnavailable?: boolean;
};

/**
 * Whether a failed candle fetch must abort the WHOLE scan instead of being
 * isolated to its own instrument (10/13).
 *
 * Read off the gate, not the error message: a 418 means the IP is banned, and
 * firing more requests only prolongs the ban (`waitOutGate`'s rationale in
 * `http.ts`), so the scan stops right there. Every other failure — timeout,
 * network error, a 429 whose retries are exhausted, or an exchange business
 * error — is the instrument's own problem and never justifies dropping the
 * results of the hundreds of instruments that did fetch fine.
 */
function isIpBanned(gate: Pick<RateGate, 'reason'> | undefined): boolean {
  return gate?.reason() === '418';
}

export class CoinScanService {
  constructor(
    private readonly tickerSource: TickerSource,
    private readonly candleSource: CandleSource,
    private readonly rateLimitGate: Pick<RateGate, 'takeWarnings' | 'reason'> = binanceRateGate,
  ) {}

  /**
   * Box-braces scan (箱体蓄力): every open pool member gets ONE 1D read; the box
   * is detected on the bars up to the anchor, so the scan fires BEFORE a
   * breakout and never uses bars the reviewer could not have seen at that
   * anchor.
   *
   * The daily bar count is capped by `SQUEEZE_MAX_RUN` plus the move lookbacks,
   * which keeps it cheap: one request per instrument, no second stage.
   */
  async scanBoxBrace(params: BoxBraceScanParams): Promise<BoxBraceScanResponse> {
    this.rateLimitGate.takeWarnings();
    const tickers = await this.tickerSource.listTickers();
    const anchor = params.anchor ?? Date.now();
    const scope = params.scope ?? 'crypto';
    const rows: BoxBraceRow[] = [];
    const open: Ticker[] = [];
    const skippedInstruments: string[] = [];
    for (const ticker of tickers) {
      if (ticker.quoteVolume24h < params.minQuoteVolume24h) continue;
      if (!isScannable(ticker.marketClass)) continue;
      if (scanScopeOf(ticker.marketClass) !== scope) continue;
      if (isMarketOpen(ticker.marketClass ?? 'CRYPTO', anchor)) open.push(ticker);
      else skippedInstruments.push(ticker.instrument);
    }
    // One 1D read per instrument, no second stage: a failed fetch is the
    // instrument's own problem and is isolated to that instrument.
    const order = new Map(open.map((ticker, index) => [ticker, index + 1] as const));
    const failedInstruments = new Set<string>();
    const fetched = await mapLimit(open, SCAN_CONCURRENCY, async (ticker) => {
      try {
        return { ticker, box: await this.boxBraceOf(ticker, anchor, params) };
      } catch (error) {
        if (isIpBanned(this.rateLimitGate)) throw error;
        failedInstruments.add(ticker.instrument);
        return { ticker, box: null };
      }
    });
    for (const { ticker, box } of fetched) {
      if (box === null) continue;
      rows.push({
        instrument: ticker.instrument,
        lastPrice: ticker.lastPrice,
        change24h: ticker.change24h,
        quoteVolume24h: ticker.quoteVolume24h,
        volumeRank: order.get(ticker) ?? 0,
        box,
      });
    }
    // Tightest box first: `squeeze` is a ratio, so it orders across coins of any
    // size. Ties keep the pool order (24h volume), because `Array#sort` is stable.
    rows.sort((a, b) => a.box.squeeze - b.box.squeeze);
    const response: BoxBraceScanResponse = {
      rows,
      params: { ...params, scope, anchor },
      scannedAt: new Date().toISOString(),
      scanned: open.length,
    };
    if (this.tickerSource.metadataAvailable?.() === false) response.metadataUnavailable = true;
    if (skippedInstruments.length > 0) response.skippedInstruments = skippedInstruments;
    if (failedInstruments.size > 0) response.failedInstruments = [...failedInstruments];
    const warnings = this.rateLimitGate.takeWarnings();
    if (warnings.length > 0) response.warnings = warnings;
    return response;
  }

  /** Reads the 1D history this method can see and returns the box, or null. */
  private async boxBraceOf(ticker: Ticker, anchor: number, params: BoxBraceScanParams): Promise<BoxBrace | null> {
    // The window the detector needs: the box plus the widest move lookback.
    const limit = SQUEEZE_MAX_RUN + Math.max(...SQUEEZE_LOOKBACKS) + 10;
    const step = timeframeMs('1D');
    const candles = await this.candleSource.getCandlesticks({
      instrument: ticker.instrument,
      timeframe: '1D',
      anchor,
      direction: 'earlier',
      limit,
      refresh: params.anchor === undefined,
      // Paging ON: venues that cap a page at 90 daily bars need 2 pages for this.
      allowPaging: true,
    });
    const completed = candles.filter((candle) => candle.timestamp + step <= anchor);
    const marketClass = ticker.marketClass ?? 'CRYPTO';
    const tradable = completed.filter((candle) => isCandleInSession(marketClass, candle.timestamp, step));
    return detectBoxBrace(tradable, {
      minRun: params.minRun,
      maxRun: params.maxRun,
      maxHeightRatio: params.maxHeightRatio,
    });
  }
}

/** Runs `mapper` over `items` with at most `concurrency` in-flight promises. */
async function mapLimit<T, R>(items: readonly T[], concurrency: number, mapper: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await mapper(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}
