# Trade And Review Model

## Domain Language

Use the terms in `CONTEXT.md` exactly. A completed position is a Trade, the market is an Instrument, OHLCV bars are Candlesticks, user labels are Review Tags, the one user-written summary is a Review Note, and drawings are Chart Drawings.

Avoid terms called out in `CONTEXT.md`, especially order, transaction, row, coin, ticker, K line, comment, and simulator.

## Trade Contract

`src/domain/trade.ts` defines `Trade`, `Direction`, `ReviewTimeframe`, and `reviewTimeframes`. The supported Review Timeframes are exactly `1m`, `5m`, `15m`, `1H`, `4H`, `1D`, `1W`, and `1M`. Keep `reviewTimeframes` in UI display order, with `1m` before `5m`.

A Trade ID is a stable SHA-256 identifier. Workbook-sourced IDs are created by `src/server/trade-import.ts` from source sequence plus core trade fields; Bitget-sourced IDs (`bg-` prefix) come from `src/server/bitget-import.ts` over the history-position content key (`historyPositionRowKey`). Do not switch review persistence to row numbers or workbook indexes.

`Trade.leverage`, `Trade.margin`, `Trade.maxPositionValue`, `Trade.returnRate`, and `Trade.turnover` are `number | null`. The xlsx importer always fills numbers. The Bitget source fills `leverage` from the round's first open order (Bitget's `order/orders-history` reports it per order; see `attachRoundOrders` in `src/server/bitget-import.ts`) and leaves it `null` when the round's orders could not be matched; `margin`, `maxPositionValue`, and `returnRate` stay `null` because Bitget does not report them. Consumers must render `null` as "—" and never fabricate approximations (e.g. price return is NOT the workbook-style leverage-inclusive ROE). Queue sorting treats `null` as always-last via `compareNullableNumbers` in `build-review-queue.ts`.

`Trade.points` is optional per-action detail (`TradePoint[]`): Bitget rounds carry one entry per filled order (open/add/reduce/close), which the chart plots as individual points and shows on hover; workbook trades and unmatched Bitget rounds omit it, and the chart falls back to the entry/exit pair. Point timestamps come from the order's `uTime` (fill time), never `cTime` — limit orders can be placed minutes before they fill.

## Review Contract

`src/domain/review.ts` defines one `TradeReview` per trade with `tradeId`, `tags`, `note`, `starred`, and `updatedAt`. Tags are custom reviewer labels, not a fixed enum. `starred` is a boolean favorite marker and must default to `false` for missing reviews and migrated rows. Notes alone do not make a trade reviewed; see Review Progress rules in `CONTEXT.md` and UI helper tests.

## Scenario: Review Favorite And Timeframe Contract

### 1. Scope / Trigger

- Trigger: Changes to Review Timeframes or `TradeReview` fields cross domain types, `/api/*` payloads, SQLite storage, React state, and tests.

### 2. Signatures

- `ReviewTimeframe = '1m' | '5m' | '15m' | '1H' | '4H' | '1D' | '1W' | '1M'`
- `reviewTimeframes = ['1m', '5m', '15m', '1H', '4H', '1D', '1W', '1M']`
- `TradeReview = { tradeId: string; tags: string[]; note: string; starred: boolean; updatedAt: string }`
- `ReviewQueueOptions.starred?: 'yes' | 'no'`
- SQLite `trade_reviews.starred integer not null default 0`

### 3. Contracts

- `POST /api/reviews` accepts `starred?: boolean`; omitted means `false` at the API boundary. It also accepts an optional `module` and echoes `{ review, tags, tagCounts }`; tag NAMES stay global (rename/delete rewrite every review), while the returned list/counts are scoped to the module's trade universe.
- Review Store serializes `starred` as `1` or `0` and deserializes it back to a boolean domain field.
- `/api/trades?starred=yes` returns only starred trades; `/api/trades?starred=no` returns missing-review and explicitly unstarred trades.
- `1m` uses a 60,000 ms timeframe duration in both UI chart helpers and server candlestick service.

### 4. Validation & Error Matrix

- Unsupported `timeframe` in `/api/candles` -> HTTP 400 from `reviewTimeframes.includes(timeframe)`.
- Missing `starred` column in existing SQLite file -> constructor migration adds it with default `0`.
- Missing review when filtering `starred=no` -> included because missing review is treated as unstarred.

### 5. Good/Base/Bad Cases

- Good: Add a new Review Timeframe by updating the domain union, ordered array, `domain/candlestick.ts` `timeframeMs`, re-export Adapters, and tests together.
- Base: Existing rows without a favorite marker read as `{ starred: false }`.
- Bad: Adding a Review Store field only to React state without SQLite migration loses data on refresh.

### 6. Tests Required

- `tests/chart-time.test.ts`: timeframe order and duration for any new Review Timeframe.
- `tests/review-store.test.ts`: save/load and default migration behavior for any new `TradeReview` field.
- `tests/review-queue.test.ts`: filter semantics for any new `ReviewQueueOptions` field.
- `tests/review-editor.test.tsx` or app-level tests: UI payload preserves existing review fields when saving partial edits.

### 7. Wrong vs Correct

#### Wrong

```ts
reviewStore.saveReview({ tradeId, tags, note }); // drops an existing starred flag
```

#### Correct

```ts
reviewStore.saveReview({ tradeId, tags, note, starred: currentReview?.starred ?? false });
```

## Paper Rounds Share The Review Table (11/04)

A **Paper Round** (one paper position in a Free Replay, open → fully closed) is annotated with the SAME rows real trades use: `trade_reviews` keyed by the round id `paper:{instrument}:{startTime}:{positionId}` (`paperRoundReviewId` / `paperSessionReviewPrefix` in `src/domain/paper-round.ts`). Consequences that must not be broken:

- **No new table, no DDL.** Renaming/deleting a tag is already global (`renameTag`/`deleteTag` rewrite every row), so paper rounds get it for free — that is the reason for reuse, not an accident.
- **Tag names global, counts per module.** `scopeReviewsToPaperRounds` / `scopedReviewsForModule('paper')` keep `paper:` rows; `trade` and `bitget` scopes match explicit id sets, so they exclude `paper:` by construction. Never widen a module scope to `listReviews()` — that mixes 笔 counts across modules.
- **Round market data is DERIVED, never stored.** `groupFillsIntoRounds` builds rounds from the session blob's fills on every request; a persisted round snapshot would need reconciliation against the blob. Only the review fields are persisted.
- **The open round is not a round yet.** `groupFillsIntoRounds` excludes `session.position?.id`, and an open round's partial fills are excluded with it. Annotations made on such a fill during the replay still exist (the library answer carries every `paper:` review so the client can rehydrate them) — they simply become a library row once the position closes.
- **Round granularity, not fill granularity.** A round scaled out in three partial closes is ONE annotated unit; every fill row of it reads and writes the same review id.

`PaperTrade` / `PaperTradingSession` etc. therefore live in `src/domain/paper-trading.ts` (types only, re-exported by `src/ui/free-replay-paper-trading.ts`) and `normalizePaperTrade` lives there too — the server must parse the same blob the UI parses, and the two must not diverge on defaults.

## Scenario: Paper Full-Close Numerical Contract (11/14)

### 1. Scope / Trigger

Read this before changing Paper Trading close-ratio math, FIFO closing, market/limit exits, or legacy exit-order normalization. A 100% close must never leave a floating-point dust position that needs a second close.

### 2. Signatures

```ts
quantityForCloseRatio(positionQuantity: number, closeRatioPercent: number): number
closeMarket(session, candle, eventTime, closeRatioPercent = 100): PaperTradingSession
// Internal FIFO used by market closes and filled exit limits:
closeQuantityFor(session, exitPrice, exitTime, closeQuantity): PaperTradingSession
```

`quantityForCloseRatio` lives in `src/ui/free-replay-paper-trading.ts` and is the SINGLE ratio-to-quantity rule for `closeMarket`, App's exit-limit quantity, and legacy `closeRatioPercent` normalization.

### 3. Contracts

1. **100% is identity.** Return `positionQuantity` directly. `positionQuantity * 100 / 100` is not an IEEE-754 identity for every quantity and can round one ulp down. Other ratios deliberately retain `positionQuantity * closeRatioPercent / 100`; existing input clamp/disable behavior is unchanged.
2. **Covering the aggregate consumes every leg.** When `closeQuantity >= position.quantity`, FIFO consumes each leg's full remaining quantity rather than relying on repeated floating subtraction to reach zero. The result is one aggregate Paper Trade, `position: null`, and `pendingExit: null`.
3. **Partial closes stay partial.** FIFO order, per-leg stops, adds, equity and PnL rules do not change. An exit limit larger than the position is still rejected at placement; at fill time its fixed quantity is still capped by the then-remaining position.
4. **No epsilon clearing and no history rewrite.** Do not round off a small real position to zero and do not migrate already-saved dust fills. The contract prevents new dust; historical session blobs remain untouched.

### 4. Validation & Error Matrix

| Condition | Required result |
| --- | --- |
| 100% market close, one leg | Exact full quantity, null position, no second dust fill |
| 100% market/limit close, multiple legs | Every leg consumed; one aggregate fill; null position/pending exit |
| Legacy exit carrying `closeRatioPercent: 100` | Normalized quantity is exactly the restored position quantity |
| Ratio below 100% | Existing FIFO partial-close behavior and remaining position |
| Exit quantity above position at placement | Order rejected |
| Exit quantity above remaining position at fill | Cap to remaining and fully close |

### 5. Good / Base / Bad Cases

- **Good:** the BTC quantity `0.4610794673967229` closes to null in one call instead of becoming `0.46107946739672284` plus a `5.551115123125783e-17` leg.
- **Good:** quantities `[946.8837696911233, 454.44114875185096]` both close fully even though naive FIFO subtraction leaves a final `1.1368683772161603e-13` leg.
- **Base:** 50% closes and exit quantities capped after later manual closes retain their previous semantics.
- **Bad:** fixing only App's formula while FIFO still subtracts aggregate floats, or using an arbitrary epsilon to hide dust.

### 6. Tests Required

- `tests/free-replay-paper-trading.test.ts`: real BTC open→100% market close and idempotent second call; legacy 100% exit normalization→fill; a multi-leg one-ulp regression.
- `tests/app-free-replay.test.tsx`: restore a position → submit 100% limit close → reveal its fill; assert exact order quantity and final `position: null`.
- Keep `tests/paper-round.test.ts` and `tests/paper-rounds.test.ts` green so one round's fill aggregation is unchanged.

### 7. Wrong vs Correct

```ts
// Wrong: a requested full close can become one ulp smaller.
const closeQuantity = position.quantity * ratio / 100;

// Correct: only non-full ratios use multiplication; full-close FIFO then
// consumes each leg directly instead of subtracting the aggregate.
const closeQuantity = quantityForCloseRatio(position.quantity, ratio);
const take = closeWholePosition ? leg.quantity : Math.min(remaining, leg.quantity);
```

## Candlestick And Drawing Contracts

`src/domain/candlestick.ts` keeps market candles as millisecond timestamps with OHLCV fields and a `ReviewTimeframe`. Chart code converts to seconds only at the `lightweight-charts` boundary. The same neutral Module owns `timeframeMs` (nominal duration only) and generic `mergeCandles` (timestamp last-write-wins + ascending); see `shared-contracts.md`.

`src/domain/drawing.ts` defines instrument-level Chart Drawings. Drawings have `horizontal`, `ray`, `segment`, or `brush` kind and price/time points. Every drawing carries a **`board`** (`'scan' | 'review'`, 10/26): the 选品 heat-review drawer (`HeatReviewDrawer` → `OtherCoinChart`) stamps `scan`, the review/replay charts stamp `review`. A drawing is displayed by Instrument (canonical-matched) across trades and Review Timeframes **within its board only** — the boards never show each other's lines. Since 12/30 **no scan measures drawings**: `scan` is only the heat-review chart's annotation board, `review` is the trade-review / replay board (see `server/coin-scan.md`). The store migration defaults legacy rows to `'review'` and re-homes the post-10/21 native-symbol no-trade rows (the old level drawer's output) to `'scan'`.

The toolbar offers `horizontal`, `ray`, and `brush` (11/24). `ray` is the two-point tool: `points[0]` is the endpoint, `points[1]` the direction point, and the drawn line runs from the endpoint past the direction point to the viewport edge. `segment` is no longer creatable — it stays in the union purely so drawings saved before the swap keep rendering as finite two-point lines. `brush` is ONE freehand stroke (11/24): `points` is the ordered raw pointer track of one press-drag-release gesture (seconds, possibly fractional after the 11/30 sub-bar interpolation fix, never floored to a Candlestick — otherwise every point inside one bar collapses onto the same x and the shape is destroyed). Screen smoothing is derived display data and never replaces these persisted raw points. The brush is re-selected, whole-body dragged with the same continuous-time conversion, and deleted like any drawing but has NO per-point handles. It is chart annotation only and has no single price level: the old `LevelLine` / `linesFromDrawings` measurement path (and the scans that consumed it) was deleted on 12/30 — do not invent a representative price from a stroke.

## Verification

When changing these contracts, update both server and UI callers and run `npm test`. High-signal tests include `tests/trade-import.test.ts`, `tests/drawing-store.test.ts`, `tests/app-drawings.test.tsx` (drawing kinds and previews), `tests/app-drawing-snap.test.tsx` (drawing interaction), `tests/trade-markers.test.ts`, `tests/free-replay-chart.test.ts`, `tests/paper-round.test.ts` (round grouping/filters/id), `tests/paper-rounds.test.ts` (library derivation), and `tests/review-store.test.ts` (`deleteReviewsByPrefix` cascade + prefix collisions).
