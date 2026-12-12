import { mergeCandles, timeframeMs, type Candlestick } from '../domain/candlestick';
import { isMarketDataSource, type MarketDataSource } from '../domain/scan-scope';
import {
  isCompleteVisualAnalysisCandle,
  isValidVisualAnalysisBars,
  isVisualAnalysisTimeframe,
  type VisualCandleWindow,
  type VisualCandleWindowRequest,
} from '../domain/visual-analysis';
import type { CandleSource } from './market-data';

const VISUAL_CANDLE_PAGE_BARS = 90;

export type VisualCandleWindowErrorCode =
  | 'invalid_request'
  | 'no_data'
  | 'instrument_mismatch'
  | 'non_advancing_cursor'
  | 'paging_limit_exceeded'
  | 'discontinuous_window';

export class VisualCandleWindowError extends Error {
  constructor(readonly code: VisualCandleWindowErrorCode, message: string) {
    super(message);
    this.name = 'VisualCandleWindowError';
  }
}

export type VisualCandleWindowSources = Record<MarketDataSource, CandleSource>;

/**
 * Independent completed-at-anchor reader. It never delegates to /api/candles and
 * never changes the sources' review or Coin Scan behaviour.
 */
export class VisualCandleWindowReader {
  constructor(private readonly sources: VisualCandleWindowSources) {}

  async read(request: VisualCandleWindowRequest): Promise<VisualCandleWindow> {
    this.validateRequest(request);
    const candidates = request.source === 'bitget'
      ? await this.readBitget(request)
      : await this.readPaged(request);
    return this.finalize(request, candidates);
  }

  private validateRequest(request: VisualCandleWindowRequest): void {
    if (!isMarketDataSource(request.source) || !this.sources[request.source]) {
      throw new VisualCandleWindowError('invalid_request', 'Unknown visual-analysis Candle source');
    }
    if (!request.instrument || request.instrument !== request.instrument.trim()) {
      throw new VisualCandleWindowError('invalid_request', 'A native instrument is required');
    }
    if (!isVisualAnalysisTimeframe(request.timeframe)) {
      throw new VisualCandleWindowError('invalid_request', 'Unsupported visual-analysis timeframe');
    }
    if (!isValidVisualAnalysisBars(request.bars)) {
      throw new VisualCandleWindowError('invalid_request', 'Visual-analysis bars must be an integer from 1 to 500');
    }
    if (!Number.isFinite(request.anchor) || request.anchor <= 0) {
      throw new VisualCandleWindowError('invalid_request', 'Visual-analysis anchor must be a positive finite epoch-ms value');
    }
  }

  /** Bitget's existing opt-in pager owns its two-endpoint cursor semantics. */
  private async readBitget(request: VisualCandleWindowRequest): Promise<Candlestick[]> {
    return this.sources.bitget.getCandlesticks({
      instrument: request.instrument,
      timeframe: request.timeframe,
      anchor: request.anchor,
      direction: 'earlier',
      // One extra candidate covers an anchor-containing bar removed below.
      limit: request.bars + 1,
      refresh: true,
      allowPaging: true,
    });
  }

  /** OKX/Binance retain single-request semantics; this Reader owns the walk. */
  private async readPaged(request: VisualCandleWindowRequest): Promise<Candlestick[]> {
    let cursor = request.anchor;
    let candidates: Candlestick[] = [];
    const maxPages = Math.ceil((request.bars + 1) / VISUAL_CANDLE_PAGE_BARS) + 2;
    let pagesRead = 0;
    let stoppedByExchange = false;

    for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
      const completedCount = completedCandidates(candidates, request).length;
      if (completedCount >= request.bars) break;
      const limit = Math.min(VISUAL_CANDLE_PAGE_BARS, request.bars + 1 - completedCount);
      const page = await this.sources[request.source].getCandlesticks({
        instrument: request.instrument,
        timeframe: request.timeframe,
        anchor: cursor,
        direction: 'earlier',
        limit,
        refresh: true,
      });
      pagesRead += 1;
      if (page.length === 0) {
        stoppedByExchange = true;
        break;
      }

      // Do not admit a broken source's at/after-cursor rows into an older walk.
      const usable = page.filter((candle) => Number.isFinite(candle.timestamp) && candle.timestamp < cursor);
      if (usable.length === 0) {
        throw new VisualCandleWindowError('non_advancing_cursor', 'Candle source returned no row before the paging cursor');
      }
      const oldest = Math.min(...usable.map((candle) => candle.timestamp));
      if (oldest >= cursor) {
        throw new VisualCandleWindowError('non_advancing_cursor', 'Candle paging cursor did not move strictly into the past');
      }
      const known = new Set(candidates.map((candle) => candle.timestamp));
      if (usable.every((candle) => known.has(candle.timestamp))) {
        throw new VisualCandleWindowError('non_advancing_cursor', 'Candle source repeated a page without adding history');
      }
      candidates = mergeCandles([...candidates, ...usable]);
      cursor = oldest;
    }

    if (!stoppedByExchange && pagesRead >= maxPages && completedCandidates(candidates, request).length < request.bars) {
      throw new VisualCandleWindowError('paging_limit_exceeded', 'Candle paging exceeded its bounded page budget');
    }
    return candidates;
  }

  private finalize(request: VisualCandleWindowRequest, candidates: readonly Candlestick[]): VisualCandleWindow {
    for (const candle of candidates) {
      if (candle.instrument !== request.instrument || candle.timeframe !== request.timeframe) {
        throw new VisualCandleWindowError('instrument_mismatch', 'Candle source changed the native instrument or timeframe');
      }
    }

    const complete = completedCandidates(candidates, request);
    if (complete.length === 0) {
      throw new VisualCandleWindowError('no_data', 'No Candlestick was complete at the visual-analysis anchor');
    }
    const candles = complete.slice(-request.bars);
    const step = timeframeMs(request.timeframe);
    const lastTimestamp = candles[candles.length - 1].timestamp;

    // The newest completed bar is always in [anchor - 2*step, anchor - step].
    // Equality with the lower bound means the most recent complete bar is absent.
    if (request.anchor - lastTimestamp >= step * 2) {
      throw new VisualCandleWindowError('discontinuous_window', 'The newest completed Candlestick is missing at the analysis anchor');
    }
    for (let index = 1; index < candles.length; index += 1) {
      if (candles[index].timestamp - candles[index - 1].timestamp !== step) {
        throw new VisualCandleWindowError('discontinuous_window', 'The visual-analysis Candlestick window contains a data hole');
      }
    }

    return {
      candles,
      requestedBars: request.bars,
      actualBars: candles.length,
      firstTimestamp: candles[0].timestamp,
      lastTimestamp,
      warning: candles.length < request.bars ? 'insufficient_history' : undefined,
    };
  }
}

function completedCandidates(candidates: readonly Candlestick[], request: VisualCandleWindowRequest): Candlestick[] {
  return mergeCandles(candidates).filter((candle) => (
    isCompleteVisualAnalysisCandle(candle.timestamp, request.timeframe, request.anchor)
  ));
}
