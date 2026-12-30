# API Plugin

## Route Ownership

`src/server/app-plugin.ts` is the Vite construction/composition root for the `trading-review-api` Plugin. It constructs Stores/Services/Adapters and calls the workflow registration functions below; HTTP handlers live in those Modules, not as shadow handlers in the root. Reusable persistence or market-data behavior stays in store/service files.

| Order | Registration | Workflow file |
| --- | --- | --- |
| 1–4 | `registerReviewRoutes` — trades, reviews, tag rename/delete | `review-routes.ts` |
| 5 | `registerFreeReplayInstrumentRoutes` | `free-replay-routes.ts` |
| 6 | `registerCandleRoutes` | `chart-routes.ts` |
| 7 | `registerDrawingRoutes` | `chart-routes.ts` |
| 8–9 | `registerFreeReplaySessionRoutes` — sessions + Paper Round Library | `free-replay-routes.ts` |
| 10–13 | `registerScanRoutes` — scan/config, scan snapshots, scan, market-heat | `scan-routes.ts` |
| 14–16 | `registerBitgetRoutes` — config, sync, trades | `bitget-routes.ts` |
| 17 | `registerCapitalFlowRoutes` — 资金面 reading at an entry anchor | `capital-flow-routes.ts` |
| 18 | `registerVisualAnalysisRoutes` — visual run create/read/cancel/image | `visual-analysis-routes.ts` |

Preserve this exact registration order. Visual analysis is appended after every existing workflow; its run service, Store, strict Candle Reader, Chromium Renderer and Pi Runner are constructed explicitly in the root, and server shutdown disposes them. Connect matches prefixes, so scan registration order is a contract: `/api/scan/config` → `/api/scan/snapshots` → `/api/scan` → `/api/market-heat`. `/api/scan/snapshots` MUST precede `/api/scan` or the broad scan route swallows it. Split Replay/chart registration exists to preserve the old interleaving, not to create a second Router.

`ScanSnapshotStore` (`src/server/scan-snapshot-store.ts`, 12/28) is constructed in `configureServer` against `data/review.sqlite` beside the other stores and injected into `registerScanRoutes` as `scanSnapshots: Pick<ScanSnapshotStore, 'list' | 'save'>`; the root only constructs/injects/closes it, the scan module owns the HTTP handlers. Its table is heat-only; the constructor migrates an old three-method table to heat-only (transactionally keeping only heat rows) — see `persistence-and-imports.md`. The scan registration also receives the per-source `CoinScanService` / `MarketHeatService` maps, the startup `defaultSource`, and an injectable `now()` clock. `CoinScanService` is constructed as `new CoinScanService(tickerSource, candleSource, gate)` (the `drawingStore` argument is gone) and now only serves `scanBoxBrace`; the heat path is `MarketHeatService`. Shutdown closes the snapshot store in `closeBundle()` and on the `httpServer` `close` event; `close()` is idempotent, so both paths are safe.

`route-support.ts` owns only `send`, `readBody`, `toQueueOptions` and `tagPayload`. Dependencies enter each registration as an explicit object; Bitget key functions and sync-service creation are Adapters injected by the root so route tests never touch real keys or construct a network client.

Current routes:

- `GET /api/trades` builds the Review Queue and returns `trades`, source workbook `instruments`, and saved `tags`.
- `GET /api/bitget/trades` is the same Review Queue contract for the Bitget source: it maps cached `bitget_positions` rows to `Trade`s and additionally returns `configured: boolean`.
- `GET /api/bitget/config` returns `{ configured: boolean }` (never key material). `POST /api/bitget/config` accepts `{ apiKey, secret, passphrase }` (all required, ≤256 chars) and writes `data/bitget-keys.json`. `DELETE /api/bitget/config` clears the file.
- `POST /api/bitget/sync` accepts `{ startTime?: ms, wipe?: boolean }`. Omitting `startTime` selects the automatic incremental contract below; an explicit value always wins for first-sync/backfill. Returns `{ fetchedRows, uniqueRows, fromMs, toMs }`; errors surface as HTTP 502 with the exchange `msg`.
- `POST /api/reviews` saves tags and one note for a Trade. Accepts an optional `module: 'trade' | 'bitget'` and answers `{ review, tags, tagCounts }` — the saved review PLUS the module-scoped tag list and per-tag counts (same `scopedReviewsForModule` + `tagPayload` helpers the tag rename/delete routes use), so the UI can patch its tag counts in place after an add/remove instead of leaving a stale 「N 笔」.
- `GET /api/free-replay/instruments` returns OKX SWAP instruments.
- `GET /api/free-replay/sessions` lists saved Free Replay sessions (`updated_at` desc); `PUT` upserts one keyed by `instrument` + `startTime`, accepts `reviewStatus: 'active' | 'ended'` (missing = `active`, anything else = 400) and returns the normalized status explicitly; `DELETE` removes one keyed by `instrument` + `startTime` **and atomically cascades its Paper Round reviews away** through `freeReplaySessionStore.deleteSessionWithPaperReviews(..., 'paper:{instrument}:{startTime}:')`, answering `{ ok: true, deletedReviews }`. Both deletes use one SQLite transaction, so a review failure rolls the session deletion back. The prefix carries the TRAILING COLON — without it a session whose start time merely shares the leading digits loses a neighbouring session's annotations.
- `GET /api/paper/rounds` (11/04) is the 模拟单库: every CLOSED **Paper Round** across all replay sessions, merged with its saved review. Query filters: `tag`, `starred=yes|no`, `session={instrument}:{startTime}`. Answers `{ rounds, sessions, reviews, tags, tagCounts }` — `sessions` is the sessions that actually hold closed rounds (the 来源会话 dropdown, computed BEFORE filtering so narrowing never empties it), `reviews` is EVERY `paper:`-scoped review including open-round ones (the client rehydrates in-replay 单子 rows from it), and `tags`/`tagCounts` are the `paper` module scope. Round market data is derived per request by `buildPaperRoundLibrary` (`src/server/paper-rounds.ts`) from `free_replay_sessions.paper_trading_json`; only the annotations touch SQLite.
- `POST /api/reviews` with `module: 'paper'` saves a **Paper Round** annotation, answering the same `{ review, tags, tagCounts }` shape scoped to the `paper:` prefix; `POST /api/tags/rename` and `/api/tags/delete` also accept `module: 'paper'` and rewrite paper rows through the same global tag rename/delete.
- `GET /api/candles` returns initial, earlier, or later candlesticks. An optional `source=okx|binance` query selects the exchange (default `okx`). `binance` is the personal review path: it runs the Binance-then-OKX candidate chain of `src/server/review-candle-source.ts` (see `market-data.md`), so a symbol Binance renamed or delisted still charts from OKX; when no source has data the route answers `502 { error }` with each source's reason. An instrument that is not a `*-USDT-SWAP` symbol returns `{ candles: [] }`.
- `GET /api/scan/config` returns the server startup default source (`{ source }`) without touching the network.
- `GET /api/scan` runs an Instrument Scan (选品). Full contract in `coin-scan.md`. **The only panel method is heat**; `method=heat` additionally echoes the resolved `source + anchor + scannedAt` used to freeze a later Visual Analysis Run, and accepts `scope=crypto|equity` — the scope is recorded in the snapshot envelope only and does **not** alter the heat pool/result. `method=box` is the API-only box-braces scan and never writes a snapshot. A successful `heat` scan saves its snapshot before answering; `method=shrink` / `watch` (and anything else not `heat` / `box`) → 400 `Unsupported scan method`.
- `GET /api/scan/snapshots` returns `{ snapshots: ScanSnapshots }` — the latest valid persisted **heat** snapshot (`{ heat?: ScanSnapshot }`) from SQLite. Only `GET`; other methods get 405 and there are no write/delete endpoints (snapshots are created only as a side effect of a successful heat scan). A store read failure answers 500 `{ error: 'Failed to load scan snapshots' }` and writes nothing. Bad/old rows are skipped by the store, not reported as an HTTP error; legacy shrink/watch rows are deleted by the store's heat-only migration, and legacy shrink/watch keys in a client envelope are ignored silently (not `malformed`). See `coin-scan.md` and `persistence-and-imports.md`.
- `POST /api/visual-analysis/runs` validates and freezes a same-source observation pool, preflights the explicitly configured image-capable/authenticated model, and answers 202; another active run answers 409.
- `GET /api/visual-analysis/run?id=…` returns only the current public run/items/views/progress snapshot. Progress exposes every running item through `activeItems` plus fixed `itemConcurrencyLimit: 5`, while retaining the legacy first-running `currentItemId/currentInstrument`. Raw events, image base64, server image paths and authentication are not exposed.
- `POST /api/visual-analysis/cancel` cancels by `runId`, preserving completed items and marking unstarted/current items explicitly.
- `GET /api/visual-analysis/image?id=…` serves a registered PNG by `viewId` from the controlled visual-analysis image directory; unknown IDs and unsafe persisted paths answer 404.
- `GET /api/capital-flow?anchor=<entryEpochMs>` reads USDT+USDC supply at the last complete UTC day at/before the entry anchor, derives 1D/7D/30D net issuance + directional tier + 30-day history, and adds F&G as a secondary reading. Keyless DefiLlama/Alternative.me feeds are cached in memory; nothing is persisted. Full contract in `capital-flow.md`. The trade-review title-row `资金面` badge (replacing the old `热度` button there) auto-loads this route.
- `GET /api/market-heat?anchor=<epochMs>&instrument=<reviewSymbol>` still computes the anchor-time market temperature (5-tier 温度 + stats + 涨跌榜 + skips); it is no longer mounted in the trade-review detail (which now uses 资金面), while the 选品 `method=heat` path keeps using MarketHeatService. Full contract in `market-heat.md`.
- `GET /api/drawings`, `POST /api/drawings`, and `DELETE /api/drawings` manage instrument-level Chart Drawings.

## Bitget Automatic Incremental Sync

### 1. Scope / Trigger

Apply this contract when changing `BitgetControlBar`, `/api/bitget/sync`, `BitgetSyncService`, or the position/order cache. The daily action is ONE existing 「同步仓位」button: the default select value is `auto`; explicit recent 7/30/90-day options remain available for first sync and backfill. Do not derive the anchor from the filtered/sorted React queue.

### 2. Signatures

```ts
POST /api/bitget/sync
// automatic: {}
// explicit range / wipe: { startTime: number, wipe?: boolean }

BitgetPositionStore.maxUtime(): number | null
BitgetPositionStore.hasPosition(id: string): boolean
BitgetSyncService.sync({ fromMs, toMs?, wipe? })
```

### 3. Contracts

- Automatic `fromMs = max(maxUtime ?? now - 90d, now - 90d)`. Recent caches therefore start at the exact newest close; empty/stale caches start at the 90-day floor.
- The boundary is INCLUSIVE by value: use `maxUtime`, never `maxUtime + 1`. Re-fetching that millisecond discovers another position with the same `utime`; stable-ID upsert prevents duplicates.
- Explicit finite `startTime` bypasses `maxUtime` entirely and preserves existing `wipe` behavior.
- Before position upsert, identify rows whose IDs are absent via `hasPosition`. The order pass starts at `min(fromMs, ...newRows.validCtime)` so a newly discovered long-held round includes its earlier opening fills. Existing boundary rows MUST NOT extend this lookback.
- Positions still commit when orders fail; the response carries `ordersError`, and a successful position sync still triggers the existing queue refresh.

### 4. Validation & Error Matrix

| Condition | Required result |
| --- | --- |
| No Bitget key | HTTP 400; no store anchor read or sync |
| Explicit negative `startTime` | HTTP 400 |
| Automatic empty / stale cache | `fromMs = now - 90d` |
| Position request fails | Existing HTTP 502 path |
| Order request fails after positions load | HTTP 200 with position counts + `ordersError`; positions retained |

### 5. Good / Base / Bad Cases

- Good: cached close is 10 days old → automatic sync starts at that exact timestamp, including same-ms rows.
- Base: no cache or last close is 120 days old → automatic sync starts 90 days ago.
- Bad: using the last visible queue row, adding 1ms, or starting orders at the close anchor for every new round → respectively filter-dependent gaps, same-ms loss, or missing opening fills.

### 6. Tests Required

- `tests/bitget-routes.test.ts`: recent/empty/stale automatic anchors and explicit `startTime` + `wipe` precedence.
- `tests/bitget-sync.test.ts`: same-`utime` rediscovery/idempotence; new-round `ctime` order extension; existing boundary row does not extend it.
- `tests/bitget-position-store.test.ts`: `maxUtime`, `hasPosition`, and idempotent upsert.
- `tests/app-bitget-mode.test.tsx`: auto sends `{}`, explicit 7 days sends its computed `startTime`, success refreshes the queue.

### 7. Wrong vs Correct

```ts
// Wrong: exclusive boundary and incomplete long-held order history.
const fromMs = store.maxUtime()! + 1;
await collectOrders(fromMs, toMs);

// Correct: inclusive cached anchor; only newly discovered rows extend orders.
const fromMs = Math.max(store.maxUtime() ?? retentionFloor, retentionFloor);
const ordersFromMs = Math.min(fromMs, ...newPositionCtimes);
await collectOrders(ordersFromMs, toMs);
```

## Gotcha: Connect middleware strips the mount prefix

When a route is mounted via connect middleware (Vite's `configureServer`), connect strips the mount prefix from `req.url`. Any sub-path parsed from `req.url` is relative to the mount point. Match sub-route pathnames against the stripped form, or use the query string, rather than testing the full `/api/<route>/…` path.

## Request Parsing

Use `new URL(req.url ?? '', 'http://local')` for query parsing, as the existing routes do. Convert query strings into domain option types at the boundary, then call domain/server helpers.

Validate required fields before invoking services. The candle route must reject missing Instrument, missing Review Timeframe, unsupported Review Timeframe, or missing entry time with HTTP 400.

## Responses And Errors

Use the local `send` helper so JSON responses consistently set `content-type: application/json; charset=utf-8`. Unsupported methods should return 405. Market-data failures should return 502 with an error message, as `/api/candles` and `/api/free-replay/instruments` do.

## Initialization

On server configuration, create `data/`, load trades once from the Source Workbook, and instantiate stores/services against `data/review.sqlite`, including the `ScanSnapshotStore`. Do not modify the Source Workbook; review data belongs in SQLite.

## Tests

`tests/route-test-utils.ts` captures `middlewares.use` registrations and invokes handlers with `Readable` requests plus a structural response. Use the focused `tests/*-routes.test.ts` suites for registration order, parsing, response composition and dependency wiring without booting Vite, loading a workbook, opening production SQLite or reading real Bitget keys.

Required high-value anchors: review save + scoped tags, atomic Session DELETE cascade args, Candle 400 / Drawing board isolation, scan/config → snapshots → scan registration order + source parsing, scan snapshot save / transient `snapshotWarning` / failure does not overwrite the old row, and unconfigured Bitget queue / key validation. `tests/scan-routes.test.ts` pins the route order and snapshot write semantics (including a real SQLite store round-trip); `tests/scan-snapshot-store.test.ts` owns the store contract. Existing service/store/domain tests still own deeper business rules; App-level React tests remain additional compatibility coverage, not a replacement for direct route tests.
