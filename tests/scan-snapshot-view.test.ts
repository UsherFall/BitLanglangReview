import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HeatScanPayload } from '../src/domain/market-heat';
import { isScanSnapshot, type ScanSnapshot, type ScanSnapshots } from '../src/domain/scan-snapshot';
import * as scanView from '../src/ui/scan-snapshot-view';
import {
  SCAN_SCOPE_LABELS,
  SCAN_SOURCE_LABELS,
  SNAPSHOT_LOAD_WARNING,
  SNAPSHOT_PARTIAL_WARNING,
  anchorScanLabel,
  buildScanSnapshot,
  collectScanWarnings,
  formFromSnapshot,
  hydrateScanWorkspace,
  localDateTimeLabel,
  snapshotContextLabel,
  toLocalDateTimeInput,
} from '../src/ui/scan-snapshot-view';
import {
  SNAPSHOT_ANCHOR,
  SNAPSHOT_SAVED_AT,
  SNAPSHOT_SCANNED_AT,
  makeHeatSnapshot,
} from './scan-snapshot-fixtures';

/** A local-time anchor, so the formatted wall-clock text is timezone independent. */
const LOCAL_ANCHOR = new Date(2026, 11, 28, 9, 5, 0).getTime();

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Raw legacy rows that can still show up in an old snapshots map. */
function legacyEntry(method: 'shrink' | 'watch') {
  return {
    version: 1,
    method,
    scope: 'crypto',
    source: 'bitget',
    anchor: SNAPSHOT_ANCHOR,
    anchorExplicit: false,
    scannedAt: SNAPSHOT_SCANNED_AT,
    savedAt: SNAPSHOT_SAVED_AT,
    data: { scanned: [], params: { method, source: 'bitget', anchor: SNAPSHOT_ANCHOR } },
  };
}

describe('scan snapshot time labels', () => {
  it('formats an epoch as local YYYY-MM-DD HH:mm and as a datetime-local input value', () => {
    expect(localDateTimeLabel(LOCAL_ANCHOR)).toBe('2026-12-28 09:05');
    expect(toLocalDateTimeInput(LOCAL_ANCHOR)).toBe('2026-12-28T09:05');
    // Single-digit month/day/hour/minute are zero padded.
    const early = new Date(2026, 0, 2, 3, 4, 0).getTime();
    expect(localDateTimeLabel(early)).toBe('2026-01-02 03:04');
    expect(toLocalDateTimeInput(early)).toBe('2026-01-02T03:04');
  });

  it('degrades invalid epochs instead of rendering NaN text', () => {
    expect(localDateTimeLabel(Number.NaN)).toBe('—');
    expect(toLocalDateTimeInput(Number.NaN)).toBe('');
  });

  it('labels an explicit anchor as 锚点 and a realtime scan as 扫描时点 — never 当前', () => {
    const explicit = anchorScanLabel({ anchor: LOCAL_ANCHOR, anchorExplicit: true });
    const realtime = anchorScanLabel({ anchor: LOCAL_ANCHOR, anchorExplicit: false });
    expect(explicit).toBe('锚点 2026-12-28 09:05');
    expect(realtime).toBe('扫描时点 2026-12-28 09:05');
    expect(explicit).not.toContain('当前');
    expect(realtime).not.toContain('当前');
  });

  it('builds the context from scannedAt + source + anchor label (old snapshot is not "now")', () => {
    const snapshot = makeHeatSnapshot({
      anchor: new Date(2026, 11, 28, 11, 0, 0).getTime(),
      anchorExplicit: true,
      source: 'okx',
      scannedAt: new Date(2026, 11, 28, 12, 0, 30).toISOString(),
    });
    // Move the wall clock far away: the label must still use snapshot.scannedAt.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2030, 0, 1, 12, 0, 0));
    expect(snapshotContextLabel(snapshot)).toBe('扫描于 2026-12-28 12:00 · OKX · 锚点 2026-12-28 11:00');
    expect(snapshotContextLabel(snapshot)).not.toContain('2030');
    expect(snapshotContextLabel(snapshot)).not.toContain('当前');
  });

  it('uses 扫描时点 for a realtime snapshot and the source display label', () => {
    const snapshot = makeHeatSnapshot({
      anchor: new Date(2026, 11, 28, 11, 0, 0).getTime(),
      anchorExplicit: false,
      source: 'binance',
      scannedAt: new Date(2026, 11, 28, 11, 0, 20).toISOString(),
    });
    expect(snapshotContextLabel(snapshot)).toBe('扫描于 2026-12-28 11:00 · 币安 · 扫描时点 2026-12-28 11:00');
  });

  it('keeps the shared scope / source display labels', () => {
    expect(SCAN_SCOPE_LABELS).toEqual({ crypto: '加密', equity: '股票' });
    expect(SCAN_SOURCE_LABELS).toEqual({ binance: '币安', okx: 'OKX', bitget: 'Bitget' });
    expect(SNAPSHOT_LOAD_WARNING).toBeTruthy();
    expect(SNAPSHOT_PARTIAL_WARNING).toBeTruthy();
  });
});

describe('removed multi-method helpers', () => {
  it('no longer exports the method selector / per-method snapshot / storage-key helpers', () => {
    expect('selectInitialMethod' in scanView).toBe(false);
    expect('snapshotForMethod' in scanView).toBe(false);
    expect('SCAN_ACTIVE_METHOD_STORAGE_KEY' in scanView).toBe(false);
  });
});

describe('formFromSnapshot (heat-only)', () => {
  it('restores the equity scope and explicit anchor input from a heat snapshot', () => {
    const snapshot = makeHeatSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      source: 'okx',
      scope: 'equity',
    });
    const form = formFromSnapshot(snapshot);
    expect(form).toEqual({
      scope: 'equity',
      source: 'okx',
      anchorInput: '2026-12-28T09:05',
    });
    // No method / topN / minQuoteVolume24h form fields remain.
    expect(Object.keys(form).sort()).toEqual(['anchorInput', 'scope', 'source']);
  });

  it('restores the crypto scope and leaves a realtime anchor input empty', () => {
    const snapshot = makeHeatSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: false,
      source: 'bitget',
      scope: 'crypto',
    });
    expect(formFromSnapshot(snapshot)).toEqual({
      scope: 'crypto',
      source: 'bitget',
      anchorInput: '',
    });
  });

  it('keeps a crypto-scope explicit anchor as a datetime-local value', () => {
    const snapshot = makeHeatSnapshot({ anchor: LOCAL_ANCHOR, anchorExplicit: true, scope: 'crypto' });
    expect(formFromSnapshot(snapshot)).toEqual({
      scope: 'crypto',
      source: 'bitget',
      anchorInput: '2026-12-28T09:05',
    });
  });
});

describe('hydrateScanWorkspace (heat-only)', () => {
  it('restores the heat snapshot entirely (scope equity included) and ignores the live config source', () => {
    const snapshot = makeHeatSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      source: 'okx',
      scope: 'equity',
    });
    const hydrated = hydrateScanWorkspace({ snapshots: { heat: snapshot }, configSource: 'binance' });
    expect(hydrated).toEqual({
      scope: 'equity',
      source: 'okx',
      anchorInput: '2026-12-28T09:05',
      result: snapshot,
    });
    expect(hydrated.result).toBe(snapshot);
  });

  it('restores a realtime heat snapshot with an empty anchor input', () => {
    const snapshot = makeHeatSnapshot({ anchor: SNAPSHOT_ANCHOR, anchorExplicit: false, scope: 'crypto' });
    const hydrated = hydrateScanWorkspace({ snapshots: { heat: snapshot }, configSource: 'binance' });
    expect(hydrated).toEqual({
      scope: 'crypto',
      source: 'bitget',
      anchorInput: '',
      result: snapshot,
    });
  });

  it('uses the config source + crypto defaults when there is no heat snapshot', () => {
    const hydrated = hydrateScanWorkspace({ snapshots: {}, configSource: 'okx' });
    expect(hydrated).toEqual({
      scope: 'crypto',
      source: 'okx',
      anchorInput: '',
      result: null,
    });
  });

  it('falls back to the shared default source when configSource is missing/invalid', () => {
    for (const configSource of [undefined, null, '', 'not-a-source', 42]) {
      expect(hydrateScanWorkspace({ snapshots: {}, configSource })).toEqual({
        scope: 'crypto',
        source: 'bitget',
        anchorInput: '',
        result: null,
      });
    }
  });

  it('ignores legacy shrink/watch entries and restores only the heat snapshot when both are present', () => {
    const heat = makeHeatSnapshot({ scope: 'equity', source: 'okx' });
    const snapshots = { shrink: legacyEntry('shrink'), watch: legacyEntry('watch'), heat } as unknown as ScanSnapshots;
    const hydrated = hydrateScanWorkspace({ snapshots, configSource: 'binance' });
    expect(hydrated.result).toBe(heat);
    expect(hydrated.scope).toBe('equity');
    expect(hydrated.source).toBe('okx');
  });

  it('returns the empty form when only legacy shrink/watch entries are present', () => {
    const snapshots = { shrink: legacyEntry('shrink'), watch: legacyEntry('watch') } as unknown as ScanSnapshots;
    expect(hydrateScanWorkspace({ snapshots, configSource: 'okx' })).toEqual({
      scope: 'crypto',
      source: 'okx',
      anchorInput: '',
      result: null,
    });
  });
});

describe('buildScanSnapshot (heat-only)', () => {
  it('takes scope from the context and lets the response echoes win for source/anchor/scannedAt', () => {
    const echoAnchor = new Date(2026, 11, 28, 10, 30, 0).getTime();
    const echoScannedAt = new Date(2026, 11, 28, 11, 0, 30).toISOString();
    const payload = makeHeatSnapshot({
      anchor: echoAnchor,
      anchorExplicit: false,
      source: 'binance',
      scannedAt: echoScannedAt,
    }).data;

    const snapshot = buildScanSnapshot(
      { scope: 'equity', source: 'okx', anchor: LOCAL_ANCHOR },
      payload,
      SNAPSHOT_SAVED_AT,
    );

    expect(isScanSnapshot(snapshot)).toBe(true);
    expect(snapshot).toMatchObject({
      version: 1,
      method: 'heat',
      scope: 'equity', // context, never hard-coded crypto
      source: 'binance', // response echo wins over the request source
      anchor: echoAnchor, // response echo wins over the requested anchor
      anchorExplicit: true, // the request did carry an explicit anchor
      scannedAt: echoScannedAt,
      savedAt: SNAPSHOT_SAVED_AT,
    });
    expect(snapshot.data).toEqual(payload);
  });

  it('builds a crypto-scope realtime snapshot from a full payload', () => {
    const payload = makeHeatSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: false,
      source: 'okx',
      scannedAt: SNAPSHOT_SCANNED_AT,
    }).data;
    const snapshot = buildScanSnapshot(
      { scope: 'crypto', source: 'bitget', anchor: null },
      payload,
      SNAPSHOT_SAVED_AT,
    );

    expect(isScanSnapshot(snapshot)).toBe(true);
    expect(snapshot).toMatchObject({
      version: 1,
      method: 'heat',
      scope: 'crypto',
      source: 'okx',
      anchor: LOCAL_ANCHOR,
      anchorExplicit: false,
      scannedAt: SNAPSHOT_SCANNED_AT,
      savedAt: SNAPSHOT_SAVED_AT,
    });
    expect(snapshot.data).toEqual(payload);
  });

  it('fills missing echo fields from the request context and savedAt', () => {
    const minimal = {
      tier: 'neutral',
      stats: {
        poolSize: 0,
        coveredCount: 0,
        medianChangePct: 0,
        upCount: 0,
        downCount: 0,
        volatileCount: 0,
      },
      topGainers: [],
      topLosers: [],
      activityCandidates: [],
      activityPoolSize: 0,
      reviewCoin: null,
      skipped: { closedCount: 0, noDataCount: 0, unmappedReviewInstrument: false },
      warnings: [],
    } as unknown as HeatScanPayload;

    const realtime = buildScanSnapshot({ scope: 'equity', source: 'okx', anchor: null }, minimal, SNAPSHOT_SAVED_AT);
    expect(isScanSnapshot(realtime)).toBe(true);
    expect(realtime).toMatchObject({
      method: 'heat',
      scope: 'equity',
      source: 'okx',
      anchor: Date.parse(SNAPSHOT_SAVED_AT),
      anchorExplicit: false,
      scannedAt: SNAPSHOT_SAVED_AT,
      savedAt: SNAPSHOT_SAVED_AT,
    });

    const anchored = buildScanSnapshot({ scope: 'equity', source: 'okx', anchor: LOCAL_ANCHOR }, minimal, SNAPSHOT_SAVED_AT);
    expect(isScanSnapshot(anchored)).toBe(true);
    expect(anchored).toMatchObject({
      scope: 'equity',
      source: 'okx',
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      scannedAt: SNAPSHOT_SAVED_AT,
    });
  });

  it('strips transient snapshotWarning from the snapshot while keeping warnings in data', () => {
    const response: HeatScanPayload = {
      ...makeHeatSnapshot({ source: 'okx', anchor: SNAPSHOT_ANCHOR, anchorExplicit: false }).data,
      warnings: ['限频退避 1 次'],
      snapshotWarning: '本次结果未能保存，刷新后可能只看到上次结果',
    };
    const snapshot = buildScanSnapshot(
      { scope: 'equity', source: 'bitget', anchor: null },
      response,
      SNAPSHOT_SAVED_AT,
    );

    expect(isScanSnapshot(snapshot)).toBe(true);
    expect('snapshotWarning' in (snapshot.data as object)).toBe(false);
    expect(snapshot.data.warnings).toEqual(['限频退避 1 次']);
    expect(snapshot).toMatchObject({
      method: 'heat',
      scope: 'equity',
      source: 'okx',
      anchor: SNAPSHOT_ANCHOR,
      anchorExplicit: false,
      scannedAt: SNAPSHOT_SCANNED_AT,
    });
  });

  it('always produces a heat snapshot the domain guard accepts', () => {
    const snapshot: ScanSnapshot = buildScanSnapshot(
      { scope: 'crypto', source: 'okx', anchor: null },
      makeHeatSnapshot({ source: 'binance', scope: 'equity' }).data,
      SNAPSHOT_SAVED_AT,
    );
    expect(snapshot.method).toBe('heat');
    expect(isScanSnapshot(snapshot)).toBe(true);
  });
});

describe('collectScanWarnings', () => {
  it('merges data.warnings with the transient snapshotWarning at the end', () => {
    expect(collectScanWarnings({ warnings: ['warn-a', 'warn-b'], snapshotWarning: '未能保存' })).toEqual(['warn-a', 'warn-b', '未能保存']);
  });

  it('drops non-string warnings and an empty snapshotWarning', () => {
    expect(collectScanWarnings({ warnings: ['ok', 3, null, 'also'], snapshotWarning: '   ' })).toEqual(['ok', 'also']);
    expect(collectScanWarnings({})).toEqual([]);
    expect(collectScanWarnings({ warnings: 'nope' })).toEqual([]);
  });
});
