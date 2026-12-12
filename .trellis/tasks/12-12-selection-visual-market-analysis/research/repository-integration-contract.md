# 仓库接入契约摘要

本文件是任务相关的精简索引，不替代权威规范。修改对应模块前仍按需阅读完整文件的相关章节。

## 热度与选品 UI

权威来源：`.trellis/spec/frontend/component-guidelines.md`、`.trellis/spec/server/coin-scan.md`。

- `HeatScanResults.tsx` 内部拥有 `activity/volume/range/absoluteChange` 排序与 `all/accelerating/cooling/insufficient` 筛选；默认只展示 20 行，但完整 `activityCandidates` 仍在结果中。
- AI 任务必须取当前 `filteredRows` 的前 N，不取服务端原始顺序、不取 showAll 状态、不重跑一套筛选算法。
- `/api/scan?method=heat` 只允许 crypto scope；当前 route 用请求 source 选择对应 MarketHeatService，anchor 默认 Date.now。新增 source/anchor 响应字段不得改变计算。
- 活跃度只分配注意力，不是方向、收敛或入场结论；不得把该分数写入模型视觉证据。
- 选品页 workspace 是 grid；新结果组件顶层节点数量不能无意抢占 `1fr` 行。新面板内嵌且可折叠，不遮挡热度工作清单。

## 路由与组合根

权威来源：`.trellis/spec/server/api-plugin.md`。

- `src/server/app-plugin.ts` 是唯一 Vite composition root；业务 handler 在独立 route 模块，service/store/adapter 显式注入。
- 既有注册顺序是 HTTP 契约，尤其 `/api/scan/config` 必须在 `/api/scan` 前。新增 `/api/visual-analysis` 注册追加在现有注册之后，不重排旧路由。
- 用 `new URL(req.url ?? '', 'http://local')` 在边界解析/校验参数；JSON 响应复用 `send`。不支持方法 405，非法输入 400，市场失败沿用可读错误。
- route 测试使用结构 fake server/request/response，不启动 Vite、不读真实 workbook/SQLite、不触网、不读真实密钥。

## 行情来源与 K 线

权威来源：`.trellis/spec/server/market-data.md`。

- source 为 `binance | okx | bitget`；CandleRequest.instrument 必须是所选来源原生名。不能跨源借用价格、混合缓存或猜测 symbol 映射。
- Binance 日 K 为 UTC grid；OKX/Bitget 为 Shanghai grid。此任务的四个固定长度周期使用 domain `timeframeMs`，不要复制时间表。
- 三个来源都过滤实时 forming bar，但复盘 `earlier` 会包含历史锚点所在 K 线。视觉分析必须另做 `open + timeframeMs <= anchor` 过滤，详见 `chart-export-and-candle-window.md`。
- Bitget 1D 单页约 90 根且已有 opt-in allowPaging；OKX 没有通用长窗口分页；新 Reader 自己组织向前分页，不改变 Coin Scan 的 allowPaging 默认值。
- `/api/candles?source=binance` 是个人复盘的 Binance→OKX candidate chain，不能用于要求严格同源的视觉分析。视觉 Reader 直接使用 app-plugin 注入的对应 CandleSource。
- 缓存不是权威历史；缺数据、数据洞、限频和失败必须可见，不能用另一来源或未来数据补齐。

## 图表边界

- `OtherCoinChart` 和 App 内的复盘图有交互、按需加载、画线/标记等复杂状态；不要把后台渲染职责塞进这些组件。
- 新专用渲染页只接收已过滤的 Candlestick 快照；复用 domain Candlestick、既有时间/价格格式 helper，纯裸 K，无画线/交易/primitives。
- Lightweight Charts 时间为秒，domain/server Candlestick 时间为毫秒；转换只在明确边界进行。

## 持久化与安全

权威来源：`.trellis/spec/server/persistence-and-imports.md`。

- 新 Store 使用 `data/review.sqlite`、WAL 和独立表；Source Workbook 永不修改。
- 图片在 `data/visual-analysis/`，数据库保存相对路径；读图按 viewId 并限制在专用目录，不能接收任意文件路径。
- 不保存/返回 Pi 密钥、auth.json 内容或前端模型 key；审计事件只存公开安全的参数与错误。

## 测试与既有风险

权威来源：`.trellis/spec/frontend/quality-guidelines.md`。

- 使用 Vitest；纯观察池、时间窗口和结果归约优先做无 React/Vite/SQLite/network 的单测。
- 现有 `.test.tsx` jest-dom 全局注册有已知配置缺口。实施开始记录基线；新测试避免依赖未注册 matcher，不在本任务顺带修测试框架。
- jsdom 不模拟 CSS pointer-events/真实 Canvas/浏览器布局；裸 K 图像必须用 Playwright 真实浏览器与人工看图补证。
- 真实 Pi 视觉 smoke 必须单独留证，mock runner 不能证明模型实际看到了图片。
