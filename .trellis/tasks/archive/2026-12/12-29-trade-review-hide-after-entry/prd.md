# 交易复盘：只看开仓点及之前的 K 线

## Goal

交易复盘也提供一个「无未来」图表视图：选中一笔交易后，一键只显示到该笔开仓时点为止的 K 线，把开仓之后的走势藏起来，用于回看入场决策；再点一次恢复本单结果。交互、截止口径与标记处理沿用回溯复盘已有的剪刀开关，让两个复盘模块的审读方式一致。

## Background（已确认的代码事实）

- **交易复盘是常驻选中单的合并工作台**：`selectedTrade` 来自 `selectedId`（`src/ui/App.tsx:378`），点队列行就是 `setSelectedId`（`src/ui/App.tsx:894`）；来源可切换为个人 Bitget、浪浪 xlsx、币coin 订阅账户或全部来源。`TradeChart` 没有 `focusRequest`，只要存在选中单就渲染（`src/ui/App.tsx:1126-1143`）。
- **图表已加载开仓前后两侧的完整窗口**：初始请求 `mode=initial&entryTime=trade.entryTime`，服务端取开仓前 150 根 + 开仓后 150 根（`src/server/review-candle-source.ts:155-180`）；长仓还会补一页 later 来容纳晚动作（`src/ui/App.tsx:2299-2307`、`2595-2624`）。之后左右缘继续按需加载，目前没有上界（`src/ui/App.tsx:2360-2383`、`2470-2513`）。
- **渲染是命令式的，有五处入口**：初始加载（`2318`）、标记/全部开仓切换（`2343`/`2351`/`2356`）、更早一页（`2495`）、推迟的更晚一页（`2432`）；统一走 `renderCandles`（`2579-2587`），当前把完整蜡烛直接交给 `series.setData`。
- **标记与读数另有独立路径**：当前单标记 `tradeChartPoints` / 全部同源同标 `allTradeChartPoints` 用已加载蜡烛锚定（`2328-2334`、`src/ui/trade-markers.ts:64-94`）；十字线 OHLC 读 `renderedCandlesRef`（`2256-2258`）；画线/磁吸吃同一个 `renderedCandlesRef`（`2159-2167`）。只过滤 series 会让 OHLC 读数、标记或磁吸泄漏未来。
- **Trade Review 的标记锚定与回溯不同**：`entryTime` 是真实成交时刻，常规标记按 `containingCandleTimestamp(entryTime)` 包含式落到所在蜡烛（`src/ui/trade-markers.ts:120-143`、`src/ui/chart-time.ts:129-143`）；Bitget 回合还带多笔 adds/closes 的 `points`；币coin 单只有动作时刻，`entryTime = exitTime = actionTime`（`src/server/bcoin-import.ts:15-16`、`55-56`）。
- **回溯复盘已有可对照的成熟交互**（`src/ui/App.tsx:1556-1624`、`1828-1881`、`.trellis/spec/frontend/component-guidelines.md:282-290`）：
  - 焦点单存在时，图表工具栏显示剪刀按钮；`title`/`aria-label` 为「隐藏开仓点后的 K 线」↔「查看本单结果」，`aria-pressed` 反映隐藏态。
  - 开仓时点按「已收完蜡烛」语义：`revealBoundary = floor((positionOpenTime - 1) / 1000)`，保留开档时间严格早于开仓时点的蜡烛。10:00:00 在 5m 图上开仓时最后一根是 09:55；10:02 开仓时 10:00 那根保留。
  - 隐藏的是渲染数据，不是取数：完整时间轴保留为空白占位（12/11 修复，`chartDataWithWhitespace(visibleCandles, extras, timelineCandles)`），避免 LWC base index 变动移动视口。
  - 开/关两个方向都保留点击前视口，不重新锚定；`setData` 前抑制自动加载并写入去重键。
  - 标记按可见边界显式过滤（12/11，因为空白时间位仍有 x 坐标）；磁吸只吃可见蜡烛。
  - 隐藏态右缘 `mode=later` 有闸，避免渲染数组不增长导致请求风暴。
  - 状态是图表本地 ephemeral：同单切周期保留；换焦点单、退出焦点、离开模式即复位；不存会话。
- **交易复盘现状的差异**：`showAllMarkers` 默认 `false`（只画本单），而回溯默认 `true`；没有 `cursorTime`/`focusRequest`/双数据集；TradeChart 的 auto-load 订阅闭包依赖只有 `trade.id/timeframe/candleSource`（`2387`），新增开关必须避免陈旧闭包。

## Requirements

- **R1 入口与状态**：交易复盘有选中单时，主图工具栏出现与回溯同款剪刀按钮；默认关闭，`aria-pressed` 准确，文案沿用「隐藏开仓点后的 K 线」/「查看本单结果」。不新增服务端参数，不改 URL。
- **R2 严格开仓前截止（参照回溯）**：开启后只显示开档时间严格早于当前单 `entryTime` 的 K 线（等价于 `timestamp < entryTime` 的已收完蜡烛）。整点开仓时，开仓时点开档的那根 K 线隐藏：例如 5m 图 10:00:00 开仓，最后一根是 09:55；10:02 开仓的 10:00 这根仍显示（它开档早于开仓），其中包含开仓后至 10:05 的行情。开仓之后的真实 OHLC 不得进入 series、十字线读数或价格轴自动缩放。
- **R3 标记去泄漏**：隐藏态只保留本单在 `entryTime` 的开仓点标记（同一时点的多笔开仓都保留）。按回溯同款 `entryTime - 1ms` 锚定，使它落在最后一根可见 K 线上，整点开仓也不会因所在蜡烛被隐藏而丢失。本单所有平仓点、开仓后的加仓点以及其他交易的标记全部隐藏。眼睛/标记显隐开关仍生效；不得自动改变「显示全部开平仓」的勾选状态；关闭隐藏后恢复用户原先的标记模式。
- **R4 视口与时间轴稳定**：开/关两个方向都保持点击前的可见时间范围（不重新锚到开仓点）；隐藏区保留为空白时间位，完整时间轴长度/首尾不跳。切换开关不能重新请求整窗 K 线。
- **R5 读数、磁吸与画线保护**：隐藏态十字线只能读到可见 OHLC；悬停被隐藏时间不得显示未来 OHLC；画线磁吸只能吸可见前缀；已有画线本身不删除、不改数据（未来时段已存在的画线不承诺隐藏）。其他币/龙头浮窗不受本开关控制。
- **R6 自动加载**：隐藏态向左翻历史仍正常；向右进入空白区不得持续请求 `mode=later`，也不得让 250ms 延迟或已在途的 later 响应把真实未来蜡烛重新显示出来。关闭隐藏后既有左右翻页能力恢复。
- **R7 生命周期**：隐藏态是 TradeChart 本地、非持久化的审读状态。换一笔交易（`trade.id` 变化）自动关闭（对齐回溯 11/04「剪刀是单笔工具，不跨单粘性」）；同一笔交易切周期时保持开启并按新周期重算截止；离开再进入交易复盘默认关闭。
- **R8 不扩大隐藏范围**：本次只改主图 K 线及直接泄漏面（标记/OHLC 读数/磁吸/自动翻页）。下方复盘字段（平仓价、收益率、收益、持仓）、列表行、详情标题里的开平时间、其他币/龙头面板仍照常显示。
- **R9 各来源一致**：个人 Bitget、浪浪交割单、币coin 订阅账户在「全部来源」混合队列下都可用；截止依据当前选中单 `entryTime`，不按来源猜。币coin 单 `entryTime = exitTime`，只展示该动作时点之前的图表，并用动作时点作为截止与开仓标记时刻；其平仓标记在隐藏态隐藏。

## Acceptance Criteria

- [x] AC1：交易复盘选中任意一笔有 K 线的单，工具栏可见剪刀按钮（`aria-label="隐藏开仓点后的 K 线"`、`aria-pressed="false"`）；点击后变为「查看本单结果」且 `aria-pressed="true"`，再点恢复。
- [x] AC2：隐藏态 `series.setData` 的真实 K 线严格满足开档时间 `< entryTime`；5m 图 10:00:00 开仓时最后一根真实 K 线是 09:55，10:02 开仓时最后一根是 10:00；10:00 及之后的真实 OHLC 不被绘制。关闭后原始完整窗口恢复。
- [x] AC3：隐藏态标记集只含当前单的开仓批次（最早初始开仓时点的全部 opening fill，整点单锚在最后一根可见 K 线上），不含平仓、开仓后加仓或其他交易；眼睛关闭时无标记；关闭隐藏后恢复完整本单开/平标记，若隐藏前是「显示全部开平仓」则恢复全部标记。
- [x] AC4：隐藏区 hover 不显示未来 OHLC；磁吸不会吸到被隐藏 K 线（含先武装画线工具再切剪刀的场景）；隐藏/恢复前后可见时间范围不变、时间轴时间位序列不变、不新增初始整窗 `/api/candles` 请求。
- [x] AC5：隐藏态向右拖动不发 `mode=later`；向左可正常发 `mode=earlier` 并保持截止与视口；切换开关时在途/延迟的 later 渲染不会泄漏未来；关闭后左右加载恢复。
- [x] AC6：同一交易 5m→15m→5m 切周期，隐藏态与按钮状态保持、每周期都按同一开仓时点重新截断；切到另一交易后自动关闭；换来源若选中单变化也自动关闭；离开再回交易复盘默认关闭。
- [x] AC7：个人 Bitget、浪浪、币coin 三类来源至少各有图表用例覆盖；运行 `npm test` 全量通过（若本机存在既有缺数据失败，需明确列出，不算本次回归）。
- [x] AC8：下方平仓价、收益、收益率、持仓、列表盈亏与详情抬头开平时间仍照常显示，不随隐藏视图消失。

## Out of Scope

- 不改变 K 线取数接口、缓存、初始窗口或后端 venue 选择；不在数据层删除/不加载未来 K 线。
- 不隐藏复盘指标、列表盈亏、详情抬头开平时间、标签/笔记，不改变复盘流程与进度。
- 不控制「其他币」「龙头」浮窗、画线层本身或选品/回溯图；不修改回溯复盘现有行为与测试。
- 不做跨交易粘性、跨页面/刷新持久化、批量/默认隐藏，也不加设置项。
- 不重构 `FreeReplayDataset` 或两块图表的整体数据模型；如需共享截止/可见前缀纯函数，只做不改变回溯行为的小提取。

## Key Decisions

- **截止口径：严格开仓前（用户确认参照回溯）**：只保留开档时间 `< entryTime` 的 K 线，对齐回溯用户已认可的观感；整点开仓会隐藏开仓所在 K 线，避免多给一个完整周期的未来。代价是看不到开仓那根的轮廓，这是已接受的口径。
- **开仓标记保留并沿用回溯锚定**：用 `entryTime - 1ms` 锚定，整点单落在最后一根可见 K 线；平仓/加仓/其他交易一律隐藏，比回溯更严，封住同 K 线平仓标记的泄漏。显隐开关状态不因剪刀而改变。
- **只隐藏渲染、不改变取数**：沿用完整已加载时间轴 + 空白占位，避免多标签切换和新取数逻辑；隐藏区留白，关闭即恢复。
- **单笔审读工具，不跨单粘性**：换单自动关闭、同单切周期保持、离开即复位，完全沿用回溯 11/04/11/26 决策；隐藏态不持久化。
- **只隐藏主图 K 线及直接泄漏面**：下方收益/平仓等复盘字段与列表仍显示；其他币/龙头不联动。本次只解决「图表不剧透」，不扩展成整页盲评。

## Risks and Validation Notes

- **多渲染入口**：只过滤初始 `setData` 会被后续切标记、翻 earlier、延迟 later 重新显示；所有 `renderCandles` 调用、初始加载闭包、标记 effect 必须统一读取可见蜡烛，不能依赖陈旧闭包。
- **空白时间位有 x 坐标**：不能依赖「点不落蜡烛就不画」；隐藏态标记必须显式白名单化，只给开仓点，且 primitive 需配可见蜡烛。
- **自动翻页闸不能用回溯的 `cutoff - step` 公式**：TradeChart 的 `shouldLoadLater` 以最后已加载蜡烛为基准；隐藏态应直接禁 later（或按可见后缀判断），并让在途/延迟 later 渲染按最新开关过滤。earlier 不受影响。
- **状态切换的瞬时帧**：TradeChart 不换实例；隐藏态需绑定当前 `trade.id`（或在换单时同步失效），避免换单首帧短暂套用上一单的隐藏状态。
- **既有网格差异不混入**：`entryVisibleRange` 在 TradeChart 未传 grid 是既有问题，本次截止不依赖网格取整，不顺带改锚定与视口逻辑，避免扩大回归面。
- **测试补强**：现有 TradeChart 测试没有 setData/标记内容断言；需新增带 chart mock 捕获的 app 级用例，覆盖隐藏/恢复、严格截止、标记白名单、视口/时间轴、无 later 请求、同单跨周期、换单复位、三来源及指标仍显示。

## Technical Notes（轻量任务，不另拆 design/implement）

- 改动集中在 `src/ui/App.tsx` 的 `TradeChart`；截止与标记过滤提取为 `src/ui/trade-entry-cutoff.ts` 的纯函数。服务端、存储、路由均不动；`src/ui/chart-drawing.tsx` 只把磁吸候选改为指针时读取（修复先武装工具再切剪刀时的陈旧快照）。
- 维护「已加载完整蜡烛 ref」与「可见真实蜡烛 ref」：series 用 `chartDataWithWhitespace(visibleCandles, fullTimeline.map(timestamp), fullTimeline)`，空白占位保留完整时间轴；OHLC 读数、磁吸 `snapCandles`、隐藏态标记均读可见 ref。常规无隐藏状态保持现有完整渲染不变。
- 隐藏态标记白名单：仅当前单最早初始开仓时点的一批 `open` fill（同一时刻多笔都保留；无 `points` 时用交易自身 `entryPrice` 合成开仓点）；统一按 `entryTime - 1ms` 做 `containingCandleTimestamp` 锚定，1M / 截止处数据洞时回退到最后可见 K 线。关闭后回到现有 `currentMarkerPoints()` 规则。
- 保留 `markersVisible`、`showAllMarkers` 原值；隐藏态下仅改变实际传给 primitive 的点集，不改按钮选中态。关闭后自然回到用户原模式。
- 开关 onClick 与回溯一致捕获当前视口、在 `setData` 前抑制 auto-load、恢复时间范围；用 ref 暴露最新隐藏态给订阅回调与异步加载。不要调用 `entryVisibleRange` 重新定位。
- `loadMore('later')` 在隐藏态直接跳过（或由最新 ref 守卫）；`loadMore('earlier')` 保留，但前插后用当前最新隐藏态重渲染。关闭隐藏后，后续边缘滚动照旧触发 later。
- 生命周期：用 `trade.id` 归属隐藏态；同单 `timeframe`/`candleSource` 变化保持，`trade.id` 变化即关；图表卸载（离开模式）自然清空；不写 localStorage/session/review 数据。
- 实现状态：用户已批准规划；任务已 `task.py start`，代码与测试已落地。复测结果见下方「实现与验证」。

## 实现与验证

- 实现文件：`src/ui/App.tsx`（TradeChart 剪刀、唯一渲染出口、可见前缀 ref、later 闸与生命周期）、`src/ui/trade-entry-cutoff.ts`（纯函数截止/开仓批次标记）、`src/ui/chart-drawing.tsx`（磁吸候选指针时读取，不取渲染期快照）。
- 新增/补充测试：`tests/trade-entry-cutoff.test.ts`、`tests/app-trade-review-hide-entry.test.tsx`、`tests/app-drawing-snap.test.tsx`、`tests/app-chart-price.test.tsx`（由既有套件保持）。
- 独立审查发现并已修复：先武装画线工具、再开启剪刀时，磁吸仍用渲染期完整蜡烛快照，能吸到被隐藏未来 K 线；改为在指针事件时读取 `snapCandles` ref，并补 `app-drawing-snap` 回归用例；同时补 1M/数据洞的开仓标记 clamp 与单测。
- 验证结果：`npx tsc --noEmit` 通过；重点回归 8 个测试文件 / 143 用例通过；`npm test` 全量 1140 passed、1 skipped、1 failed（仅既有 `tests/level-alert-parity.test.ts`，因归档 `.trellis/tasks/archive/2026-10/10-20-anomaly-level-tracker/research/pool` 缺失，与本次改动无关）；`npx vite build` 通过；`git diff --check` 通过。
