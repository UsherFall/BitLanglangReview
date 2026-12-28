# Visual Analysis Runner And Concurrent Run Service

## 1. Scope / Trigger

Use this contract when changing `src/server/pi-visual-agent.ts`, `src/server/visual-analysis-service.ts`, the visual-analysis progress snapshot, `tools/visual-analysis-performance-replay.ts`, or the browser's current-run pointer (`src/ui/visual-analysis-run-pointer.ts` + the `App.tsx` / `VisualAnalysisPanel` wiring).

The feature runs one isolated Pi Session per instrument, returns real bare-candlestick PNGs through two whitelisted tools, and saves four-timeframe structured results. A single active run may process **up to 5 items concurrently**; this is not a multi-run queue and does not authorize semantic accuracy claims.

## 2. Signatures

```ts
export const VISUAL_AGENT_PROMPT_VERSION = 'visual-market-analysis-v2-speed-zh';
export const VISUAL_AGENT_MAX_VIEWS = 6;
export const VISUAL_AGENT_MAX_CHART_CALLS = 8;
export const VISUAL_AGENT_DEFAULT_TIMEOUT_MS = 300_000;
export const VISUAL_ANALYSIS_ITEM_CONCURRENCY: 5 = 5;
export const VISUAL_ANALYSIS_RUN_TIMEOUT_MS = 30 * 60_000;

get_kline_chart({
  timeframe: '1D' | '4H' | '1H' | '15m';
  bars: number;       // integer 1–500; deliberately no enum
  question: string;   // trimmed, 1–240 chars; audit only
}): {
  // text metadata + one PNG ImageContent on success
  budget: {
    maxViews: number;
    uniqueViewsUsed: number;
    remainingViews: number;
    maxChartCalls: number;
    chartCallsUsed: number;
    remainingChartCalls: number;
  };
};

save_market_analysis({
  summary: string; // 1–1200 chars
  timeframeResults: Array<{
    timeframe: '1D' | '4H' | '1H' | '15m';
    regime: 'up' | 'down' | 'range' | 'unknown';
    evidence: string; // 1–600 chars
    viewIds: string[];
  }>;               // exactly four, one per timeframe
});

type VisualAgentTiming = {
  totalMs: number;
  modelMs: number; // assistant message_start → message_end
  toolMs: number;  // sum of SDK tool_execution_end.durationMs
  otherMs: number;
};

type VisualAnalysisProgress = {
  // existing counters and legacy first-running projection remain
  currentItemId?: string;
  currentInstrument?: string;
  activeItems: Array<{ itemId: string; instrument: string | null }>;
  itemConcurrencyLimit: 5;
};

// src/ui/visual-analysis-run-pointer.ts — browser localStorage only
export const VISUAL_ANALYSIS_RUN_ID_KEY = 'visual-analysis-run-id';
export function loadStoredVisualAnalysisRunId(): string | null;
export function storeVisualAnalysisRunId(runId: string | null): void; // null clears the key
```

The pointer value is stored as `JSON.stringify(runId)` (i.e. a JSON-quoted string) and loaded with `JSON.parse`; a missing/malformed/non-string/blank value loads as `null`.

Performance replay uses explicit env keys; none is a production API parameter:

- `VISUAL_ANALYSIS_REPLAY_SOURCE_DB` — required, opened `readonly + fileMustExist`.
- `VISUAL_ANALYSIS_REPLAY_SOURCE_RUN_ID` — required frozen source run.
- `VISUAL_ANALYSIS_REPLAY_OUTPUT_DIR` — required empty isolated output directory.
- `VISUAL_ANALYSIS_REPLAY_SOURCE_IMAGE_ROOT` — optional source PNG root override.
- `VISUAL_ANALYSIS_PROVIDER / MODEL / THINKING_LEVEL` — explicit real-model selection.

## 3. Contracts

### Runner and prompt resources

- Each item has an in-memory Session, no discovered extensions/skills/prompts/themes/AGENTS/append-system content, and exactly `get_kline_chart` + `save_market_analysis`. Do not enable Skill or project-context discovery for this fixed pipeline: Skill loading adds routing/read turns and AGENTS content is only static prompt context, not an execution mechanism.
- The system prompt supplies soft convergence: one base view per timeframe, save when sufficient, and only request extra views for a named visual ambiguity. Code, not the prompt, enforces bars, budgets, cancellation, schema, and ownership.
- `visual-market-analysis-v2-speed-zh` explicitly requires Simplified Chinese for every chart `question`, the saved `summary`, and every per-timeframe `evidence`; `regime` remains `up | down | range | unknown`. Production saving has no language hard-rejection loop; the real smoke adds post-run Han-character gates.
- Every chart result, including validation/render/cancel/budget errors, returns the same budget shape and a stable error code. Calls increment at tool entry; cached repeats still count calls but not new unique views.
- At the view cap, only a window already returned in this Session and still durable may be re-read. A merely persisted but unseen cached view is still a new view and must be rejected.
- `question` is recorded in tool evidence but never forwarded as source/instrument/anchor or renderer identity.
- Saving is the only successful exit. Unobserved timeframes are `unknown` with no viewIds; non-unknown regimes cite a same-timeframe view returned in this Session. `viewsUsed` is derived from successful image results, never model-reported counts.
- Timing/metrics are persisted in the item's `agent_session` event. Concurrent `modelMs` values are summed across items for reports and therefore may exceed run wall-clock. Pi `usage.cost` remains an estimate unless `totalFromProvider=true`.

### Five-worker lifecycle

`VisualAnalysisRunService` owns a stable pending-item queue and starts `min(5, queue.length)` workers. A synchronous queue-index increment prevents duplicate claims; all workers are awaited with `Promise.allSettled` before run finalization.

Each item owns its controller, timeout, view budget, Runner evidence Promise, and abort-detached CandleReader/Renderer operations. `assertActive` checks both run ownership and the item's controller identity. Run cancellation/timeout aborts every item controller; item timeout aborts only that item.

The finalization order is mandatory:

```text
all Runners end or abort
→ all detached read/render operations settle
→ all item evidence persists
→ all workers settle
→ pending items and run status/usage/peak are finalized
→ run_finished persists
→ Renderer disposes
→ active-run slot releases
```

The shared Renderer needs no second browser pool: five workers are the only render sources, so at most five independent Pages exist. `ensureStarted` still shares one Browser/Vite startup Promise and each Page/ticket is independent. Better-sqlite3 statements serialize in the process; view keys and evidence always include runId/itemId.

`baselineMappings` is a tool-only injection seam. Production defaults to `visualBaselineMappings(source)`; the four-item performance replay injects an empty list to avoid paid baseline items. It is not accepted from HTTP input.

### Public snapshot and UI

Keep `currentItemId/currentInstrument` as a legacy first-running projection. `activeItems` lists every running item and `itemConcurrencyLimit` is always 5. `run_started/item_started/item_finished/run_finished` record the limit, active count where applicable, and actual peak. Do not fabricate a live peak for terminal snapshots.

The panel displays all active instruments and `N / 上限 5`; existing sequential polling, stale-response guards, cancellation recovery, cards, and original-image dialog remain unchanged.

### Browser run-id pointer and reload recovery (12/28)

- **Only the pointer is browser state.** Runs, items, views, PNGs and events stay in SQLite; the browser persists just the id of the run currently being viewed in `localStorage['visual-analysis-run-id']`. App's `visualAnalysisRunId` is lazily initialized from `loadStoredVisualAnalysisRunId()`, and `startVisualAnalysis` writes the new id with `storeVisualAnalysisRunId(response.runId)` only after `createVisualAnalysisRun` succeeds. Creating a new run overwrites the pointer; a failed create writes nothing.
- **Reload re-opens the same run.** With a stored id, App renders `VisualAnalysisPanel runId=…`, which polls the existing `GET /api/visual-analysis/run?id=…`: a running run keeps polling and can be cancelled; a terminal run shows its result. Reload recovery never POSTs `/api/visual-analysis/runs` and never reconstructs/auto-restarts a run. Leaving and re-entering 选品 keeps the id and does not cancel the background run.
- **`active` is derived, not persisted.** App's `visualAnalysisActive` starts `true` when a stored run id must be verified on mount (so the AI entry cannot POST a duplicate create before the first poll lands), and `false` otherwise. It is changed by (a) a successful create response's `isVisualAnalysisRunActive(run.status)`, (b) the panel's `onActiveChange` callback fed by polling, and (c) the 404 missing-run cleanup (`false`). A restored run is treated as active while verification is pending; a terminal restored run becomes inactive at the first poll.
- **A 404 run is terminal and clears the pointer.** `fetchVisualAnalysisRun` / `cancelVisualAnalysisRun` throw `VisualAnalysisApiError` carrying the HTTP status. `useVisualAnalysisRun` treats a 404 as missing: it stops scheduling polls (no 1 Hz loop), calls `onActiveChange(false)`, and calls `onMissingRun`. App's `onMissingRun` clears `visualAnalysisRunId`, removes `localStorage['visual-analysis-run-id']`, and unlocks the AI entry. A transient non-404 poll error still sets `pollError` and retries; the panel stays and the entry remains in its prior active state. The run is never auto-created or cleared solely by a network error.
- **Storage safety.** Read/write/remove are each wrapped in try/catch and guard `typeof window`; unavailable storage, bad JSON or blank values yield `null` and never break analysis. `storeVisualAnalysisRunId(null)` removes the key and is called by the 404 cleanup.
- **Not included:** no AI run history list, no run-id server endpoint, no auto-rerun, and no merging visual results into the heat snapshot.

## 4. Validation & Error Matrix

| Condition | Required result |
| --- | --- |
| bars is non-integer, `<1`, `>500`, or non-finite | chart argument error; never reach CandleReader/Renderer |
| `question` blank or >240 chars | chart argument error |
| Ninth chart call or seventh unseen view | budget error with current budget; no PNG; save with existing evidence/unknown |
| Cached but previously unseen view requested at cap | `view_budget`; it must not bypass the cap merely because it exists on disk |
| Source/instrument/anchor escapes bound identity | reject before rendering/saving |
| Renderer fails | `render_failed` and no empty PNG |
| Abort interrupts rendering | `cancelled`, not `render_failed`; wait for the underlying operation before dispose |
| One item fails or times out | mark only that item failed; other workers continue |
| Run cancel/timeout | abort all active items, cancel unstarted items, preserve completed evidence |
| Runner ends without successful save | item failure; free text is not a structured success |
| Second active run | existing Service + DB single-active guard returns conflict |
| Replay source/output is unsafe | readonly source failure or non-empty output error; never fall back to live exchange data |
| No stored run id / corrupt JSON / blank value | loads as `null`; no panel; nothing is cleared or created |
| Stored id of a running run | the AI entry is disabled while the restored run is being verified; first poll keeps it active; no duplicate POST |
| Stored id of a terminal run | panel shows the terminal result; first poll callback sets active false; no new run, no polling loop |
| Stored id no longer exists (404) | `onMissingRun` clears `runId` and the localStorage key; polling stops; `active` becomes false; the AI entry is usable again; no auto-created run |
| Non-404 poll error | poll error shown; 1 Hz retry continues; pointer is not cleared; a restored run remains active while retrying |
| localStorage unavailable | read yields `null`, writes are ignored, analysis still works in the current tab (no pointer recovery) |

## 5. Good/Base/Bad Cases

- **Good**: six pending items start five independent Sessions; releasing one slot starts item six. Every item saves its own PNG/viewIds/usage, and run finalization waits for every operation.
- **Base**: a four-item replay has a real peak of 4, not 5; a unit test with at least five runnable items proves the hard cap of 5.
- **Bad**: five items share one Session, one global current-item controller, or one `views` Map; cancellation finalizes the run while a detached render still writes a PNG; a hidden cached view bypasses budget; or a terminal UI reports only one running instrument.

Performance acceptance is descriptive, not a statistical guarantee. The approved four-item baseline is 617.912s serial wall-clock and 165.968s item median. Current v2 evidence and its limits are recorded in the task's `research/performance-results.md`; direction accuracy was intentionally not evaluated.

## 6. Tests Required

- `tests/pi-visual-agent.test.ts`: arbitrary bars without enum, question validation, success/error budgets, cached-repeat semantics, unseen-cache rejection at cap, cancel classification, timing/metrics, view ownership, unknown, short save schema.
- `tests/visual-analysis-service.test.ts`: real overlap with peak exactly 5, item six waits, per-item isolation/failure/timeout, run cancel/timeout/shutdown, detached read/render settlement before `run_finished`/dispose, late evidence before finalization, default baseline behavior.
- `tests/visual-analysis-routes.test.ts`, `tests/visual-analysis-panel.test.tsx`, `tests/app-visual-analysis.test.tsx`: additive progress fields, all active instruments, legacy polling/cancel/image flows; a 404 invokes `onMissingRun`, sets active false and stops polling.
- `tests/app-visual-analysis.test.tsx`: a successful create writes `localStorage['visual-analysis-run-id']` as `JSON.stringify(runId)`; switching modules does not cancel the run and returning resumes viewing it; a terminal poll re-enables the AI entry.
- `tests/app-scan-persistence.test.tsx`: with the pointer present, entering 选品 restores the background run via `GET /api/visual-analysis/run?id=…` only — no `POST /api/visual-analysis/runs` and no `/api/scan?` request; while the first poll is pending the AI entry is disabled; a stored 404 clears the pointer and unlocks the entry.
- `tests/visual-analysis-performance-replay.test.ts`: readonly corpus, identical frozen inputs, no network fallback, timing/cost/peak report fields, and inclusive 310s/110s performance gates.
- Real changes to this path require real Service + Pi + Chromium evidence; mocks cannot prove actual image input, model overlap, or structured model save. Keep semantic accuracy evaluation separate from flow/performance evidence.

> **Dev-server gotcha:** Vite can serve newly edited frontend modules while an old backend composition root and its route handlers remain loaded. After changing scan/run/server contracts, restart the intended port and verify the ACTUAL `/api/scan?method=heat` response contains `source`, numeric `anchor` and string `scannedAt`, and that `GET /api/scan/snapshots` answers `{ snapshots }` (and saves after a successful scan) before testing run creation or reload recovery. Do not infer the live backend version from the contents of a served TypeScript source file alone.

## 7. Wrong vs Correct

#### Wrong

```ts
// Abort only rejects the caller; the Page keeps rendering after run disposal.
await raceWithAbort(renderer.render(input), itemController.signal);
await Promise.race([runnerPromise, abortPromise]);
await renderer.dispose();
```

#### Correct

```ts
// Track the underlying operation and let the worker finish all evidence/cleanup
// before run_finished and Renderer disposal.
const render = trackOperation(renderer.render(input)); // per-item pending-operation Set
const chart = await raceWithAbort(render, itemController.signal);
// catch/finally records outcome, then awaits detached operations + agent evidence;
// only after all workers settle does the service finalize and dispose.
```

#### Wrong

```ts
const current = items.find((item) => item.status === 'running');
// Hides every other concurrent item and gives cancellation only one controller.
```

#### Correct

```ts
const running = items.filter((item) => item.status === 'running');
// Public progress exposes all of them; ActiveExecution owns one controller per item.
progress.activeItems = running.map((item) => ({ itemId: item.id, instrument: item.instrument }));
progress.itemConcurrencyLimit = VISUAL_ANALYSIS_ITEM_CONCURRENCY;
```
