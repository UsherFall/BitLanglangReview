# 最终全范围质量检查

## 范围与结论

- 本轮在且仅在 `E:/vibe/bl-review-worktrees/visual-analysis` 工作；未修改主工作区，未 commit / push / merge。
- 已读取 `check.jsonl` 的全部规范/研究条目、`prd.md`、`design.md`、`implement.md`，以及 stage 1–3、4、5、6 验证记录；审查了当前全部产品、测试、工具与依赖变更，而非只抽查 UI。
- **本轮发现的可直接修复问题均已修复并补回归。最终聚焦回归为 17 files / 187 tests 全过，真实 Chromium renderer 与真实 App DOM UI smoke 均通过，类型检查、构建、依赖树和 whitespace 检查通过。**
- 全量 `npm test` 仍只有既有 localStorage/jsdom 与缺失归档 fixture 基线失败；与 stage 6 对照新增 5 项测试全部通过，没有新增失败文件或失败签名。
- 本轮未再次调用付费视觉模型。修复不涉及 Agent 图片内容、图表协议或模型提示词；真实 Chromium 重跑后四组 PNG hash 与既有证据逐字节一致，因此复用 stage 4 的真实模型证据，没有额外产生费用。

## Findings fixed

### 1. Renderer 启动与关闭竞态会漏关晚期 Chromium/Vite

**原问题**：`VisualChartRenderer.dispose()` 在 `launchBrowser()` 尚未 resolve 时，只能看到空的 `this.browser`。旧 `start()` 随后仍会发布 browser/baseUrl，导致服务关闭后出现未关闭的 Chromium，甚至继续在已关闭的 Vite 上渲染。

**修复**：`src/server/visual-chart-renderer.ts`

- 增加 start generation；dispose 使在途启动失效。
- 启动资源先保持为局部变量，成功且 generation 仍有效时才发布。
- dispose 等待在途 start settle；失效 start 自己关闭局部 browser/Vite。
- render 在 await 后再次确认 generation，拒绝使用关闭期间创建的资源。
- 保留正常运行结束后 dispose、下一次运行再懒启动的语义。

**回归**：`tests/visual-chart-renderer.test.ts` 用真实临时 Vite + 可控 browser launch 覆盖“启动途中 dispose”，断言晚期 browser 被关闭且 `newPage` 从未调用。最终真实 Chromium integration 也通过。

### 2. 运行创建与首条审计事件非原子，可能留下无主 active 行

**原问题**：`store.createRun()` 先提交 queued run/items，Service 再单独写 `run_created`。若事件插入失败，创建请求失败但 partial unique index 中仍有 active 行；没有 executor，也没有返回 runId，后续创建会被阻塞。

**修复**：`src/server/visual-analysis-store.ts`、`src/server/visual-analysis-service.ts`

- `run_created` 移入 run/items 的同一个 SQLite transaction；任一步失败全部回滚。
- 不再由 Service 进行第二次非原子写入。
- SQLite constraint 映射收窄到真正的 UNIQUE 冲突，避免把触发器/其他约束误报为 active conflict。

**回归**：`tests/visual-analysis-store.test.ts` 用真实 SQLite trigger 强制首事件失败，断言 run 不存在、active 槽为空；删除 trigger 后可立即创建后续运行。

### 3. “实看视图”计数混入仅持久化、未成功返回模型的 PNG

**原问题**：`progress.views` 直接使用 durable views 数量。取消竞态中已写盘但未成功返回 ImageContent 的图片也被 UI 标成“实看视图”。

**修复**：`src/server/visual-analysis-service.ts`

- `progress.views` 改为从 item `viewsUsed` 投影 durable views。
- durable views 仍全部保留供审计，但不冒充模型成功看到的输入。

**回归**：`tests/visual-analysis-service.test.ts` 构造 persisted-but-unreturned PNG，断言 `snapshot.views.length === 1` 而 item `viewsUsed=[]`、`progress.views=0`，取消后仍不误计。

### 4. Agent 看图后失败/未保存时丢失成功实看视图审计

**原问题**：Service 只在 `result.saved` 存在时写 `viewsUsed`。Agent 已成功收到 PNG、随后 missing_save/失败时，虽然 Runner 有成功图片轨迹，item 却显示没有实看视图。

**修复**：`src/server/visual-analysis-service.ts`

- 有 saved 时继续采用保存工具派生的 `viewsUsed`。
- 无 saved 时从 Runner 已校验的成功 `result.views` 去重派生；这些视图对应实际成功 ImageContent，而非仅 durable 文件。

**回归**：同一 Service 测试文件覆盖“4H PNG 成功返回后 missing_save”，断言 item 明确 failed、无伪造 analysis，但实看 view 可复查且进度计数为 1。

### 5. 公开执行错误可能泄露服务器绝对路径

**原问题**：认证脱敏不覆盖 Renderer/ModelRuntime 错误中的 Windows/UNC/POSIX 文件路径，路径可能经 run/item error 或 preflight 400 返回浏览器。

**修复**：`src/server/pi-visual-agent.ts`

- `safeVisualAgentError` 在既有凭据清理后，再清理 Windows drive、UNC 和常见 POSIX 绝对路径。
- 受控图片引用仍保持相对路径；原始图片字节与 `imageUrl` 协议不变。

**回归**：`tests/pi-visual-agent.test.ts` 覆盖 Windows/POSIX 路径清理；既有 Bearer、labelled/JSON/URL key、token/secret 脱敏测试继续通过。

### 6. 第 7 阶段接入文档缺失

已补齐实际受影响文档，不改变产品范围：

- `CONTEXT.md`：Visual Analysis Run / Visual Chart View 领域语言及非交易、同源、无未来、实看审计边界。
- `.trellis/spec/server/api-plugin.md`：第 16 个注册、四个 API、heat source/anchor 与 shutdown composition。
- `.trellis/spec/server/market-data.md`：严格同源 Reader、任意整数 1–500、完成时点、分页与数据洞。
- `.trellis/spec/server/persistence-and-imports.md`：独立表、事务/active unique、PNG 相对路径、安全与测试归属。
- `.trellis/spec/frontend/component-guidelines.md`：当前筛选排序前 N、轮询/取消/stale/unmount、viewsUsed、弹层与窄屏布局。

## R1–R6 实现与证据矩阵

| 要求 | 实现与本轮核对证据 |
| --- | --- |
| R1 项目内触发与单次分析 | Heat 入口经 App 调真实 POST；服务端 202、409、取消与单 active unique；运行/品种/事件 SQLite 持久化。App、route、Service、Store 测试覆盖创建、重复创建、取消、部分失败与关闭；无终端或人工截图依赖。 |
| R2 分析观察池 | 当前 filtered + sorted rows 前 5/10/20，showAll 不参与；BTC/黄金/纳指同源配置另加，canonical 去重并保留 origins/native instrument。Binance 纳指明确 unavailable；Reader 直接绑定所选 CandleSource，Binance 不经过复盘 fallback 链。domain、Heat、Service、UI smoke POST 均有证据。 |
| R3 模型驱动多周期取图 | 工具 schema 仅 timeframe/bars；bars 为任意整数 1–500，无 enum。每品种 6 有效视图、8 取图调用、120s，任务 30min，顺序执行。真实 smoke 自主选择 173/167/143/127/77/61；第 7、8 次新窗口均因 6 视图上限拒绝后保存，8 次取图调用硬上限另由单元测试覆盖。 |
| R4 确定性裸 K 图像 | Reader 双重过滤 `open < anchor && open + timeframeMs <= anchor`，分页游标/重复页/数据洞明确失败。专用 Chromium 页只接收一次性过滤后 ticket；固定 1200×768 PNG、log 价格轴、时间轴、网格和身份栏，无指标/成交量/画线/交易标记/crosshair。真实 integration、hash、图片目检通过。 |
| R5 Agent 与后端边界 | Pi SDK、业务 Reader/Renderer/Store/Service 分离；专用无发现 ResourceLoader、in-memory session、精确两个工具、preflight provider/model/image input/auth。真实 smoke active/callable/registered 三组白名单均精确，六类资源发现均为 0；密钥不进入前端或分析载荷。 |
| R6 输出与审计 | 四周期 up/down/range/unknown、summary/evidence/viewIds 校验；结束工具是唯一成功出口。SQLite 保留结构化结果、rawText/endPayload、model/prompt/usage、views、tool events、错误。面板展示进度/失败/不可用/逐周期冲突与原图弹层；无历史管理 UI，不修改热度、画线或交易状态。 |

## AC1–AC12 核对

| AC | 状态与证据 |
| --- | --- |
| AC1 | **实现及聚焦验证通过**：App 真实 fetch 边界一次点击创建，route 202；不需要 Agent 终端或截图。完整生产后端 + 交易所 + UI 的一次真实全任务未跑，见剩余风险。 |
| AC2 | **通过**：domain/Heat/App 测试与 UI smoke 捕获 POST 验证默认 5、10/20、筛选排序、showAll 无关；baseline/去重/origins/native instrument 由 domain/Service 覆盖。 |
| AC3 | **通过**：1、17、77、333、500 等单测及非整数/0/501 拒绝；真实 smoke 六种非预设窗口和预算轨迹；没有回退成枚举。 |
| AC4 | **通过**：历史 10:05/10:15、live forming、恰好收盘、分页/洞测试；真实 Chromium PNG signature/IHDR/hash/元数据与目检。四组 hash 本轮保持不变。 |
| AC5 | **通过**：真实 stage 4 smoke 六个成功工具结果均为 text + image/png，磁盘 hash/bytes/尺寸复核；viewId ownership/cross-timeframe 拒绝；UI smoke 原图 naturalWidth=1200、naturalHeight=768。失败 Agent 的成功实看图本轮也已保留。 |
| AC6 | **通过**：面板/弹层/unknown/冲突周期/失败项 jsdom 测试；真实 App DOM 桌面、图片弹层、700×900 截图及无横向溢出/pageErrors=[]。 |
| AC7 | **通过**：无数据、基础资产无映射、出图/模型失败均显式 failed/unavailable，不归为 range；单项失败继续后续项，run 归约 completed/partial/failed/cancelled。 |
| AC8 | **通过**：真实白名单/零资源证据，工具越权参数拒绝；密钥与公开绝对路径清理、API 安全序列化、DB 路径篡改/穿越测试。 |
| AC9 | **兼容性聚焦通过，全仓仍有既有失败**：heat/scan、三来源 candles/cache/paging 与 App 新测试通过；全量失败签名与基线一致，未修 localStorage/jest-dom/归档 fixture。 |
| AC10 | **通过**：DB unique + Service 409；取消 abort 当前 Runner、pending 不再启动、完成项保留、当前/未开始项 cancelled；创建/取消/超时/shutdown 与迟到证据测试。 |
| AC11 | **实现符合**：全部历史 runs/items/views/events/PNG 保留；首版没有历史列表/搜索/删除 UI；新增表不 alter 既有业务表，视觉结论不写回扫描或交易状态。 |
| AC12 | **本轮环境符合**：隔离 worktree、临时 SQLite、OS 分配 strictPort；UI smoke 端口 53887，Renderer 独立动态端口。stage 4 使用真实已认证视觉模型而非 mock；本轮未触碰主工作区/5173。 |

## 验证命令与结果

| 命令/检查 | 最终结果 |
| --- | --- |
| 聚焦 17 文件命令（domain、candle、renderer、Pi、Store/Service/routes、heat/App/panel、既有 scan/cache/candles） | **17 files / 187 tests passed** |
| `VISUAL_ANALYSIS_CHROMIUM=1 npx vitest run tests/visual-chart-renderer.integration.test.ts --reporter=verbose` | **1 test passed**；真实 Playwright Chromium，五次 render 一次 lazy launch，dispose 后断开 |
| `npx tsx tools/visual-analysis-ui-smoke.ts` | **completed**；真实 App DOM/Vite/Chromium，端口 53887、strictPort，3 张截图，pageErrors=[] |
| `npx tsc --noEmit` | **通过**，无输出 |
| `npx vite build` | **通过**，114 modules；同时产出 `dist/index.html` 与 `dist/visual-analysis-chart.html` |
| `git diff --check` | **通过**，无 whitespace 错误 |
| `npm ls --depth=0` | **通过**；Pi 1.9.0、Playwright 1.60.0、TypeBox 1.3.27 等依赖树完整 |
| 真实证据脚本复核 | **通过**：12 gates=true，6 张 stage 4 原图/JSON/analysis 均存在，相对 imageRef 安全，hash/bytes/IHDR/截止时间一致，常见认证模式无命中 |
| PNG hash 对照 | **通过**：up/down/range/short 与 stage 1–3 记录完全一致；本轮视觉协议字节未变化 |
| `npm test` | **既有失败，无新增签名**：98 files = 89 passed / 8 failed / 1 skipped；918 tests = 798 passed / 119 failed / 1 skipped |

### 全量测试基线对照

stage 6 为 913 tests / 793 passed / 119 failed / 1 skipped；本轮为 918 / 798 / 119 / 1，新增正好为本轮 5 项回归且均通过。

- 七个既有 App 套件 `app-chart-price`、`app-bitget-mode`、`app-drawing-snap`、`app-tag-management`、`app-review-progress`、`app-drawings`、`app-free-replay` 共 119 项仍因 `window.localStorage.setItem` 为 undefined 失败；Node 同时输出 localStorage 未配置警告。
- `tests/level-alert-parity.test.ts` 仍因缺少 `.trellis/tasks/archive/2026-10/10-20-anomaly-level-tracker/research/pool` 在收集阶段 ENOENT。
- 未修改既有 localStorage、jest-dom、Vitest 全局配置或归档 fixture 基线。

## 真实 smoke 与图片证据

- stage 4 安全汇总：`research/visual-analysis-smoke-evidence.json`。
- stage 4 原图目录：`research/out/stage-4/2026-12-12T12-33-29-347Z-0d890c18/`；六个 imageRef 和 `analysis.json` 均存在。
- stage 6：`research/out/stage-6/ui-results.png`、`ui-image.png`、`ui-responsive.png`、`manifest.json`，本轮 UI smoke 已重新生成。
- Renderer fixtures：`research/out/up.png`、`down.png`、`range.png`、`short.png` 及各自 JSON/manifest，本轮真实 Chromium 已重新生成且 hash 不变。
- 本轮再次目检 stage 4 的 1D/173 原图、UI 原图弹层和 700×900 截图：蜡烛、坐标轴、身份/截止元数据与周期证据可读；未见成交量、指标、交易标记、画线或 crosshair；窄屏没有文档级横向溢出。
- 证据为合成 fixture 的真实渲染/真实模型协议验证，不冒充真实交易所准确率或交易优势。UI smoke 使用实际 DOM + 网络 route mock，`paidModelCalled=false`，与 stage 4 真实模型证据严格区分。

## 剩余问题与风险

1. **完整生产 E2E 尚未执行**：没有通过完整后端一次性串联真实交易所 + SQLite + Pi + UI 的当前锚点/历史锚点全任务。已有证据分别是真实 Pi/模型合成 fixture smoke、真实 Chromium renderer、真实 App DOM 网络 mock UI smoke，以及后端临时 SQLite/fake Runner 测试。不能据此宣称生产全链路或行情判断准确率已经实跑验证。
2. **硬进程崩溃的 active 行仍需人工恢复**：优雅取消、超时、Vite/service dispose 会释放槽，创建事务失败也已修复；但进程 SIGKILL/机器崩溃仍可能留下 queued/running 行。首版无自动崩溃恢复/历史 UI，需要用已知 runId 调取消接口，否则 unique index 会阻止后续运行。这是 stage 5 已记录、仍在首版边界内的恢复风险。
3. **全仓测试不是绿色**：上述 119 项 localStorage 失败和一个缺失归档 fixture suite 仍为既有基线；聚焦与本功能新增测试全过，但不能把结果表述为 `npm test` 全过。
4. **成本与延迟需要实任务继续观察**：stage 4 单品种用了 6 视图、约 107.965s，Pi 目录估算 cost 约 0.2844452（`totalFromProvider=false`）。默认 5 热度 + 最多 3 基础项顺序运行可能较慢且费用可观；现有保护是种数/视图/工具调用/超时硬上限，不是精确美元硬上限。运行可能按设计产生 partial/timeout，UI 必须保留这些状态。
5. **测试 mock 边界已明确**：预算 fake Runner 测试证明 Service 状态与资源上限，真实 Pi 工具/真实 smoke 才证明生产工具会返回可控 `isError` 并允许保存降级；UI route mock 不证明后端或真实模型。后续若改真实视觉协议，应重新运行一次最小付费 smoke，而不能用这些 mock 替代。

除上述明确边界外，本轮未发现其他尚未处理的范围内代码问题。
