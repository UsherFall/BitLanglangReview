import type { ReviewTimeframe } from './trade';

/**
 * `'ray'` is the two-point tool offered by the toolbar: `points[0]` is the
 * endpoint and `points[1]` the direction point the line extends towards.
 * `'segment'` is no longer creatable — it stays in the union because drawings
 * saved before the swap still exist and must keep rendering.
 * `'brush'` is one continuous freehand stroke: its ordered points keep the
 * pointer's continuous (possibly fractional) seconds/prices instead of being
 * floored to a candlestick. Screen smoothing is display-only and never replaces
 * the persisted raw trajectory.
 */
export type ChartDrawingKind = 'horizontal' | 'segment' | 'ray' | 'brush';

/**
 * The board a drawing belongs to (10/26): which workflow drew it.
 *
 * - `'scan'`   — 选品's heat-review chart drawer (`HeatReviewDrawer`).
 * - `'review'` — the trade-review and free-replay charts.
 *
 * Visibility is board-scoped: a chart loads only its own board's lines
 * (canonical-instrument matched WITHIN the board), so a review level never
 * leaks into a scan-board chart and vice versa. The board is orthogonal to the
 * instrument's naming — a line keeps the native symbol of the chart it was
 * drawn on; `canonicalInstrument` bridges names inside one board (a scan-source
 * switch must not hide the coin's drawer lines).
 */
export type DrawingBoard = 'scan' | 'review';

export const DRAWING_BOARDS: DrawingBoard[] = ['scan', 'review'];

export function isDrawingBoard(value: unknown): value is DrawingBoard {
  return value === 'scan' || value === 'review';
}

export type ChartPoint = {
  time: number;
  price: number;
};

export type ChartDrawing = {
  id: string;
  tradeId: string | null;
  instrument: string;
  timeframe: ReviewTimeframe;
  kind: ChartDrawingKind;
  /** See `DrawingBoard`. Stamped by the chart at save time; never edited. */
  board: DrawingBoard;
  /**
   * The points of a drawing carry **seconds** (`time`), not milliseconds:
   * `pointFromClient` reads the x coordinate with lightweight-charts'
   * `timeScale().coordinateToTime(...)`, which returns seconds. Anything that
   * compares a point with a candlestick timestamp MUST convert seconds to
   * milliseconds first, or the comparison is off by 1000×.
   */
  points: ChartPoint[];
  /**
   * The close of the chart's last COMPLETED candlestick at the moment the
   * drawing was made (same timeframe), and that bar's timestamp (ms).
   *
   * They freeze the price basis the line was drawn in: a drawing made on one
   * exchange's chart can be rescaled onto another exchange's price basis
   * instead of guessed (venues price the same base slightly differently).
   *
   * Both are OPTIONAL: lines drawn before 10/21 have no reference and are
   * treated as unscaled (factor 1) by consumers that rescale across venues.
   */
  refPrice?: number;
  refTime?: number;
  createdAt: string;
  updatedAt: string;
};

export type SaveChartDrawingInput = Omit<ChartDrawing, 'id' | 'createdAt' | 'updatedAt'> & {
  id?: string;
};
