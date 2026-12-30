# 实施计划：选品扫描结果刷新后保留

> 状态：**implemented / verified（2026-12-28）**。用户已批准，`task.py start` 已执行；实现、回归、真实 API + Playwright 浏览器验证与规格更新已完成。结果与独立审查后的修正见 `research/verification.md`。待用户确认提交计划后 commit / 归档；本轮未 commit。

## 0. 预检与顺序

1. 确认任务处于 `planning`，读取 `prd.md` → `design.md` → `research/current-state.md`。
2. 记录当前真实 dev server 端口（`data/vite-*.out.log` / 监听端口；本轮查看到 5173）；不要误用 3080 的 DSH GUI。
3. 按下面的顺序做：domain 类型/守卫 → store → routes/app-plugin → UI hook/改组件 → App/AI 指针 → 测试补齐 → 实际重启验证 → 更新 spec。
4. 分步小批跑测试；最后跑全量 `npm test` + `npx tsc --noEmit`。

## 1. Domain 快照契约

- [ ] 新建 `src/domain/scan-snapshot.ts`：`SCAN_SNAPSHOT_VERSION`、`SCAN_SNAPSHOT_METHODS`、`ScanSnapshot` 判别联合、`ScanSnapshots`、`ScanSnapshotsResponse`、`isScanSnapshot` / `isScanSnapshotMethod`（校验见 design §2）。
- [ ] `src/domain/market-heat.ts`：`HeatScanPayload` 补 `scannedAt: string`（`MarketHeatResult` 本身不改）。
- [ ] `src/domain/coin-scan.ts`：`ScanResponse` / `LevelWatchResponse` 补可选 `snapshotWarning?: string`；`HeatScanPayload` 也带可选 `snapshotWarning`。这些字段是瞬态提示，不写进快照。
- [ ] 新建 `tests/scan-snapshot.test.ts`（或并入现有 domain tests）：覆盖有效三方法、version 不符、method/data 错配、坏 scope/source/anchor、缺数组字段；确定不会有旧快照被误认。
- [ ] 跑相关单测 + `npx tsc --noEmit`（类型污染时先修）。

## 2. 服务端扫描快照 Store

- [ ] 新建 `src/server/scan-snapshot-store.ts`：独立 `scan_snapshots` 表，WAL，`save`（upsert）、`list`、`close`。构造默认 `resolveDataPath('review.sqlite')`；不改/删任何现有表。
- [ ] `save` 前检查 `isScanSnapshot`；`list` 逐行忽略坏 JSON / 版本不符 / 行 method 与 payload 不符，单坏行不影响其它方法；DB 级失败向调用方抛。
- [ ] 新建 `tests/scan-snapshot-store.test.ts`（tmp 文件 DB）：
  - 三方法 round-trip，重开连接仍可读；
  - 同 method 再 save 覆盖，不同 method 互不影响；
  - 坏 JSON / 旧 version / row 与 payload method 不符被忽略，其它行仍返回；
  - 已有业务表在构造/读写后保持原样（参考 `visual-analysis-store.test.ts`）；
  - WAL 开启。
- [ ] 跑 store 测试。

## 3. 路由与装配

- [ ] `src/server/scan-routes.ts`：
  - `ScanRoutesDependencies` 增加注入的 `scanSnapshots`（`Pick<ScanSnapshotStore,'list'|'save'>` 或等价接口）与可注入 `now`。
  - 在 `/api/scan/config` 之后、`/api/scan` 之前注册 `GET /api/scan/snapshots`；仅 GET，失败 500 可读错误。
  - 成功响应后保存快照（shrink/watch/heat）；heat 响应加 `scannedAt`；`box` 不保存；失败请求不写。
  - `anchorExplicit` 取路由实际解析到的 anchor 是否存在；`scope`/`source`/`anchor` 以服务端解析值为准。
  - 保存失败 catch：仍返回 200 结果 + `snapshotWarning`，不覆盖旧行；不要吞掉 DB 失败而不提示。
- [ ] `src/server/app-plugin.ts`：构造 `ScanSnapshotStore`、传入 `registerScanRoutes`、在 server close 时关闭；注意保持 register 顺序（snapshots 必须在 scan 前）。
- [ ] `tests/scan-routes.test.ts`：
  - 路由顺序现在是 `/api/scan/config`, `/api/scan/snapshots`, `/api/scan`, `/api/market-heat`；
  - 首次扫描（shrink）成功后 store 收到正确快照（scope/source/anchor/anchorExplicit/scannedAt/savedAt）；
  - `watch` 的 metadata scope 取请求 scope；`heat` 响应带 `scannedAt` 并保存；heat 的 `/api/market-heat` 分支仍不加这些字段；
  - 历史 anchor（显式）与实时 anchor 的 `anchorExplicit` 分别为 true/false；非法/缺失 anchor 语义；
  - scan 失败/400 不调用 save；
  - `box` 不保存；
  - save 抛错 → 响应仍 200、结果保留、带 `snapshotWarning`；GET snapshots 抛错 → 500；
  - GET snapshots 仅 GET；返回 `{ snapshots }`；
  - 不破坏现有 source/anchor/topN 参数解析测试，并更新旧断言。
- [ ] 跑 `scan-routes` + 相关 service 测试。

## 4. 扫描工作区 Hook 与纯 helper

- [ ] 新建 `src/ui/use-scan-workspace.ts`（契约见 design §5）；把原 `CoinScanPanel` 里的 config 获取、默认参数推导、请求构造、参数校验、`anchorInput` 解析、警告收集移到 hook 或可单测 helper。
- [ ] 新建 `src/ui/scan-snapshot-view.ts`（或放 hook 同侧纯 helper）：
  - `anchorScanLabel` 使用「锚点」/「扫描时点」，**不再用「当前」**；
  - `snapshotContextLabel` 用 `snapshot.scannedAt` + source + anchor 生成语境；
  - `toLocalDateTimeInput`（本地时间 `YYYY-MM-DDTHH:mm`）；
  - `formFromSnapshot` / 初始 method 选择（可放 hook 或 helper）。
- [ ] Hook 行为逐项实现：
  - [ ] 首次 `active` → 并行 GET snapshots/config；`ready=false` 期间不许交互；请求失败安全降级为空态且可扫描；StrictMode 双 effect 用取消/代际守卫。
  - [ ] 初始 method 选择：localStorage `scan-active-method`（合法）→ 最新 `savedAt` 快照的方法 → `shrink`；无快照按原默认 source（config）和默认参数。
  - [ ] 有快照：恢复 scope/source/method、shrink 的 topN/minQuote、anchorInput（explicit 才填）、result；不被 config 覆盖。
  - [ ] `changeMethod`：按 map 恢复/清空；持久化当前方法；不自动请求。
  - [ ] `changeScope`：保留现有规则（默认参数；清显示结果；equity 时 heat→shrink；错误清理）；不改服务端快照。
  - [ ] `changeSource`：重算默认参数；不自动扫描/不删快照；结果仍显示旧来源语境。
  - [ ] topN/minQuote/anchor 输入：不改已显示结果/快照；不自动请求。
  - [ ] 手动 `scan()`：沿用现有校验/query 语义；开始时清 error/warnings、保留旧结果；成功构造并保存本地快照 map + 显示 + warnings（包含 `snapshotWarning`）；失败保留旧结果；请求 token 防陈旧；扫描中切方法不把 A 的结果显示到 B。
  - [ ] 离开/重进选品不重载（同 App 生命周期内）；重新挂载=新实例只做 GET。
- [ ] 新建 `tests/use-scan-workspace.test.tsx`（可拆 helper 测试）覆盖上述全部。至少明确断言：恢复动作期间 **没有** `/api/scan?` 请求；切方法各取各快照；实时/显式 anchor 的表单语义；失败不丢旧结果；坏响应降级。
- [ ] 若拆出纯 helper，为 `toLocalDateTimeInput`、`anchorExplicit` 实时/历史两种显示补单测。

## 5. UI 组件与 App 接线

- [ ] `src/ui/CoinScanPanel.tsx` 改为受控表单：
  - 接收 scope/source/method/topN/minQuote/anchorInput/scanning/error/warnings + change 回调 + `onScan`；
  - 删除组件本地 state 与 `/api/scan/config`、`/api/scan` 的 fetch/校验逻辑（统一走 hook）；
  - 保留现有 DOM/class/文案/方法选项（heat 仅 crypto；equity 时没有 heat）、`行情源` 按钮等。
- [ ] `CoinScanResults`：header 显示快照语境（来源/scan 时间/scope/锚点或扫描时点）；数据仍来自 `result` 自身；行数、`已跳过` 等现有提示不变。建议新增 `snapshot?: ScanSnapshot` prop（或等价 meta），纯展示 helper 生成文案。
- [ ] `HeatScanResults`：`label` 由 App 用 `snapshotContextLabel` / anchor 标签生成；不把「当前」写死；保留其它 props/行为。空结果/加载表现由 App 处理。
- [ ] `App.tsx`：
  - 移除 `scanResult`、`scanScope`、`scanSource` 三个 state 及其 setter；改用 `const scan = useScanWorkspace(reviewMode === 'scan')`；
  - 选品 sidebar 与 workspace 在 `!scan.ready` 时显示「正在恢复上次扫描…」；ready 后渲染受控面板/结果；
  - 画线抽屉 `OtherCoinChart` 的 `candleSource` 用 `scan.source`；`openLevelDrawer` 照旧；
  - Heat 的 `label` 从快照生成；传 snapshot 元数据给 `CoinScanResults`；出现 `hydrationWarning` 时非阻塞显示（不压掉手动扫描）；
  - 若需要，保留 `BoxScanResults` 分支但本功能不产生 box 快照。
- [ ] AI 指针：
  - `visualAnalysisRunId` 初值从 `localStorage['visual-analysis-run-id']` 读取（try/catch）；`startVisualAnalysis` 成功后写 key；
  - 保留 `visualAnalysisActive` 由 panel 轮询驱动，初始 false；
  - 若实现 404 清理：给 `visual-analysis-api.ts` 错误加 HTTP status，`use-visual-analysis-run`/`VisualAnalysisPanel` 在 404 时回调 App 清 runId/key；其它错误保持重试。必须保证 AI 入口不会被旧指针永久禁用。
- [ ] 更新受影响测试：
  - `tests/coin-scan-panel.test.tsx` 改为受控组件测试或 hook 测试 harness；保留全部现有覆盖点（scope/source/默认值/校验/topN/watch/heat/陈旧 config 响应等），不要删除行为断言；
  - `tests/coin-scan-results.test.tsx`：新增快照语境行断言（来源、`scannedAt`、锚点）；原表结构/顺序断言保持；
  - `tests/app-trade-review.test.tsx` 与其它进入选品的 App 测试：fetch stub 接受 `/api/scan/snapshots` 与 `/api/scan/config`（或返回失败让 hook 降级），避免 unexpected request；
  - `tests/app-visual-analysis.test.tsx`：stub `/api/scan/snapshots`（可空）；新增/调整 localStorage 清理（AI run key）；
  - 新增 `tests/app-scan-persistence.test.tsx`：GET 返回已存在快照 → 进入选品直接显示、无 `/api/scan?`、无自动扫描；刷新/重挂载语义；方法切换；失败重扫保留旧结果；龙头/降权；AI runId 恢复与无重复创建；
  - 任何 `uiHeatPayload`/`HeatScanPayload` fixture 补 `scannedAt`（如 `tests/visual-analysis-ui-fixtures.ts` 等），否则 `tsc` 会报；
  - 新 localStorage key 的测试前后清理，防止跨测试污染。
- [ ] 实现时先跑聚焦测试，再跑 App 测试。

## 6. 实际服务验证（不能只靠 mock）

1. 重启实际 dev server（现在 5173；以 `data/vite-*.out.log` 为准），不要依赖旧进程已加载的旧路由。
2. 浏览器/HTTP 冒烟：
   - `GET /api/scan/snapshots` 初始 `{snapshots:{}}`；
   - 通过真实 UI 跑一次 `主升浪候选`（可填 `扫描数量` 上限以缩短耗时；不要无谓触发限流），确认成功；再查 `/api/scan/snapshots` 有 `shrink` 且字段/scannedAt/anchorExplicit 正确；
   - 刷新（硬刷新）→ 点「选品」→ 结果与参数直接恢复；DevTools/服务端日志无 `/api/scan` 请求；`scannedAt` 未变；
   - 手动再扫 → 新 `scannedAt`，刷新后得到新结果；
   - 模拟失败扫描（网络断开或错误 anchor）→ 旧结果仍在，刷新后仍是旧成功快照；
   - 重启 dev server → 再刷新 → 结果仍在（证明非内存 memo）；
   - 如条件允许，在 `标线监控`/`热度` 各留一份快照并验证切方法恢复；若进行真实扫描耗时过长，至少用真实服务写入可验证的 seed 快照并记录测试边界；
   - AI：若已有真实 run（或用一个有效的已存 run id 在浏览器 localStorage 冒烟），刷新热度面板能找回并轮询/取消；没有真实 run 时以集成测试为证，并明确记录这是手工验证缺口。
3. 检查响应体不含敏感字段、服务端日志无未处理异常、DB 现有业务表未变动。
4. 修改 `.trellis/spec/`（见 §7）后再跑一次全量，确保最新 dev server 实际服务已验证。

## 7. 文档与回归

- [ ] 更新 `.trellis/spec/server/coin-scan.md`：新 snapshots 路由及顺序、成功即保存、响应 `snapshotWarning`、heat `scannedAt`、per-method 最新快照语义、失败/版本/降级矩阵、测试要求。
- [ ] 更新 `.trellis/spec/server/market-heat.md`：`HeatScanPayload.scannedAt` 与 scan 路由附加字段（`/api/market-heat` 不变）。
- [ ] 更新 `.trellis/spec/server/api-plugin.md`：注册顺序（snapshots 在 scan 前）、依赖/关闭装配、新路由契约。
- [ ] 更新 `.trellis/spec/server/persistence-and-imports.md`：`scan_snapshots` 表/Store/CAS 覆盖语义、坏行忽略、版本守卫。
- [ ] 更新 `.trellis/spec/frontend/state-management.md`：扫描状态从 App/组件迁移到 `useScanWorkspace`；快照恢复流程；localStorage keys（active scan method、AI run id）与边界。
- [ ] 更新 `.trellis/spec/server/visual-analysis.md`（或 frontend）记录 runId 指针恢复/404 清理契约。
- [ ] 将上述验证结果与任何手工缺口记录在任务或验证产物中。

## 8. 验证命令

```powershell
# 聚焦（按实现顺序）
npx vitest run tests/scan-snapshot.test.ts tests/scan-snapshot-store.test.ts
npx vitest run tests/scan-routes.test.ts
npx vitest run tests/use-scan-workspace.test.tsx tests/coin-scan-panel.test.tsx tests/coin-scan-results.test.tsx
npx vitest run tests/app-scan-persistence.test.tsx tests/app-visual-analysis.test.tsx tests/app-trade-review.test.tsx
# 全量
npm test
npx tsc --noEmit
```

- 实际端口冒烟（端口以当前 dev log 为准，示例）：
  - `Invoke-WebRequest http://127.0.0.1:5173/api/scan/snapshots -UseBasicParsing`
  - 用浏览器 DevTools Network 验证刷新后无 `/api/scan` 请求（允许 `/api/scan/config`、`/api/scan/snapshots`）。
- 不运行会触碰真实行情/模型的外部探测，除非验证确实需要且已有必要配置；不提交真实密钥。

## 9. 风险文件与回滚点

| 文件/区域 | 风险 | 缓解/回滚 |
| --- | --- | --- |
| `src/ui/App.tsx`（~2700 行） | 状态迁移影响选品/画线/AI；测试大 | 只替换扫描相关状态；保留其它流程；先跑 App 回归；可单 commit/回滚 |
| `src/ui/CoinScanPanel.tsx` | 受控化可能丢行为/测试 | 保留 DOM/文案/现有校验契约；逐项迁移现有测试而不是删除 |
| `src/server/scan-routes.ts` + `app-plugin.ts` | 前缀路由吞掉/依赖缺失/启动失败 | snapshots 在 scan 前；route order test；独立 store 注入；失败 catch 提示；不阻断旧扫描 |
| SQLite `scan_snapshots` | 与旧表冲突/损坏 | 仅 `create table if not exists`；不迁移旧表；坏行忽略；`file-backed` store 测试；回滚后残留表无害 |
| localStorage 新 keys | 测试串扰/坏值崩溃 | helper try/catch；测试 beforeEach 清 key；坏 key 忽略 |
| heat `scannedAt` | 旧 UI 测试/类型 fixture 漏改 | 全仓搜 `HeatScanPayload` 补齐；`/api/market-heat` 不加 |
| AI 指针恢复 | 旧 runId 锁死入口/重复创建 | active 以轮询为准/初始 false；404 清理；集成测试断言不 POST 新 run |
| dev server 热更新 | 旧后端路由仍在 | 改服务端后重启并验证真实响应（spec gotcha） |

回滚策略：方案是增量的（新表 + 新路由 + 新 hook/受控面板 + App 接线）。若实现中发现不可控回归，可先回退 UI 接线恢复旧 panel stateful 行为，再保留/回退服务端快照代码；DB 表可遗留，不影响旧版本。不修改既有表结构 → 无需数据回滚。

## 10. 完成前检查（待批准后逐项勾选）

- [ ] 用户已明确批准最终规划摘要，且 `task.py start` 已执行。
- [ ] 所有新增/修改行为有对应自动测试；全量 `npm test` 绿。
- [ ] `npx tsc --noEmit` 通过。
- [ ] 实际 dev server + 浏览器硬刷新验证通过（或明确记录真实手工缺口及原因）。
- [ ] 规格文档同步；任务验证记录写入。
- [ ] 没有无关文件改动；`git diff` 已审阅；提交计划单独请用户确认。
