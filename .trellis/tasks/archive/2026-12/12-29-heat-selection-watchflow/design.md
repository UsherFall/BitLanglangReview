# 设计：热度连续看图交互

## 1. 结论与边界

本轮只做选品页热度结果的**临时连续看图**：一键复制币名、图内直接看下一只。用户已明确撤掉整个结论系统（榜单结论列、图内认可/淘汰/待定、本轮计数与进度保存）；最终实现不保留这些入口或状态。

不触碰扫描服务、评分算法、快照格式、HTTP 契约或 AICoin；不写 localStorage。现有结构保持不变：`App` 持有选品工作区与画线浮层；`HeatScanResults` 持有排序/筛选和默认折叠；`OtherCoinChart` 用于 K 线浮层。本轮新增独立的热度浏览浮层，复用 `OtherCoinChart`，不改主升浪画线浮层。

## 2. 状态模型

新增 `src/ui/heat-review.ts`（纯逻辑）：

```ts
export type HeatScanSnapshot = Extract<ScanSnapshot, { method: 'heat' }>;
export function heatReviewSnapshotKey(snapshot: HeatScanSnapshot): string;
export function heatQueueIndex(queue: readonly string[], current: string): number;
export function nextQueueInstrument(queue: readonly string[], current: string): string | null;
```

- `heatReviewSnapshotKey` 是 method/source/scope/anchor/scannedAt 的 JSON tuple；**不含 `savedAt`**（浏览器本地快照的 `savedAt` 是客户端完成时间，刷新后服务端返回同一扫描的 `savedAt` 可能不同；只用于关闭旧图，无持久化结论）。
- `nextQueueInstrument` 按冻结队列取下一只；末尾或当前不在队列时返回 `null`，不回绕。
- 不定义 verdict、计数、进度、round 持久化或 localStorage key。

新增 `src/ui/use-heat-review.ts`：`useHeatReview(snapshot, active)` 返回 `{reviewInstrument, reviewQueue, openReview, startReview, next, closeReview}`。

- 仅内存状态：`{ snapshotKey, queue, instrument }`；不写存储、不跨刷新恢复。
- `openReview(queue, instrument)`：去重队列；若 `instrument` 不在队列中则放到队首；只允许在 `active && snapshot` 时打开。
- `startReview(queue)`：打开去重后第一只；空队列 no-op。
- `next()`：按冻结队列下一只，末尾 no-op。
- `snapshotKey` 变化或 `active=false` 时关闭并清掉当前图；仅 `savedAt` 不同不改变 key。失败扫描不改显示快照，当前图保留。

## 3. 组件与数据流

### 3.1 `HeatScanResults`（列表）

- 保持原排序、筛选、显示更多、AI 行情分析和复制按钮；**没有「结论」列、没有行内状态、没有本轮计数**。
- 活跃度标题右侧放「开始筛图」按钮（`onStartReview` 提供且有候选时显示）；每行「看图」打开该只。
- `onOpenReview(instrument, queue)` / `onStartReview(queue)` 的 `queue` 是当前 `filteredRows` 按当前排序后的**全部** `instrument`，不受 `showAllRows` 默认 20 行折叠影响。
- 顶部「开始筛图」打开该队列第一只；行内「看图」打开该行。队列由上层冻结，进入后不因后台列表或筛选变化跳序。
- 保持 `onOpenChart(instrument)` 作为独立调用/旧测试兼容入口；App 使用新的 `onOpenReview`/`onStartReview`。

### 3.2 `HeatReviewDrawer`

新组件 `src/ui/HeatReviewDrawer.tsx`，props：`{snapshot, instrument, queue, onClose, onNext}`。

- 顶部一行：`筛图 序号/队列长度`、币种短名 + `CopyInstrumentButton`、周期按钮、`下一只`、关闭。**没有第二行结论栏**，不显示认可/淘汰/待定或未看数量。
- 到队列末尾时 `下一只` 禁用、文案为「已到末尾」，不回绕；不标结论、没有自动前进（`下一只` 是唯一前进动作）。
- 传参：`entryTime` 在本浮层挂载时固定一次（避免重渲染重新取数）；`timeframe` 为浮层本地状态（默认 `1D`）；`candleSource` 必须取 `snapshot.source`（显示快照），不是表单 `scan.source`；`initialInstrument=instrument`；`drawable`、`board='scan'`、`onClose`；图表 key 绑定 `source + instrument` 防止上一只的 K 线/画线串入。
- 图仍是现有实时看图语义，不重放历史扫描时点；无持久化。
- 关闭回到榜单，保留榜单当前筛选/排序与滚动位置（不保存进度）。

### 3.3 币种名复制

- `instrumentCopyText(instrument)` = `shortInstrument(instrument).toLowerCase()`，主升浪表格与热度两处共用，避免复制规则漂移。`BTCUSDT → btcusdt`，`BTC-USDT-SWAP → btc`。
- `CopyInstrumentButton` 统一「复制/已复制/复制失败」；换币复位、旧请求的延迟完成不覆盖新请求、卸载后不再更新状态；剪贴板不可用不阻塞看图。

## 4. `App` 接线与隔离

- `App` 调用 `useHeatReview(scanResult?.method === 'heat' ? scanResult : null, reviewMode === 'scan')`。
- `HeatScanResults` 的 `onStartReview` / `onOpenReview` 只更新 `useHeatReview`；打开前 `setDrawTarget(null)` 保证不叠在主升浪画线浮层。
- 主升浪候选的 `onDrawLevel` / `openLevelDrawer` / `drawTarget` 保持原路径；打开主升浪画线前关闭热浏览浮层，两个浮层互斥。
- 热浏览浮层仅在 `!drawTarget && scanResult?.method === 'heat' && reviewInstrument && reviewQueue` 时渲染；使用 `scanResult` 的 source。切换方法/离开选品/新扫描由 hook 的 key/active 关闭。
- `App` 不新增 `localStorage` 逻辑，不改 `useScanWorkspace`、快照或路由。

## 5. 边界与错误处理

| 条件 | 行为 |
| --- | --- |
| 没有活跃候选（只有市场温度） | 不显示「开始筛图」，保持原热度视图 |
| 当前筛选后队列为空 | 不显示/禁用开始入口；没有候选可看 |
| 队列只有一只 | 打开该只；「下一只」显示「已到末尾」并禁用 |
| 到最后一只继续点 `next()` | 留在当前只（按钮已禁用），不回绕 |
| 图表某只加载失败 | 保持该只图/错误态；「下一只」仍可切到下一只（图表展示加载错误） |
| 复制不可用/失败 | 显示「复制失败」，不影响后续筛选/切币 |
| 刷新/重开页面 | 只恢复扫描快照，不自动打开图，也不恢复队列位置/进度 |
| 新扫描成功 | 新 snapshotKey → 关闭旧浏览浮层，从头开始；旧图不残留 |
| 新扫描失败、仅切表单来源 | 显示快照不变 → 当前图和队列保留；图仍用显示快照 source |
| 离开选品/切到其他方法 | 关闭浮层；切回同一快照也不自动重开 |

## 6. 测试与验证

- 纯逻辑 `tests/heat-review.test.ts`：队列位置/下一只/末尾 null；snapshot key 忽略 savedAt、区分新 scannedAt。
- Hook `tests/use-heat-review.test.ts`：冻结队列、去重、首只、未知起始币、next 不回绕、关闭、inactive/新扫描关闭、仅 savedAt 变化保留。
- 列表 `tests/heat-scan-results.test.tsx`：保留原有温度/排序/筛选/AI 选取语义；复制成功/失败；无结论列或任何结论控件；开始/行内看图的队列包含折叠行与当前筛选/排序。
- 浮层 `tests/heat-review-drawer.test.tsx`：位置/币种/复制/周期/下一只/末尾禁用/关闭；无结论区；snapshot source 正确；复制复位。
- App `tests/app-heat-review.test.tsx`：从开始或行内进入、连续下一只不关图不 `/api/scan`、末尾不回绕；表单切源仍用快照源；离开选品关闭；失败重扫保留浮层、成功重扫关闭浮层。
- 既有画线、标线监控、扫描快照与热度测试回归。真实浏览器手动验收：连续切 K 线、复制和下一条，1600/1366 布局无溢出；jsdom 不验证剪贴板权限和真实图层遮挡。

## 7. 兼容与回滚

- 无 DB 迁移、无 API/扫描改动、无 localStorage 新键；回滚只需撤掉新组件/hook 接线与 CSS。
- 风险最高处是 `App` 热浏览与主升浪画线互斥、`OtherCoinChart` 换币不串数据；靠 key、快照 source 和聚焦测试控制。没有结论持久化，旧版本残留的 verdict 代码/键不再被读取。

## 8. 资金面与市场温度展示整合（用户追加批准）

- `CapitalFlowBadge` 仅改可见文案：「当前热度」→「资金面」，沿用原稳定币计算、缓存、anchor 与 tooltip。
- `HeatScanResults` 新增可选 `capitalFlowAnchor`；App 从当前显示 heat 快照的 `anchor` 转 ISO 传入。组件以 `heat-context-grid` 并排显示 `CapitalFlowBadge` 与已有 `MarketHeatView`，分别标为「资金面」「市场温度」。
- 这是两个独立上下文读数，不构造 composite score、不修改 `CapitalFlowResult` / `MarketHeatResult`、快照或扫描候选。没有传 `capitalFlowAnchor` 的独立组件调用保持原行为且不额外请求资金面。
