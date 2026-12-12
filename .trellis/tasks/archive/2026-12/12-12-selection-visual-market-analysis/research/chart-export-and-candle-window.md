# K 线导出与历史窗口核查

## 现有图表能力

- 项目使用 `lightweight-charts`；当前 lock 版本 5.2.0。
- `IChartApi.takeScreenshot(addTopLayer?, includeCrosshair?)` 返回 `HTMLCanvasElement`，可调用 `toBlob()` / `toDataURL()`。
- 默认不包含 top layer/primitives；`addTopLayer=true` 才会包含它们。首版不传 true，避免交易标记等进入图像。
- 项目的画线是独立 SVG overlay，不属于 Lightweight Charts Canvas；即使截图也不会自动包含。
- 选品页 `OtherCoinChart` 是交互式、按需翻页、带画线能力的面板，不应直接改造成后台渲染器。首版新增专用、固定规格的裸 K 渲染入口，复用时间/价格格式与 Candlestick 类型，但不复用其导航和画线状态。

## 为什么需要独立的无头渲染器

`takeScreenshot()` 必须在浏览器 DOM/Canvas 中执行；Pi SDK Agent 在 Node.js 后端运行，不能访问用户当前页面的 `chartApiRef`。模型又会动态请求不同窗口，所以不能只靠用户点击时先导出一张固定图。

采用 Playwright Chromium + 专用渲染页：后端提供已经过滤好的 Candlestick 快照，页面只负责固定样式绘制与 Canvas 导出。渲染页不得自行选择来源、补未来数据或加载交易/画线状态。

## 历史锚点的未来数据风险

现有复盘 `earlier` 语义会包含锚点所在 K 线。这对“查看一笔过去交易的完整 K 线”合理，但对“站在历史锚点做分析”可能泄露未来：锚点 10:05 位于 10:00–10:15 的 15m K 线内时，该 K 线最终的 high/low/close 包含 10:05 之后的数据。

本任务只支持固定长度周期 `15m / 1H / 4H / 1D`，可在视觉分析读取层统一执行：

```text
open < analysisAnchor
open + timeframeMs(timeframe) <= analysisAnchor
```

只有两条同时满足的 K 线才可入图。对当前锚点也重复执行该过滤，作为交易所闭市过滤之外的第二道防线。不允许沿用 `slice(0, -1)` 之类的位置猜测。

该过滤只决定“在分析时点是否完整”，不套用手机扫描的 session-only 过滤器；视觉图保留该合约在来源上实际打印的交易时段，避免把选品粗筛口径误变成图表口径。

## 长窗口与分页

- Bitget 已有 `allowPaging`，且 1D 单请求最多约 90 行。
- OKX `CandlestickService` 当前没有通用 `allowPaging` 实现；直接请求 240 根不能假定会返回完整窗口。
- Binance 可覆盖常见窗口，但仍应走同一窗口读取边界和分页抽象，不能依赖单一来源的上限。
- 设计独立的视觉分析 Candle Window Reader，以 90 根左右为页向前读取、按 timestamp 合并，直到满足请求或交易所无更早数据；Bitget 使用其已验证分页能力，OKX/Binance 由 Reader 组织多次 `earlier` 调用。
- 不改变现有 Coin Scan 的窗口与分页默认值。缺历史时返回实际根数与 warning；存在近期数据洞或游标不前进时明确失败/降级，不能拼入未来数据凑数。

## 固定图像协议建议

- 首版不设固定根数档位：Agent 可自主选择任意整数根数，工具仅执行 1–500 的资源安全边界。实现和测试必须覆盖非预设值，不能把该能力重新收窄成枚举。
- 固定输出尺寸、裸 K 颜色、网格、时间/价格轴、对数价格刻度与可见窗口自动缩放；具体像素值在实现时固定并写入视图元数据。
- 只画 CandlestickSeries，不画 Volume、MA、MACD、RSI、 primitives、SVG drawings 或 crosshair。
- `takeScreenshot()` 后，在新的导出 Canvas 上组合固定标题栏与图表，标题包含 source、instrument、timeframe、requested/actual bars、last closed timestamp 和 analysis anchor。不能用页外 DOM 标题代替，因为它不会进入 Chart Canvas。
- 保存 PNG、SHA-256、宽高、首末 K 线时间、实际根数和渲染配置版本，以便复查与缓存。
