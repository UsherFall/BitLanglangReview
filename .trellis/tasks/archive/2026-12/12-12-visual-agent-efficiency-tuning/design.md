# 技术设计：视觉行情 Agent 响应速度与 5 并发优化

## 1. 核心决策

1. **单品种继续一个独立 Pi Session**，不把多个品种塞进同一上下文；每个 Session 仍只有取图和保存两个工具。
2. **同一 run 固定 5 个 item worker**，无并发配置项。Renderer 由 worker 数自然限制为最多 5 个并发 Page；单 active run 不变。
3. **系统提示词负责软收束，代码负责硬边界**。不启用 Skill、`AGENTS.md`、子 Agent 或额外路由层。
4. **bars 保持任意整数 1–500**，不引入 enum；6 个有效视图、8 次取图调用、300 秒 item timeout、30 分钟 run timeout 保持。
5. **本阶段验收流程与速度，不验收方向准确率**。真实性能对照只检查实际看图、合法 viewId、结构化保存、取消/超时和持久化。
6. **四真实品种 × medium/low 两批 + 一次最终 smoke**，原性能阶段共 9 次新模型调用；用户反馈后追加 1 次中文真实 smoke，最终共 10 次。根据结构完整前提下的实测速度选择默认 thinking level。

## 2. 模块边界

| 模块 | 本任务责任 | 明确不做 |
| --- | --- | --- |
| `src/server/pi-visual-agent.ts` | v2 精简提示词、预算回显、取图问题记录、输出长度约束、model/tool/other timing 与调用指标 | 任务调度、跨品种共享 Session、Skill/AGENTS 发现 |
| `src/server/visual-analysis-service.ts` | 固定 5 worker、每 item 独立生命周期、全部取消/超时、等待证据落库后 finalize、进度快照 | 修改模型判断、允许多 active run |
| `src/server/visual-chart-renderer.ts` | 复用现有共享 Browser/Vite、独立 Page/ticket 能力 | 另建浏览器池或无界 Page 调度 |
| `src/server/visual-analysis-store.ts` | 复用现有 run/item/view/event 表与 WAL | 新表、改已有业务表、跨 item view 合并 |
| `src/ui/VisualAnalysisPanel.tsx` | 展示所有 running items 和固定并发上限 | 新建全局 store、改变轮询/取消状态机 |
| `tools/visual-analysis-performance-replay.ts` | 冻结真实输入、隔离 SQLite/图片、执行真实 Service/Runner/Renderer 性能批次 | 实时交易所 fallback、方向准确率评分 |
| `tools/visual-analysis-smoke.ts` | 通过显式证据目录输出最终真实 smoke | 依赖已不存在的旧任务 `research/out` |

## 3. Runner 提示词与工具合约

### 3.1 v2 系统提示词

新版本标识为 `visual-market-analysis-v2-speed-zh`，内容保持短小并明确：

- 优先分别获取 1D/4H/1H/15m 一张图；bars 由模型在 1–500 内自主选择。
- 每张初始图之后判断信息是否足够；四个基础周期具备证据后立即保存。
- 只有具体未解决的视觉歧义才追加视图，不对每个周期机械 zoom；每项最多 6 个有效视图、8 次取图调用。
- 每次取图都携带一个简短 `question`，说明这张图要回答的视觉问题；追加图的 question 必须指向未解决歧义。该字段进入工具事件，提供可审计原因。
- 每次工具结果告知剩余预算；不得依赖预算错误来完成正常保存。
- summary 最长 1200 字符，每周期 evidence 最长 600 字符，提示词进一步要求摘要不超过 3 句、每周期 evidence 1–2 句。
- 每次取图 question、保存的 summary 和全部 evidence 必须使用简体中文；regime 保持英文枚举。语言要求只由 post-run smoke gate 验证，生产保存不增加语言硬拒绝或重试循环。
- 保留 bare-candlestick、不得虚构指标/成交量/未来数据、合法 viewId、未观察周期 unknown、保存后终止等既有约束。

不为维护方便增加运行时 Markdown 读取；静态提示词仍由代码直接提供，避免额外 IO 和资源发现。

### 3.2 取图参数与预算回显

`get_kline_chart` 参数变为：

```ts
{
  timeframe: '1D' | '4H' | '1H' | '15m';
  bars: number;       // integer 1–500, no enum
  question: string;   // trimmed, 1–240 chars; never forwarded as market identity
}
```

`question` 只用于审计，不参与 Renderer 或 CandleReader 输入。source/instrument/anchor 仍由闭包绑定。

每次成功或失败的取图结果都附带同一结构：

```ts
type VisualChartBudget = {
  maxViews: 6;
  uniqueViewsUsed: number;
  remainingViews: number;
  maxChartCalls: 8;
  chartCallsUsed: number;
  remainingChartCalls: number;
};
```

- calls 在工具 execute 入口递增；重复缓存视图仍计 call，但不新增 unique view。
- views 只计算已成功返回给模型的 distinct viewId；预置 durable cache 未被调用时不算已看。
- 成功文本 metadata 增加 `budget`；错误 content/details 同样带 budget 和稳定 error code，便于区分预算拒绝与渲染失败。
- Runner 与 Service 的硬上限仍同时存在，提示信息不是绕过限制的依据。

### 3.3 保存与输出

保留 `save_market_analysis` 的唯一成功出口、四周期各一次、viewId 所有权、未观察 unknown 和 terminate。summary/evidence 的 schema 上限分别收紧为 1200/600 字符；不删除证据字段或 viewIds。

模型语义是否正确不在本阶段评分，但未看图、跨品种/跨周期引用、缺保存、结构损坏仍是失败。

## 4. 耗时与调用指标

`VisualAgentRunResult` 增加：

```ts
type VisualAgentTiming = {
  totalMs: number;
  modelMs: number;   // assistant message_start → message_end 的 wall-clock 之和
  toolMs: number;    // tool_execution_end.durationMs 之和（SDK 单调时钟）
  otherMs: number;   // max(0, totalMs - modelMs - toolMs)
};

type VisualAgentRunMetrics = {
  chartCalls: number;
  successfulChartCalls: number;
  budgetRejections: number;
  viewsUsed: number;
  saveCalls: number;
  peakChartConcurrency: 1; // 单个 Session 内工具仍 sequential
};
```

- Runner 用 `performance.now()` 记录总耗时和 assistant message 区间；取消时关闭未完结区间。
- Pi 同一 Session 的 model/tool 阶段顺序执行，因此三类耗时可分别汇总；宿主少量初始化/dispose 落入 other。
- Service 把 timing/metrics 放入 `agent_session` 事件；性能工具从事件与 item/run 时间戳生成报告。
- 既有 v1 基线没有 modelMs，只使用其总耗时和工具事件耗时；不得把旧的“non-tool”与新的“modelMs”混称。

## 5. 固定 5 worker 调度

### 5.1 生命周期结构

`ActiveExecution` 删除单份 `currentItemId/itemController/itemTimer`，改为：

```ts
type ActiveItemExecution = {
  itemId: string;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
};

type ActiveExecution = {
  // existing run fields...
  items: Map<string, ActiveItemExecution>;
  peakItemConcurrency: number;
};
```

`VISUAL_ANALYSIS_ITEM_CONCURRENCY = 5` 为模块常量，不提供环境变量。

`executeRun` 对 pending 可分析项建立稳定队列，启动 `min(5, queue.length)` 个 worker。worker 在同步代码段中取下一个 index，随后 `await processItem`；JS 单线程内的 index 递增保证不重复领取。所有 worker 使用 `Promise.allSettled` 等待结束后才进入 finalize。

### 5.2 每 item 隔离

`processItem` 开始时创建独立 controller/timer 并登记 `items[itemId]`，随后才标记 running 和调用 Runner。`assertActive` 检查：

- 当前 Service active 仍是同一 execution；
- 该 itemId 对应的 execution 仍是当前 controller；
- item signal 未 abort。

render/save 回调继续闭包绑定 runId/itemId；一个 item 的失败、预算和 `viewsUsed` 不影响其他 item。每 item timeout 只 abort 自己；run timeout/cancel 遍历 abort 整个 Map。

item finally 清理自己的 timer、listener 和 Map entry。pending 项在取消/超时后由 finalize 统一标记，已开始项按各自真实结果收尾。

### 5.3 证据与 finalize 顺序

每个 item 的 tracked evidence Promise 必须在该 worker 结束前等待完成。run finalize 位于全部 worker settled 之后，顺序为：

```text
全部 item Runner 结束/abort
→ 全部 agent_session/tool/item 事件落库
→ 标记未开始项并汇总 run status/usage/peak
→ run_finished
→ Renderer dispose
→ active run slot 释放
```

这样不会发生迟到证据写入新 run、run 已 terminal 仍新增工具事件或 Page 仍运行时关闭 Browser。`waitForIdle` 和 Service `dispose` 等待同一完整 Promise。

## 6. Renderer 与 SQLite 并发

- Renderer 无需新池：5 个 worker 是最多 5 个 `render()` 调用来源，每个调用创建一个独立 Page，结束后在 finally 关闭。
- `ensureStarted` 继续共享单份 `starting`，避免 5 个首批请求启动 5 套 Vite/Chromium。
- ticket Map 以 UUID 隔离，页面只能消费自己的 ticket；dispose 仍在所有 worker 完成后执行。
- better-sqlite3 同步 statement 在进程内依次写入；事件 autoincrement id 给出实际落库顺序，不要求按品种编号连续。
- view 查询/持久化键含 runId/itemId，模型只能引用自己 Session 成功返回的 viewId。
- 保持 WAL、单 active run partial unique index、PNG 先持久化后返回、相对路径与脱敏规则；无数据库迁移。

## 7. API 与 UI 兼容

`progress` 保留 `currentItemId/currentInstrument` 作为第一个 running item 的 legacy 投影，并新增：

```ts
activeItems: Array<{ itemId: string; instrument: string | null }>;
itemConcurrencyLimit: 5;
```

`run_started` 记录 limit，`item_started/item_finished` 记录当时活动数，`run_finished` 记录 `peakItemConcurrency`。

面板在活动状态展示“并行分析中 N / 上限 5”及所有活动 instrument；无活动项时沿用原占位。现有卡片、轮询、折叠、取消、图片弹层与 stale-response guard 不改。终态不再显示活动提示。

## 8. 性能重放与真实 smoke

### 8.1 冻结输入

新工具通过环境变量接收：

- `VISUAL_ANALYSIS_REPLAY_SOURCE_DB`：上一 worktree SQLite，只读打开；
- `VISUAL_ANALYSIS_REPLAY_SOURCE_RUN_ID`：默认不硬编码，本次显式传 `ee552c55-…`；
- `VISUAL_ANALYSIS_REPLAY_OUTPUT_DIR`：当前任务 gitignored 证据目录；
- 既有 provider/model/thinking level 变量。

工具只选择 SANTOS/WOO/DYM/JOE，读取源 run/item/view metadata、PNG hash 和 `bitget:<instrument>` K 线。冻结 CandleSource 对任意 1–500 请求返回同一份已完成历史；不足返回 warning，绝不访问交易所。真实 `VisualCandleWindowReader` 继续做窗口校验，真实 `VisualChartRenderer` 出图。

为让真实 Service 只运行四个目标项，新增注入 seam `baselineMappings?: (source) => VisualBaselineMapping[]`，生产默认仍调用 `visualBaselineMappings(source)`，性能工具显式注入空数组。它不是 API 请求参数，不改变普通选品任务的基础资产行为。

### 8.2 批次与选择

1. medium 四品种一批，固定 5 worker，实际将有 4 个 item 同时启动。
2. low 使用完全相同的冻结输入再运行一批。
3. 比较 run wall-clock、item median、model/tool/other、views/chart calls/budget rejects、tokens、Pi estimated cost 和结构 gates。
4. 两档都结构完整时选择较快者为默认；low 结构失败时不能仅凭更快选中。
5. 最终默认档位执行一次真实 `visual-analysis-smoke`，输出目录通过 `VISUAL_ANALYSIS_EVIDENCE_DIR` 显式指定；用户反馈中文输出后再追加一次中文真实 smoke。原性能阶段 9 次，加中文补充后总计 10 次。

每批使用独立 SQLite、市场缓存和图片目录；源 DB 始终 readonly。工具输出安全 summary JSON/Markdown，原图和 bulk evidence 位于 gitignored `research/out`。

## 9. 回滚与风险

- **provider 限流/资源峰值**：固定 5 是用户明确选择；若真实运行出现限流，记录证据并保持失败可见，不暗中改成动态并发。回滚通过 revert 本任务变更，而非新增配置旁路。
- **单 item 变慢**：并发只提高吞吐，报告必须同时给出 item median；若总时长下降但单项中位数超过 110 秒，AC2 仍未通过。
- **提示词过短导致结构失败**：恢复必要指令或保留 medium；不得省略保存工具或 viewId 校验。
- **早 finalize/迟到写入**：以并发取消、timeout、late evidence 测试为阻断门。
- **回滚**：无 schema migration，可分别 revert UI、Service worker、Runner v2；旧 run/image 仍按原结构读取。300 秒 item timeout 与单 active run 始终保留。
