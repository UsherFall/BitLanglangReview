# 验证记录：选品扫描快照持久化（12/28）

## 实现状态

- 三方法扫描成功 → 服务端保存 `scan_snapshots`（shrink / watch / heat）。
- `GET /api/scan/snapshots` 供页面水合；进入选品不自动 `/api/scan`。
- 受控 `CoinScanPanel` + `useScanWorkspace`；每个方法独立恢复最新快照/参数/结果语境。
- `visualAnalysisRunId` 指针写入 localStorage；重载恢复同一 run，不自动新建。
- 规格同步：`coin-scan.md`、`api-plugin.md`、`persistence-and-imports.md`、`market-heat.md`、`visual-analysis.md`、`state-management.md`。

## 自动检查

### 类型检查

```text
npx tsc --noEmit   → 0 errors
```

### 聚焦测试

```text
npx vitest run tests/scan-snapshot.test.ts tests/scan-snapshot-store.test.ts \
  tests/scan-snapshot-view.test.ts tests/use-scan-workspace.test.tsx \
  tests/coin-scan-panel.test.tsx tests/coin-scan-results.test.tsx \
  tests/scan-routes.test.ts tests/app-scan-persistence.test.tsx \
  tests/app-visual-analysis.test.tsx tests/visual-analysis-panel.test.tsx
→ 10 test files passed, 157 tests passed
```

覆盖：guard（含行字段/热榜行/统计/提示数组）、store 持久化/损坏行/版本、路由顺序与三方法保存/失败路径、hook（水合/不自动扫/方法切换/实时与显式 anchor/成功与失败/竞态/StrictMode/卸载/恢复 warnings/水合警告清理）、受控面板、结果语境、App 级恢复与 AI runId 重载/首 poll 前禁建/404 清理、AI 404 停止轮询。

### 全量测试

```text
npm test
→ 108 test files passed, 1 skipped
→ 1064 tests passed, 1 skipped
→ 1 failed suite: tests/level-alert-parity.test.ts
```

`tests/level-alert-parity.test.ts` 在模块加载时读取
`.trellis/tasks/archive/2026-10/10-20-anomaly-level-tracker/research/pool`（以及
`research/draw/labels.json`）里的历史研究数据。该目录不在当前 checkout / git 跟踪中
（`Test-Path` 为 False，`git status` 对该测试与归档目录无改动），失败与本次改动无关；
本任务未修改该测试或其路径。该 suite 之外的全部测试通过。

## 实际服务 + 浏览器验证（非 mock）

本轮实际 dev server：`npm run dev -- --port 5173`，已确认 Vite 重启后加载新路由。

### 真实扫描保存（Bitget，当前行情源）

| 请求 | 结果 | 保存 |
| --- | --- | --- |
| `GET /api/scan?method=shrink&scope=crypto&source=bitget&topN=30&minQuoteVolume24h=100000` | 200，约 7.7s，13 行，`scannedAt=2026-12-28T12:47:53.813Z` | `shrink` 快照存在；`anchorExplicit=false`，`scope=crypto`，`source=bitget` |
| `GET /api/scan?method=watch&scope=crypto&source=bitget` | 200，约 5.9s，18 行，`scannedAt=2026-12-28T12:54:31.550Z` | 方法变 `shrink,watch`；watch 快照 18 行，`anchorExplicit=false` |
| `GET /api/scan?method=heat&scope=crypto&source=bitget` | 200，约 24.7s，120 个活跃候选，`scannedAt=2026-12-28T12:55:01.948Z` | 方法变 `shrink,watch,heat`；tier cold，`scope=crypto` |

### Playwright 无头浏览器（真实页面 + 真实 SQLite 快照）

脚本：`.scratch/verify-scan-restore.mjs`。结果：

- 首次进选品（最新快照为 heat）直接显示「选品结果 · 活跃度」，标签包含
  `扫描于 2026-12-28 20:55 · Bitget · 扫描时点 2026-12-28 20:54`，可见活跃行 20。
- 切 `shrink`：恢复 13 行、`topN=30`、`minQuoteVolume24h=100000`、锚点输入为空；
  语境 `加密 · 扫描于 2026-12-28 20:47 · Bitget · 扫描时点 2026-12-28 20:47`。
- 切 `watch`：恢复 18 行；语境无「加密/股票」scope 前缀（跨品种正确），含「扫描时点」。
- 切 `heat`：恢复活跃榜 20 行。
- 整个过程请求记录：`/api/scan?` = **0**；`/api/scan/snapshots` = 1；无 page error。
- 浏览器 `page.reload()` 后再进选品：恢复 heat 快照，`/api/scan?` 仍为 0。
- **重启 dev server** 后再跑同一脚本：三方法/刷新仍恢复，`/api/scan?` 仍为 0
  （证明不依赖进程内 memo；SQLite 持久化成立）。
- 另跑 `.scratch/verify-scan-rescan.mjs`，从真实浏览器点击「扫描」重扫 shrink：
  扫描前 `20:47`（13 行）→ 扫描后 `20:58`（13 行）→ reload 后仍为 `20:58`，
  证明真实 UI→API→保存→刷新全链路。
- 截图：`.scratch/scan-restore.png`。

> 注：以上真实扫描把 `data/review.sqlite` 中的本机快照更新为本次验证数据（`data/` 未进入 git）。
> 验证没有运行真实视觉模型（避免付费/模型配置依赖）；AI runId 恢复由
> `tests/app-scan-persistence.test.tsx` 与 `tests/app-visual-analysis.test.tsx` 的
> fixture 覆盖，未在本轮手工验证真实 AI run 重载。

## 验收对照（摘要）

| AC | 证据 |
| --- | --- |
| AC1 无扫描恢复 | Playwright 刷新/重启均无 `/api/scan?`；hook/app 测试 |
| AC2 每方法独立 | 真实三方法快照切换 13/18/20 行；hook 测试 per-method map |
| AC3 快照保真+语境 | 真实恢复行数/参数/来源/时间；结果测试与截图；`CoinScanResults` 语境测试 |
| AC4 手动更新/失败保护 | 真实重扫 20:47→20:58 并 reload；hook 测试失败保留旧结果；App 测试失败保留旧行 |
| AC5 实时/显式锚点 | 真实快照 `anchorInput` 为空；view/hook 测试显式 anchor 输入恢复、隐式为空 |
| AC6 恢复后操作 | 恢复结果继续走原 `CoinScanResults`（展开/更多/龙头/降权/复制/画线原逻辑）；rules 未改 |
| AC7 AI 恢复/无新建 | app 级测试：localStorage 指针 → 面板恢复、不 POST `/api/visual-analysis/runs`；既有测试写指针；无真实模型验证 |
| AC8 坏数据降级 | guard/store/route/hook 测试（坏 JSON、坏版本、方法错配、GET 失败仍可扫） |
| AC9 关闭重开/重启 | Playwright reload + 真实 dev server 重启；store 文件重开测试 |

## 独立审查后的修正（QA follow-up）

- **恢复的 `warnings` 丢失**：水合与 `changeMethod` 现从 `snapshot.data` 回填 `collectScanWarnings(snapshot.data)`；`data.warnings` 会随结果/切回方法恢复。新增 hook 测试（hydrate + 切走切回）和 App 集成断言。
- **行级结构守卫过浅**：`isScanSnapshot` 现校验渲染直接读取的 ScanRow 字段（价格/涨跌/成交额、`levelAlerts` 的五个扫描周期、`alertTimeframes`/`drawnTimeframes`、`drawnLineCount`、可选 `coarse`）以及 Heat 行/统计/skips/warnings/activity 字段；坏行被拒绝而不是让页面崩溃。新增坏 shrink 行 / 坏 heat 行测试；真实三方法快照仍通过守卫。
- **恢复 running AI run 的首 poll 竞态**：有已存 `runId` 时 `visualAnalysisActive` 初始为 `true`（验证期间禁用 AI 入口），首轮 poll 后由真实状态接管；新增延迟 poll 测试断言不产生 POST create。
- **坏 runId(404) 回落**：`visualAnalysis-api.ts` 增加带 HTTP status 的 `VisualAnalysisApiError`；`useVisualAnalysisRun` 把 404 视为终态——停止轮询、`onActiveChange(false)`、调用 `onMissingRun`；App 清除 `runId` 与 localStorage key，AI 入口恢复可用。非 404 仍按原逻辑重试。新增 panel 404 test 与 App 级 stale-pointer test；`visual-analysis.md`/`state-management.md`/`coin-scan.md` 同步更新。
- **水合警告**：`hydrationWarning` 现始终并入面板 warning 列表，直到一次成功扫描将其清除；`data.warnings` 与快照一起显示。
- **UI smoke 工具**：`tools/visual-analysis-ui-smoke.ts` 的 Playwright 路由补 `/api/scan/snapshots` 空快照响应，不再落 404 降级路径。
- **仍未修的已接受边界**：切离方法后再切回、旧扫描才返回时（同一方法/scope 仍匹配），显示会换成新快照，但表单可能仍停留在刚恢复的旧快照值（下一次扫描用旧表单）；结果语境仍来自快照，不会标错时间/来源。reviewer 定为非阻塞，本轮不改，记为后续可选加固。

## 遗留 / 说明

- `tests/level-alert-parity.test.ts` 既有失败（缺失归档研究 fixture，与本任务无关）。
- 手工 AI 恢复仅 fixture 级；真实模型 run 未启动。
- 顶层入口保持默认「交易复盘」；用户点「选品」时恢复（PRD 明确）。
- 未 commit（等用户确认提交计划）；`.scratch/` 与 `data/` 不进提交。
