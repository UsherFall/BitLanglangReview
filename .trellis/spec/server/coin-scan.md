# Instrument Scan (选品)

> **12/30 update — 选品只剩热度一条路径.** The old **主升浪候选** (`method=shrink`) and **标线监控** (`method=watch`) methods are deleted end to end: panel entries, shrink params, `/api/scan` branches, `CoinScanService.scanShrink` / `scanWatch`, `src/domain/coin-scan.ts`, `src/domain/level-alert.ts`, `CoinScanResults`, `src/ui/coin-scan-rows.ts`, their snapshot data and their tests. `method=shrink|watch` now falls into the existing `400 Unsupported scan method`. Do not reintroduce any coarse-screen / 距线 / 标线监控 contract from older task archives into current docs or code. The **box-braces** API (`method=box`) is kept unchanged, still with no panel entry.
>
> **品种切换 is a preference only (12/30).** The 加密/股票 toggle stays in the panel, is saved with and restored from the heat snapshot, but does **not** change the heat pool: heat still scans the selected source's whole scannable, currently-open universe (Top80 temperature + Top120 activity). Real per-scope pool filtering is the next task. The panel help says so honestly.

## 1. Scope / Trigger

Apply this contract when changing the 选品 endpoint/service, the heat scan path, the box-braces API, scan snapshots, or the panel/workspace.

- **The only panel method is 热度 (`heat`).** It returns the Market Temperature reading plus the Top120 activity worklist (see `market-heat.md` for the pool, algorithm and payload). `HeatScanResults` renders it; the panel has no method `<select>`, only static 「方法 热度」.
- **`box` (箱体蓄力)** is a route/service/domain method served as `/api/scan?method=box`, with **no panel entry** and **no snapshot**. Its algorithm lives in `src/domain/box-brace.ts`.
- **Two scopes exist as form values**: `crypto` (加密) and `equity` (股票). For heat both are accepted and the requested value is recorded in the snapshot envelope (and restored into the form); it is not a heat input and never filters the pool. For box `scope` still selects the universe (`scanScopeOf`).
- **Sources**: `binance` / `okx` / `bitget`; selected per request by `source` (absent/invalid → server startup source; `GET /api/scan/config` exposes it). `defaultScanParams(source, scope)` in `src/domain/scan-scope.ts` remains the source×scope default table (the box route reads its `minQuoteVolume24h` default).
- **Pool rules** (pool policy + session gating) apply to both heat and box; see `market-heat.md` and the notes below. `topN` / volume-floor selection / single-method cap are gone with the deleted methods.
- **Snapshots** keep only the latest successful **heat** result in SQLite (`scan_snapshots`), heat-only after migration; see §3.
- **Drawings**: the heat chart-review drawer draws on the `scan` board (`board="scan"` + `drawable`); trade review / replay draw on the `review` board. No scan measures drawn levels any more.
- **Leader coins** (`leaderCoins` / `LeaderCoinPanel`, `addLeaderCoin` / `removeLeaderCoin`, localStorage `leader-coins`) remain for trade review. The demoted list and its `scan-demoted` localStorage key are deleted with `CoinScanResults`.

## 2. Signatures

- Routes (`src/server/scan-routes.ts`): `GET /api/scan`, `GET /api/scan/config` → `{ source: MarketDataSource }`, `GET /api/scan/snapshots` → `{ snapshots: ScanSnapshots }`. Registration order is `config → snapshots → scan → market-heat` (connect matches by prefix).
- Snapshot types/guard (`src/domain/scan-snapshot.ts`):
  - `SCAN_SNAPSHOT_VERSION = 1`
  - `SCAN_SNAPSHOT_METHODS = ['heat']`; `ScanSnapshotMethod = 'heat'`
  - `ScanSnapshot = ScanSnapshotBase & { method: 'heat'; data: HeatScanPayload }`
  - `ScanSnapshots = Partial<Record<ScanSnapshotMethod, ScanSnapshot>>`; `ScanSnapshotsResponse = { snapshots: ScanSnapshots }`
  - `isScanSnapshot(value)`, `readScanSnapshots(value): { snapshots; malformed }`
- Snapshot store (`src/server/scan-snapshot-store.ts`): `ScanSnapshotStore.save(snapshot)`, `.list(): ScanSnapshots`, `.close()`; heat-only DDL and migration in `persistence-and-imports.md`.
- Heat/box services: `MarketHeatService.computeHeat({ anchor })` (heat); `CoinScanService.scanBoxBrace(params: BoxBraceScanParams): Promise<BoxBraceScanResponse>`. `CoinScanService` no longer has shrink/watch methods or a drawing store.
- Box domain: `detectBoxBrace(candles, params?): BoxBrace | null`, `defaultBoxBraceParams(overrides?)`, constants `SQUEEZE_*` (`src/domain/box-brace.ts`).
- Workspace/view (`src/ui/use-scan-workspace.ts`, `src/ui/scan-snapshot-view.ts`): `useScanWorkspace(active)` returns `{ ready, hydrationWarning, result, scope, source, anchorInput, scanning, error, warnings, changeScope, changeSource, setAnchorInput, scan }`; pure helpers `formFromSnapshot`, `hydrateScanWorkspace({ snapshots, configSource })`, `buildScanSnapshot(context, payload, savedAt)`, `collectScanWarnings`, `anchorScanLabel`, `snapshotContextLabel`, `toLocalDateTimeInput`, `localDateTimeLabel`, `SCAN_SCOPE_LABELS`, `SCAN_SOURCE_LABELS`, `SNAPSHOT_LOAD_WARNING`, `SNAPSHOT_PARTIAL_WARNING`.
- Panel (`src/ui/CoinScanPanel.tsx`): controlled props `{ scope, source, anchorInput, scanning, error, warnings, onScopeChange, onSourceChange, onAnchorInputChange, onScan }`. No `method`, `topN`, `minQuoteVolume24h` or shrink callbacks.
- App result area: `ready ? (result ? <HeatScanResults .../> : empty-state 「在左侧选择参数并点击「扫描」」) : restoring`. `HeatScanResults` also receives the snapshot label and capital-flow anchor; see `market-heat.md`.

## 3. Contracts

### 3.1 Request (`GET /api/scan` query params)

| Field | Type | Default | Constraint |
| --- | --- | --- | --- |
| `method` | string | — | `heat` or `box`; **anything else, including `shrink` and `watch`, → 400 `Unsupported scan method`** |
| `scope` | string | `crypto` | `crypto` \| `equity`; anything else (non-empty) → 400 `Invalid scan parameters` (validated before the method branch). For **heat both values are accepted** — recorded in the snapshot envelope only, never sent into the heat computation or pool. For **box** it selects the scanned universe. |
| `source` | string | server startup source (`.env` / `MARKET_DATA_SOURCE`, else `bitget`) | `binance` / `okx` / `bitget`; absent or anything else falls back to the startup source (never 400). Selects the ticker/candle/gate trio for this request. |
| `anchor` | number (optional) | now | epoch ms; absent / empty / non-numeric → live scan (bump cache refresh). Present and `<= 0` → 400. `anchorExplicit` is `true` iff the query carried a valid explicit anchor (an explicit anchor numerically equal to `now` is still explicit). |
| `topN` | number | — | **box only, legacy validation**: present and `< 1` → 400 `Invalid scan parameters`; box does not use it. The heat branch returns before this check, so heat never reads or validates `topN` (the UI no longer sends it). |
| `minQuoteVolume24h` | number | `defaultScanParams(source, scope).minQuoteVolume24h` | **box only**; heat never reads it. `< 0` → 400 `Invalid scan parameters`. |
| `minRun` / `maxRun` / `maxHeightRatio` | number | `detectBoxBrace` defaults (`5` / `30` / `0.65`) | **box only**. `minRun < 3`, `maxRun < 3`, `maxRun < minRun`, `maxHeightRatio <= 0` or `> 2` → 400 `Invalid scan parameters`. |

The heat contract has no `topN` or shrink params (`扫描数量` / `最低成交额`); the UI no longer sends them.

`scope` is **not** a universe switch for heat: the selected source's `MarketHeatService` computes the reading over the whole scannable, currently-open pool (Top80 temperature / Top120 activity), regardless of `scope`. Heat results are identical for `scope=crypto` and `scope=equity` at the same anchor/source.

### 3.2 Heat response

`heat` responds with **`HeatScanPayload`** = `MarketHeatResult & { source: MarketDataSource; anchor: number; scannedAt: string; snapshotWarning?: string }` (`src/domain/market-heat.ts`).

- The route resolves `anchor = explicit anchor ?? now()`, computes with the request-selected `source`, then adds `source`, the resolved `anchor`, a route-generated `scannedAt` (ISO), and — only when saving the snapshot fails — a transient `snapshotWarning`.
- `scope` is **not** part of the heat payload; it is only written to the saved snapshot envelope by the route. `HeatScanPayload` carries no `params`, no `topN`, no `minQuoteVolume24h`.
- Pool, tiers, stats, boards, activity worklist, null/`skipped`/`warnings` semantics, live-fetch anchor flooring, source wiring, `/api/market-heat` (bare result, unchanged, never snapshotted) are all in `market-heat.md`.
- `GET /api/market-heat` is a separate, bare `MarketHeatResult` (no `source` / `anchor` / `scannedAt` / `snapshotWarning`).

### 3.3 Box-braces response (`method=box`)

`BoxBraceScanResponse`: `{ rows: BoxBraceRow[]; params: BoxBraceScanParams & { scope; anchor }; scannedAt: string; scanned: number; warnings?; skippedInstruments?; failedInstruments?; metadataUnavailable? }`. A row is `{ instrument, lastPrice, change24h, quoteVolume24h, volumeRank, box: BoxBrace }`; rows are sorted by `box.squeeze` ascending, stable ties keeping pool (24h-volume) order. `params` echoes the effective params incl. resolved `scope` / `source` / `anchor`. `scanned` is the open-pool size the scan ran on.

- Route `box` branch validation and flow are unchanged: scope/source apply, `minQuoteVolume24h` low rail, policy + session gating, one paged 1D read per open instrument, failed fetch isolation, 418 aborts, 502 with readable message on top-level failure.
- For legacy compatibility the box branch still rejects `topN < 1` (`Invalid scan parameters`) although box does not use `topN`; the heat branch returns before that check.
- `box` **never writes a snapshot**, never returns `snapshotWarning`, and has no panel entry (`BoxScanResults` stays available but unmounted).

### 3.4 Snapshots (heat-only)

Every successful `method=heat` scan is saved before answering, and the page rehydrates from it on entering 选品. Restoring never calls `/api/scan`; only a user click produces a new request. `box` and failed/400/502 scans never write.

```ts
type ScanSnapshotBase = {
  version: 1;
  scope: ScanScope;          // request scope (a preference for heat): crypto | equity
  source: MarketDataSource;
  anchor: number;            // resolved anchor, epoch ms
  anchorExplicit: boolean;   // request carried a valid explicit anchor
  scannedAt: string;         // equals the response's scannedAt
  savedAt: string;           // when the server stored it
};
type ScanSnapshot = ScanSnapshotBase & { method: 'heat'; data: HeatScanPayload };
type ScanSnapshots = Partial<Record<'heat', ScanSnapshot>>;
```

- **What is saved**: `method: 'heat'`; `scope` = the request's resolved scope (validated `crypto`/`equity`; no longer hard-coded `'crypto'`); `source` / `anchor` = the route's resolved values; `anchorExplicit` from the request (never inferred from `anchor === now`); `scannedAt` from the route's generated payload; `savedAt` from the route's injectable `now`; `data` = the exact 200 payload (for heat: `source`, `anchor`, `scannedAt` included; `snapshotWarning` never stored).
- **Old heat snapshots (`scope='crypto'`) still pass the guard; new heat snapshots may carry `scope='equity'`.** `scope` is a saved preference: after reload the form restores it, but the restored heat result/pool is unchanged.
- **Save failure is visible, not silent**: if saving throws (SQLite error or guard rejects), the response stays `200` with the computed result plus transient `snapshotWarning` = `本次结果未能保存，刷新后可能只看到上次结果` (logged). The old row survives; `snapshotWarning` is never part of any snapshot. `warnings` (computation) and `snapshotWarning` (persistence) stay separate; UI lists `data.warnings` then `snapshotWarning`.
- **Reading**: `GET /api/scan/snapshots` is GET-only (other methods → 405, store not read); `200 { snapshots }` with at most `heat`; store read failure → 500 `{ error: 'Failed to load scan snapshots' }`. There are no write/delete endpoints.
- **Store skip rules**: a row is skipped (not an error, not deleted) if its column version ≠ current, JSON fails to parse, it fails `isScanSnapshot`, or its embedded method ≠ primary-key method. `list()` also skips any row whose `method !== 'heat'`. Other valid rows still return; the next successful heat scan overwrites.
- **Old shrink/watch data is ignored silently**: `readScanSnapshots` treats any key other than `'heat'` (e.g. legacy `shrink` / `watch`) as old data and drops it **without setting `malformed`** — no 「部分上次扫描结果无效，已忽略」 warning. Only a bad heat entry or bad envelope sets `malformed=true`. An old heat snapshot is still hydrated normally.
- **Guard (`isScanSnapshot`)**: validates the envelope (`version === 1`, `method === 'heat'`, valid `scope` / `source`, finite `anchor > 0`, boolean `anchorExplicit`, non-empty parseable `scannedAt` / `savedAt`, `data.scannedAt === snapshot.scannedAt`) and the heat payload shape the UI branches on: `tier` in the five market tiers, numeric `stats` fields, `skipped` record (`closedCount` / `noDataCount` numbers, `unmappedReviewInstrument` boolean), `topGainers` / `topLosers` row arrays, `reviewCoin` null or a row, `warnings` string array, `activityCandidates` row array when present, `activityPoolSize` finite when present, and `data.source` / `data.anchor` matching the envelope. Deep market values remain server-computed.
- **Store migration**: the constructor reads `sqlite_master`; if an existing `scan_snapshots` table still allows the three methods (`shrink`/`watch`/`heat`), it runs **one transaction**: create `scan_snapshots_next` with the heat-only CHECK, `insert ... select ... from scan_snapshots where method = 'heat'`, drop the old table, rename next → `scan_snapshots`. **Only heat rows survive; legacy shrink/watch rows are deleted by the migration**; heat rows are copied without JSON parsing; the migration is idempotent on an already heat-only table and throws (does not silently corrupt) on failure. New databases create the heat-only table directly. Full DDL in `persistence-and-imports.md`.
- **`buildScanSnapshot` (client)**: builds the same envelope from a successful response; `scope` comes from the request context captured at scan start (not re-read from the live form), `source` / `anchor` / `scannedAt` prefer the response echo with request/context fallback; `savedAt` is completion time; strips `snapshotWarning`; keeps `warnings` in `data`. `collectScanWarnings` returns `data.warnings` then `snapshotWarning`.
- **Result context comes from the snapshot, never the live form**: `anchorScanLabel` → 「锚点 YYYY-MM-DD HH:mm」 when `anchorExplicit` else 「扫描时点 YYYY-MM-DD HH:mm」; `snapshotContextLabel` → `扫描于 {scannedAt 本地时间} · {币安|OKX|Bitget} · {锚点|扫描时点 …}`. The old relative word 「当前」 is gone. The heat label does not prefix `scope` (scope is a preference, not part of the heat reading); source/scope/time context still comes from the displayed snapshot's own fields.
- **Not saved**: leader marks (localStorage `leader-coins`), expanded rows / 「显示更多」, heat activity sorting/filters, drawing state, heat-review queue/position, the selected AI run (own localStorage pointer `visual-analysis-run-id`), `reviewMode`, and un-scanned form edits. `scope` is persisted only through the snapshot of a successful scan.
- **Heat chart review (12/29)**: `HeatScanResults` accepts optional `onStartReview(queue)` / `onOpenReview(instrument, queue)` (plus legacy `onOpenChart`); transient browser-only overlay, no server scan/order/threshold/snapshot change, no verdict/progress/localStorage. Queue = full current `filteredRows.map(row => row.instrument)`, never the 20-row display cut. `HeatReviewDrawer` passes `candleSource = displayed snapshot.source`, keeps its own timeframe, `entryTime` fixed at entry, chart key `source + instrument`, stays on `drawable` / `board='scan'`, only position / copy / timeframe / 下一只 / close. Lifecycle and identity rules live in `frontend/state-management.md`.
- **资金面 + 市场温度 (12/29)**: App passes `capitalFlowAnchor = new Date(scanResult.anchor).toISOString()`; `CapitalFlowBadge` beside `MarketHeatView`; capital flow reads the displayed snapshot's anchor, never the live form or `Date.now()`. Independent context only; no composite score, threshold/order change or new snapshot field.

### 3.5 UI/workspace behavior

- Entering 选品 first hydrates: in parallel `GET /api/scan/snapshots` + `GET /api/scan/config` → `hydrateScanWorkspace`. With `snapshots.heat`: restore `scope`, `source`, `anchorInput` (only for `anchorExplicit`: `toLocalDateTimeInput(anchor)`; realtime → `''`), `result`, and the snapshot's `warnings`. Without one: `scope='crypto'`, `source` = config source when valid else `DEFAULT_MARKET_DATA_SOURCE`, `anchorInput=''`, `result=null`. Hydration never calls `/api/scan`; leaving and re-entering keeps in-memory state without re-reading; StrictMode replay re-runs hydration only when not applied.
- `changeScope(next)`: updates `scope` and clears `error` only — **does not clear `result` or `warnings`, does not close an open heat-review drawer, does not change the method, does not auto-scan**. The currently displayed result keeps its own snapshot context.
- `changeSource(next)`: updates `source` and clears `error` only; keeps the displayed result and snapshot (result context still comes from its own snapshot).
- `setAnchorInput(value)`: form only.
- `scan()`: validates anchor parse first (invalid → `error`, no request); sends `GET /api/scan?method=heat&scope=…&source=…[&anchor=<epoch ms>]`. Sets `scanning=true`, clears error/warnings, keeps the old result visible. On success builds the local snapshot with the scope/source captured at request start, strips `snapshotWarning`, sets `result`, `warnings = data.warnings` + `snapshotWarning`, `error=null`, `scanning=false`, `hydrationWarning=null` — only while the request token is current. Failure (or non-OK) sets `error` and `scanning=false` while keeping the old `result`/`warnings`. An in-flight scope/source change does not invalidate the response (token tracks request order only); unmounted responses are ignored.
- `scope='equity'` request is valid and returns the same heat reading; its snapshot records `scope='equity'` and restores that form preference on reload.
- Degradation: snapshot read failure / non-OK / bad envelope → empty snapshot map + `hydrationWarning`, `ready=true`, manual scan still works; a config failure falls back to the shared default source. `hydrationWarning` shows in the panel's warning list until a successful scan clears it, separate from result `warnings`.
- Panel: 品种 toggle (加密/股票) + 行情源 toggle (币安/OKX/Bitget) + static 方法 row 「热度」 + 扫描时间点 `datetime-local` + 扫描 button + warnings/error + heat help. No method `<select>`, no `扫描数量` / `最低成交额` inputs, no shrink/watch help. Help keeps the original heat description (`市场温度看整体（成交额 Top80），活跃榜帮你先看图（Top120）：按相对自身的成交额与波幅排序；近4h只提示加速/降温，不判断买卖点。`) and adds the honest scope note (`热度按当前行情源的全市场活跃榜扫描（只剔除休市品种，开市的美股/韩股也在内）；「加密/股票」切换目前只记录偏好，按品种筛选待后续任务。`).
- Result area: `HeatScanResults` only; no result → App empty state `在左侧选择参数并点击「扫描」`. Restoring shows 「正在恢复上次扫描…」 and no interactive form/result until `ready`.
- No `scan-active-method` localStorage read/write; a stale legacy key is harmless and ignored. No demoted list / `scan-demoted` / `toggleLeaderCoin` / `drawTarget` / `drawTimeframe` / `openLevelDrawer` / 选品 level drawer; `leaderCoins` and `LeaderCoinPanel` remain.

### 3.6 Box-braces algorithm (`detectBoxBrace`, `src/domain/box-brace.ts`)

The box-under-a-move shape (10/18), measured by **height** rather than volatility. On the series ending at the decision bar (look-ahead free), every window `[last-len+1 .. last]` with `SQUEEZE_MIN_RUN <= len <= SQUEEZE_MAX_RUN` qualifies when:

1. **Contained** — the decision bar's close is inside the window's `[low, high]` (not broken yet; fires BEFORE the breakout).
2. **Under a move** — the window's high does not exceed the high of the move it followed (`precedingMove`: the widest high-low travel over 10 / 20 / 40 bars before the window). A window poking above its own move is a new leg, not a pause.
3. **Squeezed** — `boxHeight <= maxHeightRatio × moveTravel`.

The reported box is the **longest** qualifying window (ties → tightest squeeze). Growth handling: a one-bar-longer window that widens by more than `SQUEEZE_BOUNDARY_GROWTH` counts as the same length, not a longer box. `BoxBrace` fields: `startIndex`, `endIndex`, `bars`, `boxLow`, `boxHigh`, `heightPct`, `squeeze`, `position`, `bottomInMove`, `moveLow`, `moveHigh`, `movePct`.

| Constant | Value | Meaning |
| --- | --- | --- |
| `SQUEEZE_MIN_RUN` | 5 | shortest box (bars) |
| `SQUEEZE_MAX_RUN` | 30 | longest box; a longer structure is judged by its last 30 bars |
| `SQUEEZE_MAX_HEIGHT_RATIO` | 0.65 | box height / move travel ceiling |
| `SQUEEZE_LOOKBACKS` | `[10, 20, 40]` | move lookbacks; the widest travel wins |
| `SQUEEZE_BOUNDARY_GROWTH` / `SQUEEZE_BOUNDARY_SPAN` | 10 / 1 | "same box, longer" tolerance |
| `SQUEEZE_GRACE_BARS` | 3 | no growth gate at or below this length |

**Wiring**: the service requests 1D bars with `limit = maxRun(30) + max lookback(40) + 10 = 80`, drops the still-forming bar by time, filters untraded bars (`isCandleInSession`), then calls `detectBoxBrace`. One paged 1D read per open-pool instrument (`allowPaging: true` for 90-bar venue caps); no second stage. **Measured volume (10/18, 427-instrument snapshot): median ≈ 244 instruments/day** — a description of the shape, not a shortlist; do not present the raw list as "the picks". `BoxScanResults` remains but has no panel entry (10/21 onward).

### 3.7 Pool / session semantics (heat and box)

- **Scan Pool Policy** (`isScannable`, `src/domain/scan-pool.ts`): crypto / indices / commodities / US equities / Korean equities are IN; HK equities, A-shares and pre-IPO are OUT (not a per-scan skip, simply outside the universe). Unknown class stays IN so a metadata outage cannot empty a scan.
- **Session Gating**: instruments whose underlying **Market Session** is closed at the anchor are dropped after the 24h quote-volume floor, so a closed **TradFi Instrument** never fires candle requests. Class comes from the ticker's optional `marketClass`; US window 04:00–20:00 ET; `COMMODITY` never gated. `isMarketOpen` is pure session math in `src/domain/market-session.ts`.
  - **heat**: closed tickers never enter the Top80/Top120 pool and are counted in `skipped.closedCount` (displayed as 「已跳过 N 个休市标的」); heat does not emit `skippedInstruments` / `failedInstruments` / `metadataUnavailable` — a failed member shows up as a missing/no-data row per `market-heat.md`.
  - **box**: closed tickers are echoed in `skippedInstruments`; a metadata outage sets `metadataUnavailable`.
- **Session-only Series** (box only): for a session-gated instrument, `isCandleInSession(marketClass, open, barMs)` keeps a candle only when part of its span falls inside a session window; ungated classes keep every candle. The span test (not "open time inside the window") is what keeps UTC-aligned Binance daily candles. Box requests one paged 1D read of `SQUEEZE_MAX_RUN + max(SQUEEZE_LOOKBACKS) + 10 = 80` bars for every open-pool instrument (`allowPaging: true`; the old fixed `SCAN_WINDOW`/`GATED_SCAN_WINDOW` constants are gone). **Heat does not use `isCandleInSession`**: its pool is session-gated, and its 15m/1D calculations follow `market-heat.md`.
- **Metadata degradation**: an absent ticker class is treated as crypto-like (IN the pool, ungated). `box` surfaces `metadataUnavailable` when the ticker source reports classes unavailable; heat surfaces data gaps through `skipped.noDataCount` / `noData` rows.

## 4. Validation & Error Matrix

| Condition | Error / result |
| --- | --- |
| non-GET `/api/scan` | 405 `Method not allowed` |
| `scope` non-empty and not `crypto` / `equity` | 400 `Invalid scan parameters` (before the method branch) |
| `method` not `heat` / `box` — including `shrink`, `watch`, missing | 400 `Unsupported scan method` |
| `anchor` present and `<= 0` | 400 `Invalid scan parameters` |
| `method=heat` with `scope=crypto` or `scope=equity` | **200** — same heat reading; snapshot records the requested scope |
| `method=heat` with `topN` / `minQuoteVolume24h` | ignored (heat never reads them); no error |
| `method=box` and `minQuoteVolume24h < 0` | 400 `Invalid scan parameters` |
| `method=box` and `topN` present `< 1` | 400 `Invalid scan parameters` (legacy validation; `topN` is unused by box) |
| `method=box` and `minRun < 3` / `maxRun < 3` / `maxRun < minRun` / `maxHeightRatio <= 0` or `> 2` | 400 `Invalid scan parameters` |
| `source` absent or not one of `binance`/`okx`/`bitget` | **no error** — falls back to the server startup source |
| heat ticker/candle fetch fails (incl. 418 fast-fail) | 502 with readable message; no snapshot saved |
| box ticker/candle fetch fails / IP banned (`418`) | 502 with readable message; no snapshot (box never saves) |
| A single instrument's candle fetch fails during box | **no error** — row skipped and echoed in `failedInstruments`; box still 200 |
| non-GET `/api/scan/snapshots` | 405 `{ error: 'Method not allowed' }`; store not read |
| `/api/scan/snapshots` store read fails | 500 `{ error: 'Failed to load scan snapshots' }`; no state change; UI degrades to empty snapshot map + warning, manual scan still works |
| A persisted snapshot row has bad JSON / old version / fails guard — including any legacy `shrink` / `watch` row | skipped by the store; heat (if present) still returns; read never deletes rows and never answers 500 |
| Client envelope carries legacy `shrink` / `watch` keys | **silently ignored** by `readScanSnapshots`; `malformed` stays `false`; no warning |
| A successful heat scan cannot save its snapshot (SQLite error or guard rejects) | 200 with the computed result + transient `snapshotWarning`; previous heat row untouched |
| `method=box` | 200 as before; never saved as a snapshot |
| `scan_snapshots` has no heat row / the row is invalid | 200 with `{}` (or no `heat`); UI shows default form + empty result state; manual scan available |

## 5. Good / Base / Bad Cases

- **Good (heat)**: a successful `method=heat&scope=equity&source=bitget` scan returns the same full-market temperature/activity reading as `scope=crypto`, saves a `scope='equity'` snapshot; after reload the 股票 toggle is restored, the same result shows with the snapshot's `扫描于 … · 来源 · 锚点/扫描时点`, and no `/api/scan` is issued. `scope=crypto` and `scope=equity` heat responses at one anchor are identical.
- **Good (scope switch)**: while a heat result (and possibly an open heat-review drawer) is displayed, clicking 股票 only changes the form value, clears `error`, keeps `result`/`warnings`, keeps the drawer open and issues no request; the next 扫描 uses `scope=equity`.
- **Good (legacy safety)**: a DB still on the three-method schema opens; the store migrates it and keeps only heat rows; an old `scope='crypto'` heat snapshot restores; any legacy shrink/watch envelope keys are ignored without the 「部分上次扫描结果无效，已忽略」 warning and scanning works directly.
- **Base**: no heat snapshot yet → config/default source + `scope='crypto'`, empty `anchorInput`, empty result state; a realtime snapshot (`anchorExplicit=false`) restores with empty `anchorInput` and 「扫描时点」; failed rescan keeps old result/warnings; snapshot storage unavailable → 200 + `snapshotWarning` and old row kept.
- **Bad (heat)**: filtering the heat pool by the form `scope`; sending `scope` as a heat input; re-running the scan during hydration; deriving `anchorExplicit` from `anchor === now`; reading result context from live form/`Date.now()`; clearing the result/warnings or closing the review drawer on `changeScope`; persisting an un-scanned scope preference to localStorage; showing scope as if it changed the result; auto-scan on scope/source changes.
- **Good (box)**: a session-gated US equity whose 1D bars contain a longest qualifying box under its preceding move is reported sorted by `squeeze`; the closed-market member is listed in `skippedInstruments` and never fetched.
- **Base (box)**: no qualifying window → the instrument is simply absent from `rows`; a fetch failure drops that instrument and reports it in `failedInstruments`; `metadataUnavailable` when classes are missing.
- **Bad (box)**: treating `box` as snapshotted or adding a panel entry; tightening thresholds or presenting the raw daily list as picks; dropping session-only filtering; turning `allowPaging` off for box (the service deliberately opts in for its 80-bar 1D read); reusing box tech for a new shrink/watch.

## 6. Tests Required

- `tests/coin-scan-panel.test.tsx` — controlled heat-only panel: scope/source choices and callbacks; static 「方法 热度」 with no method `<select>`; anchor input; no `扫描数量`/`最低成交额` inputs, no shrink/watch labels; help text includes the honest scope note; `onScan` called once, button disabled as 「扫描中…」 while scanning; controlled error/warning lines; panel never calls `fetch`.
- `tests/use-scan-workspace.test.tsx` — hydration restores form/result/source/scope/warnings without `/api/scan`; realtime snapshot leaves `anchorInput` empty; no snapshot → config/default; config fallback; failed/malformed snapshot reads degrade with warning and still scan; inactive stays idle; leaving/re-entering keeps state; StrictMode replay; `changeScope` keeps result/warnings, clears error only, does not auto-scan; `changeSource` keeps result; manual scan query (`method=heat&scope&source[&anchor]`), anchor validation, success/failure/warnings; `scope=equity` request succeeds; stale-response token guard (in-flight scope/source change does not discard the response; late older response never overwrites); unmounted response ignored; restored warnings.
- `tests/scan-routes.test.ts` — registration order `config → snapshots → scan → market-heat`; `/api/scan/config`; heat `scope=crypto` and `scope=equity` both 200 with identical payload, scope written to the snapshot, `anchorExplicit` from request (explicit anchor equal to now is still explicit; bogus anchor = absent; `<=0` → 400); `method=shrink` / `method=watch` → 400 `Unsupported scan method`, no snapshot; missing/unknown method → 400; invalid scope → 400; `topN`/`minQuoteVolume24h` ignored for heat; box regression (params passthrough, default `minQuoteVolume24h`, 400 validation matrix, never saved); heat `scannedAt` + save + bare `/api/market-heat`; save-failure `snapshotWarning`; failures/400 never save; GET snapshots body + 405 for non-GET; read failure 500; real SQLite round trip, heat replacement, old-row retention, read 500 after close. (Box's own fetch isolation / failed-instrument reporting is covered in `box-brace-service.test.ts`, not here.)
- `tests/scan-snapshot.test.ts` — heat guard accepts `scope='crypto'` and `scope='equity'`; rejects wrong version/method/scope/source/anchor/`anchorExplicit`, bad heat payload and mismatched `data.scannedAt`/`source`/`anchor`; legacy shrink/watch entries are not treated as valid snapshots; `readScanSnapshots` keeps valid heat, silently ignores legacy `shrink`/`watch` keys with `malformed=false`, flags malformed heat/envelope with `malformed=true`.
- `tests/scan-snapshot-store.test.ts` — WAL + own table; heat round-trip after reopening; upsert replaces only heat; skips corrupt JSON / wrong column or payload version / guard failure / method mismatch without deleting; refuses invalid saves; propagates write failures; tolerates repeated `close()`; **migration**: build the old three-method schema with heat + shrink + watch rows → construct the store → only the heat row remains, the new schema's CHECK allows only heat, reopening is idempotent; a corrupt heat row is copied without parsing and still skipped by `list()`.
- `tests/scan-snapshot-view.test.ts` — `formFromSnapshot` (heat crypto/equity scope; explicit vs realtime `anchorInput`); `hydrateScanWorkspace` (with heat snapshot vs without, config fallback); `buildScanSnapshot` (scope from context not hard-coded, response echo wins, warning stripping, minimal-response fallback); labels (`锚点` vs `扫描时点`, never 「当前」); `collectScanWarnings`.
- `tests/app-scan-persistence.test.tsx` — App-level heat restore: snapshot label/source/anchor/scope (incl. `scope='equity'`), no auto `/api/scan`, old shrink/watch snapshot data causes no error/warning, refresh restores the same result, failed rescan keeps old result, AI run pointer still restores via GET only.
- `tests/scan-scope.test.ts` — `ScanScope` narrowing, `scanScopeOf`, `MarketDataSource` guards, `defaultScanParams` matrix (binance 10M/10M, bitget 100k/3M, okx 1M/1M — no `topN` default); no `COARSE_*` constants any more.
- `tests/box-brace.test.ts` — pure `detectBoxBrace`: contained/under-a-move/squeezed gates, longest-wins tie-break, growth handling, lookahead-free, defaults, null cases.
- `tests/box-brace-service.test.ts` — `scanBoxBrace`: box-under-a-move detection vs no-box/trend, rows sorted by `squeeze`, paged 1D read (`allowPaging: true`), forming-bar drop, volume floor + closed-market safety, failed-fetch isolation via `failedInstruments`, box-shape params, `scanned` echo; two-argument constructor (`CoinScanService(tickerSource, candleSource)`; the gate defaults). Session-gating/`skippedInstruments`/`metadataUnavailable`/warnings/418-abort are NOT asserted by this suite (existing coverage gap, unchanged by the 12/30 deletion).
- `tests/market-session.test.ts`, `tests/scan-pool.test.ts` — session math (incl. `isCandleInSession` for box) and pool policy, unchanged.
- `tests/market-heat-service.test.ts` — heat pool/session/scope: open US equity may be in the pool, closed excluded, HK/A-share/pre-IPO excluded, same-anchor memo, etc. (see `market-heat.md`).
- `tests/heat-scan-results.test.tsx`, `tests/app-heat-review.test.tsx`, `tests/heat-review.test.ts`, `tests/heat-review-drawer.test.tsx`, `tests/use-heat-review.test.ts` — heat results/review/drawer behavior (chart review is transient, `board='scan'`, queue frozen, no `/api/scan`).
- `tests/binance-candles.test.ts` — cache freshness (stale live cache refreshed; historical anchor reuses cache).
- Deleted tests (do NOT restore): `coin-scan-coarse.test.ts`, `coin-scan-results.test.tsx`, `coin-scan-rows.test.ts`, `coin-scan-service.test.ts`, `level-alert.test.ts`, `level-alert-parity.test.ts`.

## 7. Wrong vs Correct

#### Wrong

```ts
// Hydration that makes the user wait for a new scan, and a result context read
// from the live controls / clock.
useEffect(() => { if (active) void scan(); }, [active]);
<p>扫描于 {new Date().toLocaleString()} · {source} · 当前</p>
```

```ts
// Inferring whether the request had an anchor from the resolved timestamp.
const anchorExplicit = anchor === now();
```

```ts
// Treating the scope toggle as a heat input or a pool filter.
const pool = tickers.filter((t) => scanScopeOf(t.marketClass) === scope);
await computeHeat({ anchor, scope });
```

#### Correct

```ts
// Hydration only reads; the displayed snapshot owns its context.
const snapshots = await fetch('/api/scan/snapshots').then((r) => r.json());
<p>{snapshotContextLabel(displayed)}</p> // 扫描于 <scannedAt> · <source> · <锚点|扫描时点>
```

```ts
// The route knows the request: a valid explicit anchor is explicit even if it equals now.
const anchor = parseOptionalNumber(url.searchParams.get('anchor')); // > 0 validated
const anchorExplicit = anchor !== undefined;
```

```ts
// Scope is a saved form preference for heat: it rides the snapshot envelope only.
const payload = { ...result, source, anchor: resolvedAnchor, scannedAt };
saveSnapshot({ version: 1, method: 'heat', scope, source, anchor: resolvedAnchor, anchorExplicit, scannedAt, savedAt, data: payload });
```

```ts
// Old shrink/watch keys are history, not corruption.
for (const [key, raw] of Object.entries(value.snapshots)) {
  if (key !== 'heat') continue;                 // silent; malformed stays false
  if (isScanSnapshot(raw) && raw.method === 'heat') snapshots.heat = raw; else malformed = true;
}
```

## Design Decisions

> Dated history below is kept only where it still explains current heat / box / snapshot / board behaviour. The 10/13 coarse screen, 10/21 主升浪候选 + 标线监控 pipeline and 距线/Level Alert measurement were **deleted on 12/30**; their rationale and calibration live in the archived tasks (`12-30-remove-legacy-scan-methods`, `10-21-*`, `10-13-*`), not in current contracts. Do not re-attempt or reintroduce them.

### 选品 only keeps heat; 品种切换 is a preference (12/30)

User decision: delete `shrink` (主升浪候选) and `watch` (标线监控) completely, keep only 热度 as the panel method, keep the 加密/股票 toggle but defer real per-scope filtering to the next task. Consequences: panel has no method select and no shrink params; `/api/scan` accepts only `heat` and `box` (others → 400 `Unsupported scan method`); `CoinScanService` is box-only; `coin-scan.ts` and `level-alert.ts` are gone; snapshots are heat-only and old shrink/watch rows are removed by the store migration while old client keys are ignored silently; `heat` accepts both scopes and writes the request scope into the snapshot envelope — the heat computation, pool, thresholds and order are untouched. Help text states that the toggle currently records a preference only. The `scan` board stays because the heat chart-review drawer still draws on it.

### Box-braces is kept as an API method (10/18, kept 10/21 and 12/30)

The box-under-a-move shape was added as `/api/scan?method=box`; it has never had a panel entry since 10/21. It is independent of the deleted methods (no coarse screen, no drawn-line measurement). Measured 10/18: median ~244 instruments/day on a 427-instrument snapshot, so it is a shape description, not a shortlist. Do not prune it with the deleted methods.

### Per-request source and per-source volume floor (10/12)

The default source moved to Bitget and Bitget's 24h quote volume is ≈0.10 of Binance's, so a Binance-sized floor collapsed the Bitget pool. The floor is therefore `source × scope`; `defaultScanParams(source, scope)` returns:

| source | scope | minQuoteVolume24h |
| --- | --- | --- |
| binance | crypto / equity | 10_000_000 / 10_000_000 |
| bitget | crypto / equity | 100_000 / 3_000_000 |
| okx | crypto / equity | 1_000_000 / 1_000_000 |

`MARKET_DATA_SOURCE` / the plugin option only set the default; `/api/scan` resolves `source` per request and picks a pre-built `{ tickerSource, candleSource, gate }` trio plus that source's `CoinScanService` / `MarketHeatService`. OKX lists no RWA/equity contracts and classifies nothing, so its equity pool is empty. The box route reads `defaultScanParams(source, scope).minQuoteVolume24h`; heat ignores the floor. `/api/market-heat` deliberately stays on the startup source. An illegal `MARKET_DATA_SOURCE` degrades to Bitget.

### Session gating + session-only series (09/06, reworked 09/16; heat and box)

Binance USDT-M lists TradFi perpetuals (US/HK/KR/CN equities, commodities, pre-IPO); they print 24/7 candles that just go quiet when the underlying market is closed, so without gating a closed market would dominate quiet-structure scans / the heat pool. Gate order: volume floor → pool policy → session gating. The domain is pure (`market-session.ts`): IANA timezone windows + built-in NYSE holiday/early-close tables, no calendar dependency. US window widened to 04:00–20:00 ET (pre-market included); the 20:00–04:00 overnight session stays closed. Session-only series is used by box: closed stretches must not be measurable, not merely unlisted; ungated classes keep every candle. Heat only gates its pool; its candle math is documented in `market-heat.md`. `market-heat.md`'s pool uses the same policy and gating.

### Heat: activity worklist and independent readings (11/23, 12/29)

Heat keeps two pools: Top80 for Market Temperature, Top120 for the activity worklist; activity rows compare rolling 24h quote volume and high-low range against the median of the last 20 completed daily candles, then order by `sqrt(volumeRatio × rangeRatio)`; recent-4h intensity distinguishes acceleration from cooling. These allocate attention only. The 12/29 chart-review layer, capital-flow badge and AI entry are additive context; none changes the candidate order, thresholds, `scannedAt` or snapshot schema. Full contract in `market-heat.md`.

### Scan snapshots: latest heat result, server-side (12/28, heat-only 12/30)

1. **A snapshot is the successful scan result, not a re-computation.** After `method=heat` succeeds the route saves a `ScanSnapshot` (version 1) into `scan_snapshots` before answering; `box` has no snapshot. One row per method (now only heat), upsert by method — no history list, comparison or auto-refresh. Entering 选品 reads `GET /api/scan/snapshots` and restores form + result; hydration never calls `/api/scan`. Only a user click writes a new result.
2. **Server SQLite, not localStorage.** The payload is large and self-describing; durable state belongs in SQLite so a fresh browser/cleared cache and a server restart restore. Cost: a table + store/route tests.
3. **Context travels with the snapshot.** `scope`, `source`, resolved `anchor`, `anchorExplicit`, `scannedAt`, `savedAt` and `data` are stored together. `anchorExplicit` comes from the request; a restored realtime snapshot (`false`) leaves the anchor input empty and labels 「扫描时点」, an explicit one restores the local input and labels 「锚点」. The result header always uses the snapshot's own fields — never `Date.now()` and never the live form.
4. **Failures never destroy what is on screen.** Failed/rejected scans never write a snapshot and never clear the current result. A successful scan whose persistence fails still returns 200 + result plus transient `snapshotWarning`; the old row survives. Bad/old rows are skipped on read (never deleted); a whole-store failure degrades to an empty map + warning and manual scan still works.
5. **Version guard + heat-only.** `SCAN_SNAPSHOT_VERSION = 1` and `isScanSnapshot` reject version/method/context/payload mismatches. A future incompatible payload bumps the version. On 12/30 the table was migrated to `check (method = 'heat')` in one transaction keeping only heat rows; legacy shrink/watch client keys are silently ignored rather than reported as malformed.
6. **Only the successful form/result is restored; un-scanned edits are not persisted.** Changing scope/source or editing the anchor does not auto-scan or rewrite server snapshots. `changeScope` and `changeSource` keep the displayed result and its snapshot context. Leader marks, expanded rows / 「显示更多」, heat sorting/filters, the selected AI run and `reviewMode` stay out of the snapshot.
7. **AI analysis persists only a browser pointer.** `localStorage['visual-analysis-run-id']` remembers which run to re-open; reload polls that run and never creates a new one; while the restored pointer is being verified App treats it as active. A 404 stops polling, clears the pointer/runId, sets active false and unlocks the entry; transient errors keep retrying (see `visual-analysis.md`).
8. **Accepted costs.** A restored snapshot may be stale — `scannedAt` is the single time truth and a manual rescan is the only update. One GET returns the complete (heat-only) map. Reverting the feature leaves the unused `scan_snapshots` table with no effect; a version bump ignores old rows instead of migrating.

### Board split: drawings are per workflow, not scan measurements (10/26; narrowed 11/24 and 12/30)

1. **Two boards, stamped at save time.** `ChartDrawing.board = 'scan' | 'review'`. Visibility is board-scoped and canonical within the board (`GET /api/drawings?instrument=…&board=…`, board required); boards never show each other's lines. `scan` is the 选品 heat-review drawer (`HeatReviewDrawer` → `OtherCoinChart` with `board="scan"` + `drawable`); `review` is trade review + free replay. The old 10/26 rationale "the scan measures `scan` lines only" is gone with the scan measurement; the board split stays so the two workflows' annotations never leak into each other. The legacy migration defaults pre-10/26 rows to `'review'` and re-homes the post-10/21 native-symbol no-trade rows (drawer output) to `'scan'`.
2. **Brushes are annotation only (11/24).** `brush` is one freehand stroke and is never a drawn price level. No scan path reads drawings any more; `linesFromDrawings` / `LevelLine` / `level-alert` are deleted. The drawing layer still accepts only `horizontal` / `ray` for line tools and saves brush shapes as annotations; do not invent a representative price for a brush.
3. **「已画」徽标, demoted list, level drawer, `drawnLineCount` / `drawnTimeframes` / `levelScaleNotes` / `missingInstruments` are deleted** with `CoinScanResults`. The heat review drawer is the only scan-board drawing entry.
