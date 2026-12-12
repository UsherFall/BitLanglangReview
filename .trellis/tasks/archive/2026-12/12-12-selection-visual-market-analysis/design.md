# 技术设计：选品页视觉行情分析原型

## 1. 设计目标与核心决策

建设一条从选品页出发的单次分析链路：冻结当前热度筛选/排序结果，合并同源基础资产，由后端隔离的 Pi SDK Agent 自主请求多周期裸 K 图，保存结构化结论与全部输入证据。

核心决策：

1. **Pi SDK 只作为进程内 Agent 内核**，行情窗口、出图、持久化和任务状态均属于项目自己的模块。
2. **每个品种一个独立 Agent Session**，单次运行顺序处理品种；避免一个长会话混入多个品种，也让单品种失败、取消和成本控制可隔离。
3. **Playwright Chromium + 专用 Lightweight Charts 渲染页**，不操作用户当前图表，不让渲染页自行补数据。
4. **先取“分析时点已完成”的 K 线，再交给渲染页**；复用现有 CandleSource，但不原样复用复盘窗口语义。
5. **结构化结束工具是唯一成功出口**；模型自由文本只作原始记录，不作为前端需要解析的 JSON。
6. **首版单任务、轮询进度、历史仅落库**；不引入分布式队列、SSE、历史任务浏览器或自动交易。

## 2. 模块边界

| 模块 | 责任 | 明确不负责 |
| --- | --- | --- |
| `src/domain/visual-analysis.ts` | 状态、周期、自主窗口安全边界、运行/结果/视图类型；纯观察池合并与校验 | IO、React、Pi、SQLite |
| `src/server/visual-analysis-config.ts` | 同源基础资产映射、预算、模型配置读取与校验 | 猜测合约、跨源 fallback |
| `src/server/visual-candle-window.ts` | 从指定 CandleSource 向前分页，过滤锚点未完成 K 线，返回连续历史窗口 | 修改现有扫描窗口算法 |
| `visual-analysis-chart.html` + `src/visual-analysis-chart/main.tsx` | 固定协议渲染纯裸 K，并导出带身份栏的 PNG | 取数、画线、交易标记、用户导航 |
| `src/server/visual-chart-renderer.ts` | Playwright 生命周期、调用专用页、PNG 校验与 hash | 决定行情状态 |
| `src/server/pi-visual-agent.ts` | Pi 隔离会话、两个业务工具、事件和模型使用记录 | 任务队列、直接写前端状态 |
| `src/server/visual-analysis-store.ts` | SQLite 运行/品种/视图/事件持久化；图片相对路径解析 | Agent 决策 |
| `src/server/visual-analysis-service.ts` | 单任务调度、预算、取消、部分失败、组合前端快照 | Pi 内部实现 |
| `src/server/visual-analysis-routes.ts` | 请求校验、创建/查询/取消/读图 API | 业务算法 |
| `VisualAnalysisPanel.tsx` | 当前任务折叠面板、进度、品种卡片、图片弹层 | 历史任务管理 |
| `HeatScanResults.tsx` / `App.tsx` | 当前筛选排序的前 N 选择；App 持有当前 runId | 后端 Agent 细节 |

`app-plugin.ts` 仍是 composition root：构造 Store、Renderer、Pi Runner 和 Run Service，并注入路由。新增注册放在现有路由之后，保持已有 Connect 前缀注册顺序不变。

## 3. 选品上下文与观察池

### 3.1 热度结果必须携带准确上下文

当前热度响应没有供后续任务使用的结构化 source/anchor，只有 UI label。为 `/api/scan?method=heat` 增加向后兼容的响应字段：

```ts
type HeatScanPayload = MarketHeatResult & {
  source: MarketDataSource;
  anchor: number; // 服务端本次实际使用的 epoch ms
};
```

只扩展选品热度响应；交易复盘 `/api/market-heat` 不改语义。`CoinScanPanel` 将该上下文传入 App 的 `ScanResult`，不再靠 `anchorLabel` 反推时间。

### 3.2 创建任务输入

```ts
type CreateVisualAnalysisRunInput = {
  source: 'binance' | 'okx' | 'bitget';
  anchor: number;
  heatLimit: 5 | 10 | 20;
  heatRows: HeatRow[]; // 当前筛选 + 当前排序后的前 N 个，冻结完整快照供审计
};
```

路由校验 source、有限正数且不大于当前时间的 anchor、heatLimit、最多 N 行及合法 instrument。允许热度筛选结果为空，此时任务仍可只分析基础资产。完整热度指标可保存在运行快照，但**不作为模型判断依据**，避免活跃度分数替代视觉证据。

### 3.3 基础资产目录

首版同源映射以公开接口核查为初值：

```text
binance: BTCUSDT / XAUUSDT / 纳指无确认映射
bitget:  BTCUSDT / XAUUSDT / NDX100USDT
okx:     BTC-USDT-SWAP / XAU-USDT-SWAP / US100-USDT-SWAP
```

配置表达逻辑资产 `bitcoin | gold | nasdaq`，而非把纳指名称当成所有来源通用 symbol。运行时仍通过实际 K 线读取验证可用性；无映射或无数据的基础资产生成 `unavailable` 项，不进入 Agent，也不影响其他品种。

同一 source 内用 canonical instrument 去重，保留 `origins: Array<'heat'|'baseline'>`。跨源 canonical 合并不属于首版。

## 4. 无未来的 Candle Window Reader

### 4.1 输入/输出

```ts
type VisualCandleWindowRequest = {
  source: MarketDataSource;
  instrument: string; // 该 source 的原生名
  timeframe: '1D' | '4H' | '1H' | '15m';
  bars: number; // Agent 自主选择；1–500 的整数安全边界
  anchor: number;
};

type VisualCandleWindow = {
  candles: Candlestick[];
  requestedBars: number;
  actualBars: number;
  firstTimestamp: number;
  lastTimestamp: number;
  warning?: 'insufficient_history';
};
```

### 4.2 完成时点过滤

每根候选 K 线必须同时满足：

```text
candle.timestamp < anchor
candle.timestamp + timeframeMs(timeframe) <= anchor
```

这四档均为固定长度，不使用 `1M` 的近似月长。实时锚点也执行同一过滤，形成交易所闭市判断之外的第二道防线。

不能用 `slice(0, -1)`，因为历史锚点与实时锚点的最后一根位置不同；也不能直接使用现有复盘 `/api/candles` 的“包含锚点所在 K 线”语义。

### 4.3 分页与连续性

- Reader 以不大于 90 根的页向过去读取，按 timestamp 去重、升序合并，直到满足过滤后的目标根数或交易所无更早数据。
- Bitget 可复用已验证的 `allowPaging`；OKX/Binance 由 Reader 组织多次 `earlier` 调用，避免假设 OKX 单请求能返回任意长窗口。
- 每页游标必须严格向过去推进；空页、游标不推进或近期数据洞不得用未来数据补齐。
- 历史不足时返回真实 `actualBars` 和 warning；无有效 K 线或近期窗口不连续则该次取图失败，模型可据此输出 unknown，系统不得把失败当作震荡。
- 不套用选品粗筛的 session-only 过滤；图表展示该合约在选定来源上的实际打印序列。

该 Reader 是新增调用边界，不改变 Coin Scan 的 `allowPaging` 默认值、候选集或阈值。

## 5. 固定裸 K 渲染协议

### 5.1 输入

后端把已过滤的 Candlestick 快照写入一次性 render ticket；专用页通过内部 API 读取该 ticket。渲染页不得接收任意 source 后自行取数，也不得访问画线、交易或 Free Replay API。

初始渲染协议：

- 周期：1D / 4H / 1H / 15m；窗口由 Agent 自主给出任意整数，不设固定档位，只在工具边界接受 1–500 根作为资源安全限制。
- 固定画布尺寸（实现常量，建议图表约 1200×680，加固定身份栏）；固定背景、红绿蜡烛、网格、坐标轴。
- 对数价格刻度 + 当前可见窗口自动缩放；所有价格必须为有限正数，否则取图明确失败。
- 仅 CandlestickSeries；无成交量、技术指标、primitives、SVG drawings、crosshair。
- `series.setData()` 后设置恰好覆盖实际 K 线的 logical range，等待字体与渲染帧完成，再调用 `takeScreenshot(false, false)`。
- 将返回的 Chart Canvas 绘制到新的导出 Canvas，并在身份栏写入 source、instrument、timeframe、requested/actual bars、最后完整 K 线时间、analysis anchor。

### 5.2 输出与缓存

```ts
type RenderedVisualChart = {
  png: Buffer;
  sha256: string;
  width: number;
  height: number;
  rendererVersion: string;
  metadata: VisualChartMetadata;
};
```

校验 PNG 签名、非空内容和尺寸。图片保存为 `data/visual-analysis/<runId>/<viewId>.png`，数据库只存相对路径；相同 run/item/timeframe/bars/anchor 的重复请求返回同一视图，避免重复出图，但仍记录工具调用。

Playwright 浏览器延迟启动、任务内复用，运行结束/服务关闭时释放；页面失败需要转为该品种的可读错误。实际 Vite 地址从监听中的 httpServer 解析，不硬编码 5173。

## 6. Pi Agent 合约

### 6.1 会话隔离

每个品种创建独立 in-memory session：

- 专用 ResourceLoader：无用户/项目扩展、技能、prompt、AGENTS 发现，系统提示词仅为视觉行情分析。
- `tools` 仅允许 `get_kline_chart`、`save_market_analysis`；不开放 read/bash/edit/write、MCP 或 codemode。
- 固定 prompt version；记录 provider/model/thinking level。
- ModelRuntime 默认读取本机 Pi 的认证/模型注册，可用环境变量显式指定 provider/model 和运行时 key。缺少模型、认证或 image input 能力时在创建运行前返回配置错误。
- `finally` 中 dispose；取消/超时通过 session abort 与服务 token 共同阻止后续写入。

模型输入只包含逻辑资产、原生 instrument、source、analysis anchor、可用周期和自主窗口安全边界；不包含未来收益、人工标签、交易标记、画线或其他品种结论。

### 6.2 工具一：取图

```ts
get_kline_chart({
  timeframe: '1D' | '4H' | '1H' | '15m',
  bars: number // 任意整数 1–500；不是预设枚举
})
```

instrument/source/anchor 由会话闭包绑定，模型不能越权改为其他品种或来源。

成功时 `content` 同时返回：

1. `viewId`、实际根数、首末时间、warning 等文本元数据；
2. `{ type: 'image', data: base64Png, mimeType: 'image/png' }`。

图片先持久化再返回。取图失败返回 `isError` 与原因，不生成空白假图。

### 6.3 工具二：结构化保存

```ts
save_market_analysis({
  summary: string,
  timeframeResults: [{
    timeframe: '1D' | '4H' | '1H' | '15m',
    regime: 'up' | 'down' | 'range' | 'unknown',
    evidence: string,
    viewIds: string[]
  }]
})
```

- 四个周期都必须出现；未实际观察的周期只能输出 unknown，并在 evidence 说明未观察/信息不足。
- `viewIds` 必须属于当前品种已经返回的视图；服务端验证引用，实际 `viewsUsed` 由工具轨迹派生，不信任模型自行罗列。
- 首版不输出未经校准的数值 confidence。
- 保存成功后返回 `terminate: true`。Agent 未调用保存工具而结束，品种标为 failed，保留原始文本和轨迹。

### 6.4 初始预算与超时

首版配置常量：

- 每品种最多 6 个有效视图、8 次取图工具调用；重复视图仍计工具调用，防止循环。
- 每品种 300 秒；单任务 30 分钟；顺序执行，单进程最多一个 active run。
- 单任务有效视图硬上限为 `6 × 可分析品种数`，且品种数不超过 20 个热度项 + 3 个基础项。
- 达到取图上限后工具明确要求立即保存；继续无效调用、超时或取消时按部分失败处理。
- 记录 SDK 提供的 token/cost usage；首版以品种数、视图数、工具数与超时作为可预防的预算闸，不宣称无法提前精确保证的美元硬上限。

## 7. 运行状态、持久化与 API

### 7.1 状态

```text
Run:    queued | running | completed | partial | failed | cancelled
Item:   pending | running | completed | failed | unavailable | cancelled
```

- unavailable 基础资产不进入 Agent；单品种失败不中止其他品种。
- 有可用结论同时存在失败/不可用/取消项时，Run 为 partial；所有项均无结论时为 failed，用户取消为 cancelled。
- 完成项在部分失败或取消后仍可读。

### 7.2 SQLite 与文件

新增独立表，不修改既有业务表：

- `visual_analysis_runs`：source、anchor、heatLimit、冻结观察池、状态、模型/prompt/renderer 版本、usage、时间戳和错误。
- `visual_analysis_items`：逻辑资产、原生 instrument、origins、状态、结构化结果、原始文本、错误和时间戳。
- `visual_analysis_views`：窗口元数据、图片相对路径、hash、尺寸、首末 K 线时间。
- `visual_analysis_events`：有序工具/运行事件与可公开错误；不保存密钥或认证配置。

### 7.3 API

| API | 行为 |
| --- | --- |
| `POST /api/visual-analysis/runs` | 校验并冻结观察池，创建后台运行，202 返回 runId；已有 active run → 409；配置非法 → 400 |
| `GET /api/visual-analysis/run?id=...` | 返回当前 run、items、views 和进度，不返回 base64/密钥 |
| `POST /api/visual-analysis/cancel` | 按 runId 停止当前 session、取消未开始项，保留完成项 |
| `GET /api/visual-analysis/image?id=...` | 按 viewId 读取数据库登记图片，校验路径仍在专用目录内，返回 image/png |

未知 ID 返回 404；不支持方法返回 405。后台异常先持久化再更新快照，不能只在控制台打印。

## 8. 前端交互与状态

- `HeatScanResults` 已拥有当前 sort/filter；新增 N=5/10/20 和「AI 行情分析」，直接从 `filteredRows.slice(0, N)` 生成请求，showAllRows 不参与选择。
- App 只持有当前 `runId` 和入口状态；运行服务与 Pi 细节不进入 App。
- `VisualAnalysisPanel` 作为选品页内嵌可折叠区域；运行中 1 秒轮询，终态停止，组件卸载清理 timer。
- 面板展示总进度、当前 instrument、失败/不可用项和取消按钮；品种卡片展开后展示四周期状态与 evidence。
- 视图按钮打开图片弹层，展示原始 PNG 和窗口元数据；不在结果中创造未观察周期的方向。
- 首版刷新后不恢复任务浏览界面，也没有历史列表；后端记录不删除。运行中单任务约束由服务端强制，而不是只靠按钮 disabled。
- 新面板遵守现有 workspace 顶层 grid 约束，不新增一个会抢占 `1fr` 行的 Fragment 根节点。

## 9. 兼容性、安全与回滚

- 热度响应只增加 source/anchor；现有温度算法、排序和展示不变。
- 现有 OtherCoinChart / TradeChart / FreeReplayChart 不接入后台 Agent，也不改变视口。
- 新增依赖固定到已核查的 Pi 1.9.0，并引入 Playwright/TypeBox；实现开始先验证 Windows + Node 26 安装与最小导入。
- 开发与验证使用独立 worktree/分支、独立端口和该 worktree 自己的数据目录；不重启、不热更新、不写库到用户当前复盘环境。任务元数据在主工作区激活后同步到开发工作区。
- 密钥只从服务端 ModelRuntime 读取；日志、事件、API 和 SQLite 不保存 auth 内容。
- 路由只暴露白名单业务操作；Agent 不获得 shell 或文件工具。图片读取通过 viewId，拒绝路径穿越。
- 每个主要阶段均可独立回滚：先移除 UI 入口，再移除路由注册和后台服务；新增表与图片保持惰性，不迁移或删除旧数据。
- 若 Pi 真实视觉 spike 失败，保留独立 Candle Reader/Renderer，Agent Runner 可替换为直接模型 API；UI 与任务契约不变。
