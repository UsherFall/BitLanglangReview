import type { MarketClass } from './market-class';

/**
 * Which asset class a scan runs in.
 *
 * The split is by ASSET CLASS, not by data source — every scope reads the same
 * venues' candles. Crypto trades around the clock, while US/Korean equities are
 * only judged on their real trading sessions (`market-session.ts`) and closed
 * candles are dropped.
 *
 * 选品's heat method does not filter its pool by scope: the saved scope is the
 * form preference only (the heat pool stays the whole open market). Box-braces
 * (`box`) still filters its open pool by scope.
 */
export type ScanScope = 'crypto' | 'equity';

export const SCAN_SCOPES: readonly ScanScope[] = ['crypto', 'equity'];

/** Narrows an untrusted string (query param) to a `ScanScope`. */
export function isScanScope(value: string): value is ScanScope {
  return (SCAN_SCOPES as readonly string[]).includes(value);
}

/**
 * The scope an instrument belongs to. US and Korean equities are the only
 * session-gated classes in the pool, so they are the equity scope; everything
 * else — crypto, indices, commodities, and instruments whose class is unknown
 * (metadata outage) — belongs to the crypto scope, matching the pre-09/16
 * behaviour of treating an unclassified instrument as crypto.
 */
export function scanScopeOf(marketClass: MarketClass | undefined): ScanScope {
  return marketClass === 'US_EQUITY' || marketClass === 'KR_EQUITY' ? 'equity' : 'crypto';
}

/**
 * The market-data sources a scan can run against, and the default when neither
 * a request nor the server config picks one. Each source is wired with its own
 * tickers/candles/gate in `app-plugin.ts`; the scan picks one per REQUEST
 * (`/api/scan?source=…`), so the startup value is only the default selection —
 * not a hard binding.
 */
export const MARKET_DATA_SOURCES = ['binance', 'okx', 'bitget'] as const;

export type MarketDataSource = (typeof MARKET_DATA_SOURCES)[number];

export const DEFAULT_MARKET_DATA_SOURCE: MarketDataSource = 'bitget';

/** Narrows an untrusted value (query param / server config) to a `MarketDataSource`. */
export function isMarketDataSource(v: unknown): v is MarketDataSource {
  return (MARKET_DATA_SOURCES as readonly unknown[]).includes(v);
}

export type ScanParams = {
  /** Optional pool cap; only the box route's remaining validation reads this. */
  topN?: number;
  minQuoteVolume24h: number;
};

/**
 * Per-`source × scope` defaults for the remaining scan method (box): the box
 * route resolves its default `minQuoteVolume24h` from here when a request omits
 * it. Values are kept unchanged from the previous calibration (the same
 * 选品 defaults were shared before the legacy methods were removed).
 */
const SCAN_PARAM_DEFAULTS: Readonly<Record<MarketDataSource, Readonly<Record<ScanScope, ScanParams>>>> = {
  binance: {
    crypto: { minQuoteVolume24h: 10_000_000 },
    equity: { minQuoteVolume24h: 10_000_000 },
  },
  bitget: {
    crypto: { minQuoteVolume24h: 100_000 },
    equity: { minQuoteVolume24h: 3_000_000 },
  },
  okx: {
    crypto: { minQuoteVolume24h: 1_000_000 },
    equity: { minQuoteVolume24h: 1_000_000 },
  },
};

/** The defaults one `source × scope` pair runs with (see `SCAN_PARAM_DEFAULTS`). */
export function defaultScanParams(source: MarketDataSource, scope: ScanScope): ScanParams {
  return SCAN_PARAM_DEFAULTS[source][scope];
}
