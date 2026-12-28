import { describe, expect, it } from 'vitest';
import {
  SCAN_SNAPSHOT_VERSION,
  isScanSnapshot,
  isScanSnapshotMethod,
  readScanSnapshots,
  type ScanSnapshot,
} from '../src/domain/scan-snapshot';

const anchor = Date.UTC(2026, 11, 28, 12, 0);
const scannedAt = new Date(anchor + 2000).toISOString();
const savedAt = new Date(anchor + 3000).toISOString();

function base(overrides: Record<string, unknown> = {}) {
  return {
    version: SCAN_SNAPSHOT_VERSION,
    scope: 'crypto',
    source: 'bitget',
    anchor,
    anchorExplicit: false,
    scannedAt,
    savedAt,
    ...overrides,
  };
}

function shrink(overrides: Record<string, unknown> = {}): Extract<ScanSnapshot, { method: 'shrink' }> {
  return {
    ...base(overrides),
    method: 'shrink',
    data: {
      scanned: [],
      qualifiedCount: 0,
      params: { method: 'shrink', scope: 'crypto', source: 'bitget', minQuoteVolume24h: 100000, anchor },
      scannedAt,
    },
  } as Extract<ScanSnapshot, { method: 'shrink' }>;
}

function watch(overrides: Record<string, unknown> = {}): Extract<ScanSnapshot, { method: 'watch' }> {
  return {
    ...base(overrides),
    method: 'watch',
    data: {
      scanned: [],
      params: { method: 'watch', source: 'bitget', anchor },
      scannedAt,
    },
  } as Extract<ScanSnapshot, { method: 'watch' }>;
}

function heat(overrides: Record<string, unknown> = {}): Extract<ScanSnapshot, { method: 'heat' }> {
  return {
    ...base(overrides),
    method: 'heat',
    data: {
      source: 'bitget',
      anchor,
      scannedAt,
      tier: 'neutral',
      stats: { poolSize: 0, coveredCount: 0, medianChangePct: 0, upCount: 0, downCount: 0, volatileCount: 0 },
      topGainers: [],
      topLosers: [],
      reviewCoin: null,
      skipped: { closedCount: 0, noDataCount: 0, unmappedReviewInstrument: false },
      warnings: [],
      activityCandidates: [],
      activityPoolSize: 0,
    },
  } as Extract<ScanSnapshot, { method: 'heat' }>;
}

describe('scan snapshot domain contract', () => {
  it('accepts valid snapshots for all three methods', () => {
    expect(isScanSnapshot(shrink())).toBe(true);
    expect(isScanSnapshot(watch())).toBe(true);
    expect(isScanSnapshot(heat())).toBe(true);
    expect(isScanSnapshotMethod('shrink')).toBe(true);
    expect(isScanSnapshotMethod('box')).toBe(false);
    expect(isScanSnapshotMethod(null)).toBe(false);
  });

  it('rejects wrong versions, scopes, sources, anchors and flags', () => {
    expect(isScanSnapshot(shrink({ version: 2 }))).toBe(false);
    expect(isScanSnapshot(shrink({ scope: 'futures' }))).toBe(false);
    expect(isScanSnapshot(shrink({ source: 'coinbase' }))).toBe(false);
    expect(isScanSnapshot(shrink({ anchor: 0 }))).toBe(false);
    expect(isScanSnapshot(shrink({ anchor: Number.NaN }))).toBe(false);
    expect(isScanSnapshot(shrink({ anchorExplicit: 'yes' }))).toBe(false);
    expect(isScanSnapshot(shrink({ scannedAt: 'not-a-date' }))).toBe(false);
    expect(isScanSnapshot(shrink({ savedAt: '' }))).toBe(false);
    expect(isScanSnapshot(null)).toBe(false);
  });

  it('rejects method/data mismatches and mismatched snapshot context', () => {
    const wrongMethod = { ...shrink(), data: { ...shrink().data, params: { ...shrink().data.params, method: 'watch' } } };
    expect(isScanSnapshot(wrongMethod)).toBe(false);

    const wrongParams = { ...shrink(), data: { ...shrink().data, params: { ...shrink().data.params, anchor: anchor + 1 } } };
    expect(isScanSnapshot(wrongParams)).toBe(false);

    const wrongScanTime = { ...shrink(), data: { ...shrink().data, scannedAt: new Date(anchor + 9000).toISOString() } };
    expect(isScanSnapshot(wrongScanTime)).toBe(false);

    const wrongWatch = { ...watch(), data: { ...watch().data, params: { method: 'watch', source: 'okx', anchor } } };
    expect(isScanSnapshot(wrongWatch)).toBe(false);

    const wrongHeat = { ...heat(), data: { ...heat().data, source: 'okx' } };
    expect(isScanSnapshot(wrongHeat)).toBe(false);

    const missingRows = { ...watch(), data: { ...watch().data, scanned: 'nope' } };
    expect(isScanSnapshot(missingRows)).toBe(false);

    const badRow = { ...shrink(), data: { ...shrink().data, scanned: [{ instrument: 'X' }] } };
    expect(isScanSnapshot(badRow)).toBe(false);

    const badHeatRow = { ...heat(), data: { ...heat().data, topGainers: [{ instrument: 'X' }] } };
    expect(isScanSnapshot(badHeatRow)).toBe(false);
  });

  it('reads a snapshot map defensively, skipping bad entries and flagging the response', () => {
    const valid = shrink();
    const result = readScanSnapshots({ snapshots: { shrink: valid, watch: { ...watch(), version: 99 } } });
    expect(result.snapshots).toEqual({ shrink: valid });
    expect(result.malformed).toBe(true);

    const clean = readScanSnapshots({ snapshots: { heat: heat() } });
    expect(clean.snapshots.heat).toEqual(heat());
    expect(clean.malformed).toBe(false);

    expect(readScanSnapshots({ snapshots: { unknown: {} } })).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots(null)).toEqual({ snapshots: {}, malformed: true });
    expect(readScanSnapshots({ snapshots: [] })).toEqual({ snapshots: {}, malformed: true });
  });
});
