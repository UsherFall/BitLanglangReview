import { describe, expect, it, vi } from 'vitest';
import type { Browser } from 'playwright';
import { VISUAL_CHART_OUTPUT_HEIGHT, VISUAL_CHART_WIDTH, type VisualChartRenderInput } from '../src/domain/visual-analysis';
import { VisualChartRenderer, visualPngDimensions } from '../src/server/visual-chart-renderer';

function fakePng(width: number, height: number): Buffer {
  const png = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return png;
}

function validRenderInput(): VisualChartRenderInput {
  const analysisAnchor = Date.UTC(2026, 0, 1, 10, 5);
  return {
    viewId: 'valid-view',
    source: 'binance',
    instrument: 'BTCUSDT',
    timeframe: '15m',
    requestedBars: 1,
    analysisAnchor,
    candles: [{
      instrument: 'BTCUSDT', timeframe: '15m', timestamp: Date.UTC(2026, 0, 1, 9, 45),
      open: 100, high: 101, low: 99, close: 100.5, volume: 1,
    }],
  };
}

describe('visualPngDimensions', () => {
  it('reads the real PNG signature and IHDR dimensions', () => {
    expect(visualPngDimensions(fakePng(VISUAL_CHART_WIDTH, VISUAL_CHART_OUTPUT_HEIGHT))).toEqual({
      width: VISUAL_CHART_WIDTH,
      height: VISUAL_CHART_OUTPUT_HEIGHT,
    });
  });

  it('rejects non-PNG bytes and empty dimensions', () => {
    expect(() => visualPngDimensions(Buffer.from('not a png'))).toThrow('Invalid PNG');
    expect(() => visualPngDimensions(fakePng(0, 10))).toThrow('empty dimensions');
  });
});

describe('VisualChartRenderer lifecycle', () => {
  it('closes a browser whose launch finishes after disposal and never renders with it', async () => {
    let finishLaunch!: (browser: Browser) => void;
    const browser = {
      close: vi.fn(async () => undefined),
      newPage: vi.fn(),
    } as unknown as Browser;
    const launchBrowser = vi.fn(() => new Promise<Browser>((resolve) => { finishLaunch = resolve; }));
    const renderer = new VisualChartRenderer({ launchBrowser });

    const rendering = renderer.render(validRenderInput());
    await vi.waitFor(() => expect(launchBrowser).toHaveBeenCalledTimes(1));
    const disposing = renderer.dispose();
    finishLaunch(browser);

    await expect(rendering).rejects.toThrow('disposed');
    await disposing;
    expect(browser.close).toHaveBeenCalledOnce();
    expect(browser.newPage).not.toHaveBeenCalled();
  });
});

describe('VisualChartRenderer input gate', () => {
  it('does not launch Chromium for construction or disposal before the first valid render', async () => {
    const launchBrowser = vi.fn();
    const renderer = new VisualChartRenderer({ launchBrowser });
    await renderer.dispose();
    expect(launchBrowser).not.toHaveBeenCalled();
  });

  it('rejects an incomplete-at-anchor Candlestick before launching Chromium or Vite', async () => {
    const launchBrowser = vi.fn();
    const renderer = new VisualChartRenderer({ launchBrowser });
    const anchor = Date.UTC(2026, 0, 1, 10, 5);
    const input: VisualChartRenderInput = {
      viewId: 'future',
      source: 'binance',
      instrument: 'BTCUSDT',
      timeframe: '15m',
      requestedBars: 17,
      analysisAnchor: anchor,
      candles: [{
        instrument: 'BTCUSDT', timeframe: '15m', timestamp: Date.UTC(2026, 0, 1, 10, 0),
        open: 100, high: 101, low: 99, close: 100.5, volume: 1,
      }],
    };

    await expect(renderer.render(input)).rejects.toThrow('incomplete');
    expect(launchBrowser).not.toHaveBeenCalled();
    await renderer.dispose();
  });
});
