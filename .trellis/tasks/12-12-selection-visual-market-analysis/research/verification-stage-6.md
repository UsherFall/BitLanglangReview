# 第 6 阶段实施与验证记录：选品入口、当前任务面板与 UI smoke

## 范围与边界

- 本轮实施 `implement.md` 第 6 阶段，并执行第 7 阶段中适用于本轮代码收尾的聚焦回归、类型检查、构建、全量测试对照和 whitespace 检查。
- 复用第 5 阶段真实 `POST /runs`、`GET /run`、`POST /cancel`、`GET /image` API；没有在浏览器中另造任务状态机，没有开始新的 Agent 调优任务。
- 所有修改和命令均在 `E:/vibe/bl-review-worktrees/visual-analysis`；未修改主工作区，未启动或中断主工作区复盘服务，未执行 commit/push/merge。
- 未修改 `OtherCoinChart.tsx`、既有 Trade Chart / Free Replay Chart 实现或既有 jest-dom/localStorage 全局测试配置。

## 实现内容

### 1. 热度入口与 App 状态归属

- `src/ui/HeatScanResults.tsx` 新增 `5 / 10 / 20` 选择，默认 5，以及「AI 行情分析」按钮。
- 请求直接使用组件当前 `filteredRows`（已筛选、已排序）经领域 `selectVisualAnalysisHeatRows` 取前 N；`showAllRows` 只控制表格展示，不参与请求。source/anchor 只取本次 heat 响应的服务端字段，缺失时明确报错，不从 label 猜测。
- 入口有组件内同步防重入 ref，App 另有 starting/active ref；创建中或已有 active run 时禁止重复提交。后端仍是最终单 active run 权威边界。
- `src/ui/App.tsx` 只保存当前 `runId`、starting/active/startError 及对应同步 ref。切换主模块不会清空 runId，也不会调用取消；回到仍保留该热度结果的选品页后，面板重新拉取同一 run。
- 创建失败保留可读 API 错误；首版没有 localStorage 恢复、历史任务列表或独立页面。

### 2. API helper 与轮询 hook

- `src/ui/visual-analysis-api.ts` 统一创建、查询、取消、image URL 与 active 状态判断；所有时间字段保持 epoch ms。
- `src/ui/use-visual-analysis-run.ts` 立即查询，active 时顺序地约每 1 秒轮询，不叠加并发 poll；终态停止。卸载 abort 当前请求并清理 timer。
- run generation + request 序号防止旧 run 或取消前的迟到响应覆盖新快照。取消成功到终态后不重启 poll；取消失败保留错误并恢复轮询。
- 测试中实际发现并修正：取消失败后的 reload 曾会清空刚显示的 cancelError。现把“runId 改变时重置”与“同 run 恢复轮询”分开，后者保留快照和错误。

### 3. `VisualAnalysisPanel.tsx`

- 独立、可折叠的当前任务面板：总进度、完成/失败/不可用/取消计数、实看视图数、当前 instrument、运行中取消按钮。
- 明确展示 run 错误、轮询错误、取消错误，以及失败/不可用项原因。单项失败和基础资产无映射不会变成 `range` 或正常空结论。
- 品种卡片展示 origins/status；展开后展示综合摘要、固定 `1D / 4H / 1H / 15m` 四周期 regime 与 evidence。缺失结构化项标为「未返回」，未观察项只展示服务端真实 `unknown`，UI 不创造方向或 confidence。
- 「实际查看过的视图」严格按 item `viewsUsed` 投影，不把取消竞态中仅持久化、未成功返回给模型的图片冒充实看视图。
- 图片弹层使用 `/api/visual-analysis/image?id=<viewId>`，展示原图、source/instrument/timeframe、requested/actual bars、锚点、首末完整 K 线、尺寸和历史不足提示；不渲染数据库 imagePath 或服务器绝对路径。
- 弹层有明确关闭按钮、Escape、遮罩点击、初始焦点、焦点恢复和单按钮 Tab 循环；新 run 会关闭旧图。

### 4. 样式与真实布局修正

- `src/ui/styles.css` 复用现有深色边框、蓝色选中、状态色、表格/按钮语言和响应式断点。
- 面板位于热度结果自己的滚动区域内，不新增 `.workspace` 顶层 grid 行，不是覆盖热度清单的浮层。
- 真实 Chromium 发现 `.market-heat-body` 是 grid，直接放入且 `overflow:hidden` 的面板在窄屏可被压成 2px；单纯加 min-height 又会让下一行表头拦截视图按钮。最终使用普通块级 `.visual-analysis-panel-slot` 撑开 grid 轨道。真实点击和响应式截图已复验，未用强制点击掩盖问题。
- 桌面与 700×900 视口均无文档级横向溢出；热度表格继续在自身区域横向/纵向滚动。

## 新增测试

- `tests/heat-scan-results-visual-analysis.test.tsx`：默认 5、10/20、当前筛选排序、showAll 无关、服务端 source/anchor、快速重复点击、active disabled、创建失败。
- `tests/visual-analysis-panel.test.tsx`：1 秒轮询与终态停止、轮询失败恢复、部分失败、基础项不可用、四周期与 unknown、折叠、取消成功/失败、旧 run stale response、卸载 abort/清理、图片打开及按钮/Escape/遮罩关闭、无 confidence/绝对路径。
- `tests/app-visual-analysis.test.tsx`：真实 App + fetch 边界的单次创建、默认 5 请求体、重复点击、创建 400、终态恢复入口、主模块切换后保留并继续查看 run。
- `tests/visual-analysis-ui-fixtures.ts` 只提供类型化 UI fixture。三个新 `.test.tsx` 均未导入 jest-dom，也未使用未注册 matcher；App 新测试的 localStorage 内存实现仅作用于该文件，没有修改全局 Vitest 基线。

## 实际命令与结果

| 命令 | 结果 |
| --- | --- |
| `npx vitest run tests/heat-scan-results.test.tsx tests/coin-scan-panel.test.tsx`（本轮入口修改前基线） | 通过：2 files，24 tests。 |
| `npx vitest run tests/heat-scan-results-visual-analysis.test.tsx tests/visual-analysis-panel.test.tsx tests/app-visual-analysis.test.tsx tests/heat-scan-results.test.tsx` | 通过：4 files，18 tests。 |
| 下述第 1–5 阶段 + 新 UI 聚焦回归命令 | **通过：17 files，182 tests。** |
| `VISUAL_ANALYSIS_CHROMIUM=1 npx vitest run tests/visual-chart-renderer.integration.test.ts --reporter=verbose` | 通过：真实 Chromium，1 test；四组 PNG 与 hash/元数据回归。 |
| `npx tsx tools/visual-analysis-ui-smoke.ts` | 最终通过：独立端口 `61899`，`strictPort`，实际 App DOM、结果和图片链路完成，结束后 server/browser 关闭。 |
| `npx tsc --noEmit` | 通过，无输出；包括新的 UI smoke 脚本。 |
| `npx vite build` | 通过：114 modules；保留 `dist/index.html` 与 `dist/visual-analysis-chart.html`。 |
| `git diff --check` | 通过，无 whitespace 错误。 |
| `npm test` | **既有失败，新增测试通过**：98 files 中 89 passed / 8 failed / 1 skipped；913 tests 中 793 passed / 119 failed / 1 skipped。失败文件和签名与既有基线一致，见下。 |

第 1–5 阶段 + 新 UI 聚焦回归的完整命令：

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
  tests/coin-scan-panel.test.tsx
```

全量测试仍是以下既有问题，没有顺带修改：

- `app-chart-price`、`app-bitget-mode`、`app-drawing-snap`、`app-tag-management`、`app-review-progress`、`app-drawings`、`app-free-replay` 共 119 项均在 App 的 `window.localStorage.setItem` 处失败；Node 输出了 localStorage 未配置警告。
- `tests/level-alert-parity.test.ts` 因缺少 `.trellis/tasks/archive/2026-10/10-20-anomaly-level-tracker/research/pool` 在收集阶段 ENOENT。
- 与第 1–3 阶段记录相比没有新增失败文件或失败签名；总文件/通过数增加来自第 4–6 阶段新增且通过的测试。

## 真实 Playwright UI smoke 证据

工具：`tools/visual-analysis-ui-smoke.ts`。

- 启动当前 worktree 的实际 `index.html` / React App，使用 `configFile:false` 的纯前端 Vite + React plugin；不加载后端 composition root，不打开 SQLite。
- 端口由 OS 临时分配，最终一次为 `127.0.0.1:61899`，显式 `strictPort:true`，不是 5173；`finally` 关闭 Chromium 与 Vite。
- Playwright 网络 route mock 提供 scan/config、heat、创建、查询和 PNG 响应。没有交易所请求、没有付费模型调用、没有把 mock 结论冒充真实视觉模型分析。
- PNG 使用第 1–3 阶段真实 Chromium renderer 产物 `research/out/up.png`，经 `/api/visual-analysis/image?id=fixture-up` 加载；浏览器实测 `naturalWidth=1200`、`naturalHeight=768`。
- 实际点击「选品 → 热度 → 扫描 → AI 行情分析」，捕获 POST 并断言默认 5、当前排序前 5、服务端 source/anchor。展开真实 DOM 卡片，验证三个未观察 `unknown`、一个已观察 `up`、不可用基础项和视图按钮。
- 实际点击视图按钮，等待原图 decode/natural size；验证窗口元数据、Escape 关闭、再次打开后的明确关闭。未向 DOM 暴露源文件绝对路径或 `imagePath`。
- 700×900 下验证无文档横向溢出、面板高度大于展开头且展开头在滚动视口内；最终实测 panel 706.17px / disclosure 57px，不再塌缩或重叠。
- `pageErrors=[]`。截图目检：桌面四周期和证据可读，热度清单保留在后续滚动区域；弹层原图清晰；窄屏面板内容正常撑开。

证据目录：

`.trellis/tasks/12-12-selection-visual-market-analysis/research/out/stage-6/`

| 文件 | 内容 |
| --- | --- |
| `ui-results.png` | 桌面实际 App：默认入口、当前任务、四周期、实看视图与后续热度清单。 |
| `ui-image.png` | 原始 1200×768 PNG 弹层及窗口元数据。 |
| `ui-responsive.png` | 700×900 实际布局，面板完整撑开且无重叠。 |
| `manifest.json` | 最终端口/strictPort、捕获创建请求、实际请求链、图片尺寸、响应式几何、pageErrors 和安全边界。 |

## 未完成项与解释边界

- 本轮没有再次调用真实付费视觉模型，也没有通过完整后端发起一次真实交易所 + Agent UI 全任务；UI smoke 明确是实际 DOM + 网络 route mock。第 4 阶段真实 Pi/视觉模型协议证据仍见 `verification-stage-4.md`，两者不能互相冒充。
- 尚未做第 7 阶段要求的“当前锚点与单个历史锚点各一次完整真实 UI 任务”及费用复核；不能把本记录当作交易判断准确率或历史回测证据。
- 首版按需求不做刷新恢复、历史任务浏览/搜索/对比/删除、多 active run 或跨源 fallback。进程异常后的 active 行处理仍沿用第 5 阶段已知 runId 取消方式。
- 既有 localStorage 与缺失归档 fixture 的全量测试问题保留，未通过改 Vitest 配置、产品 localStorage 行为或补归档数据来掩盖。
