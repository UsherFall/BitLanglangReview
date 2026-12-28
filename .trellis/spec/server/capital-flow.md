# Capital Flow (资金面)

## 1. Scope / Trigger

The trade-review detail title row always shows a compact 资金面 reading beside the instrument, e.g. `当前热度：偏冷`. It replaces the old trade-review「热度」button; there is **no new header button and no floating panel**. The original timeframe/action controls keep their exact size and wrap behaviour, and `.chart-float-stack` remains only for 其他币 / 龙头.

It is deliberately separate from **Market Temperature** (price breadth): capital flow reads stablecoin supply, while market heat reads the Top80 24h move distribution. Market Heat remains in 选品 (`HeatScanResults` / `/api/scan?method=heat`); `MarketHeatPanel` / `GET /api/market-heat` stay in the codebase but App no longer mounts them.

Covers:

- `src/domain/capital-flow.ts` — pure types, tier rule, as-of alignment, history and F&G selection.
- `src/server/capital-flow-service.ts` — keyless provider fetches + in-memory cache.
- `src/server/capital-flow-routes.ts` — `GET /api/capital-flow`.
- `src/ui/use-capital-flow.ts`, `src/ui/capital-flow-view.ts`, `src/ui/CapitalFlowBadge.tsx`, `src/ui/capital-flow.css`.
- App trade detail: `<div className="detail-title-line"><h1>…</h1><CapitalFlowBadge entryTime={…}/></div>`; auto-fetches for the selected trade.

## 2. Signatures

- Route: `GET /api/capital-flow?anchor=<entry epoch ms>` → `CapitalFlowResult`; errors `400 {error:'anchor is required'}`, `405`, or `502 {error}`.
- Service: `new CapitalFlowService(fetchJson?, now?).getFlow(anchor) → Promise<CapitalFlowResult>`.
- Pure: `classifyCapitalFlow(weekNetPct, monthNetPct) → 'hot'|'cold'|'cooling'|'warming'|'neutral'`; `classifyFearGreed(value) → 'fear'|'greed'|null`; `buildCapitalFlow({anchor, usdt, usdc, fearGreed?, warnings?})`.
- UI: `CapitalFlowBadge({ entryTime })`; hook `useCapitalFlow(entryTime)` returns `{ anchor, data, loading, error, retry }`.
- Sources (no key):
  - `https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=1` (USDT)
  - `https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=2` (USDC)
  - `https://api.alternative.me/fng/?limit=0&format=json`

## 3. Contracts

- **Supply, not market value**: use each chart row's `totalCirculating.peggedUSD`; never `totalCirculatingUSD` (price/depeg noise would masquerade as flow).
- **As-of / no lookahead**: choose the last combined USDT+USDC row whose UTC `00:00` timestamp is `<= anchor`. Daily data is stamped 00:00 UTC = 08:00 Beijing; an entry before 08:00 Beijing therefore reads the prior day. FNG uses the same data day (or latest prior FNG entry), never a later one.
- **Stats**: `dayNetUsd = S_t - S_{t-1}`; `weekNetUsd = S_t - S_{t-7}`; `monthNetUsd = S_t - S_{t-30}`; percentages are net over the supply at the start of the window. History is up to 30 daily net bars ending at `asOf`, oldest first. Fewer than 31 combined rows → 502 (`稳定币历史数据不足`) rather than inventing zeros.
- **Tier** uses the 7D and 30D **percentage** signs; trivial moves are flat: `|weekPct| < 0.05` or `|monthPct| < 0.10` is treated as 0. Both negative/flat → cold; both positive/flat → hot; 7D negative with 30D positive → cooling; 7D positive with 30D negative → warming; both flat (or history too short) → neutral. A flat shorter window defers to the longer trend.
- **F&G**: context only; extreme when `value <= 25` or `value >= 75`. It is cached and fetched with a shorter timeout; failure degrades to `fearGreed: null` plus warning `F&G 暂时取不到，不影响资金面主指标`, never fails the stablecoin reading. Failed FNG attempts back off 5 min.
- **Caching**: raw series cached in memory 30 min (stablecoins + FNG); in-flight promises are shared. No SQLite table or persisted snapshot. Refreshing the page/restarting the server recomputes from the provider series; old trade anchors stay reproducible from history.
- **Badge content**:
  - success: `当前热度：<偏热|偏冷|降温|回暖|中性>` with tier colour; hover `title` carries `资金面：USDT+USDC 稳定币净增发 · 7日 … · 30日 … · 截至 … UTC（北京 08:00） · F&G …` and any warnings;
  - loading: `当前热度：读取中…` (muted);
  - error / invalid payload: `当前热度：—` with the error in `title`;
  - no click target, no panel, no `aria-expanded`.
- **Auto-fetch**: the badge mounts with the selected trade and fetches `/api/capital-flow?anchor=…`; changing entry time aborts the previous request and never shows the previous trade's reading. It is read-only and does not mark a trade reviewed.
- **Layout**: badge lives inside `.detail-title-line` next to `h1`; `h1` text stays its own element (accessible heading name unchanged). No CSS overrides for `.timeframes`, button padding/min-width/font-size, `.chart-float-stack`, or header height.

## 4. Validation & Error Matrix

| Condition | Required result |
| --- | --- |
| non-GET | 405 |
| missing / blank / non-numeric / `<= 0` anchor | 400 `anchor is required` |
| stablecoin provider failure or malformed payload | 502 with a readable message; no fake neutral |
| FNG failure | 200 stablecoin result, `fearGreed: null`, warning; retry after 5 min |
| anchor before the combined stablecoin history supports 1 day | 502 `稳定币历史数据不足，无法计算资金面` |
| UI receives non-capital-flow 200 payload (e.g. test fallback `{}`) | show `当前热度：—` with `资金面返回格式异常`; never render `undefined` |
| selected trade changes while a request is in flight | old request aborted; old result never shown for the new trade |

## 5. Good / Base / Bad Cases

- **Good**: 2024-06-12 20:53 Beijing PEOPLE entry → data day 2024-06-12; 7D −$442M, 30D +$814M, F&G 72 Greed → title-row badge `当前热度：降温`; hover includes those numbers.
- **Base**: an entry at 00:15 Beijing reads the prior UTC day; 2023-12-05 main-rally sample → data day 2023-12-05, 7D +$480M, 30D +$3.69B, F&G 75 → `当前热度：偏热`.
- **Bad**: using `totalCirculatingUSD` (depeg noise); choosing the same calendar date at 00:15 Beijing (future by 8h); reading FNG for 6/13 at a 6/12 entry; hard-failing the badge because FNG timed out; re-adding a button to `.timeframes` or shrinking its controls.

## 6. Tests Required

- `tests/capital-flow.test.ts` — tier signs/flat thresholds, FNG extreme boundaries, as-of before/after 08:00 Beijing, 1D/7D/30D math, 30-bar history, no future FNG.
- `tests/capital-flow-service.test.ts` — joins feeds, caches, TTL refetch, FNG failure warning/backoff, malformed/failed stablecoin feeds.
- `tests/capital-flow-routes.test.ts` — registration, anchor parsing, 400/405/502, 200 payload.
- `tests/capital-flow-badge.test.tsx` — loading → `当前热度：偏冷`; fetch URL/signal; tooltip details; 502/unrelated-200 show `—` with error title.
- Manual browser smoke: old `热度` button absent; no new button in `.timeframes`; badge sits beside the instrument title; 1500/1366/1280 widths keep original button sizes; 2024-06-12 sample shows `降温`.

## 7. Wrong vs Correct

Wrong:

```ts
// At a 00:15 Beijing entry, index 6/12 — not yet known for 8 hours.
const asOf = utcDateOf(anchor);
const button = <button>资金面</button>; // re-compresses the original header controls
```

Correct:

```ts
// Use the last row whose 00:00 UTC supply timestamp is <= entry time.
for (let i = 0; i < rows.length; i += 1) {
  if (rows[i].ms <= anchor) index = i;
  else break;
}
// Always-visible reading beside the instrument title, no timeframe control added.
<h1>…</h1><CapitalFlowBadge entryTime={selectedTrade.entryTime} />
```
