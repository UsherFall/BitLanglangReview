# 自由画笔抖动复现与开源方案对照

## 结论

当前问题包含两个不同层次，不能混为“手画线天然会抖”：

1. **坐标量化缺陷（必须修复）**：本项目用 lightweight-charts 的 `coordinateToTime(x)` 采样画笔。该 API 返回的是坐标处的整根 bar 时间，而非连续时间；再把时间换回屏幕 x 时，同一 bar 内的不同 x 会塌陷到同一个 bar 中心，形成“先竖走、再横跳”的人为阶梯。
2. **原始折线没有笔迹平滑（产品手感选择）**：当前 `<polyline>` 逐点直连。即使修复坐标量化，真实鼠标/手写笔的细小采样噪声仍会保留。开源方案并不都做强平滑：KLineCharts 保真折线；Excalidraw 使用 perfect-freehand 做 streamline 与轮廓平滑。

建议先以连续坐标转换修复第一层，再决定是否叠加轻度笔迹平滑。不能只加贝塞尔曲线来掩盖第一层，否则输入数据已经失真，平滑后仍是错误轨迹。

## 本项目真实浏览器复现

2026-11-30 使用本地 Vite + Playwright Chromium，所有 API 用确定性的 301 根 5m Candlestick  fixture，页面运行真实 `lightweight-charts@5.2.0` 和真实 React/SVG 画线代码。

- 输入：从左下到右上方向的一条规则斜线，每次 x 增加 2px、y 增加 1.2px，共 61 个指针点，没有故意乱画。
- 结果：POST 保存 61 点，但只有 **39 个不同 time**。
- 前两个输入点的屏幕 x 本应相差 2px，保存后重投影的 x 都为 `221.3388671875`，只有 y 从 130 变为 131.2。
- 后续多组点同样共享 x，随后一起跳到 `224.4485`、`227.5581` 等 bar 中心。
- 复现截图：本机临时文件 `C:/Users/Fuzz/AppData/Local/Temp/bl-review-brush-before.png`；复现脚本：同目录 `repro-brush-jitter.cjs`。它们是诊断临时产物，不进入提交。

### 代码证据

- `src/ui/chart-drawing.tsx` 的 `pointFromClient` 用 `chart.timeScale().coordinateToTime(x)` 采样；brush 传 `snap=null` 只绕过磁吸，并未绕过 bar 量化。
- `DrawingShape` 对 brush 调 `coordinateForTime` / `timeToCoordinate` 重投影，再输出 `<polyline>`。
- 本地 `node_modules/lightweight-charts/dist/lightweight-charts.development.mjs:12938-12945`：`coordinateToTime` 先取得 `_internal_coordinateToIndex(x)`，返回该索引的 `originalTime`。
- 同文件 `6154-6161`：`_internal_coordinateToIndex` 使用 `Math.ceil(_coordinateToFloatIndex(x))`，证明它不是连续时间转换器。
- 官方 API 说明也称返回“位于该坐标的 bar 的时间”：<https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ITimeScaleApi#coordinatetotime>。
- `tests/app-drawings.test.tsx` 将 `coordinateToTime` mock 为 `1716256800 + x`（1px=1s），并把 `timeToCoordinate` 做成它的连续逆映射；这与真实库行为不一致，导致现有“同一 Candlestick 内 x 不同”的测试给出虚假安全感。

## 开源对照一：KLineCharts v10.1.1（K 线场景，最相近）

源码快照：`klinecharts/KLineChart` commit `4a67cb9c0ac5395b0f0c65197ba5c1230b09cda0`（2026-11-17，v10.1.1）。

### 坐标采样与恢复

- brush 声明 `drawingMode: 'continuous'`：<https://github.com/klinecharts/KLineChart/blob/4a67cb9c0ac5395b0f0c65197ba5c1230b09cda0/src/extension/overlay/brush.ts>。
- `OverlayView._coordinateToPoint` 对 continuous overlay 使用 `coordinateToFloatIndex` 和 `floatIndexToTimestamp`，注释明确是“sub-bar positioning”；普通 step overlay 才吸附整根 K 线：<https://github.com/klinecharts/KLineChart/blob/4a67cb9c0ac5395b0f0c65197ba5c1230b09cda0/src/view/OverlayView.ts#L387-L407>。
- 渲染时 continuous overlay 通过 `timestampToFloatIndex` 恢复浮点索引，再转坐标：<https://github.com/klinecharts/KLineChart/blob/4a67cb9c0ac5395b0f0c65197ba5c1230b09cda0/src/view/OverlayView.ts#L496-L520>。
- `Store.floatIndexToTimestamp` 在相邻 bar 时间之间线性插值，并支持两端外推；`timestampToFloatIndex` 做反向插值：<https://github.com/klinecharts/KLineChart/blob/4a67cb9c0ac5395b0f0c65197ba5c1230b09cda0/src/Store.ts#L1099-L1215>。

这与本项目所需语义高度一致：仍以时间/价格为持久化锚点，但保留 bar 内精度。

### 渲染并不做强平滑

KLineCharts brush 的 `createPointFigures` 返回普通 `line`，并明确 `styles: { smooth: false, lineCap: 'round', lineJoin: 'round' }`。因此它主要保证轨迹保真，不会替用户抹掉所有手部微抖。不能据此认为“开源 K 线画笔都有 Excalidraw 式平滑”。

## 开源对照二：Excalidraw + perfect-freehand（通用白板）

### Excalidraw 实际集成

源码快照：`excalidraw/excalidraw` commit `a0d99e7191a5a0c6c08268c7a3742a36bb5c0fe6`（2026-11-28）。

- pointermove 保存连续场景坐标点；完全相同的最后一点被丢弃，见 `packages/excalidraw/components/App.tsx:9358-9376`：<https://github.com/excalidraw/excalidraw/blob/a0d99e7191a5a0c6c08268c7a3742a36bb5c0fe6/packages/excalidraw/components/App.tsx#L9358-L9376>。
- 渲染使用 `perfect-freehand` 的 `getStroke` / `getStrokePoints`，并传入 `smoothing: 0.5`、可配置 `streamline`、`last: true`；普通 freedraw 默认 streamline 为 0.5，精确模式为 0.2：<https://github.com/excalidraw/excalidraw/blob/a0d99e7191a5a0c6c08268c7a3742a36bb5c0fe6/packages/element/src/shape.ts#L1266-L1323> 与 <https://github.com/excalidraw/excalidraw/blob/a0d99e7191a5a0c6c08268c7a3742a36bb5c0fe6/packages/common/src/constants.ts#L630-L631>。
- 最后再将轮廓点组成二次曲线 SVG path，而非原始中心点 polyline。

### perfect-freehand 的去抖机制

源码快照：`steveruizok/perfect-freehand` main commit `176e00f2399f4969e1b0965c5921d96a3e50ce9f`。

- 输入是原始 `[x,y,pressure]`，不涉及 K 线时间量化。
- `getStrokePoints` 默认 `streamline=0.5`，在上一已调整点和当前输入点之间插值；完成笔画的最后一个点保留真实输入位置。起点附近会等到累计长度达到笔宽，以避开初始噪声：<https://github.com/steveruizok/perfect-freehand/blob/176e00f2399f4969e1b0965c5921d96a3e50ce9f/packages/perfect-freehand/src/getStrokePoints.ts>。
- `getStrokeOutlinePoints` 默认 `smoothing=0.5`，按最小距离跳过密集轮廓点，并忽略末端 3px 噪声，另外处理尖角、起止 cap 和可变宽度：<https://github.com/steveruizok/perfect-freehand/blob/176e00f2399f4969e1b0965c5921d96a3e50ce9f/packages/perfect-freehand/src/getStrokeOutlinePoints.ts> 与 <https://github.com/steveruizok/perfect-freehand/blob/176e00f2399f4969e1b0965c5921d96a3e50ce9f/packages/perfect-freehand/src/constants.ts>。

代价是一定滞后与裁弯；越强越可能偏离用户有意的急转。perfect-freehand 输出的是有宽度的闭合轮廓，而本项目目前只需固定宽度细线，直接整套引入会比问题本身更重。

## 对本项目的设计约束

- 必须保留 `ChartPoint { time, price }` 的持久化和跨周期语义，不能只存一次性屏幕像素。
- 连续时间与屏幕 x 的转换必须互逆到可接受精度；相邻 Candlestick 时间可能不等长，加载窗口外还有外推，不能简单假设所有图表永远 `1px = 固定秒数`。
- 水平线/射线继续使用整数 bar 与磁吸；只有 brush 使用连续时间路径。
- 若选择轻度平滑，优先固定宽度的中心线方案（轻量 streamline 或二次曲线），避免引入压感、可变宽度和轮廓填充。
- 测试 mock 必须改成真实 bar 量化语义，另加连续 brush 专用转换测试；现有连续 mock 不能继续作为真实保障。
