# 修复自由画笔拖动线条抖动

## Goal

让自由画笔在正常按下、拖动、释放时连续、平稳地跟随指针，消除 K 线索引量化造成的非本意抖动、竖向折返和阶梯，并以轻度平滑降低采样噪声；同时保持 Chart Drawing 的持久化、跨周期和编辑语义。

## Background

用户反馈正常拖动自由画笔时线条弯弯曲曲，希望对照开源方案，并选择“修复坐标精度 + 轻度平滑”的手感。

### Confirmed Facts

- 当前 K 线图本体使用开源 `lightweight-charts@5.2.0`，自由画笔则是项目自行实现的 SVG 图层；指针采样、持久化、拖动和 `<polyline>` 渲染位于 `src/ui/chart-drawing.tsx`，并非直接集成 KLineCharts / Excalidraw 画笔。
- 画笔通过 `pointFromPointer(..., null)` 绕过磁吸，但 x 仍在 `src/ui/chart-drawing.tsx:589-607` 经 `chart.timeScale().coordinateToTime(x)` 转成时间。
- lightweight-charts 的 `coordinateToTime` 在 `node_modules/lightweight-charts/dist/lightweight-charts.development.mjs:12938-12945` 先取得 K 线索引，再返回该索引的原始时间；`_internal_coordinateToIndex` 在同文件 `6154-6161` 对浮点索引执行 `Math.ceil`。公开的 `coordinateToLogical` 也走同一整数索引路径，不能直接提供亚 K 线精度。
- 画笔在 `DrawingShape` 中再把时间通过 `coordinateForTime` / `timeToCoordinate` 换成 x，并在 `src/ui/chart-drawing.tsx:525` 使用原始 `<polyline>`。同一根 K 线内不同指针 x 因而会重新落到相同 x，仅 y 变化；跨到下一根时 x 又跳到下一根中心。
- 真实 Playwright Chromium 复现：规则斜线的 61 个指针点保存后只有 39 个不同 time；多组相邻点重投影后的 x 完全相同，确认不是用户手抖。证据和截图说明见 `research/open-source-freehand-comparison.md`。
- `tests/app-drawings.test.tsx:24,35` 将坐标转换 mock 成“1px = 1s”的连续互逆映射，没有覆盖真实库的 K 线索引量化，因此现有测试误判该行为已受保障。
- 原需求 `.trellis/tasks/archive/2026-11/11-24-freehand-brush/prd.md` 明确要求同一 Candlestick 内多个点保持不同 x、不归整；当前真实行为与该要求不符。
- 开源对照见 `research/open-source-freehand-comparison.md`：KLineCharts v10.1.1 用浮点 K 线索引/插值时间保留 bar 内精度，但 brush 明确 `smooth:false`；Excalidraw 使用 perfect-freehand 的 streamline、smoothing 和曲线路径提供更强的笔迹平滑。
- Chart Drawing 使用 `{ time: seconds, price }` 持久化并跨周期显示；brush 不参与距线，支持整体拖动和删除。首版未做 coalesced events、轨迹简化或平滑。

## Requirements

- **R1 连续轨迹**：brush 采样不得使用会量化到整根 K 线的 `coordinateToTime`。同一 Candlestick 内不同屏幕 x 必须保留不同的连续时间，重投影后不得塌陷为相同 x 或形成人为阶梯。
- **R2 坐标轴语义**：继续以时间（秒，可为小数）和价格为持久化锚点；相邻 Candlestick 间距不固定时按实际相邻坐标插值，加载窗口外沿用现有时间格外推。不得改成只在固定屏幕像素上成立的涂鸦。
- **R3 轻度平滑（用户已选 B）**：在屏幕坐标渲染阶段复用 perfect-freehand 的中心线 streamline 能力，并配合轻量曲线连接，降低细碎折角；保持固定宽度细线、真实首尾点和有意转弯，不做明显滞后或强美颜。
- **R4 原始数据与草稿一致**：保存原始、有序轨迹点，平滑结果是可重算的显示数据，不覆盖原始数据。草稿与保存后的 brush 使用相同几何规则，pointerup 前后不得明显换形。
- **R5 持久化与编辑兼容**：沿用现有 brush 点数组和 `/api/drawings`，不新增数据库表或迁移；已有 brush 仍可加载、跨周期显示、整体拖动和删除。brush 整体拖动也使用连续时间 delta，避免横向逐根跳动。
- **R6 旧行为不变**：水平线、射线、旧 segment、磁吸、board 隔离、扫描排除和一笔后自动退出等行为不变。

## Acceptance Criteria

- [ ] **AC1（R1/R2）**：以忠实模拟真实 K 线索引量化的回归用例证明：旧 `coordinateToTime` 路径会塌陷同一 Candlestick 内的 x；新 brush 路径对不同指针 x 产生不同时间，且与 `coordinateForTime` 往返后保持原 x（允许浮点误差）。覆盖普通相邻 bar、不等时间间隔和加载窗口两侧。
- [ ] **AC2（R1/R3）**：以直线、缓慢曲线和有意急转输入验证：直线不被人为折弯，曲线连续，首尾点保持，急转仍存在且只被轻度圆化；重复点和 0/1/2 点输入不产生异常路径。
- [ ] **AC3（R3/R4）**：草稿和保存后的 brush 路径一致；POST 中保存的是未经屏幕平滑替换的有序原始点，默认弱磁吸不影响 brush。
- [ ] **AC4（R5）**：已有 brush 数据仍可读；新 brush 保存、刷新、跨周期、整体拖动和删除测试通过，整体拖动保持内部相对形状。
- [ ] **AC5（R6）**：现有画线、磁吸、路由和扫描回归测试保持通过。
- [ ] **AC6**：定向测试、`npm test`、`npx tsc --noEmit`、`git diff --check` 通过；真实浏览器验证正常斜线、慢速小范围拖动、快速拖动和整笔拖动，并与本次修复前的 61 点 / 39 个不同 time 基线对比。

## Out of Scope

- 更换 lightweight-charts 图表库，或搬入整套 KLineCharts / Excalidraw。
- 压感、可变笔宽、perfect-freehand 填充轮廓、逐点编辑、局部擦除、连续多笔模式。
- 用户可调平滑强度，或自动识别并替换成直线、圆等图形。
- 将 brush 转成距线或参与扫描。
- 使用 coalesced events、rAF 节流或轨迹简化做额外性能改造；只有实测仍有问题才另立优化。

## Risks / Deferred Items

- 旧 brush 已经丢失的 bar 内原始位置无法逆向恢复；本任务保留其数据并让其可继续显示/编辑，不承诺还原用户当初轨迹。
- 轻度平滑仍会圆化极细小急转；采用低于 Excalidraw 常规默认值的固定 streamline，并通过急转用例和真实浏览器手测约束。
- perfect-freehand 只作为中心线计算依赖引入；若后续要压感或可变笔宽，需要另行设计存储和渲染契约。
