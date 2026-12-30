# Persistence And Imports

## Review Store

`src/server/review-store.ts` persists one review per trade in `trade_reviews`. It enables SQLite WAL mode, stores tags as JSON, and upserts on `trade_id`.

`deleteReviewsByPrefix(prefix)` (11/04) removes review rows by id prefix and returns the count; it is the Free Replay session cascade. `LIKE` special characters (`%`, `_`, and the `!` escape char itself) are escaped and the statement pins `escape '!'` — an instrument or start time containing `_` must match literally, or the cascade would delete a neighbouring session's rounds. Callers must pass a prefix ending in `:` (see `paperSessionReviewPrefix`); `tests/review-store.test.ts` pins both the cascade and the prefix-collision case.

Keep tag cleanup in the store boundary. `uniqueCleanTags` trims tags, removes empty entries, and preserves first-seen order through `Set`. Existing coverage is `tests/review-store.test.ts`.

## Drawing Store

`src/server/drawing-store.ts` owns Chart Drawing persistence. Drawings are instrument-level and should be listed by Instrument, not only by Trade ID. Keep point arrays serialized in the store layer and exposed as `ChartDrawing` domain objects.

Use `tests/drawing-store.test.ts` when changing drawing save/list/delete behavior.

## Free Replay Session Store

`src/server/free-replay-session-store.ts` persists Free Replay sessions in `free_replay_sessions`. It enables SQLite WAL mode and shares the same `data/review.sqlite` file as the other stores. Upsert key is `(instrument, start_time)`; the payload is stored as opaque JSON in `paper_trading_json`, with `updated_at` written by the server so history sorts deterministically. `review_status text not null default 'active'` (11/10) stores the reversible `active | ended` review state outside the Paper blob. New tables include it directly; old tables get it through `allowReviewStatusColumn()` AFTER the candle-source migration, backfilling old rows as `active` without rewriting their cursor/Paper data. Save/list normalize a missing status to `active`, and saved rows always expose `reviewStatus` explicitly. Shared wire/storage types live in `src/domain/free-replay-session.ts`: save/list use the explicit `<unknown, string>` legacy Adapter, while saved results are `FreeReplaySession` rows carrying `updatedAt`; UI uses the strict default generics.

When the product requirement is to save Free Replay state, sessions keyed by the same instrument + start time overwrite rather than duplicate. Use `tests/free-replay-session-store.test.ts` when changing save/list/delete behavior; it must cover active/ended upsert round-trips AND a real file-backed legacy-schema migration that preserves the old row. `tests/free-replay-routes.test.ts` covers missing-status default, ended acceptance and invalid-status 400.

### Atomic Session + Paper Review Cascade

`deleteSessionWithPaperReviews(instrument, startTime, paperReviewPrefix)` deletes `free_replay_sessions` and matching `trade_reviews` through the SessionStore's OWN `this.db.transaction`, returning `{ deletedReviews }`. The route must call this one method rather than deleting through two Store connections sequentially. A failure in either statement rolls both back and propagates; no false `{ ok: true }` is produced.

`ReviewStore.deleteReviewsByPrefix(prefix)` delegates to the exported `deleteReviewsByPrefix(db, prefix)` helper. The Session cascade reuses that helper on the same connection, preserving `!` / `%` / `_` escaping and the caller's trailing `:` prefix. Do not copy the LIKE statement into SessionStore or expose the Store's private db for general cross-store transactions.

| Condition | Required result |
| --- | --- |
| Both deletes succeed | Session + exactly its Paper Reviews commit; response count is the review changes |
| Review deletion fails | Session deletion rolls back; all reviews remain |
| Neighboring prefix / ordinary trade review | Retained |
| Standalone session deletion | Existing `deleteSession` remains available and does not implicitly touch reviews |

`tests/free-replay-session-delete-transaction.test.ts` uses a file-backed DB and a BEFORE DELETE trigger to force the review statement to fail, then asserts both datasets remain. The success case checks the exact target set and neighboring rows. `tests/review-store.test.ts` remains the wildcard/prefix compatibility gate.

```ts
// Wrong: two connections cannot provide one transaction.
sessionStore.deleteSession(instrument, startTime);
reviewStore.deleteReviewsByPrefix(prefix);

// Correct: one SessionStore transaction, shared prefix SQL on its connection.
sessionStore.deleteSessionWithPaperReviews(instrument, startTime, prefix);
```

## Bitget Position Store And Keys

`src/server/bitget-position-store.ts` caches raw Bitget history-position rows in `bitget_positions` on the same `data/review.sqlite` (own handle, WAL, raw SQL). It is a cache of the user's own account data, not an authoritative market archive.

```sql
create table if not exists bitget_positions (
  id text primary key,          -- 'bg-' + sha256(content key)
  raw_json text not null,       -- full Bitget row kept verbatim
  symbol text not null,
  ctime integer not null,       -- open ms
  utime integer not null,       -- close ms
  fetched_at text not null
);
```

- Upsert is by `id`, so repeated syncs never duplicate rows (`upsertRows` bulk transaction).
- `maxUtime()` is the newest close time (incremental-sync seed). `deleteByTime(fromMs, toMs)` exists for explicit full re-sync (`wipe: true`).
- Rows are converted to domain `Trade` objects only at read time by `src/server/bitget-import.ts`; the store never parses `Trade`.

`src/server/bitget-keys.ts` reads/writes `data/bitget-keys.json` (`mode 0o600`, git-ignored via `data/`). It must never be returned by an API response — routes answer only `configured: boolean`. Corrupt/missing file == not configured.

## Candlestick Store

`src/server/candlestick-store.ts` is the local Candlestick Cache. It is not the authoritative market archive; OKX remains the Market Data Source. Cache keys must include Instrument, Review Timeframe, and timestamp.

## Scan Snapshots

`src/server/scan-snapshot-store.ts` (12/28; heat-only 12/30) persists the latest successful **heat** Instrument Scan result in its own `scan_snapshots` table on `data/review.sqlite` (own handle, WAL). It creates/reads/writes only this table; review, drawing, replay, candle-cache, Bitget and visual-analysis tables are untouched.

```sql
create table if not exists scan_snapshots (
  method text primary key check (method = 'heat'),
  version integer not null,
  saved_at text not null,
  snapshot_json text not null
);
```

- **Migration from the old three-method table (constructor, idempotent).** The constructor reads the `scan_snapshots` SQL from `sqlite_master`. If the table exists and its CHECK still allows `shrink` / `watch`, it runs **one transaction**: create `scan_snapshots_next` with the heat-only schema above → `insert into scan_snapshots_next (method, version, saved_at, snapshot_json) select method, version, saved_at, snapshot_json from scan_snapshots where method = 'heat'` → `drop table scan_snapshots` → `alter table scan_snapshots_next rename to scan_snapshots`. **Only heat rows survive; legacy shrink/watch rows are deleted by the migration.** Rows are copied by `method` without parsing `snapshot_json` (a corrupt heat row can be carried over and is then skipped by `list()`). The migration is atomic: any failure rolls back and throws; it does not silently destroy data. Running the constructor on an already heat-only table does not rebuild it. New databases create the heat-only table directly.
- `save(snapshot)` runs `isScanSnapshot` first and throws on an invalid snapshot before writing, so an invalid candidate cannot overwrite the previous row. Valid **heat** snapshots upsert on `method` (`ON CONFLICT(method) DO UPDATE`), which gives exactly one latest row. The full `ScanSnapshot` JSON is stored in `snapshot_json`; `version` and `saved_at` are mirrored as columns.
- `list()` reads rows independently: it skips a row whose `method !== 'heat'`, whose column `version` is not current, whose JSON fails to parse, that fails `isScanSnapshot`, or whose embedded `method` differs from the primary-key `method`; valid heat still returns. Reads never delete bad rows — the next successful heat scan overwrites them. A database open/query error propagates (the route turns it into a readable 500).
- `close()` is idempotent. The constructor creates the parent directory unless `filename === ':memory:'`. `app-plugin.ts` injects the store into `registerScanRoutes` as `scanSnapshots` and closes it on shutdown.
- `SCAN_SNAPSHOT_VERSION` (`src/domain/scan-snapshot.ts`) is the payload version boundary: a future incompatible payload bumps it and old rows are ignored on read; the table also stores the version per row. Rows stay opaque JSON to the store — the same domain guard validates writes and reads, and the UI uses it for hydration. `SCAN_SNAPSHOT_METHODS = ['heat']`.
- The store keeps no in-process cache, so snapshots survive a server restart. `tests/scan-snapshot-store.test.ts` covers WAL/own-table isolation, **heat** round-trip after reopening, upsert, bad-JSON / wrong-version / method-mismatch skipping without deleting, invalid-save refusal, DB failure propagation, and the old three-method → heat-only migration (only the heat row remains; the new schema's CHECK allows only heat; reopening is idempotent). `tests/scan-routes.test.ts` covers the SQLite-backed route round trip.

## Visual Analysis Store

`src/server/visual-analysis-store.ts` shares `data/review.sqlite` and WAL but owns only `visual_analysis_runs`, `visual_analysis_items`, `visual_analysis_views` and `visual_analysis_events`; it does not alter review, drawing, replay, cache or Bitget tables. A partial unique index permits at most one `queued|running` run. Creating the run, its frozen items and initial `run_created` event is one transaction, so an audit-insert failure cannot leave an orphaned active row. Graceful cancellation/timeout/failure releases the slot; a hard process crash may still require cancelling the persisted active run by its known ID.

PNGs live under `data/visual-analysis/<runId>/<viewId>.png`. The file and DB row are durable before the Agent receives `ImageContent`; SQLite stores only controlled relative paths. Reading resolves the registered path and rejects absolute paths, `..` escapes and null bytes. Public snapshots omit `imagePath`, raw model/event payloads and authentication. Credentials and server filesystem locations are redacted from public execution errors. `viewsUsed` is derived from successful PNG tool results, including failed agents that saw an image, but excludes persisted renders cancelled before return.

Use `tests/visual-analysis-store.test.ts` for WAL/old-table isolation, active uniqueness and transactional creation, credential redaction, relative-path round trips and traversal/tamper rejection. Service tests own fixed-5 item concurrency, per-item controllers, cancellation/timeout, abort-detached read/render settlement, late evidence and seen-vs-persisted view accounting. The single-active-run rule still applies; five concurrent items belong to that one run. See [Visual Analysis](./visual-analysis.md) for the worker/finalization contract.

## Source Workbook Import

`src/server/trade-import.ts` is the only code that reads the Source Workbook. It uses `xlsx`, reads the named sheet when present and falls back to sheet index 1, converts rows into `Trade`, filters incomplete rows, and sorts by `entryTime`.

Keep these import contracts stable:

- Trade IDs are SHA-256 hashes of sequence, instrument, entry time, exit time, direction, entry price, exit price, and profit.
- Imported times are Shanghai ISO strings with `+08:00`.
- Excel serial dates round seconds to the nearest minute before formatting.
- Missing numeric fields default only where the `Trade` contract allows defaults; core fields must be present or the row is skipped.

`tests/trade-import.test.ts` loads the real workbook and verifies row count, first trade fields, stable ID length, stable ID repeatability, and entry-time ordering.

## Encoding Risk

The current checkout contains mojibake for many Chinese workbook headers and literals. Do not rename these keys casually: they are part of the current parser/test contract. A proper encoding cleanup should update source, tests, and workbook references together.
