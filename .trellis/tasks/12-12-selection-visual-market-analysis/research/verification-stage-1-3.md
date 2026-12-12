# 第 1–3 阶段实施与验证记录

## 范围与环境

- 仅实施 `implement.md` 第 1–3 阶段；未实现 Pi Agent 会话、业务运行服务/SQLite/API、选品 AI 面板。
- 所有命令均在隔离 worktree `E:/vibe/bl-review-worktrees/visual-analysis` 执行；未修改或启动主工作区 `E:/vibe/bl-review` 的服务，未操作用户图表。
- Runtime：Node.js `v26.15.0`、npm `11.21.3`。
- `npm ls --depth=0`：通过；关键依赖为 `@earendil-works/pi-coding-agent@1.9.0`、`playwright@1.60.0`、`typebox@1.3.27`、`lightweight-charts@5.2.0`。
- Node ESM 导入检查：Pi SDK、Playwright、TypeBox 均成功；Playwright Chromium executable 存在。

## 实现审计与修正

### 1. 领域契约与观察池

- `src/domain/visual-analysis.ts` 定义四种固定长度周期、run/item 状态、regime、结构化结果、窗口与图像元数据。
- `bars` 只校验 **任意整数 1–500**，测试覆盖 1、17、77、333、500，以及 0、501、小数、NaN、Infinity 和错误类型；没有固定窗口枚举。
- 热度选择只接收调用方已经筛选/排序的数组并取前 5/10/20；没有 `showAllRows` 输入。观察池在同 source 内 canonical 去重，保留 heat/baseline origins、空热度池、缺失映射 unavailable 和 mixed-source 拒绝。
- `/api/scan?method=heat` 增加服务端实际 `source + anchor`；`/api/market-heat` 响应语义未改。

### 2. 无未来 Candle Window Reader

- `src/server/visual-candle-window.ts` 独立注入三 source 的 `CandleSource` map，不经过 `/api/candles`，不修改现有 CandleSource 或 Coin Scan 默认分页行为。
- 每根入图 K 线同时满足 `open < anchor` 与 `open + timeframeMs(timeframe) <= anchor`。测试覆盖 10:05 历史锚点排除 10:00–10:15 K 线、10:15 允许该 K 线、实时 forming bar 和恰好收盘边界。
- OKX/Binance 由 Reader 以不超过 90 根的页向过去读取；Bitget 仅在本 Reader 请求上启用既有 `allowPaging`。覆盖 17/77/333/500、1D >90 根、原生 instrument、短历史、空数据、重复页、游标不推进和近期/内部数据洞。
- 本阶段没有新增业务路由或后台运行调用方；Reader 保持独立可测，后续运行服务组合接入属于第 5 阶段。

### 3. 专用裸 K Renderer 与真实 PNG

- 新增独立 `visual-analysis-chart.html` / `src/visual-analysis-chart/main.tsx`，不挂载完整 App。页面唯一的数据输入是一次性 render ticket；ticket 在响应前消费，页面不能选择来源或补历史。
- 固定 1200×680 chart + 88px 身份栏，输出 1200×768；对数价格轴、时间/价格轴、网格、红绿 CandlestickSeries，无成交量、技术指标、交易标记、画线或 crosshair。
- `takeScreenshot(false, false)` 后组合身份栏；后端校验真实 PNG signature/IHDR 尺寸并计算 SHA-256。
- Renderer 懒启动并复用 Chromium；专用 Vite 先由 OS 分配空闲端口，再使用 `strictPort: true`，实际 URL 从 `httpServer.address()` 获取，明确拒绝 5173。`dispose()` 关闭 browser 和 Vite。
- 看图时发现密集 fixture 首根蜡烛曾被左边界裁切。已修正为允许固定的一根逻辑 bar 空白 padding（`fixLeftEdge/fixRightEdge: false`），重新生成并复查四图；首尾蜡烛现均完整。空白逻辑位置不是额外 K 线，metadata 根数不变。

## 实际命令与结果

> “实施前基线”指本次续作开始时、已经包含上次中止遗留修改的 worktree 状态；不是 pristine HEAD 的伪装基线。

| 命令 | 结果 |
| --- | --- |
| `npm test`（续作开始基线） | **既有失败**：91 files 中 82 passed / 8 failed / 1 skipped；861 tests 中 741 passed / 119 failed / 1 skipped。 |
| `npx vitest run tests/visual-analysis-domain.test.ts tests/visual-candle-window.test.ts tests/visual-chart-renderer.test.ts tests/coin-scan-panel.test.tsx tests/scan-routes.test.ts` | **通过**：5 files，75 tests。 |
| `npx vitest run tests/visual-analysis-domain.test.ts tests/visual-candle-window.test.ts tests/visual-chart-renderer.test.ts tests/coin-scan-panel.test.tsx tests/scan-routes.test.ts tests/candlestick-cache.test.ts tests/binance-candles.test.ts tests/bitget-candles.test.ts tests/bitget-candles-paging.test.ts` | **通过**：9 files，126 tests；包含既有三来源缓存/分页兼容性。 |
| `VISUAL_ANALYSIS_CHROMIUM=1 npx vitest run tests/visual-chart-renderer.integration.test.ts --reporter=verbose` | **通过**：真实 Playwright Chromium，1 test；五次 render 只启动一次 browser，`afterAll` dispose 后 `browser.isConnected() === false`。 |
| `npx tsc --noEmit` | **通过**，无输出。 |
| `npx vite build` | **通过**，111 modules；同时产出 `dist/index.html` 与 `dist/visual-analysis-chart.html`。 |
| `git diff --check` | **通过**，无 whitespace 错误。 |
| `npm test`（最终复跑） | **既有失败，无新增失败套件**：91 files 中 82 passed / 8 failed / 1 skipped；862 tests 中 742 passed / 119 failed / 1 skipped。失败文件和错误签名与开始基线相同。 |

### 全量测试既有失败明细

- 七个既有 App `.test.tsx` 文件共 119 项均在 `src/ui/App.tsx:332` 因当前 Node/jsdom 环境的 `window.localStorage` 为 undefined 而失败：`app-chart-price`、`app-bitget-mode`、`app-drawing-snap`、`app-tag-management`、`app-review-progress`、`app-drawings`、`app-free-replay`。
- `tests/level-alert-parity.test.ts` 因 worktree 不含 `.trellis/tasks/archive/2026-10/10-20-anomaly-level-tracker/research/pool` 而在收集阶段 ENOENT。
- 未修改 jest-dom、localStorage、Vitest 配置或补齐归档 fixture；这些均不属于第 1–3 阶段。聚焦新增/受影响测试及 CandleSource 回归测试全部通过。

## PNG 证据

证据目录（可直接打开）：

`E:/vibe/bl-review-worktrees/visual-analysis/.trellis/tasks/12-12-selection-visual-market-analysis/research/out/`

| 图像 | requested / actual | bytes | SHA-256 |
| --- | ---: | ---: | --- |
| `up.png`（上涨，77 根） | 77 / 77 | 58,650 | `cfc204c7b7401231f3c0789fea977592cd58fb773470a89953ea26e169ff5cff` |
| `down.png`（下跌，53 根） | 53 / 53 | 59,082 | `1003d7ba28f98855c62a87ed3b5c079235abd4fc3e8f0c3c183069fb9556dea1` |
| `range.png`（震荡，91 根） | 91 / 91 | 60,226 | `85e2ad8c5e0bddd30894d54c2f1afef0aa7b9699d5aab3d133a09950c00a4116` |
| `short.png`（短历史） | 17 / 7 | 56,154 | `6f76b02c4025c6a08203898f3318013c2b980ac3bd9439f8f95c0861fa049103` |

- 同目录 `up.json` / `down.json` / `range.json` / `short.json` 保存各自完整元数据；`manifest.json` 汇总尺寸、字节数、hash、runtime 和 browser launch 次数。
- 四图均为 `binance / BTCUSDT / 15m`，analysis anchor 为 `2026-06-15T12:05:00.000Z`，last closed open 为 `2026-06-15T11:45:00.000Z`；12:00 开始、锚点时尚未收盘的 K 线不在图中。
- 集成测试逐张验证 PNG signature/IHDR、1200×768、非空字节、SHA-256、actualBars 和 `lastTimestamp + 15m <= anchor`；相同 range fixture 再渲染的 hash 与首次完全一致。
- 通过图像读取工具逐张目视检查：身份栏和时间/价格轴可读；上涨、下跌、震荡形态可区分；短历史显示 `insufficient_history`；首尾蜡烛完整；未见成交量副图、指标、标记、画线或 crosshair。

## 已知限制与未完成项

- PNG 使用固定合成 Candlestick fixture，证明的是真实 Chromium Canvas 渲染、字节和元数据链路，不冒充真实交易所数据或真实视觉模型分析。
- 第 4 阶段未做：未创建 Pi session、未调用真实视觉模型、未运行 `tools/visual-analysis-smoke.ts`，因此 AC5 仍未验证。
- 第 5 阶段未做：没有运行服务、SQLite 表、图片持久化目录协议、业务 API、取消/预算或 app-plugin 运行服务组合；当前 PNG 仅是任务研究证据。
- 第 6 阶段未做：没有 HeatScanResults AI 按钮、VisualAnalysisPanel、轮询或图片弹层。
- 基础资产映射只是已核查的同源初值；实际可交易/有数据校验需由后续运行链路执行。Binance 纳指保持明确 unavailable，不做跨源 fallback。
- 未执行 git commit / push / merge。
