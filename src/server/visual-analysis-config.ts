import type { MarketDataSource } from '../domain/scan-scope';
import type { VisualBaselineAssetId, VisualBaselineMapping } from '../domain/visual-analysis';

/**
 * Explicit same-source mappings from the public-metadata probe. Null means the
 * venue has no confirmed mapping; it is not a request to guess SPX/Nasdaq names.
 */
const BASELINE_INSTRUMENTS: Readonly<Record<MarketDataSource, Readonly<Record<VisualBaselineAssetId, string | null>>>> = {
  binance: { bitcoin: 'BTCUSDT', gold: 'XAUUSDT', nasdaq: null },
  bitget: { bitcoin: 'BTCUSDT', gold: 'XAUUSDT', nasdaq: 'NDX100USDT' },
  okx: { bitcoin: 'BTC-USDT-SWAP', gold: 'XAU-USDT-SWAP', nasdaq: 'US100-USDT-SWAP' },
};

const BASELINE_ASSETS: readonly VisualBaselineAssetId[] = ['bitcoin', 'gold', 'nasdaq'];

export function visualBaselineMappings(source: MarketDataSource): VisualBaselineMapping[] {
  return BASELINE_ASSETS.map((asset) => ({
    asset,
    source,
    instrument: BASELINE_INSTRUMENTS[source][asset],
  }));
}
