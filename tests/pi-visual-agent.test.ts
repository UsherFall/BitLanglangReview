import { createHash } from 'node:crypto';
import {
  type AgentSessionEvent,
  type AgentToolResult,
  type ExtensionToolContext,
} from '@earendil-works/pi-coding-agent';
import { describe, expect, it, vi } from 'vitest';
import type { VisualAnalysisTimeframe, VisualMarketAnalysisResult } from '../src/domain/visual-analysis';
import {
  SAVE_MARKET_ANALYSIS_PARAMETERS,
  createVisualAgentTools,
  GET_KLINE_CHART_PARAMETERS,
  PiVisualAgentRunner,
  redactSensitiveText,
  safeEvidenceValue,
  safeVisualAgentError,
  VISUAL_AGENT_PROMPT_VERSION,
  VISUAL_AGENT_SYSTEM_PROMPT,
  VISUAL_AGENT_TOOL_NAMES,
  type PersistedVisualChart,
  type VisualAgentAssistantMessage,
  type VisualAgentModel,
  type VisualAgentSession,
  type VisualAgentSessionFactory,
  type VisualAgentSessionFactoryContext,
  type VisualAgentUsage,
  type VisualModelRuntime,
} from '../src/server/pi-visual-agent';

const ANCHOR = Date.UTC(2026, 5, 15, 12, 5);
const identity = { source: 'binance' as const, instrument: 'BTCUSDT', anchor: ANCHOR, asset: 'bitcoin' };
const toolContext = {} as ExtensionToolContext;

function usage(input = 10, output = 5): VisualAgentUsage {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function mockModel(): VisualAgentModel {
  return {
    provider: 'mock-provider',
    id: 'mock-vision',
    name: 'Mock vision',
    api: 'openai-completions',
    baseUrl: 'http://model.invalid',
    input: ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: 100_000,
    maxTokens: 4_000,
  };
}

function mockRuntime(model = mockModel()): VisualModelRuntime {
  return {
    getModel: (provider, modelId) => provider === model.provider && modelId === model.id ? model : undefined,
    getAvailable: async () => [model],
  } as VisualModelRuntime;
}

function chartFor(viewId: string, timeframe: VisualAnalysisTimeframe, bars: number): PersistedVisualChart {
  const png = Buffer.alloc(33, 7);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(1200, 16);
  png.writeUInt32BE(768, 20);
  return {
    imageRef: `memory://${viewId}.png`,
    chart: {
      png,
      sha256: createHash('sha256').update(png).digest('hex'),
      width: 1200,
      height: 768,
      rendererVersion: 'mock-renderer',
      metadata: {
        viewId,
        source: identity.source,
        instrument: identity.instrument,
        timeframe,
        requestedBars: bars,
        actualBars: Math.min(bars, 7),
        analysisAnchor: ANCHOR,
        firstTimestamp: ANCHOR - 8 * 60_000,
        lastTimestamp: ANCHOR - 60_000,
        rendererVersion: 'mock-renderer',
      },
    },
  };
}

function analysisWith(
  overrides: Partial<Record<VisualAnalysisTimeframe, { regime?: 'up' | 'down' | 'range' | 'unknown'; evidence?: string; viewIds?: string[] }>> = {},
): VisualMarketAnalysisResult {
  return {
    summary: 'Visual-only mock summary',
    timeframeResults: (['1D', '4H', '1H', '15m'] as const).map((timeframe) => ({
      timeframe,
      regime: overrides[timeframe]?.regime ?? 'unknown',
      evidence: overrides[timeframe]?.evidence ?? 'No chart was observed; insufficient information.',
      viewIds: overrides[timeframe]?.viewIds ?? [],
    })),
  };
}

async function executeTool(
  tools: ReturnType<typeof createVisualAgentTools>['tools'],
  name: 'get_kline_chart' | 'save_market_analysis',
  args: unknown,
): Promise<AgentToolResult<any>> {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Missing tool ${name}`);
  const normalizedArgs = name === 'get_kline_chart' && args && typeof args === 'object' && !Array.isArray(args)
    && !Object.prototype.hasOwnProperty.call(args, 'question')
    ? { ...args as Record<string, unknown>, question: 'What does this candlestick window show?' }
    : args;
  return tool.execute('mock-call', normalizedArgs as never, undefined, undefined, toolContext);
}

describe('visual Agent v2 Chinese prompt contract', () => {
  it('requires Simplified Chinese audit questions and saved prose without translating regime enums', () => {
    expect(VISUAL_AGENT_PROMPT_VERSION).toBe('visual-market-analysis-v2-speed-zh');
    expect(VISUAL_AGENT_SYSTEM_PROMPT).toContain('Write every chart question in Simplified Chinese (简体中文), not English.');
    expect(VISUAL_AGENT_SYSTEM_PROMPT).toContain(
      'Write the summary and every per-timeframe evidence value in Simplified Chinese (简体中文), not English.',
    );
    expect(VISUAL_AGENT_SYSTEM_PROMPT).toContain('keep these structured enum values in English and never translate them');

    const regimeSchema = SAVE_MARKET_ANALYSIS_PARAMETERS.properties.timeframeResults.items.properties.regime;
    expect(regimeSchema.anyOf.map((option) => option.const)).toEqual(['up', 'down', 'range', 'unknown']);
  });
});

describe('visual Agent credential redaction', () => {
  it('removes labelled, JSON, URL, and bearer credentials before results or evidence are written', () => {
    const secret = 'do-not-persist-this-value';
    expect(redactSensitiveText(`Authorization: Bearer ${secret}`)).not.toContain(secret);
    expect(redactSensitiveText(`{"api_key":"${secret}"}`)).not.toContain(secret);
    expect(redactSensitiveText(`https://model.invalid/v1?key=${secret}&format=json`)).not.toContain(secret);
    expect(redactSensitiveText(`sk-${secret}`)).not.toContain(secret);
    expect(safeEvidenceValue({ apiKey: secret, nested: { refresh_token: secret }, public: 'BTCUSDT' })).toEqual({
      apiKey: '[REDACTED]',
      nested: { refresh_token: '[REDACTED]' },
      public: 'BTCUSDT',
    });
  });

  it('removes server filesystem locations from public execution errors', () => {
    const windowsPath = 'E:/vibe/bl-review-worktrees/visual-analysis/data/review.sqlite';
    const posixPath = '/tmp/visual-analysis/private.png';
    const error = safeVisualAgentError(new Error(`render failed at ${windowsPath} and ${posixPath}`));
    expect(error).not.toContain(windowsPath);
    expect(error).not.toContain(posixPath);
    expect(error).toContain('[PATH]');
  });
});

describe('visual Agent tools', () => {
  it.each([1, 17, 77, 333, 500])('returns metadata plus a real PNG block for arbitrary bars=%i', async (bars) => {
    const renderChart = vi.fn(async ({ viewId, timeframe, bars: requested }: { viewId: string; timeframe: VisualAnalysisTimeframe; bars: number }) => (
      chartFor(viewId, timeframe, requested)
    ));
    const { tools } = createVisualAgentTools(identity, renderChart, undefined, new AbortController().signal);

    const result = await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars });

    expect(result.isError).toBeUndefined();
    expect(result.content.map((block) => block.type)).toEqual(['text', 'image']);
    const image = result.content[1];
    expect(image).toMatchObject({ type: 'image', mimeType: 'image/png' });
    if (image.type === 'image') expect(Buffer.from(image.data, 'base64').subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const metadata = JSON.parse(result.content[0].type === 'text' ? result.content[0].text : '{}');
    expect(metadata).toMatchObject({
      source: 'binance', instrument: 'BTCUSDT', timeframe: '15m', requestedBars: bars,
      budget: { maxViews: 6, uniqueViewsUsed: 1, remainingViews: 5, maxChartCalls: 8, chartCallsUsed: 1, remainingChartCalls: 7 },
    });
    expect(result.details.budget).toEqual(metadata.budget);
    expect(renderChart).toHaveBeenCalledWith(expect.objectContaining({ source: 'binance', instrument: 'BTCUSDT', anchor: ANCHOR, bars }));
    expect(renderChart.mock.calls[0][0]).not.toHaveProperty('question');
  });

  it('requires a trimmed 1-240 character audit question without forwarding it to the renderer', async () => {
    expect(GET_KLINE_CHART_PARAMETERS.required).toContain('question');
    const renderChart = vi.fn(async ({ viewId, timeframe, bars }: { viewId: string; timeframe: VisualAnalysisTimeframe; bars: number }) => (
      chartFor(viewId, timeframe, bars)
    ));
    const { tools } = createVisualAgentTools(identity, renderChart, undefined, new AbortController().signal);
    const tool = tools.find((candidate) => candidate.name === 'get_kline_chart')!;
    const missing = await tool.execute('missing-question', { timeframe: '1D', bars: 17 } as never, undefined, undefined, toolContext);
    expect(missing.isError).toBe(true);
    expect(missing.details).toMatchObject({ code: 'invalid_arguments', budget: { chartCallsUsed: 1, remainingChartCalls: 7 } });

    for (const [index, question] of ['', ' untrimmed', 'x'.repeat(241)].entries()) {
      const result = await executeTool(tools, 'get_kline_chart', { timeframe: '1D', bars: 17, question });
      expect(result.isError).toBe(true);
      expect(result.details).toMatchObject({ code: 'invalid_arguments', budget: { chartCallsUsed: index + 2 } });
      const text = result.content[0].type === 'text' ? result.content[0].text : '{}';
      expect(JSON.parse(text).budget).toEqual(result.details.budget);
    }
    expect(renderChart).not.toHaveBeenCalled();

    const valid = await executeTool(tools, 'get_kline_chart', { timeframe: '1D', bars: 17, question: 'Is the daily structure directional?' });
    expect(valid.isError).toBeUndefined();
    expect(renderChart).toHaveBeenCalledOnce();
  });

  it('returns stable budget error codes and identical budget details on chart failures', async () => {
    const renderChart = vi.fn(async ({ viewId, timeframe, bars }: { viewId: string; timeframe: VisualAnalysisTimeframe; bars: number }) => (
      chartFor(viewId, timeframe, bars)
    ));
    const { tools } = createVisualAgentTools(identity, renderChart, undefined, new AbortController().signal, () => undefined, { maxCalls: 1, maxViews: 1 });
    await executeTool(tools, 'get_kline_chart', { timeframe: '1D', bars: 17 });
    const rejected = await executeTool(tools, 'get_kline_chart', { timeframe: '4H', bars: 18 });
    expect(rejected.details).toMatchObject({ code: 'chart_call_budget', budget: { chartCallsUsed: 2, remainingChartCalls: 0, uniqueViewsUsed: 1 } });
    const rejectedText = rejected.content[0].type === 'text' ? rejected.content[0].text : '{}';
    expect(JSON.parse(rejectedText)).toMatchObject({ code: 'chart_call_budget', budget: rejected.details.budget });

    const failing = createVisualAgentTools(identity, async () => { throw new Error('offline fixture failure'); }, undefined, new AbortController().signal);
    const failure = await executeTool(failing.tools, 'get_kline_chart', { timeframe: '1D', bars: 19 });
    expect(failure.details).toMatchObject({ code: 'render_failed', budget: { chartCallsUsed: 1, uniqueViewsUsed: 0 } });
    const failureText = failure.content[0].type === 'text' ? failure.content[0].text : '{}';
    expect(JSON.parse(failureText)).toMatchObject({ code: 'render_failed', budget: failure.details.budget });

    const controller = new AbortController();
    const interrupted = createVisualAgentTools(identity, async () => {
      controller.abort();
      throw new Error('render interrupted by item cancellation');
    }, undefined, controller.signal);
    const cancelled = await executeTool(interrupted.tools, 'get_kline_chart', { timeframe: '1D', bars: 20 });
    expect(cancelled.details).toMatchObject({ code: 'cancelled', budget: { chartCallsUsed: 1, uniqueViewsUsed: 0 } });
  });

  it('accepts a stable host-cached viewId on repeated windows without counting another effective view', async () => {
    let cached: PersistedVisualChart | undefined;
    const renderChart = vi.fn(async ({ viewId, timeframe, bars }: { viewId: string; timeframe: VisualAnalysisTimeframe; bars: number }) => {
      if (!cached) cached = chartFor(viewId, timeframe, bars);
      return cached;
    });
    const { tools, views } = createVisualAgentTools(
      identity,
      renderChart,
      undefined,
      new AbortController().signal,
      () => undefined,
      { maxCalls: 8, maxViews: 1 },
      ({ bars }) => cached !== undefined && bars === 37,
    );

    const first = await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars: 37 });
    const second = await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars: 37 });
    expect(first.isError).toBeUndefined();
    expect(second.isError).toBeUndefined();
    expect(second.details.view.viewId).toBe(first.details.view.viewId);
    expect(second.content.map((block: { type: string }) => block.type)).toEqual(['text', 'image']);
    expect(second.details.budget).toMatchObject({ chartCallsUsed: 2, remainingChartCalls: 6, uniqueViewsUsed: 1, remainingViews: 0 });
    expect(views.size).toBe(1);
    expect(renderChart).toHaveBeenCalledTimes(2);

    const different = await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars: 38 });
    expect(different.isError).toBe(true);
    expect(different.details).toMatchObject({ code: 'view_budget', budget: { chartCallsUsed: 3, uniqueViewsUsed: 1, remainingViews: 0 } });
    expect(renderChart).toHaveBeenCalledTimes(2);
    const saved = await executeTool(tools, 'save_market_analysis', analysisWith({
      '15m': { regime: 'range', evidence: 'The cached PNG is the same observed evidence.', viewIds: [first.details.view.viewId] },
    }));
    expect(saved.details.viewsUsed).toEqual([first.details.view.viewId]);
  });

  it('does not treat a durable but never-observed cache entry as a repeat at the view cap', async () => {
    const cached = new Map<string, PersistedVisualChart>();
    cached.set('1H:38', chartFor('persisted-but-unseen', '1H', 38));
    const renderChart = vi.fn(async ({ viewId, timeframe, bars }: { viewId: string; timeframe: VisualAnalysisTimeframe; bars: number }) => {
      const key = `${timeframe}:${bars}`;
      const existing = cached.get(key);
      if (existing) return existing;
      const created = chartFor(viewId, timeframe, bars);
      cached.set(key, created);
      return created;
    });
    const { tools, views } = createVisualAgentTools(
      identity,
      renderChart,
      undefined,
      new AbortController().signal,
      () => undefined,
      { maxCalls: 8, maxViews: 1 },
      ({ timeframe, bars }) => cached.has(`${timeframe}:${bars}`),
    );

    const first = await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars: 37 });
    expect(first.isError).toBeUndefined();
    const rejected = await executeTool(tools, 'get_kline_chart', { timeframe: '1H', bars: 38 });
    expect(rejected).toMatchObject({ isError: true });
    expect(rejected.details).toMatchObject({
      code: 'view_budget',
      budget: { chartCallsUsed: 2, uniqueViewsUsed: 1, remainingViews: 0 },
    });
    expect(renderChart).toHaveBeenCalledTimes(1);
    expect([...views.keys()]).toEqual([first.details.view.viewId]);

    const repeated = await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars: 37 });
    expect(repeated.isError).toBeUndefined();
    expect(repeated.details.view.viewId).toBe(first.details.view.viewId);
    expect(repeated.details.budget).toMatchObject({ chartCallsUsed: 3, uniqueViewsUsed: 1 });
  });

  it('uses integer rails rather than a legacy bars enum and rejects overrides/invalid values', async () => {
    expect(GET_KLINE_CHART_PARAMETERS.properties.bars).not.toHaveProperty('enum');
    const renderChart = vi.fn();
    const { tools } = createVisualAgentTools(identity, renderChart, undefined, new AbortController().signal);

    for (const bars of [0, 501, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars });
      expect(result.isError).toBe(true);
      expect(result.content.some((block) => block.type === 'image')).toBe(false);
    }
    const override = await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars: 37, instrument: 'ETHUSDT' });
    expect(override.isError).toBe(true);
    expect(renderChart).not.toHaveBeenCalled();
  });

  it('returns isError without fabricating an image when rendering fails', async () => {
    const { tools } = createVisualAgentTools(
      identity,
      async () => { throw new Error('fixture renderer failed'); },
      undefined,
      new AbortController().signal,
    );
    const result = await executeTool(tools, 'get_kline_chart', { timeframe: '1H', bars: 29 });
    expect(result.isError).toBe(true);
    expect(result.content).toHaveLength(1);
    expect(result.content[0]).toMatchObject({ type: 'text' });
    expect(result.content[0].type === 'text' && result.content[0].text).toContain('fixture renderer failed');
  });

  it('caps summary and evidence lengths while preserving valid boundary payloads', async () => {
    expect(SAVE_MARKET_ANALYSIS_PARAMETERS.properties.summary).toMatchObject({ maxLength: 1_200 });
    expect(SAVE_MARKET_ANALYSIS_PARAMETERS.properties.timeframeResults.items.properties.evidence).toMatchObject({ maxLength: 600 });
    const { tools } = createVisualAgentTools(identity, vi.fn(), undefined, new AbortController().signal);
    const longSummary = analysisWith();
    longSummary.summary = 's'.repeat(1_201);
    expect((await executeTool(tools, 'save_market_analysis', longSummary)).isError).toBe(true);
    const longEvidence = analysisWith();
    longEvidence.timeframeResults[0].evidence = 'e'.repeat(601);
    expect((await executeTool(tools, 'save_market_analysis', longEvidence)).isError).toBe(true);
    const boundaries = analysisWith();
    boundaries.summary = 's'.repeat(1_200);
    for (const result of boundaries.timeframeResults) result.evidence = `No chart was observed; insufficient information. ${'e'.repeat(600)}`.slice(0, 600);
    expect((await executeTool(tools, 'save_market_analysis', boundaries)).isError).toBeUndefined();
  });

  it('rejects foreign and cross-timeframe viewIds instead of trusting model ownership claims', async () => {
    const { tools, views } = createVisualAgentTools(
      identity,
      async ({ viewId, timeframe, bars }) => chartFor(viewId, timeframe, bars),
      undefined,
      new AbortController().signal,
    );
    const chart = await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars: 37 });
    const viewId = [...views.keys()][0];
    expect(chart.isError).toBeUndefined();

    const foreign = await executeTool(tools, 'save_market_analysis', analysisWith({ '15m': { regime: 'range', viewIds: ['other-item-view'] } }));
    expect(foreign.isError).toBe(true);
    expect(foreign.content[0].type === 'text' && foreign.content[0].text).toContain('does not belong');

    const wrongTimeframe = await executeTool(tools, 'save_market_analysis', analysisWith({ '1H': { regime: 'range', viewIds: [viewId] } }));
    expect(wrongTimeframe.isError).toBe(true);
    expect(wrongTimeframe.content[0].type === 'text' && wrongTimeframe.content[0].text).toContain('not 1H');
  });

  it('forces unobserved timeframes to unknown with an explicit information gap', async () => {
    const { tools, views } = createVisualAgentTools(
      identity,
      async ({ viewId, timeframe, bars }) => chartFor(viewId, timeframe, bars),
      undefined,
      new AbortController().signal,
    );
    await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars: 41 });
    const viewId = [...views.keys()][0];

    const directional = await executeTool(tools, 'save_market_analysis', analysisWith({
      '1D': { regime: 'up', evidence: 'invented', viewIds: [] },
      '15m': { regime: 'range', viewIds: [viewId] },
    }));
    expect(directional.isError).toBe(true);
    expect(directional.content[0].type === 'text' && directional.content[0].text).toContain('must be unknown');

    const unexplained = await executeTool(tools, 'save_market_analysis', analysisWith({
      '1D': { regime: 'unknown', evidence: 'nothing to add', viewIds: [] },
      '15m': { regime: 'range', viewIds: [viewId] },
    }));
    expect(unexplained.isError).toBe(true);
    expect(unexplained.content[0].type === 'text' && unexplained.content[0].text).toContain('must explain');

    const validUnknown = analysisWith({ '15m': { regime: 'unknown', evidence: 'The observed chart is ambiguous.', viewIds: [viewId] } });
    const saved = await executeTool(tools, 'save_market_analysis', validUnknown);
    expect(saved.isError).toBeUndefined();
    expect(saved.terminate).toBe(true);
  });

  it('derives viewsUsed from tool history, saves structured details, and terminates exactly once', async () => {
    const saveAnalysis = vi.fn();
    const onSaved = vi.fn();
    const { tools, views } = createVisualAgentTools(
      identity,
      async ({ viewId, timeframe, bars }) => chartFor(viewId, timeframe, bars),
      saveAnalysis,
      new AbortController().signal,
      onSaved,
    );
    await executeTool(tools, 'get_kline_chart', { timeframe: '15m', bars: 43 });
    const viewId = [...views.keys()][0];
    const input = analysisWith({ '15m': { regime: 'range', evidence: 'Visible overlapping candles.', viewIds: [viewId] } });

    const result = await executeTool(tools, 'save_market_analysis', input);

    expect(result.terminate).toBe(true);
    expect(result.details).toMatchObject({ ok: true, saved: true, terminate: true, viewsUsed: [viewId] });
    expect(saveAnalysis).toHaveBeenCalledWith({ analysis: input, viewsUsed: [viewId] });
    expect(onSaved).toHaveBeenCalledOnce();
    const duplicate = await executeTool(tools, 'save_market_analysis', input);
    expect(duplicate.isError).toBe(true);
    expect(duplicate.terminate).toBe(true);
    expect(saveAnalysis).toHaveBeenCalledOnce();
  });
});

type MockAssistant = Extract<AgentSessionEvent, { type: 'message_end' }>['message'] & { role: 'assistant' };
type ExecuteCall = (name: 'get_kline_chart' | 'save_market_analysis', args: unknown) => Promise<AgentToolResult<any>>;

function mockSessionFactory(
  behavior: (helpers: {
    context: VisualAgentSessionFactoryContext;
    executeCall: ExecuteCall;
    assistant: (text: string, tokens?: number) => MockAssistant;
    beginAssistant: () => void;
  }) => Promise<void>,
) {
  const state = {
    disposed: false,
    aborted: false,
    context: undefined as VisualAgentSessionFactoryContext | undefined,
    promptOptions: undefined as unknown,
  };
  const factory: VisualAgentSessionFactory = async (context) => {
    state.context = context;
    const listeners = new Set<(event: AgentSessionEvent) => void>();
    const messages: VisualAgentSession['messages'] = [];
    let timestamp = 1_000;
    let callIndex = 0;
    let finishPrompt: (() => void) | undefined;
    const emit = (event: AgentSessionEvent) => {
      for (const listener of listeners) listener(event);
    };
    const assistant = (text: string, tokens = 10): MockAssistant => {
      const message: MockAssistant = {
        role: 'assistant',
        content: [{ type: 'text', text }],
        api: context.model.api,
        provider: context.model.provider,
        model: context.model.id,
        usage: usage(tokens, 5),
        stopReason: 'stop',
        timestamp: timestamp += 1,
      };
      emit({ type: 'message_start', message });
      return message;
    };
    const executeCall: ExecuteCall = async (name, args) => {
      const tool = context.customTools.find((candidate) => candidate.name === name);
      if (!tool) throw new Error(`Unexpected tool ${name}`);
      const toolCallId = `call-${++callIndex}`;
      const normalizedArgs = name === 'get_kline_chart' && args && typeof args === 'object' && !Array.isArray(args)
        && !Object.prototype.hasOwnProperty.call(args, 'question')
        ? { ...args as Record<string, unknown>, question: 'What visual structure does this window show?' }
        : args;
      emit({ type: 'tool_execution_start', toolCallId, toolName: name, args: normalizedArgs });
      const result = await tool.execute(toolCallId, normalizedArgs as never, undefined, undefined, toolContext);
      emit({ type: 'tool_execution_end', toolCallId, toolName: name, result, isError: result.isError === true, durationMs: 1 });
      return result;
    };
    const session: VisualAgentSession = {
      model: context.model,
      routedModel: undefined,
      thinkingLevel: context.thinkingLevel,
      messages,
      sessionFile: undefined,
      systemPrompt: context.resourceLoader.getSystemPrompt() ?? '',
      getActiveToolNames: () => [...context.tools],
      getCallableToolNames: () => [...context.tools],
      getAllTools: () => context.customTools.map((tool) => ({ name: tool.name })) as ReturnType<VisualAgentSession['getAllTools']>,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      prompt: async (_text, options) => {
        state.promptOptions = options;
        await Promise.race([
          behavior({ context, executeCall, assistant: (text, tokens) => {
            const message = assistant(text, tokens);
            messages.push(message);
            emit({ type: 'message_end', message });
            return message;
          }, beginAssistant: () => {
            assistant('An assistant response is still streaming.', 7);
          } }),
          new Promise<void>((resolve) => { finishPrompt = resolve; }),
        ]);
      },
      abort: async () => {
        state.aborted = true;
        finishPrompt?.();
      },
      dispose: () => { state.disposed = true; },
    };
    return { session };
  };
  return { factory, state };
}

describe('PiVisualAgentRunner with mock sessions', () => {
  it('runs only the two whitelisted tools, captures images/text/model/usage, and disposes after save', async () => {
    const { factory, state } = mockSessionFactory(async ({ executeCall, assistant }) => {
      assistant('I will inspect two independently sized chart windows.', 11);
      await executeCall('get_kline_chart', { timeframe: '15m', bars: 37 });
      await executeCall('get_kline_chart', { timeframe: '1H', bars: 73 });
      assistant('The returned charts show overlapping short-window candles and broader upward structure.', 13);
      // The viewIds are obtained from the actual tool results, never invented.
      const first = await executeCall('get_kline_chart', { timeframe: '4H', bars: 29 });
      const firstView = first.details.ok ? first.details.view.viewId as string : '';
      await executeCall('save_market_analysis', analysisWith({
        '4H': { regime: 'range', evidence: 'The returned 4H PNG has overlapping candles.', viewIds: [firstView] },
      }));
    });
    const runner = new PiVisualAgentRunner({
      provider: 'mock-provider',
      modelId: 'mock-vision',
      modelRuntime: mockRuntime(),
      sessionFactory: factory,
    });

    const result = await runner.run({
      ...identity,
      renderChart: async ({ viewId, timeframe, bars }) => chartFor(viewId, timeframe, bars),
    });

    expect(result.status).toBe('completed');
    expect(result.error).toBeUndefined();
    expect(result.activeTools).toEqual(VISUAL_AGENT_TOOL_NAMES);
    expect(result.callableTools).toEqual(VISUAL_AGENT_TOOL_NAMES);
    expect(result.registeredTools).toEqual(VISUAL_AGENT_TOOL_NAMES);
    expect(result.resources).toEqual({ extensions: 0, skills: 0, prompts: 0, themes: 0, agentsFiles: 0, appendSystemPrompts: 0 });
    expect(result.systemPrompt).toBe(VISUAL_AGENT_SYSTEM_PROMPT);
    expect(result.sessionFile).toBeUndefined();
    expect(state.context?.noTools).toBe('all');
    expect(state.promptOptions).toMatchObject({ expandPromptTemplates: false, source: 'rpc' });
    expect(result.model).toMatchObject({ provider: 'mock-provider', modelId: 'mock-vision', input: ['text', 'image'] });
    expect(result.assistantMessages.map((message) => message.text)).toContain('The returned charts show overlapping short-window candles and broader upward structure.');
    expect(result.usage?.totalTokens).toBe(34);
    expect(result.saved?.viewsUsed).toHaveLength(3);
    expect(result.endPayload).toMatchObject({ saved: true, terminate: true });
    expect(result.metrics).toEqual({ chartCalls: 3, successfulChartCalls: 3, budgetRejections: 0, viewsUsed: 3, saveCalls: 1, peakChartConcurrency: 1 });
    expect(result.timing.toolMs).toBe(4);
    expect(result.timing.totalMs).toBeGreaterThanOrEqual(result.timing.modelMs);
    expect(result.timing.otherMs).toBe(Math.max(0, result.timing.totalMs - result.timing.modelMs - result.timing.toolMs));
    expect(result.toolEvents.filter((event) => event.phase === 'start' && event.toolName === 'get_kline_chart').every((event) => (
      typeof (event.args as { question?: unknown }).question === 'string'
    ))).toBe(true);
    const imageEvents = result.toolEvents.filter((event) => event.phase === 'end' && event.toolName === 'get_kline_chart');
    expect(imageEvents).toHaveLength(3);
    expect(imageEvents.every((event) => event.imageCount === 1 && event.contentTypes?.join(',') === 'text,image')).toBe(true);
    expect(imageEvents.map((event) => event.imageBytes?.[0])).toEqual([33, 33, 33]);
    expect(state.disposed).toBe(true);
  });

  it('records budget rejection and save/call metrics without requiring budget exhaustion', async () => {
    const { factory } = mockSessionFactory(async ({ executeCall }) => {
      let firstView = '';
      for (let index = 0; index < 8; index += 1) {
        const chart = await executeCall('get_kline_chart', { timeframe: '15m', bars: 31 + index, question: `Window ${index}: is there a specific ambiguity?` });
        if (index === 0) firstView = chart.details.ok ? chart.details.view.viewId as string : '';
      }
      await executeCall('save_market_analysis', analysisWith({
        '15m': { regime: 'range', evidence: 'The first returned PNG is sufficient for this mock save.', viewIds: [firstView] },
      }));
    });
    const runner = new PiVisualAgentRunner({ provider: 'mock-provider', modelId: 'mock-vision', modelRuntime: mockRuntime(), sessionFactory: factory });
    const result = await runner.run({ ...identity, renderChart: async ({ viewId, timeframe, bars }) => chartFor(viewId, timeframe, bars) });
    expect(result.status).toBe('completed');
    expect(result.metrics).toEqual({ chartCalls: 8, successfulChartCalls: 6, budgetRejections: 2, viewsUsed: 6, saveCalls: 1, peakChartConcurrency: 1 });
    expect(result.timing.toolMs).toBe(9);
  });

  it('treats an Agent that ends without save_market_analysis as failed and still disposes', async () => {
    const { factory, state } = mockSessionFactory(async ({ assistant }) => {
      assistant('I finished without the required structured save.');
    });
    const runner = new PiVisualAgentRunner({
      provider: 'mock-provider', modelId: 'mock-vision', modelRuntime: mockRuntime(), sessionFactory: factory,
    });
    const result = await runner.run({ ...identity, renderChart: async ({ viewId, timeframe, bars }) => chartFor(viewId, timeframe, bars) });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('missing_save');
    expect(result.saved).toBeUndefined();
    expect(result.assistantMessages[0]?.text).toContain('without the required');
    expect(state.disposed).toBe(true);
  });

  it('aborts and disposes on timeout while closing an unfinished model timing interval', async () => {
    const { factory, state } = mockSessionFactory(async ({ beginAssistant }) => {
      beginAssistant();
      await new Promise<void>(() => undefined);
    });
    const runner = new PiVisualAgentRunner({
      provider: 'mock-provider', modelId: 'mock-vision', modelRuntime: mockRuntime(), sessionFactory: factory,
    });
    const result = await runner.run({
      ...identity,
      timeoutMs: 10,
      renderChart: async ({ viewId, timeframe, bars }) => chartFor(viewId, timeframe, bars),
    });

    expect(result.status).toBe('timeout');
    expect(result.error?.code).toBe('timeout');
    expect(result.timing.modelMs).toBeGreaterThan(0);
    expect(result.timing.totalMs).toBeGreaterThanOrEqual(result.timing.modelMs);
    expect(result.metrics).toMatchObject({ chartCalls: 0, saveCalls: 0, viewsUsed: 0 });
    expect(state.aborted).toBe(true);
    expect(state.disposed).toBe(true);
  });

  it('honors caller cancellation and disposes the active session', async () => {
    const { factory, state } = mockSessionFactory(async () => {
      await new Promise<void>(() => undefined);
    });
    const controller = new AbortController();
    const runner = new PiVisualAgentRunner({
      provider: 'mock-provider', modelId: 'mock-vision', modelRuntime: mockRuntime(), sessionFactory: factory,
    });
    const pending = runner.run({
      ...identity,
      signal: controller.signal,
      renderChart: async ({ viewId, timeframe, bars }) => chartFor(viewId, timeframe, bars),
    });
    setTimeout(() => controller.abort(), 10);
    const result = await pending;

    expect(result.status).toBe('cancelled');
    expect(result.error?.code).toBe('cancelled');
    expect(state.aborted).toBe(true);
    expect(state.disposed).toBe(true);
  });
});
