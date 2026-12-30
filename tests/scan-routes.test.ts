import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketHeatResult } from '../src/domain/market-heat';
import {
  SCAN_SNAPSHOT_VERSION,
  isScanSnapshot,
  type ScanSnapshot,
  type ScanSnapshots,
} from '../src/domain/scan-snapshot';
import type { MarketDataSource, ScanScope } from '../src/domain/scan-scope';
import {
  SCAN_SNAPSHOT_SAVE_WARNING,
  registerScanRoutes,
  type ScanRoutesDependencies,
} from '../src/server/scan-routes';
import { ScanSnapshotStore } from '../src/server/scan-snapshot-store';
import { captureRoutes, invokeRoute } from './route-test-utils';

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0);
const NOW_ISO = new Date(NOW).toISOString();
const LIVE_ANCHOR = NOW - 3_600_000;
const SCANNED_AT = new Date(NOW - 2_000).toISOString();

type BoxParams = {
  scope: ScanScope;
  source: MarketDataSource;
  minQuoteVolume24h: number;
  anchor?: number;
  minRun?: number;
  maxRun?: number;
  maxHeightRatio?: number;
};

type HeatParams = { anchor: number; reviewInstrument?: string };

function heatResult(): MarketHeatResult {
  return {
    tier: 'neutral',
    stats: { poolSize: 0, coveredCount: 0, medianChangePct: 0, upCount: 0, downCount: 0, volatileCount: 0 },
    topGainers: [],
    topLosers: [],
    reviewCoin: null,
    skipped: { closedCount: 0, noDataCount: 0, unmappedReviewInstrument: false },
    warnings: [],
  };
}

type HarnessOptions = {
  now?: () => number;
  saveError?: Error;
  listError?: Error;
  scanSnapshots?: Pick<ScanSnapshotStore, 'list' | 'save'>;
};

function harness(options: HarnessOptions = {}) {
  const save = vi.fn((_snapshot: ScanSnapshot) => {});
  const list = vi.fn((): ScanSnapshots => ({}));
  const { saveError, listError } = options;
  if (saveError) save.mockImplementation(() => { throw saveError; });
  if (listError) list.mockImplementation(() => { throw listError; });

  const scanBoxBrace = vi.fn(async (params: BoxParams) => ({
    rows: [],
    params: { ...params, anchor: params.anchor ?? LIVE_ANCHOR },
    scannedAt: SCANNED_AT,
  }));
  const computeHeat = vi.fn(async (_params: HeatParams) => heatResult());

  const coinScanServices = {
    binance: { scanBoxBrace },
    okx: { scanBoxBrace },
    bitget: { scanBoxBrace },
  } as unknown as ScanRoutesDependencies['coinScanServices'];
  const marketHeatServices = {
    binance: { computeHeat },
    okx: { computeHeat },
    bitget: { computeHeat },
  } as unknown as ScanRoutesDependencies['marketHeatServices'];

  const deps: ScanRoutesDependencies = {
    defaultSource: 'bitget',
    coinScanServices,
    marketHeatServices,
    scanSnapshots: options.scanSnapshots ?? { list, save },
    now: options.now ?? (() => NOW),
  };
  return { deps, scanBoxBrace, computeHeat, save, list };
}

function routesFor(h: ReturnType<typeof harness>) {
  return captureRoutes((server) => registerScanRoutes(server, h.deps));
}

describe('registerScanRoutes', () => {
  it('registers config, snapshots, scan and market-heat in prefix-safe order and answers config locally', async () => {
    const h = harness();
    const { handlers, order } = routesFor(h);
    expect(order).toEqual(['/api/scan/config', '/api/scan/snapshots', '/api/scan', '/api/market-heat']);

    const config = await invokeRoute(handlers.get('/api/scan/config')!);
    expect(config.status).toBe(200);
    expect(config.json).toEqual({ source: 'bitget' });
    expect(h.computeHeat).not.toHaveBeenCalled();
    expect(h.scanBoxBrace).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();

    const rejectedConfig = await invokeRoute(handlers.get('/api/scan/config')!, { method: 'POST' });
    expect(rejectedConfig.status).toBe(405);
    expect(rejectedConfig.json).toEqual({ error: 'Method not allowed' });
  });

  it('rejects non-GET scan requests without calling a service or saving', async () => {
    const h = harness();
    const { handlers } = routesFor(h);

    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const response = await invokeRoute(handlers.get('/api/scan')!, { method, url: '/?method=heat&anchor=123' });
      expect(response.status, method).toBe(405);
      expect(response.json, method).toEqual({ error: 'Method not allowed' });
    }
    expect(h.computeHeat).not.toHaveBeenCalled();
    expect(h.scanBoxBrace).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('answers GET /api/scan/snapshots with the store contents and rejects every non-GET method', async () => {
    const h = harness();
    const saved = { heat: { marker: 'saved' } } as unknown as ScanSnapshots;
    h.list.mockReturnValue(saved);
    const { handlers } = routesFor(h);

    const response = await invokeRoute(handlers.get('/api/scan/snapshots')!);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(response.json).toEqual({ snapshots: saved });
    expect(h.list).toHaveBeenCalledTimes(1);

    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const rejected = await invokeRoute(handlers.get('/api/scan/snapshots')!, { method });
      expect(rejected.status).toBe(405);
      expect(rejected.json).toEqual({ error: 'Method not allowed' });
    }
    expect(h.list).toHaveBeenCalledTimes(1);
    expect(h.save).not.toHaveBeenCalled();
  });

  it('turns a snapshot read failure into a readable 500 without writing anything', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const h = harness({ listError: new Error('database is locked') });
      const { handlers } = routesFor(h);

      const response = await invokeRoute(handlers.get('/api/scan/snapshots')!);
      expect(response.status).toBe(500);
      expect(response.json).toEqual({ error: 'Failed to load scan snapshots' });
      expect(h.save).not.toHaveBeenCalled();
      expect(h.list).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('answers heat scans in both crypto and equity scopes and records the request scope in the snapshot', async () => {
    const h = harness({ now: () => NOW });
    const { handlers } = routesFor(h);
    const scan = (url: string) => invokeRoute(handlers.get('/api/scan')!, { url });

    const equity = await scan('/?method=heat&scope=equity&source=okx&anchor=123');
    expect(equity.status).toBe(200);
    expect(h.computeHeat).toHaveBeenCalledWith({ anchor: 123 });
    const equityPayload = { ...heatResult(), source: 'okx', anchor: 123, scannedAt: NOW_ISO };
    expect(equity.json).toEqual(equityPayload);
    expect(equity.json.scope).toBeUndefined();
    expect(equity.json.snapshotWarning).toBeUndefined();
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.save.mock.calls[0][0]).toEqual({
      version: SCAN_SNAPSHOT_VERSION,
      method: 'heat',
      scope: 'equity',
      source: 'okx',
      anchor: 123,
      anchorExplicit: true,
      scannedAt: NOW_ISO,
      savedAt: NOW_ISO,
      data: equityPayload,
    });
    expect(isScanSnapshot(h.save.mock.calls[0][0])).toBe(true);

    const crypto = await scan('/?method=heat&scope=crypto&source=binance&anchor=456');
    expect(crypto.status).toBe(200);
    expect(h.computeHeat).toHaveBeenLastCalledWith({ anchor: 456 });
    expect(crypto.json).toEqual({ ...heatResult(), source: 'binance', anchor: 456, scannedAt: NOW_ISO });
    expect(h.save.mock.calls[1][0]).toMatchObject({
      version: SCAN_SNAPSHOT_VERSION,
      method: 'heat',
      scope: 'crypto',
      source: 'binance',
      anchor: 456,
      anchorExplicit: true,
      scannedAt: NOW_ISO,
      savedAt: NOW_ISO,
    });
    expect(isScanSnapshot(h.save.mock.calls[1][0])).toBe(true);
  });

  it('derives anchorExplicit from the request, including when the explicit anchor equals now', async () => {
    const h = harness({ now: () => NOW });
    const { handlers } = routesFor(h);
    const scan = (url: string) => invokeRoute(handlers.get('/api/scan')!, { url });

    const explicitNow = await scan(`/?method=heat&source=binance&anchor=${NOW}`);
    expect(explicitNow.status).toBe(200);
    expect(h.computeHeat).toHaveBeenCalledWith({ anchor: NOW });
    expect(h.save.mock.calls[0][0]).toMatchObject({
      scope: 'crypto',
      source: 'binance',
      anchor: NOW,
      anchorExplicit: true,
      scannedAt: NOW_ISO,
      savedAt: NOW_ISO,
    });

    const live = await scan('/?method=heat&source=binance');
    expect(live.status).toBe(200);
    expect(h.computeHeat).toHaveBeenLastCalledWith({ anchor: NOW });
    expect(live.json).toEqual({ ...heatResult(), source: 'binance', anchor: NOW, scannedAt: NOW_ISO });
    expect(h.save.mock.calls[1][0]).toMatchObject({
      scope: 'crypto',
      source: 'binance',
      anchor: NOW,
      anchorExplicit: false,
    });

    // A non-numeric anchor is the same as no anchor for the existing parser.
    const bogusAnchor = await scan('/?method=heat&anchor=not-a-number');
    expect(bogusAnchor.status).toBe(200);
    expect(h.computeHeat).toHaveBeenLastCalledWith({ anchor: NOW });
    expect(h.save.mock.calls[2][0]).toMatchObject({ anchor: NOW, anchorExplicit: false });

    // An unknown source falls back to the server's startup default.
    const unknownSource = await scan('/?method=heat&source=coinbase');
    expect(unknownSource.status).toBe(200);
    expect(h.computeHeat).toHaveBeenLastCalledWith({ anchor: NOW });
    expect(unknownSource.json.source).toBe('bitget');
    expect(h.save.mock.calls[3][0]).toMatchObject({ source: 'bitget', scope: 'crypto', anchor: NOW });
  });

  it('rejects invalid heat scan parameters before calling the service or saving', async () => {
    const h = harness();
    const { handlers } = routesFor(h);

    for (const url of [
      '/?method=heat&scope=invalid',
      '/?method=heat&scope=futures',
      '/?method=heat&anchor=0',
      '/?method=heat&anchor=-5',
      '/?method=heat&scope=equity&anchor=0',
    ]) {
      const response = await invokeRoute(handlers.get('/api/scan')!, { url });
      expect(response.status, url).toBe(400);
      expect(response.json, url).toEqual({ error: 'Invalid scan parameters' });
    }

    expect(h.computeHeat).not.toHaveBeenCalled();
    expect(h.scanBoxBrace).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('rejects legacy shrink/watch methods and unknown or missing methods as unsupported', async () => {
    const h = harness();
    const { handlers } = routesFor(h);

    for (const url of [
      '/?method=shrink',
      '/?method=shrink&scope=equity&source=okx&anchor=123',
      '/?method=watch',
      '/?method=watch&scope=equity&source=okx&anchor=123',
      '/?method=boxed',
      '/?method=unknown',
      '/',
    ]) {
      const response = await invokeRoute(handlers.get('/api/scan')!, { url });
      expect(response.status, url).toBe(400);
      expect(response.json, url).toEqual({ error: 'Unsupported scan method' });
    }

    expect(h.computeHeat).not.toHaveBeenCalled();
    expect(h.scanBoxBrace).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('does not save when the heat scan fails', async () => {
    const h = harness();
    h.computeHeat.mockRejectedValueOnce(new Error('heat failed'));
    const { handlers } = routesFor(h);

    const response = await invokeRoute(handlers.get('/api/scan')!, { url: '/?method=heat&scope=equity&anchor=123' });
    expect(response.status).toBe(502);
    expect(response.json).toEqual({ error: 'heat failed' });
    expect(h.save).not.toHaveBeenCalled();
  });

  it('keeps the box route unchanged and never saves box results', async () => {
    const h = harness();
    const { handlers } = routesFor(h);

    const response = await invokeRoute(handlers.get('/api/scan')!, {
      url: '/?method=box&source=okx&scope=equity&topN=5&minQuoteVolume24h=100&anchor=123&minRun=5&maxRun=10&maxHeightRatio=1.2',
    });
    expect(response.status).toBe(200);
    expect(h.scanBoxBrace).toHaveBeenCalledWith({
      scope: 'equity',
      source: 'okx',
      minQuoteVolume24h: 100,
      anchor: 123,
      minRun: 5,
      maxRun: 10,
      maxHeightRatio: 1.2,
    });
    expect(response.json).toMatchObject({
      params: { scope: 'equity', source: 'okx', minQuoteVolume24h: 100, anchor: 123 },
      scannedAt: SCANNED_AT,
    });
    expect(h.computeHeat).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('keeps box parameter defaults and validation unchanged', async () => {
    const h = harness();
    const { handlers } = routesFor(h);

    const defaulted = await invokeRoute(handlers.get('/api/scan')!, { url: '/?method=box&source=bitget&scope=equity' });
    expect(defaulted.status).toBe(200);
    expect(h.scanBoxBrace).toHaveBeenCalledTimes(1);
    expect(h.scanBoxBrace.mock.calls[0][0]).toMatchObject({
      scope: 'equity',
      source: 'bitget',
      minQuoteVolume24h: 3_000_000,
    });
    expect(h.scanBoxBrace.mock.calls[0][0].anchor).toBeUndefined();
    expect(h.scanBoxBrace.mock.calls[0][0].minRun).toBeUndefined();

    for (const url of [
      '/?method=box&anchor=0',
      '/?method=box&minQuoteVolume24h=-1',
      '/?method=box&minRun=2',
      '/?method=box&maxRun=2',
      '/?method=box&minRun=10&maxRun=5',
      '/?method=box&maxHeightRatio=0',
      '/?method=box&maxHeightRatio=2.1',
    ]) {
      const response = await invokeRoute(handlers.get('/api/scan')!, { url });
      expect(response.status, url).toBe(400);
      expect(response.json, url).toEqual({ error: 'Invalid scan parameters' });
    }

    expect(h.scanBoxBrace).toHaveBeenCalledTimes(1);
    expect(h.computeHeat).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('keeps the heat result and adds only a transient snapshotWarning when saving fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const h = harness({ now: () => NOW, saveError: new Error('disk full') });
      const { handlers } = routesFor(h);

      const response = await invokeRoute(handlers.get('/api/scan')!, {
        url: '/?method=heat&scope=equity&source=okx&anchor=123',
      });
      expect(response.status).toBe(200);
      const expected = { ...heatResult(), source: 'okx', anchor: 123, scannedAt: NOW_ISO };
      expect(response.json).toEqual({ ...expected, snapshotWarning: SCAN_SNAPSHOT_SAVE_WARNING });

      expect(h.save).toHaveBeenCalledTimes(1);
      const attempted = h.save.mock.calls[0][0];
      expect(attempted).toEqual({
        version: SCAN_SNAPSHOT_VERSION,
        method: 'heat',
        scope: 'equity',
        source: 'okx',
        anchor: 123,
        anchorExplicit: true,
        scannedAt: NOW_ISO,
        savedAt: NOW_ISO,
        data: expected,
      });
      expect(attempted.data).not.toHaveProperty('snapshotWarning');
      expect(isScanSnapshot(attempted)).toBe(true);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('uses Date.now() for generated timestamps when no clock is injected', async () => {
    const h = harness();
    delete h.deps.now;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      const { handlers } = routesFor(h);
      const response = await invokeRoute(handlers.get('/api/scan')!, { url: '/?method=heat' });
      expect(response.status).toBe(200);
      expect(h.computeHeat).toHaveBeenCalledWith({ anchor: NOW });
      expect(response.json).toMatchObject({ source: 'bitget', anchor: NOW, scannedAt: NOW_ISO });
      expect(h.save.mock.calls[0][0]).toMatchObject({
        scope: 'crypto',
        anchor: NOW,
        anchorExplicit: false,
        savedAt: NOW_ISO,
      });
    } finally {
      clock.mockRestore();
    }
  });

  it('leaves /api/market-heat a bare review endpoint with no scan fields and no snapshot', async () => {
    const h = harness({ now: () => NOW });
    const { handlers } = routesFor(h);

    const reviewHeat = await invokeRoute(handlers.get('/api/market-heat')!, {
      url: '/?instrument=BTCUSDT&anchor=789',
    });
    expect(reviewHeat.status).toBe(200);
    expect(h.computeHeat).toHaveBeenCalledWith({ anchor: 789, reviewInstrument: 'BTCUSDT' });
    expect(reviewHeat.json).toEqual(heatResult());
    expect(reviewHeat.json.source).toBeUndefined();
    expect(reviewHeat.json.anchor).toBeUndefined();
    expect(reviewHeat.json.scannedAt).toBeUndefined();
    expect(h.save).not.toHaveBeenCalled();
  });
});

describe('scan snapshot routes with the SQLite store', () => {
  let directory: string;
  let databasePath: string;
  let store: ScanSnapshotStore | undefined;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-snapshot-routes-'));
    databasePath = path.join(directory, 'review.sqlite');
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    store?.close();
    store = undefined;
    warn.mockRestore();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('round-trips heat scans, replaces the single heat row, and preserves the old row on failure', async () => {
    store = new ScanSnapshotStore(databasePath);
    const h = harness({ now: () => NOW, scanSnapshots: store });
    const { handlers } = routesFor(h);
    const scan = (url: string) => invokeRoute(handlers.get('/api/scan')!, { url });
    const snapshots = () => invokeRoute(handlers.get('/api/scan/snapshots')!);

    const first = await scan('/?method=heat&scope=crypto&source=bitget&anchor=333');
    expect(first.status).toBe(200);
    const initial = await snapshots();
    expect(initial.status).toBe(200);
    const baseline = initial.json.snapshots;
    expect(Object.keys(baseline)).toEqual(['heat']);
    expect(baseline.heat).toMatchObject({
      version: SCAN_SNAPSHOT_VERSION,
      method: 'heat',
      scope: 'crypto',
      source: 'bitget',
      anchor: 333,
      anchorExplicit: true,
      scannedAt: NOW_ISO,
      savedAt: NOW_ISO,
    });
    expect(baseline.heat.data).toEqual(first.json);
    expect(isScanSnapshot(baseline.heat)).toBe(true);

    // A new equity scan replaces the single heat row.
    const second = await scan('/?method=heat&scope=equity&source=okx&anchor=444');
    expect(second.status).toBe(200);
    expect(Object.keys((await snapshots()).json.snapshots)).toEqual(['heat']);
    const next = (await snapshots()).json.snapshots;
    expect(next.heat).toMatchObject({
      scope: 'equity',
      source: 'okx',
      anchor: 444,
      anchorExplicit: true,
    });
    expect(next.heat.data).toEqual(second.json);

    // Legacy methods are rejected and never touch the stored heat snapshot.
    for (const legacyMethod of ['shrink', 'watch']) {
      const legacy = await scan(`/?method=${legacyMethod}&scope=equity&source=okx&anchor=555`);
      expect(legacy.status).toBe(400);
      expect(legacy.json).toEqual({ error: 'Unsupported scan method' });
    }
    expect((await snapshots()).json).toEqual({ snapshots: next });

    // A failed scan does not touch the previous snapshot.
    h.computeHeat.mockRejectedValueOnce(new Error('heat failed'));
    const failed = await scan('/?method=heat&scope=crypto&source=bitget&anchor=666');
    expect(failed.status).toBe(502);
    expect((await snapshots()).json).toEqual({ snapshots: next });

    // A successful service response that fails snapshot validation still
    // answers 200 with the result + warning, and never overwrites the old row.
    h.computeHeat.mockImplementationOnce(async () =>
      ({ ...heatResult(), tier: 'impossible' } as unknown as MarketHeatResult));
    const invalid = await scan('/?method=heat&scope=equity&source=okx&anchor=777');
    expect(invalid.status).toBe(200);
    expect(invalid.json).toMatchObject({
      tier: 'impossible',
      source: 'okx',
      anchor: 777,
      snapshotWarning: SCAN_SNAPSHOT_SAVE_WARNING,
    });
    expect(invalid.json.scope).toBeUndefined();
    expect((await snapshots()).json).toEqual({ snapshots: next });

    // A SQLite write failure leaves the old row intact and is reported.
    const trigger = new Database(databasePath);
    trigger.exec(`
      create trigger reject_scan_snapshot_update
      before update on scan_snapshots
      begin select raise(ABORT, 'snapshot write rejected'); end;
    `);
    trigger.close();
    const writeFailed = await scan('/?method=heat&scope=equity&source=okx&anchor=888');
    expect(writeFailed.status).toBe(200);
    expect(writeFailed.json).toMatchObject({
      anchor: 888,
      source: 'okx',
      snapshotWarning: SCAN_SNAPSHOT_SAVE_WARNING,
    });
    expect((await snapshots()).json).toEqual({ snapshots: next });

    // A whole-store read failure becomes a readable 500; the UI can fall back.
    store.close();
    store = undefined;
    const unavailable = await snapshots();
    expect(unavailable.status).toBe(500);
    expect(unavailable.json).toEqual({ error: 'Failed to load scan snapshots' });
  });
});
