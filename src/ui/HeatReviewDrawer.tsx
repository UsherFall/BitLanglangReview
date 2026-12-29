import { useState } from 'react';
import { shortInstrument } from '../domain/instrument-symbol';
import { reviewTimeframes, type ReviewTimeframe } from '../domain/trade';
import { CopyInstrumentButton } from './CopyInstrumentButton';
import {
  heatQueueIndex,
  nextQueueInstrument,
  type HeatScanSnapshot,
} from './heat-review';
import { OtherCoinChart } from './OtherCoinChart';

/**
 * Focused manual chart-browsing drawer for the heat worklist. It reuses the
 * same range chart and scan drawing board as the main-rally drawer, but keeps
 * its own timeframe and frozen queue position.
 */
export function HeatReviewDrawer({
  snapshot,
  instrument,
  queue,
  onClose,
  onNext,
}: {
  snapshot: HeatScanSnapshot;
  instrument: string;
  queue: readonly string[];
  onClose: () => void;
  onNext: () => void;
}) {
  const [timeframe, setTimeframe] = useState<ReviewTimeframe>('1D');
  // Keep the current-chart anchor fixed for this browsing session. Recomputing
  // Date.now() on every render would make OtherCoinChart refetch.
  const [entryTime] = useState(() => new Date().toISOString());
  const index = heatQueueIndex(queue, instrument);
  const position = index >= 0 ? index + 1 : 1;
  const atEnd = nextQueueInstrument(queue, instrument) === null;

  return (
    <div className="chart-float-stack level-drawer-stack heat-review-stack">
      <div className="level-drawer heat-review-drawer" aria-label="热度筛图">
        <div className="level-drawer-head heat-review-head">
          <b className="heat-review-position">筛图 {position}/{queue.length}</b>
          <div className="heat-review-coin">
            <strong>{shortInstrument(instrument)}</strong>
            <CopyInstrumentButton instrument={instrument} className="coin-scan-copy heat-review-copy" />
          </div>
          <div className="timeframes" aria-label="筛图周期">
            {reviewTimeframes.map((item) => (
              <button
                key={item}
                type="button"
                className={item === timeframe ? 'selected' : ''}
                onClick={() => setTimeframe(item)}
              >
                {item}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="coin-scan-copy heat-review-next"
            disabled={atEnd}
            title={atEnd ? '已到本轮队列末尾' : '直接看下一只'}
            onClick={onNext}
          >
            {atEnd ? '已到末尾' : '下一只'}
          </button>
          <button type="button" className="level-drawer-close" onClick={onClose}>关闭</button>
        </div>
        <OtherCoinChart
          key={`${snapshot.source}:${instrument}`}
          entryTime={entryTime}
          timeframe={timeframe}
          candleSource={snapshot.source}
          initialInstrument={instrument}
          drawable
          board="scan"
          onClose={onClose}
        />
      </div>
    </div>
  );
}
