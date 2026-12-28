import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LevelWatchResponse, ScanResponse } from '../src/domain/coin-scan';
import type { MarketHeatResult } from '../src/domain/market-heat';
import {
  SCAN_SNAPSHOT_VERSION,
  isScanSnapshot,
  type ScanSnapshot,
  type ScanSnapshotMethod,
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

type ShrinkParams = {
  method: 'shrink';
  scope?: ScanScope;
  source?: MarketDataSource;
  topN?: number;
  minQuoteVolume24h: number;
  anchor?: number;
};

type WatchParams = {
  method: 'watch';
  source?: MarketDataSource;
  anchor?: number;
};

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

function shrinkResponse(params: ShrinkParams): ScanResponse {
  return {
    scanned: [],
    qualifiedCount: 0,
    params: {
      ...params,
      scope: params.scope ?? 'crypto',
      source: params.source ?? 'bitget',
      anchor: params.anchor ?? LIVE_ANCHOR,
    },
    scannedAt: SCANNED_AT,
  };
}

function watchResponse(params: WatchParams): LevelWatchResponse {
  return {
    scanned: [],
    params: { ...params, anchor: params.anchor ?? LIVE_ANCHOR },
    scannedAt: SCANNED_AT,
  };
}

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

function memorySnapshots(initial: ScanSnapshots = {}) {
  const values = new Map<ScanSnapshotMethod, ScanSnapshot>();
  for (const method of ['shrink', 'watch', 'heat'] as const) {
    const snapshot = initial[method];
    if (snapshot) values.set(snapshot.method, snapshot);
  }
  const save = vi.fn((snapshot: ScanSnapshot) => {
    values.set(snapshot.method, snapshot);
  });
  const list = vi.fn((): ScanSnapshots => {
    const snapshots: ScanSnapshots = {};
    for (const [method, snapshot] of values) snapshots[method] = snapshot;
    return snapshots;
  });
  return { store: { list, save }, save, list, values };
}

type HarnessOptions = {
  now?: () => number;
  initial?: ScanSnapshots;
  saveError?: Error;
  listError?: Error;
  scanSnapshots?: Pick<ScanSnapshotStore, 'list' | 'save'>;
};

function harness(options: HarnessOptions = {}) {
  const memory = memorySnapshots(options.initial);
  const { saveError, listError } = options;
  if (saveError) memory.save.mockImplementation(() => { throw saveError; });
  if (listError) memory.list.mockImplementation(() => { throw listError; });

  const scanShrink = vi.fn(async (params: ShrinkParams) => shrinkResponse(params));
  const scanWatch = vi.fn(async (params: WatchParams) => watchResponse(params));
  const scanBoxBrace = vi.fn(async (params: BoxParams) => ({
    rows: [],
    params: { ...params, anchor: params.anchor ?? LIVE_ANCHOR },
    scannedAt: SCANNED_AT,
  }));
  const computeHeat = vi.fn(async (_params: HeatParams) => heatResult());

  const coinScanServices = {
    binance: { scanShrink, scanWatch, scanBoxBrace },
    okx: { scanShrink, scanWatch, scanBoxBrace },
    bitget: { scanShrink, scanWatch, scanBoxBrace },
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
    scanSnapshots: options.scanSnapshots ?? memory.store,
    now: options.now ?? (() => NOW),
  };
  return {
    deps,
    scanShrink,
    scanWatch,
    scanBoxBrace,
    computeHeat,
    save: memory.save,
    list: memory.list,
    stored: memory.values,
  };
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
    expect(h.scanShrink).not.toHaveBeenCalled();
    expect(h.computeHeat).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('answers GET /api/scan/snapshots with the store contents and rejects every non-GET method', async () => {
    const h = harness();
    const saved = { shrink: { marker: 'saved' } } as unknown as ScanSnapshots;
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

  it('parses shrink parameters and saves a snapshot built from the server-resolved values', async () => {
    const h = harness({ now: () => NOW });
    const { handlers } = routesFor(h);

    const response = await invokeRoute(handlers.get('/api/scan')!, {
      url: '/?method=shrink&source=okx&scope=equity&topN=5&minQuoteVolume24h=100&anchor=123',
    });
    expect(response.status).toBe(200);
    expect(h.scanShrink).toHaveBeenCalledWith({
      method: 'shrink',
      scope: 'equity',
      source: 'okx',
      topN: 5,
      minQuoteVolume24h: 100,
      anchor: 123,
    });

    const expected = shrinkResponse(h.scanShrink.mock.calls[0][0]);
    expect(response.json).toEqual(expected);
    expect(response.json.snapshotWarning).toBeUndefined();
    expect(h.save).toHaveBeenCalledTimes(1);

    const snapshot = h.save.mock.calls[0][0];
    expect(snapshot).toEqual({
      version: SCAN_SNAPSHOT_VERSION,
      method: 'shrink',
      scope: 'equity',
      source: 'okx',
      anchor: 123,
      anchorExplicit: true,
      scannedAt: SCANNED_AT,
      savedAt: NOW_ISO,
      data: expected,
    });
    expect(isScanSnapshot(snapshot)).toBe(true);
  });

  it('derives anchorExplicit from the request, including when the explicit anchor equals now', async () => {
    const h = harness({ now: () => NOW });
    const { handlers } = routesFor(h);
    const scan = (url: string) => invokeRoute(handlers.get('/api/scan')!, { url });

    const explicitNow = await scan(`/?method=shrink&source=binance&anchor=${NOW}`);
    expect(explicitNow.status).toBe(200);
    const explicitSnapshot = h.save.mock.calls[0][0];
    expect(explicitSnapshot.anchor).toBe(NOW);
    expect(explicitSnapshot.anchorExplicit).toBe(true);
    expect(explicitSnapshot.source).toBe('binance');
    expect(explicitSnapshot.scope).toBe('crypto');

    const live = await scan('/?method=shrink&source=binance');
    expect(live.status).toBe(200);
    expect(h.scanShrink.mock.calls.at(-1)?.[0]).toMatchObject({ anchor: undefined, source: 'binance', scope: 'crypto' });
    const liveSnapshot = h.save.mock.calls[1][0];
    expect(liveSnapshot).toMatchObject({
      anchor: LIVE_ANCHOR,
      anchorExplicit: false,
      source: 'binance',
      scope: 'crypto',
    });

    // A non-numeric anchor is the same as no anchor for the existing parser.
    const bogusAnchor = await scan('/?method=shrink&anchor=not-a-number');
    expect(bogusAnchor.status).toBe(200);
    expect(h.scanShrink.mock.calls.at(-1)?.[0]).toMatchObject({ anchor: undefined });
    expect(h.save.mock.calls[2][0]).toMatchObject({ anchor: LIVE_ANCHOR, anchorExplicit: false });

    // An unknown source falls back to the server's startup default.
    const unknownSource = await scan('/?method=shrink&source=coinbase');
    expect(unknownSource.status).toBe(200);
    expect(h.scanShrink.mock.calls.at(-1)?.[0]).toMatchObject({ source: 'bitget' });
    expect(h.save.mock.calls[3][0]).toMatchObject({ source: 'bitget', anchor: LIVE_ANCHOR });
  });

  it('rejects invalid scan parameters and unknown methods before calling a service or saving', async () => {
    const h = harness();
    const { handlers } = routesFor(h);

    for (const url of [
      '/?method=shrink&scope=invalid',
      '/?method=shrink&topN=0',
      '/?method=shrink&minQuoteVolume24h=-1',
      '/?method=shrink&anchor=0',
      '/?method=shrink&anchor=-5',
      '/?method=heat&scope=equity',
      '/?method=heat&anchor=0',
      '/?method=watch&anchor=0',
      '/?method=unknown',
    ]) {
      const response = await invokeRoute(handlers.get('/api/scan')!, { url });
      expect(response.status, url).toBe(400);
    }

    expect(h.scanShrink).not.toHaveBeenCalled();
    expect(h.scanWatch).not.toHaveBeenCalled();
    expect(h.computeHeat).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('does not save when the shrink scan fails', async () => {
    const h = harness();
    h.scanShrink.mockRejectedValueOnce(new Error('exchange down'));
    const { handlers } = routesFor(h);

    const response = await invokeRoute(handlers.get('/api/scan')!, { url: '/?method=shrink&source=okx&anchor=123' });
    expect(response.status).toBe(502);
    expect(response.json).toEqual({ error: 'exchange down' });
    expect(h.save).not.toHaveBeenCalled();
  });

  it('saves watch snapshots with the request scope and the response-resolved anchor', async () => {
    const h = harness({ now: () => NOW });
    const { handlers } = routesFor(h);
    const scan = (url: string) => invokeRoute(handlers.get('/api/scan')!, { url });

    const explicit = await scan('/?method=watch&scope=equity&source=okx&anchor=123&topN=5&minQuoteVolume24h=100');
    expect(explicit.status).toBe(200);
    expect(h.scanWatch).toHaveBeenCalledWith({ method: 'watch', source: 'okx', anchor: 123 });
    const explicitResult = watchResponse(h.scanWatch.mock.calls[0][0]);
    expect(explicit.json).toEqual(explicitResult);

    const explicitSnapshot = h.save.mock.calls[0][0];
    expect(explicitSnapshot).toEqual({
      version: SCAN_SNAPSHOT_VERSION,
      method: 'watch',
      scope: 'equity',
      source: 'okx',
      anchor: 123,
      anchorExplicit: true,
      scannedAt: SCANNED_AT,
      savedAt: NOW_ISO,
      data: explicitResult,
    });
    expect(isScanSnapshot(explicitSnapshot)).toBe(true);

    const live = await scan('/?method=watch&scope=equity&source=bitget');
    expect(live.status).toBe(200);
    expect(h.scanWatch.mock.calls.at(-1)?.[0]).toEqual({ method: 'watch', source: 'bitget', anchor: undefined });
    expect(h.save.mock.calls[1][0]).toMatchObject({
      method: 'watch',
      scope: 'equity',
      source: 'bitget',
      anchor: LIVE_ANCHOR,
      anchorExplicit: false,
      savedAt: NOW_ISO,
    });

    const bogusAnchor = await scan('/?method=watch&anchor=not-a-number');
    expect(bogusAnchor.status).toBe(200);
    expect(h.scanWatch.mock.calls.at(-1)?.[0]).toEqual({ method: 'watch', source: 'bitget', anchor: undefined });
    expect(h.save.mock.calls[2][0]).toMatchObject({ anchor: LIVE_ANCHOR, anchorExplicit: false });
  });

  it('does not save when the watch scan fails', async () => {
    const h = harness();
    h.scanWatch.mockRejectedValueOnce(new Error('watch failed'));
    const { handlers } = routesFor(h);

    const response = await invokeRoute(handlers.get('/api/scan')!, { url: '/?method=watch&anchor=123' });
    expect(response.status).toBe(502);
    expect(response.json).toEqual({ error: 'watch failed' });
    expect(h.save).not.toHaveBeenCalled();
  });

  it('adds scannedAt/source/anchor to the heat scan, saves the same payload, and leaves /api/market-heat bare', async () => {
    const h = harness({ now: () => NOW });
    const { handlers } = routesFor(h);

    const historical = await invokeRoute(handlers.get('/api/scan')!, { url: '/?method=heat&source=okx&anchor=123' });
    expect(historical.status).toBe(200);
    expect(h.computeHeat).toHaveBeenCalledWith({ anchor: 123 });
    const historicalPayload = { ...heatResult(), source: 'okx', anchor: 123, scannedAt: NOW_ISO };
    expect(historical.json).toEqual(historicalPayload);
    expect(historical.json.snapshotWarning).toBeUndefined();
    expect(h.save.mock.calls[0][0]).toEqual({
      version: SCAN_SNAPSHOT_VERSION,
      method: 'heat',
      scope: 'crypto',
      source: 'okx',
      anchor: 123,
      anchorExplicit: true,
      scannedAt: NOW_ISO,
      savedAt: NOW_ISO,
      data: historicalPayload,
    });
    expect(isScanSnapshot(h.save.mock.calls[0][0])).toBe(true);

    const live = await invokeRoute(handlers.get('/api/scan')!, { url: '/?method=heat&source=bitget' });
    expect(live.status).toBe(200);
    expect(h.computeHeat.mock.calls.at(-1)?.[0]).toEqual({ anchor: NOW });
    expect(live.json).toEqual({ ...heatResult(), source: 'bitget', anchor: NOW, scannedAt: NOW_ISO });
    expect(h.save.mock.calls[1][0]).toMatchObject({
      method: 'heat',
      scope: 'crypto',
      source: 'bitget',
      anchor: NOW,
      anchorExplicit: false,
      scannedAt: NOW_ISO,
      savedAt: NOW_ISO,
    });

    // The review-side market-heat endpoint is a different contract: no scan
    // fields, no snapshot.
    const reviewHeat = await invokeRoute(handlers.get('/api/market-heat')!, {
      url: '/?instrument=BTCUSDT&anchor=789',
    });
    expect(reviewHeat.status).toBe(200);
    expect(h.computeHeat.mock.calls.at(-1)?.[0]).toEqual({ anchor: 789, reviewInstrument: 'BTCUSDT' });
    expect(reviewHeat.json).toEqual(heatResult());
    expect(reviewHeat.json.source).toBeUndefined();
    expect(reviewHeat.json.anchor).toBeUndefined();
    expect(reviewHeat.json.scannedAt).toBeUndefined();
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it('does not save when the heat scan fails', async () => {
    const h = harness();
    h.computeHeat.mockRejectedValueOnce(new Error('heat failed'));
    const { handlers } = routesFor(h);

    const response = await invokeRoute(handlers.get('/api/scan')!, { url: '/?method=heat&anchor=123' });
    expect(response.status).toBe(502);
    expect(response.json).toEqual({ error: 'heat failed' });
    expect(h.save).not.toHaveBeenCalled();
  });

  it('never saves box scan results', async () => {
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
    expect(h.scanShrink).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('keeps the shrink result and adds only a transient snapshotWarning when saving fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const h = harness({ now: () => NOW, saveError: new Error('disk full') });
      const { handlers } = routesFor(h);

      const response = await invokeRoute(handlers.get('/api/scan')!, {
        url: '/?method=shrink&source=okx&anchor=123',
      });
      expect(response.status).toBe(200);
      const expected = shrinkResponse(h.scanShrink.mock.calls[0][0]);
      expect(response.json).toEqual({ ...expected, snapshotWarning: SCAN_SNAPSHOT_SAVE_WARNING });

      expect(h.save).toHaveBeenCalledTimes(1);
      const attempted = h.save.mock.calls[0][0];
      expect(attempted.data).toEqual(expected);
      expect(attempted.data.snapshotWarning).toBeUndefined();
      expect(isScanSnapshot(attempted)).toBe(true);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the watch result and adds only a transient snapshotWarning when saving fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const h = harness({ now: () => NOW, saveError: new Error('disk full') });
      const { handlers } = routesFor(h);

      const response = await invokeRoute(handlers.get('/api/scan')!, {
        url: '/?method=watch&scope=equity&source=okx&anchor=123',
      });
      expect(response.status).toBe(200);
      const expected = watchResponse(h.scanWatch.mock.calls[0][0]);
      expect(response.json).toEqual({ ...expected, snapshotWarning: SCAN_SNAPSHOT_SAVE_WARNING });

      const attempted = h.save.mock.calls[0][0];
      expect(attempted.data).toEqual(expected);
      expect(attempted.data.snapshotWarning).toBeUndefined();
      expect(isScanSnapshot(attempted)).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the heat result (with scannedAt) and adds only a transient snapshotWarning when saving fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const h = harness({ now: () => NOW, saveError: new Error('disk full') });
      const { handlers } = routesFor(h);

      const response = await invokeRoute(handlers.get('/api/scan')!, {
        url: '/?method=heat&source=okx&anchor=123',
      });
      expect(response.status).toBe(200);
      const expected = { ...heatResult(), source: 'okx', anchor: 123, scannedAt: NOW_ISO };
      expect(response.json).toEqual({ ...expected, snapshotWarning: SCAN_SNAPSHOT_SAVE_WARNING });

      const attempted = h.save.mock.calls[0][0];
      expect(attempted.data).toEqual(expected);
      expect(attempted.data.snapshotWarning).toBeUndefined();
      expect(isScanSnapshot(attempted)).toBe(true);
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
      expect(h.save.mock.calls[0][0]).toMatchObject({ anchor: NOW, savedAt: NOW_ISO });
    } finally {
      clock.mockRestore();
    }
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

  it('round-trips successful scans, replaces only the scanned method, and preserves the old rows on failure', async () => {
    store = new ScanSnapshotStore(databasePath);
    const h = harness({ now: () => NOW, scanSnapshots: store });
    const { handlers } = routesFor(h);
    const scan = (url: string) => invokeRoute(handlers.get('/api/scan')!, { url });
    const snapshots = () => invokeRoute(handlers.get('/api/scan/snapshots')!);

    const shrinkResponseRoute = await scan('/?method=shrink&source=okx&anchor=111');
    expect(shrinkResponseRoute.status).toBe(200);
    const watchResponseRoute = await scan('/?method=watch&scope=equity&source=binance&anchor=222');
    expect(watchResponseRoute.status).toBe(200);
    const heatResponseRoute = await scan('/?method=heat&source=bitget&anchor=333');
    expect(heatResponseRoute.status).toBe(200);

    const initial = await snapshots();
    expect(initial.status).toBe(200);
    const first = initial.json.snapshots;
    expect(Object.keys(first).sort()).toEqual(['heat', 'shrink', 'watch']);
    expect(first.shrink).toMatchObject({
      version: SCAN_SNAPSHOT_VERSION,
      method: 'shrink',
      scope: 'crypto',
      source: 'okx',
      anchor: 111,
      anchorExplicit: true,
      scannedAt: SCANNED_AT,
      savedAt: NOW_ISO,
    });
    expect(first.shrink.data).toEqual(shrinkResponseRoute.json);
    expect(first.watch).toMatchObject({
      version: SCAN_SNAPSHOT_VERSION,
      method: 'watch',
      scope: 'equity',
      source: 'binance',
      anchor: 222,
      anchorExplicit: true,
      scannedAt: SCANNED_AT,
      savedAt: NOW_ISO,
    });
    expect(first.watch.data).toEqual(watchResponseRoute.json);
    expect(first.heat).toMatchObject({
      version: SCAN_SNAPSHOT_VERSION,
      method: 'heat',
      scope: 'crypto',
      source: 'bitget',
      anchor: 333,
      anchorExplicit: true,
      scannedAt: NOW_ISO,
      savedAt: NOW_ISO,
    });
    expect(first.heat.data).toEqual(heatResponseRoute.json);
    for (const snapshot of Object.values(first)) expect(isScanSnapshot(snapshot)).toBe(true);

    // A new watch scan replaces only watch; the other methods stay byte-for-byte.
    const rewatch = await scan('/?method=watch&scope=equity&source=binance&anchor=999');
    expect(rewatch.status).toBe(200);
    const baseline = (await snapshots()).json.snapshots;
    expect(baseline.watch).toMatchObject({ anchor: 999, scope: 'equity', source: 'binance', anchorExplicit: true });
    expect(baseline.watch.data).toEqual(rewatch.json);
    expect(baseline.shrink).toEqual(first.shrink);
    expect(baseline.heat).toEqual(first.heat);

    // A failed scan does not touch the previous snapshot.
    h.scanShrink.mockRejectedValueOnce(new Error('exchange down'));
    const failed = await scan('/?method=shrink&source=okx&anchor=444');
    expect(failed.status).toBe(502);
    expect((await snapshots()).json).toEqual({ snapshots: baseline });

    // A successful service response that fails snapshot validation still
    // answers 200 with the result + warning, and never overwrites the old row.
    h.scanShrink.mockImplementationOnce(async (params) => {
      const result = shrinkResponse(params);
      result.params = { ...result.params, scope: 'equity' };
      return result;
    });
    const invalid = await scan('/?method=shrink&source=okx&anchor=555');
    expect(invalid.status).toBe(200);
    expect(invalid.json).toMatchObject({
      params: { scope: 'equity', anchor: 555 },
      snapshotWarning: SCAN_SNAPSHOT_SAVE_WARNING,
    });
    expect((await snapshots()).json).toEqual({ snapshots: baseline });

    // A SQLite write failure leaves the old row intact and is reported.
    const trigger = new Database(databasePath);
    trigger.exec(`
      create trigger reject_scan_snapshot_update
      before update on scan_snapshots
      begin select raise(ABORT, 'snapshot write rejected'); end;
    `);
    trigger.close();
    const next = await scan('/?method=shrink&source=okx&anchor=666');
    expect(next.status).toBe(200);
    expect(next.json).toMatchObject({
      params: { scope: 'crypto', anchor: 666 },
      snapshotWarning: SCAN_SNAPSHOT_SAVE_WARNING,
    });
    expect((await snapshots()).json).toEqual({ snapshots: baseline });

    // A whole-store read failure becomes a readable 500; the UI can fall back.
    store.close();
    store = undefined;
    const unavailable = await snapshots();
    expect(unavailable.status).toBe(500);
    expect(unavailable.json).toEqual({ error: 'Failed to load scan snapshots' });
  });
});
