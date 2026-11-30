// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/ui/App';

vi.mock('lightweight-charts', () => ({
  CandlestickSeries: 'Candlestick',
  ColorType: { Solid: 'solid' },
  CrosshairMode: { Normal: 0 },
  PriceScaleMode: { Normal: 0, Logarithmic: 1 },
  createChart: () => ({
    addSeries: () => ({
      setData: vi.fn(),
      priceToCoordinate: vi.fn(() => 120),
      attachPrimitive: vi.fn(),
      coordinateToPrice: vi.fn(() => 100),
    }),
    remove: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
    subscribeCrosshairMove: vi.fn(),
    unsubscribeCrosshairMove: vi.fn(),
    timeScale: () => ({
      coordinateToTime: vi.fn((x: number) => quantizeTimeCoordinates
        ? 1716256800 + Math.ceil(x / 300) * 300
        : 1716256800 + x),
      getVisibleLogicalRange: vi.fn(() => ({ from: 0, to: 160 })),
      getVisibleRange: vi.fn(() => ({ from: 1716256500, to: 1716257100 })),
      options: vi.fn(() => ({ barSpacing: 6 })),
      setVisibleLogicalRange: vi.fn(),
      setVisibleRange: vi.fn(),
      subscribeVisibleLogicalRangeChange: vi.fn(),
      subscribeVisibleTimeRangeChange: vi.fn(),
      // The real timeScale returns null for any time outside the loaded
      // candles (10:00 and 10:05). Out-of-range inputs now drive the
      // extrapolation path the cross-timeframe drawing tests exercise.
      timeToCoordinate: vi.fn((time: number) => (time >= 1716256800 && time <= 1716257100 ? time - 1716256800 : null)),
      timeToIndex: vi.fn(() => 150),
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
      unsubscribeVisibleTimeRangeChange: vi.fn(),
    }),
  }),
  createSeriesMarkers: () => ({ setMarkers: vi.fn() }),
}));

type PostedDrawing = { kind: string; board: string; points: { time: number; price: number }[] };

const posted: PostedDrawing[] = [];
let quantizeTimeCoordinates = false;

describe('App drawings', () => {
  beforeEach(() => {
    posted.length = 0;
    quantizeTimeCoordinates = false;
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => true);
    vi.stubGlobal('fetch', makeFetch());
  });

  it('scales drawing width by timeframe and clears selection on chart blank click', async () => {
    render(<App />);

    const line = await drawingLine();
    expect(line).toHaveAttribute('stroke-width', '1');

    fireEvent.click(line);
    await waitFor(() => expect(line).toHaveAttribute('stroke-width', '2'));
    expect(deleteButton()).toBeEnabled();

    fireEvent.click(document.querySelector('svg.drawing-overlay')!);
    await waitFor(() => expect(line).toHaveAttribute('stroke-width', '1'));
    expect(deleteButton()).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '1D' }));
    await waitFor(() => expect(line).toHaveAttribute('stroke-width', '2'));
  });

  it('exits the horizontal tool after one click instead of staying armed', async () => {
    render(<App />);

    await drawingLine();
    const toolbarButtons = document.querySelectorAll('.drawing-toolbar button');
    const overlay = document.querySelector('svg.drawing-overlay')!;

    fireEvent.click(toolbarButtons[0]);
    expect(toolbarButtons[0]).toHaveClass('selected');
    fireEvent.click(overlay, { clientX: 10, clientY: 10 });

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].kind).toBe('horizontal');
    // The tool disarms itself once the line is saved (10/28): no second click
    // on the toolbar needed to close drawing mode.
    expect(toolbarButtons[0]).not.toHaveClass('selected');
    // The saved line itself stays selected (drag handles ready).
    expect(deleteButton()).toBeEnabled();
  });

  // 10/28 regression: a ray drawn on a big timeframe keeps an anchor OUTSIDE
  // the smaller chart's loaded candles (5m initial window is only ±150 bars).
  // `timeToCoordinate` returns null there, which used to hide the whole line
  // (`points.some(!point)` → return null). The overlay must extrapolate the x
  // from the boundary candle instead of dropping the shape.
  it('renders a ray whose anchor is before the loaded candles by extrapolating from the first bar', async () => {
    const anchor = 1716256800 - 3600; // 10:00 minus 1h = 12 five-minute bars left
    vi.stubGlobal('fetch', makeFetch([
      {
        ...makeDrawing(),
        id: 'd-early-ray',
        kind: 'ray',
        timeframe: '4H',
        points: [{ time: anchor, price: 100 }, { time: anchor + 300, price: 101 }],
      },
    ]));

    render(<App />);

    const line = await waitFor(() => {
      const shape = document.querySelector('line.drawing-shape') as SVGLineElement;
      expect(shape).toBeInTheDocument();
      return shape;
    });
    // 12 slots × 6px barSpacing left of the first candle (x=0): x1 = -72. The
    // direction point sits one bar right of the anchor, so the ray extends
    // rightwards across the viewport.
    expect(line).toHaveAttribute('x1', '-72');
    expect(Number(line.getAttribute('x2'))).toBeGreaterThan(1000);
  });

  it('previews a ray from the endpoint through the current pointer before the second click', async () => {
    render(<App />);

    await drawingLine();
    const toolbarButtons = document.querySelectorAll('.drawing-toolbar button');
    // The 线段 tool is replaced, not joined by a third button.
    expect(toolbarButtons[1]).toHaveAttribute('title', '射线');
    expect(document.querySelector('.drawing-toolbar button[title="线段"]')).toBeNull();
    fireEvent.click(toolbarButtons[1]);
    expect(toolbarButtons[1]).toHaveClass('selected');

    const overlay = document.querySelector('svg.drawing-overlay')!;
    fireEvent.click(overlay, { clientX: 10, clientY: 10 });
    fireEvent.pointerMove(overlay, { clientX: 330, clientY: 20 });

    await waitFor(() => {
      const draft = Array.from(document.querySelectorAll('line.drawing-shape')).at(-1) as SVGLineElement;
      // The draft is already a ray, not a segment. Magnetic snap quantizes each
      // point's time to the bar of the 5m candlestick containing the pointer
      // (mock: 1px = 1s, bars at 10:00 and 10:05), so the click at x=10 lands on
      // the 10:00 bar at x=0 and the moving end on the 10:05 bar at x=300. A
      // segment would stop at x2=300; the ray runs on far past it.
      expect(draft).toHaveAttribute('x1', '0');
      expect(draft).toHaveAttribute('y1', '120');
      expect(Number(draft.getAttribute('x2'))).toBeGreaterThan(1000);
    });

    // ...and it follows the pointer back: moving inside the first bar again puts
    // the direction point on top of the endpoint, so there is no direction to
    // extend along and the preview must collapse instead of emitting NaN.
    fireEvent.pointerMove(overlay, { clientX: 20, clientY: 20 });
    await waitFor(() => {
      const draft = Array.from(document.querySelectorAll('line.drawing-shape')).at(-1) as SVGLineElement;
      expect(draft).toHaveAttribute('x1', '0');
      expect(draft).toHaveAttribute('x2', '0');
      expect(draft).toHaveAttribute('y2', '120');
    });
  });

  it('commits a ray whose endpoint comes from the first click and direction point from the second', async () => {
    render(<App />);

    await drawingLine();
    const toolbarButtons = document.querySelectorAll('.drawing-toolbar button');
    fireEvent.click(toolbarButtons[1]);

    const overlay = document.querySelector('svg.drawing-overlay')!;
    fireEvent.click(overlay, { clientX: 10, clientY: 10 });
    fireEvent.click(overlay, { clientX: 330, clientY: 20 });

    await waitFor(() => expect(posted).toHaveLength(1));
    // One shot per activation (10/28): finishing the ray exits the tool — the
    // toolbar button must disarm itself without a second click.
    expect(toolbarButtons[1]).not.toHaveClass('selected');
    const drawing = posted[0];
    expect(drawing.kind).toBe('ray');
    // 复盘图画的线打 review 板（10/26 板隔离）——扫描的距线不会测到它。
    expect(drawing.board).toBe('review');
    expect(drawing.points).toHaveLength(2);
    // Snapped bar times once more: the first click sits in the 10:00 bar
    // (`points[0]`, the endpoint) and the second in the 10:05 bar
    // (`points[1]`, the direction point).
    expect(drawing.points[0].time).toBe(1716256800);
    expect(drawing.points[1].time).toBe(1716257100);
  });

  it('drops a half-drawn ray when another tool is picked instead of leaving a ghost line', async () => {
    render(<App />);

    await drawingLine();
    const toolbarButtons = document.querySelectorAll('.drawing-toolbar button');
    const overlay = document.querySelector('svg.drawing-overlay')!;

    // Start a ray: the first click lays the endpoint and the pointer move gives
    // it a direction, so a draft line joins the one saved drawing on screen.
    fireEvent.click(toolbarButtons[1]);
    fireEvent.click(overlay, { clientX: 10, clientY: 10 });
    fireEvent.pointerMove(overlay, { clientX: 330, clientY: 20 });
    await waitFor(() => expect(document.querySelectorAll('line.drawing-shape')).toHaveLength(2));

    // Switching tools must abandon it. The preview renders in the ACTIVE tool's
    // shape, so a leftover draft comes back as a full-width horizontal line —
    // a drawing the user never made and no click can clear.
    fireEvent.click(toolbarButtons[0]);
    await waitFor(() => expect(document.querySelectorAll('line.drawing-shape')).toHaveLength(1));
  });

  it('still renders a saved segment as a finite two-point line', async () => {
    vi.stubGlobal('fetch', makeFetch([
      { ...makeDrawing(), id: 'd-segment', kind: 'segment', points: [{ time: 1716256800, price: 100 }, { time: 1716257100, price: 100 }] },
    ]));

    render(<App />);

    await waitFor(() => expect(document.querySelectorAll('line.drawing-shape')).toHaveLength(1));
    const line = document.querySelector('line.drawing-shape') as SVGLineElement;
    // Kept drawings of the retired `segment` kind must not pick up the ray
    // extension: the line ends on its own second point.
    expect(line).toHaveAttribute('x1', '0');
    expect(line).toHaveAttribute('x2', '300');
  });

  it('renders a ray loaded from the API as an extended line', async () => {
    vi.stubGlobal('fetch', makeFetch([
      { ...makeDrawing(), id: 'd-ray', kind: 'ray', points: [{ time: 1716256800, price: 100 }, { time: 1716257100, price: 100 }] },
    ]));

    render(<App />);

    await waitFor(() => expect(document.querySelectorAll('line.drawing-shape')).toHaveLength(1));
    const line = document.querySelector('line.drawing-shape') as SVGLineElement;
    // Same two points as the saved segment above, only the kind differs: a
    // persisted ray must extend past its direction point (x=300) too, not just
    // the in-progress draft.
    expect(line).toHaveAttribute('x1', '0');
    expect(Number(line.getAttribute('x2'))).toBeGreaterThan(1000);
  });

  // 10/22 regression: a level drawn on one timeframe must stay visible on
  // EVERY timeframe of the same instrument (`quality-guidelines.md`). The
  // 10/21 距线 rework accidentally filtered the chart load by timeframe — this
  // suite never caught it because the fetch mock ignores query params. So the
  // guard here is on the REQUEST (no `timeframe` param) as well as the render.
  it('loads the instrument\u2019s whole drawing set — no timeframe filter — and keeps it across a timeframe switch', async () => {
    const fiveMinute = { ...makeDrawing(), id: 'd-5m', timeframe: '5m', points: [{ time: 1716256800, price: 100 }] };
    const fourHour = {
      ...makeDrawing(), id: 'd-4h', timeframe: '4H', kind: 'ray',
      points: [{ time: 1716256800, price: 100 }, { time: 1716257100, price: 100 }],
    };
    const fetchMock = makeFetch([fiveMinute, fourHour]);
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    // Both timeframes' lines render together on the 5m chart.
    await waitFor(() => expect(document.querySelectorAll('line.drawing-shape')).toHaveLength(2));

    // The load request is instrument-level WITHIN THE BOARD: no `timeframe`
    // query param, and the review chart's `board=review` scope (10/26).
    const loadUrl = fetchMock.mock.calls
      .map(([url, init]) => ({ url: String(url), init }))
      .find(({ url, init }) => url.startsWith('/api/drawings') && init === undefined);
    expect(loadUrl).toBeDefined();
    expect(loadUrl!.url).not.toContain('timeframe=');
    expect(loadUrl!.url).toContain('board=review');

    // Switching timeframes does not reload the set (it is the same set —
    // `timeframe` left the effect deps) and does not drop a single line.
    const getDrawingsCalls = () => fetchMock.mock.calls.filter(([url, init]) => String(url).startsWith('/api/drawings') && init === undefined).length;
    const before = getDrawingsCalls();
    fireEvent.click(screen.getByRole('button', { name: '4H' }));
    await waitFor(() => expect(document.querySelector('.chart-status')).toBe(null));
    expect(getDrawingsCalls()).toBe(before);
    expect(document.querySelectorAll('line.drawing-shape')).toHaveLength(2);
  });

  it('draws one freehand brush with raw ordered points and disarms after pointer up', async () => {
    render(<App />);

    await drawingLine();
    // Real lightweight-charts coordinateToTime returns a bar time, not a
    // continuous 1px=1s value. These three x positions are inside one bar.
    quantizeTimeCoordinates = true;
    const brushButton = screen.getByTitle('画笔');
    fireEvent.click(brushButton);
    expect(brushButton).toHaveClass('selected');
    const overlay = document.querySelector('svg.drawing-overlay')!;

    fireEvent.pointerDown(overlay, { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(overlay, { pointerId: 1, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(overlay, { pointerId: 1, clientX: 40, clientY: 30 });
    let draftPath = '';
    await waitFor(() => {
      const draft = document.querySelector('path.brush-shape');
      expect(draft).toBeInTheDocument();
      expect(draft!.getAttribute('d')).toContain(' Q ');
      draftPath = draft!.getAttribute('d')!;
    });

    fireEvent.pointerUp(overlay, { pointerId: 1, clientX: 40, clientY: 30 });
    // Browsers dispatch a click after pointerup. It must not become a second
    // drawing action or select the old horizontal line under the stroke.
    fireEvent.click(overlay, { clientX: 40, clientY: 30 });

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].kind).toBe('brush');
    expect(posted[0].board).toBe('review');
    expect(posted[0].points.map((point) => point.time)).toEqual([1716256810, 1716256820, 1716256840]);
    expect(brushButton).not.toHaveClass('selected');

    // Saved brush points bypass candlestick flooring too. Saving only swaps the
    // draft for the persisted drawing; the same raw points must yield the SAME path.
    await waitFor(() => {
      expect(document.querySelector('path.brush-shape')).toHaveAttribute('d', draftPath);
    });
    expect(document.querySelectorAll('circle.drawing-handle')).toHaveLength(0);
    expect(deleteButton()).toBeEnabled();
  });

  it('discards empty, cancelled, or tool-switched brush drafts without saving', async () => {
    render(<App />);

    await drawingLine();
    const brushButton = screen.getByTitle('画笔');
    const overlay = document.querySelector('svg.drawing-overlay')!;

    // A click without movement is not an empty persisted drawing.
    fireEvent.click(brushButton);
    fireEvent.pointerDown(overlay, { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(overlay, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.click(overlay, { clientX: 10, clientY: 10 });
    expect(brushButton).not.toHaveClass('selected');
    expect(posted).toHaveLength(0);
    expect(document.querySelector('path.brush-shape')).toBeNull();

    // Pointer cancellation drops the visible draft and exits the tool.
    fireEvent.click(brushButton);
    fireEvent.pointerDown(overlay, { pointerId: 2, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(overlay, { pointerId: 2, clientX: 20, clientY: 20 });
    await waitFor(() => expect(document.querySelector('path.brush-shape')).toBeInTheDocument());
    fireEvent.pointerCancel(overlay, { pointerId: 2, clientX: 20, clientY: 20 });
    await waitFor(() => expect(document.querySelector('path.brush-shape')).toBeNull());
    expect(brushButton).not.toHaveClass('selected');
    expect(posted).toHaveLength(0);

    // Switching tools also abandons the draft instead of drawing a ghost in
    // the newly selected tool's shape.
    fireEvent.click(brushButton);
    fireEvent.pointerDown(overlay, { pointerId: 3, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(overlay, { pointerId: 3, clientX: 20, clientY: 20 });
    await waitFor(() => expect(document.querySelector('path.brush-shape')).toBeInTheDocument());
    fireEvent.click(screen.getByTitle('水平直线'));
    await waitFor(() => expect(document.querySelector('path.brush-shape')).toBeNull());
    expect(posted).toHaveLength(0);
  });

  it('keeps a saved brush across timeframes and supports whole-stroke drag and delete', async () => {
    const originalPoints = [
      { time: 1716256810, price: 100 },
      { time: 1716256820, price: 101 },
      { time: 1716256840, price: 102 },
    ];
    const fetchMock = makeFetch([
      { ...makeDrawing(), id: 'd-brush', kind: 'brush', timeframe: '5m', points: originalPoints },
    ]);
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    await waitFor(() => {
      expect(document.querySelector('path.brush-shape')).toHaveAttribute('d', expect.stringContaining(' Q '));
    });
    const initialPath = document.querySelector('path.brush-shape')!.getAttribute('d');
    const getDrawingsCalls = () => fetchMock.mock.calls.filter(([url, init]) => String(url).startsWith('/api/drawings') && init === undefined).length;
    const before = getDrawingsCalls();

    fireEvent.click(screen.getByRole('button', { name: '4H' }));
    await waitFor(() => expect(document.querySelector('.chart-status')).toBe(null));
    expect(getDrawingsCalls()).toBe(before);
    const brush = document.querySelector('path.brush-shape') as SVGPathElement;
    expect(brush).toHaveAttribute('d', initialPath);

    fireEvent.click(brush);
    await waitFor(() => expect(brush).toHaveAttribute('stroke', '#FACC15'));
    expect(document.querySelectorAll('circle.drawing-handle')).toHaveLength(0);

    const overlay = document.querySelector('svg.drawing-overlay')!;
    // The old coordinateToTime drag would quantize both endpoints to the same
    // bar and erase this 20px horizontal delta.
    quantizeTimeCoordinates = true;
    fireEvent.pointerDown(brush, { pointerId: 9, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(overlay, { pointerId: 9, clientX: 30, clientY: 30 });
    fireEvent.pointerUp(overlay, { pointerId: 9, clientX: 30, clientY: 30 });
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].kind).toBe('brush');
    expect(posted[0].points.map((point) => point.time)).toEqual(originalPoints.map((point) => point.time + 20));
    expect(posted[0].points.map((point) => point.price)).toEqual(originalPoints.map((point) => point.price));

    fireEvent.click(deleteButton());
    await waitFor(() => expect(document.querySelector('path.brush-shape')).toBeNull());
  });
});

async function drawingLine(): Promise<SVGLineElement> {
  await waitFor(() => expect(document.querySelector('line.drawing-shape')).toBeInTheDocument());
  return document.querySelector('line.drawing-shape') as SVGLineElement;
}

function deleteButton(): HTMLButtonElement {
  return screen.getByTitle('删除选中画线') as HTMLButtonElement;
}

function makeFetch(drawings: unknown[] = [makeDrawing()]) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/trades')) {
      return new Response(JSON.stringify({
        trades: [makeTrade()],
        instruments: ['BTC-USDT-SWAP'],
        tags: [],
      }));
    }
    if (url.startsWith('/api/drawings')) {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as PostedDrawing;
        posted.push(body);
        return new Response(JSON.stringify({ id: 'saved-1', ...body, createdAt: '2024-05-21T00:00:00.000Z', updatedAt: '2024-05-21T00:00:00.000Z' }));
      }
      return new Response(JSON.stringify({ drawings }));
    }
    if (url.startsWith('/api/candles')) return new Response(JSON.stringify({ candles: [makeCandle('2024-05-21T10:00:00+08:00'), makeCandle('2024-05-21T10:05:00+08:00')] }));
    return new Response(JSON.stringify({}));
  });
}

function makeTrade() {
  return {
    id: 't1',
    sequence: 1,
    instrument: 'BTC-USDT-SWAP',
    direction: '多',
    leverage: 1,
    margin: 1,
    entryPrice: 100,
    exitPrice: 101,
    returnRate: 0.01,
    profit: 1,
    turnover: 0,
    size: 0,
    maxPositionValue: 0,
    fee: 0,
    entryTime: '2024-05-21T10:00:00.000+08:00',
    exitTime: '2024-05-21T10:05:00.000+08:00',
    holdingMinutes: 5,
    amplitude: null,
    sourceNote: '',
    review: { tradeId: 't1', tags: [], note: '', updatedAt: '2024-05-21T00:00:00.000Z' },
  };
}

function makeDrawing() {
  return {
    id: 'd1',
    tradeId: 't1',
    instrument: 'BTC-USDT-SWAP',
    board: 'review',
    timeframe: '1D',
    kind: 'horizontal',
    points: [{ time: 1716256800, price: 100 }],
    createdAt: '2024-05-21T00:00:00.000Z',
    updatedAt: '2024-05-21T00:00:00.000Z',
  };
}

function makeCandle(time: string) {
  return {
    instrument: 'BTC-USDT-SWAP',
    timeframe: '5m',
    timestamp: Date.parse(time),
    open: 99,
    high: 101,
    low: 98,
    close: 100,
    volume: 10,
  };
}
