import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HeatRow } from '../src/domain/market-heat';
import { VISUAL_ANALYSIS_TIMEFRAMES, type VisualAnalysisTimeframe } from '../src/domain/visual-analysis';
import {
  VisualAnalysisRunService,
  type VisualAnalysisServiceOptions,
} from '../src/server/visual-analysis-service';
import { VisualAnalysisActiveRunError, VisualAnalysisStore } from '../src/server/visual-analysis-store';
import type {
  PersistedVisualChart,
  VisualAgentRunInput,
  VisualAgentRunResult,
  VisualAgentSavedAnalysis,
  VisualAgentToolEvent,
  VisualAgentUsage,
  VisualAgentView,
} from '../src/server/pi-visual-agent';
import type { RenderedVisualChart } from '../src/server/visual-chart-renderer';
import type { VisualCandleWindowRequest } from '../src/domain/visual-analysis';
import { timeframeMs } from '../src/domain/candlestick';

const anchor = Date.UTC(2026, 5, 15, 12, 5);
const systems: Array<{ service: VisualAnalysisRunService; directory: string }> = [];

function heatRow(instrument: string): HeatRow {
  return { instrument, changePct: 1, windowQuoteVolume: 1000, isReviewCoin: false };
}

function usage(): VisualAgentUsage {
  return {
    input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function toView(persisted: PersistedVisualChart): VisualAgentView {
  return {
    viewId: persisted.chart.metadata.viewId,
    imageRef: persisted.imageRef,
    sha256: persisted.chart.sha256,
    bytes: persisted.chart.png.length,
    width: persisted.chart.width,
    height: persisted.chart.height,
    metadata: persisted.chart.metadata,
  };
}

function savedFor(calls: PersistedVisualChart[], timeframe: VisualAnalysisTimeframe): VisualAgentSavedAnalysis {
  const viewIds = [...new Set(calls.map((call) => call.chart.metadata.viewId))];
  return {
    analysis: {
      summary: 'Fake runner completed from persisted visual evidence.',
      timeframeResults: VISUAL_ANALYSIS_TIMEFRAMES.map((candidate) => candidate === timeframe ? {
        timeframe: candidate,
        regime: 'range',
        evidence: 'The fake runner cites only the returned view.',
        viewIds: viewIds.filter((id) => calls.find((call) => call.chart.metadata.viewId === id)?.chart.metadata.timeframe === candidate),
      } : {
        timeframe: candidate,
        regime: 'unknown',
        evidence: 'No chart was observed; insufficient information.',
        viewIds: [],
      }),
    },
    viewsUsed: viewIds,
  };
}

function baseResult(overrides: Partial<VisualAgentRunResult> = {}): VisualAgentRunResult {
  return {
    status: 'completed',
    requestedModel: { provider: 'fake', modelId: 'vision' },
    model: { provider: 'fake', modelId: 'vision', api: 'fake', input: ['text', 'image'], thinkingLevel: 'medium', promptVersion: 'visual-market-analysis-v1' },
    promptVersion: 'visual-market-analysis-v1',
    systemPrompt: 'fake isolated prompt',
    activeTools: ['get_kline_chart', 'save_market_analysis'],
    callableTools: ['get_kline_chart', 'save_market_analysis'],
    registeredTools: ['get_kline_chart', 'save_market_analysis'],
    resources: { extensions: 0, skills: 0, prompts: 0, themes: 0, agentsFiles: 0, appendSystemPrompts: 0 },
    views: [],
    toolEvents: [],
    assistantMessages: [{ provider: 'fake', model: 'vision', text: 'raw assistant text', textBlocks: ['raw assistant text'], stopReason: 'stop', usage: usage() }],
    usage: usage(),
    ...overrides,
  };
}

function toolEvents(calls: PersistedVisualChart[]): VisualAgentToolEvent[] {
  return calls.flatMap((call, index): VisualAgentToolEvent[] => [
    { sequence: index * 2 + 1, phase: 'start', toolCallId: `call-${index}`, toolName: 'get_kline_chart', args: { timeframe: call.chart.metadata.timeframe, bars: call.chart.metadata.requestedBars } },
    { sequence: index * 2 + 2, phase: 'end', toolCallId: `call-${index}`, toolName: 'get_kline_chart', details: { ok: true, viewId: call.chart.metadata.viewId }, contentTypes: ['text', 'image'], imageCount: 1, imageBytes: [call.chart.png.length] },
  ]);
}

async function chartCall(input: VisualAgentRunInput, timeframe: VisualAnalysisTimeframe, bars: number): Promise<PersistedVisualChart> {
  return input.renderChart({
    source: input.source, instrument: input.instrument, anchor: input.anchor, asset: input.asset,
    viewId: randomUUID(), timeframe, bars, signal: input.signal ?? new AbortController().signal,
  });
}

async function completeNormally(input: VisualAgentRunInput): Promise<VisualAgentRunResult> {
  const call = await chartCall(input, '15m', 17);
  const saved = savedFor([call], '15m');
  await input.saveAnalysis?.(saved);
  return baseResult({ views: [toView(call)], saved, toolEvents: toolEvents([call]), endPayload: { saved: true } });
}

function failedResult(code: string, message: string, calls: PersistedVisualChart[] = []): VisualAgentRunResult {
  return baseResult({
    status: 'failed',
    error: { code: code as never, message },
    views: [...new Map(calls.map((call) => [call.chart.metadata.viewId, toView(call)])).values()],
    toolEvents: toolEvents(calls),
  });
}

type HarnessOptions = Partial<Pick<VisualAnalysisServiceOptions, 'itemTimeoutMs' | 'runTimeoutMs' | 'maxViewsPerItem' | 'maxChartCallsPerItem'>> & {
  run: (input: VisualAgentRunInput) => Promise<VisualAgentRunResult>;
  read?: (request: VisualCandleWindowRequest) => Promise<ReturnType<typeof windowFor>>;
};

function windowFor(request: VisualCandleWindowRequest) {
  const actualBars = Math.min(request.bars, 7);
  const step = timeframeMs(request.timeframe);
  const candles = Array.from({ length: actualBars }, (_, index) => ({
    instrument: request.instrument,
    timeframe: request.timeframe,
    timestamp: request.anchor - step * (actualBars - index),
    open: 100 + index,
    high: 102 + index,
    low: 99 + index,
    close: 101 + index,
    volume: 1,
  }));
  return {
    candles,
    requestedBars: request.bars,
    actualBars,
    firstTimestamp: candles[0].timestamp,
    lastTimestamp: candles[candles.length - 1].timestamp,
    warning: actualBars < request.bars ? 'insufficient_history' as const : undefined,
  };
}

function harness(options: HarnessOptions) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-analysis-service-'));
  const store = new VisualAnalysisStore(path.join(directory, 'review.sqlite'), { imageRoot: path.join(directory, 'images') });
  const read = vi.fn(options.read ?? (async (request: VisualCandleWindowRequest) => windowFor(request)));
  const render = vi.fn(async (input: Parameters<VisualAnalysisServiceOptions['renderer']['render']>[0]): Promise<RenderedVisualChart> => {
    const png = Buffer.alloc(64, 7);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(1200, 16);
    png.writeUInt32BE(768, 20);
    return {
      png,
      sha256: createHash('sha256').update(png).digest('hex'),
      width: 1200,
      height: 768,
      rendererVersion: 'fake-renderer-v1',
      metadata: {
        viewId: input.viewId,
        source: input.source,
        instrument: input.instrument,
        timeframe: input.timeframe,
        requestedBars: input.requestedBars,
        actualBars: input.candles.length,
        analysisAnchor: input.analysisAnchor,
        firstTimestamp: input.candles[0].timestamp,
        lastTimestamp: input.candles[input.candles.length - 1].timestamp,
        warning: input.warning,
        rendererVersion: 'fake-renderer-v1',
      },
    };
  });
  const run = vi.fn(options.run);
  const dispose = vi.fn(async () => undefined);
  const service = new VisualAnalysisRunService({
    store,
    candleReader: { read },
    renderer: { render, dispose },
    runner: { run },
    itemTimeoutMs: options.itemTimeoutMs,
    runTimeoutMs: options.runTimeoutMs,
    maxViewsPerItem: options.maxViewsPerItem,
    maxChartCallsPerItem: options.maxChartCallsPerItem,
  });
  systems.push({ service, directory });
  return { service, store, read, render, run, dispose, directory };
}

afterEach(async () => {
  await Promise.all(systems.splice(0).map(async ({ service, directory }) => {
    await service.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }));
});

describe('VisualAnalysisRunService', () => {
  it('summarizes an empty heat pool with three successful baselines as completed', async () => {
    const context = harness({ run: completeNormally });
    const created = await context.service.createRun({ source: 'okx', anchor, heatLimit: 5, heatRows: [] });
    await context.service.waitForIdle();
    const snapshot = context.service.getRunSnapshot(created.run.id)!;

    expect(snapshot.items.map((item) => item.status)).toEqual(['completed', 'completed', 'completed']);
    expect(snapshot.run.status).toBe('completed');
    expect(snapshot.run.usage?.totalTokens).toBe(45);
    expect(snapshot.run.rendererVersions).toEqual(['fake-renderer-v1']);
    expect(snapshot.progress).toMatchObject({ total: 3, completed: 3, finished: 3, views: 3 });
  });

  it('allows an empty heat pool, attempts all baselines, and isolates unavailable source data', async () => {
    const instruments: string[] = [];
    const context = harness({
      read: async (request) => {
        if (request.instrument === 'XAU-USDT-SWAP' && request.timeframe === '1D') throw new Error('no daily data');
        return windowFor(request);
      },
      run: async (input) => {
        instruments.push(input.instrument);
        return completeNormally(input);
      },
    });
    const created = await context.service.createRun({ source: 'okx', anchor, heatLimit: 5, heatRows: [] });
    await context.service.waitForIdle();

    const snapshot = context.service.getRunSnapshot(created.run.id)!;
    expect(snapshot.run.observationPool).toHaveLength(3);
    expect(snapshot.items.map((item) => item.status)).toEqual(['completed', 'unavailable', 'completed']);
    expect(snapshot.items[1].error).toContain('no daily data');
    expect(instruments).toEqual(['BTC-USDT-SWAP', 'US100-USDT-SWAP']);
    expect(snapshot.run.status).toBe('partial');
    expect(snapshot.progress.finished).toBe(3);
  });

  it('keeps native heat order, continues after one item failure, and redacts failure evidence', async () => {
    const secret = 'never-return-this-key';
    const instruments: string[] = [];
    const context = harness({ run: async (input) => {
      instruments.push(input.instrument);
      if (input.instrument === 'AAAUSDT') return failedResult('agent_error', `api_key=${secret}`);
      return completeNormally(input);
    } });
    const created = await context.service.createRun({
      source: 'okx', anchor, heatLimit: 5, heatRows: [heatRow('AAAUSDT'), heatRow('BBBUSDT')],
    });
    await context.service.waitForIdle();
    const snapshot = context.service.getRunSnapshot(created.run.id)!;

    expect(instruments).toEqual(['AAAUSDT', 'BBBUSDT', 'BTC-USDT-SWAP', 'XAU-USDT-SWAP', 'US100-USDT-SWAP']);
    expect(snapshot.items[0].status).toBe('failed');
    expect(snapshot.items.slice(1).every((item) => item.status === 'completed')).toBe(true);
    expect(snapshot.run.status).toBe('partial');
    expect(JSON.stringify({ snapshot, events: context.store.listEvents(created.run.id) })).not.toContain(secret);
    expect(JSON.stringify(snapshot)).not.toContain(context.directory);
    expect(JSON.stringify(snapshot)).not.toContain('base64');
  });

  it('reuses the same persisted view and PNG for an identical window but retains both tool events', async () => {
    const context = harness({ run: async (input) => {
      if (input.instrument !== 'ETHUSDT') return completeNormally(input);
      const first = await chartCall(input, '1H', 37);
      const second = await chartCall(input, '1H', 37);
      expect(second.chart.metadata.viewId).toBe(first.chart.metadata.viewId);
      const saved = savedFor([first, second], '1H');
      await input.saveAnalysis?.(saved);
      return baseResult({ views: [toView(first)], saved, toolEvents: toolEvents([first, second]) });
    } });
    const created = await context.service.createRun({ source: 'binance', anchor, heatLimit: 5, heatRows: [heatRow('ETHUSDT')] });
    await context.service.waitForIdle();
    const item = context.store.listItems(created.run.id).find((candidate) => candidate.instrument === 'ETHUSDT')!;

    expect(context.render.mock.calls.filter(([input]) => input.instrument === 'ETHUSDT')).toHaveLength(1);
    expect(context.store.listViews(created.run.id, item.id)).toHaveLength(1);
    expect(item.viewsUsed).toHaveLength(1);
    expect(context.store.listEvents(created.run.id).filter((event) => event.itemId === item.id && event.type === 'agent_tool')).toHaveLength(4);
  });

  it('rejects concurrent creation and cancellation never starts another heat or baseline item', async () => {
    const instruments: string[] = [];
    let secondStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { secondStarted = resolve; });
    const context = harness({ run: async (input) => {
      instruments.push(input.instrument);
      if (input.instrument === 'AAAUSDT') return completeNormally(input);
      if (input.instrument === 'BBBUSDT') {
        secondStarted?.();
        return new Promise<VisualAgentRunResult>((resolve) => {
          input.signal?.addEventListener('abort', () => {
            setTimeout(() => resolve(baseResult({
              status: 'cancelled',
              error: { code: 'cancelled', message: 'cancelled' },
              assistantMessages: [{ provider: 'fake', model: 'vision', text: 'late cancellation evidence', textBlocks: ['late cancellation evidence'], stopReason: 'aborted', usage: usage() }],
              toolEvents: [{ sequence: 1, phase: 'end', toolCallId: 'late-call', toolName: 'get_kline_chart', isError: true }],
            })), 5);
          }, { once: true });
        });
      }
      throw new Error('A new item started after cancellation');
    } });
    const created = await context.service.createRun({
      source: 'okx', anchor, heatLimit: 5, heatRows: [heatRow('AAAUSDT'), heatRow('BBBUSDT'), heatRow('CCCUSDT')],
    });
    await started;
    await expect(context.service.createRun({ source: 'okx', anchor, heatLimit: 5, heatRows: [] })).rejects.toThrow(VisualAnalysisActiveRunError);
    context.service.cancelRun(created.run.id);
    await context.service.waitForIdle();

    const snapshot = context.service.getRunSnapshot(created.run.id)!;
    expect(instruments).toEqual(['AAAUSDT', 'BBBUSDT']);
    expect(snapshot.run.status).toBe('cancelled');
    expect(snapshot.items[0].status).toBe('completed');
    expect(snapshot.items[0].analysis?.summary).toContain('Fake runner');
    expect(snapshot.items[1].status).toBe('cancelled');
    expect(snapshot.items.slice(2).every((item) => item.status === 'cancelled')).toBe(true);
    await vi.waitFor(() => {
      expect(context.store.getItem(snapshot.items[1].id)?.rawText[0]?.text).toBe('late cancellation evidence');
    });
    expect(context.store.listEvents(created.run.id).filter((event) => event.itemId === snapshot.items[1].id && event.type === 'agent_tool')).toHaveLength(1);
  });

  it('saves through the real service when work finishes after 120 seconds but within the default item budget', async () => {
    vi.useFakeTimers();
    try {
      const runnerDurationMs = 150_000;
      const context = harness({ run: async (input) => {
        if (input.instrument !== 'SANTOSUSDT') return completeNormally(input);
        const call = await chartCall(input, '15m', 47);
        const saved = savedFor([call], '15m');
        return new Promise<VisualAgentRunResult>((resolve) => {
          let settled = false;
          const finish = (result: VisualAgentRunResult) => {
            if (settled) return;
            settled = true;
            resolve(result);
          };
          const completionTimer = setTimeout(() => {
            void Promise.resolve(input.saveAnalysis?.(saved)).then(() => finish(baseResult({
              views: [toView(call)], saved, toolEvents: toolEvents([call]), endPayload: { saved: true },
            })));
          }, runnerDurationMs);
          input.signal?.addEventListener('abort', () => {
            clearTimeout(completionTimer);
            finish(baseResult({
              status: 'timeout', error: { code: 'timeout', message: 'The controlled runner observed the old item abort.' },
              views: [toView(call)], toolEvents: toolEvents([call]),
            }));
          }, { once: true });
        });
      } });
      const created = await context.service.createRun({
        source: 'bitget', anchor, heatLimit: 5, heatRows: [heatRow('SANTOSUSDT')],
      });
      await vi.advanceTimersByTimeAsync(runnerDurationMs + 1);
      await context.service.waitForIdle();

      const item = context.store.listItems(created.run.id).find((candidate) => candidate.instrument === 'SANTOSUSDT')!;
      expect(item.status).toBe('completed');
      expect(item.analysis?.summary).toContain('Fake runner completed');
      expect(item.viewsUsed).toHaveLength(1);
      expect(context.store.listEvents(created.run.id).filter((event) => (
        event.itemId === item.id && event.type === 'analysis_save_requested'
      ))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks an item timeout explicitly and continues with the next item', async () => {
    const instruments: string[] = [];
    const context = harness({ itemTimeoutMs: 20, run: async (input) => {
      instruments.push(input.instrument);
      if (input.instrument === 'AAAUSDT') {
        return new Promise<VisualAgentRunResult>((resolve) => {
          input.signal?.addEventListener('abort', () => resolve(baseResult({ status: 'timeout', error: { code: 'timeout', message: 'timeout' } })), { once: true });
        });
      }
      return completeNormally(input);
    } });
    const created = await context.service.createRun({
      source: 'okx', anchor, heatLimit: 5, heatRows: [heatRow('AAAUSDT'), heatRow('BBBUSDT')],
    });
    await context.service.waitForIdle();
    const snapshot = context.service.getRunSnapshot(created.run.id)!;

    expect(snapshot.items[0]).toMatchObject({ status: 'failed', errorCode: 'item_timeout' });
    expect(snapshot.items[1].status).toBe('completed');
    expect(instruments).toContain('BBBUSDT');
    expect(snapshot.run.status).toBe('partial');
  });

  it('enforces the whole-run timeout and leaves unstarted items explicitly cancelled', async () => {
    const instruments: string[] = [];
    const context = harness({ runTimeoutMs: 30, itemTimeoutMs: 1000, run: async (input) => {
      instruments.push(input.instrument);
      return new Promise<VisualAgentRunResult>((resolve) => {
        input.signal?.addEventListener('abort', () => resolve(baseResult({ status: 'cancelled', error: { code: 'cancelled', message: 'aborted' } })), { once: true });
      });
    } });
    const created = await context.service.createRun({
      source: 'okx', anchor, heatLimit: 5, heatRows: [heatRow('AAAUSDT'), heatRow('BBBUSDT')],
    });
    await context.service.waitForIdle();
    const snapshot = context.service.getRunSnapshot(created.run.id)!;

    expect(instruments).toEqual(['AAAUSDT']);
    expect(snapshot.items[0]).toMatchObject({ status: 'failed', errorCode: 'run_timeout' });
    expect(snapshot.items.slice(1).every((item) => item.status === 'cancelled' && item.errorCode === 'run_timeout')).toBe(true);
    expect(snapshot.run.status).toBe('failed');
    expect(snapshot.run.error).toContain('30ms');
  });

  it('enforces six effective views without rendering a seventh unique window', async () => {
    const context = harness({ run: async (input) => {
      if (input.instrument !== 'AAAUSDT') return completeNormally(input);
      const calls: PersistedVisualChart[] = [];
      for (let index = 0; index < 7; index += 1) {
        try {
          calls.push(await chartCall(input, '15m', 20 + index));
        } catch (error) {
          return failedResult((error as { code?: string }).code ?? 'agent_error', (error as Error).message, calls);
        }
      }
      throw new Error('The seventh unique view was not rejected');
    } });
    const created = await context.service.createRun({ source: 'okx', anchor, heatLimit: 5, heatRows: [heatRow('AAAUSDT')] });
    await context.service.waitForIdle();
    const item = context.store.listItems(created.run.id)[0];

    expect(item).toMatchObject({ status: 'failed', errorCode: 'view_budget' });
    expect(context.store.listViews(created.run.id, item.id)).toHaveLength(6);
    expect(context.render.mock.calls.filter(([input]) => input.instrument === 'AAAUSDT')).toHaveLength(6);
  });

  it('enforces eight chart calls while repeated cached views do not cause new renders', async () => {
    const context = harness({ run: async (input) => {
      if (input.instrument !== 'AAAUSDT') return completeNormally(input);
      const calls: PersistedVisualChart[] = [];
      for (let index = 0; index < 9; index += 1) {
        try {
          calls.push(await chartCall(input, '15m', index < 6 ? 30 + index : 30));
        } catch (error) {
          return failedResult((error as { code?: string }).code ?? 'agent_error', (error as Error).message, calls);
        }
      }
      throw new Error('The ninth chart call was not rejected');
    } });
    const created = await context.service.createRun({ source: 'okx', anchor, heatLimit: 5, heatRows: [heatRow('AAAUSDT')] });
    await context.service.waitForIdle();
    const item = context.store.listItems(created.run.id)[0];

    expect(item).toMatchObject({ status: 'failed', errorCode: 'chart_call_budget' });
    expect(context.store.listViews(created.run.id, item.id)).toHaveLength(6);
    expect(context.render.mock.calls.filter(([input]) => input.instrument === 'AAAUSDT')).toHaveLength(6);
  });

  it('retains successfully observed PNGs when the Agent fails before saving', async () => {
    const context = harness({ run: async (input) => {
      if (input.instrument !== 'AAAUSDT') return failedResult('missing_save', 'Agent ended before save');
      const call = await chartCall(input, '4H', 47);
      return failedResult('missing_save', 'Agent saw the chart but ended before save', [call]);
    } });
    const created = await context.service.createRun({
      source: 'okx', anchor, heatLimit: 5, heatRows: [heatRow('AAAUSDT')],
    });
    await context.service.waitForIdle();

    const snapshot = context.service.getRunSnapshot(created.run.id)!;
    expect(snapshot.items[0]).toMatchObject({ status: 'failed', errorCode: 'missing_save' });
    expect(snapshot.items[0].analysis).toBeUndefined();
    expect(snapshot.items[0].viewsUsed).toEqual([snapshot.views[0].id]);
    expect(snapshot.progress.views).toBe(1);
  });

  it('does not count a persisted-but-unreturned PNG as a model-observed view', async () => {
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const context = harness({ run: async (input) => {
      markStarted?.();
      return new Promise<VisualAgentRunResult>((resolve) => {
        input.signal?.addEventListener('abort', () => resolve(baseResult({
          status: 'cancelled', error: { code: 'cancelled', message: 'cancelled' },
        })), { once: true });
      });
    } });
    const created = await context.service.createRun({
      source: 'okx', anchor, heatLimit: 5, heatRows: [heatRow('AAAUSDT')],
    });
    await started;
    const item = context.store.listItems(created.run.id)[0];
    const window = windowFor({ source: 'okx', instrument: 'AAAUSDT', timeframe: '15m', bars: 1, anchor });
    const chart = await context.render({
      viewId: 'persisted-not-returned', source: 'okx', instrument: 'AAAUSDT', timeframe: '15m',
      requestedBars: 1, analysisAnchor: anchor, candles: window.candles,
    });
    context.store.persistView({ runId: created.run.id, itemId: item.id, viewId: 'persisted-not-returned', chart });

    const snapshot = context.service.getRunSnapshot(created.run.id)!;
    expect(snapshot.views).toHaveLength(1);
    expect(snapshot.items[0].viewsUsed).toEqual([]);
    expect(snapshot.progress.views).toBe(0);

    context.service.cancelRun(created.run.id);
    await context.service.waitForIdle();
    expect(context.service.getRunSnapshot(created.run.id)!.progress.views).toBe(0);
  });

  it('cancels the active runner and releases resources on service shutdown', async () => {
    let aborted = false;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const context = harness({ run: async (input) => {
      markStarted?.();
      return new Promise<VisualAgentRunResult>((resolve) => {
        input.signal?.addEventListener('abort', () => {
          aborted = true;
          resolve(baseResult({ status: 'cancelled', error: { code: 'cancelled', message: 'shutdown' } }));
        }, { once: true });
      });
    } });
    await context.service.createRun({ source: 'okx', anchor, heatLimit: 5, heatRows: [heatRow('AAAUSDT')] });
    await started;
    await context.service.dispose();

    expect(aborted).toBe(true);
    expect(context.dispose).toHaveBeenCalled();
    await expect(context.service.createRun({ source: 'okx', anchor, heatLimit: 5, heatRows: [] })).rejects.toMatchObject({ code: 'closed' });
  });
});
