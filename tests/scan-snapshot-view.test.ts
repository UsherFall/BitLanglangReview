import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScanResponse } from '../src/domain/coin-scan';
import { isScanSnapshot, type ScanSnapshots } from '../src/domain/scan-snapshot';
import { defaultScanParams } from '../src/domain/scan-scope';
import {
  anchorScanLabel,
  buildScanSnapshot,
  collectScanWarnings,
  formFromSnapshot,
  hydrateScanWorkspace,
  localDateTimeLabel,
  selectInitialMethod,
  snapshotContextLabel,
  toLocalDateTimeInput,
} from '../src/ui/scan-snapshot-view';
import {
  SNAPSHOT_ANCHOR,
  SNAPSHOT_SAVED_AT,
  SNAPSHOT_SCANNED_AT,
  makeHeatSnapshot,
  makeScanRow,
  makeShrinkSnapshot,
  makeWatchSnapshot,
} from './scan-snapshot-fixtures';

/** A local-time anchor, so the formatted wall-clock text is timezone independent. */
const LOCAL_ANCHOR = new Date(2026, 11, 28, 9, 5, 0).getTime();

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
    const snapshot = makeShrinkSnapshot({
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
    const snapshot = makeWatchSnapshot({
      anchor: new Date(2026, 11, 28, 11, 0, 0).getTime(),
      anchorExplicit: false,
      source: 'binance',
      scannedAt: new Date(2026, 11, 28, 11, 0, 20).toISOString(),
    });
    expect(snapshotContextLabel(snapshot)).toBe('扫描于 2026-12-28 11:00 · 币安 · 扫描时点 2026-12-28 11:00');
  });
});

describe('formFromSnapshot', () => {
  it('restores the shrink cap, volume floor and explicit anchor input', () => {
    const snapshot = makeShrinkSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      source: 'okx',
      scope: 'equity',
      topN: 300,
      minQuoteVolume24h: 123456,
    });
    expect(formFromSnapshot(snapshot)).toEqual({
      scope: 'equity',
      source: 'okx',
      method: 'shrink',
      topN: '300',
      minQuoteVolume24h: '123456',
      anchorInput: '2026-12-28T09:05',
    });
  });

  it('keeps an uncapped shrink cap empty (= whole pool) and a realtime anchor input empty', () => {
    const snapshot = makeShrinkSnapshot({ anchor: LOCAL_ANCHOR, anchorExplicit: false });
    const form = formFromSnapshot(snapshot);
    expect(form.topN).toBe('');
    expect(form.minQuoteVolume24h).toBe(String(defaultScanParams('bitget', 'crypto').minQuoteVolume24h));
    expect(form.anchorInput).toBe('');
  });

  it('uses the defaults for the snapshot source × scope on watch and heat (no visible param inputs)', () => {
    const watch = makeWatchSnapshot({ anchor: LOCAL_ANCHOR, anchorExplicit: true, source: 'binance', scope: 'equity' });
    const watchForm = formFromSnapshot(watch);
    expect(watchForm.method).toBe('watch');
    expect(watchForm.scope).toBe('equity');
    expect(watchForm.source).toBe('binance');
    expect(watchForm.topN).toBe('');
    expect(watchForm.minQuoteVolume24h).toBe(String(defaultScanParams('binance', 'equity').minQuoteVolume24h));
    expect(watchForm.anchorInput).toBe('2026-12-28T09:05');

    const heat = makeHeatSnapshot({ anchor: LOCAL_ANCHOR, anchorExplicit: false, source: 'okx' });
    const heatForm = formFromSnapshot(heat);
    expect(heatForm.method).toBe('heat');
    expect(heatForm.scope).toBe('crypto');
    expect(heatForm.source).toBe('okx');
    expect(heatForm.minQuoteVolume24h).toBe(String(defaultScanParams('okx', 'crypto').minQuoteVolume24h));
    expect(heatForm.anchorInput).toBe('');
  });

  it('normalizes an out-of-contract equity heat snapshot to the crypto scope', () => {
    const heat = makeHeatSnapshot({ anchor: LOCAL_ANCHOR, anchorExplicit: false, scope: 'equity' });
    expect(heat.scope).toBe('crypto'); // fixture forces crypto for heat
    const forced = { ...heat, scope: 'equity' as const };
    expect(formFromSnapshot(forced).scope).toBe('crypto');
    expect(formFromSnapshot(forced).minQuoteVolume24h).toBe(String(defaultScanParams('bitget', 'crypto').minQuoteVolume24h));
  });
});

describe('selectInitialMethod', () => {
  it('prefers a valid stored method over the newest snapshot', () => {
    const snapshots: ScanSnapshots = {
      shrink: makeShrinkSnapshot({ savedAt: '2026-12-28T01:00:00.000Z' }),
      watch: makeWatchSnapshot({ savedAt: '2026-12-28T02:00:00.000Z' }),
    };
    expect(selectInitialMethod('shrink', snapshots)).toBe('shrink');
    expect(selectInitialMethod('watch', snapshots)).toBe('watch');
  });

  it('picks the newest savedAt snapshot when nothing valid is stored', () => {
    const snapshots: ScanSnapshots = {
      shrink: makeShrinkSnapshot({ savedAt: '2026-12-28T01:00:00.000Z' }),
      watch: makeWatchSnapshot({ savedAt: '2026-12-28T03:00:00.000Z' }),
      heat: makeHeatSnapshot({ savedAt: '2026-12-28T02:00:00.000Z' }),
    };
    expect(selectInitialMethod(null, snapshots)).toBe('watch');
    expect(selectInitialMethod('box', snapshots)).toBe('watch');
    expect(selectInitialMethod('garbage', snapshots)).toBe('watch');
  });

  it('falls back to shrink when there are no snapshots or the stored value is invalid', () => {
    expect(selectInitialMethod(null, {})).toBe('shrink');
    expect(selectInitialMethod('nope', {})).toBe('shrink');
  });

  it('does not select an out-of-contract equity heat snapshot by recency', () => {
    const snapshots: ScanSnapshots = {
      shrink: makeShrinkSnapshot({ savedAt: '2026-12-28T01:00:00.000Z' }),
      heat: { ...makeHeatSnapshot({ savedAt: '2026-12-28T04:00:00.000Z' }), scope: 'equity' },
    };
    expect(selectInitialMethod(null, snapshots)).toBe('shrink');
  });
});

describe('hydrateScanWorkspace', () => {
  it('restores the chosen snapshot entirely and ignores the live config source', () => {
    const watch = makeWatchSnapshot({
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      source: 'okx',
      scope: 'equity',
      savedAt: '2026-12-28T02:00:00.000Z',
    });
    const hydrated = hydrateScanWorkspace({
      snapshots: { shrink: makeShrinkSnapshot({ savedAt: '2026-12-28T01:00:00.000Z' }), watch },
      storedMethod: 'watch',
      configSource: 'binance',
    });
    expect(hydrated.method).toBe('watch');
    expect(hydrated.scope).toBe('equity');
    expect(hydrated.source).toBe('okx');
    expect(hydrated.result).toBe(watch);
    expect(hydrated.anchorInput).toBe('2026-12-28T09:05');
    expect(hydrated.minQuoteVolume24h).toBe(String(defaultScanParams('okx', 'equity').minQuoteVolume24h));
  });

  it('uses the config default source + default params when the initial method has no snapshot', () => {
    const hydrated = hydrateScanWorkspace({
      snapshots: { watch: makeWatchSnapshot({ savedAt: '2026-12-28T02:00:00.000Z' }) },
      storedMethod: 'shrink',
      configSource: 'okx',
    });
    expect(hydrated).toEqual({
      method: 'shrink',
      scope: 'crypto',
      source: 'okx',
      topN: '',
      minQuoteVolume24h: String(defaultScanParams('okx', 'crypto').minQuoteVolume24h),
      anchorInput: '',
      result: null,
    });
  });

  it('falls back to the shared default source (and shrink) when there is nothing stored', () => {
    const hydrated = hydrateScanWorkspace({ snapshots: {}, storedMethod: null });
    expect(hydrated.method).toBe('shrink');
    expect(hydrated.scope).toBe('crypto');
    expect(hydrated.source).toBe('bitget');
    expect(hydrated.topN).toBe('');
    expect(hydrated.minQuoteVolume24h).toBe(String(defaultScanParams('bitget', 'crypto').minQuoteVolume24h));
    expect(hydrated.result).toBeNull();
  });

  it('initializes a stored heat method with crypto scope even without a heat snapshot', () => {
    const hydrated = hydrateScanWorkspace({ snapshots: {}, storedMethod: 'heat', configSource: 'okx' });
    expect(hydrated.method).toBe('heat');
    expect(hydrated.scope).toBe('crypto');
    expect(hydrated.source).toBe('okx');
    expect(hydrated.anchorInput).toBe('');
    expect(hydrated.result).toBeNull();
  });

  it('ignores an equity-scoped heat snapshot and returns the empty heat state', () => {
    const badHeat = { ...makeHeatSnapshot({ savedAt: '2026-12-28T04:00:00.000Z' }), scope: 'equity' as const };
    const hydrated = hydrateScanWorkspace({ snapshots: { heat: badHeat }, storedMethod: 'heat', configSource: 'okx' });
    expect(hydrated.method).toBe('heat');
    expect(hydrated.scope).toBe('crypto');
    expect(hydrated.result).toBeNull();
    expect(hydrated.source).toBe('okx');
  });
});

describe('buildScanSnapshot', () => {
  const shrinkContext = {
    method: 'shrink' as const,
    scope: 'crypto' as const,
    source: 'bitget' as const,
    anchor: null,
  };

  it('builds a guard-valid shrink snapshot from the response (realtime anchor)', () => {
    const response = makeShrinkSnapshot({ topN: 300, minQuoteVolume24h: 500000 }).data;
    const snapshot = buildScanSnapshot(shrinkContext, response, SNAPSHOT_SAVED_AT);
    expect(isScanSnapshot(snapshot)).toBe(true);
    expect(snapshot).toMatchObject({
      version: 1,
      method: 'shrink',
      scope: 'crypto',
      source: 'bitget',
      anchor: SNAPSHOT_ANCHOR,
      anchorExplicit: false,
      scannedAt: SNAPSHOT_SCANNED_AT,
      savedAt: SNAPSHOT_SAVED_AT,
    });
    expect(snapshot.data).toEqual(response);
    if (snapshot.method !== 'shrink') throw new Error('expected a shrink snapshot');
    expect(snapshot.data.params).toMatchObject({ topN: 300, minQuoteVolume24h: 500000, anchor: SNAPSHOT_ANCHOR });
  });

  it('marks an explicit anchor and keeps the response echo authoritative', () => {
    const anchor = LOCAL_ANCHOR;
    const response = makeShrinkSnapshot({ anchor, anchorExplicit: true, source: 'okx', scope: 'equity' }).data;
    const snapshot = buildScanSnapshot(
      { method: 'shrink', scope: 'crypto', source: 'bitget', anchor },
      response,
      SNAPSHOT_SAVED_AT,
    );
    expect(isScanSnapshot(snapshot)).toBe(true);
    expect(snapshot.anchorExplicit).toBe(true);
    expect(snapshot.anchor).toBe(anchor);
    // The response's resolved source/scope win over the request echo.
    expect(snapshot.source).toBe('okx');
    expect(snapshot.scope).toBe('equity');
  });

  it('builds watch and heat snapshots (heat is always crypto, scannedAt comes from the payload)', () => {
    const watchResponse = makeWatchSnapshot({ anchor: LOCAL_ANCHOR, anchorExplicit: true, source: 'okx', scope: 'equity' }).data;
    const watch = buildScanSnapshot(
      { method: 'watch', scope: 'equity', source: 'okx', anchor: LOCAL_ANCHOR },
      watchResponse,
      SNAPSHOT_SAVED_AT,
    );
    expect(isScanSnapshot(watch)).toBe(true);
    expect(watch).toMatchObject({ method: 'watch', scope: 'equity', source: 'okx', anchor: LOCAL_ANCHOR, anchorExplicit: true });
    if (watch.method !== 'watch') throw new Error('expected a watch snapshot');
    expect(watch.data.params).toEqual({ method: 'watch', source: 'okx', anchor: LOCAL_ANCHOR });

    const heatResponse = makeHeatSnapshot({ anchor: LOCAL_ANCHOR, anchorExplicit: false, source: 'binance' }).data;
    const heat = buildScanSnapshot(
      { method: 'heat', scope: 'crypto', source: 'binance', anchor: null },
      heatResponse,
      SNAPSHOT_SAVED_AT,
    );
    expect(isScanSnapshot(heat)).toBe(true);
    expect(heat).toMatchObject({
      method: 'heat',
      scope: 'crypto',
      source: 'binance',
      anchor: LOCAL_ANCHOR,
      anchorExplicit: false,
      scannedAt: SNAPSHOT_SCANNED_AT,
    });
    expect(heat.data).toEqual(heatResponse);
  });

  it('strips transient snapshotWarning from the snapshot while keeping result warnings in data', () => {
    const base = makeShrinkSnapshot().data;
    const response: ScanResponse = {
      ...base,
      warnings: ['限频退避 1 次'],
      snapshotWarning: '本次结果未能保存，刷新后可能只看到上次结果',
    };
    const snapshot = buildScanSnapshot(shrinkContext, response, SNAPSHOT_SAVED_AT);
    expect(isScanSnapshot(snapshot)).toBe(true);
    expect('snapshotWarning' in snapshot.data).toBe(false);
    expect(snapshot.data.warnings).toEqual(['限频退避 1 次']);
  });

  it('fills echo fields from the request when a minimal response omits them (still a valid snapshot)', () => {
    const minimal = {
      scanned: [makeScanRow()],
      qualifiedCount: 1,
      params: { method: 'shrink' },
      scannedAt: SNAPSHOT_SCANNED_AT,
    } as unknown as ScanResponse;
    const snapshot = buildScanSnapshot(
      { method: 'shrink', scope: 'equity', source: 'okx', anchor: LOCAL_ANCHOR, topN: 42, minQuoteVolume24h: 777 },
      minimal,
      SNAPSHOT_SAVED_AT,
    );
    expect(isScanSnapshot(snapshot)).toBe(true);
    expect(snapshot).toMatchObject({
      scope: 'equity',
      source: 'okx',
      anchor: LOCAL_ANCHOR,
      anchorExplicit: true,
      scannedAt: SNAPSHOT_SCANNED_AT,
    });
    if (snapshot.method !== 'shrink') throw new Error('expected a shrink snapshot');
    expect(snapshot.data.params).toEqual({
      method: 'shrink',
      scope: 'equity',
      source: 'okx',
      topN: 42,
      minQuoteVolume24h: 777,
      anchor: LOCAL_ANCHOR,
    });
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
