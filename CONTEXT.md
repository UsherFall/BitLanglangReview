# Trading Review

This context defines the language for reviewing futures trades against market movement.

## Language

**Trade**:
A completed futures position from an entry time and price to an exit time and price. Each **Trade** comes from the second worksheet, `时间排列+去除金额错误单子`, and belongs to one instrument.
_Avoid_: order, transaction, row

**Trade ID**:
A stable identifier derived from a **Trade's** source sequence and core source fields: instrument, entry time, exit time, direction, entry price, exit price, and profit. A **Trade ID** must survive workbook sorting or row insertion while still distinguishing otherwise identical trades.
_Avoid_: row number, Excel index

**Instrument**:
The futures contract being traded, named with the exchange symbol such as `BTC-USDT-SWAP`.
_Avoid_: coin, pair, ticker

**Entry**:
The opening point of a **Trade**, defined by entry time, entry price, and direction.
_Avoid_: buy point, open marker

**Exit**:
The closing point of a **Trade**, defined by exit time and exit price.
_Avoid_: sell point, close marker

**Timeframe Candlestick Placement**:
The placement rule that an **Entry** or **Exit** belongs to the **Candlestick** in the active **Review Timeframe** whose time range contains that point's time.
_Avoid_: exact-minute placement on every timeframe, interpolated trade marker

**Candlestick**:
A time-bucketed OHLCV market bar for an **Instrument**.
_Avoid_: K line, price line

**Review Timeframe**:
The candlestick interval used while reviewing a **Trade**. Supported review timeframes are `5m`, `15m`, `1H`, `4H`, `1D`, `1W`, and `1M`; `1m` is intentionally excluded.
_Avoid_: one-minute chart

**Review Window**:
The initial candlestick range shown around a **Trade** during review. The default review window centers on the entry with 150 candlesticks before entry and 150 candlesticks after entry, then expands on demand as the reviewer scrolls, drags, or zooms the chart.
_Avoid_: fixed maximum range, tiny chart window, fixed hour range

**On-Demand Candlestick Loading**:
The chart behavior that automatically fetches more candlesticks when the reviewer navigates near the edge of the currently loaded range. The reviewer can expand both left into earlier market structure and right into later price action; unloaded ranges remain navigable blank space while fetching, and loaded candlesticks are stored in the **Candlestick Cache** so later reviews can reuse them.
_Avoid_: manual load-more button, preloading all history, fixed chart range

**Chart Navigation Anchor**:
The market time under the reviewer's active navigation point while dragging, scrolling, zooming, or using touchpad inertia on the candlestick chart. When the pointer is inside the chart, the **Chart Navigation Anchor** is the market time under that pointer; otherwise it is the market time at the center of the visible chart. **On-Demand Candlestick Loading** must not change the **Chart Navigation Anchor** while the reviewer is navigating or when newly loaded candlesticks are applied after navigation stops.
_Avoid_: drifting chart position, unstable drag point, jumpy time axis

**Market Data Source**:
The external source used to obtain **Candlesticks**. This project uses **Binance USDT-M perpetuals** for 选品, 市场热度, the Binance-named 币coin 高手账户, and **Free Replay**; OKX public market data serves 浪浪's xlsx 交割单; Bitget serves 个人 Bitget 账户的已平仓仓位 and 币coin 高手 Bitget-named accounts. A Bitget position's symbol does not always have a tradable Binance counterpart, and venues disagree on price for the same ticker — OKX `QNT-USDT-SWAP` trades near 46 on 4.7k USDT of daily volume while Binance `QNTUSDT` trades near 263 on 467M, and Bitget/OKX use different contract face values for some assets — so a review must bind each **Trade**'s chart to its own source venue and never swap venues mid-account. In **交易复盘** the venue is backend-owned: `/api/trades` attaches a `candleSource` to every Trade from its 来源 (see `review-source.ts`) and the chart reads only that. Free Replay has no fallback: it is bound to Binance, so a rate limit surfaces to the reviewer instead of being papered over with another venue's prices.
_Avoid_: quote provider, exchange data

**Candle Grid**:
Which exchange's day boundary a chart's `1D` / `1W` / `1M` candlesticks open on. The venues cut a day differently: **Binance** opens a day at 00:00 UTC = **08:00 Beijing**, **OKX** at 00:00 Beijing = 16:00Z the day before. The review charts follow their own source's grid, so a marker or reveal cursor is floored against the venue that produced its candlesticks — flooring against the other grid lands between candlesticks and shifts the review window 8 hours. Intraday timeframes (`1m`–`4H`) open on the same instant on both venues and are unaffected. A Free Replay `1M` bar therefore closes at the 1st 00:00Z, and an OKX one at the 1st 00:00 Beijing.
_Avoid_: one global day boundary, timezone-free flooring

**Source Workbook**:
The read-only Excel workbook that provides the original **Trades**. Review work must not modify the **Source Workbook**.
_Avoid_: database, editable workbook

**Review Store**:
The local SQLite data for user-created review content, including **Review Tags** and **Review Notes** attached to **Trades**.
_Avoid_: source sheet, Excel notes, browser-only state

**Candlestick Cache**:
The local SQLite copy of candlesticks fetched from the **Market Data Source**, keyed by instrument, review timeframe, and timestamp. It is a cache that can be refetched, not the source of truth.
_Avoid_: authoritative market archive

**Local Review Tool**:
The first version of the review website, intended for one reviewer on one local machine. It does not need accounts, shared permissions, or cross-device synchronization.
_Avoid_: team platform, cloud service

**Review Tag**:
A custom user-created label that groups **Trades** by review meaning, such as setup quality, mistake type, or strategy pattern. Each **Trade** can have zero or more **Review Tags**, and the first version does not provide preset tags. A tag name is a shared, global identifier: every **Trade** that carries the same name references the same tag, so renaming or deleting a tag updates all of those **Trades** at once rather than only the one being reviewed. In each review module (交易复盘 = 浪浪 xlsx + 个人 Bitget 持仓 + 币coin 订阅高手 Bit害害 的操作; 回溯复盘 = paper) the tag dropdown and per-tag `N 笔` count cover only that module's own **Trades** — the modules count separately — while tag names and rename/delete still act globally across all of them. 交易复盘's counts cover the whole merged module across its 来源 filter (not chased by queue filters), like every pre-merge module.
_Avoid_: category, single-select type, preset label, per-trade tag copy

**Review Note**:
One user-written summary attached to a **Trade** during review.
_Avoid_: comment thread, timeline note, memo

**Chart Drawing**:
A user-created price/time annotation attached to an **Instrument** and shown across **Trades** and **Review Timeframes** for that instrument. A **Chart Drawing** keeps the same prices across timeframes, while its times are placed on the containing **Candlestick** for the active **Review Timeframe**.
_Avoid_: trade-only drawing, timeframe-only drawing, temporary sketch, private drawing

**Review Queue**:
The ordered list of **Trades** shown for review. The default review queue is sorted by entry time from earliest to latest; optional sorting fields are entry time, return rate, profit, and holding duration, each in ascending or descending order.
_Avoid_: profit-ranked list as the default view

**Review Progress**:
The reviewer's progress through the current **Review Queue**. A **Trade** counts as reviewed when it has at least one **Review Tag**; **Review Notes** alone do not mark a **Trade** as reviewed. Review progress shows both the selected **Trade's** position in the current **Review Queue** and how many **Trades** in that queue have been reviewed.
_Avoid_: note-only progress, global progress ignoring active filters, completed trade state

**Review Filter**:
A condition that narrows the **Review Queue**. The first version supports filters by instrument, direction, time range, profit/loss result, review tag, and whether a review note exists.
_Avoid_: permanent grouping, saved screen

**Free Replay**:
A review mode for studying market movement from a reviewer-chosen **Instrument** and start time without requiring a **Trade**. A **Free Replay** reveals **Candlesticks** progressively from that start time in the active **Review Timeframe**.
_Avoid_: trade review, backtest, simulator

**Free Replay Instrument List**:
The selectable **Instruments** for **Free Replay**, loaded from Binance USDT-M `exchangeInfo` — matching the venue whose candlesticks the replay charts, so a listed instrument always resolves. The list covers every `TRADING` USDT-quoted contract regardless of `contractType`, which includes `TRADIFI_PERPETUAL` contracts (`QNTXUSDT`) and `1000x` face-value contracts (`1000SHIBUSDT`); no price scaling is applied, so such a contract charts at its own quoted scale. It does NOT cover instruments that exist only on OKX.
_Avoid_: source workbook instruments only, futures expiry list, spot pair list

**Trade Review**:
A review mode for studying a completed **Trade** with its entry, exit, review tags, review note, and chart drawings. Trade review uses the **Review Queue** to choose which trade is active.
_Avoid_: free replay, generic chart browsing

**Free Replay Cursor**:
The rightmost revealed **Candlestick** in a **Free Replay**. When the reviewer chooses a start time, the **Free Replay Cursor** belongs to the **Candlestick** whose time range contains the chosen time; when the reviewer switches **Review Timeframes**, it belongs to the candlestick whose time range contains the previous cursor candlestick's open time.
_Avoid_: chart center, mouse cursor, selected trade time

**Free Replay Reveal**:
The act of adding the next **Candlestick** to a **Free Replay** without removing previously revealed candlesticks. Revealing a candlestick advances the **Free Replay Cursor** but does not automatically move the visible chart range; future candlestick data may be prefetched but remains hidden until revealed.
_Avoid_: auto-play, scrolling the chart, replacing the visible window

**Free Replay Rewind**:
The act of hiding the latest revealed **Candlestick** in a **Free Replay** and moving the **Free Replay Cursor** back to the previous revealed candlestick. Rewind cannot move before the first candlestick selected by the replay start time.
_Avoid_: chart undo, browser back, deleting candlestick data

**Free Replay History**:
The candlesticks before the **Free Replay Cursor** that give the reviewer market context at the replay start. Free replay history loads on demand like the normal **Review Window**, while future candlesticks remain hidden until **Free Replay Reveal** exposes them.
_Avoid_: hidden past, replay future, fixed preload

**Free Replay Chart Context**:
The chart content shown during a **Free Replay**: candlesticks and instrument-level **Chart Drawings**, but not **Trade** entry or exit markers. Trade markers belong to **Trade Review** because free replay should not reveal the reviewer's past trade decisions.
_Avoid_: trade hints, entry marker, exit marker

**Free Replay Dataset**:
The single owner of a **Free Replay**'s four candlestick windows and their loads: the **Cursor** window (the only one App reads for the current price and open/close availability), the **Focus** window (one contiguous window around a focused order's entry, never merged with Cursor), the **Active** window (Focus while focused, otherwise Cursor), and the **Rendered** window (the only one the chart draws). It decides which owner receives each loaded page, rejects responses that belong to an older replay range (and, for Focus, an older focused order), keeps prefetched future candlesticks loaded-but-unrendered until a Cursor step, and defers append-type renders while the reviewer drags. Viewport anchoring, gesture triggers and drawing remain chart concerns.
_Avoid_: global chart store, merged focus window, replay cache

**Other Coin Panel** (其他币):
A floating panel that shows the candlesticks of a reviewer-chosen **Instrument** alongside the review chart, so the reviewer can compare another coin's move at the same moment. It appears in **交易复盘** and **Free Replay**, and it always reads from the same **Market Data Source** as the chart it sits beside — 交易复盘 uses the active trade's backend-assigned `candleSource` (OKX for 浪浪, Bitget for 个人/Bitget-named 高手, Binance-only for Binance-named 高手), Free Replay on Binance alone. A panel on a different venue than its host chart would contradict it (QNT trades near 263 on Binance and near 46 on OKX) and would cut the day on a different **Candle Grid**. In **Free Replay** it additionally follows the **Free Replay Cursor**: it renders nothing past the cursor, keeps later candlesticks loaded but hidden, refetches them as the cursor approaches the loaded edge, and re-anchors its window on the cursor when the reviewer switches instrument. Scrolling right of the cursor stays blank in that mode rather than pulling the future in. In **Trade Review** it is free to browse — the trade is already history, so the panel loads and shows whatever the reviewer scrolls to.
_Avoid_: future leak, second replay cursor, panel on a different venue than its chart

**Free Replay Session**:
The saved state of a **Free Replay**, including its selected **Instrument**, start time, active **Review Timeframe**, **Free Replay Cursor**, paper trading session, and reversible **Free Replay Review Status**. Free Replay sessions auto-save as history and can be restored so the reviewer resumes from where they left off.
_Avoid_: journal entry, review note

**Free Replay Review Status**:
A session-level `active | ended` state (11/10).「结束复盘」keeps the chart and orders mounted but freezes all Paper Trading changes and previous/next reveal commands, including keyboard shortcuts; positions, pending orders and stops remain unchanged. The reviewer can still inspect orders, drag/zoom and switch Review Timeframes.「恢复复盘」only flips the state back to `active` and never auto-starts Paper Trading. The status persists in SQLite as `free_replay_sessions.review_status`; legacy sessions without it are `active`. It is independent of `paperTrading.active`, and an ended same-key history restore must not resume or roll back the current scene.
_Avoid_: permanent completion, archived session, exit to home, forced close, `paperTrading.active=false`

**Paper Round** (模拟单回合):
One paper position in a **Free Replay**, from its first open to the moment it is FULLY closed — the annotation unit for paper trading, deliberately coarser than a fill so that a position scaled out in three partial closes is one reviewable round, not three. A round is identified by `paper:{instrument}:{startTime}:{positionId}` (`paperRoundReviewId` in `src/domain/paper-round.ts`): the session key makes it stable across restores, and `positionId` (`position-N`, persisted in the session blob) makes it stable within a session. Its market data (direction, prices, pnl, fill count) is DERIVED per request from `free_replay_sessions.paper_trading_json` by `groupFillsIntoRounds` — no round snapshot table exists, so the blob stays the single source of truth. A round whose position is still open is NOT a Paper Round yet: it has no closing price, so it stays out of the **Paper Round Library** until fully closed.
_Avoid_: paper trade, paper fill, partial close

**Paper Round Review** (回合批注):
The tags / one note / star attached to a **Paper Round**, stored in the SAME `trade_reviews` table as real trades under the round's `paper:` id. Reusing the table is what makes tag renaming free: tag NAMES are global, so a rename rewrites paper rows too, while per-tag `N 笔` counts stay module-scoped (`module: 'paper'` scopes to the `paper:` prefix, `trade`/`bitget` exclude it). One round's annotation is edited from TWO entries — the in-replay 单子 row (annotate while practising) and the **Paper Round Library** (tidy up afterwards) — both writing that one row. Deleting a **Free Replay Session** cascades its reviews away (`deleteReviewsByPrefix('paper:{instrument}:{startTime}:')`, trailing colon required): the round's market data dies with the blob, so keeping the annotation would leave a row nothing can render.
_Avoid_: separate paper review table, per-fill annotation

**Paper Round Library** (模拟单库):
The cross-session list of closed **Paper Rounds** on the 回溯复盘 home screen (sit next to 历史会话, no new top-level nav). Rows show direction / entry→exit / pnl / fill count / source session and sort by closing time descending, filterable by tag, star state, and source session. Clicking a row restores its source **Free Replay Session** and focuses the chart on that round. It answers the question the real-trade queue cannot: how did the practice trades I imagined actually resolve.
_Avoid_: paper backtest report, simulated PnL dashboard

**Free Replay Start Time**:
The reviewer-chosen local date and minute where a **Free Replay** begins. The start time is placed on the containing **Candlestick** in the active **Review Timeframe**.
_Avoid_: second-level timestamp, exchange server time, exact tick

**Instrument Scan** (选品):
A review mode for finding **Instruments** from the configured market-data source (Bitget USDT-FUTURES by default; Binance / OKX switchable) using pluggable scan methods. It is split into two sub-modules, **Crypto Scope** (加密: crypto + indices + commodities, 24/7) and **Equity Scope** (股票: US + Korean equities, session-gated) — the two pools are disjoint and are scanned separately, each with its own parameters. The module is a two-step pipeline (10/21): the **Shrink Method** (「主升浪候选」) scans for consolidation candidates, the user marks the levels that matter on the chart (**Chart Drawing**), and **Level Watch** (「标线监控」) follows the marked instruments. Methods: the **Shrink Method** (主升浪候选, both sub-modules), **Level Watch** (标线监控, both sub-modules — it crosses scopes because the watch list is the user's own drawn lines), the **Heat Method** (活跃度, the overall market-temperature reading of the Top80 pool plus a Top120 activity worklist of relative quote-volume and range expansion — see **Activity Candidate**; **crypto scope only**), and the box-braces method (箱体蓄力, served by `/api/scan?method=box` but without a panel entry as of 10/21). An **Instrument Scan** is a parameterized panel: choose a sub-module and a method, scan, then read a ranked result list. The candidate pool covers crypto, indices, commodities and the two supported equity markets (US, Korea) — Hong Kong / A-share / pre-IPO instruments are out of scope (**Scan Pool Policy**). A **TradFi Instrument** whose underlying **Market Session** is closed at the scan anchor is dropped (**Session Gating**), and an open one is judged only on the candles that contain real trading time (**Session-only Series**), so a closed-market contract never occupies a top slot and a closed-market stretch can never read as a quiet band.
_Avoid_: coin scanner, single mixed pool
_Avoid_: market screener, strategy backtest

**Shrink Method** (主升浪候选):
The first **Instrument Scan** method, available in both sub-modules — labeled 「主升浪候选」 since 10/21 (it was briefly mislabeled 「距你标的线」, which described only the row's readout, not what the scan looks for). It scans the sub-module's **whole scan-pool universe** above a low 24h quote-volume floor (USDT-FUTURES only) — there is **no top-N slice**; `扫描数量` is only an optional upper bound. The user's stance (10/21): 「主要找的还是盘整有机会开主升浪的币」 — the method looks for coins that have consolidated long enough to be candidates for a main rally, and the judgement of which candidate is worth watching stays with the user's drawn levels, not the algorithm. The pool applies the **Scan Pool Policy**, the sub-module's **Scan Scope**, and **Session Gating**; a **Coarse Screen** then decides which instruments become rows (the 盘整 candidates), each row's window holds only **Session-only Series** candles, and each row additionally reports its **Level Alert** (距线) — how far the price sits from the user's drawn level, should there be one. Rows sort by that distance.
_Avoid_: volume drop filter, low volume watch

**Level Alert** (距线):
How far the current price sits from a **Chart Drawing** level the user drew (horizontal line or ray), measured on the **Instrument's** candles for one **Review Timeframe**: a distance percentage plus a three-tier state (很近 / 较近 / 还远; internal `alert` / `watch` / `far`). The distance is scaled by that coin's own volatility on that timeframe (the median per-bar range — BTC and an altcoin each use their own ruler, so a fixed percentage would misjudge BTC). Levels are ALWAYS user-drawn: nine attempts at automatic structure detection failed and the user ruled the algorithm cannot implement the judgement (10-20). A level drawn on one venue's chart is rescaled to the measuring venue's price basis before the distance is computed. The measurement powers both the **Shrink Method**'s 距线 column and **Level Watch**.
_Avoid_: automatic support/resistance detection, fixed-percent proximity

**Level Watch** (标线监控):
The **Instrument Scan** method (「标线监控」, 10/21) that follows the marked instruments: its rows are every **Instrument** with a drawn **Chart Drawing** level (any scan timeframe, matched by canonical symbol), NOT the **Coarse Screen**'s survivors — a marked coin stays in the watch list even after it stops satisfying the 盘整 gates, because the point of watching is exactly what happens after the box breaks down or trends. It crosses sub-modules and includes closed markets, reports each row's price / 24h change / **Level Alert** per timeframe sorted by distance, and lists the marked instruments the current market-data source cannot resolve instead of dropping them silently.
_Avoid_: a second candidate screen, auto-refreshing alert feed

**Box-braces** (箱体蓄力 / squeeze):
The shape the reviewer scans for that the **Shrink Method** cannot express (10/18): a box measured by **height**, not volatility. A window qualifies when its close is still inside the box (**not broken yet**), its high does not exceed the high of the move that preceded it (**under a move**, not a new leg), and its height is at most 0.65 of that move's travel (**squeezed**); the reported box is the longest qualifying window. It is deliberately look-ahead free — the scan fires on the bar BEFORE the breakout — and judges only the last `SQUEEZE_MAX_RUN` (30) bars, so a structure spanning months is described by its tail. Implemented as `detectBoxBrace` in `src/domain/box-brace.ts` and served as `/api/scan?method=box` (`CoinScanService.scanBoxBrace`, `BoxScanResults` panel). Measured 10/18: it fires on a median of ~244 instruments per day, so it is a description of the shape, not a shortlist on its own.
_Avoid_: triangle, triangle apex, trendline structure, swing geometry

**Coarse Screen** (粗筛):
The **Instrument Scan**'s row gate: on the daily series, an instrument becomes a row only when its recent window is **long enough, tight enough, and no longer trending** — expressed **relative to the rest of the pool** (a rank against the pool's own range and net-drift distribution), never as a fixed absolute range. This keeps the gate self-calibrating as the market changes; precision is deliberately left to the user's drawn levels (**Level Alert**) and the **Level Watch** view — not to another algorithmic gate — and a wide-range structure (see ACE) is not expected to pass. The one deliberate exception is a fixed near-zero FLOOR under where the price sits inside its whole daily series (排除趴在序列绝对底部者, 10/13) — an absolute rail on **position**, not on range, and a precision patch rather than a screen (~97.6% of the pool passes it). The screen's judgement (10/21): the 盘整-candidate idea is right — the user looks for coins consolidated with a chance to start a main rally.
_Avoid_: absolute range threshold, top-N slice

**TradFi Instrument** (传统市场合约):
A Binance USDT-M perpetual whose underlying asset is a traditional-market instrument, classified by the exchange's `underlyingType` (`EQUITY` for US equities and ETFs, `HK_EQUITY` / `KR_EQUITY` / `CN_EQUITY` for the other three equity markets, `COMMODITY` for metals/oil, `PREMARKET` for pre-IPO). Binance prints 24/7 candlesticks for these even when the underlying exchange is closed — closed markets just go quiet, which would otherwise trip a volatility-shrink scan. Measured (09/16): Binance equity perps really trade ~24/5, so only weekends collapse to 1–2% of peak volume while a US holiday keeps ~half — which is why a session table, not the data, decides what is closed. US and Korean equities are scanned and **Session Gated**; `COMMODITY` is never gated (it trades around the clock with real volume); `HK_EQUITY` / `CN_EQUITY` / `PREMARKET` are excluded from the scan pool entirely (**Scan Pool Policy**).
_Avoid_: stock, index future

**Market Session** (交易时段):
The recurring hours during which an exchange is open, defined in that exchange's local timezone (US equities 04:00–20:00 ET — pre-market + regular + after-hours as one window, the thin 20:00–04:00 overnight session treated as closed; HK/A-share with a lunch break; KR 09:00–15:30 KST), with all-day holidays and early closes applied. DST is resolved by the IANA timezone data, not by hand-written offsets. Whether a **TradFi Instrument** participates in an **Instrument Scan** is decided by its **Market Session** at the scan **anchor**.
_Avoid_: UTC trading window, exchange uptime

**Session Gating** (休市跳过):
Excluding instruments whose underlying **Market Session** is closed at the scan anchor. Gating runs after the 24h quote-volume floor, so a closed **TradFi Instrument** never reaches the **Coarse Screen** and never fires candle requests. Skipped instruments are reported back as `skippedInstruments` and shown in the UI as 「已跳过 N 个休市标的」. A metadata outage turns gating off (the scan still runs unfiltered) — the response then carries `metadataUnavailable` and the UI states it, rather than quietly listing closed markets.
_Avoid_: market filter, closed-market ban**Session-only Series** (会话序列):
The candle series an **Instrument Scan** actually measures for a session-gated instrument: every candle whose span `[open, open + timeframe)` contains no trading time of its **Market Session** is dropped before the detector runs, so weekends / holidays / overnight stretches — and for the UTC-aligned daily candles whole non-trading days — can never read as a quiet 蓄力 band. The scan requests 2× the raw window for gated instruments (Binance's cheapest klines weight band) so the same number of tradable candles remains. Ungated classes (crypto, commodity) keep every candle.
_Avoid_: 24/7 series, unfiltered candles**Scan Pool Policy** (选品池范围):
Which instrument classes an **Instrument Scan** covers at all: crypto, indices, commodities, US equities and Korean equities. Hong Kong / A-share equities and pre-IPO contracts are excluded — pre-IPO has no underlying market to be open or closed, and the other two sit below the volume floor in practice. Classes outside the policy are not reported as skips; they are simply not part of the universe. An unclassified instrument stays in the pool, so a metadata outage can never empty a scan.
_Avoid_: unsupported-market filter, silent drop

**市场温度 (Market Temperature)**:
A five-tier heat reading of the market at a review anchor, shown in the 选品「热度」results, synthesized from the breadth (share of pool members up) and the pool's median 24h change into 热市/偏热/中性/偏冷/冷市. The thresholds are calibration constants, not user-adjustable per reading. It measures **price breadth**, not money flow; the trade-review detail header's old「热度」entry has been replaced by **资金面 (Capital Flow)**.
_Avoid_: 大盘指数, 市场情绪打分

**资金面 (Capital Flow)**:
The always-visible compact reading in the trade title row (「当前热度：偏冷/降温/…」), replacing the old trade-review「热度」button. It auto-loads at a **Trade's** entry anchor from USDT+USDC circulating-supply net issuance over 1D / 7D / 30D (DefiLlama) plus Alternative.me Fear & Greed, without API keys or persistence; the supporting numbers are in its hover title. Daily values are UTC 00:00 (08:00 Beijing) and are aligned to the last complete day at or before the entry; the directional tier is 偏热 / 偏冷 / 降温 / 回暖 / 中性, derived from the signs of the 7D and 30D net-issuance percentages. It answers whether stablecoin buying power is expanding, not whether 大饼 is rising.
_Avoid_: 大饼方向, 全市场净流入, 市场温度

**Market Heat Pool** (热度标的池):
The universe a **Market Temperature** reading covers: the Binance USDT-M perpetuals with the largest current 24h quote volume (top ~80) after the **Scan Pool Policy** and **Session Gating** have dropped non-covered classes and closed **TradFi Instruments**, plus the reviewed **Trade's** instrument forced in by base-asset normalization (OKX `BTC-USDT-SWAP` and Bitget/Binance `BTCUSDT` map to the same Binance symbol). A pool member without a 24h history at the anchor (listed later) is skipped and reported, not counted flat.
_Avoid_: OKX swap pool, source-workbook instruments only

**Activity Candidate**:
A row in the 选品 `heat` method's worklist, drawn from the selected source's Top120 liquid instruments rather than only the Top80 **Market Heat Pool**. It compares rolling24h quote volume and high-low range with the median of the last 20 completed daily candles, and uses `sqrt(volumeRatio × rangeRatio)` to order which chart to inspect first. Recent4h quote intensity distinguishes acceleration from cooling. These metrics allocate reviewer attention only: they do not detect convergence, assign direction, or serve as an entry veto. Missing baselines render `—` and sort last. The worklist shows 20 rows by default with sorting, recency filters, expansion and a same-source chart action; no **Level Watch** subscription is required. The low-volatility **Shrink Method** remains a complementary path because quiet structures can be missed by activity screening.
_Avoid_: buy score, win-rate score, automatic convergence detector

**Visual Analysis Run** (AI 行情分析运行):
A single auditable research run started from the 选品 **Heat Method** result. It freezes the current filtered/sorted activity worklist's first 5 / 10 / 20 rows, then adds the configured BTC, gold and Nasdaq baseline assets from the SAME **Market Data Source** and analysis anchor. Duplicate assets retain heat/baseline provenance; a missing mapping or missing same-source data is explicitly unavailable, never replaced by another venue. Only one run may be queued/running; inside that run up to five independent item Sessions execute concurrently. Cancellation, timeout and per-item failure preserve completed evidence instead of inventing a normal empty/range result.
_Avoid_: trading signal, backtest, cross-source comparison, multiple concurrent runs

**Visual Chart View**:
One persisted bare-Candlestick PNG requested by the isolated visual Agent for `1D`, `4H`, `1H` or `15m` and any integer 1–500 bars. Every candle must satisfy `open < analysisAnchor` and `open + timeframeMs(timeframe) <= analysisAnchor`; pagination, missing recent bars and data holes never get filled from the future or another source. The fixed Chromium renderer includes only candles, axes/grid and identity metadata — no volume, indicators, drawings, trade markers or crosshair. `viewsUsed` comes from successful image tool results, not merely files written to disk, and every referenced image can be reopened from its controlled relative reference. Results are reading/research aids and never alter heat scores, scan order, drawings, replay or trading state.
_Avoid_: screenshot of the user's viewport, fixed bar presets, indicator chart, automatic trading

**交易复盘 (Trade Review)**:
The single trade-review module (nav label `交易复盘`), parallel to **回溯复盘 / 选品**. It merges THREE data origins into one queue/detail/chart workspace: (1) **浪浪**'s xlsx 交割单 workbook (4808 trades, raw sha256 ids, OKX-style instruments, `sourceNote` = the workbook 备注 column — `多次卖出`/`多次买入`… — which is NEVER a source tag); (2) **个人** Bitget 账户的已平仓仓位 (`bg-` ids, 59 trades from `data/bitget-keys.json` cached in SQLite, OKX-style instruments); (3) **币coin订阅实盘** — 订阅高手 Bit害害 的操作 (`bc-` ids, 402 ops from `data/bcoin/`, re-read per request). The **来源** dropdown separates them; its DEFAULT is **个人 · Bitget** (`bitget:history-position`), `全部来源` (`source=all`) is explicit, and 浪浪's workbook is `xlsx:langlang`. 来源 identity is derived from the trade ID prefix (`bg-` / `bc-` / sha256 hex) in `reviewSourceKeyOf`, never from `sourceNote`. `GET /api/trades` returns `sources` (key, label, count, candleSource) and attaches a `candleSource` to every trade; the frontend uses the active trade's `candleSource` for the chart and the 其他币/龙头 panels and passes it unchanged to `/api/candles?source=`. The venue rule lives ONCE in `src/domain/review-source.ts`: 浪浪 → OKX, 个人 Bitget → Bitget, 币coin Bitget-named accounts → Bitget, 币coin Binance-named accounts → `binance-only` (native symbols such as `1000PEPEUSDT`). 「显示全部开平仓」 fetches only the active trade's own 来源, so markers from a different venue (same symbol `BTC-USDT-SWAP` on OKX vs Bitget) never land on the wrong price scale. Tag names stay global while per-tag `N 笔` counts are scoped to the whole merged module (all three sources); `/api/reviews` and `/api/tags/*` with `module=trade` (or legacy `bitget`) answer that merged scope. Existing annotations are keyed by trade id, so the merge migrates nothing. The **来源** selector sits at the TOP of the 交易复盘 sidebar, outside the 筛选 block: the matching data-source bar appears below it only after a source is chosen — 个人 → 「个人 Bitget 仓位」 (key config + sync), a 币coin 高手 → 「币coin 订阅实盘（Bit害害）」 (login + sync), 浪浪 → a read-only hint with no sync bar, 全部来源 → both bars. Each bar carries a title; 浪浪's xlsx needs none.
_Avoid_: separate 交割单复盘 / 个人交割单复盘 modules, deriving 来源 from `sourceNote`, letting the client guess a venue from the symbol, defaulting the queue to the mixed-source view.

**币coin订阅实盘 (币coin Subscribed Live Source)**:
The 币coin App's subscribed-高手 实盘操作流水, merged into the **交易复盘** queue by `src/server/bcoin-import.ts`. Every mapped **Trade** id is `bc-`-prefixed (content-hashed from the op `id`, so re-fetching keeps annotations attached) and carries `sourceNote = bcoin:<高手>/<账户>`, which is its 来源 key and powers the per-row account label. The data is never copied into SQLite: it lives in `data/bcoin/` (`fetch_all.py` output, re-read per request), so deleting the folder removes the trades and re-fetching restores them with reviews intact.

**币coin登录 (币coin Login)**:
`POST /user/login` is the one 币coin endpoint that needs neither signature nor decryption, so **login runs natively in the review server** (`src/server/bcoin-auth.ts`) on any machine: the UI bar posts phone+password once, the password is never stored, and the returned token is written to `tools/bcoin-fetcher/session.json` (python `save_session`-shaped, git-ignored). Interface login may kick the phone App offline for a moment — that is a 币coin server behavior, not a defect to hide.

**币coin同步 (币coin Sync)**:
The one-click data refresh: the server runs `tools/bcoin-fetcher/fetch_all.py` itself (`src/server/bcoin-sync.ts`) and the output lands straight in `data/bcoin/` — no server restart, the queue re-reads per request. Signing/decryption lives in the App's arm64 native lib (`libns.so`), so the execution layer is WSL2 + `qemu-user` (binfmt) with an arm64 glibc sysroot at `/opt/arm64-sysroot` via `QEMU_LD_PREFIX`; the server bootstraps that layer itself on first sync. Non-Windows machines set `BCOIN_SYNC_COMMAND` to run the fetcher wherever it lives (e.g. arm64 Linux or the phone's proot). A sync that returns 0 ops with a session present reads as "token 过期" and points back to 登录.
_Avoid_: storing the 币coin password, auto-relogin on a schedule (it would keep kicking the App offline), persisting fetched ops into the review database, a separate top-level module for the 高手.

**已平仓历史仓位 (History Position)**:
A fully closed Bitget USDT-FUTURES position cycle (open → close), one row of the private `v2/mix/position/history-position` endpoint. It maps into one **Trade** via `src/server/bitget-import.ts` (id prefix `bg-`). Bitget cannot supply leverage/margin/peak value/a leverage-inclusive return rate, so those **Trade** fields stay `null` and the UI renders "—"; `profit` uses `netProfit` (already includes funding and both fees).
_Avoid_: treating a history-position row as a raw fill/order.

**Bitget 密钥 (Bitget Keys)**:
`apiKey`/`secret`/`passphrase` stored ONLY in local `data/bitget-keys.json` (0600, git-ignored). Keys are read-only (no trade/transfer/withdraw permission) and never returned by any `/api/bitget/*` response; only `configured: boolean` is exposed.

**订阅复盘 (币coin Leader Review)** → renamed into the **币coin订阅实盘** source of **交易复盘** (the fifth top-level module was short-lived: 高手' orders belong in the merged 交易复盘 queue next to 个人's Bitget positions and 浪浪's xlsx trades, separated by the **来源** filter, not behind their own nav button).

**高手操作 (Leader Operation)**:
One row of a subscribed leader's 币coin 操作流水, the reviewable unit of the **币coin订阅实盘** source, mapped by `src/server/bcoin-import.ts`. `type` is the SIDE (`1` 多 / `2` 空 — the stream mixes opens, adds and closes without labelling which, calibrated against the App's own operation-feed text and the `minBenifit ≈ (closePrice − openPrice) × maxPosition` relation); `openPrice` is the position's 开仓均价 and `closePrice` the action's 成交价, so the chart shows both anchors on the action's candle. The feed carries only the action time, so entry time = exit time = `firstTime` (Shanghai) and holding duration is 0 — the review window centers on the action, and inventing an entry time would misplace it. The instrument stays the leader's NATIVE symbol (`BTCUSDT`, including Binance face-value symbols like `1000PEPEUSDT`), and the chart's **Market Data Source** follows the account named in `sourceNote`: a Binance-named account charts on Binance (`binance-only`, native symbol), any other on Bitget — a venue must never be swapped mid-account, because prices and face values differ.
_Avoid_: open/close interpretation of `type`, renaming symbols to OKX form, one fixed venue for all leaders.

## Example Dialogue

Reviewer: Show me the BTC-USDT-SWAP trade from 2022-05-24 on the candlestick chart.

Developer: The chart loads candlesticks for that instrument from OKX and overlays the trade's entry and exit points; the trade ID keeps its review data matched even if the source workbook is reordered.

Reviewer: On the four-hour chart, the entry happened at 01:17. Which candlestick owns it?

Developer: Timeframe candlestick placement puts that entry on the four-hour candlestick whose range contains 01:17, not on a separate minute-level position.

Reviewer: Then I will assign review tags and write a review note for that trade.

Developer: Review tags are created by the reviewer as needed instead of coming from a preset list.

Reviewer: If I draw a support line on ETH while reviewing one trade, should I see it on another ETH trade and on the four-hour chart too?

Developer: Yes. A chart drawing belongs to the instrument, so it appears across trades and review timeframes for that instrument; the active timeframe decides which candlestick owns each drawing time.

Reviewer: Each trade only needs one review note in the first version.

Developer: The reviewer can switch the candlestick chart between supported review timeframes, starting from five minutes and above.

Reviewer: Center the initial review window on entry with 150 candlesticks before and 150 candlesticks after.

Developer: If the reviewer drags or zooms beyond the loaded candlesticks, load more from the market data source and cache them locally.

Reviewer: While more candlesticks are loading, do not pull the chart away from where I dragged it.

Developer: On-demand candlestick loading keeps the reviewer's chart navigation anchor stable during dragging, scrolling, zooming, and touchpad inertia; newly loaded candlesticks are applied after navigation stops without changing the market time under the pointer or chart center.

Developer: Those review tags and notes are saved in the review store, while the source workbook remains unchanged.

Developer: Candlesticks fetched from OKX are stored in the candlestick cache so repeated reviews are faster.

Reviewer: This is a local review tool for my own replay work, not a shared team system.

Developer: The review queue starts from the earliest trade and moves forward through time.

Reviewer: I can filter the queue by instrument, direction, date, result, tag, or missing review note.

Reviewer: I also want to choose BTC-USDT-SWAP and start from a specific time, then reveal candlesticks one by one.

Developer: That is a free replay, because it studies the instrument's candlesticks directly instead of starting from a trade.

Reviewer: I want to switch between reviewing my completed trades and replaying any instrument from any time.

Developer: Trade review and free replay are separate review modes, because one starts from the review queue and the other starts from an instrument and replay start time.

Reviewer: Free replay should let me choose instruments even if I did not trade them before.

Developer: The free replay instrument list comes from OKX swap instruments, not only from the source workbook.

Reviewer: If I start at 10:07 on the 15-minute chart, which candlestick appears first?

Developer: The free replay cursor is the 10:00 candlestick, because that candlestick contains 10:07.

Reviewer: If I have revealed up to the 10:35 candlestick on the five-minute chart and switch to fifteen minutes, where does replay land?

Developer: It lands on the 10:30 candlestick, because the previous cursor candlestick's open time belongs to that fifteen-minute candlestick.

Reviewer: When I press the right arrow, show the next candlestick, but do not move my chart view.

Developer: A free replay reveal appends the next candlestick and advances the cursor, while leaving the visible chart range under the reviewer's control.

Reviewer: I still want to see the market structure before my chosen start time.

Developer: Free replay history shows and expands earlier candlesticks on demand, while later candlesticks remain controlled by reveal and rewind.

Reviewer: The tag I named "箱体突破后找拐点" is awkward; I want to rename it to "假突破" instead.

Developer: The tag name is shared across every trade that carries it, so renaming it updates all of those trades at once.

Reviewer: If five trades use "箱体突破后找拐点" today, what happens after I rename it?

Developer: All five trades now show "假突破", the old name disappears from the tag list and the filter dropdown, and a filter set to the old name moves to the new name so the queue does not empty out.

Reviewer: If I press the left arrow, hide the latest candlestick and go back one step.

Developer: Free replay rewind removes only the latest revealed candlestick from view and cannot rewind before the starting candlestick.

Reviewer: If I close the page, can I continue the same free replay later?

Developer: Free replay sessions auto-save as history and can be restored, including the reveal cursor and paper trading state, so the review continues where it left off.

Reviewer: I want to choose the free replay start time from a picker.

Developer: The free replay start time is selected as a local date and minute, then mapped to the containing candlestick.

Reviewer: Do not show my historical trade entry and exit markers during free replay.

Developer: Free replay chart context excludes trade markers so the reviewer can judge the market without seeing past trade decisions.

Reviewer: I want to find coins that are consolidating with a chance to start a main rally.

Developer: That is the 选品 module's 主升浪候选 method: it runs the 1D coarse screen over the whole pool (long enough, tight enough, no longer trending, not hugging the series bottom), one row per candidate, and shows how far the price sits from any level you drew. You mark the levels that matter on the coins worth watching, and the 标线监控 view then follows the marked coins — including the ones that stop passing the coarse screen.

Reviewer: One of the scanned coins looks worth replaying.

Developer: Clicking a coin scan result row starts a free replay on that instrument from its newest completed candlestick, in the timeframe that was scanned.

Reviewer: It is Saturday — why is TSLAUSDT missing from the coin scan while BTCUSDT and XAUUSDT still show up?

Developer: Binance marks TSLAUSDT as a US equity perpetual. The NYSE **Market Session** is closed at the scan anchor, so **Session Gating** drops it from the scan pool and the UI reports it under 「已跳过休市标的」. BTCUSDT is crypto and XAUUSDT is a commodity — neither class is session-gated — so they keep scanning normally.

Reviewer: This ETH long was opened at noon — was the whole market hot that day or was ETH moving on its own?

Developer: Open the 市场热度 panel on that trade. It reads the **Market Heat Pool** at the trade's entry anchor and shows whether most pool members were up and how hard (the 24h median move), which tells you if it was a broad hot market or an isolated move. You can switch the anchor to the exit time to see how the 场子 felt at the close.
