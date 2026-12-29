import { describe, expect, it } from 'vitest';
import {
  heatQueueIndex,
  heatReviewSnapshotKey,
  nextQueueInstrument,
} from '../src/ui/heat-review';
import { makeHeatSnapshot } from './scan-snapshot-fixtures';

describe('heat review queue helpers', () => {
  it('reports the queue position and the next instrument without wrapping', () => {
    const queue = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
    expect(heatQueueIndex(queue, 'ETHUSDT')).toBe(1);
    expect(heatQueueIndex(queue, 'DOGEUSDT')).toBe(-1);
    expect(nextQueueInstrument(queue, 'BTCUSDT')).toBe('ETHUSDT');
    expect(nextQueueInstrument(queue, 'SOLUSDT')).toBeNull();
    expect(nextQueueInstrument(queue, 'DOGEUSDT')).toBeNull();
  });

  it('uses refresh-stable scan metadata and ignores savedAt and candidate rows', () => {
    const base = makeHeatSnapshot();
    const sameScanOtherSavedAt = makeHeatSnapshot({ savedAt: '2026-12-29T00:00:00.000Z' });
    expect(heatReviewSnapshotKey(sameScanOtherSavedAt)).toBe(heatReviewSnapshotKey(base));
    expect(heatReviewSnapshotKey(makeHeatSnapshot({ scannedAt: '2026-12-29T00:00:01.000Z' })))
      .not.toBe(heatReviewSnapshotKey(base));
    expect(heatReviewSnapshotKey(makeHeatSnapshot({ source: 'okx' }))).not.toBe(heatReviewSnapshotKey(base));
  });
});
