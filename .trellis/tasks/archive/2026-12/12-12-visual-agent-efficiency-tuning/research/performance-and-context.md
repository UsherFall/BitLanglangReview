# 性能、并发与 Pi 上下文机制核查

## 用户已确认的范围

- 当前阶段优先响应速度和流程流畅度，不评价行情方向准确率。
- 同一个 visual-analysis run 内直接硬写 **5 个品种并发**，不提供并发环境变量或档位。
- `bars` 不设置固定菜单，保留任意整数 **1–500** 的安全上限。
- 重新评估纯提示词、Skill、`AGENTS.md` 的适用性，不默认增加更多 Agent 层。

## 真实基线复核

数据源：上一 worktree 的只读 `data/review.sqlite`，run `ee552c55-baee-4273-b1a6-395ad7def616`，Bitget anchor `1797088319030`。四个完成项均为 current `visual-market-analysis-v1`、medium thinking、6 张实看图、8 次取图调用（含 2 次预算拒绝）、1 次保存。

| 品种 | 总耗时 ms | 工具耗时 ms | 非工具耗时 ms | Pi total tokens | Pi 估算 cost |
| --- | ---: | ---: | ---: | ---: | ---: |
| SANTOSUSDT | 187691 | 7401 | 180290 | 22410 | 0.3035052 |
| WOOUSDT | 178516 | 8881 | 169635 | 21686 | 0.2814356 |
| DYMUSDT | 153419 | 9737 | 143682 | 38827 | 0.4194196 |
| JOEUSDT | 98286 | 8413 | 89873 | 21177 | 0.2521576 |

工具耗时来自持久化 `agent_tool` end 事件的 `durationMs` 之和；非工具耗时是总耗时减工具耗时，包含模型与少量宿主开销，不能冒充精确的模型流式耗时。新实现需要单独采集 model/tool/other timing。

四项串行总耗时之和约 618 秒，均值约 154 秒。该样本只作为本次性能验收基线，不构成统计显著性或交易有效性证据。

## 当前代码的并发边界

- `src/server/visual-analysis-service.ts` 在 `executeRun` 中以串行 `for` 循环调用 `processItem`。
- `ActiveExecution` 只有单份 `currentItemId`、`itemController`、`itemTimer`，不能直接用于多个活动品种。
- `assertActive` 依赖上述单份字段；取消和 run timeout 也只 abort 单份 item controller。
- `processItem` 的 render/save 回调闭包已经绑定 runId/itemId；Store 的 view 唯一键包含 runId/itemId/timeframe/bars/anchor，适合按品种隔离。
- `src/server/visual-chart-renderer.ts` 的每次 `render` 创建独立 Page，ticket 使用随机 UUID；`ensureStarted` 共享同一份启动 Promise。它可以复用一个 Chromium/Vite 实例并行渲染多个 Page。
- Renderer 的 `dispose` 必须等待全部 worker 与 Page 结束，不能在第一个失败或取消时提前关闭。
- `src/server/visual-analysis-store.ts` 使用 better-sqlite3 同步写入和 WAL。单进程异步 worker 会交错执行，但 SQLite 写入本身依次发生；无需数据库迁移。
- 单 active run 的 DB partial unique index 与 Service guard 保持不变；本任务只并发同一 run 内的 items。

## 真实性能语料可用性

上一 worktree `E:/vibe/bl-review-worktrees/visual-analysis/` 保留：

- 上述 run 的 SANTOS/WOO/DYM/JOE 原始 PNG、view metadata、工具事件和结构化结果。
- 同一 SQLite `candles` 表中四个品种的 `bitget:<instrument>` 1D/4H/1H/15m K 线缓存，每周期约 269–373 根。
- stage-4 真实 smoke 与 up/down/range/short fixture PNG。

主工作区归档目录没有 gitignored `research/out`，所以新性能工具不能继续硬编码旧任务相对路径。工具应通过显式环境变量接收只读源 DB 和证据输出目录，并冻结输入到当前任务的 gitignored `research/out`。

冻结适配器按原生 instrument/timeframe/anchor 从源库读取 K 线，裁剪任意请求的 1–500 bars；不足时返回真实 warning，不访问交易所。这样不限制模型的窗口选择，同时保证 medium/low 面对同一可用数据。新渲染的相同窗口可与存档 PNG 的 SHA-256 对照。

## Pi 系统提示词、Skill 与 AGENTS.md

核查资料：

- Pi 1.9.0 `docs/sdk.md`、`docs/skills.md`、`docs/configuration.md`、`docs/how-pi-works.md`。
- `examples/sdk/03-custom-prompt.ts`、`04-skills.ts`、`07-context-files.ts`、`12-full-control.ts`。

结论：

1. 当前专用 `ResourceLoader` 返回零 skills/agentsFiles，session 仅注册 `get_kline_chart` 与 `save_market_analysis`，且 `enableSkillCommands:false`。这是明确的隔离与性能边界。
2. Skill 启动时只注入名称/描述，完整 `SKILL.md` 由模型按需读取。为固定双工具流程启用 Skill 会增加路由不确定性及潜在读取轮次，不会天然加快执行。
3. `AGENTS.md` 是注入系统提示词的静态上下文，不是独立推理机制。项目级自动发现还可能把行情规则带入无关编码 Agent 会话。
4. 显式 system prompt 与 AGENTS 内容最终都进入模型上下文；性能差异主要来自指令长度、模型轮次和工具轨迹，不是文件扩展名。
5. 因此保留代码拥有的精简系统提示词、动态工具预算和强类型 schema。若未来仅为维护而外置 Markdown，必须由宿主显式加载，不能恢复自动资源发现。本任务不增加 Skill、AGENTS、prompt-template 命令或子 Agent。

## 实施环境注意事项

主工作区 `package.json` 已声明 `@earendil-works/pi-coding-agent:1.9.0`，但当前 `npm ls @earendil-works/pi-coding-agent --depth=0` 为空。实施开始需用 `npm ci` 恢复 lockfile 依赖并确认真实 import；不得通过切换 SDK 版本解决。

既有全量测试仍有 localStorage/jest-dom 与缺失归档 fixture 的已知失败。性能任务应记录聚焦测试和全量基线对照，不能顺带修改测试框架或宣称全仓绿色。
