# 实施计划：热度连续看图交互

> 2026-12-29 范围收敛：按用户要求移除全部结论系统（榜单结论列、图内认可/淘汰/待定、本轮计数与进度保存）。最终只做币名复制 + 连续看图下一只。无 DB 迁移、HTTP 接口变更、AICoin 集成或扫描算法改动。

## 0. 前置（记录）

- [x] 用户批准原始规划并启动任务。
- [x] 确认不影响 12-28 快照任务与既有用户改动。

## 1. 纯逻辑与复制规则

- [x] `src/domain/instrument-symbol.ts` 增加 `instrumentCopyText(instrument) = shortInstrument(instrument).toLowerCase()`；`CoinScanPanel` 改用它。
- [x] 新建 `src/ui/heat-review.ts`：`HeatScanSnapshot`、`heatReviewSnapshotKey`（method/source/scope/anchor/scannedAt，不含不可靠的 savedAt）、`heatQueueIndex`、`nextQueueInstrument`。
- [x] 新建 `tests/heat-review.test.ts` 覆盖队列位置/末尾/不回绕、snapshot key 稳定与变化。
- [x] 无 verdict、计数、localStorage 读写或旧 `heat-triage`/`use-heat-triage` 文件。

## 2. 列表交互

- [x] 新建 `src/ui/CopyInstrumentButton.tsx`：`navigator.clipboard` 复制、成功/失败反馈、换币复位、旧请求不覆盖新请求、卸载后不回写。
- [x] `src/ui/HeatScanResults.tsx`：
  - 每行保留复制与「看图」。
  - 活跃度标题右侧放「开始筛图」；**无结论列、无行内状态、无计数/进度条**。
  - `onOpenReview(instrument, queue)` 与 `onStartReview(queue)` 传当前 `filteredRows` 完整筛选/排序队列；AI 行情分析仍按原 `filteredRows` 语义取前 N；保留旧 `onOpenChart` 兼容。
  - 保留排序、筛选、默认 20 行折叠/显示更多。
- [x] 重写 `tests/heat-scan-results.test.tsx`：保留原有温度/排序/筛选/AI；断言不存在结论列/结论控件；复制成功/失败；开始与行内打开的队列含折叠行、按当前筛选排序。
- [x] 检查点：HeatScanResults 聚焦测试绿，扫描结果不被改动。

## 3. 连续看图状态与 App 接线

- [x] 新建 `src/ui/use-heat-review.ts`：`useHeatReview(snapshot, active)` 只维护内存中的冻结队列/当前币；`openReview`、`startReview`、`next`、`closeReview`；snapshot key 改变或离开选品即关闭；不写 localStorage、不存结论/进度。
- [x] 在 `src/ui/App.tsx` 接线：
  - `useHeatReview` 只接当前 heat 快照和选品模式。
  - 「开始筛图」/行内「看图」只打开热浏览浮层，不与主升浪 `drawTarget` 混用；打开前清 `drawTarget`，画线前关闭热浏览。
  - 浮层只在热快照、非画线、有当前币/队列时渲染；图表源取 `scanResult.source`。
  - 新扫描成功关闭旧图；失败扫描保留；切方法/离开选品关闭，不自动重开。
- [x] 新建 `tests/use-heat-review.test.ts` 覆盖冻结队列、去重、首只、末尾、关闭、切换/新扫描、仅 savedAt 变化不关闭。

## 4. 筛图看图浮层

- [x] 新建 `src/ui/HeatReviewDrawer.tsx`：
  - 顶部：位置 `筛图 x/y`、币名 + 复制、周期切换、「下一只」、关闭；**无结论栏/认可/淘汰/待定/剩余未看**。
  - 队列末尾：「下一只」禁用并显示「已到末尾」，不回绕。
  - `OtherCoinChart`：`candleSource=snapshot.source`、`initialInstrument`、浮层挂载时固定的 `entryTime`、`drawable`、`board='scan'`、按 source+instrument key；浮层本地周期。
- [x] `src/ui/styles.css`：中文/英文头部一行布局；无 verdict/triage 进度样式；1600/1366 不溢出。
- [x] 重写 `tests/heat-review-drawer.test.tsx` 和 `tests/app-heat-review.test.tsx`：无结论控件、下一只不关图不扫描、末尾禁用、快照源优先、离场/新扫描关闭、失败扫描保留、删除持久化测试。
- [x] 检查点：App 级测试绿；既有主升浪画线/标线监控未回归。

## 5. 回归与验收

- [x] 聚焦测试：`npx vitest run tests/heat-review.test.ts tests/use-heat-review.test.ts tests/heat-review-drawer.test.tsx tests/heat-scan-results.test.tsx tests/heat-scan-results-visual-analysis.test.tsx tests/app-heat-review.test.tsx`。
- [x] 类型：`npx tsc --noEmit`。
- [x] 全量：`npx vitest run --exclude tests/bcoin-sync.test.ts`（记录既有 bcoin 路径断言与偶发时序测试）。
- [x] 工作树检查：`git diff --check`；无新增 localStorage key。
- [x] 真实浏览器 smoke：榜单无结论列、图内无结论栏；复制成功、切下一只加载 K 线、末尾禁用、无 `/api/scan`；1600/1366 布局。
- [x] 更新 `.trellis/spec/frontend/state-management.md`、`.trellis/spec/server/coin-scan.md`、`.trellis/spec/server/market-heat.md`；清理已删除 triage 文件的引用。

## 6. 风险文件与回滚点

- 高风险：`src/ui/App.tsx`（扫描/画线/其他币/AI 面板状态共存）、`src/ui/HeatScanResults.tsx`（排序筛选/AI 取数语义不能改）。
- 中风险：`src/ui/styles.css` 浮层头部拥挤、`CoinScanPanel.tsx` 复制规则复用、`OtherCoinChart` 初始币切换。
- 低风险：新增纯逻辑/hook/测试；无 DB/API/localStorage。
- 回滚：删除新增筛选浮层/hook/复制按钮并从 `App`/`HeatScanResults` 撤接线；无数据迁移。

## 7. 展示层热度整合

- [x] `CapitalFlowBadge` 与 badge 测试将可见「当前热度」改为「资金面」。
- [x] App 从显示快照传 `capitalFlowAnchor`；HeatScanResults 并排展示资金面和市场温度，新增独立读数/anchor 测试。
- [x] 真实浏览器确认两个读数同时出现、标签清楚，连续看图/复制仍不触发 `/api/scan`。
- [x] 同步 `capital-flow.md`、`market-heat.md`、`coin-scan.md` 与 CONTEXT。
