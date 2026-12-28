# 现状证据：选品扫描结果为什么刷新即丢

调查日期：2026-12-28。仅记录代码事实与既有契约，不构成产品决策。

## 1. 选品结果只活在 React 内存里

- `src/ui/App.tsx:220`：`reviewMode` 初始值固定为 `'trade'`。刷新/重新打开后不会回到「选品」。
- `src/ui/App.tsx:284`：`scanResult` 是 `useState<ScanResult | null>(null)`，没有初始化读取，也没有写入持久层。整页重载或 App 重新挂载即变回 `null`。
- `src/ui/App.tsx:1025–1051`：选品工作区直接读这个 `scanResult`；为 `null` 时 `CoinScanResults` 显示「在左侧选择参数并点击『扫描』」。
- `src/ui/CoinScanPanel.tsx:83–94`：方法、行情源、品种、`topN`、最低成交额、扫描时间点、scanning/error/warnings 全是组件本地 state；重载后全部回到默认值。`scope` / `source` 的上层副本也在 `App.tsx:295,301`，同样只在内存。
- `src/ui/CoinScanPanel.tsx:149–199`：点击扫描后 `fetch('/api/scan?...')`，结果只经 `onScanned` 写进上述内存 state；服务端没有保存本次响应，客户端也没有另存。

因此，刷新后既没有选品页，也没有上次的参数、方法、来源和结果；必须重新进入「选品」并整池重算。

## 2. 已有持久化只保存了周边标记，不保存快照

- 龙头币、降权币：`window.localStorage`（`src/ui/App.tsx:149–152, 218–219, 389–399`），刷新后仍在，但只是标记列表，不含扫描行/价格/距线。
- 画线：`data/review.sqlite` 的 drawing store，重启仍在；它会影响下一次扫描的「距线」读数，但不是扫描结果。
- 自由回放：完整会话（标的、游标、时间周期、模拟交易、reviewStatus）在 SQLite，且有自动保存/恢复流程（`.trellis/spec/frontend/free-replay-session-lifecycle.md`）。
- AI 行情分析：服务端 `visual_analysis_runs/items/views/events` 与 PNG 已持久化（`src/server/visual-analysis-store.ts`），但浏览器只在 `App.tsx:287` 的 `visualAnalysisRunId` 内存 state 中记着当前 run id；`App.tsx:1027–1038` 只在该 id 非空时挂载面板。刷新后服务端记录还在，页面却找不回它；如果 run 仍在运行，新发起还会被单运行约束拒绝。当前路由只有按 id 读、创建、取消、读图，没有「最近 run / 当前 run」读取入口。

## 3. 为什么不能靠现有缓存避免重扫

- 选品没有响应级缓存。`CoinScanService.scanShrink` / `scanWatch` 每次调用都重新取 ticker、重新做粗筛/距线聚合，并按 `refresh` 规则读取/刷新 K 线缓存（`src/server/coin-scan-service.ts:149–199, 378–421`）。
- 服务器 K 线 SQLite 缓存能让历史锚点少打一些行情请求，但仍要重新计算整池；实时扫描（未指定 anchor）还会按新鲜度规则刷新缓存（`.trellis/spec/server/coin-scan.md`「Candle cache freshness」）。
- 现有 spec 记录的实测规模：Bitget 加密全池曾为 408 个候选 → 1124 个 klines 请求、约 58 秒。缓存不会让「重新点一次扫描 / 刷新页面再扫」变成瞬时恢复。
- 热度方法在 `MarketHeatService` 有按 anchor 的内存 memo（`src/server/market-heat-service.ts`），但只活在服务进程里，且页面刷新后不会自动重放同一请求；它不是跨重启的扫描结果存储。
- 画线/升降权不是扫描结果：画线在刷新后还在，但距线数值仍是扫描当时算出的快照，除非重新扫描；当前 UI 没有「结果何时生成」的显式时间标签（`scannedAt` 在响应里有，但结果页不显示）。

## 4. 现有约束与可复用模式

- 本项目是单人本地复盘工具，不需要账号、共享或跨设备同步（`CONTEXT.md`「Local Review Tool」）。
- 持久数据走 `data/review.sqlite` + Store 类（WAL）；浏览器 localStorage 目前只用于侧栏、龙头、降权这类 UI/标记配置。前端 spec 写的是：持久状态属于 SQLite Store，浏览器状态除非通过 API 显式保存，否则视为临时。
- 扫描响应可序列化（`ScanResponse` / `LevelWatchResponse` / `BoxBraceScanResponse` / `HeatScanPayload` 都是纯 JSON 数据），并各自带 `params` / `scannedAt` / `source` / `anchor`；`heat` 在 `scan-routes.ts` 附加 `source` 和 `anchor`。结果中不含函数、类实例或二进制。
- 结果自带扫描时使用的上下文：`shrink` 的 `params` 含 method/scope/source/topN/minQuoteVolume24h/anchor；`watch` 含 method/source/anchor；`heat` 含 source/anchor（请求没有 heat 专属 topN/volume 参数）。因此快照可以自描述，恢复时不必猜参数。
- `ScanResult` 目前是 UI 类型（`CoinScanPanel.tsx:20–25`）；`heat` 额外带 `anchorLabel`，它是展示派生值，不是服务端响应字段。

## 5. 证据结论

问题不是行情缓存没命中，而是**扫描输出从未被保存**：页面刷新把 `reviewMode`、扫描参数、结果对象一起丢失。要避免重扫，必须持久化一份「上次扫描快照」（结果 + 恢复界面所需的请求上下文），并在进入选品时读回；仅仅加缓存或换 API 不解决页面状态丢失。
