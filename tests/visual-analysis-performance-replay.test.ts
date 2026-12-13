import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { timeframeMs, type Candlestick } from '../src/domain/candlestick';
import { VISUAL_ANALYSIS_TIMEFRAMES } from '../src/domain/visual-analysis';
import { CandlestickStore } from '../src/server/candlestick-store';
import { VisualAnalysisStore, type VisualAnalysisEventRecord } from '../src/server/visual-analysis-store';
import type { VisualAnalysisRunSnapshot } from '../src/server/visual-analysis-service';
import type { VisualAgentRunMetrics, VisualAgentTiming, VisualAgentUsage } from '../src/server/pi-visual-agent';
import {
  buildVisualReplayReport,
  createFrozenVisualCandleReader,
  FrozenVisualReplayCandleSource,
  loadVisualReplayCorpus,
  VISUAL_ANALYSIS_REPLAY_INSTRUMENTS,
  visualReplayOptionsFromEnv,
  visualReplayMarkdown,
} from '../tools/visual-analysis-performance-replay';

const anchor = Date.UTC(2026, 5, 15, 12, 5);
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function usage(): VisualAgentUsage {
  return {
    input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
    cost: { input: 0.1, output: 0.1, cacheRead: 0, cacheWrite: 0, total: 0.25 },
  };
}

function png(): Buffer {
  const value = Buffer.alloc(64, 7);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(value);
  value.write('IHDR', 12, 'ascii');
  value.writeUInt32BE(1200, 16);
  value.writeUInt32BE(768, 20);
  return value;
}

function heatRow(instrument: string) {
  return { instrument, changePct: 1, windowQuoteVolume: 1000, isReviewCoin: false };
}

function makeSourceCorpus() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-performance-replay-'));
  directories.push(directory);
  const sourceDb = path.join(directory, 'data', 'review.sqlite');
  const sourceImageRoot = path.join(directory, 'data', 'visual-analysis');
  const sourceRunId = 'source-run';
  const store = new VisualAnalysisStore(sourceDb, { imageRoot: sourceImageRoot });
  store.createRun({
    id: sourceRunId,
    source: 'bitget',
    anchor,
    heatLimit: 5,
    items: VISUAL_ANALYSIS_REPLAY_INSTRUMENTS.map((instrument) => ({
      key: `bitget:${instrument}`,
      asset: null,
      source: 'bitget',
      instrument,
      origins: ['heat'],
      status: 'pending',
      heatRow: heatRow(instrument),
    })),
  });
  for (const item of store.listItems(sourceRunId)) {
    const step = timeframeMs('15m');
    const lastTimestamp = Math.floor(anchor / step) * step - step;
    const image = png();
    store.persistView({
      runId: sourceRunId,
      itemId: item.id,
      viewId: `view-${item.position}`,
      chart: {
        png: image,
        sha256: createHash('sha256').update(image).digest('hex'),
        width: 1200,
        height: 768,
        rendererVersion: 'fixture-renderer',
        metadata: {
          viewId: `view-${item.position}`,
          source: 'bitget',
          instrument: item.instrument!,
          timeframe: '15m',
          requestedBars: 7,
          actualBars: 7,
          analysisAnchor: anchor,
          firstTimestamp: lastTimestamp - 6 * step,
          lastTimestamp,
          rendererVersion: 'fixture-renderer',
        },
      },
    });
    store.updateItem(item.id, { status: 'completed', finishedAt: new Date().toISOString() });
  }
  store.updateRun(sourceRunId, { status: 'completed', finishedAt: new Date().toISOString() });
  store.close();

  const cache = new CandlestickStore(sourceDb);
  const candles: Candlestick[] = [];
  for (const instrument of VISUAL_ANALYSIS_REPLAY_INSTRUMENTS) {
    for (const timeframe of VISUAL_ANALYSIS_TIMEFRAMES) {
      const step = timeframeMs(timeframe);
      const lastTimestamp = Math.floor(anchor / step) * step - step;
      for (let index = 0; index < 7; index += 1) {
        candles.push({
          instrument: `bitget:${instrument}`,
          timeframe,
          timestamp: lastTimestamp - (6 - index) * step,
          open: 100 + index,
          high: 102 + index,
          low: 99 + index,
          close: 101 + index,
          volume: 1,
        });
      }
    }
  }
  cache.save(candles);
  cache.close();
  return { sourceDb, sourceRunId, outputDir: path.join(directory, 'out'), sourceImageRoot };
}

describe('visual-analysis performance replay input', () => {
  it('requires explicit source/run/output environment values and derives only the image-root default', () => {
    expect(() => visualReplayOptionsFromEnv({})).toThrow('VISUAL_ANALYSIS_REPLAY_SOURCE_DB');
    const options = visualReplayOptionsFromEnv({
      VISUAL_ANALYSIS_REPLAY_SOURCE_DB: 'fixture/source.sqlite',
      VISUAL_ANALYSIS_REPLAY_SOURCE_RUN_ID: 'source-run',
      VISUAL_ANALYSIS_REPLAY_OUTPUT_DIR: 'fixture/output',
    });
    expect(options.sourceRunId).toBe('source-run');
    expect(options.sourceDb).toBe(path.resolve('fixture/source.sqlite'));
    expect(options.outputDir).toBe(path.resolve('fixture/output'));
    expect(options.sourceImageRoot).toBe(path.join(path.dirname(options.sourceDb), 'visual-analysis'));
  });

  it('opens the source readonly, audits four items and PNGs, and serves only frozen completed windows', async () => {
    const options = makeSourceCorpus();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const corpus = loadVisualReplayCorpus(options);
    try {
      expect(corpus.heatRows.map((row) => row.instrument)).toEqual(VISUAL_ANALYSIS_REPLAY_INSTRUMENTS);
      expect(corpus.sourceViews).toHaveLength(4);
      expect(corpus.candles.size).toBe(16);
      expect(() => corpus.db.prepare('delete from visual_analysis_runs').run()).toThrow(/readonly/i);

      const frozen = new FrozenVisualReplayCandleSource(corpus);
      const reader = createFrozenVisualCandleReader(corpus);
      for (const timeframe of VISUAL_ANALYSIS_TIMEFRAMES) {
        const window = await reader.read({ source: 'bitget', instrument: 'SANTOSUSDT', timeframe, bars: 17, anchor });
        expect(window.actualBars).toBe(7);
        expect(window.warning).toBe('insufficient_history');
        expect(window.candles.every((candle) => candle.instrument === 'SANTOSUSDT' && candle.timeframe === timeframe)).toBe(true);
        expect(window.lastTimestamp + timeframeMs(timeframe)).toBeLessThanOrEqual(anchor);
      }
      const one = await frozen.getCandlesticks({ instrument: 'WOOUSDT', timeframe: '1H', anchor, direction: 'earlier', limit: 1, refresh: true });
      expect(one).toHaveLength(1);
      for (const bars of [1, 17, 77, 333, 500]) {
        const window = await reader.read({ source: 'bitget', instrument: 'WOOUSDT', timeframe: '1H', bars, anchor });
        expect(window.actualBars).toBe(Math.min(bars, 7));
        expect(window.warning).toBe(bars > 7 ? 'insufficient_history' : undefined);
      }
      expect(fetchMock).not.toHaveBeenCalled();
      await expect(frozen.getCandlesticks({ instrument: 'UNKNOWN', timeframe: '1H', anchor, direction: 'earlier', limit: 1 }))
        .rejects.toThrow('no network fallback');
      await expect(frozen.getCandlesticks({ instrument: 'WOOUSDT', timeframe: '1H', anchor, direction: 'later', limit: 1 }))
        .rejects.toThrow('unsupported');
    } finally {
      corpus.close();
      vi.unstubAllGlobals();
    }
  });

  it('rejects a source PNG whose bytes no longer match the archived hash', () => {
    const options = makeSourceCorpus();
    const imagePath = path.join(options.sourceImageRoot, options.sourceRunId, 'view-0.png');
    const tampered = png();
    tampered[30] ^= 1;
    fs.writeFileSync(imagePath, tampered);
    expect(() => loadVisualReplayCorpus(options)).toThrow('byte/hash/dimension audit');
  });
});

describe('visual-analysis performance report', () => {
  it('reports wall clock, item median, timing/calls/usage/cost and structural gates without scoring direction', () => {
    const items = VISUAL_ANALYSIS_REPLAY_INSTRUMENTS.map((instrument, index) => {
      const started = Date.UTC(2026, 5, 16);
      return {
        id: `item-${index}`,
        runId: 'replay-run',
        position: index,
        key: `bitget:${instrument}`,
        asset: null,
        source: 'bitget' as const,
        instrument,
        origins: ['heat' as const],
        status: 'completed' as const,
        analysis: {
          summary: 'Short structural fixture summary.',
          timeframeResults: VISUAL_ANALYSIS_TIMEFRAMES.map((timeframe) => ({
            timeframe,
            regime: timeframe === '15m' ? 'range' as const : 'unknown' as const,
            evidence: timeframe === '15m' ? 'The fixture cites its observed PNG.' : 'No chart was observed; insufficient information.',
            viewIds: timeframe === '15m' ? [`new-view-${index}`] : [],
          })),
        },
        viewsUsed: [`new-view-${index}`],
        usage: usage(),
        createdAt: new Date(started).toISOString(),
        startedAt: new Date(started).toISOString(),
        finishedAt: new Date(started + (index + 1) * 100).toISOString(),
        updatedAt: new Date(started + (index + 1) * 100).toISOString(),
      };
    });
    const views = items.map((item, index) => ({
      id: `new-view-${index}`,
      runId: 'replay-run',
      itemId: item.id,
      source: 'bitget' as const,
      instrument: item.instrument,
      timeframe: '15m' as const,
      requestedBars: 17,
      actualBars: 7,
      analysisAnchor: anchor,
      firstTimestamp: anchor - 7 * timeframeMs('15m'),
      lastTimestamp: anchor - timeframeMs('15m'),
      sha256: 'hash',
      bytes: 64,
      width: 1200,
      height: 768,
      rendererVersion: 'fixture',
      createdAt: item.createdAt,
      imageUrl: `/api/visual-analysis/image?id=new-view-${index}`,
    }));
    const runUsage: VisualAgentUsage = {
      ...usage(), input: 40, output: 20, totalTokens: 60,
      cost: { input: 0.4, output: 0.4, cacheRead: 0, cacheWrite: 0, total: 1 },
    };
    const snapshot = {
      run: {
        id: 'replay-run', source: 'bitget' as const, anchor, heatLimit: 5 as const,
        observationPool: [], status: 'completed' as const, rendererVersions: ['fixture'], usage: runUsage,
        model: { provider: 'mock', modelId: 'vision', api: 'mock', input: ['text', 'image'], thinkingLevel: 'medium' as const, promptVersion: 'visual-market-analysis-v2-speed' },
        promptVersion: 'visual-market-analysis-v2-speed',
        createdAt: items[0].createdAt, startedAt: items[0].startedAt, finishedAt: items[3].finishedAt, updatedAt: items[3].finishedAt,
      },
      items,
      views,
      progress: {
        total: 4, completed: 4, failed: 0, unavailable: 0, cancelled: 0, pending: 0, running: 0, finished: 4, views: 4,
        activeItems: [], itemConcurrencyLimit: 5 as const,
      },
    } satisfies VisualAnalysisRunSnapshot;
    const events: VisualAnalysisEventRecord[] = [{ id: 1, runId: 'replay-run', type: 'run_finished', payload: { peakItemConcurrency: 4 }, createdAt: items[3].finishedAt }];
    for (const [index, item] of items.entries()) {
      const timing: VisualAgentTiming = { totalMs: (index + 1) * 100, modelMs: 60, toolMs: 20, otherMs: 20 };
      const metrics: VisualAgentRunMetrics = { chartCalls: 4, successfulChartCalls: 4, budgetRejections: 0, viewsUsed: 1, saveCalls: 1, peakChartConcurrency: 1 };
      events.push(
        { id: events.length + 1, runId: item.runId, itemId: item.id, type: 'agent_session', payload: { timing, metrics }, createdAt: item.finishedAt },
        { id: events.length + 1, runId: item.runId, itemId: item.id, type: 'analysis_save_requested', payload: {}, createdAt: item.finishedAt },
        { id: events.length + 1, runId: item.runId, itemId: item.id, type: 'agent_tool', payload: { phase: 'end', toolName: 'save_market_analysis', isError: false, terminate: true }, createdAt: item.finishedAt },
      );
    }
    const imageAudits = new Map(views.map((view) => [view.id, true]));
    const report = buildVisualReplayReport({ snapshot, events, sourceRunId: 'source-run', runWallClockMs: 350, imageAudits });

    expect(report.passed).toBe(true);
    expect(report.runWallClockMs).toBe(350);
    expect(report.itemMedianMs).toBe(250);
    expect(report.peakItemConcurrency).toBe(4);
    expect(report.totals).toEqual({ modelMs: 240, toolMs: 80, otherMs: 80, chartCalls: 16, successfulChartCalls: 16, budgetRejections: 0, viewsUsed: 4, saveCalls: 4 });
    expect(report.usage?.totalTokens).toBe(60);
    expect(report.piEstimatedCost).toBe(1);
    expect(report.semanticDirectionAccuracyEvaluated).toBe(false);
    expect(visualReplayMarkdown(report)).toContain('Direction accuracy evaluated: no');
    imageAudits.set(views[0].id, false);
    expect(buildVisualReplayReport({ snapshot, events, sourceRunId: 'source-run', runWallClockMs: 350, imageAudits }).passed).toBe(false);

    imageAudits.set(views[0].id, true);
    for (const item of items) {
      item.finishedAt = new Date(Date.parse(item.startedAt) + 110_000).toISOString();
    }
    const atLimits = buildVisualReplayReport({ snapshot, events, sourceRunId: 'source-run', runWallClockMs: 310_000, imageAudits });
    expect(atLimits.itemMedianMs).toBe(110_000);
    expect(atLimits.gates).toMatchObject({ wallClockWithin310Seconds: true, itemMedianWithin110Seconds: true });
    expect(atLimits.passed).toBe(true);
    expect(buildVisualReplayReport({ snapshot, events, sourceRunId: 'source-run', runWallClockMs: 310_001, imageAudits }).gates)
      .toMatchObject({ wallClockWithin310Seconds: false });
    for (const item of items) {
      item.finishedAt = new Date(Date.parse(item.startedAt) + 110_001).toISOString();
    }
    expect(buildVisualReplayReport({ snapshot, events, sourceRunId: 'source-run', runWallClockMs: 310_000, imageAudits }).gates)
      .toMatchObject({ itemMedianWithin110Seconds: false });
  });
});
