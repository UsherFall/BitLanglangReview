# 自由画笔连续坐标与轻度平滑设计

## 1. 架构决策

保留现有 `lightweight-charts + useChartDrawings + SVG overlay + /api/drawings` 架构，不更换图表库，不引入完整白板。

本问题拆成两个独立机制：

1. **连续时间采样**：修复 brush 的 x → time → x 往返失真，参考 KLineCharts 的亚 bar 精度思想，但按 lightweight-charts 的公开能力自行适配。
2. **轻度中心线平滑**：引入 `perfect-freehand@^1.2.3`，只使用其命名导出 `getStrokePoints`；不使用默认 `getStroke` 的闭合填充轮廓、压感或可变宽度。最终仍是现有颜色/线宽的固定细线。

原始 ChartPoint 是持久化事实；平滑只发生在当前视口的屏幕坐标上，永不回写平滑点覆盖原始轨迹。

## 2. 文件边界

| 文件 | 改动 |
| --- | --- |
| `src/ui/chart-brush.ts`（新增） | brush 连续 x→time 转换、屏幕点 streamline 与 SVG path 生成；定义所需 chart/timeframe/candles context 类型。 |
| `src/ui/chart-drawing.tsx` | brush 创建和整体拖动接入连续时间；brush 草稿/已保存统一使用 path；其余工具保持原路径。 |
| `src/domain/drawing.ts` | 只澄清 brush 时间可为插值得到的非整数秒，原始点与显示平滑分离；类型字段不变。 |
| `tests/chart-brush.test.ts`（新增） | 连续坐标、不等间隔、边界外推、往返以及路径边界/保真测试。 |
| `tests/app-drawings.test.tsx` | 将 brush 用例升级为真实 bar 量化场景；适配 path，并验证原始 POST、草稿/保存一致和整笔拖动。 |
| `package.json` / `package-lock.json` | 新增 perfect-freehand 依赖。 |
| `.trellis/spec/frontend/*` | 完成后记录 brush 连续坐标与显示平滑契约。 |

现有 `coordinateForTime` 继续负责 time→x。新 helper 是它的 brush 反向适配，两者由往返测试锁定，避免各写一套无人校验的坐标公式。

## 3. 连续时间转换

### 3.1 不能使用的 API

- `coordinateToTime(x)` 会通过 `Math.ceil` 取得整数 K 线索引，返回整根 bar 的 `originalTime`。
- 当前 v5.2.0 的公开 `coordinateToLogical(x)` 也调用同一 `_internal_coordinateToIndex`，不是浮点逻辑坐标。
- 不使用 lightweight-charts 的 `_internal_*` 私有方法，避免升级即坏。

### 3.2 新转换：`timeForBrushCoordinate`

输入为 overlay 内 x 和 `{ chart, timeframe, candles }`，输出秒级 number 或 null。

1. 将 candles 按 timestamp 排序，转换为 `(timeSeconds, x)` 锚点；x 通过 `timeScale.timeToCoordinate(candleTime)` 取得，因此使用真实加载数据的坐标，而非假设每秒固定像素。
2. **两个已加载 Candlesticks 之间**：二分找到 x 所在相邻锚点，按 `(x-leftX)/(rightX-leftX)` 在 `leftTime/rightTime` 间线性插值。普通相邻 bar 与中间数据空洞都遵循实际坐标差。
3. **加载窗口左侧/右侧**：沿用 `coordinateForTime` 的网格外推语义，以边界 Candlestick 为锚，`deltaTime = (deltaX / barSpacing) × timeframeMs(timeframe)/1000`。没有 barSpacing 或有效锚点时返回 null。
4. 精确命中锚点时返回该 Candlestick 的原始秒；其余情况可返回小数秒，不能取整。
5. 空 candles、非有限数值、零坐标差等不可计算情况返回 null，不制造 NaN 点。

### 3.3 与现有渲染互逆

`coordinateForTime` 当前对 target 使用 `Math.floor(time)`，需要改为保留小数秒；整数旧点行为不变。

- 新点先尝试现有直接 `timeToCoordinate`；非索引时间自然进入已有的相邻 Candlestick 插值或边界外推。
- 往返测试要求 `coordinateForTime(timeForBrushCoordinate(x)) ≈ x`。
- 水平线、射线、segment 仍调用旧 `coordinateToTime` 和磁吸逻辑；连续转换只用于 brush 创建及 brush body drag。

### 3.4 事件接入

`pointFromClient` 增加可选的 brush 连续时间 context：有 context 时调用新转换，否则保持旧 API。现有导出签名通过可选参数保持兼容。

- pointerdown/move/up 创建 brush 时传入 `{ chart, timeframe, candles: readCandles(options.candles) }`。
- `handleDrawingPointerDown` / drag move / drag up 仅对 `drawing.kind === 'brush'` 传入连续 context，使整体拖动的 timeDelta 连续。
- `moveDrawing` 不变，所有点仍共享相同 time/price delta。
- snap 继续传 null；Free Replay 使用几何 candles，不读取未揭示的 snapCandles。

## 4. 轻度平滑与 SVG 渲染

### 4.1 计算顺序

```text
原始 ChartPoint[]
  → coordinateForTime + priceToCoordinate
  → 当前视口 ScreenPoint[]
  → perfect-freehand getStrokePoints({ size: 1, streamline: 0.25, last: true })
  → 二次曲线 midpoint path
  → 固定 strokeWidth 的 <path fill="none">
```

`streamline: 0.25` 是轻度默认值，接近 Excalidraw 精确模式 0.2、低于其常规 0.5。`size: 1` 限制起点噪声等待距离；`last: true` 保留真实终点。草稿与已保存形态都使用同一配置，避免 pointerup 时突然换形。

### 4.2 Path 规则

- 0 点返回空字符串；1 点只返回 `M`；2 个原始点直接 `M + L`，保持严格直线。
- 3 点及以上先计算 smoothed centerline，再以相邻点中点为二次曲线终点、当前点为控制点，最后 `L` 到真实终点。
- 保留 `strokeLinecap="round"`、`strokeLinejoin="round"`、现有颜色和 timeframe 线宽。
- `<polyline>` 改为 `<path className="drawing-shape brush-shape">`，仍复用 click 选中、pointerdown body drag；`pointer-events: stroke` 继续有效，无逐点 handle。
- 每次视口/价格轴变化都从原始点重算，因此平滑阈值以屏幕像素衡量，不会被时间周期、log price 或缩放扭曲。

不引入 rAF 节流、coalesced events、距离简化或用户设置；先验证此最小方案。

## 5. 数据兼容与风险

- `ChartPoint` 仍是 `{ time: number; price: number }`，SQLite `points_json` 和 API 不变，无 DDL/迁移。
- 新数据可含小数秒；存储和 JSON number 原生支持。旧整数秒 brush 照常渲染。
- 已保存且已被旧实现量化的数据无法恢复原轨迹；允许新渲染规则对其轻度平滑，但不改写数据库。
- 非 brush 线形不做平滑，也不改用连续时间。
- perfect-freehand 为 MIT 依赖；只引入中心线函数，避免轮廓方案的视觉和交互变化。
- 主要风险是双向坐标公式漂移、草稿/保存参数不一致、path 替换后测试仍查询 polyline。分别用往返、同 path 和 App 交互测试覆盖。

## 6. 回滚

- 平滑可独立回滚为原始点 polyline，并移除 perfect-freehand，不影响已保存原始点。
- 连续坐标可整体还原 brush 专用 helper 和事件接入；无数据回滚脚本。
- 若还原旧代码，新生成的高精度点虽仍可存储，但旧渲染会再次量化显示，因此回滚前应保留当前版本以便继续编辑新 brush。
