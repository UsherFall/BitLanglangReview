// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useHeatReview } from '../src/ui/use-heat-review';
import { makeHeatSnapshot } from './scan-snapshot-fixtures';

const QUEUE = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'] as const;

describe('useHeatReview', () => {
  it('opens a frozen deduped queue and advances without wrapping', () => {
    const { result } = renderHook(() => useHeatReview(makeHeatSnapshot(), true));

    act(() => result.current.openReview(['BTCUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'], 'BTCUSDT'));
    expect(result.current.reviewInstrument).toBe('BTCUSDT');
    expect(result.current.reviewQueue).toEqual([...QUEUE]);

    act(() => result.current.next());
    expect(result.current.reviewInstrument).toBe('ETHUSDT');
    act(() => result.current.next());
    expect(result.current.reviewInstrument).toBe('SOLUSDT');
    act(() => result.current.next());
    expect(result.current.reviewInstrument).toBe('SOLUSDT');
    expect(result.current.reviewQueue).toEqual([...QUEUE]);
    expect(result.current.openReview).toBeTypeOf('function');
  });

  it('starts at the first queued instrument and includes an unknown start instrument', () => {
    const { result } = renderHook(() => useHeatReview(makeHeatSnapshot(), true));

    act(() => result.current.startReview(QUEUE));
    expect(result.current.reviewInstrument).toBe('BTCUSDT');
    expect(result.current.reviewQueue).toEqual([...QUEUE]);

    act(() => result.current.closeReview());
    act(() => result.current.openReview(QUEUE, 'DOGEUSDT'));
    expect(result.current.reviewInstrument).toBe('DOGEUSDT');
    expect(result.current.reviewQueue).toEqual(['DOGEUSDT', ...QUEUE]);

    act(() => result.current.closeReview());
    act(() => result.current.startReview([]));
    expect(result.current.reviewInstrument).toBeNull();
    expect(result.current.reviewQueue).toBeNull();
  });

  it('does not open while inactive, closes on leaving the scan view, and drops the review on a new scan', () => {
    const first = makeHeatSnapshot();
    const rescanned = makeHeatSnapshot({
      scannedAt: '2026-12-29T00:00:01.000Z',
      savedAt: '2026-12-29T00:00:02.000Z',
    });
    const { result, rerender } = renderHook(
      ({ snapshot, active }: { snapshot: ReturnType<typeof makeHeatSnapshot>; active: boolean }) =>
        useHeatReview(snapshot, active),
      { initialProps: { snapshot: first, active: true } },
    );

    act(() => result.current.closeReview());
    rerender({ snapshot: first, active: false });
    act(() => result.current.openReview(QUEUE, 'BTCUSDT'));
    expect(result.current.reviewInstrument).toBeNull();

    rerender({ snapshot: first, active: true });
    act(() => result.current.openReview(QUEUE, 'BTCUSDT'));
    expect(result.current.reviewInstrument).toBe('BTCUSDT');
    expect(result.current.reviewQueue).toEqual([...QUEUE]);

    rerender({ snapshot: rescanned, active: true });
    expect(result.current.reviewInstrument).toBeNull();
    expect(result.current.reviewQueue).toBeNull();
  });

  it('keeps the open review when only savedAt differs for the same scan', () => {
    const first = makeHeatSnapshot();
    const resaved = makeHeatSnapshot({ savedAt: '2026-12-29T00:00:00.000Z' });
    const { result, rerender } = renderHook(
      ({ snapshot }: { snapshot: ReturnType<typeof makeHeatSnapshot> }) => useHeatReview(snapshot, true),
      { initialProps: { snapshot: first } },
    );

    act(() => result.current.openReview(QUEUE, 'BTCUSDT'));
    rerender({ snapshot: resaved });
    expect(result.current.reviewInstrument).toBe('BTCUSDT');
    expect(result.current.reviewQueue).toEqual([...QUEUE]);
  });
});
