import { getStrokePoints } from 'perfect-freehand';
import type { IChartApi, UTCTimestamp } from 'lightweight-charts';
import type { Candlestick } from '../domain/candlestick';
import type { ReviewTimeframe } from '../domain/trade';
import { timeframeMs } from './chart-time';

/** The chart + timeframe + loaded candles a brush coordinate is resolved against. */
export type BrushCoordinateContext = {
  chart: IChartApi;
  timeframe: ReviewTimeframe;
  candles: Candlestick[];
};

type TimeAnchor = {
  time: number;
  x: number;
};

/**
 * Convert a screen x to continuous seconds for a freehand brush.
 *
 * lightweight-charts' coordinateToTime AND coordinateToLogical both quantize
 * to an integer bar. A brush needs sub-bar precision instead: interpolate
 * between the real coordinates of adjacent loaded Candlesticks, and use the
 * active timeframe's grid only outside the loaded window. This is the inverse
 * of coordinateForTime's gap interpolation / boundary extrapolation.
 */
export function timeForBrushCoordinate(x: number, context: BrushCoordinateContext): number | null {
  if (!Number.isFinite(x)) return null;
  const timeScale = context.chart.timeScale();
  const anchors: TimeAnchor[] = [];
  const ordered = [...context.candles].sort((a, b) => a.timestamp - b.timestamp);
  for (const candle of ordered) {
    const time = candle.timestamp / 1000;
    if (!Number.isFinite(time)) continue;
    const coordinate = timeScale.timeToCoordinate(time as UTCTimestamp);
    if (coordinate != null && Number.isFinite(coordinate)) anchors.push({ time, x: coordinate });
  }
  if (!anchors.length) return null;
  for (let index = 1; index < anchors.length; index += 1) {
    if (!(anchors[index]!.x > anchors[index - 1]!.x)) return null;
  }

  const first = anchors[0]!;
  const last = anchors.at(-1)!;
  if (x === first.x) return first.time;
  if (x === last.x) return last.time;
  if (x < first.x || x > last.x) {
    const anchor = x < first.x ? first : last;
    const barSpacing = timeScale.options().barSpacing;
    const step = timeframeMs(context.timeframe) / 1000;
    if (!Number.isFinite(barSpacing) || barSpacing <= 0 || !Number.isFinite(step) || step <= 0) return null;
    const time = anchor.time + ((x - anchor.x) / barSpacing) * step;
    return Number.isFinite(time) ? time : null;
  }

  let low = 0;
  let high = anchors.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const anchor = anchors[middle]!;
    if (anchor.x === x) return anchor.time;
    if (anchor.x < x) low = middle + 1;
    else high = middle - 1;
  }
  const left = anchors[low - 1];
  const right = anchors[low];
  if (!left || !right || !(right.x > left.x)) return null;
  const ratio = (x - left.x) / (right.x - left.x);
  const time = left.time + ratio * (right.time - left.time);
  return Number.isFinite(time) ? time : null;
}

export type BrushScreenPoint = {
  x: number;
  y: number;
};

/** A light, fixed-width brush: below Excalidraw's regular 0.5 streamline. */
export const BRUSH_STREAMLINE = 0.25;

function pointText(point: BrushScreenPoint): string {
  return `${point.x},${point.y}`;
}

/**
 * Build a non-filled SVG path while preserving the original endpoints.
 *
 * Raw ChartPoints remain persisted; this smoothing is derived from the CURRENT
 * screen coordinates so its strength does not change with timeframe or scale.
 */
export function brushPath(input: BrushScreenPoint[]): string {
  const points = input.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (!points.length) return '';
  if (points.length === 1) return `M ${pointText(points[0]!)}`;
  if (points.length === 2) return `M ${pointText(points[0]!)} L ${pointText(points[1]!)}`;

  const smoothed = getStrokePoints(points.map((point) => [point.x, point.y]), {
    size: 1,
    streamline: BRUSH_STREAMLINE,
    last: true,
  }).map((point): BrushScreenPoint => ({ x: point.point[0], y: point.point[1] }));
  if (!smoothed.length) return '';
  if (smoothed.length === 1) return `M ${pointText(smoothed[0]!)}`;

  let path = `M ${pointText(smoothed[0]!)}`;
  for (let index = 1; index < smoothed.length - 1; index += 1) {
    const current = smoothed[index]!;
    const next = smoothed[index + 1]!;
    const midpoint = { x: (current.x + next.x) / 2, y: (current.y + next.y) / 2 };
    path += ` Q ${pointText(current)} ${pointText(midpoint)}`;
  }
  return `${path} L ${pointText(smoothed.at(-1)!)}`;
}
