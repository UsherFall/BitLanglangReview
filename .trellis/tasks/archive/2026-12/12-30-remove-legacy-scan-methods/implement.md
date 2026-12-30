# 执行计划：删掉主升浪候选与标线监控（选品只留热度）

> 状态：Phase 1 planning；**等待用户批准本计划后才 `task.py start` 并开始改代码**。
> 平台：DeepSeek Harness → inline 模式（主会话直接改；不 dispatch trellis-implement/check）。

## 0. 开始前

- [ ] `git status --porcelain` 记录基线。已知无关脏文件：`vite.config.ts`、`alt-review.html`、`analysis/`、`public/`、`src/alt-review/`、`浪浪山寨山地图.html` —— **全程不碰、不提交**。
- [ ] 加载 `trellis-before-dev`，读相关 spec 索引/质量检查（`get_context.py --mode packages`；`server`、`frontend`、`domain` 三层的 index + `coin-scan.md`、`state-management.md`、`component-guidelines.md`、`api-plugin.md`、`persistence-and-imports.md`、`market-heat.md`、`trade-and-review-model.md`）。
- [ ] 记录基线：`npx tsc --noEmit`；必要时跑当前全量 `npm test` 记录既有失败（预期仅 `tests/bcoin-sync.test.ts` 的 Windows 路径断言）。

## 1. 领域与快照（先做，编译会暂时失败属正常）

- [ ] 删除 `src/domain/coin-scan.ts`、`src/domain/level-alert.ts`；删除 `src/ui/coin-scan-rows.ts`。
- [ ] `src/domain/scan-snapshot.ts`：`SCAN_SNAPSHOT_METHODS=['heat']`、`ScanSnapshot` 只留 heat；删 scan-row 守卫；`readScanSnapshots` 静默忽略非 heat 键；保留 heat 守卫。
- [ ] `src/domain/scan-scope.ts`：删 `COARSE_*` 常量与粗筛注释；保留 scope/source/defaultScanParams（box 用）；更新默认值注释。先 grep 确认无其他使用者。
- [ ] `src/server/scan-snapshot-store.ts`：新表 heat-only CHECK；构造时对旧三方法表做事务内重建迁移（只保留 heat 行）；`save`/`list` 只认 heat。
- [ ] 注释清理：`domain/drawing.ts`、`ui/chart-drawing.tsx` 中引用 `level-alert.ts`/`pointTimeMs` 的句子。

## 2. 服务端

- [ ] `src/server/coin-scan-service.ts`：只保留 box 相关（`scanBoxBrace`/`boxBraceOf`/`mapLimit`/`isIpBanned`/`BoxBrace*`）；删除 shrink/watch 及距线/粗筛/画线读取函数；构造函数去掉 `drawingStore`；清理 imports/注释。
- [ ] `src/server/app-plugin.ts`：`new CoinScanService(tickerSource, candleSource, gate)`。
- [ ] `src/server/scan-routes.ts`：删 watch/shrink 分支；保留 heat（接受 `crypto|equity`，不再 400；快照 `scope` 记请求 scope）与 box；`method=shrink|watch` 落入 `Unsupported scan method` 400；保留 config/snapshots 前缀顺序与 saveAndSend；清理 imports。
- [ ] 全仓 grep `scanShrink|scanWatch|LevelWatch|LevelAlert|coin-scan'|COARSE_|level-alert`，清理服务端残留。

## 3. 前端

- [ ] `src/ui/scan-snapshot-view.ts`：单方法 heat 的 `ScanFormState`（scope/source/anchorInput）、`formFromSnapshot`（scope 取 snapshot.scope，不再强制 crypto）、`hydrateScanWorkspace({snapshots, configSource})`、`buildScanSnapshot`（scope 取 context，不再固定 crypto）；删除 `selectInitialMethod`/`snapshotForMethod`/`SCAN_ACTIVE_METHOD_STORAGE_KEY`/shrink 参数逻辑。
- [ ] `src/ui/use-scan-workspace.ts`：单方法 heat；移除 method/localStorage/topN/minQuote/shrink 校验；`changeScope` 只改 scope + 清 error（不清 result/warnings、不关闭筛图、不回退方法）；`changeSource` 保持保留结果；`scan()` 发 `method=heat&scope&source[&anchor]`，token 只按请求新旧；成功 `buildScanSnapshot` 后更新 result/warnings；失败保留旧 result。
- [ ] `src/ui/CoinScanPanel.tsx`：重写面板（品种、行情源、静态「方法：热度」、扫描时间点、帮助文案、扫描按钮）；删除 `CoinScanResults` 及所有 shrink/watch/距线/粗筛渲染与导出；帮助文案按 design §2.3 如实说明品种切换仅记录偏好。
- [ ] `src/ui/App.tsx`：移除 `CoinScanResults` 分支与空态改造；删除 `SCAN_DEMOTED_KEY`/`demotedCoins`/`toggleDemotedCoin`/`toggleLeaderCoin`/`drawTarget`/`drawTimeframe`/`openLevelDrawer`/选品页 level-drawer JSX；保留 `leaderCoins`/`LeaderCoinPanel`/`addLeaderCoin`/`removeLeaderCoin`；`HeatReviewDrawer` 渲染条件按单方法简化；`CoinScanPanel` 传新 props。
- [ ] `src/ui/styles.css`：按 grep 清理只匹配已删 DOM 的规则（见 design §2.3；不确定就保留；不要动 heat/review/replay 样式）。
- [ ] 全仓 grep 确认 `src/**` 不再引用已删模块/导出；`npx tsc --noEmit` 通过。

## 4. 测试

- [ ] 删除：`tests/coin-scan-coarse.test.ts`、`tests/coin-scan-results.test.tsx`、`tests/coin-scan-rows.test.ts`、`tests/coin-scan-service.test.ts`、`tests/level-alert.test.ts`、`tests/level-alert-parity.test.ts`。
- [ ] `tests/scan-snapshot-fixtures.ts`：只保留 `makeHeatSnapshot` + 共用常量；其余文件改 import。
- [ ] 重写/精简（按 design §5）：
  - [ ] `tests/coin-scan-panel.test.tsx`（新面板契约 + 明确无旧方法/参数/文案）
  - [ ] `tests/scan-routes.test.ts`（heat crypto/equity 200、scope 入快照、shrink/watch 400、box 回归、config/snapshots/save 失败）
  - [ ] `tests/scan-snapshot.test.ts`（heat guard + legacy 静默忽略 + 坏 heat malformed）
  - [ ] `tests/scan-snapshot-view.test.ts`（scope 恢复、anchorInput、build scope、hydrate）
  - [ ] `tests/scan-snapshot-store.test.ts`（heat 存取 + **旧表迁移幂等 + 只留 heat**）
  - [ ] `tests/use-scan-workspace.test.tsx`（hydrate 不自动扫、scope 切换保留结果、heat 扫描成功/失败/竞态/锚点/StrictMode/恢复 warnings）
  - [ ] `tests/app-scan-persistence.test.tsx`（App 级 heat 恢复（含 equity scope）、旧快照不告警、不自动扫）
  - [ ] `tests/scan-scope.test.ts`（删 coarse 常量用例）
  - [ ] `tests/box-brace-service.test.ts`（确认通过；如受构造函数影响则修）
  - [ ] 确认 `app-heat-review.test.tsx`、`heat-review*.test.tsx`、`use-heat-review.test.ts` 仍通过。

## 5. 文档 / 规范

- [ ] `CONTEXT.md`：按 design §6 重写选品术语（删 Shrink Method/Level Alert/Level Watch/Coarse Screen；Instrument Scan 只留 heat + box API + 快照；更新 Activity Candidate / Box-braces / TradFi Instrument / Session Gating / Scan Pool Policy / Session-only Series 中旧表述）。
- [ ] `.trellis/spec/server/coin-scan.md`：重写为「选品 = 热度 + box API + heat-only 快照 + 范围偏好」；保留 box 算法与必要历史；删除 shrink/watch/距线/粗筛契约。
- [ ] `.trellis/spec/server/api-plugin.md`、`persistence-and-imports.md`、`market-heat.md`、`frontend/state-management.md`、`frontend/component-guidelines.md`、`domain/trade-and-review-model.md`：按 design §6 同步。
- [ ] grep `主升浪候选|标线监控|标线候选|Shrink Method|Level Watch|Level Alert|Coarse Screen|shrink|COARSE_` across `CONTEXT.md` `.trellis/spec`：无遗留的现时描述（历史归档目录不管）。

## 6. 验证

- [ ] `npx tsc --noEmit` → 0 errors。
- [ ] 聚焦测试：
  ```powershell
  npx vitest run tests/coin-scan-panel.test.tsx tests/scan-routes.test.ts tests/scan-snapshot.test.ts tests/scan-snapshot-store.test.ts tests/scan-snapshot-view.test.ts tests/use-scan-workspace.test.tsx tests/app-scan-persistence.test.tsx tests/scan-scope.test.ts tests/box-brace-service.test.ts tests/box-brace.test.ts tests/app-heat-review.test.tsx tests/heat-review.test.ts tests/heat-review-drawer.test.tsx tests/use-heat-review.test.ts tests/market-heat-service.test.ts tests/heat-scan-results.test.tsx
  ```
- [ ] 全量 `npm test`：除既有 `tests/bcoin-sync.test.ts` Windows 路径断言（若有）外全绿；记录数字。
- [ ] `npx vite build`（或项目既有构建方式）通过；`git diff --check` 通过。
- [ ] 真实页面 smoke（可选但推荐；不改仓库已跟踪文件，脚本放 `.scratch/`）：
  - 启动/复用 dev server（避免覆盖用户正在用的端口；用独立端口如 5173/5174，注意 `vite.config.ts` 有无关本地改动，勿提交）。
  - Playwright 进入选品：DOM 不含「主升浪候选」「标线监控」；存在「品种」切换与静态「方法 热度」。
  - 切「股票」：无报错、结果仍在、不出现 shrink 请求；点「扫描」确认请求 `method=heat&scope=equity`（可拦截路由返回 fixture 以避免真实 25s 扫描，也可真实跑一次）；刷新后恢复 scope=equity 且不再发 `/api/scan`。
  - 旧 shrink/watch 快照注入或旧库迁移场景：无「部分上次扫描结果无效」提示、页面正常。
- [ ] grep 验收：`src`/`tests` 无 `CoinScanResults`、`coin-scan-rows`、`level-alert`、`COARSE_`、`scanShrink`、`scanWatch`、`scan-active-method` 残留（注释/历史说明除外）；页面文案无「主升浪候选」「标线监控」。
- [ ] 复核 `git status`：只包含本任务相关改动；无关 alt-review 文件保持未暂存、未提交。

## 7. 收尾（Phase 3，经用户确认后）

- [ ] `trellis-check` / `trellis-update-spec` 已按需执行（spec 同步见 §5）。
- [ ] 提交计划**一次性**给用户确认（工作提交 → 归档提交 → journal 提交；不 amend、不 push；不包含无关脏文件）。
- [ ] 归档任务、记录 journal；提醒 `finish-work`。

## 回滚点

- 每个阶段结束（领域/服务端/前端/测试）都可单独 `git diff` 审阅；出问题用 `git checkout -- <paths>` 回退该阶段（勿碰无关脏文件）。
- 快照迁移删除旧 shrink/watch 行不可逆，但那些只是缓存数据；如必须回滚，代码 revert 后旧行已无影响（`list()` 本就忽略）。迁移实现需在事务内，失败整体回滚。

## 已知风险 / 需如实报告

- 品种切换在本期仍不筛池（用户已知，下个任务优化）；UI 文案必须说明。
- 文档改动量大，`coin-scan.md` 重写时注意保留仍有效的 box 契约与历史设计条目。
- 全量测试的 `bcoin-sync` 既有失败须在报告中说明为基线，不要误判为本任务回归。
