import { useEffect, useRef, useState } from 'react';
import {
  heatReviewSnapshotKey,
  nextQueueInstrument,
  type HeatScanSnapshot,
} from './heat-review';

type ActiveReview = {
  snapshotKey: string;
  queue: string[];
  instrument: string;
};

function dedupeQueue(queue: readonly string[]): string[] {
  return [...new Set(queue.filter((instrument) => instrument.trim() !== ''))];
}

/**
 * Transient chart-browsing state for the shown heat snapshot. The queue is
 * frozen by the list at entry; closing/leaving/rescan never persists verdicts,
 * progress, or an open drawer.
 */
export function useHeatReview(snapshot: HeatScanSnapshot | null, active: boolean) {
  const snapshotKey = snapshot ? heatReviewSnapshotKey(snapshot) : null;
  const [reviewState, setReviewState] = useState<ActiveReview | null>(null);

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const snapshotKeyRef = useRef(snapshotKey);
  snapshotKeyRef.current = snapshotKey;
  const activeRef = useRef(active);
  activeRef.current = active;

  const activeReview = active && snapshotKey && reviewState?.snapshotKey === snapshotKey
    ? reviewState
    : null;
  const reviewRef = useRef<ActiveReview | null>(activeReview);
  reviewRef.current = activeReview;

  useEffect(() => {
    reviewRef.current = null;
    setReviewState(null);
  }, [snapshotKey, active]);

  function openReview(queue: readonly string[], instrument: string) {
    if (!activeRef.current || !snapshotRef.current || !snapshotKeyRef.current || !instrument) return;
    const instruments = dedupeQueue(queue);
    if (!instruments.includes(instrument)) instruments.unshift(instrument);
    const next: ActiveReview = {
      snapshotKey: snapshotKeyRef.current,
      queue: instruments,
      instrument,
    };
    reviewRef.current = next;
    setReviewState(next);
  }

  function startReview(queue: readonly string[]) {
    const instruments = dedupeQueue(queue);
    if (instruments[0]) openReview(instruments, instruments[0]);
  }

  function next() {
    const review = reviewRef.current;
    if (!review) return;
    const instrument = nextQueueInstrument(review.queue, review.instrument);
    if (!instrument) return;
    const nextReview = { ...review, instrument };
    reviewRef.current = nextReview;
    setReviewState(nextReview);
  }

  function closeReview() {
    reviewRef.current = null;
    setReviewState(null);
  }

  return {
    reviewInstrument: activeReview?.instrument ?? null,
    reviewQueue: activeReview?.queue ?? null,
    openReview,
    startReview,
    next,
    closeReview,
  };
}
