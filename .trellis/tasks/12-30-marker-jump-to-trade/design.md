# 开平仓标记点击跳转 — 技术设计

## 结论

纯前端改动，无接口、数据库或持久化变更。点击识别与命中复用现有 canvas 标记层，选单复用 `App` 现有的 `selectedId` 机制；`App` 只决定“跳转”还是“提示”，不改筛选、不重拉队列。

## 边界与数据流

```
TradeChart（展示全部标记）
  └─ chart click + markerPrimitive.findPointAt(x, y) → hit.tradeId
       └─ onSelectTrade(tradeId) → App.handleMarkerTradeSelect
            ├─ data.trades 含该 id → setSelectedId(id)
            │     ├─ 侧栏行高亮 + scrollIntoView（已有 selectedId effect）
            │     └─ TradeChart 按新单 entryTime 取窗并锚定开仓点（已有 trade effect）
            └─ data.trades 不含该 id → setMarkerJumpNotice(...)
                  └─ 当前选中、列表、筛选、图表全部不动
```

- **目标权威**：只在当前侧栏列表 `data.trades` 中查找目标 id。找不到时按 PRD 的规则 C 只提示，不调用 `/api/trades?id=`，不临时拼装行，不改 `filters`。
- **不硬编码浪浪**：点集本来就按当前单的 `instrument` + `reviewSourceKeyOf(trade)` 取数；所有交易复盘来源自然生效，回溯复盘的 `paperPoints` 不走这条路径。
- **跳转后保持「显示全部开平仓」**：`showAllMarkers` 留在 `TradeChart` 本地状态，不随 `trade.id` 重置。目标单的标记因 `allTradeChartPoints(..., trade.id, ...)` 自动从 muted 变为 active，其余单变 muted。

## 点击识别

位置：`src/ui/App.tsx` 的 `TradeChart`。

1. **用 `chart.subscribeClick` 接点击，不新加 DOM click 坐标换算。** 它的 `param.point` 与现有 hover 命中（`chart.subscribeCrosshairMove` → `findPointAt`）处于同一图表坐标系，避免 `.chart` 容器、价格轴等 DOM 偏移造成点选漂移。沿用 `chart.unsubscribeClick` 清理。测试 mock 没有该成员时用 `chart.subscribeClick?.(handler)` / `unsubscribeClick?.()` 兼容（`src/ui/App.tsx:2634` 的 `getVisibleLogicalRange` 已有同类 mock 兼容写法）。
2. **防拖动误触**：在 `.chart` 上加 `onPointerDown` / `onPointerMove` / `onPointerCancel`，只用 refs 记录按下点与 `moved`，不触发 React 重渲染、不 `preventDefault`、不 `stopPropagation`、不抢 pointer capture，保证图表拖动/缩放原样工作。
   - 只记录主键（`event.button === 0`）与对应 `pointerId`；移动距离超过 5 CSS px 即标记为拖动。
   - `subscribeClick` 回调里：没有按下记录、已标记拖动、或 `param.point` 为空 → 忽略并清掉按下记录；否则调用 `markerPrimitive.findPointAt(param.point.x, param.point.y)`。
   - 点击非标记区域时 `findPointAt` 返回 null → 无操作。`findPointAt` 默认 16px 半径与现有 hover 一致；它按距离选最近点，同 K 线堆叠时自然命中点击位置最近的那个标记。
3. **只在「显示全部开平仓」开启时生效**：点击回调读取 `showAllMarkersRef.current`，关闭时直接返回。单笔模式下点击本单标记不会触发跳转。
4. **最新回调**：chart 的 click 订阅建在 mount-only effect 里，`onSelectTrade` 用 ref（`onSelectTradeRef`）取最新值，避免闭包拿到旧 `data.trades` / 旧筛选。现有 `showAllMarkersRef`、`tradeRef` 的 ref 模式保持不变。
5. **渲染层只回调 `hit.tradeId`**：`TradeChart` 不知道筛选列表，不判断是否跳转；是否显示提示由 `App` 决定。

## 筛选隐藏目标与提示

位置：`src/ui/App.tsx` 的 `App` + `TradeChart` 渲染。

- `App` 新增 `handleMarkerTradeSelect(tradeId)`：
  - `data.trades.some(trade => trade.id === tradeId)` 为真 → `setSelectedId(tradeId)`，清掉当前提示。
  - 否则 → 写 `markerJumpNotice = { message, id }`（自增 id 让重复点击重建对象，重计时器）；**不调用** `setFilters`、`setData`、`setSelectedId`。
- 提示状态只存在 `App`（临时 React state），文案常量如 `该单被当前筛选条件隐藏，调整筛选后可查看`。
- 自动消失：一个 effect 监听 `markerJumpNotice`，3 秒后置 null；重复点击更换对象会清理旧 timer 并重新计时；卸载清理 timer。
- 手动清除：`selectedId`、`filters` 或 `reviewMode` 变化时清提示，避免切单/改筛选后残留。
- 通过 `TradeChart` 的 `jumpNotice?: string | null` prop 把文案放进 `.chart-wrap` 内的绝对定位提示条：`role="status"`、`pointer-events: none`、底部居中、z-index 高于图表但低于工具栏；不占工作区 grid 行，不影响点击图表或标记。样式加在 `src/ui/styles.css`（`.trade-jump-notice`，沿用 `.trade-point-tip` 的深色半透明语言）。
- 侧栏收起：不调用展开逻辑；`selectedTrade`、详情与图表仍随 `setSelectedId` 更新，`scrollIntoView` 在无行 ref 时自然空操作。

## 全量标记取数的小调整

`TradeChart` 的 all-trades effect 当前依赖 `[showAllMarkers, trade.instrument, trade.id, trade.sourceNote, tradesEndpoint]`（`src/ui/App.tsx:2233-2251`）。跳到同一交易对、同一来源的另一笔单时，这个请求会重复拉取相同点集。

- 改为先算 `const tradeSourceKey = reviewSourceKeyOf(trade)`，依赖 `[showAllMarkers, trade.instrument, tradeSourceKey, tradesEndpoint]`，请求参数也用 `tradeSourceKey`。
- 效果：同 `instrument` + 同来源内连续点标记只切换 active/muted 与选中数据，不再重拉全量标记；`instrument` 或来源变化仍会重新取数（来源变化通过 `reviewSourceKeyOf` 的 `sourceNote` 覆盖 `bc-` 账户）。
- 不改变取数范围与 URL 参数，也不引入缓存持久化。

## 兼容性与风险

- **无后端/数据迁移**：所有操作只在现有前端状态内完成；回滚只需还原 `App.tsx`、`styles.css` 与测试。
- **坐标一致性**：用 `subscribeClick` 的 `param.point` 与 hover 同源，降低 DOM 坐标漂移风险；仍需在真实浏览器（含不同窗口宽度、日线、堆叠点）手动验证。
- **拖动防误触不能破坏图表手势**：pointer 监听只读、不拦截；`subscribeClick` 库本身会在 click 时回调，拖动时即使浏览器仍派发 click，也由 5px 阈值拦截。
- **筛选隐藏提示的时序**：`data.trades` 是异步更新的；点击时读取当前渲染的列表，若刚好在重取队列期间列表尚未包含目标，按规则 C 显示提示，不会用旧数据误跳。提示只影响展示，不改变数据状态。
- **`subscribeClick` 兼容**：真实 lightweight-charts 已有该 API；测试 mock 缺省时可选调用跳过，不影响既有测试。新测试会显式提供 `subscribeClick` 来驱动真实点击路径。
- **CSS 重叠**：提示条 `pointer-events: none` 且位于底部居中，不挡工具栏、悬浮卡片或图表拖动。

## 测试设计

- 新增 `tests/app-trade-review-marker-jump.test.tsx`（或同类 App 级测试）：
  - mock 的 `createChart` 提供 `subscribeClick`/`unsubscribeClick` 并保存 handler；`timeToCoordinate` / `priceToCoordinate` 返回确定坐标，让 `TradeMarkerPrimitive.drawnPoints()` 有真实可点坐标；捕获 primitive 后按 `drawnPoints()` 的 x/y 触发点击 handler，同时用 `fireEvent.pointerDown` 武装按下记录。
  - 覆盖：点击其它单标记 → 选中、行高亮、`scrollIntoView`、详情/图表切单、图表按目标 `entryTime` 请求、`显示全部开平仓` 仍 pressed；开仓与平仓标记都指向同一 `tradeId`；拖动超过阈值/点击空白不选单；目标被筛选隐藏 → 选中与筛选不变、无队列重拉、无图表重取、提示出现并按 3 秒消失（fake timers）；侧栏收起时不自动展开仍切单。
- `tests/trade-marker-primitive.test.ts`：补充同 K 线堆叠多点时 `findPointAt` 返回距离点击最近的点。
- 既有测试不需要因 `subscribeClick` 改动（mock 缺省兼容）；若选择补齐 mock，也可统一加上空 handler，但非必需。

## 验证命令

```bash
npx vitest run tests/app-trade-review-marker-jump.test.tsx tests/trade-marker-primitive.test.ts
npm test
npx tsc --noEmit
git diff --check
```

真实浏览器手动验证（实现阶段）：交易复盘选浪浪 → 日线 → 开启「显示全部开平仓」→ 点击不同单的开/平点、同 K 线堆叠点、拖动后松开、空白处、带筛选隐藏目标的场景、切来源与折叠侧栏。
