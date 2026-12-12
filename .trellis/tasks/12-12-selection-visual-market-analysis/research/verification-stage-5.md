# 第 5 阶段实施与验证记录：持久化、运行服务、业务路由与组合

## 范围与边界

- 本轮仅实施 `implement.md` 第 5 阶段；未实现第 6 阶段的选品入口、`VisualAnalysisPanel`、轮询或图片弹层。
- 所有修改与命令均在隔离 worktree `E:/vibe/bl-review-worktrees/visual-analysis` 完成；未修改主工作区，未启动或中断用户现有复盘服务。
- 生产组合继续使用第 4 阶段已经通过真实 smoke 的 `PiVisualAgentRunner`，没有换成 mock，也没有采用 direct API fallback。
- 本轮测试使用 fake Runner/Renderer 和临时 SQLite/PNG 文件；没有触网、没有调用真实付费模型。第 4 阶段真实 Pi + Chromium + 视觉模型 smoke 证据保持为 `research/verification-stage-4.md`。

## 实现内容

### 1. `src/server/visual-analysis-store.ts`

- 在同一个 `data/review.sqlite` 中新增且仅新增以下独立表及索引：
  - `visual_analysis_runs`
  - `visual_analysis_items`
  - `visual_analysis_views`
  - `visual_analysis_events`
- 启用 WAL；未 alter/rebuild 既有复盘、画线、Session、缓存或 Bitget 表。测试先建立旧业务表和哨兵行，再初始化新 Store，确认旧表及数据不变。
- runs 保存 source、anchor、heatLimit、完整冻结观察池、状态、实际模型身份、prompt version、renderer versions、汇总 usage、公开错误和时间戳。
- items 保存逻辑资产、原生 instrument、origins、顺序和状态，以及结构化结果、viewsUsed、原始助手文本、结束工具载荷、逐项模型/prompt/usage、错误码与错误。
- views 保存完整窗口元数据、requested/actual bars、首末完整 K 线时间、warning、PNG 相对路径、SHA-256、字节数和宽高、renderer version。
- events 使用自增全局顺序保存运行、品种、Agent session、工具、预算/取消/超时和清理事件；保存请求模型、实际模型、fallback、工具白名单和资源隔离摘要。
- SQLite partial unique index 在数据库层保证最多一个 `queued|running` run，不只依赖 JS 内存锁。
- PNG 写入 `data/visual-analysis/<runId>/<viewId>.png`，数据库只存相对路径。先写临时 PNG、rename 为正式文件并登记 SQLite，全部成功后才允许 Runner 返回图片。
- 读图只接受 viewId；重新解析登记的相对路径并拒绝绝对路径、空路径、`..` 越界和空字节。测试直接篡改数据库为 `../outside.png`，确认不能读取目录外文件。
- Store 和 Runner 双层脱敏覆盖 apiKey、auth、token、Bearer、secret、password、authorization 等；`totalTokens` 等 usage 数值保持可用。事件不接收图片 base64。

### 2. `src/server/visual-analysis-service.ts`

- 创建前复用真实 Runner `preflight()`：检查显式 provider/model、模型注册、image input 和 Pi 可用认证；配置失败以可读 400 返回，不先制造一个伪正常任务。
- 单 active run；每个 run 内按冻结观察池顺序逐品种执行，每个品种独立 Runner session。单项失败不会中止后续品种。
- 空热度池合法，仍尝试全部同源基础资产。无明确映射直接 `unavailable`；有映射但同源实际读取失败也标记 `unavailable` 和原因，不跨源 fallback。
- 汇总规则覆盖 `completed|partial|failed|cancelled`；取消或部分失败不会删除已完成 analysis、原始文本、视图或 usage。
- 用户取消与全任务超时共享 abort 链但有不同原因：取消后当前项明确 `cancelled`，未开始项不再启动；run timeout 当前项为 `failed/run_timeout`，未开始项明确取消并保留 timeout 原因。
- 每品种硬上限为 6 个有效视图、8 次取图回调、120 秒；全任务 30 分钟；创建输入最多 20 热度项，另加至多 3 基础项。预算拒绝不会生成图片或伪造 `range`。
- 没有任何成功实看 PNG 时，即使 Agent 保存了全 unknown，也不会被当作正常完成，而是 `failed/no_visual_evidence`。
- 相同 run/item/timeframe/bars/anchor 先查持久化视图；命中时读取已登记 PNG 并返回同一 viewId/hash/metadata，不再次调用 Candle Reader/Renderer。重复调用仍保留各自工具事件并计入调用预算。
- 新视图必须先由同源无未来 Reader 取数，再 Renderer 出图，再 Store 持久化，最后才返回 Runner。取消/超时后迟到回调通过 run/item token 和 AbortSignal 失去写入资格。
- 外层预算竞态先结束时，Runner 随后返回的原始文本和工具事件仍会异步落库；服务关闭有界等待这些证据写入，Store 关闭后迟到结果不能再写入。
- Renderer 在一个 run 内复用，run 结束和服务关闭时释放；普通复盘启动只构造对象，不启动 Chromium。

### 3. `src/server/pi-visual-agent.ts` 的最小协议适配

- 新增 `preflight()`，只解析并验证真实视觉模型，不创建 Agent session。
- 新增可选 `hasCachedChart` 宿主查询。达到 6 视图后，精确命中已持久化窗口仍可取回同一 PNG；新的第七个窗口仍被拒绝。
- `renderChart` 首次调用仍接收 Runner 生成的候选 viewId；重复窗口允许宿主返回原来的稳定 viewId。Runner 校验其 source/instrument/anchor/timeframe/bars、PNG hash、imageRef 和完整 metadata 与首次一致。
- 重复视图不会重复计入 `viewsUsed` 或有效视图数，但每次工具 start/end、文本 + ImageContent 都保留。第 4 阶段的白名单、任意整数 1–500、viewId 所有权、四周期保存和 terminate 协议未改变。
- 加强通用 auth/token 文本与事件字段脱敏。

### 4. `src/server/visual-analysis-routes.ts`

新增四个独立 Connect handler：

| API | 已实现行为 |
| --- | --- |
| `POST /api/visual-analysis/runs` | 严格校验 source、非未来正数 anchor、heatLimit=5/10/20、至多 N 行合法 HeatRow；只保留白名单快照字段；202 返回 runId 和安全快照；active 冲突 409；配置/输入错误 400 |
| `GET /api/visual-analysis/run?id=` | 返回 run/items/views/progress；不包含原始事件、base64、PNG 服务器路径或认证；未知 id 404 |
| `POST /api/visual-analysis/cancel` | 按 runId 取消；未知 id 404；已完成项保留 |
| `GET /api/visual-analysis/image?id=` | 按 viewId 返回真实 PNG bytes、`image/png` 和长度；未知/路径样 id 或被篡改越界路径均 404 |

- 四个端点均对不支持的方法返回 405； malformed/空 body 和缺 id/runId 返回可读 400。
- JSON 响应最后再次经过安全值序列化；公开 view 只有受控 `imageUrl`，不暴露数据库 imagePath。

### 5. `src/server/app-plugin.ts`

- composition root 显式构造并注入 `VisualAnalysisStore`、三个真实 CandleSource 对应的 `VisualCandleWindowReader`、真实 `VisualChartRenderer`、真实 `PiVisualAgentRunner` 和 `VisualAnalysisRunService`。
- 新路由注册追加在 `registerBitgetRoutes` 之后，既有路由顺序未重排。
- Vite `closeBundle`  awaited dispose；直接 `httpServer.close` 也触发同一幂等 dispose。活动 Runner 被取消，Renderer 和 Store 释放。

## 新增/更新测试

- `tests/visual-analysis-store.test.ts`：5 项；WAL/旧表不变、完整审计 round-trip、active 唯一约束、认证脱敏、数据库路径篡改与未知 id。
- `tests/visual-analysis-service.test.ts`：10 项；空热度三基础项 completed、基础资产 unavailable、单品种失败继续、重复视图、重复创建冲突、取消竞态及迟到证据、item/run timeout、6 视图、8 调用、shutdown 释放。
- `tests/visual-analysis-routes.test.ts`：6 项；创建与白名单快照、全部输入边界、409/配置 400、安全查询、取消、真实 PNG bytes、404/405/路径穿越。
- `tests/pi-visual-agent.test.ts`：新增稳定缓存 viewId 回归；达到视图上限后重复窗口仍返回同一图片，新窗口仍拒绝，viewsUsed 不重复。
- `tests/visual-chart-renderer.test.ts`：新增构造/dispose 不启动 Chromium 的懒启动锚点。

## 实际质量门结果

最终代码状态下执行：

```bash
npx vitest run tests/visual-analysis-*.test.ts tests/pi-visual-agent.test.ts \
  tests/visual-candle-window.test.ts tests/visual-chart-renderer.test.ts \
  tests/scan-routes.test.ts tests/candlestick-cache.test.ts \
  tests/binance-candles.test.ts tests/bitget-candles.test.ts \
  tests/bitget-candles-paging.test.ts tests/coin-scan-panel.test.tsx
```

**通过：13 files，164 tests。** 覆盖新增 Store/Service/Route、真实 Pi Runner 协议 mock session、领域规则、Candle Reader、Renderer，以及既有 scan、OKX cache、Binance/Bitget candles 和 Bitget paging 兼容。

| 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | **通过**，无输出 |
| `npx vite build` | **通过**，111 modules；保留 `dist/index.html` 与 `dist/visual-analysis-chart.html` |
| `git diff --check` | **通过**，无输出 |

本轮没有执行 git commit / push / merge。

## 已知限制与未做事项

- 第 6 阶段 UI 尚未开始，因此当前只能通过后端的四个 API 创建、查询、取消和读图，选品页尚无用户入口。
- 本轮没有再次运行真实付费 smoke，也没有通过完整 Vite 服务手工发起一次真实任务；生产代码注入的是已通过第 4 阶段 smoke 的真实 Runner，新增业务链路证据来自临时文件和 fake 单元/route/service 测试。
- 本轮没有重跑真实 Chromium integration；既有第 1–3 阶段真实 PNG 证据仍有效，本轮新增懒启动测试验证普通构造/dispose 不启动浏览器。
- 本轮未重跑全量 `npm test`。既有全量失败基线（App localStorage/jsdom 与缺失归档 fixture）及签名见 `verification-stage-1-3.md`，不能将上述 164 项聚焦通过表述为全仓测试全部通过。
- 美元成本仍不是可预先精确保证的硬上限；本轮执行的是品种数、有效视图、工具调用和超时硬预算，usage/cost 仅记录 Pi 提供或估算的数据。
- 进程异常退出留下的 active 行可由已知 runId 调用取消接口清理；首版没有历史列表 UI，也未做自动崩溃恢复/分布式队列。
