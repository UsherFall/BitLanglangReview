import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import type { Candlestick } from '../src/domain/candlestick';
import {
  VISUAL_CHART_OUTPUT_HEIGHT,
  VISUAL_CHART_WIDTH,
  type VisualChartRenderInput,
} from '../src/domain/visual-analysis';
import { VisualChartRenderer, visualPngDimensions } from '../src/server/visual-chart-renderer';

const OUTPUT_DIR = path.resolve('.trellis/tasks/12-12-selection-visual-market-analysis/research/out');
const STEP = 15 * 60_000;
const ANCHOR = Date.UTC(2026, 5, 15, 12, 5);
const describeChromium = process.env.VISUAL_ANALYSIS_CHROMIUM === '1' ? describe : describe.skip;

type FixtureKind = 'up' | 'down' | 'range' | 'short';

function fixture(kind: FixtureKind, count: number, requestedBars = count): VisualChartRenderInput {
  const latestOpen = Math.floor(ANCHOR / STEP) * STEP - STEP;
  const candles: Candlestick[] = Array.from({ length: count }, (_, index) => {
    const timestamp = latestOpen - (count - 1 - index) * STEP;
    let center: number;
    let delta: number;
    if (kind === 'up') {
      center = 100 + index * 0.9 + Math.sin(index / 3) * 2;
      delta = 0.65;
    } else if (kind === 'down') {
      center = 240 - index * 1.1 + Math.sin(index / 4) * 2;
      delta = -0.7;
    } else {
      center = 100 + Math.sin(index / 3.2) * 4 + Math.cos(index / 7) * 1.5;
      delta = index % 2 === 0 ? 0.55 : -0.55;
    }
    const open = center - delta / 2;
    const close = center + delta / 2;
    return {
      instrument: 'BTCUSDT',
      timeframe: '15m',
      timestamp,
      open,
      high: Math.max(open, close) + 0.8 + (index % 3) * 0.15,
      low: Math.min(open, close) - 0.75 - (index % 4) * 0.1,
      close,
      // Kept in the domain snapshot to prove the dedicated page does not plot it.
      volume: 1_000 + index * 25,
    };
  });
  return {
    viewId: `fixture-${kind}`,
    source: 'binance',
    instrument: 'BTCUSDT',
    timeframe: '15m',
    requestedBars,
    analysisAnchor: ANCHOR,
    candles,
    warning: candles.length < requestedBars ? 'insufficient_history' : undefined,
  };
}

describeChromium('VisualChartRenderer real Playwright Chromium', () => {
  let renderer: VisualChartRenderer;
  let browser: Browser | undefined;
  let browserLaunches = 0;

  beforeAll(() => {
    renderer = new VisualChartRenderer({
      timeoutMs: 45_000,
      launchBrowser: async () => {
        browserLaunches += 1;
        browser = await chromium.launch({ headless: true });
        return browser;
      },
    });
    expect(browserLaunches).toBe(0); // lazy: construction starts neither Chromium nor Vite
  });

  afterAll(async () => {
    await renderer.dispose();
    expect(browser?.isConnected()).toBe(false);
  });

  it('exports four deterministic bare-Candlestick PNG fixtures with auditable metadata', async () => {
    await fs.mkdir(OUTPUT_DIR, { recursive: true });
    const fixtures = [fixture('up', 77), fixture('down', 53), fixture('range', 91), fixture('short', 7, 17)];
    const manifest: unknown[] = [];

    for (const input of fixtures) {
      const rendered = await renderer.render(input);
      expect(visualPngDimensions(rendered.png)).toEqual({ width: VISUAL_CHART_WIDTH, height: VISUAL_CHART_OUTPUT_HEIGHT });
      expect(rendered.png.length).toBeGreaterThan(10_000);
      expect(rendered.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(createHash('sha256').update(rendered.png).digest('hex')).toBe(rendered.sha256);
      expect(rendered.metadata.actualBars).toBe(input.candles.length);
      expect(rendered.metadata.lastTimestamp + STEP).toBeLessThanOrEqual(ANCHOR);
      expect('candles' in rendered.metadata).toBe(false);
      expect(rendered.metadata.warning).toBe(input.warning);

      const name = input.viewId.replace(/^fixture-/, '');
      await fs.writeFile(path.join(OUTPUT_DIR, `${name}.png`), rendered.png);
      const evidence = {
        file: `${name}.png`,
        sha256: rendered.sha256,
        bytes: rendered.png.length,
        width: rendered.width,
        height: rendered.height,
        rendererVersion: rendered.rendererVersion,
        metadata: rendered.metadata,
      };
      manifest.push(evidence);
      await fs.writeFile(path.join(OUTPUT_DIR, `${name}.json`), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    }

    // Same fixture + same renderer version must produce byte-identical PNG.
    const repeated = await renderer.render(fixtures[2]);
    const originalRange = manifest[2] as { sha256: string };
    expect(repeated.sha256).toBe(originalRange.sha256);
    expect(browserLaunches).toBe(1); // all five renders share one lazy browser
    expect(browser?.isConnected()).toBe(true);

    await fs.writeFile(path.join(OUTPUT_DIR, 'manifest.json'), `${JSON.stringify({
      runtime: 'real Playwright Chromium (not jsdom)',
      node: process.version,
      browserLaunches,
      viewport: { width: VISUAL_CHART_WIDTH, height: VISUAL_CHART_OUTPUT_HEIGHT, deviceScaleFactor: 1 },
      fixtures: manifest,
      repeatedRangeSha256: repeated.sha256,
    }, null, 2)}\n`, 'utf8');
  }, 120_000);
});
