# 技术设计：回溯复盘焦点单结果视图

## 边界

改动集中在 `src/ui/App.tsx` 的 `FreeReplayChart` 工具栏与视口 effect，以及 `tests/app-free-replay.test.tsx`。复用 App 已计算的 `paperPoints` / `focusPoints`，不改 `paperTradeChartPoints`、`focusedPaperTradePoints`、Dataset、服务端或存储。

## 1. 开关只改变揭示边界，不改变视口

保留：

- `hideAfterFocus` 与 `focusCutoffMs`；
- `revealBoundary` 对渲染、磁吸的严格开仓点截断；
- `laterGateBoundaryRef` 对右缘翻页的防请求风暴约束。

删除 `focusCutoffMs` 变化时调用 `cursorAnchoredTimeRange` + `setVisibleRange` 的专用 effect。用户复查进一步确认：仅删除显式定位还不够，隐藏后 `setData` 的时间戳数组变短也会让 lightweight-charts 钳制/移动视口。

渲染 effect 因此维护两份派生蜡烛：

- `timelineCandles`：截至当前游标的完整时间轴，在开仓前/结果视图间不变；
- `visibleCandles`：当前揭示边界内的真实 OHLC。

`chartDataWithWhitespace` 以 `timelineCandles` 决定首尾、步长和固定 200 根补白，隐藏区通过 extra timestamps 保留为空白时间位。primitive 和磁吸仍只读 `visibleCandles`，且 primitive 点集显式按 `point.time <= revealBoundary` 过滤，避免未来点借空白时间位获得坐标。

真实 Chrome 复查证明：即使时间戳序列不变，full `setData` 仍会按最后一根真实蜡烛改变 base index。因此剪刀 onClick 额外设置一次性 preserve 标记，渲染 effect 必须：

1. 在 `setData` 前 `captureViewport` 并设 `suppressAutoLoadRef=true`，同时把捕获的 logical range 写入 earlier/later 去重键，避免范围通知触发二次翻页；
2. 完成 `setData` 后用 `restoreViewportTimeRange` 恢复点击前时间范围（timeRange 优先，不能只恢复 logical range——base index 改变后实测仍会偏一根）；
3. 在恢复后的计时器中解除 suppress。

这恢复的是用户原视口，不是重新计算开仓点或游标锚。首次 Focus、切周期和回光标路径不使用该一次性标记。

以下既有定位不在删除范围内：

- 点击单子行后的 `syncFocus` / `entryVisibleRange` 首次锚定；
- 同一 Focus 切周期后的目标周期重取与锚定；
- 游标舒适区跟随和显式回到光标。

## 2. 复用焦点单点集作为结果视图

将图表本地 `markersVisible` 的语义明确为 `showAllMarkers`（局部改名）：

```text
showAllMarkers = true  → paperPoints（全部已揭示点）
showAllMarkers = false → focusPoints（焦点回合开点 + 所选成交行平点；无 Focus 时为空）
```

主按钮事件：

```text
当前为开仓前视图（hideAfterFocus = true）
  → setShowAllMarkers(false)
  → setHideAfterFocus(false)

当前为完整焦点窗（hideAfterFocus = false）
  → setHideAfterFocus(true)
  → 不改动 showAllMarkers
```

React 同次事件批量提交后，渲染 effect 同时拿到恢复后的 `visibleCandles` 与 `focusPoints`，一次更新即可显示本单结果。无需新增第三个视图状态，也无需在 App 与 Chart 之间增加 props。

眼睛按钮仍是显式覆盖：结果视图里点击后设 `showAllMarkers=true`，恢复全部已揭示点。每次从隐藏态点击「查看本单结果」都再次设 false，避免上一次的“全部”选择破坏本单结果语义。

## 3. 控件文案

- 剪刀主按钮：
  - `hideAfterFocus=false`：「隐藏开仓点后的 K 线」；
  - `hideAfterFocus=true`：「查看本单结果」。
- 有 Focus 时的眼睛按钮：
  - 当前全部：「仅看本单开平仓标记」；
  - 当前本单：「显示全部开平仓标记」。
- 无 Focus 时沿用原有隐藏/显示标记文案，避免把“无焦点时本单点集为空”暴露成难以理解的新状态。
- 保留 `aria-label`、`title`、`aria-pressed` 与现有 Eye/EyeOff/Scissors 图标语言，不新增持久化设置。

## 4. 标记与数据流不变式

- App 继续用 `freeReplayActiveCandles` 计算全部点，再用 `focusedPaperTradePoints` 派生焦点两点；图表不自行判断成交身份。
- primitive 继续接收与 `series.setData` 相同的已揭示 `visibleCandles`。开仓前视图即使有点集数据，平仓点也因包含 K 线不在渲染集合中而不可见。
- 平仓点的包含 K 线未加载时，不伪造网格位置、不自动翻页或定位；用户浏览到该区域后沿用现有加载管线出现。
- Cursor / Focus / Active / Rendered 四窗口及 stale-response、拖动延迟渲染规则完全不动。

## 测试设计

1. **无重定位**：改造现有隐藏/恢复用例，在 Focus 初次锚定后清空两个视口 mock；两个方向都断言完整 `setData` 时间戳序列不变、真实蜡烛时间数组正确收缩/恢复，并恢复点击前的 timeRange。模拟 `setData` 期间同步发出左缘范围事件，断言 suppress 已提前生效、没有新增翻页。最后用真实 Chrome 验证 time/logical range 均不变。
2. **本单两点**：用至少三个已完成回合构造更早/本单/更晚点集；从开仓前视图点击「查看本单结果」，断言 primitive 点集仅含本单 `positionId#open` 与所选 `fillId#close`。
3. **显式全部**：在结果视图点眼睛，断言全部已揭示点恢复；再次隐藏并查看结果，断言自动回到本单两点。
4. **既有场景改名并保留断言**：跨周期、换单复位、退出 Focus、结束复盘等用例改用新按钮名，继续验证原行为。
5. **全量回归**：运行相关测试、完整测试、TypeScript 和 diff whitespace 检查。

## 兼容与回滚

- 纯前端临时交互状态，无会话协议或数据迁移。
- 默认全流程只多一次既有状态切换，不增加请求。
- 回滚可还原单个前端 commit；若出现问题，优先恢复主按钮事件与删除的视口 effect，不涉及数据修复。
