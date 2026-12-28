import type { ServerResponse } from 'node:http';
import type { ViteDevServer } from 'vite';
import {
  SCAN_SNAPSHOT_VERSION,
  type ScanSnapshot,
} from '../domain/scan-snapshot';
import {
  defaultScanParams,
  isMarketDataSource,
  isScanScope,
  type MarketDataSource,
  type ScanScope,
} from '../domain/scan-scope';
import type { CoinScanService } from './coin-scan-service';
import type { MarketHeatService } from './market-heat-service';
import { send } from './route-support';
import type { ScanSnapshotStore } from './scan-snapshot-store';

export type ScanRoutesDependencies = {
  defaultSource: MarketDataSource;
  coinScanServices: Record<MarketDataSource, CoinScanService>;
  marketHeatServices: Record<MarketDataSource, MarketHeatService>;
  /** Latest per-method scan snapshots; shared with the page's hydration GET. */
  scanSnapshots: Pick<ScanSnapshotStore, 'list' | 'save'>;
  /** Clock used for generated scan/save timestamps; injectable for tests. */
  now?: () => number;
};

/** Transient warning added to a computed result when its snapshot could not be saved. */
export const SCAN_SNAPSHOT_SAVE_WARNING = '本次结果未能保存，刷新后可能只看到上次结果';

function parseOptionalNumber(value: string | null): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function registerScanRoutes(server: ViteDevServer, deps: ScanRoutesDependencies): void {
  const { defaultSource, coinScanServices, marketHeatServices, scanSnapshots } = deps;
  const now = deps.now ?? (() => Date.now());

  /**
   * Persists a successful scan before answering. A persistence failure (or a
   * snapshot-validation failure) must not hide the already computed result:
   * the response stays 200 and carries a transient `snapshotWarning`, while
   * the store keeps its previous row when it could not be overwritten.
   */
  function saveAndSend(res: ServerResponse, result: object, build: () => ScanSnapshot): void {
    let warning: string | undefined;
    try {
      scanSnapshots.save(build());
    } catch (error) {
      console.warn('[scan-snapshot] failed to save scan snapshot:', error);
      warning = SCAN_SNAPSHOT_SAVE_WARNING;
    }
    send(res, 200, warning ? { ...result, snapshotWarning: warning } : result);
  }

  // Prefix matching requires config and snapshots BEFORE the broader scan route.
  server.middlewares.use('/api/scan/config', async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    send(res, 200, { source: defaultSource });
  });

  server.middlewares.use('/api/scan/snapshots', async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    try {
      send(res, 200, { snapshots: scanSnapshots.list() });
    } catch (error) {
      console.warn('[scan-snapshot] failed to load scan snapshots:', error);
      send(res, 500, { error: 'Failed to load scan snapshots' });
    }
  });

  server.middlewares.use('/api/scan', async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    const url = new URL(req.url ?? '', 'http://local');
    const method = url.searchParams.get('method') ?? '';
    const scopeParam = url.searchParams.get('scope');
    if (scopeParam !== null && scopeParam.trim() !== '' && !isScanScope(scopeParam)) {
      return send(res, 400, { error: 'Invalid scan parameters' });
    }
    const scope: ScanScope = scopeParam === null || scopeParam.trim() === '' ? 'crypto' : (scopeParam as ScanScope);
    const sourceParam = url.searchParams.get('source');
    const source: MarketDataSource = isMarketDataSource(sourceParam) ? sourceParam : defaultSource;
    if (method === 'heat') {
      if (scope !== 'crypto') {
        return send(res, 400, { error: 'Invalid scan parameters' });
      }
      const anchor = parseOptionalNumber(url.searchParams.get('anchor'));
      if (anchor !== undefined && anchor <= 0) {
        return send(res, 400, { error: 'Invalid scan parameters' });
      }
      try {
        const resolvedAnchor = anchor ?? now();
        const result = await marketHeatServices[source].computeHeat({ anchor: resolvedAnchor });
        // `scannedAt` belongs to the coin-scan heat response only, and is
        // generated before the payload doubles as the saved snapshot data.
        const scannedAt = new Date(now()).toISOString();
        const payload = { ...result, source, anchor: resolvedAnchor, scannedAt };
        saveAndSend(res, payload, () => ({
          version: SCAN_SNAPSHOT_VERSION,
          method: 'heat',
          scope: 'crypto',
          source,
          anchor: resolvedAnchor,
          anchorExplicit: anchor !== undefined,
          scannedAt,
          savedAt: new Date(now()).toISOString(),
          data: payload,
        }));
      } catch (error) {
        send(res, 502, { error: error instanceof Error ? error.message : 'Scan failed' });
      }
      return;
    }
    if (method === 'watch') {
      const anchor = parseOptionalNumber(url.searchParams.get('anchor'));
      if (anchor !== undefined && anchor <= 0) {
        return send(res, 400, { error: 'Invalid scan parameters' });
      }
      try {
        const result = await coinScanServices[source].scanWatch({ method: 'watch', source, anchor });
        saveAndSend(res, result, () => ({
          version: SCAN_SNAPSHOT_VERSION,
          method: 'watch',
          // The watch list crosses scopes and does not echo scope; the route's
          // resolved scope is the only snapshot metadata for it.
          scope,
          source,
          anchor: result.params.anchor as number,
          anchorExplicit: anchor !== undefined,
          scannedAt: result.scannedAt,
          savedAt: new Date(now()).toISOString(),
          data: result,
        }));
      } catch (error) {
        send(res, 502, { error: error instanceof Error ? error.message : 'Scan failed' });
      }
      return;
    }
    if (method !== 'shrink' && method !== 'box') {
      return send(res, 400, { error: 'Unsupported scan method' });
    }
    const scopeDefaults = defaultScanParams(source, scope);
    const topN = parseOptionalNumber(url.searchParams.get('topN'));
    const minQuoteVolume24h = parseOptionalNumber(url.searchParams.get('minQuoteVolume24h')) ?? scopeDefaults.minQuoteVolume24h;
    const anchor = parseOptionalNumber(url.searchParams.get('anchor'));
    if ((topN !== undefined && topN < 1) || minQuoteVolume24h < 0) {
      return send(res, 400, { error: 'Invalid scan parameters' });
    }
    if (anchor !== undefined && anchor <= 0) {
      return send(res, 400, { error: 'Invalid scan parameters' });
    }
    if (method === 'box') {
      const minRun = parseOptionalNumber(url.searchParams.get('minRun'));
      const maxRun = parseOptionalNumber(url.searchParams.get('maxRun'));
      const maxHeightRatio = parseOptionalNumber(url.searchParams.get('maxHeightRatio'));
      if (
        (minRun !== undefined && minRun < 3) ||
        (maxRun !== undefined && maxRun < 3) ||
        (maxRun !== undefined && minRun !== undefined && maxRun < minRun) ||
        (maxHeightRatio !== undefined && (maxHeightRatio <= 0 || maxHeightRatio > 2))
      ) {
        return send(res, 400, { error: 'Invalid scan parameters' });
      }
      try {
        send(
          res,
          200,
          await coinScanServices[source].scanBoxBrace({
            scope,
            source,
            minQuoteVolume24h,
            anchor,
            minRun,
            maxRun,
            maxHeightRatio,
          }),
        );
      } catch (error) {
        send(res, 502, { error: error instanceof Error ? error.message : 'Scan failed' });
      }
      return;
    }
    try {
      const result = await coinScanServices[source].scanShrink({
        method: 'shrink',
        scope,
        source,
        topN,
        minQuoteVolume24h,
        anchor,
      });
      saveAndSend(res, result, () => ({
        version: SCAN_SNAPSHOT_VERSION,
        method: 'shrink',
        scope,
        source,
        anchor: result.params.anchor as number,
        anchorExplicit: anchor !== undefined,
        scannedAt: result.scannedAt,
        savedAt: new Date(now()).toISOString(),
        data: result,
      }));
    } catch (error) {
      send(res, 502, { error: error instanceof Error ? error.message : 'Scan failed' });
    }
  });

  server.middlewares.use('/api/market-heat', async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    const url = new URL(req.url ?? '', 'http://local');
    const anchor = Number(url.searchParams.get('anchor'));
    const instrument = url.searchParams.get('instrument') ?? '';
    if (!Number.isFinite(anchor) || anchor <= 0) {
      return send(res, 400, { error: 'anchor is required' });
    }
    if (!instrument) {
      return send(res, 400, { error: 'instrument is required' });
    }
    try {
      const result = await marketHeatServices[defaultSource].computeHeat({ anchor, reviewInstrument: instrument });
      send(res, 200, result);
    } catch (error) {
      send(res, 502, { error: error instanceof Error ? error.message : 'Market heat failed' });
    }
  });
}
