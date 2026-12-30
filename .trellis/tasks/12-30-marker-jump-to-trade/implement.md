# 开平仓标记点击跳转 — 执行计划

> 仅在用户明确批准最终规划摘要后，才运行 `task.py start` 并进入实现。本文件不授权改动产品代码。

## 实施顺序

### 1. App 侧选单与提示状态（`src/ui/App.tsx`）

- [ ] 定义常量：点击位移阈值 5px、提示时长 3000ms、隐藏目标提示文案。
- [ ] 在 `App` 增加临时 state：`markerJumpNotice: { message: string; id: number } | null`，以及自增 ref。
- [ ] 实现 `handleMarkerTradeSelect(tradeId)`：
  - `data.trades` 中存在该 id → 清提示并 `setSelectedId(tradeId)`；
  - 不存在 → 只更新提示对象，不碰 `filters` / `data` / `selectedId`。
- [ ] 增加两个 effect：
  - 提示存在时 3 秒后清除，重复提示重置计时；
  - `selectedId`、`filters` 或 `reviewMode` 变化时清除提示。
- [ ] 把 `onSelectTrade={handleMarkerTradeSelect}` 与 `jumpNotice={markerJumpNotice?.message ?? null}` 传给 `TradeChart`。

### 2. TradeChart 点击识别与渲染（`src/ui/App.tsx`）

- [ ] 扩展 `TradeChart` props 类型：`onSelectTrade: (tradeId: string) => void`、`jumpNotice?: string | null`。
- [ ] 增加 `markerPressRef`（按下坐标、pointerId、moved）和 `onSelectTradeRef`；`onSelectTradeRef` 随回调变化更新。
- [ ] 在 `.chart` 上挂 `onPointerDown` / `onPointerMove` / `onPointerCancel`，只记录左键/主指针位移，不拦截默认行为：
  - 按下时记录起点并 `moved=false`；
  - 移动超过 5px 时 `moved=true`；
  - cancel/新按下时重置。
- [ ] 在现有 mount-only 图表 effect 中订阅 `chart.subscribeClick?.`：
  - 无按下记录、`moved`、`param.point` 为空、或 `showAllMarkersRef.current` 为 false → 返回；
  - `markerPrimitiveRef.current?.findPointAt(param.point.x, param.point.y)` 命中 → `onSelectTradeRef.current(hit.tradeId)`；
  - cleanup 调用 `chart.unsubscribeClick?.`。
- [ ] 在 `.chart-wrap` 中渲染 `jumpNotice` 提示条（`role="status"`），放在图表/状态层之后，不新增顶层 grid 行。
- [ ] 调整 all-trades effect：提取 `tradeSourceKey = reviewSourceKeyOf(trade)`，依赖改为 `[showAllMarkers, trade.instrument, tradeSourceKey, tradesEndpoint]`，URL 参数仍为 `instrument + source`；确认同来源同交易对切单不重拉全量标记。

### 3. 样式（`src/ui/styles.css`）

- [ ] 增加 `.trade-jump-notice`：绝对定位底部居中，深色半透明底、细边框、12px 文案；`pointer-events: none`；z-index 低于 `drawing-toolbar`，高于图表；窄屏不溢出。
- [ ] 不修改 `.trade-point-tip` 与现有 toolbar 样式。

### 4. 测试

- [ ] 新增 `tests/app-trade-review-marker-jump.test.tsx`：
  - [ ] 构造两笔同来源、同交易对单（active + other），全量标记可画；`timeToCoordinate`/`priceToCoordinate` 返回确定坐标；mock `subscribeClick` 保存 handler、捕获 primitive。
  - [ ] 正常点击 other 的开仓标记：other 行 active、`scrollIntoView` 被调用、详情/指标切换、`/api/candles` 请求 `entryTime=other.entryTime`、图表锚定开仓点；「显示全部开平仓」仍为 pressed。
  - [ ] 点击 other 的平仓标记也选中 other（同一 `tradeId`）；同 K 线堆叠时点击最近点。
  - [ ] 点击当前单自己的标记不重复触发新取数/无异常。
  - [ ] 按下后移动 >5px 再触发 click handler → 不选单、不提示；点击空白坐标 → 不选单、不提示。
  - [ ] 目标被筛选隐藏（队列只有 active，allTrades 含 hidden）：点击 hidden 标记 → 选中、筛选控件/URL 参数、队列请求数、图表取数均不变；`role="status"` 提示出现；用 fake timers 推进 3 秒后消失；重复点击重新计时。
  - [ ] 侧栏收起（localStorage 或折叠按钮）时点击标记 → 选中仍切换、侧栏不自动展开。
  - [ ] 至少测一个非浪浪来源或确认来源参数随现有 `reviewSourceKeyOf` 工作，避免硬编码。
- [ ] `tests/trade-marker-primitive.test.ts`：增加同 K 线同侧堆叠多点，`findPointAt` 返回离点击最近的点。
- [ ] 运行新增测试与相关既有测试（`app-trade-review*`、`trade-marker*`）。

### 5. 真实浏览器手动验证

- [ ] `npm run dev`，交易复盘选「浪浪 · 交割单」、日线、开启「显示全部开平仓」。
- [ ] 点击其它单的开仓/平仓点，确认列表高亮并滚到该行、详情与图表正确；连续点下一笔仍可跳。
- [ ] 在标记上按住拖动画布、滚轮缩放、点击空白处，确认不误选、图表手势不卡顿。
- [ ] 同一天/同一根 K 线有多个点时点击不同点，确认选中对应单。
- [ ] 设置方向/日期/标签等筛选藏掉目标单，再点其标记：确认提示出现、筛选与当前单不变、约 3 秒后提示消失。
- [ ] 收起侧栏后点击可跳转标记，确认详情/图表切换且侧栏保持收起。
- [ ] 切换个人 Bitget / 币coin 来源重复一次；确认回溯复盘模拟单标记无变化。

### 6. 质量与收尾

- [ ] 运行下方全部验证命令并修复失败。
- [ ] 检查 `git diff` 只包含本任务范围；无无关格式化/编码改动。
- [ ] （Phase 3.3）在 `.trellis/spec/frontend/component-guidelines.md` 的开平仓标记小节补一条：全部标记模式下点击经 `findPointAt` 选单，目标不在当前队列时只提示不改筛选；避免后续改回“自动清筛选”。
- [ ] 按 Trellis 流程完成 check、spec update、提交与收尾。

## 验证命令

```bash
npx vitest run tests/app-trade-review-marker-jump.test.tsx tests/trade-marker-primitive.test.ts
npx vitest run tests/app-trade-review.test.tsx tests/app-trade-review-hide-entry.test.tsx tests/trade-markers.test.ts
npm test
npx tsc --noEmit
git diff --check
```

## 风险与回滚点

- **主要改动文件**：`src/ui/App.tsx`（App 与 TradeChart 同文件，需注意不破坏现有 effect 顺序与 ref 更新）、`src/ui/styles.css`、新增测试、可选 spec 文件。
- **回滚点**：所有改动都是前端增量；如点击识别影响拖动，可先回退 `.chart` pointer 监听与 `subscribeClick` 订阅，保留状态/提示代码，或整体 `git checkout -- src/ui/App.tsx src/ui/styles.css` 并删除新增测试（确认无其他未提交改动后再执行）。
- **高风险检查**：
  - 不要在 pointer 监听里 `preventDefault` / `stopPropagation` / `setPointerCapture`，否则会破坏 K 线拖动和画线。
  - `subscribeClick` 的 handler 在 mount-only effect 中，必须通过 refs 读取最新 `onSelectTrade`/`showAllMarkers`，不能闭包旧值。
  - 隐藏目标路径不得夹带任何 `setFilters`、队列 fetch 或列表插入，否则违反规则 C。
  - `jumpNotice` 不能作为 `.workspace` 的额外顶层子元素（会挤占 grid 行）；必须留在 `.chart-wrap` 内。
  - `allTrades` 依赖变更后确认切换交易对或来源会重新取数；必要时保留 `trade.sourceNote` 或 userId 相关依赖。
- **测试风险**：`.test.tsx` 若使用 jest-dom matcher，需确认测试文件内有 import（现有部分测试已自行 import `@testing-library/jest-dom/vitest`）；jsdom 不模拟 CSS `pointer-events`，提示条不挡点击需在真实浏览器确认。

## 完成定义（DoD）

- PRD 的 AC1–AC8 全部满足；新增/既有测试、类型检查、`git diff --check` 通过；手动验证完成。
- 不新增后端接口、不改数据库、不改筛选规则、不影响回溯复盘。
