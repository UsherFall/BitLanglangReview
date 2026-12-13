import { createHash, randomUUID } from 'node:crypto';
import {
  createAgentSession,
  createExtensionRuntime,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
  type ResourceLoader,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import Type from 'typebox';
import { Value } from 'typebox/value';
import type { MarketDataSource } from '../domain/scan-scope';
import {
  isValidVisualAnalysisBars,
  VISUAL_ANALYSIS_MAX_BARS,
  VISUAL_ANALYSIS_MIN_BARS,
  VISUAL_ANALYSIS_TIMEFRAMES,
  type VisualAnalysisTimeframe,
  type VisualMarketAnalysisResult,
  type VisualMarketRegime,
  type VisualTimeframeResult,
} from '../domain/visual-analysis';
import type { RenderedVisualChart } from './visual-chart-renderer';

export const VISUAL_AGENT_PROMPT_VERSION = 'visual-market-analysis-v2-speed-zh';
export const VISUAL_AGENT_TOOL_NAMES = ['get_kline_chart', 'save_market_analysis'] as const;
export const VISUAL_AGENT_DEFAULT_TIMEOUT_MS = 300_000;
export const VISUAL_AGENT_MAX_CHART_CALLS = 8;
export const VISUAL_AGENT_MAX_VIEWS = 6;

export const VISUAL_AGENT_SYSTEM_PROMPT = `You are a single-instrument visual market analysis agent.
Analyze only candlestick PNG images returned by get_kline_chart. Never claim to have seen an image that was not returned.
The host binds source, native instrument, and analysis anchor. Choose only timeframe and any integer bars from 1 to 500; bars is not a preset menu.
First request one chart for each of 1D, 4H, 1H, and 15m, in that order, unless existing evidence already makes a chart unnecessary. After every chart, decide whether the evidence is sufficient. Once the four base timeframes have evidence, save immediately.
Each chart call must include a short question (1-240 trimmed characters) naming the visual question it answers. Write every chart question in Simplified Chinese (简体中文), not English. Request an additional view only for a specific unresolved visual ambiguity; do not mechanically zoom every timeframe. At most 6 distinct successful views and 8 chart calls are allowed. Every chart result reports the remaining budget; do not exhaust the budget or rely on a budget error before saving.
Use only bare-candlestick evidence visible in the images. Do not invent indicators, volume, news, future prices, or numerical confidence.
Finish by calling save_market_analysis exactly once with exactly one result for each of 1D, 4H, 1H, and 15m. Use a summary of at most 3 sentences and 1-2 sentences of evidence per timeframe. Write the summary and every per-timeframe evidence value in Simplified Chinese (简体中文), not English.
Every regime must be up, down, range, or unknown; keep these structured enum values in English and never translate them. An unobserved timeframe must be unknown, have no viewIds, and explain in Simplified Chinese that it was not observed or lacks information.
viewIds must come from successful chart results for this instrument and the same timeframe. A directional or range judgment must cite at least one such view.
After save_market_analysis succeeds, stop. Do not call any other tool.`;

const VisualTimeframeSchema = Type.Union([
  Type.Literal('1D'),
  Type.Literal('4H'),
  Type.Literal('1H'),
  Type.Literal('15m'),
]);

const VisualRegimeSchema = Type.Union([
  Type.Literal('up'),
  Type.Literal('down'),
  Type.Literal('range'),
  Type.Literal('unknown'),
]);

export const GET_KLINE_CHART_PARAMETERS = Type.Object({
  timeframe: VisualTimeframeSchema,
  // Resource rails only. Deliberately no enum/default/preset list.
  bars: Type.Integer({
    minimum: VISUAL_ANALYSIS_MIN_BARS,
    maximum: VISUAL_ANALYSIS_MAX_BARS,
  }),
  question: Type.String({ minLength: 1, maxLength: 240 }),
}, { additionalProperties: false });

export const SAVE_MARKET_ANALYSIS_PARAMETERS = Type.Object({
  summary: Type.String({ minLength: 1, maxLength: 1_200 }),
  timeframeResults: Type.Array(Type.Object({
    timeframe: VisualTimeframeSchema,
    regime: VisualRegimeSchema,
    evidence: Type.String({ minLength: 1, maxLength: 600 }),
    viewIds: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
      minItems: 0,
      maxItems: VISUAL_AGENT_MAX_VIEWS,
      uniqueItems: true,
    }),
  }, { additionalProperties: false }), {
    minItems: VISUAL_ANALYSIS_TIMEFRAMES.length,
    maxItems: VISUAL_ANALYSIS_TIMEFRAMES.length,
  }),
}, { additionalProperties: false });

export type VisualAgentModel = NonNullable<AgentSession['model']>;
export type VisualAgentThinkingLevel = AgentSession['thinkingLevel'];
export type VisualAgentUsage = Extract<AgentSessionEvent, { type: 'message_end' }>['message'] extends infer Message
  ? Message extends { role: 'assistant'; usage: infer Usage } ? Usage : never
  : never;

/** Minimal runtime seam used by tests; production supplies Pi's ModelRuntime. */
export type VisualModelRuntime = Pick<ModelRuntime, 'getModel' | 'getAvailable'>;

export type VisualAgentIdentity = {
  source: MarketDataSource;
  instrument: string;
  anchor: number;
  asset?: string;
};

export type VisualChartBudget = {
  maxViews: number;
  uniqueViewsUsed: number;
  remainingViews: number;
  maxChartCalls: number;
  chartCallsUsed: number;
  remainingChartCalls: number;
};

export type VisualAgentTiming = {
  totalMs: number;
  modelMs: number;
  toolMs: number;
  otherMs: number;
};

export type VisualAgentRunMetrics = {
  chartCalls: number;
  successfulChartCalls: number;
  budgetRejections: number;
  viewsUsed: number;
  saveCalls: number;
  peakChartConcurrency: 1;
};

export type VisualChartToolRequest = VisualAgentIdentity & {
  viewId: string;
  timeframe: VisualAnalysisTimeframe;
  bars: number;
  signal: AbortSignal;
};

export type PersistedVisualChart = {
  chart: RenderedVisualChart;
  /** A host-owned safe reference. The callback must persist the PNG before returning. */
  imageRef: string;
};

export type VisualAgentView = {
  viewId: string;
  imageRef: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  metadata: RenderedVisualChart['metadata'];
};

export type VisualAgentSavedAnalysis = {
  analysis: VisualMarketAnalysisResult;
  /** Derived from successful chart tool calls, never supplied by the model. */
  viewsUsed: string[];
};

export type VisualAgentToolEvent = {
  sequence: number;
  phase: 'start' | 'end';
  toolCallId: string;
  toolName: string;
  args?: unknown;
  details?: unknown;
  isError?: boolean;
  terminate?: boolean;
  durationMs?: number;
  contentTypes?: string[];
  text?: string;
  imageCount?: number;
  imageBytes?: number[];
};

export type VisualAgentAssistantMessage = {
  provider: string;
  model: string;
  responseModel?: string;
  text: string;
  textBlocks: string[];
  stopReason: string;
  errorMessage?: string;
  usage: VisualAgentUsage;
};

export type VisualAgentModelIdentity = {
  provider: string;
  modelId: string;
  responseModel?: string;
  api: string;
  input: string[];
  thinkingLevel: VisualAgentThinkingLevel;
  promptVersion: string;
};

export type VisualAgentRunStatus = 'completed' | 'failed' | 'cancelled' | 'timeout';
export type VisualAgentErrorCode =
  | 'model_config'
  | 'isolation_error'
  | 'agent_error'
  | 'missing_save'
  | 'cancelled'
  | 'timeout';

export type VisualAgentRunResult = {
  status: VisualAgentRunStatus;
  error?: { code: VisualAgentErrorCode; message: string };
  requestedModel: { provider?: string; modelId?: string };
  model?: VisualAgentModelIdentity;
  modelFallbackMessage?: string;
  promptVersion: string;
  systemPrompt: string;
  activeTools: string[];
  callableTools: string[];
  registeredTools: string[];
  sessionFile?: string;
  resources: {
    extensions: number;
    skills: number;
    prompts: number;
    themes: number;
    agentsFiles: number;
    appendSystemPrompts: number;
  };
  views: VisualAgentView[];
  toolEvents: VisualAgentToolEvent[];
  assistantMessages: VisualAgentAssistantMessage[];
  timing: VisualAgentTiming;
  metrics: VisualAgentRunMetrics;
  usage?: VisualAgentUsage;
  saved?: VisualAgentSavedAnalysis;
  endPayload?: unknown;
};

export type VisualAgentRunInput = VisualAgentIdentity & {
  /** Host persistence/render boundary. It must not return an unpersisted or empty image. */
  renderChart: (request: VisualChartToolRequest) => Promise<PersistedVisualChart>;
  /** True only when this exact bound window already has a durable view. */
  hasCachedChart?: (request: { timeframe: VisualAnalysisTimeframe; bars: number }) => boolean;
  /** Optional durable save boundary. In-memory validation still occurs when omitted. */
  saveAnalysis?: (saved: VisualAgentSavedAnalysis) => void | Promise<void>;
  /** Additional host-owned task instructions; never overrides the bound identity. */
  instructions?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type VisualAgentSession = Pick<
  AgentSession,
  | 'model'
  | 'routedModel'
  | 'thinkingLevel'
  | 'messages'
  | 'sessionFile'
  | 'systemPrompt'
  | 'prompt'
  | 'subscribe'
  | 'abort'
  | 'dispose'
  | 'getActiveToolNames'
  | 'getCallableToolNames'
  | 'getAllTools'
>;

export type VisualAgentSessionFactoryContext = {
  cwd: string;
  model: VisualAgentModel;
  modelRuntime: VisualModelRuntime;
  thinkingLevel: VisualAgentThinkingLevel;
  resourceLoader: ResourceLoader;
  sessionManager: SessionManager;
  settingsManager: SettingsManager;
  customTools: ToolDefinition[];
  tools: string[];
  noTools: 'all';
};

export type VisualAgentSessionFactory = (context: VisualAgentSessionFactoryContext) => Promise<{
  session: VisualAgentSession;
  modelFallbackMessage?: string;
}>;

export type PiVisualAgentRunnerOptions = {
  provider?: string;
  modelId?: string;
  thinkingLevel?: VisualAgentThinkingLevel;
  cwd?: string;
  modelRuntime?: VisualModelRuntime;
  sessionFactory?: VisualAgentSessionFactory;
};

class VisualAgentRunError extends Error {
  constructor(readonly code: VisualAgentErrorCode, message: string) {
    super(message);
    this.name = 'VisualAgentRunError';
  }
}

/** Creates the dedicated no-discovery loader. No user/project resources are read. */
export function createVisualAgentResourceLoader(): ResourceLoader {
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => VISUAL_AGENT_SYSTEM_PROMPT,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => undefined,
    reload: async () => undefined,
  };
}

function defaultVisualAgentSessionFactory(): VisualAgentSessionFactory {
  return async (context) => createAgentSession({
    cwd: context.cwd,
    model: context.model,
    // The default factory is always paired with a real ModelRuntime. Custom test
    // runtimes must inject their own sessionFactory and never reach this cast.
    modelRuntime: context.modelRuntime as ModelRuntime,
    thinkingLevel: context.thinkingLevel,
    resourceLoader: context.resourceLoader,
    sessionManager: context.sessionManager,
    settingsManager: context.settingsManager,
    customTools: context.customTools,
    tools: context.tools,
    noTools: context.noTools,
  });
}

export function visualAgentModelEnvironment(env: NodeJS.ProcessEnv = process.env): {
  provider?: string;
  modelId?: string;
  thinkingLevel?: VisualAgentThinkingLevel;
} {
  const thinking = env.VISUAL_ANALYSIS_THINKING_LEVEL ?? env.PI_REASONING_LEVEL;
  return {
    provider: env.VISUAL_ANALYSIS_PROVIDER ?? env.PI_PROVIDER,
    modelId: env.VISUAL_ANALYSIS_MODEL ?? env.PI_MODEL,
    thinkingLevel: isThinkingLevel(thinking) ? thinking : undefined,
  };
}

function isThinkingLevel(value: unknown): value is VisualAgentThinkingLevel {
  return ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(String(value));
}

async function resolveVisualModel(
  runtime: VisualModelRuntime,
  provider: string | undefined,
  modelId: string | undefined,
): Promise<VisualAgentModel> {
  if (!provider || !modelId) {
    throw new VisualAgentRunError(
      'model_config',
      'Set VISUAL_ANALYSIS_PROVIDER and VISUAL_ANALYSIS_MODEL (or explicit PI_PROVIDER and PI_MODEL) before running visual analysis',
    );
  }
  const model = runtime.getModel(provider, modelId);
  if (!model) throw new VisualAgentRunError('model_config', `Configured visual model is not registered: ${provider}/${modelId}`);
  if (!model.input.includes('image')) {
    throw new VisualAgentRunError('model_config', `Configured model does not declare image input: ${provider}/${modelId}`);
  }
  const available = await runtime.getAvailable(provider);
  if (!available.some((candidate) => candidate.id === modelId)) {
    throw new VisualAgentRunError(
      'model_config',
      `Configured visual model has no usable Pi authentication: ${provider}/${modelId}`,
    );
  }
  return model;
}

type ChartToolErrorCode = 'invalid_arguments' | 'chart_call_budget' | 'view_budget' | 'cancelled' | 'render_failed';
type ToolErrorDetails = { ok: false; error: string; code: string; budget?: VisualChartBudget };
type ChartToolSuccessDetails = { ok: true; view: VisualAgentView; budget: VisualChartBudget };
type SaveToolSuccessDetails = VisualAgentSavedAnalysis & { ok: true; saved: true; terminate: true };

function toolError(message: string, code = 'tool_error', budget?: VisualChartBudget): {
  content: [{ type: 'text'; text: string }];
  details: ToolErrorDetails;
  isError: true;
} {
  const safeMessage = redactSensitiveText(message, 4_000);
  const details: ToolErrorDetails = { ok: false, error: safeMessage, code, ...(budget ? { budget } : {}) };
  return {
    content: [{ type: 'text', text: budget ? JSON.stringify({ error: safeMessage, code, budget }) : safeMessage }],
    details,
    isError: true,
  };
}

function createChartTool(
  identity: VisualAgentIdentity,
  renderChart: VisualAgentRunInput['renderChart'],
  views: Map<string, VisualAgentView>,
  lifecycleSignal: AbortSignal,
  limits: { maxCalls: number; maxViews: number },
  hasCachedChart: VisualAgentRunInput['hasCachedChart'],
) {
  let calls = 0;
  const budget = (): VisualChartBudget => ({
    maxViews: limits.maxViews,
    uniqueViewsUsed: views.size,
    remainingViews: Math.max(0, limits.maxViews - views.size),
    maxChartCalls: limits.maxCalls,
    chartCallsUsed: calls,
    remainingChartCalls: Math.max(0, limits.maxCalls - calls),
  });
  return defineTool<typeof GET_KLINE_CHART_PARAMETERS, ToolErrorDetails | ChartToolSuccessDetails>({
    name: 'get_kline_chart',
    label: 'Get K-line chart',
    description: 'Render and persist one bound-instrument bare-candlestick window. Choose any integer bars from 1 to 500 and give a short visual question. Returns the actual PNG and remaining view/call budget.',
    parameters: GET_KLINE_CHART_PARAMETERS,
    executionMode: 'sequential',
    execute: async (_toolCallId, params, signal) => {
      calls += 1;
      if (!Value.Check(GET_KLINE_CHART_PARAMETERS, params) || !isValidVisualAnalysisBars(params.bars)
        || params.question !== params.question.trim()) {
        return toolError(
          'Invalid chart arguments: timeframe must be 1D/4H/1H/15m, bars an integer from 1 to 500, and question a trimmed string of 1-240 characters',
          'invalid_arguments',
          budget(),
        );
      }
      if (calls > limits.maxCalls) {
        return toolError(`Chart call limit ${limits.maxCalls} reached; call save_market_analysis now with unknown for unobserved timeframes`, 'chart_call_budget', budget());
      }
      if (views.size >= limits.maxViews) {
        const repeatedObservedWindow = [...views.values()].some((view) => (
          view.metadata.timeframe === params.timeframe && view.metadata.requestedBars === params.bars
        ));
        const durableCachedWindow = hasCachedChart?.({ timeframe: params.timeframe, bars: params.bars }) === true;
        // A durable PNG left by a cancelled render is not model-observed evidence.
        // Only a repeat of a window already returned to this Session may bypass
        // the distinct-view rejection at the cap.
        if (!repeatedObservedWindow || !durableCachedWindow) {
          return toolError(`View limit ${limits.maxViews} reached; call save_market_analysis now with the views already returned`, 'view_budget', budget());
        }
      }
      if (signal?.aborted || lifecycleSignal.aborted) return toolError('Chart request was cancelled', 'cancelled', budget());

      try {
        const viewId = randomUUID();
        const persisted = await renderChart({
          ...identity,
          viewId,
          timeframe: params.timeframe,
          bars: params.bars,
          signal: lifecycleSignal,
        });
        if (signal?.aborted || lifecycleSignal.aborted) return toolError('Chart request was cancelled', 'cancelled', budget());
        const view = validatePersistedChart(persisted, identity, params.timeframe, params.bars);
        const existing = views.get(view.viewId);
        if (existing) {
          // A host cache returns the original durable id, not the candidate id
          // generated for this repeated tool call. Bytes and identity must match.
          if (existing.sha256 !== view.sha256 || existing.imageRef !== view.imageRef || JSON.stringify(existing.metadata) !== JSON.stringify(view.metadata)) {
            throw new Error(`Renderer returned inconsistent bytes or metadata for cached viewId: ${view.viewId}`);
          }
        } else {
          if (views.size >= limits.maxViews) throw new Error(`View limit ${limits.maxViews} reached`);
          views.set(view.viewId, view);
        }

        const modelMetadata = {
          viewId: view.viewId,
          source: view.metadata.source,
          instrument: view.metadata.instrument,
          timeframe: view.metadata.timeframe,
          requestedBars: view.metadata.requestedBars,
          actualBars: view.metadata.actualBars,
          analysisAnchor: view.metadata.analysisAnchor,
          firstTimestamp: view.metadata.firstTimestamp,
          lastTimestamp: view.metadata.lastTimestamp,
          warning: view.metadata.warning,
          sha256: view.sha256,
          width: view.width,
          height: view.height,
          budget: budget(),
        };
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify(modelMetadata) },
            { type: 'image' as const, data: persisted.chart.png.toString('base64'), mimeType: 'image/png' },
          ],
          details: { ok: true, view, budget: budget() } satisfies ChartToolSuccessDetails,
        };
      } catch (error) {
        const candidateCode = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        const code: ChartToolErrorCode = signal?.aborted || lifecycleSignal.aborted
          ? 'cancelled'
          : candidateCode === 'chart_call_budget' || candidateCode === 'view_budget'
            ? candidateCode
            : 'render_failed';
        return toolError(`get_kline_chart failed: ${safeVisualAgentError(error)}`, code, budget());
      }
    },
  });
}

function validatePersistedChart(
  persisted: PersistedVisualChart,
  identity: VisualAgentIdentity,
  timeframe: VisualAnalysisTimeframe,
  bars: number,
): VisualAgentView {
  if (!persisted.imageRef || persisted.imageRef !== persisted.imageRef.trim()) {
    throw new Error('Renderer returned no safe image reference');
  }
  const { chart } = persisted;
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!Buffer.isBuffer(chart.png) || chart.png.length < 33 || !chart.png.subarray(0, 8).equals(pngSignature)) {
    throw new Error('Renderer returned an empty or non-PNG payload');
  }
  const sha256 = createHash('sha256').update(chart.png).digest('hex');
  if (chart.sha256 !== sha256) throw new Error('Renderer PNG hash does not match its bytes');
  if (chart.width <= 0 || chart.height <= 0) throw new Error('Renderer returned invalid image dimensions');
  const metadata = chart.metadata;
  if (
    metadata.source !== identity.source
    || metadata.instrument !== identity.instrument
    || metadata.analysisAnchor !== identity.anchor
    || metadata.timeframe !== timeframe
    || metadata.requestedBars !== bars
    || metadata.actualBars <= 0
    || metadata.actualBars > bars
  ) {
    throw new Error('Renderer metadata escaped the bound chart request');
  }
  return {
    viewId: metadata.viewId,
    imageRef: persisted.imageRef,
    sha256,
    bytes: chart.png.length,
    width: chart.width,
    height: chart.height,
    metadata: { ...metadata },
  };
}

function createSaveTool(
  views: Map<string, VisualAgentView>,
  saveAnalysis: VisualAgentRunInput['saveAnalysis'],
  lifecycleSignal: AbortSignal,
  onSaved: (saved: VisualAgentSavedAnalysis, details: SaveToolSuccessDetails) => void,
) {
  let saved = false;
  return defineTool<typeof SAVE_MARKET_ANALYSIS_PARAMETERS, ToolErrorDetails | SaveToolSuccessDetails>({
    name: 'save_market_analysis',
    label: 'Save market analysis',
    description: 'Validate and save the final four-timeframe visual analysis, then terminate the agent run.',
    parameters: SAVE_MARKET_ANALYSIS_PARAMETERS,
    executionMode: 'sequential',
    execute: async (_toolCallId, params, signal) => {
      if (saved) return { ...toolError('Market analysis was already saved'), terminate: true };
      if (!Value.Check(SAVE_MARKET_ANALYSIS_PARAMETERS, params)) {
        return toolError('Invalid analysis payload: exactly four unique timeframe results, valid regimes, evidence, and viewIds are required');
      }
      if (signal?.aborted || lifecycleSignal.aborted) return toolError('Save request was cancelled');
      const validationError = validateAnalysisOwnership(params, views);
      if (validationError) return toolError(validationError);

      const analysis: VisualMarketAnalysisResult = {
        summary: params.summary,
        timeframeResults: params.timeframeResults.map((result) => ({
          timeframe: result.timeframe,
          regime: result.regime,
          evidence: result.evidence,
          viewIds: [...result.viewIds],
        })),
      };
      const savedAnalysis: VisualAgentSavedAnalysis = {
        analysis,
        viewsUsed: [...views.keys()],
      };
      try {
        await saveAnalysis?.(savedAnalysis);
      } catch (error) {
        return toolError(`Saving market analysis failed: ${safeVisualAgentError(error)}`);
      }
      if (signal?.aborted || lifecycleSignal.aborted) return toolError('Save request was cancelled before completion');
      saved = true;
      const details: SaveToolSuccessDetails = {
        ok: true,
        saved: true,
        terminate: true,
        ...savedAnalysis,
      };
      onSaved(savedAnalysis, details);
      return {
        content: [{ type: 'text' as const, text: 'Market analysis saved. Terminate now.' }],
        details,
        terminate: true,
      };
    },
  });
}

function validateAnalysisOwnership(
  analysis: VisualMarketAnalysisResult,
  views: ReadonlyMap<string, VisualAgentView>,
): string | undefined {
  if (!analysis.summary.trim()) return 'Analysis summary must not be blank';
  const seen = new Set<VisualAnalysisTimeframe>();
  for (const result of analysis.timeframeResults) {
    if (seen.has(result.timeframe)) return `Duplicate timeframe result: ${result.timeframe}`;
    seen.add(result.timeframe);
    if (!result.evidence.trim()) return `Evidence must not be blank for ${result.timeframe}`;

    for (const viewId of result.viewIds) {
      const view = views.get(viewId);
      if (!view) return `viewId ${viewId} does not belong to this instrument session`;
      if (view.metadata.timeframe !== result.timeframe) {
        return `viewId ${viewId} belongs to ${view.metadata.timeframe}, not ${result.timeframe}`;
      }
    }

    const observed = [...views.values()].filter((view) => view.metadata.timeframe === result.timeframe);
    if (observed.length === 0) {
      if (result.regime !== 'unknown') return `Unobserved timeframe ${result.timeframe} must be unknown`;
      if (result.viewIds.length !== 0) return `Unobserved timeframe ${result.timeframe} cannot cite viewIds`;
      if (!/(?:unobserv|not observed|no (?:chart|view|image)|without (?:a )?(?:chart|view|image)|insufficient|未观察|无图|信息不足)/i.test(result.evidence)) {
        return `Unobserved timeframe ${result.timeframe} must explain missing observation or insufficient information`;
      }
    }
    if (result.regime !== 'unknown' && result.viewIds.length === 0) {
      return `${result.timeframe} ${result.regime} judgment must cite at least one observed viewId`;
    }
  }
  for (const timeframe of VISUAL_ANALYSIS_TIMEFRAMES) {
    if (!seen.has(timeframe)) return `Missing timeframe result: ${timeframe}`;
  }
  return undefined;
}

export function createVisualAgentTools(
  identity: VisualAgentIdentity,
  renderChart: VisualAgentRunInput['renderChart'],
  saveAnalysis: VisualAgentRunInput['saveAnalysis'],
  lifecycleSignal: AbortSignal,
  onSaved: (saved: VisualAgentSavedAnalysis, details: unknown) => void = () => undefined,
  limits = { maxCalls: VISUAL_AGENT_MAX_CHART_CALLS, maxViews: VISUAL_AGENT_MAX_VIEWS },
  hasCachedChart?: VisualAgentRunInput['hasCachedChart'],
): { tools: ToolDefinition[]; views: Map<string, VisualAgentView> } {
  if (!identity.instrument.trim() || !Number.isFinite(identity.anchor) || identity.anchor <= 0) {
    throw new VisualAgentRunError('agent_error', 'A native instrument and positive finite analysis anchor are required');
  }
  const views = new Map<string, VisualAgentView>();
  const tools = [
    createChartTool(identity, renderChart, views, lifecycleSignal, limits, hasCachedChart),
    createSaveTool(views, saveAnalysis, lifecycleSignal, onSaved),
  ];
  return { tools, views };
}

export class PiVisualAgentRunner {
  private readonly provider?: string;
  private readonly modelId?: string;
  private readonly thinkingLevel: VisualAgentThinkingLevel;
  private readonly cwd: string;
  private readonly modelRuntime?: VisualModelRuntime;
  private readonly sessionFactory: VisualAgentSessionFactory;

  constructor(options: PiVisualAgentRunnerOptions = {}) {
    const environment = visualAgentModelEnvironment();
    this.provider = options.provider ?? environment.provider;
    this.modelId = options.modelId ?? environment.modelId;
    this.thinkingLevel = options.thinkingLevel ?? environment.thinkingLevel ?? 'medium';
    this.cwd = options.cwd ?? process.cwd();
    this.modelRuntime = options.modelRuntime;
    this.sessionFactory = options.sessionFactory ?? defaultVisualAgentSessionFactory();
  }

  /** Check explicit image-capable model/auth configuration without starting a session. */
  async preflight(): Promise<VisualAgentModelIdentity> {
    const modelRuntime = this.modelRuntime ?? await ModelRuntime.create({ refreshOnCreate: false });
    const model = await resolveVisualModel(modelRuntime, this.provider, this.modelId);
    return {
      provider: model.provider,
      modelId: model.id,
      api: model.api,
      input: [...model.input],
      thinkingLevel: this.thinkingLevel,
      promptVersion: VISUAL_AGENT_PROMPT_VERSION,
    };
  }

  async run(input: VisualAgentRunInput): Promise<VisualAgentRunResult> {
    const runStartedAt = performance.now();
    const timeoutMs = input.timeoutMs ?? VISUAL_AGENT_DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new VisualAgentRunError('agent_error', 'Visual agent timeout must be a positive finite number');
    }
    const lifecycle = new AbortController();
    let abortKind: 'cancelled' | 'timeout' | undefined;
    const abortFromCaller = () => {
      abortKind ??= 'cancelled';
      lifecycle.abort();
    };
    if (input.signal?.aborted) abortFromCaller();
    input.signal?.addEventListener('abort', abortFromCaller, { once: true });
    const timeout = setTimeout(() => {
      abortKind ??= 'timeout';
      lifecycle.abort();
    }, timeoutMs);

    const toolEvents: VisualAgentToolEvent[] = [];
    const assistantMessages: VisualAgentAssistantMessage[] = [];
    const seenAssistantMessages = new Set<object>();
    let modelMs = 0;
    let toolMs = 0;
    let assistantStartedAt: number | undefined;
    let saved: VisualAgentSavedAnalysis | undefined;
    let endPayload: unknown;
    let activeTools: string[] = [];
    let callableTools: string[] = [];
    let registeredTools: string[] = [];
    let modelIdentity: VisualAgentModelIdentity | undefined;
    let modelFallbackMessage: string | undefined;
    let sessionFile: string | undefined;
    let systemPrompt = VISUAL_AGENT_SYSTEM_PROMPT;
    let status: VisualAgentRunStatus = 'failed';
    let runError: VisualAgentRunResult['error'];
    let session: VisualAgentSession | undefined;
    let unsubscribe: (() => void) | undefined;
    let promptPromise: Promise<void> | undefined;
    let abortPromise: Promise<void> | undefined;
    const resourceLoader = createVisualAgentResourceLoader();
    const resources = visualResourceCounts(resourceLoader);
    const { tools, views } = createVisualAgentTools(
      input,
      input.renderChart,
      input.saveAnalysis,
      lifecycle.signal,
      (savedAnalysis, details) => {
        saved = savedAnalysis;
        endPayload = details;
      },
      { maxCalls: VISUAL_AGENT_MAX_CHART_CALLS, maxViews: VISUAL_AGENT_MAX_VIEWS },
      input.hasCachedChart,
    );

    const collectAssistant = (message: AgentSession['messages'][number]) => {
      if (message.role !== 'assistant' || seenAssistantMessages.has(message)) return;
      seenAssistantMessages.add(message);
      const textBlocks = message.content
        .filter((block) => block.type === 'text')
        .map((block) => redactSensitiveText(block.text));
      assistantMessages.push({
        provider: message.provider,
        model: message.model,
        responseModel: message.responseModel,
        text: textBlocks.join(''),
        textBlocks,
        stopReason: message.stopReason,
        errorMessage: message.errorMessage ? redactSensitiveText(message.errorMessage, 4_000) : undefined,
        usage: cloneJson(message.usage),
      });
      if (modelIdentity) {
        modelIdentity = {
          ...modelIdentity,
          provider: message.provider,
          modelId: message.model,
          responseModel: message.responseModel,
        };
      }
    };

    try {
      const modelRuntime = this.modelRuntime ?? await ModelRuntime.create({ refreshOnCreate: false });
      const model = await resolveVisualModel(modelRuntime, this.provider, this.modelId);
      modelIdentity = {
        provider: model.provider,
        modelId: model.id,
        api: model.api,
        input: [...model.input],
        thinkingLevel: this.thinkingLevel,
        promptVersion: VISUAL_AGENT_PROMPT_VERSION,
      };
      throwIfVisualAborted(abortKind);

      const created = await this.sessionFactory({
        cwd: this.cwd,
        model,
        modelRuntime,
        thinkingLevel: this.thinkingLevel,
        resourceLoader,
        sessionManager: SessionManager.inMemory(this.cwd),
        settingsManager: SettingsManager.inMemory({
          cacheWarming: 'off',
          compaction: { enabled: false },
          retry: { enabled: false },
          enableSkillCommands: false,
        }),
        customTools: tools,
        tools: [...VISUAL_AGENT_TOOL_NAMES],
        noTools: 'all',
      });
      session = created.session;
      modelFallbackMessage = created.modelFallbackMessage
        ? redactSensitiveText(created.modelFallbackMessage, 2_000)
        : undefined;
      activeTools = session.getActiveToolNames();
      callableTools = session.getCallableToolNames();
      registeredTools = session.getAllTools().map((tool) => tool.name);
      sessionFile = session.sessionFile;
      systemPrompt = session.systemPrompt;
      modelIdentity = {
        ...modelIdentity,
        thinkingLevel: session.thinkingLevel,
      };
      assertVisualSessionIsolation({ activeTools, callableTools, registeredTools, sessionFile, resources });
      throwIfVisualAborted(abortKind);

      unsubscribe = session.subscribe((event) => {
        if (event.type === 'message_start' && event.message.role === 'assistant') {
          assistantStartedAt = performance.now();
        }
        if (event.type === 'message_end') {
          if (event.message.role === 'assistant' && assistantStartedAt !== undefined) {
            modelMs += Math.max(0, performance.now() - assistantStartedAt);
            assistantStartedAt = undefined;
          }
          collectAssistant(event.message);
        }
        if (event.type === 'tool_execution_start') {
          toolEvents.push({
            sequence: toolEvents.length + 1,
            phase: 'start',
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            args: safeEvidenceValue(event.args),
          });
        }
        if (event.type === 'tool_execution_end') {
          const result = event.result;
          if (Number.isFinite(event.durationMs)) toolMs += Math.max(0, event.durationMs ?? 0);
          const content = Array.isArray(result?.content) ? result.content : [];
          const images = content.filter((block: { type?: string }) => block?.type === 'image');
          toolEvents.push({
            sequence: toolEvents.length + 1,
            phase: 'end',
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            details: safeEvidenceValue(result?.details),
            isError: event.isError,
            terminate: result?.terminate === true,
            durationMs: event.durationMs,
            contentTypes: content.map((block: { type?: string }) => String(block?.type ?? 'unknown')),
            text: content
              .filter((block: { type?: string }) => block?.type === 'text')
              .map((block: { text?: string }) => redactSensitiveText(String(block.text ?? '')))
              .join('\n'),
            imageCount: images.length,
            imageBytes: images.map((block: { data?: string }) => {
              try {
                return Buffer.from(String(block.data ?? ''), 'base64').byteLength;
              } catch {
                return 0;
              }
            }),
          });
        }
      });

      const abortRace = new Promise<never>((_resolve, reject) => {
        const rejectAbort = () => reject(new VisualAgentRunError(
          abortKind ?? 'cancelled',
          abortKind === 'timeout' ? `Visual agent timed out after ${timeoutMs}ms` : 'Visual agent was cancelled',
        ));
        if (lifecycle.signal.aborted) rejectAbort();
        else lifecycle.signal.addEventListener('abort', rejectAbort, { once: true });
      });
      const requestAbort = () => {
        if (!abortPromise && session) abortPromise = session.abort();
      };
      lifecycle.signal.addEventListener('abort', requestAbort, { once: true });
      promptPromise = session.prompt(buildVisualAgentPrompt(input), {
        expandPromptTemplates: false,
        source: 'rpc',
      });
      await Promise.race([promptPromise, abortRace]);
      throwIfVisualAborted(abortKind);
      for (const message of session.messages) collectAssistant(message);
      if (!saved) {
        throw new VisualAgentRunError(
          'missing_save',
          'Agent ended without a successful save_market_analysis call; free text is not a valid analysis result',
        );
      }
      status = 'completed';
    } catch (error) {
      if (session) for (const message of session.messages) collectAssistant(message);
      status = abortKind ?? 'failed';
      const code = error instanceof VisualAgentRunError
        ? error.code
        : abortKind ?? 'agent_error';
      runError = { code, message: safeVisualAgentError(error) };
    } finally {
      if (lifecycle.signal.aborted && session) {
        try {
          abortPromise ??= session.abort();
          await abortPromise;
        } catch {
          // Disposal below is the final cleanup boundary; preserve the original outcome.
        }
      }
      if (promptPromise) await Promise.allSettled([promptPromise]);
      if (assistantStartedAt !== undefined) {
        modelMs += Math.max(0, performance.now() - assistantStartedAt);
        assistantStartedAt = undefined;
      }
      unsubscribe?.();
      if (session) await session.dispose();
      clearTimeout(timeout);
      input.signal?.removeEventListener('abort', abortFromCaller);
    }

    const lastAssistant = assistantMessages[assistantMessages.length - 1];
    if (modelIdentity && lastAssistant) {
      modelIdentity = {
        ...modelIdentity,
        provider: lastAssistant.provider,
        modelId: lastAssistant.model,
        responseModel: lastAssistant.responseModel,
      };
    }
    const totalMs = Math.max(0, performance.now() - runStartedAt);
    const timing: VisualAgentTiming = {
      totalMs,
      modelMs,
      toolMs,
      otherMs: Math.max(0, totalMs - modelMs - toolMs),
    };
    const chartStarts = toolEvents.filter((event) => event.phase === 'start' && event.toolName === 'get_kline_chart');
    const chartEnds = toolEvents.filter((event) => event.phase === 'end' && event.toolName === 'get_kline_chart');
    const metrics: VisualAgentRunMetrics = {
      chartCalls: chartStarts.length,
      successfulChartCalls: chartEnds.filter((event) => !event.isError).length,
      budgetRejections: chartEnds.filter((event) => {
        const details = event.details as { code?: unknown } | undefined;
        return details?.code === 'chart_call_budget' || details?.code === 'view_budget';
      }).length,
      viewsUsed: views.size,
      saveCalls: toolEvents.filter((event) => event.phase === 'start' && event.toolName === 'save_market_analysis').length,
      peakChartConcurrency: 1,
    };
    return {
      status,
      error: runError,
      requestedModel: { provider: this.provider, modelId: this.modelId },
      model: modelIdentity,
      modelFallbackMessage,
      promptVersion: VISUAL_AGENT_PROMPT_VERSION,
      systemPrompt,
      activeTools: [...activeTools],
      callableTools: [...callableTools],
      registeredTools: [...registeredTools],
      sessionFile,
      resources,
      views: [...views.values()].map((view) => ({ ...view, metadata: { ...view.metadata } })),
      toolEvents,
      assistantMessages,
      timing,
      metrics,
      usage: aggregateVisualUsage(assistantMessages),
      saved,
      endPayload: safeEvidenceValue(endPayload),
    };
  }
}

function assertVisualSessionIsolation(input: {
  activeTools: string[];
  callableTools: string[];
  registeredTools: string[];
  sessionFile?: string;
  resources: ReturnType<typeof visualResourceCounts>;
}): void {
  const expected = [...VISUAL_AGENT_TOOL_NAMES].sort();
  for (const [label, names] of Object.entries({
    active: input.activeTools,
    callable: input.callableTools,
    registered: input.registeredTools,
  })) {
    if ([...names].sort().join(',') !== expected.join(',')) {
      throw new VisualAgentRunError('isolation_error', `Visual agent ${label} tool whitelist violation: ${names.join(', ') || '(none)'}`);
    }
  }
  if (input.sessionFile !== undefined) {
    throw new VisualAgentRunError('isolation_error', 'Visual agent must use an in-memory session');
  }
  if (Object.values(input.resources).some((count) => count !== 0)) {
    throw new VisualAgentRunError('isolation_error', 'Visual agent discovered unexpected extensions, skills, prompts, themes, or context files');
  }
}

function visualResourceCounts(loader: ResourceLoader): VisualAgentRunResult['resources'] {
  return {
    extensions: loader.getExtensions().extensions.length,
    skills: loader.getSkills().skills.length,
    prompts: loader.getPrompts().prompts.length,
    themes: loader.getThemes().themes.length,
    agentsFiles: loader.getAgentsFiles().agentsFiles.length,
    appendSystemPrompts: loader.getAppendSystemPrompt().length,
  };
}

function throwIfVisualAborted(kind: 'cancelled' | 'timeout' | undefined): void {
  if (kind) throw new VisualAgentRunError(kind, kind === 'timeout' ? 'Visual agent timed out' : 'Visual agent was cancelled');
}

export function buildVisualAgentPrompt(input: VisualAgentIdentity & { instructions?: string }): string {
  return [
    'Analyze this single instrument now.',
    `Source: ${input.source}`,
    `Native instrument: ${input.instrument}`,
    `Logical asset: ${input.asset ?? 'not specified'}`,
    `Analysis anchor (epoch ms): ${input.anchor}`,
    `Analysis anchor (ISO): ${new Date(input.anchor).toISOString()}`,
    'Use get_kline_chart for visual evidence and finish with save_market_analysis. Do not treat metadata alone as visual evidence.',
    input.instructions?.trim() ? `Additional host instructions:\n${input.instructions.trim()}` : undefined,
  ].filter((line): line is string => Boolean(line)).join('\n');
}

function aggregateVisualUsage(messages: readonly VisualAgentAssistantMessage[]): VisualAgentUsage | undefined {
  if (messages.length === 0) return undefined;
  const total = cloneJson(messages[0].usage);
  for (const message of messages.slice(1)) {
    const usage = message.usage;
    total.input += usage.input;
    total.output += usage.output;
    total.cacheRead += usage.cacheRead;
    total.cacheWrite += usage.cacheWrite;
    total.totalTokens += usage.totalTokens;
    if (total.cacheWrite1h !== undefined || usage.cacheWrite1h !== undefined) {
      total.cacheWrite1h = (total.cacheWrite1h ?? 0) + (usage.cacheWrite1h ?? 0);
    }
    if (total.reasoning !== undefined || usage.reasoning !== undefined) {
      total.reasoning = (total.reasoning ?? 0) + (usage.reasoning ?? 0);
    }
    if (total.imageOutput !== undefined || usage.imageOutput !== undefined) {
      total.imageOutput = (total.imageOutput ?? 0) + (usage.imageOutput ?? 0);
    }
    total.cost.input += usage.cost.input;
    total.cost.output += usage.cost.output;
    total.cost.cacheRead += usage.cost.cacheRead;
    total.cost.cacheWrite += usage.cost.cacheWrite;
    total.cost.total += usage.cost.total;
    total.cost.totalFromProvider = total.cost.totalFromProvider === true && usage.cost.totalFromProvider === true;
  }
  return total;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Keep credentials out of host results, logs, and research evidence. */
export function redactSensitiveText(value: string, maxLength = 100_000): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/([?&](?:key|api[_-]?key|access[_-]?token|refresh[_-]?token|token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth|token|secret|password|authorization)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]')
    .slice(0, maxLength);
}

export function safeVisualAgentError(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error), 4_000)
    // Filesystem locations are useful locally but must not become browser-facing
    // run/item errors. Controlled image references remain relative elsewhere.
    .replace(/\b[A-Za-z]:[\\/](?:[^\s<>"']+)/g, '[PATH]')
    .replace(/(^|\s)\\\\[^\s<>"']+/g, '$1[PATH]')
    .replace(/(?<![A-Za-z0-9:])\/(?:home|Users|tmp|var|root|opt|workspace|workspaces|private)(?:\/[^\s<>"']*)?/g, '[PATH]');
}

/** JSON-only, credential-redacting event/details snapshot; image base64 is never passed here. */
export function safeEvidenceValue(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return redactSensitiveText(value);
  if (typeof value === 'bigint') return String(value);
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (depth >= 10) return '[truncated]';
  if (Array.isArray(value)) return value.map((entry) => safeEvidenceValue(entry, depth + 1));
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (/(?:api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|secret|password|credential|headers?)/i.test(key)
        || /^(?:auth|token|auth[_-]?token|id[_-]?token|session[_-]?token|private[_-]?key)$/i.test(key)) {
        result[key] = '[REDACTED]';
      } else {
        result[key] = safeEvidenceValue(entry, depth + 1);
      }
    }
    return result;
  }
  return String(value);
}
