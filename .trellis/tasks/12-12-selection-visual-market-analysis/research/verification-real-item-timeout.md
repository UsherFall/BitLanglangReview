# 真实单品种 item_timeout：根因修复与验证

## 范围与结论

- 本轮只在 `E:/vibe/bl-review-worktrees/visual-analysis` 工作；未修改主工作区，未 commit / push / merge。
- 根因是**单品种 120 秒默认预算不足以覆盖真实多轮视觉分析**，不是视觉模型或全部图片失败。
- 共享默认单品种预算已调整为 **300 秒**；6 个有效视图、8 次取图调用、30 分钟全任务预算、顺序执行及取消语义均保持不变。
- 新增真实 Service seam 的 150 秒保存回归，先在旧代码变红，再在修复后通过。
- 真实 `bitget/SANTOSUSDT`、anchor `1797086590652` 单品种重放耗时 **183,253ms**，超过旧预算而低于新预算；真实模型实看 6 张真实行情 PNG，通过实际 `save_market_analysis` 保存并 `terminate`，新 SQLite 中 run/item 均为 `completed`。
- 未修改既有交互图表、Renderer 或 `Object is disposed` 相关路径；没有复现依据，不顺带改图表。

## 诊断与根因证据

### 原真实运行

原运行：`6f138feb-9d91-4f23-be8e-5e8463bed7ef`。

只读查询当前 worktree 的 `data/review.sqlite` 后确认：

- 模型为 `zhanlu/moma/kimi-k3.1-pro`，image input 已声明，thinking level 为 medium。
- 第一项 `bitget/SANTOSUSDT` 从 `2026-12-12T14:43:41.944Z` 运行到 `14:45:41.962Z`，约 120,018ms 后明确结束为 `failed / item_timeout`。
- 第一项已有 6 个真实有效视图：`1D/250`、`4H/200`、`1H/200`、`15m/200`、`4H/80`、`1H/80`，最后一张于 `14:45:05.740Z` 持久化；图片真实存在且模型已成功收到。
- 第一项没有 `analysis_save_requested`，即旧预算在模型完成保存工具之前中止了它。
- 第二项 WOOUSDT 已有 4 个实看视图，但其终态是后续用户取消；其余品种未开始并明确取消。不能把这次运行描述为所有模型/图片均失败。
- 既有 stage 4 真实视觉 smoke 已耗时 **107,965ms**，非常接近 120 秒，独立支持“默认预算过紧”的判断。

### 假设排除

1. **默认时间预算过紧（确认）**：同一模型、同一品种/anchor、同一组真实图片在新默认预算下于 183,253ms 保存成功；该时长必然触发旧 120 秒预算。
2. **Service 与 Runner 预算来源不一致（未作为额外根因修改）**：Service 的 `VISUAL_ANALYSIS_ITEM_TIMEOUT_MS` 本来就别名引用 Runner 的共享默认值，并显式传回 Runner；因此只修改这个共享常量即可同时修正两层，不新增第二份预算。
3. **全面视觉/图片失败（排除）**：原项和重放均有 6 次真实 text + image 工具结果；失败点是保存前超时。
4. **图表 dispose 导致本次 timeout（证据不足）**：本次未复现、未修改该路径。

## 实施修改

### 共享预算

`src/server/pi-visual-agent.ts`：

```ts
export const VISUAL_AGENT_DEFAULT_TIMEOUT_MS = 300_000;
```

- `src/server/visual-analysis-service.ts` 继续通过 `VISUAL_ANALYSIS_ITEM_TIMEOUT_MS = VISUAL_AGENT_DEFAULT_TIMEOUT_MS` 共用该值。
- Service 仍把 `timeoutMs: this.itemTimeoutMs` 传给 Runner，保留外层 abort 和内层 Runner 超时的双重保护。
- `tools/visual-analysis-smoke.ts` 删除显式的旧 `120_000` 覆盖，改为使用 Runner 默认值。
- 当前 `design.md` / `implement.md` 的单品种预算说明同步为 300 秒；历史验证记录保留当时事实，未倒改。

### Service seam 回归

`tests/visual-analysis-service.test.ts` 新增：

> saves through the real service when work finishes after 120 seconds but within the default item budget

测试不是常量断言：

- 使用 fake timers、真实 `VisualAnalysisRunService`、真实 SQLite Store、真实 Service 的取图持久化与 `saveAnalysis` 边界。
- 可控 Runner 先取得真实 Service 返回的持久化视图，再安排在 **150,000ms** 调用保存并返回。
- 不显式传 `itemTimeoutMs`，所以测试经过生产默认预算。
- 断言目标项最终 `completed`、结构化 analysis 与 `viewsUsed` 已保存，并恰好存在一条 `analysis_save_requested`。
- 旧代码在 120 秒触发 abort，测试实际变红；300 秒修复后同一测试通过。

### UI 最小提示

`src/ui/VisualAnalysisPanel.tsx` 仅在 active 状态增加一条复用现有 muted 样式的提示：

> 多视图分析可能需要数分钟；单个品种最长 5 分钟。“分析中”表示仍在运行，并非失败。

`tests/visual-analysis-panel.test.tsx` 断言运行中显示、终态消失。未重写面板或修改其他 UI 状态机。

## 真实单品种重放

### 工具与隔离

新增 `tools/visual-analysis-real-item-replay.ts`，用于可重复的一品种验证：

- 只创建一个 `bitget/SANTOSUSDT` 项，不创建热度榜单、其他品种或基础资产项。
- 只使用显式配置的同一个模型，不遍历或调用第二个模型。
- 原 `data/review.sqlite` 用 `better-sqlite3` 的 `readonly: true` 打开；原运行不被修改。
- 将原项 6 张真实 PNG 复制到新 run 的独立 Store/图片目录作为缓存，并核验 bytes、SHA-256 与 PNG 尺寸。
- 使用真实 `PiVisualAgentRunner`，不传 `timeoutMs`，因此实际经过新的 300 秒默认值；保存回调写入真实 `VisualAnalysisStore`。
- 若模型选择缓存外的新窗口，工具可通过真实 `VisualCandleWindowReader` / Bitget source / Chromium Renderer 生成；本次没有需要新窗口。
- 该工具是单品种 Runner + Store 重放，不冒充完整热度任务或 UI E2E；Service 的超时与保存行为由上述真实 Service 回归覆盖。

### 实际命令

```bash
VISUAL_ANALYSIS_PROVIDER=zhanlu \
VISUAL_ANALYSIS_MODEL=moma/kimi-k3.1-pro \
VISUAL_ANALYSIS_THINKING_LEVEL=medium \
npx tsx tools/visual-analysis-real-item-replay.ts
```

实际输出：

```text
Real SANTOSUSDT replay passed: 6 observed views, saveCallbacks=1, durationMs=183253.
Safe evidence: .trellis\tasks\12-12-selection-visual-market-analysis\research\out\real-item-timeout\2026-12-12T14-58-20-655Z-84c8bbe2\evidence.json
```

### 真实结果与独立持久化复核

- replay run：`84c8bbe2-3dd7-497b-9c4c-a74e29f3bb2e`。
- item：`7a4ecfda-b8be-4a37-8392-b97aa99219b8`。
- 开始/结束：`14:58:20.693Z` → `15:01:23.946Z`，总耗时 **183,253ms**。
- `cacheSeedCount=6`、`freshRenderCount=0`：本次透明复用原真实运行的 6 张图，没有声称重新请求交易所或重新渲染。
- Runner `status=completed`；6 次取图均返回真实 ImageContent；模型保存四周期结构化结果并引用这 6 个 viewId。
- `save_market_analysis` start/end 各一次；end 为 `isError=false`、`terminate=true`，返回文本为 `Market analysis saved. Terminate now.`
- 保存回调恰好一次，`analysis_save_requested` 持久化事件恰好一条。
- 独立用另一个 readonly SQLite 连接复核：新 run `completed`，新 item `completed`，`analysis_json` 非空，6 个 `viewsUsed` 全部有对应 durable view，无 error。
- 6 张新证据目录中的 PNG 再次逐张计算 bytes/SHA-256，全部与数据库一致。
- evidence 中 9 项 gates 全为 `true`，包括同源同 anchor、300 秒默认值、真实图片、实际保存工具、持久化完成和 view 所有权。
- usage 记录为 22,397 total tokens；Pi 目录估算 cost 为 0.3260132，`totalFromProvider=false`，不冒充 provider 实际账单。

证据位置：

```text
.trellis/tasks/12-12-selection-visual-market-analysis/research/out/real-item-timeout/2026-12-12T14-58-20-655Z-84c8bbe2/
├── evidence.json
├── review.sqlite
├── market-cache.sqlite
└── images/84c8bbe2-3dd7-497b-9c4c-a74e29f3bb2e/...6 PNGs
```

这次证据只证明真实模型在合理预算内能看图、保存并结束，不证明行情判断准确率或交易优势。

## 实际质量门命令与结果

| 阶段 | 命令 | 结果 |
| --- | --- | --- |
| 修改前基线 | `npx vitest run tests/visual-analysis-service.test.ts tests/pi-visual-agent.test.ts tests/visual-analysis-panel.test.tsx --reporter=dot` | 3 files / 36 tests passed |
| 修复前红回归 | `npx vitest run tests/visual-analysis-service.test.ts --reporter=verbose` | 新增回归按预期失败：`Expected: completed / Received: failed`；其余 12 项通过 |
| 修复后聚焦 | `npx vitest run tests/visual-analysis-service.test.ts tests/pi-visual-agent.test.ts tests/visual-analysis-panel.test.tsx --reporter=verbose` | **3 files / 37 tests passed** |
| Pi/Service/UI/路由/行情兼容聚焦 | 下述 17 文件 Vitest 命令 | **17 files / 188 tests passed** |
| 类型检查 | `npx tsc --noEmit` | **通过**，无输出 |
| 构建 | `npx vite build` | **通过**，114 modules；保留 `index.html` 与 `visual-analysis-chart.html` |
| whitespace | `git diff --check` | **通过**，无输出 |

17 文件聚焦命令：

```bash
npx vitest run \
  tests/heat-scan-results-visual-analysis.test.tsx \
  tests/visual-analysis-panel.test.tsx \
  tests/app-visual-analysis.test.tsx \
  tests/heat-scan-results.test.tsx \
  tests/visual-analysis-domain.test.ts \
  tests/visual-analysis-routes.test.ts \
  tests/visual-analysis-service.test.ts \
  tests/visual-analysis-store.test.ts \
  tests/pi-visual-agent.test.ts \
  tests/visual-candle-window.test.ts \
  tests/visual-chart-renderer.test.ts \
  tests/scan-routes.test.ts \
  tests/candlestick-cache.test.ts \
  tests/binance-candles.test.ts \
  tests/bitget-candles.test.ts \
  tests/bitget-candles-paging.test.ts \
  tests/coin-scan-panel.test.tsx \
  --reporter=dot
```

## 保留边界

- 未减少图片数、未绕过保存工具、未用 mock 冒充真实重放。150 秒单元回归使用明确标注的可控 Runner；183 秒重放使用真实模型，两者证据分开。
- 本轮未跑完整热度榜单，未重放 WOOUSDT 或其他品种，未调用第二个模型。
- 未修改 6 视图/8 调用上限、30 分钟 run timeout、取消/pending 语义或既有图表 dispose 行为。
- 本轮未重跑全量 `npm test`；既有 localStorage/jsdom 与缺失归档 fixture 基线仍见 `verification-final-check.md`，没有顺带处理或宣称全仓绿色。
- 真实重放使用缓存图片且 `freshRenderCount=0`；没有把它表述为新的交易所网络/Renderer smoke。真实模型调用与实际 SQLite 保存均已独立核验。
