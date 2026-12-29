import type { ScanSnapshot } from '../domain/scan-snapshot';

export type HeatScanSnapshot = Extract<ScanSnapshot, { method: 'heat' }>;

/**
 * Identity of the displayed heat scan for the transient chart-browsing queue.
 * `savedAt` is intentionally excluded (browser local and server timestamps can
 * differ for the same successful scan); no verdict or progress is persisted.
 */
export function heatReviewSnapshotKey(snapshot: HeatScanSnapshot): string {
  return JSON.stringify([
    snapshot.method,
    snapshot.source,
    snapshot.scope,
    snapshot.anchor,
    snapshot.scannedAt,
  ]);
}

/** Zero-based position in the frozen queue, or -1 when absent. */
export function heatQueueIndex(queue: readonly string[], current: string): number {
  return queue.indexOf(current);
}

/** Next queued instrument after `current`; null at the end or when absent. Never wraps. */
export function nextQueueInstrument(queue: readonly string[], current: string): string | null {
  const index = queue.indexOf(current);
  if (index < 0 || index >= queue.length - 1) return null;
  return queue[index + 1] ?? null;
}
