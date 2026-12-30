# 删掉主升浪候选与标线监控两个选品方法

## Goal

选品只保留「热度」一条路径：用户不再看到或误用「主升浪候选」（`shrink`）与「标线监控」（`watch`，用户口述为「标线候选」）这两个方法及其结果/参数/接口/快照/领域代码/测试/规范。热度现有的候选、排序、阈值、市场温度、资金面、连续筛图、复制币名、扫描时间点与自动恢复行为不变。

用户已确认：**彻底删**；**「加密/股票」品种切换保留**，该切换的真正筛选优化放到下一个任务。

## Background（已确认的代码事实）

- 选品面板 `src/ui/CoinScanPanel.tsx:113-130` 的「方法」下拉有 `shrink`（主升浪候选）、`watch`（标线监控）、`heat`（热度）。「标线候选」在界面上叫「标线监控」。
- 面板还有「品种」行（加密 / 股票，`:79-95`）、「行情源」行（`:96-112`）、shrink 专属参数（扫描数量、最低成交额，`:131-155`）、共用的「扫描时间点」（`:156-159`）与帮助文案（`:161-184`）。
- `/api/scan`：`heat` 在 `src/server/scan-routes.ts:86-116`；`watch` 在 `:117-141`；`shrink`/`box` 在 `:142-208`。当前 `heat` 拒绝 `scope=equity`（`:87-89`），并把快照 scope 固定写成 `crypto`（`:104`）。
- `CoinScanService`：`scanShrink`（`src/server/coin-scan-service.ts:158`）、`scanWatch`（`:378`）、`scanBoxBrace`（`:484`，箱体蓄力，仅 API、无选品界面入口）。三个方法共用 `mapLimit` / `isIpBanned` 等小工具；箱体蓄力**不**使用粗筛与距线测量。
- 专属领域代码：`src/domain/coin-scan.ts`（粗筛、`ScanResponse`、`LevelWatchResponse` 等）、`src/domain/level-alert.ts`（距线计算、画线换算；`chart-drawing.tsx` 仅在注释里提到它，无 import）；UI `src/ui/coin-scan-rows.ts`、`CoinScanResults`。
- 快照：`SCAN_SNAPSHOT_METHODS = ['shrink', 'watch', 'heat']`（`src/domain/scan-snapshot.ts:18`，类型 `:36-39`，守卫 `:132-181`）；SQLite `scan_snapshots` 的 `method` CHECK 含三方法（`src/server/scan-snapshot-store.ts:32-40`）。`list()` 只返回通过 `isScanSnapshot` 的行。
- `useScanWorkspace`：初始/回退方法 `shrink`（`src/ui/use-scan-workspace.ts:116,128`）；`latestMethodTokenRef` 固定三键（`:141`）；`changeScope` 在切股票时把 `heat` 退回 `shrink`（`:279-283`）；shrink 参数校验与 query 拼接（`:303-313, 331-335, 349-350`）。
- 结果渲染：`App.tsx:1089-1113` 对 `heat` 渲染 `HeatScanResults`，其余走 `CoinScanResults`（`:1114-1127`，只服务 shrink/watch）。`CoinScanResults` 的「画线」入口打开 `OtherCoinChart` 的 `board="scan"` 浮层（`App.tsx:1128-1161`）；热度筛图抽屉也以 `board="scan"` + `drawable` 打开图表（`HeatReviewDrawer.tsx:75-77`），所以画线能力本身不随两个方法删除。
- 龙头币 `leaderCoins` 仍被 `LeaderCoinPanel`（复盘）使用；`demotedCoins`、`toggleLeaderCoin`、`drawTarget` / `drawTimeframe` / `openLevelDrawer` 只服务 `CoinScanResults`。`useHeatReview` 在快照 key 变化或离开选品时关闭浮层（`src/ui/use-heat-review.ts:40-43`）。
- 热度不按 scope 分池：`MarketHeatService.computeHeat` 对整个可扫描、当前开市的池按成交额取 Top80 / Top120（`src/server/market-heat-service.ts:78-86`；`tests/market-heat-service.test.ts:189-199` 证明开市美股会进池、休市剔除）。当前前端选热度时强制 `crypto`（`use-scan-workspace.ts:262`）。
- 箱体蓄力 `box` 走 `CoinScanService.scanBoxBrace` 与 `scan-routes.ts` 的 `box` 分支，`BoxScanResults.tsx` 仍在但无界面入口。`domain/scan-scope.ts` 的 `defaultScanParams` 还被 box 路由用来取 `minQuoteVolume24h` 默认值。
- 文档需同步：`CONTEXT.md`（Instrument Scan / Shrink Method / Level Alert / Level Watch / Coarse Screen / Box-braces / Activity Candidate 等）、`.trellis/spec/server/coin-scan.md`（694 行，大半是 shrink/watch）、`frontend/state-management.md`、`server/api-plugin.md`、`server/persistence-and-imports.md`、`server/market-heat.md`、`frontend/component-guidelines.md`、`domain/trade-and-review-model.md`。
- 工作区有与本任务无关的未提交改动（`vite.config.ts`、`alt-review.html`、`src/alt-review/`、`analysis/`、`public/`、`浪浪山寨山地图.html`），不属于本任务，不得混入提交。前一个已完成的 `12-28-scan-results-restore` 已归档（`7e17d67`）。

## Requirements

- R1 **彻底删除两个方法**：从选品界面、`/api/scan` 路由、`CoinScanService`、领域模型、快照解析/存储、专属 UI 组件/状态/localStorage 键、测试与规范中移除 `shrink`（主升浪候选）与 `watch`（标线监控）；不得留下不可达的选品入口、帮助文案或参数。
- R2 **选品只留热度**：选品面板只剩「品种」（按 R3 保留）、「行情源」、「扫描时间点」、「扫描」和热度说明；方法不再可选（移除方法下拉，可直接静态显示「方法：热度」）。结果区只渲染热度结果（`HeatScanResults`）。
- R3 **「加密/股票」切换保留（用户明确）**：切换继续显示、可点击、可随热度快照保存与恢复，不得因选股票而报错/回退方法/清空当前结果或关闭筛图浮层。**本期它只作为表单偏好记录，不改变热度池**（热度仍按全市场可扫描且开市的 Top80/Top120）；帮助文案必须如实说明当前不按品种过滤、优化待后续任务，不得声称已经只扫股票。真正的按品种筛池属于下一个任务。
- R4 **热度行为不变**：候选集合/顺序/阈值、市场温度、资金面、活跃度指标、连续筛图（开始筛图/看图/下一只/复制/位置）、扫描时间点（实时/显式锚点）、行情源切换、成功扫描后保存快照、刷新/重启后恢复且不自动重扫、失败保留旧结果——全部保持现状。
- R5 **旧数据安全**：SQLite 中可能残留的 shrink/watch 快照行不得报错、不得触发「部分上次扫描结果无效」提示、不得被错配到热度；读取时忽略/迁移清理。旧 heat 快照仍能正常恢复。
- R6 **共享能力保留**：画线（热度筛图抽屉的 `board="scan"` 画线、复盘/回放的 `review` 板画线）、龙头币（复盘里的 `LeaderCoinPanel`）、资金面、市场温度、AI 行情分析、箱体蓄力 `box` 接口与测试保持可用。
- R7 **文档与测试同步**：删除专属测试；改写受影响的测试覆盖上述要求；同步 `CONTEXT.md` 与相关 spec，移除已不存在的方法/术语，保留对 heat、box、画线、快照、品种偏好语义的准确描述。
- R8 **提交卫生**：不触碰/不提交无关的 alt-review 未提交工作；不删除/迁移用户画线数据。

## Acceptance Criteria

- [ ] AC1：进入选品，面板与页面中不再出现「主升浪候选」「标线监控」选项、参数（扫描数量/最低成交额）、相关帮助文案或结果表格；页面只呈现热度；前端不会发出 `method=shrink` / `method=watch` 请求。（DOM/组件测试 + 代码 grep）
- [ ] AC2：`/api/scan?method=shrink` / `method=watch` 返回 400（Unsupported scan method）；`/api/scan?method=heat&scope=crypto` 与 `scope=equity` 都能成功返回热度结果；`scope` 只写入快照 envelope（诚实记录表单偏好），不改变热度数据/池子；`/api/scan?method=box` 行为不变。
- [ ] AC3：选品面板点「股票」后：不报错、不切换方法、不清空当前热度结果、不关闭已在进行的筛图浮层；随后点「扫描」成功保存 `scope=equity` 的热度快照；刷新后恢复为「股票」偏好并显示同一结果，且不自动重扫；选「加密」同理。帮助文案明确说明品种筛选尚未生效。
- [ ] AC4：热度快照（含 `scope=equity`）能正常水合；旧 shrink/watch 快照被静默忽略，不出现「部分上次扫描结果无效，已忽略」，页面可直接正常扫描；store 迁移后 `scan_snapshots` 只允许/保留 heat 行且旧库可安全打开。
- [ ] AC5：热度现有行为回归：成功扫描更新结果与 `scannedAt`；失败保留旧结果与旧快照；显式/实时锚点输入语义不变；切行情源不改变已显示结果的语境；恢复后不调用 `/api/scan`；连续筛图、复制、画线、AI 入口仍正常。
- [ ] AC6：箱体蓄力相关测试、复盘/回放画线测试、龙头币相关测试、市场热度/视觉分析相关测试仍通过；`CoinScanPanel`/`use-scan-workspace`/`App` 只按单方法（heat）工作。
- [ ] AC7：`npx tsc --noEmit` 通过；相关聚焦测试通过；`npm test` 除已知基线失败（如 `tests/bcoin-sync.test.ts` 的 Windows 路径断言）外全部通过；无新增 warning/报错。
- [ ] AC8：`CONTEXT.md` 与相关 spec 不再把 shrink/watch 当作现存功能；`git diff` 不包含无关的 alt-review 文件；`git diff --check` 通过。

## Key Decisions

- **删除深度 = 彻底删（用户确认）**：界面、路由、服务、领域、快照、测试、规范一起清；不做隐藏保留。
- **品种切换保留（用户确认）**：本期不删、不隐藏、不报错；只记录偏好并随快照恢复，不改变热度池；真正按品种筛选留到下个任务。`heat` 不再拒绝 `scope=equity`，热度快照的 `scope` 记录表单选择（旧快照仍为 crypto）。
- **箱体蓄力 `box` 不动**：它不在「这两」清单里，且无界面入口。
- **旧快照策略**：`scan_snapshots` 迁移为 heat-only（删除 shrink/watch 行）；读取端对遗留 method 静默忽略，不报 malformed。
- **画线/龙头保留**：热度筛图抽屉的 `board="scan"` 画线不受影响；复盘/回放的画线与龙头币保留；仅删除只服务 `CoinScanResults` 的 demoted 列表与选品页内旧画线浮层入口。
- **方法选择 UI**：移除单方法下拉为静态文案「方法：热度」，保留面板布局与其余控件。

## Out of Scope

- 热度按「加密/股票」真正筛池（下个任务再优化；本期只保留切换与偏好记录）。
- 删除/改造箱体蓄力 `box` 或其 `BoxScanResults`。
- 修改热度算法、阈值、排序、候选池、市场温度、资金面、AI 行情分析、连续筛图逻辑。
- 删除用户画线数据（`scan`/`review` 板）、复盘/自由回放功能、龙头币。
- 处理 `alt-review` 等无关未提交工作。

## Risks / Deferred

- 品种切换在本期仍不产生实际过滤（已知、用户接受；文案必须诚实）。下个任务需让 heat 的池子按 scope 过滤并更新文案/测试。
- 彻底删除涉及面广（领域、路由、快照迁移、面板、hook、App、测试、大量规范），需要分阶段改并跑全量测试；旧快照表结构迁移必须容错、幂等。
- 规范 `coin-scan.md` 体量大，删除后需重写为「选品 = 热度 + box API + 快照 + 范围偏好」的准确契约，避免留下误导性文档。
