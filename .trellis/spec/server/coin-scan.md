# Instrument Scan (选品)

## 1. Scope / Trigger

The 选品 (Instrument Scan; renamed from 选币 09/16) module finds and follows instruments by pluggable scan methods, split into two sub-modules: **Crypto Scope** (加密: crypto + indices + commodities) and **Equity Scope** (股票: US + Korean equities). The two pools are disjoint and scanned separately, each with its own parameter defaults. It scans a parameterized universe of **Bitget USDT-FUTURES perpetuals** by default (10/12). The source is selectable **per request** via the `source` query param (the panel's 行情源 selector, 10/12); `MARKET_DATA_SOURCE` / `.env` / Bitget only decide the **default selection** — one of `binance` (USDT-M) / `okx` (SWAP) / `bitget` (USDT-FUTURES), see `market-data.md`. The pool is derived from the ticker source after three filters: the **scan pool policy** (which classes are covered at all), the requested **scan scope** (which sub-module), and **session gating** (which instruments are open at the anchor). The 24h-volume floor is a low rail, NOT a selector, and `topN` is only an optional cap — the pool is the whole scannable universe of the scope (10/13).

The module is a two-step pipeline (10/21):

1. **主升浪候选** (`method=shrink`, both scopes) — the candidate half, labeled 「主升浪候选」 since 10/21 (briefly mislabeled 「距你标的线」, which described only the row's readout). The **1D coarse screen** decides which instruments become rows (盘得够久 + 收住了 + 不在趋势中, pool-relative percentile cuts plus the absolute position floor), and each row reports **距线** — how far the price sits from a level the USER drew on that instrument (see the 10/21 design entries below). The user's stance (10/21): 「主要找的还是盘整有机会开主升浪的币」 — the screen finds 盘整 candidates; which candidate is worth watching stays a human judgement, expressed through the drawn lines.
2. **标线监控** (`method=watch`, 10/21, both scopes) — the follow-up half. Rows are every instrument with a drawn line **on the `scan` board** (10/26; canonical matching, union across the five scan timeframes), NOT the screen's survivors: a marked coin stays in the watch list after it stops satisfying the 盘整 gates — the point of watching is exactly what happens after the box breaks down or trends. It crosses scopes, includes closed markets, and resolves the marked instruments against the CURRENT source — a marked instrument this source cannot carry is reported in `missingInstruments`, never silently dropped.

The **heat** method (09/08) returns the review market-temperature reading (constant Binance Top80 pool, see `market-heat.md`) and exists **only in the crypto scope**. The **box-braces** method (`method=box`, 10/18) detects 箱体蓄力 — it is served and tested but has NO panel entry as of 10/21.

The automatic convergence detector is GONE (10/20): nine attempts failed and the user ruled 「收敛算法实现不了」 — the lines are always user-drawn and the scan only measures distance. Volume plays no role — the user's stance is "看裸 K".

**The candidate scan runs in two stages** (10/13): the coarse timeframe (1D) is fetched for the WHOLE candidate pool and screened on its own percentiles, and only the survivors pay for the line timeframes — a (coin, timeframe) pair is fetched only when the user drew a line on that timeframe, so the extra requests scale with the WATCH LIST, not with the pool.

**Candle series is session-only** (09/16): for a session-gated instrument the detector never sees candles that contain no trading time — closed-market stretches are dropped from the series before any measure runs, and 2× the raw window is requested to compensate. Ungated classes (crypto, commodity) keep every candle. See "Design Decisions".

This contract covers `src/server/coin-scan-service.ts`, the `/api/scan` and `/api/scan/snapshots` routes in `src/server/scan-routes.ts`, the pure algorithm in `src/domain/coin-scan.ts` and `src/domain/level-alert.ts`, the persisted scan snapshot contract in `src/domain/scan-snapshot.ts` and `src/server/scan-snapshot-store.ts`, and the UI in `src/ui/CoinScanPanel.tsx` plus the workspace hook `src/ui/use-scan-workspace.ts` and its pure helpers in `src/ui/scan-snapshot-view.ts`.

## 2. Signatures

- Route: `GET /api/scan` (no `timeframe` param — the scan always covers `scanTimeframes`)
- Bootstrap route: `GET /api/scan/config` → `{ source: MarketDataSource }` (the server's startup source; never touches the network). Registered **before** `/api/scan` — connect matches by path prefix, so the scan route would otherwise swallow it.
- Snapshot read route (12/28): `GET /api/scan/snapshots` → `{ snapshots: ScanSnapshots }` — the latest valid saved snapshot per method. Registered **after** `/api/scan/config` and **before** `/api/scan`; the prefix order is `config → snapshots → scan → market-heat`.
- Snapshot types/guard (`src/domain/scan-snapshot.ts`): `SCAN_SNAPSHOT_VERSION = 1`, `SCAN_SNAPSHOT_METHODS = ['shrink', 'watch', 'heat']`, `ScanSnapshot`, `ScanSnapshots`, `ScanSnapshotsResponse`, `isScanSnapshot`, `isScanSnapshotMethod`, `readScanSnapshots`.
- Snapshot store (`src/server/scan-snapshot-store.ts`): `ScanSnapshotStore.save(snapshot)`, `.list(): ScanSnapshots`, `.close()`; table contract in `persistence-and-imports.md`.
- Candidate scan: `CoinScanService.scanShrink(params: ShrinkScanParams): Promise<ScanResponse>`
- Watch view: `CoinScanService.scanWatch(params: LevelWatchParams): Promise<LevelWatchResponse>` (10/21)
- Box-braces scan: `CoinScanService.scanBoxBrace(params: BoxBraceScanParams): Promise<BoxBraceScanResponse>` (see the box section below)
- Pure coarse screen (1D, pool-relative): `coarseStructure(candles, params): CoarseMeasures | null`, `coarseScreen(measures, params): { screen, passes }`
- Pure 距线 measurement (`src/domain/level-alert.ts`): `levelAlert(candles, lines, at, fromIndex): LevelAlert | null`, plus `linesFromDrawings` / `scaleLinesToSource` / `scaleStartIndex` / `levelScaleFactor` (see the 10/21 design entries)
- Defaults: `DEFAULT_COARSE_PARAMS: Required<CoarseParams>`

## 3. Contracts

### Request (query params)

| Field | Type | Default | Constraint |
| --- | --- | --- | --- |
| `method` | string | — | `shrink` (主升浪候选), `watch` (标线监控), `box` (箱体蓄力, no panel entry), or `heat` (热度); anything else → 400. `watch` is available in BOTH scopes (the watch list is the user's own drawn lines, not a pool) |
| `scope` | string | `crypto` | `crypto` (加密: crypto + indices + commodities) or `equity` (股票: US + Korean equities); anything else → 400; `heat` + `equity` → 400 |
| `source` | string | server startup source (`.env` / `MARKET_DATA_SOURCE`, else `bitget`) | `binance` / `okx` / `bitget`; **absent or anything else falls back to the startup source** (never 400). Selects the ticker / candle / gate trio for THIS request and the `minQuoteVolume24h` default |
| `topN` | number | **absent = no cap** (the whole open pool) | optional CAP (上限保护) since 10/13; when present, `>= 1`. It used to be the hard pool gate (top-150 crypto / 30 equity, raised 60 → 150 on 10/11) — superseded, see "The pool is the whole scope universe, screened on 1D percentiles (10/13)". `0` → 400 |
| `minQuoteVolume24h` | number | per `source × scope` (see "Per-request source and per-source volume floor (10/12)" and the 10/13 "low rail" section) | `>= 0`; instruments below this 24h quote volume are filtered before the coarse screen |
| `anchor` | number (optional) | now | epoch ms; bars whose close time (`timestamp + timeframe`) is `<= anchor` are treated as completed. Absent / empty / NaN → `Date.now()`. Present and `<= 0` → 400 |

Non-numeric params fall back to the pair's default — `minQuoteVolume24h` to the table below, and `topN` to ABSENT (never to 0, which would 400 and silently scan nothing). Invalid final values → 400. The defaults live in the private `SCAN_PARAM_DEFAULTS` table, read through `defaultScanParams(source, scope)` (`src/domain/scan-scope.ts`), and are mirrored by the panel's inputs. `MarketDataSource` / `MARKET_DATA_SOURCES` / `DEFAULT_MARKET_DATA_SOURCE` (`'bitget'`) / `isMarketDataSource` are exported from the same module and are the single source of truth for source literals.

`scope` decides the universe, not the data source: every source serves both scopes now. Binance classifies via `exchangeInfo` metadata, **Bitget (the default since 10/12) via the contracts endpoint's `isRwa` flag — two buckets, CRYPTO vs US_EQUITY** (see `market-data.md`), and OKX leaves instruments unclassified (everything reads as crypto-like, so its equity pool is empty). `crypto` = every scannable class that is not a US/Korean equity, **including instruments whose class is unknown** (metadata outage) — the pre-09/16 conservative fallback. `equity` = `US_EQUITY` + `KR_EQUITY` only. The two pools never overlap, and classes outside the pool policy appear in neither. Under the Bitget default, RWA contracts (US stocks, and — by the two-bucket rule — gold/oil/indices/FX/HK/JP/pre-IPO) sit in the equity scope gated to 04:00–20:00 ET.

`method=heat` responds with `HeatScanPayload` (`MarketHeatResult & { source, anchor, scannedAt, snapshotWarning? }`, `domain/market-heat.ts`) instead — the overall market-temperature reading for the fixed Top80 pool at `anchor`, computed against the **request-selected `source`** (the whole 选品 module moves together, 10/12; UI renders it through the shared `MarketHeatView`). Only `source` and `anchor` apply for heat (still crypto-scope only); the route adds `source`, the resolved `anchor`, generated `scannedAt`, and (only when snapshot saving fails) `snapshotWarning`. `GET /api/market-heat` is a different, bare `MarketHeatResult` — see `market-heat.md`.

`method=watch` responds with `LevelWatchResponse` (`domain/coin-scan.ts`, 10/21) — rows are the drawn-line instruments, NOT the coarse screen's survivors. Only `source` and `anchor` apply: `scope` is accepted but ignored (the watch list crosses sub-modules), and `topN` / `minQuoteVolume24h` are not read. A marked instrument the current source cannot resolve is reported in `missingInstruments` rather than dropped; a fetch failure drops the row and is reported in `failedInstruments` (the same isolation rule as the scan's stage 2). The route still records the resolved `scope` as the watch snapshot's metadata.

`source` is resolved **per request** in the route (validated with `isMarketDataSource`; absent/illegal → startup source), which picks a pre-built `{ tickerSource, candleSource, gate }` trio and the matching `CoinScanService` / `MarketHeatService` instance (`Record<MarketDataSource, …>`). Both services are stateless across requests; `MarketHeatService`'s anchor cache is therefore isolated per source. The echoed `params.source` rides along so the UI can label a result's venue and results from different sources are not silently compared.

### Response (`ScanResponse`)

```ts
```ts
type ScanRow = {
  instrument: string;            // XAUUSDT / BTCUSDT (Binance), BTC-USDT-SWAP (OKX)
  lastPrice: number;
  change24h: number;             // percent
  quoteVolume24h: number;        // 24h quote volume in USDT (liquidity floor)
  levelAlerts: Record<ReviewTimeframe, LevelAlert | null>; // 10/20 — all 5 timeframes, scanTimeframes order; null = no drawn line (or no candles to measure against). 10/26: measured from the `scan` board ONLY.
  alertTimeframes: ReviewTimeframe[]; // timeframes whose state is 'alert' (贴近), ASCENDING scanTimeframes order
  drawnLineCount: number;        // 10/26 — scan-board lines behind this row; the 「已画」 badge's source
  drawnTimeframes: ReviewTimeframe[]; // 10/26 — the timeframes those lines sit on. Filled from the drawn-line set ITSELF, so a marked row whose alerts are all null (closed market) still reports them
  coarse?: CoarseRow;            // 10/13 — the 1D screen's verdict, measures and this scan's cuts. UNSET on watch rows (10/21): the watch view has no screen.
};
type CoarseRow = {
  pass: boolean;                 // always true on a returned scan row: row inclusion IS the coarse screen
  rangePct: number;              // (max high − min low) / lastClose over the window
  netPct: number;                // |close_last − close_first| / close_first over the same window
  posRange: number;              // 10/13 — (lastClose − series min low)/(series max high − min low) over ALL 1D bars
  rangePctThreshold: number;     // RECOMPUTED from this scan's pool — identical on every row of one scan
  netPctThreshold: number;
};
type ScanResponse = {
  scanned: ScanRow[];            // the coarse-screen survivors; sorted by closest-to-your-line FIRST (10/20: the user draws the lines, so the only meaningful order is "how close is the price to my line"); a row with no line at all has no ratio and sinks below every measured one
  qualifiedCount: number;        // = scanned.length (legacy name kept from the 10/20 payload)
  params: ShrinkScanParams;      // echoes effective params, including resolved scope/anchor/source; `topN` is absent when it was not sent
  scannedAt: string;             // ISO
  coarse?: CoarseSummary;        // 10/13 — what the 1D screen ran on and with
  warnings?: string[];           // rate-limit backoffs observed during this scan
  skippedInstruments?: string[]; // closed-market instruments (pool-policy exclusions are NOT listed)
  failedInstruments?: string[];  // 10/13 — candles could not be fetched (timeout / network / exchange business error): the instrument is dropped from THIS scan, not from the pool
  metadataUnavailable?: boolean; // present only when the ticker snapshot carried no instrument classes => gating was off
  levelScaleNotes?: string[];    // 10/21 — why a drawn level could not be carried into this source's price basis (measured unscaled)
  snapshotWarning?: string;      // 12/28 — transient: only when saving this result as a snapshot failed; never part of a saved snapshot
};
type LevelWatchResponse = {      // 10/21 — method=watch (标线监控)
  scanned: ScanRow[];            // the drawn-line instruments; same sort key as the scan (closest line first)
  params: LevelWatchParams;      // echoes the resolved source and anchor
  scannedAt: string;             // ISO
  warnings?: string[];
  failedInstruments?: string[];  // same rule as the scan's stage 2: the ROW is dropped, reported here
  levelScaleNotes?: string[];
  missingInstruments?: string[]; // marked instruments the current source cannot resolve (canonical names) — a third channel: the reaction is "switch source", not "look at the coin"
  snapshotWarning?: string;      // 12/28 — transient save-failure warning, same rule as ScanResponse
};
type CoarseSummary = {
  windowDays: number;            // T = 23 (1D bars)
  pctRange: number;              // qR = 0.7370689655172413
  pctNet: number;                // qN = 0.4849137931034483
  poolSize: number;              // instruments that HAD a full window => the percentile base N
  rangePctThreshold: number;     // the cuts derived from that pool for this scan (never constants)
  netPctThreshold: number;
  candidates: number;            // the candidate pool the screen ran on (open pool, capped by topN when given)
};
```

History: the convergence-era fields (`structures` / `convergedTimeframes` / `bestScore` / `qualified` / `minScore`) were deleted on 10/20 together with `detectConvergence`. `coarse` is optional in the type so a pre-10/13 payload still type-checks; the scan service always sets it, and the watch view never does.

### Algorithm: 1D coarse screen (`coarseStructure` + `coarseScreen`)

The row criterion. On the 1D series (≤ 90 bars, see `market-data.md`) each instrument gets its measures — two over the newest **T = 23** bars, one over the whole series:

```
rangePct = (max high − min low) / lastClose      // 收住了 — the window's own amplitude
netPct   = |close_last − close_first| / close_first   // 不在趋势中 — direction-free drift
posRange = (close_last − min low) / (max high − min low)   // 位置 — over ALL provided 1D bars (10/13)
```

and the screen keeps the instruments that clear a conjunction of a **pool-relative** pair and one **absolute** rail:

```
pass ⟺ rank_asc(rangePct) ≤ floor(qR · N)  ∧  rank_asc(netPct) ≤ floor(qN · N)  ∧  posRange ≥ 0.03
N = instruments with a full window; ranks are 1..N and a TIE GROUP TAKES ITS MAXIMUM RANK
```

**The two percentile cuts are recomputed from the current pool on every scan and are never written down.** `qR = 0.7370689655172413`, `qN = 0.4849137931034483` and `T = 23` are the only percentile constants (`COARSE_SCREEN_*` in `src/domain/scan-scope.ts`); freezing an absolute `rangePct` / `netPct` threshold instead is what makes a screen decay as the market moves — measured pool-rate drift over 15 anchors **31.2pp → 4.7pp** when the cut became pool-relative (`research/coarse-1d-percentile.md`). `CoarseSummary.rangePctThreshold` / `netPctThreshold` report the cut values of the current scan for display; the DECISION uses the ranks (at a tie straddling the cut, a value equal to the reported threshold can still be rejected).

**The position floor is the exception that proves the rule (10/13, `COARSE_POS_RANGE_FLOOR = 0.03`).** It is deliberately NOT a percentile: it is a fixed near-zero rail whose only job is to drop instruments still sitting on their series' **absolute bottom** (它们还在下跌趋势里, 不是收敛) — so it cannot decay with the market and cannot be gamed by the pool's composition. Two consequences to respect:

- **It is a precision patch, not a screen.** Measured whole-pool pass rate ≈ **97.6%** (≥0.063 would still be 94.2%); inside the R1 pool it dropped **5 of 206** rows, 4 of which were exactly the user-named dumps **CYS/TUT/BEAT/DEXE** (hypergeometric **p ≈ 1e-4**) while costing **no** approved label. Do NOT raise it to shrink the pool, and do NOT re-open the "位置/前置方向" question with it: the R2 hypothesis ("上沿 + 前置拉升 vs 巨大跌幅") was measured and does **not** generalize (TRX's "拉升/上沿" is false on 1D; RIVER/BLESS are also 巨大跌幅 yet approved; the label spread 0.063…0.766 with negatives on BOTH sides makes position non-separable on its own) — `research/stage2-position-direction.md` §5.3/§8. It still lets **REZ/RE** through, which is accepted: they are known false positives left to human judgement.
- **`posRange` reads the WHOLE series, not the 23-day box.** A coin can be mid-range in its window and still hug the bottom of everything it has printed; judging the floor on the window would call every quiet box "mid-range" by construction. `maxHigh === minLow` (a zero-height series) has no vertical extent, so `posRange` reads **0.5** — the same degenerate reading `StructureResult.position` uses, and a PASSING value on purpose (the flattest possible box is not a bottom-hugger; 0 would silently exclude it). A non-positive price anywhere in the series makes the measure `null`, i.e. the instrument leaves the percentile base.

Three further properties are deliberate and must not be "improved":

- **No full window ⇒ excluded, silently.** A 次新币 with fewer than `T` bars has no usable measure, is not part of `N`, and cannot pass. Real data has these (the 10/13 probe: median 89 bars, minimum 12).
- **The screen is WIDE** (≈44% of a 465-name pool — ≈43% once the position floor is applied; it dropped 206 → 201 in the R1 sub-pool) and has **no extra discriminative power**: `AND(qR, qN)` is mathematically an "adaptive absolute box" (measured: the selected count differs from the equivalent absolute box by 0–2 of 465). It exists to shrink the candidate set without dropping a label — precision is the small-timeframe stage's job. Do not raise the thresholds to make it "better"; that was measured to trade the 7/7 coverage for negative-label contamination (8/8, i.e. including ACE, costs pool rate 44% → 61.8% AND lets WLD/MOVR in).
- **A tiny pool degenerates to "nobody passes"**: `floor(q · N)` is 0 for N ≤ 2 and 1–2 for N ≈ 3, so a unit-test-sized pool needs ~10–20 members before the cut means anything. That is a property of the percentile form, not a bug.

**Known residual — component drift.** The pool RATE is stable, the MEMBERSHIP is not: measured over 15 anchors the 7 covered labels hold for ~8 anchors and then start dropping (and WLD — the one borderline negative — starts entering around the 10th). `T` is a SHARP optimum (`T ± 1` loses 1–2 labels), so a change to it needs a re-calibration, not a guess. ACE is a **structural mismatch** (its 23-day range is as wide as the pool's 74th percentile and its drift is far outside the net gate) and is deliberately NOT covered by stage 1 — the user confirmed that, so do NOT loosen a threshold for it.

### Calibration constants (`src/domain/coin-scan.ts`, all exported)

| Constant | Value | Meaning |
| --- | --- | --- |
| `scanTimeframes` | `['5m','15m','1H','4H','1D']` | the 5 scanned timeframes; also defines the order of the per-timeframe 距线 detail rows and `alertTimeframes` |
| `DEFAULT_COARSE_PARAMS` | `{ windowDays: 23, pctRange: 0.7370689655172413, pctNet: 0.4849137931034483, posRangeFloor: 0.03 }` | the coarse screen's calibration (see the section above; the constants live in `src/domain/scan-scope.ts`) |

The convergence-era constants (`TIMEFRAME_SCORE_OFFSET`, `DEFAULT_CONVERGENCE_*`, `CONVERGENCE_CONFIRMED_TAIL`) were deleted with the detector on 10/20 — their calibration history stays under Design Decisions.

### Algorithm: box-braces / squeeze (`detectBoxBrace`, `src/domain/box-brace.ts`)

The second shape the user scans for (2026-10-18), and the one `detectConvergence` cannot express: **a box under a move**, measured by HEIGHT rather than by volatility. On a hand-picked set of 26 "good stretches" from the labeling notes it fires on the bar before the breakout 22/25 times; the shipped `detectConvergence` finds few of them.

For the series ending at the decision bar (look-ahead free), every window `[last-len+1 .. last]`, `SQUEEZE_MIN_RUN <= len <= SQUEEZE_MAX_RUN`, qualifies when:

1. **Contained** — the decision bar's close is inside the window's `[low, high]`. A broken box is not 蓄力 any more; the scan is meant to fire BEFORE the breakout.
2. **Under a move** — the window's high does not exceed the high of the move it followed (`precedingMove`: the widest high-low travel over 10 / 20 / 40 bars before the window). A window poking above its own move is a new leg, not a pause. Measured: without this gate any rising box is "squeezed" against its own right edge.
3. **Squeezed** — `boxHeight <= maxHeightRatio × moveTravel`.

The reported box is the **longest** qualifying window (ties → tightest squeeze); a window that is both several bars longer and several times wider than the tightest one is rejected as "the move, not the box".

| Constant | Value | Meaning |
| --- | --- | --- |
| `SQUEEZE_MIN_RUN` | 5 | shortest box (bars) |
| `SQUEEZE_MAX_RUN` | 30 | longest box; a longer structure is judged by its last 30 bars |
| `SQUEEZE_MAX_HEIGHT_RATIO` | 0.65 | box height / move travel ceiling (the 26 user stretches measure 0.34–0.64) |
| `SQUEEZE_LOOKBACKS` | `[10, 20, 40]` | move lookbacks; the widest travel wins |
| `SQUEEZE_BOUNDARY_GROWTH` / `SQUEEZE_BOUNDARY_SPAN` | 10 / 1 | "same box, longer" tolerance used by `selectWindow` |

**Wiring**: `GET /api/scan?method=box` (params `minQuoteVolume24h`, optional `anchor` / `minRun` / `maxRun` / `maxHeightRatio`); `CoinScanService.scanBoxBrace` issues ONE paged 1D read per open-pool instrument, drops the still-forming bar, and reports `{ rows, params, scannedAt, scanned, warnings?, skippedInstruments?, failedInstruments?, metadataUnavailable? }` with rows ordered by `box.squeeze` ascending. `BoxScanResults` renders it; the panel's method selector has NO box entry as of 10/21 (the route, service and result component are kept from 10/18).

**Measured volume (10/18, 427-instrument snapshot): the per-day list is WIDE — median ≈ 244 instruments/day.** The detector is a description, not a final screen; a usable shortlist needs a downstream ranking or a tighter `maxHeightRatio`. Do not present the raw list as "the picks".

### Service aggregation

```
scanShrink(params):                                  // 主升浪候选
  tickers = tickerSource.listTickers()
  anchor = params.anchor ?? Date.now()
  scope = params.scope ?? 'crypto'
  pooled = filter(quoteVolume24h >= minQuoteVolume24h)      // low rail, not a selector
  for ticker in pooled:                                  // pool policy (09/16) + scope (09/16) + session gating (09/06)
    if not isScannable(ticker.marketClass): continue     // HK/CN/pre-IPO: not in the universe, not a skip
    if scanScopeOf(ticker.marketClass) !== scope: continue // belongs to the other sub-module, not a skip either
    if isMarketOpen(ticker.marketClass ?? 'CRYPTO', anchor): open.push(ticker)
    else skippedInstruments.push(ticker.instrument)
  candidates = params.topN === undefined ? open : open.slice(0, params.topN)   // optional cap only
  refresh = params.anchor === undefined
  linesByTimeframe = loadLinesByTimeframe()            // drawing-store → canonical-name-keyed lines (10/21), `scan` board only (10/26)

  failed = set()                                             // 10/13 — one failed fetch never fails the scan
  // ---- stage 1: the coarse timeframe for the WHOLE candidate pool ----
  coarseFetches = mapLimit(candidates, concurrency 5, ticker =>                // 1 request each
    try  { ticker, completed: completedCandles(ticker, '1D', anchor, refresh) }
    catch(e) { if isIpBanned: throw e; failed.add(ticker); { ticker, completed: null } })
  measures = coarseFetches.map(({completed}) =>
    completed === null ? null : coarseStructure(completed, DEFAULT_COARSE_PARAMS))   // a failed fetch reads as "no measure"
  { screen, passes } = coarseScreen(measures, DEFAULT_COARSE_PARAMS)         // cuts from THIS pool

  // ---- stage 2: the timeframes the user drew lines on, only for the survivors ----
  tasks = survivors × timeframes-with-a-line-on-that-coin
  results = mapLimit(tasks, concurrency 5, ({ticker, timeframe}) =>
    try  { ticker, timeframe, alert: measureLevelAlert(completed(ticker, timeframe, anchor, refresh), lines, ...) }
    catch(e) { if isIpBanned: throw e; failed.add(ticker); { ticker, timeframe, alert: null } })

  for [i, {ticker, completed}] in coarseFetches:
    if not passes[i] or completed == null or ticker in failed: continue   // 行入选 = 粗筛通过; a survivor with a failed line timeframe loses its ROW
    levelAlerts['1D'] = measureLevelAlert(completed, lines)   // stage-1 series reused, no extra request
    levelAlerts[tf]   = results[tf] ?? null                   // the other four
    alertTimeframes = scanTimeframes.filter(tf => levelAlerts[tf]?.state == 'alert')
    rows.push({ ..., levelAlerts, alertTimeframes,
                coarse: { pass: true, rangePct, netPct, posRange, rangePctThreshold, netPctThreshold } })
  rows.sort(closestRatio asc)   // the coin whose price is CLOSEST to a drawn line comes first; a row with no line sinks (10/20)
  if tickerSource.metadataAvailable?.() === false: response.metadataUnavailable = true
  if failed.size > 0: response.failedInstruments = [...failed]   // 10/13 — reported, never silent
  if scaleNotes.size > 0: response.levelScaleNotes = [...scaleNotes]   // 10/21 — degraded cross-venue scaling
  response.coarse = { windowDays, pctRange, pctNet, poolSize: screen.poolSize, rangePctThreshold, netPctThreshold, candidates: candidates.length }
  return { scanned: rows, qualifiedCount: rows.length, params: { ...params, anchor, scope }, scannedAt, coarse, ... }

scanWatch(params):                                   // 标线监控 (10/21)
  tickers = tickerSource.listTickers()
  anchor = params.anchor ?? Date.now(); refresh = params.anchor === undefined
  linesByTimeframe = loadLinesByTimeframe()
  marked = union of canonical names across linesByTimeframe          // the watch list
  for canonical in marked: resolve against tickers by canonicalInstrument
    resolved → watchTickers; unresolved → missingInstruments         // reported, never dropped silently
  // NO scope / pool policy / volume / session gating: the rows are the user's own list
  tasks = watchTickers × timeframes-with-a-line-on-that-coin
  results = mapLimit(tasks, concurrency 5, ...)                      // same completedCandles + measureLevelAlert
  for ticker in watchTickers:
    if ticker in failed: continue                                    // same isolation rule as stage 2
    rows.push({ ..., levelAlerts, alertTimeframes })                 // NO coarse — there is no screen verdict
  rows.sort(closestRatio asc)
  return { scanned: rows, params: { ...params, anchor }, scannedAt, missingInstruments?, failedInstruments?, levelScaleNotes?, warnings? }
```

`completedCandles(ticker, tf, anchor, refresh)` is the one shared fetch helper: it requests `scanWindowFor(ticker.marketClass)` bars through the candle source, then drops the still-forming bar BY TIME (`timestamp + timeframeMs(tf) <= anchor`) and any untraded bar (`isCandleInSession`). Both filters are needed — see "Session-only series" below.

`measureLevelAlert(candles, lines, instrument, timeframe, anchor, scaleNotes)` (module-level, `coin-scan-service.ts`) is the ONE 距线 measurement path — `scaleLinesToSource` (cross-venue price basis) then `levelAlert` (volatility ruler) — shared by `scanShrink`'s stage 2, its 1D stage-1 reuse, and `scanWatch`, so the two views can never report different numbers for the same coin at the same anchor. `closestRatio(row)` is likewise shared as both views' sort key.
`completedCandles(ticker, tf, anchor, refresh)` is the one shared fetch helper: it requests `scanWindowFor(ticker.marketClass)` bars through the candle source, then drops the still-forming bar BY TIME (`timestamp + timeframeMs(tf) <= anchor`) and any untraded bar (`isCandleInSession`). Both filters are needed — see "Session-only series" below.

- **Uniform candle window**: `SCAN_WINDOW = 100` **tradable** bars for EVERY timeframe (8/13, user decision: the lookback must not vary with the period). The volatility ruler (距线) reads the newest 60 bars of it, so the window comfortably holds the ruler's sample. Session-gated instruments request `2 × SCAN_WINDOW` RAW bars because the untraded ones are dropped — 2× keeps a weekday window full and a Monday-morning window ~2/3 full, while staying in Binance's cheapest klines weight band (`< 500` → weight 2). Cover this with a test that asserts the requested `limit` per class. On Bitget, the 1D `limit` of 100 really yields **≤ 90** bars (hard exchange cap, see `market-data.md`) — the coarse window `T = 23` fits, but nothing may assume a full 100.
- **Scan pool policy** (09/16): `isScannable(marketClass)` in `src/domain/scan-pool.ts` decides the universe — crypto / indices / commodities / US equities / Korean equities are IN; HK equities, A-shares and pre-IPO are OUT (no trustworthy session, and pre-IPO has no underlying market at all). Symbols outside the policy are **not** reported in `skippedInstruments`; they are a pool definition, not a per-scan skip. An absent class stays IN the pool so a metadata outage cannot empty a scan.
- **Session gating** (09/06, widened 09/16): instruments whose underlying **Market Session** is closed at `anchor` are dropped AFTER the 24h-volume gate, so a closed **TradFi Instrument** never fires a klines request (and, when `topN` is used, never holds a slot). Class comes from the ticker's optional `marketClass` (Binance `exchangeInfo` metadata, TTL-cached). The US window is **04:00–20:00 ET** (pre-market + regular + after-hours; the thin overnight session is treated as closed). Skipped symbols are echoed as `skippedInstruments` and shown in the UI as 「已跳过 N 个休市标的」. Pure session math lives in `src/domain/market-session.ts`.
- **Session-only series** (09/16): `isCandleInSession(marketClass, open, barMs)` keeps a candle only when part of its span falls inside a session window. Ungated classes short-circuit to `true`. The span test (not an "open time inside the window" test) is what makes the UTC-aligned **daily** candles work: Binance daily candles open at 20:00 ET, so an open-time test would drop every one of them, while a span test keeps exactly the days containing a session and drops weekends and holidays.
- **Metadata degradation is visible** (09/16): `BinanceTickerSource.metadataAvailable()` reports whether the last snapshot attached classes; when it did not, the response carries `metadataUnavailable` and the UI states that closed-market filtering was off. A silent outage would judge closed equity contracts as crypto.
- **A failed fetch is isolated to its instrument** (10/13). Trigger: a live Bitget scan died outright with `Bitget request failed: request timed out after 12s`, the UI showing only 扫描失败 — one stalled request had rejected `mapLimit`'s `Promise.all`, which threw out of `scanShrink` into the route's 502. Bitget's market path has NO retry (only 429/418 are retried, `http.ts`), so one 12s stall out of ~1124 requests killed the whole run. Now every (instrument, timeframe) fetch sits in its own try/catch, and the failure is answered in the two places it can occur:
  - **Stage 1** — the candidate reports `completed: null`. `coarseScreen` already maps a `null` measure to "leaves the percentile base, never passes" (the short-history path), so nothing is added to the screen: the instrument is dropped by the EXISTING rule, but silently, which is exactly what `failedInstruments` exists to undo.
  - **Stage 2** — the ROW is dropped. Filling the missing cell with a "far" verdict was rejected: that is a VERDICT about complete data, so a fetch that never returned would let the 距线 reading and the row order run on half-empty input — a silent wrong answer instead of a reported omission. `scanWatch` applies the same rule (10/21).
  - **Only a 418 aborts the scan.** The fatal check reads the GATE (`rateLimitGate.reason() === '418'`), never the error string: a ban means firing more requests only prolongs it (`waitOutGate`'s rationale), and the gate is set before the throw on both the `fetchJsonWithRetry` and `waitOutGate` paths. Timeouts, network errors, exhausted 429 retries and exchange business errors (`code != '00000'`) are all the instrument's own problem.
  - **Not retried, not circuit-broken, timeout untouched** (user decision 10/13): the ask was "don't stop the whole scan", nothing more. Known residual, accepted: with the network fully down every request burns its 12s, so the scan returns an empty table plus the failure list only after ≈16min (408 candidates ÷ 5 × 12s). "Retry once on timeout" and "abort after N consecutive failures" are the two follow-ups, each its own change.
  - `failedInstruments` is a THIRD report channel, not a synonym: `warnings` = rate-limit backoffs, `skippedInstruments` = closed markets, `failedInstruments` = fetch failures. They are kept separate because they ask for different user reactions (wait / re-scan later / look at the instrument). All three are shown in the results header as `.coin-scan-skip-hint` lines.
  - A non-empty `failedInstruments` does NOT make the response a failure: the rest of the pool is real data, and the route still answers 200.
- The forming bar is dropped **by time** (`timestamp + timeframeMs(timeframe) <= anchor`). Do not `slice(0, -1)` unconditionally — the candle cache may contain no forming bar.
- **Concurrency**: 5 in-flight candle fetches (mapLimit-style) shared by both stages. Binance request *starts* are paced by the SHARED `binanceRatePacer` (`src/server/http.ts`, `BINANCE_MIN_INTERVAL_MS=110`, jitter 15ms → ~9 req/s) inside `defaultBinanceFetchJson`, and Bitget's by `bitgetMarketRatePacer` (50ms + 10ms jitter, ~20 req/s) inside `defaultBitgetMarketFetchJson` — so one click shares a single rate budget with every other caller (market heat included) and the scan never paces itself. 50ms/20 req/s for BINANCE (the old per-scan pacer) still tripped 418 occasionally; 110ms is the agreed conservative ceiling (09/07, user decision). Measured budget after the 10/13 pool expansion (Bitget crypto, 13 Oct 2026, live): **408 candidates → 407 measurable → 179 survivors → 1124 klines requests (408 stage-1 + 716 stage-2) in 58s**, versus 750 requests ≈82s for the old top-150 × 5 cold scan — same order, and unrejected instruments cost exactly one request. Re-measured 10/14 with the position floor in place (1D-only probe, same pool): **407 measurable → 180 rows without the floor → 173 with it (−7)**, i.e. the floor costs 7 rows ≈ 1.7pp of the pool and nothing else.
- **Sorting** is done by the service (10/20): `closestRatio` ascending — the coin whose price sits closest to a line the USER drew comes first; a row with no measurable line has no ratio and sinks below every measured one. Equal keys keep the original ticker (24h-volume) order (`Array#sort` is stable). `scanWatch` sorts by the same key (10/21).

### Candle cache freshness

`BinanceCandleSource` (and the OKX `CandlestickService`) keep a shared SQLite candle cache. A full cache is reused only when it covers the moment being read:

- A **"current" scan** (anchor near `Date.now()`) whose newest cached bar lags the anchor by more than two steps is STALE — a previous scan populated the store, and repeat scans would otherwise return old bars forever. Such a cache is refreshed from the exchange before use.
- A **historical anchor** (a fixed point in the past) is always fresh: that data never changes, and the cache is reused.

### Scan snapshots: keep the latest result per method (12/28)

Every successful 选品 scan is treated as an immutable result snapshot. The server keeps the latest snapshot per method (`shrink` / `watch` / `heat`) in SQLite and the page rehydrates from it on entering 选品; restoring never calls `/api/scan` — only a click on 「扫描」 issues a new request and overwrites that method's snapshot.

```ts
type ScanSnapshotBase = {
  version: 1;
  scope: ScanScope;
  source: MarketDataSource;
  anchor: number;            // resolved scan anchor, epoch ms
  anchorExplicit: boolean;   // the request carried a valid explicit anchor
  scannedAt: string;         // result time; equals the response's scannedAt
  savedAt: string;           // when the server stored this snapshot
};
type ScanSnapshot =
  | (ScanSnapshotBase & { method: 'shrink'; data: ScanResponse })
  | (ScanSnapshotBase & { method: 'watch'; data: LevelWatchResponse })
  | (ScanSnapshotBase & { method: 'heat'; data: HeatScanPayload });
type ScanSnapshots = Partial<Record<ScanSnapshotMethod, ScanSnapshot>>;
type ScanSnapshotsResponse = { snapshots: ScanSnapshots };
```

Storage is the independent `scan_snapshots` table in `data/review.sqlite` (method primary key, version, saved_at, snapshot_json; one row per method; WAL). The full schema, upsert and bad-row rules live in `persistence-and-imports.md`; the route wiring/close order is in `api-plugin.md`.

**What is saved.** After `scanShrink` / `scanWatch` / `computeHeat` succeeds and before `send(200, ...)`, the route builds the snapshot from the server-resolved values and calls `scanSnapshots.save(...)`:

| snapshot field | shrink | watch | heat |
| --- | --- | --- | --- |
| `method` | `'shrink'` | `'watch'` | `'heat'` |
| `scope` | route-resolved scope | route-resolved scope (the watch response does not echo scope) | `'crypto'` |
| `source` | route-resolved source | route-resolved source | route-resolved source |
| `anchor` | response `params.anchor` | response `params.anchor` | route-resolved `anchor` echoed into the payload |
| `anchorExplicit` | request carried a valid anchor | same | same |
| `scannedAt` | response `scannedAt` | response `scannedAt` | route-generated ISO, echoed into the payload |
| `savedAt` | storage time | storage time | storage time |

- Only successful scans save: invalid params (`400`), unsupported methods (`400`) and service/network failures (`502`) never write, and the previous snapshot for that method stays. `method=box` is out of snapshot scope — its 200 response is unchanged and no snapshot is written. Upsert is by `method`, so each successful scan replaces only its own method. No endpoint accepts a client-supplied snapshot; the route never persists a client echo.
- **`anchorExplicit` comes from the request, not from `anchor === now`.** It is `true` only when the query carried a valid anchor (`parseOptionalNumber` produced a finite number and the route's `> 0` check passed); absent / empty / non-numeric anchors fall back to no anchor, `false`, with the resolved live anchor. An explicit anchor equal to `now` is still `anchorExplicit: true`. A restored realtime snapshot (`false`) gets `anchorInput=''` so the next manual scan means now and its result is labelled 「扫描时点」; an explicit one restores the local `datetime-local` value and is labelled 「锚点」.
- **Save failure is visible, not silent.** If saving throws (SQLite error or the store's `isScanSnapshot` guard rejects the snapshot), the response is still `200` with the computed result plus transient `snapshotWarning` = `本次结果未能保存，刷新后可能只看到上次结果` (logged with `console.warn`). The attempted snapshot's `data` has no `snapshotWarning`; a SQLite write failure leaves the old row untouched, and a guard rejection is refused before writing, so the old row survives too. `snapshotWarning` is never part of any snapshot and appears only on the response whose save failed. `warnings` (computation) and `snapshotWarning` (persistence) stay separate; the UI shows `data.warnings` followed by `snapshotWarning`.
- **Time source.** `savedAt` and heat's generated `scannedAt` come from the route's injectable `now` (`deps.now`, default `Date.now`). shrink/watch `scannedAt` is the service response's value; heat's `scannedAt` is generated by the route after `computeHeat` and included in the response payload, so the saved `data` equals the 200 body. `scannedAt` is not part of `MarketHeatResult` (`computeHeat` never sets it) and `/api/market-heat` is unchanged.
- **`data` is the exact 200 payload** for the method (for heat: `source`, `anchor`, `scannedAt` included). Heat's `topN` / volume params do not exist and are not saved; shrink/watch `data` carry their own echoed `params`.

**Reading.** `GET /api/scan/snapshots` is GET-only: any other method → `405 { error: 'Method not allowed' }`; `200 { snapshots }` contains only valid methods; a store read failure → `500 { error: 'Failed to load scan snapshots' }` with a logged warning and no state change. There are no write/delete endpoints — snapshots are produced only by successful scans. The store skips (does not error on) a row whose column version is not `SCAN_SNAPSHOT_VERSION`, whose JSON fails to parse, that fails `isScanSnapshot`, or whose embedded `method` differs from the primary key; the other methods still return. Reads never delete bad rows; the next successful scan for that method overwrites them.

**Guard (`isScanSnapshot`).** It validates the envelope and the fields the UI branches on: `version === 1`; `method` in the three methods; valid `scope` / `source`; finite `anchor > 0`; boolean `anchorExplicit`; non-empty parseable `scannedAt` / `savedAt`; `data.scannedAt === snapshot.scannedAt`. For shrink it checks `data.params` (`method: 'shrink'`, matching `scope` / `source` / `anchor`, numeric `minQuoteVolume24h`) and a `scanned` row array with string `instrument`; for watch, `data.params` (`method: 'watch'`, matching `source` / `anchor`) and `scanned` rows; for heat, `tier` in the five market tiers, `stats` / `skipped` records, `topGainers` / `topLosers` / `warnings` arrays, matching `data.source` / `data.anchor`, and `activityCandidates` as an array when present. It deliberately does not validate every nested market value (those are server-computed); version/method/data mismatches reject the snapshot so old or corrupt data can never render under the wrong heading. `readScanSnapshots` applies the same guard to the GET envelope, skips invalid entries, and reports `malformed` (while keeping valid methods) so the page can warn.

**Client-side copy.** `buildScanSnapshot` (`src/ui/scan-snapshot-view.ts`) builds the same envelope locally from a successful `/api/scan` response for immediate display and the in-memory `snapshots[method]` map: response echoes are authoritative, request values fill omitted echo fields, `savedAt` is completion time. It strips transient `snapshotWarning` from `data` and keeps `warnings`; `collectScanWarnings` returns `data.warnings` followed by `snapshotWarning`. The authoritative persisted copy is the server's; a reload reads it back through `/api/scan/snapshots`, not localStorage. Hydration, method/scope/source transitions, manual scan, token guards and error retention are specified in `state-management.md`.

**Result context.** `anchorScanLabel(snapshot)` gives `锚点 YYYY-MM-DD HH:mm` when `anchorExplicit`, else `扫描时点 YYYY-MM-DD HH:mm`; `snapshotContextLabel(snapshot)` gives `扫描于 {scannedAt 本地时间} · {币安|OKX|Bitget} · {锚点|扫描时点 …}`. `scannedAt` always comes from the snapshot, never `Date.now()`; a restored result never reads as the relative word 「当前」. `CoinScanResults` takes an optional `snapshot` prop for this header line (rows still come from `result`); the line is prefixed with the snapshot's scope label (`加密` / `股票`) only for `shrink` — watch is cross-scope and heat is crypto-only, so those omit the scope prefix. App builds `HeatScanResults`' `label` from the snapshot. Venue/scope/time context uses the snapshot's own fields, not the live form controls.

**Heat chart review (12/29).** `HeatScanResults` accepts optional `onStartReview(queue)` and `onOpenReview(instrument, queue)` (plus the legacy `onOpenChart`). These are a transient chart-browsing overlay only: no server scan result, candidate order, threshold, scannedAt or snapshot schema changes. There is no conclusion column, per-coin verdict, round count, progress persistence or localStorage key; the user explicitly removed the verdict system. The review queue is the full current filter+sort result (`filteredRows.map(row => row.instrument)`), never the 20-row display cut; App freezes it in `useHeatReview` and renders the separate `HeatReviewDrawer` (not the main-rally `drawTarget` drawer). The drawer passes `candleSource = displayed snapshot.source` to `OtherCoinChart`, keeps its own timeframe, and moves to the next frozen-queue coin without leaving the drawer or issuing `/api/scan`; it has only position, coin/copy, timeframe, 「下一只」 and close. Lifecycle and identity rules live in `frontend/state-management.md`.

**资金面 + 市场温度 (12/29).** App passes `capitalFlowAnchor = new Date(scanResult.anchor).toISOString()` to `HeatScanResults`. The heat page renders `CapitalFlowBadge` beside the existing `MarketHeatView` under separate labels 资金面 / 市场温度. Capital flow reads the displayed snapshot's anchor, never the live form or `Date.now()`. The two readings are independent context only: no composite heat score, no formula/threshold/candidate-order change, and no new snapshot field or API beyond the existing `/api/capital-flow` read.

Not saved in a snapshot: leader/demoted marks (existing localStorage lists, applied at render), expanded rows / 「显示更多」, heat activity sorting/filters, the selected AI run (its own pointer), and `reviewMode`.

## 4. Validation & Error Matrix

| Condition | Error |
| --- | --- |
| non-GET method | 405 |
| `method` not in {`shrink`,`watch`,`box`,`heat`} | 400 `Unsupported scan method` |
| `topN` present and `< 1` | 400 `Invalid scan parameters` (shrink/box only; watch never reads it) |
| `anchor` present and `<= 0` | 400 `Invalid scan parameters` |
| `minQuoteVolume24h < 0` | 400 `Invalid scan parameters` (shrink/box only; watch never reads it) |
| `method=watch` and a marked instrument the source cannot resolve | **no error** — the instrument is reported in `missingInstruments`; the watch still answers 200 |
| `method=watch` and a closed market / the other scope | **no error** — watch crosses scopes and includes closed markets by design |
| `source` absent or not one of `binance`/`okx`/`bitget` | **no error** — falls back to the server startup source |
| Binance/OKX tickers or candlestick fetch fails | 502 with readable message |
| A single instrument's candle fetch fails (timeout / network / exchange business error) | **no error** — the instrument is skipped and echoed in `failedInstruments`; the scan still answers 200 |
| The IP is banned (gate reason `418`) during a scan | 502 — the whole scan aborts instead of skipping instruments (firing more requests prolongs the ban) |
| The ticker snapshot itself fails | 502 — there is no pool to scan |
| non-GET `/api/scan/snapshots` | 405 `{ error: 'Method not allowed' }`; store is not read |
| `/api/scan/snapshots` store read fails | 500 `{ error: 'Failed to load scan snapshots' }`; no state change; UI degrades to an empty snapshot map + warning and manual scan still works |
| A persisted row has bad JSON / old version / fails the guard / payload method differs from its primary key | skipped by the store; other methods still return; read never deletes the row and never answers 500 |
| A successful shrink/watch/heat scan cannot save its snapshot (SQLite error or guard rejects it) | 200 with the computed result + transient `snapshotWarning`; previous snapshot row untouched |
| `method=box` | 200 as before; never saved as a snapshot |
| `scan_snapshots` has no row for a method / all rows invalid | 200 with fewer (or no) methods; UI shows the empty state/default form; manual scan available |

## 5. Good/Base/Bad Cases

- **Good (scan)**: a coin whose 23-day 1D window is tight and drift-free relative to the pool AND whose whole-series position clears the floor becomes a row; if the user drew a line on it, the row additionally reports the 距线 with a three-tier state scaled by that coin's own volatility. **Good (watch)**: a coin the user marked weeks ago that has since started trending — it FAILS the coarse screen but still heads the watch list, with its 距线 readings updated.
- **Base**: a coin with no drawn line shows `—` in the scan's 距线 column and still occupies a row (行入选 is the screen, not the line); a marked coin whose line timeframes all lack candles (a closed market overnight, say) reports `null` alerts — never a faked "far". A tiny pool degenerates the percentile cuts to "nobody passes" (property of the percentile form, not a bug).
- **Bad**: a 1D-trending coin never becomes a scan row even when its 5m is quiet (the screen judges the DAILY window); a coin hugging its series' absolute bottom is dropped by the position floor even though its 23-day box is the tightest in the pool; a marked coin whose candle fetch failed loses its watch ROW instead of reporting a half-measured distance; and an unresolvable marked coin (wrong source) appears in `missingInstruments`, not as a silent omission.
- **Good (snapshot restore)**: a successful shrink scan with an explicit anchor is saved; after a reload, entering 选品 reads it via `GET /api/scan/snapshots` (no `/api/scan`), restores scope/source/`topN`/`minQuoteVolume24h`/`anchorInput`, and renders `扫描于 … · 来源 · 锚点 …`. **Base**: a realtime scan (`anchorExplicit=false`) restores with an empty anchor input and 「扫描时点」; a failed rescan keeps the old snapshot and result; a corrupt row for one method empties only that method. **Bad**: auto-scanning during hydration, restoring `anchorInput` from a realtime numeric anchor, saving `box`, persisting `snapshotWarning`, inferring `anchorExplicit` from `anchor === now`, or showing a restored result with 「当前」 / the live form's source.

## 6. Tests Required

- `tests/coin-scan-coarse.test.ts` — the pure coarse screen:
  - `coarseStructure`: measures exactly the newest `T` bars (a 30-bar series whose first 7 bars are wild measures 0.02 at T=23 and 0.51 at T=30); order-insensitive; `netPct` is direction-free while `rangePct` divides by the LAST close (so rising and falling windows differ there on purpose); **`posRange` reads the WHOLE series, not the window** (10 bars at the bottom + 23 flat bars → `rangePct` 0.02 while `posRange` ≈ 0.989 where the window's own range would read 0.5, 10/13) and a zero-height series (`maxHigh === minLow`) reads **0.5** instead of dividing by zero and still clears the floor; `null` for < T bars (次新币), non-positive prices and non-finite input; and the measure is purely arithmetic — it never consults any detector.
  - `coarseScreen`: rank cuts are `floor(q·N)` on a 20-name pool (14 range / 9 net, 9 pass); the cuts are the POOL's own values, recomputed per pool (two pools in the same order but on a 10× scale pass identically while the thresholds scale); a TIE GROUP takes its MOST CONSERVATIVE rank, so 19 identical members all fail; the boundary is `≤` (rank 5 passes with cut 5, rank 6 does not); **the ABSOLUTE position floor is applied on top of the two percentile cuts and is the only gate that is not derived from the pool** (20-name pool where 3 names clear both rank cuts and differ only in `posRange` → exactly 0.03 passes, 0.029 and 0.0 fail, and setting `posRangeFloor: -1` restores all three, 10/13); an unmeasurable member is excluded from `N` and never passes; a pool too small for the cut degenerates to `nobody passes` (cut 0, threshold `-Infinity`); the defaults are the three documented constants plus `posRangeFloor` 0.03.
- `tests/coin-scan-service.test.ts` — the **画线板隔离 block (10/26)**: a `review`-board line is never measured (row survives with null alerts and zero drawn fields), a `scan`-board line is measured and stamps `drawnLineCount`/`drawnTimeframes`, and the watch list ignores `review`-board lines. Aggregation: **row inclusion is the coarse screen** (a 1D-trending coin is dropped even when its 5m is drawn on; a coarse-tight coin with no drawn line still gets a row; **a coin hugging its series' absolute bottom is dropped even though its 23-day window is the TIGHTEST box in the pool — and it still pays exactly one request**, 10/13); **line-timeframe fetching** (1D for all candidates, a second timeframe ONLY for instruments that drew a line on it); the `coarse` echo (`poolSize`, `candidates`, thresholds, `posRange` per row); `topN` as a CAP; the volume floor filters before the screen; uniform window (limit 100 / 200 for gated), forming bar dropped by time, `change24h`/`lastPrice` carried, sort by `closestRatio` (closest-to-line first, no-line rows sink), past anchor echoed, insufficient history → empty, rate-limit warnings, session gating, session-only series, per-class window, `metadataUnavailable`; the 10/13 fetch-failure isolation (stage-1 absorbed / stage-2 row dropped / 418 aborts); and the 10/21 距线 matching + cross-venue scaling blocks (OKX-name lines match by canonical name; refPrice-based rescaling; degraded lines measured unscaled with notes). Plus the **标线监控 block (10/21)**: rows include coarse-REJECTED marked coins (contrasted against a same-pool candidate scan), closed-market marked coins stay, unresolvable marked instruments are reported in `missingInstruments` (its own channel), sort by closest line, fetch-failure row drop, 418 abort, byte-identical `levelAlerts` between the two views at the same anchor, and the anchor echo/refresh rule.
- `tests/market-session.test.ts` — session math: the 04:00–20:00 US window incl. the DST switch, weekends, NYSE holidays/early closes, HK/KR/CN windows, ungated classes, the current-year coverage assertion, and `isCandleInSession` (edge candles that only partly overlap, the UTC-aligned daily candles that would all be dropped by an open-time test, and ungated classes that never lose a candle).
- `tests/scan-pool.test.ts` — `isScannable`: crypto/commodity/US/KR in; HK/CN/pre-IPO out; unclassified in.
- `tests/scan-scope.test.ts` — `ScanScope` narrowing, `scanScopeOf` (US/KR → equity, everything else incl. unclassified → crypto), `MarketDataSource` guards (`isMarketDataSource` accepts the three literals, rejects others), the `defaultScanParams` matrix (binance 10M/10M, bitget 100k/3M, okx 1M/1M — **all floors positive, no `topN` default**), and the coarse constants (`T` 23, `qR` ≈ 0.7371 > `qN` ≈ 0.4849, both inside (0,1), plus `COARSE_POS_RANGE_FLOOR` 0.03 asserted to be a fixed near-zero rail rather than a percentile).
- `tests/coin-scan-panel.test.tsx` — the controlled form only (12/28): current scope/source marked and all choices offered; 热度 offered only in crypto; controlled shrink values + anchor rendered; shrink-only inputs hidden for watch/heat while the anchor input stays; every edit reported through its callback (scope / source / method / `topN` / `minQuoteVolume24h` / anchor) without re-reporting the already-selected value; `onScan` called once and the button disabled as 「扫描中…」 while scanning; controlled error/warning lines rendered and the panel never calls `fetch`; the plain-language guidance stays. Stateful scan behavior that used to live here — config bootstrap, scope defaults/reset, request construction, method switch — now belongs to `useScanWorkspace` and is covered by `tests/use-scan-workspace.test.tsx`.
- `tests/coin-scan-results.test.tsx` — the results surface: the skipped-instrument hint stays inside the detail header, the grid keeps exactly two top-level children, the server order is rendered as-is, and manual demotion sinks/greys rows without re-ranking. The 日线表现 column renders `${windowDays} 日振幅 / ${windowDays} 日变动 / 历史价格位置` with this scan's cuts preserved, and the labels follow a changed `windowDays` rather than hardcoding 23. The 「指标怎么算？」 `<details>` starts closed, opens on click, explains the current fetched-series boundary (never “全部历史”), dynamic cuts, typical volatility, direction signs and the 0.5× / 1× thresholds. 离我画的线 uses the three visible labels 很近 / 较近 / 还远 and the expanded row exposes K 线周期 / 现价距画线 / 近期典型波动 / 相当于几倍波动 / 状态. The shrink summary reads 扫描 → 符合横盘条件 → 靠近画线. Plus the two report channels staying separate (10/13): a response carrying both lists renders TWO hints in order (closed markets first, then fetch failures), and a clean response renders only the closed-market one. Plus the watch view: a `LevelWatchResponse` renders a 「标线监控」 header with 监控/靠近画线 counts, no coarse measures, no candidates or metric-help line, a working distance column, and its own missing-instruments hint. Plus 12/28 snapshot context: the line lives inside the existing header and reads scope / source / `scannedAt` / 锚点 or 扫描时点 from the supplied snapshot (never 「当前」), the scope prefix appears only for shrink, and standalone callers without a snapshot render no context line.
- `tests/binance-candles.test.ts` — cache freshness: a stale "now" cache is refreshed; a fresh "now" cache is reused; a historical anchor always reuses the cache.
- `tests/scan-snapshot.test.ts` — the domain guard: accepts valid snapshots for all three methods; rejects wrong version / scope / source / anchor / `anchorExplicit`; rejects method–data mismatches and mismatched response context; `readScanSnapshots` keeps valid entries, skips bad ones and flags a malformed envelope/entry.
- `tests/scan-snapshot-store.test.ts` — the SQLite store: WAL + creates only its own table; round-trips all three methods after reopening; overwrites only the same method (one row each); skips corrupt JSON / wrong column or payload version / guard failure / method mismatch without deleting, keeping the other methods; refuses invalid saves and keeps the existing row; propagates write failures and tolerates repeated `close()`.
- `tests/scan-snapshot-view.test.ts` — pure view helpers: local `datetime-local` formatting/fallback; 「锚点」 vs 「扫描时点」 (never 「当前」); context from `scannedAt` + source; `formFromSnapshot` (shrink cap/volume, empty cap, realtime empty anchor, watch/heat defaults, equity-heat normalization); initial-method selection precedence and savedAt ordering; hydration; `buildScanSnapshot` (guard-valid response, explicit anchor, response echo precedence, warning stripping, minimal-response fallback); `collectScanWarnings`.
- `tests/use-scan-workspace.test.tsx` — hook behavior: hydration restores form/result/source/scope without `/api/scan`; realtime snapshot leaves `anchorInput` empty; stored-method precedence; config fallback; failed/malformed snapshot reads degrade with a warning and still scan; inactive stays idle; leaving/re-entering keeps state; StrictMode replay; unavailable localStorage; method/scope/source transitions keep the snapshot map; manual scan query/validation/warnings; failed scan keeps the old result; stale-response and per-method token guards; late response after unmount.
- `tests/scan-routes.test.ts` — route contract: registration order `config → snapshots → scan → market-heat`; GET snapshots body + 405 for non-GET; read failure 500; shrink/watch/heat snapshots built from server-resolved values; `anchorExplicit` from request (explicit anchor equal to now is still explicit; bogus anchor = absent); heat `scannedAt` + save + bare `/api/market-heat`; box never saved; failures/400 never save; save-failure `snapshotWarning` for all three methods; real SQLite round trip, per-method replacement, old-row retention and read 500 after close.
- `tests/app-scan-persistence.test.tsx` — App integration: entering 选品 restores the last snapshot/form/context without `/api/scan`; switching per-method snapshots and a failed manual rescan keep the old result; a stored AI run pointer restores that run via GET only (no create, no scan).

## 7. Wrong vs Correct

#### Wrong

```ts
// Old model: geometric swing triangles + a coin-own "typical volatility" baseline.
const structure = probeStructure(completed, { …slopeTolerance, touchMin, priorAmplitude… });
// → triangle labels misled the user; coinVol baseline felt opaque and unused.
```

```ts
// Position as a SCREEN: percentile it like the other two, or raise the floor until
// it removes "bad-looking" coins.
const posRangeFloor = percentile(pool, 0.05);   // ← decays & re-selects with the pool
const PASSING_FLOOR = 0.15;                     // ← measured: costs labels (RIVER/BLESS 0.063)
// → position alone is not separable (正 0.063…0.766, 负两侧都有); anything stronger
//   drops approved labels and still misses REZ/RE.
```

#### Correct

```ts
// The user draws the lines; the scan only measures the distance, scaled by the
// coin's own volatility (see `level-alert.ts`). No structure is ever detected.
const alert = levelAlert(completed, scaledLines, at, scaleStartIndex(completed, scaledLines));
// → distancePct + scalePct + ratio + 贴近/接近/远, for the line the USER drew.
```

```ts
// The position floor is a near-zero ABSOLUTE rail: only "趴在绝对底部" (still
// falling) is excluded, everything else is left to the user's drawn lines.
const { passes } = coarseScreen(measures, DEFAULT_COARSE_PARAMS);  // posRangeFloor: 0.03
// → 全池 ≈97.6% 通过, R1 206→201, 剔 CYS/TUT/BEAT/DEXE, 不伤任何正样本.
```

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

#### Correct

```ts
// Hydration only reads; the displayed snapshot owns its context.
const snapshots = await fetch('/api/scan/snapshots').then((r) => r.json());
<p>{snapshotContextLabel(displayed)}</p>  // 扫描于 <scannedAt> · <source> · <锚点|扫描时点>
```

```ts
// The route knows the request: a valid explicit anchor is explicit even if it equals now.
const anchor = parseOptionalNumber(url.searchParams.get('anchor')); // > 0 validated
const anchorExplicit = anchor !== undefined;
```

## Design Decisions

> The entries below are dated history. Those describing the convergence detector
> (`detectConvergence`, score, containment, per-timeframe thresholds) document code
> that was DELETED on 10/20 — they are kept because they record why the automatic
> approach was abandoned and must not be re-attempted; see the 10/20/10/21 entries
> for what replaced it (user-drawn lines + 距线 + 标线监控).

### Volatility shrink replaces swing geometry (8/13)

The fractal triangle detector (swing points, backscan, geometry classification) was removed. It produced labels (三角) that misdescribed what are really volatility convergences (e.g. BR 5m/15m are calm bands, not wedges) and the user rejected the concept outright. The scan now answers one question per timeframe: is the recent band quieter than the stretch before it?

### Everything relative to the preceding stretch — no coin-own baseline (8/13)

No `coinVol` "typical volatility" and no absolute thresholds: every measure is a ratio of the band to the same-length preceding segment. Rationale: each coin's volatility differs (BTC ~0.15% per 5m bar vs a small cap ~5%), so an absolute "how big is a bar" test is meaningless; and the user explicitly dropped the coin-own baseline as opaque. The lookback window is also uniform across timeframes (100 bars) per user decision.

### Calm-dominant score with a strict default threshold

`score = 0.7 × relativeCalm + 0.3 × length` — the degree of the shrink drives the score; length is a maturity bonus. The UI default minScore (0.7) surfaces only strong contractions; mild real shrinks score ~0.5-0.6 and are hidden until the knob is lowered. The previous length-dominant formula (`0.85×length`) let any long mediocre band score ~0.9 — that inflation is gone.

> **Superseded 09/20** — the length term was removed entirely, and the UI default threshold was re-read as 0.6 (the "0.7" in this entry was stale; see the next entry).

### Score is the shrink depth alone (09/20)

The length term was removed: `score = relativeCalm = clamp01(1 - runMed/preMed)`. The reason is that `clamp01(runLen / lengthScale)` **cannot do the job it was kept for**. With `lengthScale = 16` it is a constant `1.0` for every band of 16 bars or more — so it never ranked two long bands against each other ("maturity bonus" was unachievable) — and it is strictly below 1.0 for shorter bands, so its only observable effect was to push SHORT bands down. That is precisely backwards for a scan whose point is to surface convergence EARLY: at `minScore 0.6` the old formula demanded `calm ≥ 0.723` from a 5-bar band but only `0.429` from a 16-bar band, so "quiet for 5 bars but 4× quieter than before" scored below "quiet for 16 bars but merely half as quiet".

Threshold calibration is offline only (the local `data/review.sqlite` candle cache; repeated Binance probing had triggered HTTP 418). Measured over 86 USDT instruments × 5 timeframes = 352 windows, three thresholds were compared for the new score, with the OLD formula frozen as a mirror:

| threshold | qualified | early (<16 bars) | added | dropped |
| --- | --- | --- | --- | --- |
| 0.43 (old formula's long-band equivalent) | 87 | 64 | +52 | **0** (superset) |
| 0.50 | 54 | 45 | +34 | 15 |
| **0.60 (chosen)** | **19** | **15** | **+8** | **24** |
| old baseline (0.7/0.3 + 0.6) | 35 | 9 | — | — |

The superset property is provable and was measured: old-qualified ⟹ `calm ≥ (0.6 − 0.3L)/0.7 ≥ 0.4286`, so a 0.43 threshold cannot lose a single existing result. It was **rejected anyway** in favour of 0.60 — a purer list (宁少勿滥) at the cost of dropping 24 of the 35 existing results. **That churn is expected, not a regression**: any future reader seeing the list shrink by two thirds should read this entry rather than hunt for a bug. The numeric default happened to stay `0.6`, so the panel needed no change.

Two consequences to keep in mind:

- **The chosen band gets systematically shorter** — median band length went from 17 bars to 6 (measured). `minRun` therefore became load-bearing, but raising it was measured and **rejected**: at `minRun ≥ 8` the early-stage gain collapses to zero, 5m goes to zero rows and 1D to one or none. Short bands are the price of early detection, accepted deliberately (the user's stance: what a convergence is worth depends on WHERE it happened, not how long it lasted).
- The volatility measures were left untouched, so a band that still qualifies scores exactly as its shrink depth — no separate re-calibration of `flatRatio` / `convergenceRatio` / the 10% containment tolerance was needed.

Numbers, probes and the frozen old-formula mirror live in `09-20-early-convergence-calibration/research/` (`threshold-calibration.md`, `minrun-sweep.md`, `applied-measurement.md`). The probe also cross-checks the shipped `detectConvergence` against the calibrated mirror: 0 mismatches over 352 windows.

### Flatness gate doubles as the crash-pause rejection

The band must be a quiet horizontal band (edge drift ≤ 2× its own noise). Beyond rejecting trends, this also rejects the wide post-dump bands (CBRS 大跌后喘息) whose edges drift too much — so the pure band-vs-preceding rule does not flood the scan with crash-aftermaths.

Measured 09/20: flatness was ALSO the de-facto breakout filter all along — appending one legal upside breakout bar to a converging series makes every candidate band fail the flatness gate (edge drift 0.099–0.229 against `flatTol = 2 × runMed = 0.020`), so "a broken-out coin drops off the list" held even while the containment gate was dead code (next entry).

### Containment must exclude the bar it tests (09/20)

The containment gate spent its whole life as dead code. The band always ends at the last bar, and a real candle's close always lies inside its own `[low, high]`, so `min(band.low) <= lastPrice <= max(band.high)` held by construction and the gate could never reject anything. Measured over 60 crypto instruments × 5 timeframes: **0 rejections out of 28200 candidate bands**. Two consequences: the breakout protection silently fell through to the flatness gate, and the only test covering containment could reach it solely by supplying an impossible candle (`high 100.5` with `close 130`).

Fix: the confirmed range is now built from the band's first `runLen - CONVERGENCE_CONFIRMED_TAIL` bars (`CONVERGENCE_CONFIRMED_TAIL = 1`), and `position` reads that same range — one range, one meaning (`src/domain/coin-scan.ts`). The volatility measures (`runMed` / `preMed` / edge drift) deliberately keep the FULL band: they measure "how quiet is it now" and must include the newest bar, whereas the range is a judgement BASELINE and must not contain the object it judges. Keeping the volatility measures unchanged also means a band that still passes scored exactly as before *this* fix, which is what makes the impact measurable (the SCORE formula itself changed separately, later on 09/20 — see "Score is the shrink depth alone (09/20)").

Measured impact (60 crypto instruments × 5 timeframes, `minScore 0.6`, four independent samples): containment rejections **0 → 103~155**, coins on the list Δ ∈ {0, −1}, qualified (coin × timeframe) pairs Δ ∈ {0, −2}. So this is a correctness/semantics fix, not a tightening — real breakouts were already caught by flatness. `research/containment-delta.md` in `09-20-shrink-containment-breakout` holds the numbers, and also records the one user-visible side effect: the panel's 「位置」 percentage (`CoinScanPanel.tsx`, `position × 100`) is unchanged for 36 of 41 qualified rows, moves by up to 25 points on 5, and can read exactly 0%/100% where the newest bar left the confirmed range but stayed inside the tolerance (the pre-existing `clamp01`).

### Sub-modules split the POOL, not the data source (09/16)

Both scopes read Binance USDT-M candles; what differs is the universe and the session semantics. The split is driven by a measurement: with one merged pool ranked by 24h quote volume, **19 of the top 60 slots** went to TradFi contracts (MUUSDT 310M, MSTRUSDT 225M, SAMSUNGUSDT 140M…), crowding live crypto out of the scan. It also keeps the crypto scope free of session math — it never drops a candle and never consults a calendar. `ReviewMode` stays `'scan'` and the route stays `/api/scan`; only the labels (选品, 加密/股票) and the `scope` parameter are new, and the absent-scope path is byte-identical to the pre-09/16 behaviour.

### Session gating + session-only series: keep closed markets out of the scan (09/06, reworked 09/16)

Binance USDT-M lists 191 TradFi perpetuals (US/HK/KR/CN equities + commodities + pre-IPO). They print 24/7 candlesticks that simply go quiet when the underlying exchange is closed, so a volatility-shrink scan would otherwise flag a closed market as "extremely converged" — the result list filling with dormant NVDA/TSLA-style contracts. Gate order is 成交额门槛 → 池子策略 → 休市剔除 (a closed contract must not burn klines budget on the 1D stage). The domain is pure (`market-session.ts`): IANA-timezone windows + built-in NYSE holiday/early-close tables (maintained yearly, coverage asserted in tests), no calendar npm dependency. The market-heat module applies the same pool policy and gate (see `market-heat.md`).

09/16 rework, all measured (`09-16-coin-scan-equity-source/research/session-pollution-measurements.md`):

- **US window widened to 04:00–20:00 ET** — pre-market included. Measured: the 04:00 ET hour carries the highest non-regular volatility (MUUSDT median 5m range 0.222%, 3–4× the 17:00–19:00 ET trough), so the old 09:30–16:00 window was discarding the liveliest extended-session hour. The 20:00–04:00 overnight session stays closed.
- **Session-only series added** — a closed stretch must not be *measurable*, not merely *unlisted*. Measured on 1H: dropping untraded candles removes ~96 windows whose "convergence" was an artifact of the closed stretch, at the cost of changing the verdict on others (the relative band-vs-preceding test reads differently once both sides hold only traded bars). On 5m the filter is a no-op (the window rarely spans a closure).
- **Why a calendar and not a smarter source** (all verified): Yahoo's free chart API is the only free source covering US + Korean equities with pre/post bars, and it rate-limits after ~40 requests (429 for >15 min). Binance Stocks' real-session equity K-lines exist **only** as a live WebSocket feed (`{symbol}@kline_5m`, public) with no REST history and no 15m/4h; Binance equity perps are 24/5 in reality (only weekends collapse to 1–2% of peak volume, a US holiday keeps ~half), so "closed" cannot be derived from the data. Hong Kong / A-share / pre-IPO instruments are therefore out of the pool rather than guessed at.

### Pool size and level weighting (10/11) — pool part superseded 10/13

Trigger: STRKUSDT, which started a run in early October after a quiet late-September. Replaying the scan around 2026-09-29 showed the coin was missed by THREE independent gates, not one, so all three were revisited (user decisions):

1. **Pool was too small** — the scan pool is selected from the CURRENT 24h quote volume (the anchor only picks the candles), so at the time STRK sat at ~16.8M USDT, rank 169/740, while the top-60 cutoff that day was ~110M. `crypto.topN` was therefore raised **60 → 150**, reaching the mid-cap tier that only converges on 4H/1D. This adds LATENCY (~33s → ~82s cold, 1500 weight), not 418 risk — the shared 110ms pacer still caps the process at ~1090 weight/min.

   > **Superseded 10/13** — 150 ranks still far too high: the user-approved labels sit as deep as #319. `topN` is no longer a gate at all (the pool is the whole scope universe) and the volume floor is a low rail; see "The pool is the whole scope universe, screened on 1D percentiles (10/13)". The measurement above is kept as the reason the raised cut was NOT enough, not as a description of current behaviour.
2. **The threshold ignored the level** — STRK's service-口径 1D score at 12:00Z was **0.5522**, short of the flat 0.6 bar, while its 4H was 0.4424. A single knob is kept (the UI still has exactly one 结构强度阈值 input) but it is now shifted per level by `TIMEFRAME_SCORE_OFFSET` (4H −0.05, 1D −0.10), so at 0.6 the 1D bar is 0.50 and STRK qualifies. `-0.10` rather than `-0.05` on purpose: 0.5522 against a 0.55 bar would be razor-thin.
3. **Ordering buried the rare setup** — the sort was `qualifiedCount` first, which ranks "5m+15m+1H converged" above "1D converged". Order is now **highest qualified level** first, then count, then score.

The key boundary kept intact: `score` itself is UNCHANGED — no level term was added back (that would re-litigate 09/20). The level is expressed through the THRESHOLD and the ORDER only, so the 强度分 column still reports the raw shrink depth.

Expected, not a regression: the list gets longer (a 1D/4H-only convergence now qualifies) and the order changes for existing rows. Both are the point of the change.

### Per-request source and per-source volume floor (10/12)

Trigger: the scan's default source moved to Bitget, and the pool visibly collapsed. Measured 2026-10-12, Bitget's 24h quote volume on overlapping instruments is ≈**0.10** of Binance's, so Binance's `10_000_000` floor — a no-op on Binance, where 189 instruments clear it and `topN` (top-150 cutoff ≈15.7M) binds first — left Bitget with only **33** crypto instruments (top-150 cutoff ≈0.75M) and **12** equity ones. The floor, not `topN`, was deciding the pool.

Two coupled decisions:

1. **The floor is source × scope.** Originally it had to stay BELOW that venue's own `topN` cutoff so `topN` remained the only hard gate. `defaultScanParams(source, scope)` returns:

   | source | scope | minQuoteVolume24h (10/13) |
   | --- | --- | --- |
   | binance | crypto / equity | 10_000_000 / 10_000_000 |
   | bitget | crypto / equity | **100_000** / 3_000_000 |
   | okx | crypto / equity | 1_000_000 / 1_000_000 |

   Measured 10/12 for the original values (Bitget crypto 189 ≥ 0.5M vs the top-150 cutoff 0.75M; Bitget equity 36 ≥ 3M vs the top-30 cutoff 3.86M; OKX 232 ≥ 1M vs 2.81M). **Bitget crypto was lowered 500_000 → 100_000 on 10/13**, because with `topN` gone the floor is a rail, and at 500k it was still SELECTING: it kept only 224 of the 465 crypto contracts and dropped KAVA (287k), CATI (245k) and ACE (433k) — three of the eight user-approved labels (BLESS at 493k only just cleared). At 100_000 the pool is 408 of 465 and every approved label has ≥2.4× headroom. OKX lists no RWA/equity contracts and classifies nothing, so its equity scope is empty and its floor is a placeholder for symmetry.

2. **The source is a REQUEST param, not a startup binding.** `MARKET_DATA_SOURCE` / the plugin option now only set the default. `/api/scan` resolves `source` per request and picks a pre-built `{ tickerSource, candleSource, gate }` trio plus that source's `CoinScanService` / `MarketHeatService`. The panel's 行情源 selector (币安 / OKX / Bitget) initialises from `GET /api/scan/config` (the startup source) and sends `source` with every scan; switching it re-derives `minQuoteVolume24h` (and clears the `扫描数量` cap) from `defaultScanParams`. The `/api/market-heat` route (the review 市场热度 popover) deliberately stays on the startup source.

An illegal `MARKET_DATA_SOURCE` now degrades to Bitget (was Binance), so "no source" and "bad source" mean the same thing.

### The pool is the whole scope universe, screened on 1D percentiles (10/13)
Trigger: the calibration for "1D 粗筛 + 小级别绝对收敛" found the real bottleneck was not the detector but the **scan pool**. Of the 8 labels the user approved as "structurally good" (2026-10-12 判读), four were unreachable at ANY detector quality because their 24h-volume ranks sit far below the top-150 cutoff — measured 10/13 on Bitget crypto: BLESS #224 (493k), ACE #247 (433k), KAVA #298 (287k), CATI #319 (245k). Only PROM/RIVER/BGB/TRX ever reached the scan. The user therefore approved scanning the WHOLE crypto universe, and the pool definition changed as follows:

- **`topN` stops being a gate.** Defaults carry no `topN`; the pool is the whole open universe of the scope. The parameter survives as an optional CAP (上限保护) the panel can set — when it is present it must still be `>= 1`, because `0` would silently scan nothing. This SUPERSEDES the 10/11 "raise topN 60 → 150" decision (kept above with a note): the tier that cut reached was still ~150 ranks too high.
- **The volume floor becomes a low rail.** Its only job is to keep empty/dust contracts out of the candle budget. Bitget crypto 500_000 → 100_000 (see the 10/12 section) — at 500k the floor itself was hiding KAVA/CATI/ACE.
- **The row criterion moves to a pool-relative 1D coarse screen** (盘得够久 + 收住了 + 不在趋势中): the newest 23 1D bars, `rangePct` and `|netPct|` ranked INSIDE the current pool, keep the lowest `qR` / `qN` fraction. Constants live in `scan-scope.ts`; the cuts are recomputed every scan. The full definition is in "Algorithm: 1D coarse screen". `minScore` and the per-timeframe convergence machinery are untouched — they still describe each survivor's structure, they just no longer decide inclusion.
- **Two-stage fetching keeps the expanded pool affordable**: 1D for every candidate, the other four timeframes only for the survivors. Measured 10/13 live: 408 candidates → 407 measurable → 179 rows (44.0%) → **1124 requests in 58s** (vs 750 ≈82s for the old top-150 cold scan), the same order as before.

Verified on real data (10/13, Bitget crypto, live) — and this is the part a future reader must not misread:

- **Pool membership is fixed.** All four formerly-unreachable labels are IN the candidate pool (and SYN, a negative, is in it too — it is rejected by the screen, not by the pool).
- **The screen reproduces its calibration exactly.** Rolling the same fetched 1D series back day by day (d1..d8) gives 7/7 covered labels with **0 negative-label contamination**, which is precisely what `research/coarse-1d-percentile.md` reported for the 465-pool calibration at `T=23/0.7371/0.4849`.
- **Known residual — component drift, NOT a defect.** Membership decays with the anchor: measured over 15 anchors the coverage is 7/7 for d1–d8, 6/7 at d9, then 6/7 with WLD (the one borderline negative) entering at d11–d13 and 3/7 at d14. The newest live anchor (d0) covers **5/7** (PROM/RIVER/KAVA/BGB/TRX) with 0 negatives: the extra day of data widened CATI's drift to 11.6% and BLESS's to 10.6% against a cut of 9.7% (they PASS at d1, where the same windows measured 5.7% / 9.2%). This is the drift the percentile form does NOT remove (it only removes pool-RATE decay), it is documented in the calibration, and it is what the small-timeframe stage is for.
- **ACE is not covered, by decision.** Its 23-day range sits at the pool's 74th percentile and its drift is far outside the net gate — a structural mismatch, confirmed by the user, deliberately NOT bought back by loosening a threshold (8/8 coverage was measured to cost pool rate 44% → 61.8% AND to admit WLD/MOVR).

### The R1 position floor — the one ABSOLUTE gate in the coarse screen (10/13)

Trigger: sampling the real output showed a batch of false positives the user described uniformly ("CYS/TUT/BEAT/ONG/DEXE/REZ/RE — 下跌没走完、盘整时间不充分"). Five rounds of trying to scalarize "盘整时间相对跌幅" / "走出趋势" / "前置方向" had all failed (each either missed labels or degenerated to "everyone passes"), so this was the last attempt and it succeeded only in its weakest form.

What was measured (`research/stage2-position-direction.md`, all on the 465-name snapshot the labels came from):

- **The label spread kills any real position gate.** Positive `posRange` runs 0.063 (RIVER/BLESS) … 0.766 (CATI) while negatives sit on BOTH sides (BEAT 0.002 below RIVER, BTW 0.954 above CATI). Single-dimension `posRange ≥ 0.10` passes **90.7%** of the pool — "人人有", AUC(8正 vs 16负) **0.359**. A position-only, or position+direction, criterion therefore cannot separate; the 394 "8/0" ≤3-condition boxes that a search finds collapse one day forward (8→6 positives, 0→5 negatives) and are snapshot fits, not signal.
- **What DOES survive is a near-zero rail.** Inside the R1 sub-pool, `posRange ≥ 0.03` drops **5 of 206** rows — 4 of them exactly the user-named dumps CYS/TUT/BEAT/DEXE (hypergeometric **p ≈ 1e-4**) — while removing **no** approved label. Pool pass rate ≈ **97.6%** (≥0.063 would still be 94.2%), i.e. it shrinks nothing measurable.
- **It is stable where the fancy rules were not**: over 21 anchors the R1 ∧ floor combination holds 5–7 of the 7 reachable labels with a **constant** 2 negative strays (REZ/RE), which the user accepted as remaining manual-judgement work.

Verified on the shipped code (`.scratch/pos-range-check.ts`, which calls `coarseStructure`/`coarseScreen` from `src/` and only swaps the `posRangeFloor` parameter to show "before"):

| data set | pool | R1 before | R1 after | removed | approved labels kept | named dumps removed |
| --- | --- | --- | --- | --- | --- | --- |
| 10/10 snapshot (the one the labels came from) | 465 → 464 measurable | 208 | **203** | 5 (BEAT/CYS/DEXE/PRL/TUT) | 7/8 (ACE never in R1, by decision) | **4/4** |
| 10/14 live Bitget 1D | 408 → 407 measurable | 180 | **173** | 7 (BEAT/CYS/DEXE/PRL/SLX/SQD/TUT) | 5/8 (CATI/BLESS/ACE drifted out of R1 by the documented component drift) | **4/4** |

(The snapshot's "before" count reads 208 rather than the 206 in `research/stage2-position-direction.md` §5.3 — that script used its own `pctRanks`, while the shipped rank rule makes a tie group take its MAXIMUM rank, worth ±2 at the cut. The −5 delta and the identity of the removed names are identical either way, which is what the note above is about.)

Whole-pool pass rate of the floor alone: **97.63%** snapshot / **96.31%** live — it is a patch, not a screen. In both runs **no approved label was removed by the floor** (RIVER/BLESS sat closest at 0.048–0.063 vs the 0.03 rail), and the negatives left inside R1 were REZ/RE (±ONG live), exactly as the calibration predicted.

⇒ Shipped as `COARSE_POS_RANGE_FLOOR = 0.03` inside the same pass condition (an absolute rail next to the two pool-relative cuts), with `posRange` on `coarseStructure`/`CoarseRow` and rendered as 位 in the panel's 结构 column. **R1 is final**: no further structure criterion is to be automated. The small-timeframe stage was ALSO calibrated and came out **negative**, so it is NOT the place to push precision either: per-timeframe "absolute convergence" (small body / narrow range) has no discriminating power — whole-pool pass rates **52–96%** ("everyone has a narrow range"), and the two quietest instruments in the whole 465 pool are BGB and TRX, i.e. approved labels; "position in the box + preceding direction" is **mathematically non-separable** (approved labels span 0.063…0.766, negatives sit on BOTH sides). Precision beyond this rail is therefore the panel's manual 降权 and the user's eye — **not another gate**.

> **Do NOT re-attempt scalarizing the user's "structure" judgement.** Six rules were tried (10/13) and every one failed — each either missed approved labels or degenerated to "everyone passes" (pool pass 44.7%–96%): (1) impulse-anchored band + shrinking volatility (overfit — 0 of 28.4M parameter sets separated the labels); (2) big move + proportionate consolidation + swing triangle (7/9 at best; ACE/SYN contradictory); (3) "trend walked out" + triangle-vs-box typology (6/8, or 66.7% pool when forced to 8/8); (4) stopped-falling + decent rebound + consolidation (rebound direction came out **reversed**: negatives 448% vs positives 107%); (5) consolidation-length-over-decline ratio (labels overlap; exhaustive 17×1D + 14-pair×2D searches found NO rule reaching 6/7 approved ∧ 0 of the 7 newly-named negatives); (6) position + preceding direction (non-separable). The judgement is visual/holistic — new "this isn't a good structure" feedback is a **manual-tagging input, not a missing scalar**. See the "Algorithm: 1D coarse screen" section for the exact definition, the whole-series window and the degenerate cases.

### 距你标的线: units, matching and the cross-venue price basis (10/21)

The scan measures "how far is the price from the level the USER drew" (`src/domain/level-alert.ts`). Three things had to be fixed before that number meant anything:

1. **Time units.** A drawing's points carry **seconds** (`lightweight-charts`' `coordinateToTime` returns seconds) while a candlestick's `timestamp` is **milliseconds**. `LevelLine`'s endpoints are now `{ ms, price }` — the unit is fixed **in the type**, and the single conversion lives in `linesFromDrawings` (`pointTimeMs`: the product's `time` is seconds, the research annotations' `t` is already ms). Before the fix the ray interpolation subtracted seconds from milliseconds (1000× off → the distance was always -100% and the state always «far») and `scaleStartIndex` always found index 0 (so the volatility scale was the whole series' median instead of "the stretch after the ray's start").
2. **Matching.** A drawing is stored with the instrument of the chart it was drawn on — the trade review draws on OKX (`BTC-USDT-SWAP`) while the scan pool is Bitget/Binance (`BTCUSDT`). The scan groups the lines by the **canonical** name (`canonicalInstrument` in `src/domain/instrument-symbol.ts` — `BTC-USDT-SWAP` / `BTC-USDT` / `BTCUSDT` all → `BTCUSDT`). The canonical name is used for MATCHING ONLY: storage keys, API paths and display names are untouched.
3. **The price basis.** A level is drawn on ONE venue's chart and measured on ANOTHER venue's candles, so the two price bases have to be reconciled. Every drawing carries the optional `refPrice` / `refTime` (the close of the bar it was drawn on, in the drawing venue's basis) and the scan multiplies the level price by `sourceClose(refTime) / refPrice` before measuring (`levelScaleFactor`). **Degradation is deliberate**: no `refPrice` (levels drawn before 10/21) → factor 1; no source close at that instant → factor 1 + a note; a factor outside `[0.5, 2]` (a face-value rename, see the hard rule in `instrument-symbol.ts`) → factor 1 + a note. The reasons are reported in `levelScaleNotes` — a degraded level is still measured, but never silently.

### The level drawer follows the scan's venue (10/21)

The 选品 list's 「画线」 opens a chart so the user can draw a level. That chart must come from the **same venue the scan used**: the level's price and the scan's candles then share one price basis, and the cross-venue rescale (`levelScaleFactor`) is a fallback rather than the daily path.

- The panel reports its venue through `onSourceChange`; `App` owns `scanSource` and hands it to the drawer.
- The instrument is the scan row's own instrument — already that venue's symbol (`PEPEUSDT` for a Bitget scan, `1000PEPEUSDT` for a Binance one).
- **No face-value conversion is involved anywhere**: each venue names its own coins, and a screen only ever uses the symbols of the venue it reads.

### The 选品 list shows 20 rows, not 150 (10/21)

The coarse screen is deliberately WIDE (≈44% of the pool at the calibration point), so a live scan listed ~150 rows. The cut belongs to the **DISPLAY**, not to the screen: the percentile thresholds (`COARSE_SCREEN_PCT_RANGE` / `COARSE_SCREEN_PCT_NET` / `COARSE_POS_RANGE_FLOOR`) are the recall, and every attempt to tighten them dropped coins the user had already approved as "structurally good" (measured — `10-20-anomaly-level-tracker/research/screen-redo.md`: 5 tightening conditions, the best kept 1/9 of the wanted coins, the worst 0/9).

- `COLLAPSED_ROW_COUNT = 20` in `src/ui/CoinScanPanel.tsx`; the server still returns every survivor.
- The rows are already ordered by the server ("closest to the level you drew comes first"), so the first 20 are the 20 worth looking at.
- Manual demotion (降权) is applied **before** the cut: a coin the user explicitly pushed down must not hold one of the 20 slots.
- 「显示更多」 opens the rest; the header reports both numbers ("粗筛 N 个 · 显示 20 个").

### The 选品 module is a pipeline: 主升浪候选 + 标线监控 (10/21)

Trigger: the user rejected the method label 「距你标的线」 — the name described only the row's 距线 readout, not what the module is: 「算法找出觉得从一个关键高点回落的币…扫出来后我去标注他真正关键的压力位…然后后面就监控这些被我画了线的币」. Two decisions came out of it:

1. **Rename, not re-criterion.** The user confirmed the coarse screen's idea is right (「主要找的还是盘整有机会开主升浪的币」), so the screen, pool and defaults are UNTOUCHED — only the label changed to 「主升浪候选」 (what the scan looks for), and the wire key `shrink` stays (API stability; a label change is not a protocol change).
2. **标线监控 (`scanWatch`, `method=watch`) fills the real gap.** Row inclusion in the candidate scan IS the coarse screen, so a marked coin vanished from the list the day it stopped satisfying the 盘整 gates — exactly when it might be approaching the marked level. The watch view uses the OPPOSITE row criterion: every instrument with a drawn line (canonical matching, union across the five timeframes), regardless of screen, scope, volume floor or market hours. A marked instrument the current source cannot resolve is reported in `missingInstruments` — the user's reaction is "switch source", not "my coin vanished"; a fetch failure drops the row (`failedInstruments`), the same isolation rule as stage 2.

The two views SHARE the measurement and the sort key on purpose (`measureLevelAlert` / `closestRatio` in `coin-scan-service.ts`, extracted 10/21 from scanShrink's stage 2): a marked coin reads the same distance in both at the same anchor, asserted by a parity test. Auto-refresh/push alerting is deliberately NOT included — the watch view refreshes on click, like every scan.

### 画线板（board）：扫描只测选品抽屉的线 (10/26)

Trigger: the user reported drawer lines "missing" on reopen and read the 距线 column as algorithm-made. Diagnosis found the real split: drawings were stored under the drawing CHART's instrument name (review charts → OKX names, the drawer → scan-source names) while visibility matched the name EXACTLY and the scan matched CANONICALLY — so review lines leaked into the measurement while staying invisible in the drawer, and every 距线 number pointed at a line the user could not see.

Decisions:

1. **Two boards, stamped at save time.** `ChartDrawing.board` = `'scan'` (the 选品 level drawer) | `'review'` (trade review + free replay). Visibility is board-scoped and canonical WITHIN the board (`GET /api/drawings?instrument=…&board=…`, board required); the scan measures `listDrawingsByTimeframe(tf, 'scan')` only. The user's requirement (10/26): 「复盘的线和扫描的线是分开的，扫描只看选品画线出来的线」.
2. **「算法不定线」分工再确认.** The user floated algorithm-detected reference lines and dropped it (option A): the algorithm screens structure, the human draws the level, 距线 is the interface — every number must correspond to a line visible in the drawer. Algorithm levels are a possible FUTURE task, not part of this one.
3. **「已画」徽标.** Rows carry `drawnLineCount` / `drawnTimeframes` (derived from the drawn-line set, independent of measurement success — a closed-market marked row keeps its badge with `—` distances, distinguishable from "never marked"); the results table renders a `.coin-scan-drawn` badge next to the coin name.
4. **Legacy classification.** The `board` column migration defaults every pre-10/26 row to `'review'` and re-homes `trade_id IS NULL AND created_at >= '2026-10-21' AND instrument NOT LIKE '%-USDT-SWAP'` rows to `'scan'` — verified against the real DB to match exactly the two drawer lines (`JUPUSDT` / `ASTERUSDT`); the assumption (no native-symbol free-replay line after 10/21) is documented in the task PRD (R4).

### 画笔（brush）永远不是监控线 (11/24)

Trigger: the freehand brush (`kind: 'brush'`, one ordered raw pointer track) became a creatable drawing kind. Decision (user, 11/24): the brush is chart annotation ONLY.

Contract: `linesFromDrawings` still accepts exactly `horizontal` / `ray`, so a brush never becomes a `LevelLine`; `loadLinesByTimeframe` therefore never builds it an instrument bucket, and a scan-board brush produces no 距线, no `drawnLineCount` / `drawnTimeframes`, no 标线监控 row, and NO line-timeframe candle request (an instrument with only a brush stays out of the watch list exactly like an unmarked one). Pinned by `tests/level-alert.test.ts` (brush → `[]`) and `tests/coin-scan-service.test.ts` (scan + watch both see nothing). Do NOT "help" the scan by inventing a representative price from a stroke — a freehand track has no single defensible level, and a fabricated number would be the algorithm-made reading the 10/26 split exists to prevent.

### 选品结果刷新后保留：每方法一份服务端快照 (12/28)

Trigger: refreshing the page (or reopening the tab) lost the whole 选品 result; re-running the scan means paying for the whole-pool fetch again, while leader/demoted marks alone survived in localStorage.

Decisions:

1. **A snapshot is the successful scan result, not a re-computation.** After `scanShrink` / `scanWatch` / `computeHeat` succeeds, the route builds and saves a `ScanSnapshot` (version 1) into `scan_snapshots` before answering; `box` has no snapshot. Each method has one row (upsert by `method`), so "the latest successful scan" is the only persisted history — no history list, comparison or auto-refresh. The page reads `GET /api/scan/snapshots` on entering 选品 and restores form + result; hydration never calls `/api/scan`. Only a user click produces a new request and overwrites that method's snapshot.
2. **Server SQLite, not localStorage.** The result is a large self-describing JSON payload; browser storage has quota, sync-write and clear-cache problems, and durable state in this codebase belongs to SQLite. Keeping the authoritative copy server-side lets a fresh browser / cleared cache restore and survives a server restart. The cost is a new table + store/route tests.
3. **Context travels with the snapshot.** `scope`, `source`, resolved `anchor`, `anchorExplicit`, `scannedAt`, `savedAt` and the full response `data` are stored together. `anchorExplicit` is recorded from the request (a valid explicit anchor, even numerically equal to `now`, is explicit); the UI never infers it from the timestamp. Restoring a realtime scan (`false`) leaves the anchor input empty so the next scan means now and labels the result 「扫描时点」; an explicit anchor restores the local input and is labelled 「锚点」. The result header always uses the snapshot's own `scannedAt` / source / anchor — never `Date.now()` and never the live form; the old 「当前」 wording is deliberately gone so an old result cannot read as freshly scanned.
4. **Failures never destroy what is on screen.** A failed/rejected scan never writes a snapshot and never clears the UI's current result. A successful scan whose persistence fails still returns 200 + result with only the transient `snapshotWarning`; the old row survives. Bad/old rows are skipped on read (never deleted) so one corrupt method cannot take down the others; a whole-store read failure degrades to an empty map + warning and manual scan still works.
5. **Version guard.** `SCAN_SNAPSHOT_VERSION = 1` plus `isScanSnapshot` envelope/data checks reject version, method or context mismatches and cover the payload shape the UI branches on; deep market values remain server-computed. A future incompatible payload bumps the version and old rows are ignored without migration.
6. **Only the successful form/result is restored; un-scanned edits are not persisted.** Changing method/scope/source or editing inputs does not auto-scan or rewrite server snapshots. `changeScope` clears the displayed result (the snapshot is kept, so a refresh restores the last successful scan); `changeSource` keeps the displayed result with its own source context. Leader/demoted marks, expanded rows / 「显示更多」, heat sorting/filters, the selected AI run and `reviewMode` stay out of the snapshot.
7. **AI analysis persists only a browser pointer.** Runs/items/views/PNGs/events are already server-persisted; `localStorage['visual-analysis-run-id']` remembers which run to re-open. Reload polls that run and never creates a new one; while the restored pointer is being verified, App treats it as active so the AI entry cannot fire a duplicate create. A 404 stops polling, clears the pointer/`runId`, sets active false and unlocks the entry; transient errors keep retrying (see `visual-analysis.md`).
8. **Accepted costs.** A restored snapshot may be stale — `scannedAt` is the single time truth and a manual rescan is the only update. All three methods come in one GET (no per-method lazy endpoint). Reverting the feature leaves the unused `scan_snapshots` table with no effect; a version bump ignores old rows instead of migrating.

## Convergence criterion research (10/19) — position, not "quieter than before"
Trigger: CFX came out #1 in the live scan while the user read it as "fake breakout, fell back, never held" (no re-test). Recomputing confirmed it: after the 10/09–10/10 spike (+55%) the price bled back down and BOTH detectors still passed it — `detectConvergence` (score 0.716) and `detectBoxBrace` (box height only 0.36 of a "preceding move" that is exactly the two spike bars).

Root cause: both measure "**the recent stretch is quieter than what came before**". Neither knows what the preceding stretch was, nor where the price is sitting. "Spike then bleed-and-drift" and "a finished rally consolidating high" are identical to them.

Already measured and REJECTED — do not re-try (evidence: `.trellis/tasks/10-19-fakeout-retest-quality/research/findings.md`):

| Route | Result |
| --- | --- |
| Re-test quality (retest position + bearish drift) | User-rejected as over-complex; premise also wrong (WAL is a REAL breakout) |
| Segmenting by "the most recent move" (z-score / efficiency ratio / min size) | CFX slips through every segmentation; the 12 replay cards are the CURRENT detector's own output, so they are not a baseline |
| Absolute convergence (last N-day range ≤ x%) | Only 8/33 user-marked stretches covered (20d ≤25%); approved stretches run 26–60% wide |
| Contraction measures (20d/90d height, stepwise narrowing) | 7.1–10.7% top-10% precision ≈ random base 12.8%; multiplying by position is WORSE than position alone |
| "First time back at the top" event | Kills WAL/BEAM/AXL/TIA/OPG/STRK — good structures sit high for one to two weeks |

Recommended (studied only; NOT shipped): `retention`

```
window  = last 60 daily bars (initial calibration, tunable)
lo      = lowest low in the window
hi      = highest high AFTER lo
retention = (lastClose - lo) / (hi - lo)   // 1 = still at the top, 0 = back at the start
offHigh%  = (1 - lastClose / hi) * 100
```

- No hard-coded 90 days: the range STARTS at a data-given point (the window low);
- WAL 0.87 vs CFX **0.07**;
- 285 hand labels: top 10% precision **35.7%** (baseline 12.8%), worst quartile 4.2%;
- Full-pool ranking (679 Bitget symbols × 410 days, anchor day): keeping the day's top **10%** (≈64 names/day) gives **40%** precision; top 5% (34 names) 25%;
- 33 marked stretches replayed day by day: top 10% covers **12/18**.

Usage MUST be a same-day cross-sectional top-X% cut, never an absolute threshold: only ~4% of the pool ever sits at retention ≥0.6, so any fixed cut drifts with the market and the instrument.

Known properties that must be remembered with it:

1. It is a **strength filter**: 30 of the 36 approved labels have a >60% leg over the last 60 days (only GWEI 28% and TRX 9% are small). That is the user's actual preference; screening for "coins that just left a base" removes 34/36 approved labels.
2. Relative ranking still emits ~64 names in a bear market ("least bad" ones).
3. It cannot tell "waiting high for a breakout" from "topping" — that stays manual.
4. Hand-drawn lines (水平线/射线) have NO evidence of improving selection yet (the wanted "rally off a base into a box top, then converge" shape exists in only GWEI of the 36); they stay a labelling / trade-plan tool.

Implementation constraints if adopted: add a screen/rank layer, do NOT change `score` or the `StructureResult` row contract (10/12); leave the coarse screen, `posRange ≥ 0.03` and the pool untouched; full-pool history MUST page `/candles` then `/history-candles` with `endTime = oldest` (see the market-data TRAP note).
