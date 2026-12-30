import { describe, expect, it } from 'vitest';
import {
  SCAN_SNAPSHOT_METHODS,
  SCAN_SNAPSHOT_VERSION,
  isScanSnapshot,
  isScanSnapshotMethod,
  readScanSnapshots,
  type ScanSnapshot,
} from '../src/domain/scan-snapshot';
import type { MarketDataSource, ScanScope } from '../src/domain/scan-scope';

const anchor = Date.UTC(2026, 11, 28, 12, 0);
const scannedAt = new Date(anchor + 2000).toISOString();
const savedAt = new Date(anchor + 3000).toISOString();

type HeatOptions = {
  scope?: ScanScope;
  source?: MarketDataSource;
  anchor?: number;
  anchorExplicit?: boolean;
  scannedAt?: string;
  savedAt?: string;
};

function heat(options: HeatOptions = {}): Extract<ScanSnapshot, { method: 'heat' }> {
  const scope = options.scope ?? 'crypto';
  const source = options.source ?? 'bitget';
  const snapshotAnchor = options.anchor ?? anchor;
  const snapshotScannedAt = options.scannedAt ?? scannedAt;
  return {
    version: SCAN_SNAPSHOT_VERSION,
    method: 'heat',
    scope,
    source,
    anchor: snapshotAnchor,
    anchorExplicit: options.anchorExplicit ?? false,
    scannedAt: snapshotScannedAt,
    savedAt: options.savedAt ?? savedAt,
    data: {
      source,
      anchor: snapshotAnchor,
      scannedAt: snapshotScannedAt,
      tier: 'neutral',
      stats: { poolSize: 0, coveredCount: 0, medianChangePct: 0, upCount: 0, downCount: 0, volatileCount: 0 },
      topGainers: [],
      topLosers: [],
      activityCandidates: [],
      activityPoolSize: 0,
      reviewCoin: null,
      skipped: { closedCount: 0, noDataCount: 0, unmappedReviewInstrument: false },
      warnings: [],
    },
  };
}

/** A snapshot in the legacy shrink/watch shape: no longer a valid `ScanSnapshot`. */
function legacy(method: 'shrink' | 'watch') {
  const base = {
    version: SCAN_SNAPSHOT_VERSION,
    scope: 'crypto' as const,
    source: 'bitget' as const,
    anchor,
    anchorExplicit: false,
    scannedAt,
    savedAt,
  };
  return method === 'shrink'
    ? {
        ...base,
        method,
        data: {
          scanned: [],
          qualifiedCount: 0,
          params: { method, scope: 'crypto', source: 'bitget', minQuoteVolume24h: 100000, anchor },
          scannedAt,
        },
      }
    : {
        ...base,
        method,
        data: {
          scanned: [],
          params: { method, source: 'bitget', anchor },
          scannedAt,
        },
      };
}

function badHeat(data: Record<string, unknown> = {}) {
  const base = heat();
  return { ...base, data: { ...base.data, ...data } };
}

describe('scan snapshot domain contract', () => {
  it('only knows the heat method', () => {
    expect(SCAN_SNAPSHOT_METHODS).toEqual(['heat']);
    expect(isScanSnapshotMethod('heat')).toBe(true);
    expect(isScanSnapshotMethod('shrink')).toBe(false);
    expect(isScanSnapshotMethod('watch')).toBe(false);
    expect(isScanSnapshotMethod('box')).toBe(false);
    expect(isScanSnapshotMethod(null)).toBe(false);
    expect(isScanSnapshotMethod(undefined)).toBe(false);
  });

  it('accepts valid heat snapshots in both scopes', () => {
    expect(isScanSnapshot(heat())).toBe(true);
    expect(isScanSnapshot(heat({ scope: 'equity' }))).toBe(true);
    expect(isScanSnapshot(heat({ source: 'okx', anchorExplicit: true }))).toBe(true);
    expect(isScanSnapshot(heat({ scope: 'equity', source: 'binance', anchorExplicit: true }))).toBe(true);
  });

  it('rejects wrong versions, scopes, sources, anchors and flags', () => {
    expect(isScanSnapshot({ ...heat(), version: 2 })).toBe(false);
    expect(isScanSnapshot({ ...heat(), scope: 'futures' })).toBe(false);
    expect(isScanSnapshot({ ...heat(), source: 'coinbase' })).toBe(false);
    expect(isScanSnapshot({ ...heat(), anchor: 0 })).toBe(false);
    expect(isScanSnapshot({ ...heat(), anchor: Number.NaN })).toBe(false);
    expect(isScanSnapshot({ ...heat(), anchorExplicit: 'yes' })).toBe(false);
    expect(isScanSnapshot({ ...heat(), scannedAt: 'not-a-date' })).toBe(false);
    expect(isScanSnapshot({ ...heat(), savedAt: '' })).toBe(false);
    expect(isScanSnapshot(null)).toBe(false);
    expect(isScanSnapshot(undefined)).toBe(false);
    expect(isScanSnapshot([])).toBe(false);
  });

  it('rejects legacy shrink/watch snapshots and any non-heat method', () => {
    expect(isScanSnapshot(legacy('shrink'))).toBe(false);
    expect(isScanSnapshot(legacy('watch'))).toBe(false);
    expect(isScanSnapshot({ ...heat(), method: 'shrink' })).toBe(false);
    expect(isScanSnapshot({ ...heat(), method: 'watch' })).toBe(false);
    expect(isScanSnapshot({ ...heat(), method: 'box' })).toBe(false);
  });

  it('rejects heat snapshots whose data context does not match the envelope', () => {
    expect(isScanSnapshot(badHeat({ source: 'okx' }))).toBe(false);
    expect(isScanSnapshot(badHeat({ anchor: anchor + 1 }))).toBe(false);
    expect(isScanSnapshot(badHeat({ scannedAt: new Date(anchor + 9000).toISOString() }))).toBe(false);
  });

  it('rejects malformed heat payloads', () => {
    expect(isScanSnapshot(badHeat({ tier: 'boiling' }))).toBe(false);
    expect(isScanSnapshot(badHeat({ stats: { poolSize: 'many' } }))).toBe(false);
    expect(isScanSnapshot(badHeat({ topGainers: 'nope' }))).toBe(false);
    expect(isScanSnapshot(badHeat({ topGainers: [{ instrument: 'X' }] }))).toBe(false);
    expect(isScanSnapshot(badHeat({ topLosers: [{ instrument: 'X' }] }))).toBe(false);
    expect(isScanSnapshot(badHeat({ skipped: { closedCount: 'none', noDataCount: 0, unmappedReviewInstrument: false } }))).toBe(false);
    expect(isScanSnapshot(badHeat({ warnings: [1] }))).toBe(false);
    expect(isScanSnapshot(badHeat({ reviewCoin: { instrument: 'X' } }))).toBe(false);
    expect(isScanSnapshot(badHeat({ activityCandidates: [{ instrument: 'X' }] }))).toBe(false);
    expect(isScanSnapshot(badHeat({ activityPoolSize: 'many' }))).toBe(false);
  });

  it('reads heat snapshots defensively and flags a bad heat entry as malformed', () => {
    const cleanCrypto = readScanSnapshots({ snapshots: { heat: heat() } });
    expect(cleanCrypto).toEqual({ snapshots: { heat: heat() }, malformed: false });

    const cleanEquity = readScanSnapshots({ snapshots: { heat: heat({ scope: 'equity' }) } });
    expect(cleanEquity).toEqual({ snapshots: { heat: heat({ scope: 'equity' }) }, malformed: false });

    expect(readScanSnapshots({ snapshots: { heat: { ...heat(), version: 99 } } })).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots({ snapshots: { heat: { ...heat(), scope: 'futures' } } })).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots({ snapshots: { heat: badHeat({ source: 'okx' }) } })).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots({ snapshots: { heat: legacy('shrink') } })).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots({ snapshots: { heat: null } })).toEqual({ snapshots: {}, malformed: true });

    // A bad heat entry is still malformed even when legacy entries sit beside it.
    expect(readScanSnapshots({ snapshots: { heat: { ...heat(), savedAt: '' }, shrink: legacy('shrink'), watch: legacy('watch') } }))
      .toEqual({ snapshots: {}, malformed: true });
  });

  it('silently ignores legacy shrink/watch keys and other non-heat keys without flagging malformed', () => {
    expect(readScanSnapshots({ snapshots: { shrink: legacy('shrink'), watch: legacy('watch') } }))
      .toEqual({ snapshots: {}, malformed: false });
    expect(readScanSnapshots({ snapshots: { shrink: { junk: true }, watch: null, box: 'whatever', unknown: {} } }))
      .toEqual({ snapshots: {}, malformed: false });

    const mixed = readScanSnapshots({ snapshots: { heat: heat({ scope: 'equity' }), shrink: legacy('shrink'), watch: legacy('watch') } });
    expect(mixed).toEqual({ snapshots: { heat: heat({ scope: 'equity' }) }, malformed: false });
  });

  it('flags malformed snapshot envelopes', () => {
    expect(readScanSnapshots(null)).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots(undefined)).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots({})).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots({ snapshots: null })).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots({ snapshots: [] })).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots({ snapshots: 'nope' })).toEqual({ snapshots: {}, malformed: true });
  });
});
