# 执行计划：选品页视觉行情分析原型

## 实施原则

- 按“先无未来窗口与真实 PNG，再真实视觉 Agent，再多品种任务与 UI”的顺序推进，避免先搭外壳后才发现核心链路不可行。
- 每个阶段保留可运行、可回滚点；真实模型未验证前，不报告视觉链路完成。
- 不改现有扫描算法、图表交互和复盘行为；新增能力通过独立模块接入。
- Pi SDK、Playwright 和 TypeBox 的安装/导入是早期风险闸，不在最后才验证。
- 实施开始先记录 `npm test` 基线。现有 `.test.tsx` 的 jest-dom 全局注册缺口属于独立问题；新测试避免依赖未注册 matcher，不顺带改测试框架，也不把基线失败记作本功能回归。
- 所有产品代码、依赖安装和验证均在独立 worktree/分支进行，使用独立端口与数据目录；主工作区只维护任务元数据，保证用户可继续复盘。

## 1. 领域契约与观察池

- [ ] 新增 `visual-analysis` 领域类型：四种周期、自主 `bars: number`（整数 1–500 安全边界）、run/item 状态、regime、结构化结果与视图元数据；不设固定窗口档位。
- [ ] 实现纯函数：同源基础资产合并、canonical 去重、heat/baseline origins、无映射基础资产的 unavailable 项、运行终态汇总。
- [ ] 为选品 heat 响应增加 `source + anchor`，扩展 UI `ScanResult` 的 heat 分支，不修改复盘市场热度接口语义。
- [ ] 测试默认/10/20 数量语义、筛选排序后的输入、showAll 无关、空热度结果、重复 BTC、基础资产缺失和 mixed-source 拒绝。

**验证**：`npx vitest run tests/visual-analysis-domain.test.ts tests/coin-scan-panel.test.tsx tests/scan-routes.test.ts`（实际已有文件名若不同，以仓库为准）。

**回滚点**：仅新增类型/纯函数和响应附加字段，可直接移除，无数据迁移。

## 2. 无未来 Candle Window Reader

- [ ] 实现独立 `VisualCandleWindowReader`，从 app-plugin 注入三个现有 CandleSource。
- [ ] 使用 `open < anchor && open + timeframeMs(timeframe) <= anchor` 过滤；覆盖实时与单个历史锚点。
- [ ] 实现向前分页、游标推进、去重排序、实际根数、insufficient_history 与近期数据洞错误；Bitget 长窗口走既有分页，OKX/Binance 由 Reader 分页。
- [ ] 不调用现有 `/api/candles` 复盘策略，不套 Coin Scan 的 session-only 过滤器，不改现有 CandleSource 默认行为。

**关键测试**：

- 历史 10:05 锚点排除 10:00–10:15 尚未完成的 15m K 线；10:15 锚点允许它。
- 当前锚点排除 forming bar；恰好收收盘边界不丢最后一根完整 K 线。
- 非预设根数（如 17/77/333）、1/500 边界、501/小数/非有限值拒绝、短上市历史、空数据、重复页、游标不推进、数据洞。
- Bitget 1D >90 根、OKX >90 根、三个来源原生 instrument 不改变。

**回滚点**：Reader 完全独立，可删除而不影响其他取数路径。

## 3. 专用裸 K 渲染与 PNG 技术验证

- [ ] 固定 Pi SDK/Playwright/TypeBox 依赖版本；先验证 Windows + Node 26 下安装、ESM import 和 Chromium 启动。
- [ ] 新增专用 Vite HTML 入口与轻量渲染组件，不挂载完整 App，不加载画线/交易/复盘状态。
- [ ] 通过一次性 render ticket 输入后端过滤后的 Candlestick 快照；渲染页禁止自行补数据。
- [ ] 固定尺寸、颜色、网格、对数刻度、可见窗口与时间格式；仅 CandlestickSeries，`takeScreenshot(false, false)`。
- [ ] 组合身份栏与 Chart Canvas，校验 PNG 签名/尺寸/hash，保存视图元数据。
- [ ] Renderer 延迟启动、任务内复用、结束后 dispose；从实际 Vite httpServer 解析内部地址。
- [ ] 产出上涨、下跌、震荡、短历史四组固定 fixture 图片并人工查看可读性；检查没有指标、成交量、标记和未来 K 线。

**验证**：专用 renderer 单测/Playwright 集成测试 + `npx vite build`；图片字节和元数据检查。

**回滚点**：若 Playwright 或图像可读性失败，只移除 renderer 入口/依赖，尚未触达 Agent 与 UI。

## 4. Pi SDK 单品种真实视觉 Spike

- [ ] 实现专用 ResourceLoader、固定系统提示词和模型配置解析；显式记录 provider/model/prompt version。
- [ ] 创建 in-memory、工具白名单 session，确认没有 read/bash/edit/write、MCP、个人扩展和技能。
- [ ] 实现绑定 run/item 的 `get_kline_chart`：只接受 timeframe/bars；bars 是 1–500 的任意整数而非枚举，返回文本元数据 + PNG ImageContent。
- [ ] 实现 `save_market_analysis`：校验四周期、regime、viewId 所有权和 unknown 规则，写结构化 details 后 terminate。
- [ ] 实现事件采集、usage 记录、超时/取消/dispose，以及“未调用保存工具即失败”。
- [ ] 使用一个真实视觉模型跑 BTC 单品种：由模型自主选择至少两个非预设窗口取图，确认模型响应引用实际图形，保存工具成功结束。
- [ ] 保存原始 PNG、工具载荷、原始文本、实际模型与 usage；检查认证信息不落盘。

**验证**：`npx tsx tools/visual-analysis-smoke.ts`（仅显式配置视觉模型后运行）+ mock runner 单元测试。无真实凭据时此 gate 保持未通过，不以 mock 替代。

**回滚点/替代方案**：若 Pi 图片工具链不可用，保留 Renderer/Store，替换 `VisualAgentRunner` 为直接模型 API；任务/API/UI 契约保持稳定。

## 5. 持久化、运行服务与路由

- [ ] 新增 runs/items/views/events 表和文件目录；所有图片路径为受控相对路径，API 不暴露服务器绝对路径。
- [ ] 实现单 active run、顺序品种处理、单品种失败隔离、partial/failed/cancelled 汇总和完成结果保留。
- [ ] 执行每品种 6 视图/8 取图调用、300 秒、单任务 30 分钟等预算；重复视图复用但计工具调用。
- [ ] 实现创建/查询/取消/读图 API，校验输入、404/405/409/配置错误，防止路径穿越和重复创建。
- [ ] app-plugin 作为唯一 composition root，新增路由追加在现有注册之后；Vite/httpServer 关闭时释放后台资源。
- [ ] 路由测试不接触真实密钥、真实模型、真实交易所或生产 SQLite。

**验证**：新增 store/service/route 测试；运行 `npx vitest run tests/visual-analysis-*.test.ts tests/scan-routes.test.ts`。

**回滚点**：先禁用路由注册即可停止入口；新增表和图片惰性保留，不做破坏性删除。

## 6. 选品页入口与当前任务面板

- [ ] HeatScanResults 增加 N=5/10/20 和 AI 分析按钮，使用当前 filtered + sorted rows，而不是全池或仅展开行。
- [ ] App 只持有当前 runId；新增独立 VisualAnalysisPanel 与轮询 hook，卸载清理，终态停止轮询。
- [ ] 实现折叠、总进度、当前品种、取消、失败/不可用原因、品种卡片、四周期结果和证据。
- [ ] 图片弹层展示服务端原图及元数据；未观察周期只能为 unknown，不显示伪造 confidence。
- [ ] 遵守 workspace 顶层 grid 行约束与现有样式/可访问性模式；不遮挡热度工作清单。
- [ ] 首版不增加历史任务列表、独立路由或浏览器端模型密钥。

**验证**：新增 HeatScanResults/VisualAnalysisPanel 测试与 App 集成测试，覆盖点击创建、轮询、部分失败、取消、图片打开、重复点击和卸载清理。

## 7. 全量质量门与文档

- [ ] 更新 CONTEXT.md 的领域语言与使用边界；更新 server/api-plugin、market-data、frontend component/state 等实际受影响规范。
- [ ] 记录配置方法、支持模型要求、预算、数据存储位置、历史窗口无未来规则与已知限制。
- [ ] 确认没有将“单次原型输出”宣传为经过历史验证的准确率或交易优势。
- [ ] 运行聚焦测试后执行完整质量门：

```bash
npm test
npx tsc --noEmit
npx vite build
git diff --check
```

- [ ] 人工走查默认 5 + 基础资产的一次真实任务：当前锚点与一个单个历史锚点各至少抽查图片；验证取消、无数据、模型失败与图片复查。
- [ ] 审查依赖变更、生成图片体积、运行时长与模型费用；若默认成本过高，回到规划调整 N/预算，不静默缩减已请求分析。

## 完成定义

只有以下证据同时存在才可报告完成：

1. 选品页可创建、查看和取消单次任务；
2. 真实视觉模型通过工具收到 PNG，并能迭代取图后保存结构化结果；
3. 每张图可回溯到同源、同锚点、已完成的 K 线窗口；
4. 单品种失败/基础资产缺失/取消均明确可见；
5. 聚焦测试与适用质量门通过；完整测试与实施前基线相比无新增失败。真实 smoke 证据、任何仓库既有失败与本功能已知限制写入任务记录。
