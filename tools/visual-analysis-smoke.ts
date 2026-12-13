import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { timeframeMs, type Candlestick } from '../src/domain/candlestick';
import {
  VISUAL_ANALYSIS_TIMEFRAMES,
  type VisualAnalysisTimeframe,
  type VisualChartRenderInput,
} from '../src/domain/visual-analysis';
import {
  PiVisualAgentRunner,
  safeEvidenceValue,
  safeVisualAgentError,
  visualAgentModelEnvironment,
  VISUAL_AGENT_TOOL_NAMES,
  type VisualAgentRunResult,
  type VisualAgentView,
  type VisualChartToolRequest,
} from '../src/server/pi-visual-agent';
import { VisualChartRenderer, visualPngDimensions } from '../src/server/visual-chart-renderer';

// Explicit evidence root for reproducible smoke runs; the default belongs to this task and is gitignored.
const RESEARCH_DIR = path.resolve(process.env.VISUAL_ANALYSIS_EVIDENCE_DIR
  ?? '.trellis/tasks/12-12-visual-agent-efficiency-tuning/research/out/smoke');
const OUTPUT_ROOT = RESEARCH_DIR;
const EVIDENCE_PATH = path.join(RESEARCH_DIR, 'latest-smoke-evidence.json');
const ANCHOR = Date.UTC(2026, 5, 15, 12, 5);
const LEGACY_PRESET_BARS = new Set([20, 30, 50, 60, 90, 100, 120, 150, 180, 200, 240, 300, 360, 500]);
const SMOKE_INSTRUCTIONS = `This is a real vision protocol spike. Autonomously request at least two different (timeframe, bars) windows before saving.
Choose arbitrary integer bar sizes, not legacy preset sizes 20, 30, 50, 60, 90, 100, 120, 150, 180, 200, 240, 300, 360, or 500.
Inspect the actual returned PNGs and cite their returned viewIds in the matching timeframe results. Use unknown for every timeframe you do not observe.
Write every chart question, the summary, and every timeframe evidence in Simplified Chinese; keep regime values as up/down/range/unknown.`;

function deterministicBtcFixture(request: VisualChartToolRequest): VisualChartRenderInput {
  const step = timeframeMs(request.timeframe);
  const latestOpen = Math.floor(request.anchor / step) * step - step;
  const timeframeScale: Record<VisualAnalysisTimeframe, number> = {
    '1D': 900,
    '4H': 240,
    '1H': 80,
    '15m': 24,
  };
  const scale = timeframeScale[request.timeframe];
  const candles: Candlestick[] = [];
  let previousClose = 96_000;
  for (let index = 0; index < request.bars; index += 1) {
    const centered = index - (request.bars - 1) / 2;
    const wave = Math.sin(index / 4.7) * scale * 1.8 + Math.cos(index / 11.3) * scale * 0.7;
    const center = 96_000 + centered * scale * 0.16 + wave;
    const open = index === 0 ? center - scale * 0.22 : previousClose;
    const close = center + Math.sin(index / 2.9) * scale * 0.28;
    const wick = scale * (0.45 + (index % 5) * 0.04);
    const candle: Candlestick = {
      instrument: request.instrument,
      timeframe: request.timeframe,
      timestamp: latestOpen - (request.bars - 1 - index) * step,
      open,
      high: Math.max(open, close) + wick,
      low: Math.min(open, close) - wick * 0.9,
      close,
      // Present in the fixture to prove the dedicated bare-Candlestick page ignores it.
      volume: 1_000 + index * 17,
    };
    candles.push(candle);
    previousClose = close;
  }
  return {
    viewId: request.viewId,
    source: request.source,
    instrument: request.instrument,
    timeframe: request.timeframe,
    requestedBars: request.bars,
    analysisAnchor: request.anchor,
    candles,
  };
}

function relativeResearchPath(filePath: string): string {
  return path.relative(RESEARCH_DIR, filePath).split(path.sep).join('/');
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.writeFile(filePath, `${JSON.stringify(safeEvidenceValue(value), null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

function containsHanCharacter(value: unknown): value is string {
  return typeof value === 'string' && /\p{Script=Han}/u.test(value);
}

function successfulNonPresetWindows(result: VisualAgentRunResult): Array<{ timeframe: string; bars: number }> {
  const unique = new Map<string, { timeframe: string; bars: number }>();
  for (const view of result.views) {
    if (LEGACY_PRESET_BARS.has(view.metadata.requestedBars)) continue;
    const window = { timeframe: view.metadata.timeframe, bars: view.metadata.requestedBars };
    unique.set(`${window.timeframe}:${window.bars}`, window);
  }
  return [...unique.values()];
}

async function auditPersistedViews(views: readonly VisualAgentView[]): Promise<Array<VisualAgentView & { verified: boolean }>> {
  const audited = [];
  for (const view of views) {
    const pngPath = path.resolve(RESEARCH_DIR, view.imageRef);
    const png = await fs.readFile(pngPath);
    const dimensions = visualPngDimensions(png);
    const verified = createHash('sha256').update(png).digest('hex') === view.sha256
      && png.length === view.bytes
      && dimensions.width === view.width
      && dimensions.height === view.height;
    audited.push({ ...view, verified });
  }
  return audited;
}

async function main(): Promise<void> {
  const smokeId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const outputDir = path.join(OUTPUT_ROOT, smokeId);
  await fs.mkdir(outputDir, { recursive: true });
  const renderer = new VisualChartRenderer({ timeoutMs: 45_000 });
  const environment = visualAgentModelEnvironment();
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const persistedViews: VisualAgentView[] = [];
  let result: VisualAgentRunResult | undefined;
  let failure: { code: string; message: string } | undefined;
  let savedPayloadRef: string | undefined;
  let gates: Record<string, boolean> = {};

  try {
    const runner = new PiVisualAgentRunner();
    result = await runner.run({
      source: 'binance',
      instrument: 'BTCUSDT',
      asset: 'bitcoin',
      anchor: ANCHOR,
      instructions: SMOKE_INSTRUCTIONS,
      renderChart: async (request) => {
        if (request.signal.aborted) throw new Error('Smoke chart render was cancelled');
        const chart = await renderer.render(deterministicBtcFixture(request));
        if (request.signal.aborted) throw new Error('Smoke chart render was cancelled before persistence');
        const pngPath = path.join(outputDir, `${request.viewId}.png`);
        const metadataPath = path.join(outputDir, `${request.viewId}.json`);
        // Persistence is complete before the PNG ImageContent can reach the model.
        await fs.writeFile(pngPath, chart.png, { mode: 0o600 });
        const imageRef = relativeResearchPath(pngPath);
        const view: VisualAgentView = {
          viewId: request.viewId,
          imageRef,
          sha256: chart.sha256,
          bytes: chart.png.length,
          width: chart.width,
          height: chart.height,
          metadata: chart.metadata,
        };
        await writeJson(metadataPath, view);
        persistedViews.push(view);
        return { chart, imageRef };
      },
      saveAnalysis: async (saved) => {
        const savePath = path.join(outputDir, 'analysis.json');
        await writeJson(savePath, saved);
        savedPayloadRef = relativeResearchPath(savePath);
      },
    });

    const windows = successfulNonPresetWindows(result);
    const chartStarts = result.toolEvents.filter((event) => event.phase === 'start' && event.toolName === 'get_kline_chart');
    const chartEnds = result.toolEvents.filter((event) => event.phase === 'end' && event.toolName === 'get_kline_chart' && !event.isError);
    const saveEnds = result.toolEvents.filter((event) => event.phase === 'end' && event.toolName === 'save_market_analysis' && !event.isError);
    const auditedViews = await auditPersistedViews(result.views);
    gates = {
      runnerCompleted: result.status === 'completed',
      imageInputDeclared: result.model?.input.includes('image') === true,
      exactToolWhitelist: [result.activeTools, result.callableTools, result.registeredTools].every((tools) => (
        [...tools].sort().join(',') === [...VISUAL_AGENT_TOOL_NAMES].sort().join(',')
      )),
      inMemorySession: result.sessionFile === undefined,
      noDiscoveredResources: Object.values(result.resources).every((count) => count === 0),
      atLeastTwoDistinctNonPresetWindows: windows.length >= 2,
      successfulChartsContainTextAndPng: chartEnds.length >= 2 && chartEnds.every((event) => (
        event.contentTypes?.includes('text') === true
        && event.contentTypes.includes('image') === true
        && event.imageCount === 1
        && (event.imageBytes?.[0] ?? 0) > 0
      )),
      dynamicBudgetVisible: chartEnds.length >= 2 && chartEnds.every((event) => {
        try {
          const text = JSON.parse(event.text ?? '{}') as { budget?: { remainingViews?: number; remainingChartCalls?: number } };
          return typeof text.budget?.remainingViews === 'number' && typeof text.budget.remainingChartCalls === 'number';
        } catch {
          return false;
        }
      }),
      timingAndMetricsCaptured: result.timing.totalMs >= 0 && result.metrics.chartCalls === chartEnds.length,
      shortStructuredOutput: (result.saved?.analysis.summary.length ?? Number.POSITIVE_INFINITY) <= 1_200
        && (result.saved?.analysis.timeframeResults.every((timeframe) => timeframe.evidence.length <= 600) ?? false),
      // Post-run smoke evidence only: production save remains schema/ownership based, never a language retry loop.
      chineseSummary: containsHanCharacter(result.saved?.analysis.summary),
      chineseEvidence: result.saved?.analysis.timeframeResults.length === VISUAL_ANALYSIS_TIMEFRAMES.length
        && result.saved.analysis.timeframeResults.every((timeframe) => containsHanCharacter(timeframe.evidence)),
      chineseChartQuestions: chartStarts.length >= 2 && chartStarts.every((event) => (
        containsHanCharacter((event.args as { question?: unknown } | undefined)?.question)
      )),
      originalPngsVerified: auditedViews.length >= 2 && auditedViews.every((view) => view.verified),
      structuredSaveTerminated: saveEnds.length === 1 && saveEnds[0].terminate === true && result.endPayload !== undefined,
      fourTimeframesSaved: result.saved?.analysis.timeframeResults.length === VISUAL_ANALYSIS_TIMEFRAMES.length,
      modelCitedObservedViews: result.saved?.analysis.timeframeResults.some((timeframe) => (
        timeframe.viewIds.length > 0 && timeframe.evidence.trim().length >= 20
      )) === true,
      usageCaptured: (result.assistantMessages.length > 0 && result.usage !== undefined),
    };
    const failedGates = Object.entries(gates).filter(([, passed]) => !passed).map(([name]) => name);
    if (failedGates.length > 0) {
      failure = { code: 'smoke_gate', message: `Real smoke gate failed: ${failedGates.join(', ')}` };
    }
    // Replace the unverified view snapshots with disk/hash/dimension-audited evidence.
    result = { ...result, views: auditedViews };
  } catch (error) {
    failure = { code: 'smoke_exception', message: safeVisualAgentError(error) };
  } finally {
    try {
      await renderer.dispose();
    } catch (error) {
      failure ??= { code: 'renderer_dispose', message: safeVisualAgentError(error) };
    }
  }

  const evidence = {
    schemaVersion: 1,
    smokeId,
    status: !failure && result?.status === 'completed' ? 'completed' : 'failed',
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedMs,
    fixture: {
      source: 'binance',
      instrument: 'BTCUSDT',
      asset: 'bitcoin',
      analysisAnchor: ANCHOR,
      analysisAnchorIso: new Date(ANCHOR).toISOString(),
      deterministic: true,
      renderer: 'real Playwright Chromium through VisualChartRenderer',
    },
    requestedModel: {
      provider: environment.provider,
      modelId: environment.modelId,
      thinkingLevel: environment.thinkingLevel ?? 'medium',
    },
    actualModel: result?.model,
    promptVersion: result?.promptVersion,
    systemPrompt: result?.systemPrompt,
    isolation: result ? {
      activeTools: result.activeTools,
      callableTools: result.callableTools,
      registeredTools: result.registeredTools,
      sessionFile: result.sessionFile,
      resources: result.resources,
    } : undefined,
    instructions: SMOKE_INSTRUCTIONS,
    runnerStatus: result?.status,
    runnerError: result?.error,
    failure,
    gates,
    views: result?.views ?? persistedViews,
    toolEvents: result?.toolEvents ?? [],
    assistantMessages: result?.assistantMessages ?? [],
    endPayload: result?.endPayload,
    savedAnalysis: result?.saved,
    timing: result?.timing,
    metrics: result?.metrics,
    savedPayloadRef,
    usage: result?.usage,
    modelFallbackMessage: result?.modelFallbackMessage,
    securityPolicy: 'No authentication values, request headers, auth.json, models.json, or provider credentials are included.',
  };
  await writeJson(EVIDENCE_PATH, evidence);

  const modelLabel = result?.model ? `${result.model.provider}/${result.model.modelId}` : 'not started';
  if (evidence.status === 'completed') {
    console.log(`Visual smoke passed with ${modelLabel}: ${result?.views.length ?? 0} PNG views, ${result?.toolEvents.length ?? 0} tool events.`);
    console.log(`Usage: ${JSON.stringify(result?.usage)}`);
    console.log(`Safe evidence: ${path.relative(process.cwd(), EVIDENCE_PATH)}`);
  } else {
    console.error(`Visual smoke failed with ${modelLabel}: ${failure?.message ?? result?.error?.message ?? 'unknown failure'}`);
    console.error(`Safe failure evidence: ${path.relative(process.cwd(), EVIDENCE_PATH)}`);
    process.exitCode = 1;
  }
}

await main();
