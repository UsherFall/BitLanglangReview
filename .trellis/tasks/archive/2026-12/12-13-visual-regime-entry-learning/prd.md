# 视觉行情多级别结构识别与完美入场点学习

## Goal

优化视觉行情 Agent 的提示词与示例组织，使其能够：

1. 分别判断 1D / 4H / 1H / 15m 当前可见结构更像 **上涨、下跌、震荡或信息不足**，并准确表达多级别分化，而不是强求所有周期同向。
2. 学习用户在 **回溯复盘（Free Replay）** 中亲自做出的、被用户视为“完美点位”的入场样本，识别这些点位在当时可见图形上的共同结构，并逐步改善候选入场点、入场条件和失效条件的分析。

本任务以判断质量和可审计证据为核心；上一任务的 5 并发、中文输出和响应速度能力必须保持。不是自动交易，也不预先宣传交易收益。

## Stop Decision（2026-12-13）

- 用户明确要求停止本任务并归档，同时将当前功能分支代码合并到 `master`。
- 本任务停止于 **planning**，没有 `design.md` / `implement.md`，没有实施批准，没有修改产品代码或提示词，也没有运行模型质量对照。
- 已完成的成果仅为只读数据核查、样本范围/角色与 anchor 产品决策、3 组代表样本的无未来 4H/15m 研究图。Q3 及后续规划问题仍未解决。
- 归档仅表示按用户要求关闭任务，不表示 Draft Acceptance Criteria 已达成；未来若继续，应新建任务并引用本归档，而不是把本次研究描述为已完成的训练或优化。

## Background / Starting Point

### 当前视觉 Agent

- Runner 与提示词：`src/server/pi-visual-agent.ts`。
- 当前提示词版本：`visual-market-analysis-v2-speed-zh`。
- 当前结构化结果：summary + 1D/4H/1H/15m 的 `up|down|range|unknown`、evidence、viewIds；尚无独立入场点结构。
- 当前能力：任意整数 bars 1–500、每品种 6 视图/8 取图调用、真实 PNG、viewId 校验、固定 5 item worker、中文 summary/evidence/question。
- 上一任务归档：`.trellis/tasks/archive/2026-12/12-12-visual-agent-efficiency-tuning/`。
- 重点阅读其 `research/performance-results.md`、`research/performance-and-context.md`，但不要把上一任务“暂不评价准确率”的范围带入本任务。

### 已确认的回溯复盘数据

主工作区 `data/review.sqlite` 只读核查结果：

- `free_replay_sessions`：5 个 Session。
- `paper_trading_json.trades`：共 68 条已平仓 PaperTrade 记录；没有未平仓 position。
- 当前记录均为 Bitget `BTCUSDT`，Session timeframe 为 4H。
- 入场/出场覆盖约 2020-05-12 至 2021-08-06；样本品种与行情阶段较集中，不能直接宣称可泛化到其他币或当前市场。

关键代码与字段：

- `src/domain/paper-trading.ts`
  - `PaperTrade`: `positionId`、`direction`、`entryTime/entryPrice`、`exitTime/exitPrice`、`positionOpenTime/positionOpenPrice` 等。
  - `PaperLeg.entryTime` 与 `PaperPosition.originTime` 表达不同粒度，不能混用。
- `src/domain/paper-round.ts`
  - 一轮 Position 的 `positionOpenTime/positionOpenPrice` 是图表 position marker anchor；`entryTime` 是首笔 fill 的 FIFO basis。
- `src/server/paper-rounds.ts`：从 Session blob 派生 Paper Rounds。
- `src/ui/free-replay-paper-trading.ts`：实际开平仓点生成与图表标记路径。

因此标签提取前必须让用户确认：所谓“完美点位”究竟对应 **positionOpenTime**、首笔 **entryTime**，还是 UI 上另一组标记；不能由开发者静默猜测。

### 规划续期只读核查（2026-12-13）

- UI 图上的「开」标记明确使用 `positionOpenTime/positionOpenPrice`（`src/ui/free-replay-paper-trading.ts:245-257`）；焦点单“开仓点及之前”的隐藏未来视图也使用同一 anchor（`src/ui/App.tsx:1470-1486`）。
- 当前 68 条 PaperTrade 实际对应 **68 个不同 positionId / Round**，每个 Round 只有 1 条平仓 fill；当前数据没有分批平仓 Round，也没有 `entryTime != positionOpenTime` 或 `entryPrice != positionOpenPrice` 的记录。通用提取逻辑仍须按 R1 处理未来可能出现的加仓和多 fills，但不得把当前 68 条误称为多 fill 样本。
- 49 个 Round 有复盘记录，其中 **19 个已收藏（10 多 / 9 空）**、30 个未收藏；另 19 个 Round 没有复盘记录。已收藏样本的标签分布为：收敛短线 9、收敛反弹 4、承接短线 3、收敛主升 2、突破短线 1。
- UI 对 `starred` 的可见语义仅为「收藏」，代码和数据库没有名为「完美点位」的显式标签。**用户已确认（2026-12-13）：全部 49 个已复盘 Round 都可以作为样本，19 个未复盘 Round 暂不纳入当前语料。**
- **用户已确认样本角色（2026-12-13）**：已收藏及有明确入场逻辑的 Round 作为正样本；「无逻辑」或笔记明确否定入场的 Round 作为交易负样本；“开的点位高了些”这类样本作为弱负 / hard-negative。按当前数据与既有复盘内容，即 **45 个正样本、3 个交易负样本、1 个弱负样本**；不能仅按 starred 或盈亏决定极性，也不能把交易负样本与后续另行设计的“相邻但未入场”非入场负样本混为一类。
- 30 个已复盘未收藏 Round 中，3 个标为「无逻辑」，其中两条笔记明确写着“这种高位突破还是不做”“这里应该做多的”；另有 1 条写着“这个是开的点位高了些”。因此“已复盘”只能确定语料成员资格，不能自动推出“完美入场”极性。
- 上一任务研究确认：`visual-market-analysis-v2-speed-zh` 的既有验证只覆盖性能、中文、流程和结构协议，**没有评价方向准确率、证据语义质量或历史回测**；本任务不能用其性能结果替代质量基线。

## Requirements

### R1 — 建立用户认可且无未来的点位语料

- 原 `data/review.sqlite` 始终只读；提取结果写入当前任务独立 research/out 或隔离数据库。
- 每条样本稳定关联 source、instrument、Session startTime、positionId、direction、入场 anchor、入场价格和原始记录 hash。
- **用户已确认（2026-12-13）**：Round 主入场 anchor 固定为 UI「开」标记的 `positionOpenTime/positionOpenPrice`；各周期只纳入该时刻已经完成的 K 线。未来多 leg Round 的额外 `entryTime/entryPrice` 另存，不与 Round origin 混用。
- 先抽取少量代表样本并重建当时图表，由用户确认标签语义后，再批量提取。3 个代表样本的 4H/15m 无未来图已完成语义复核，见 `research/label-semantics.md`。
- 模型输入只能包含入场 anchor 当时已经完成的 K 线；exitTime、后续走势、收益和“这是完美点位”的标签只能用于训练选择/评估，不得泄露给被测 Agent。
- 明确处理加仓、分批平仓和同一 Round 多 fills，不能把每个 exit fill 都误当独立入场。
- 除正样本外，需要设计相邻但未入场的 hard negatives / 普通非入场点，否则无法判断 Agent 是否“看到哪里都想入场”。负样本策略须经用户评审。

### R2 — 多级别上涨 / 下跌 / 震荡识别

- 四个周期分别判断，允许多级别方向不同；不能用“综合方向”覆盖各周期真实结构。
- 研究并明确可执行视觉语言：高低点抬升/下移、区间重叠、突破与假突破、趋势中的回撤、下跌中的反弹、宽幅震荡与窄幅震荡、结构转换与 unknown。
- 区分“大周期主结构”和“当前局部节奏”，例如日线下跌不排斥 15m 上涨；不能因为短周期反弹就把大周期直接改为上涨。
- evidence 必须引用实际 viewId，并描述当时可见裸 K；不得虚构成交量、指标或未来数据。

### R3 — 从完美点位提炼入场结构

- 先研究用户在完美点位之前能看到什么：所属多周期 regime、趋势/区间位置、回撤或突破形态、附近高低点、入场触发和可解释失效位置。
- 对比至少两种提示词方案，例如“人工提炼规则”与“少量正/负示例 few-shot”；如考虑相似样本检索，必须证明不会把 holdout 或未来信息带入输入。
- 不应把 68 条样本及其结论无差别塞入系统提示词；需要控制上下文长度、样本泄漏和模型机械复述。
- 入场输出的具体 schema 在规划阶段决定。至少应能区分“没有候选入场”和“有条件候选”，给出可审计触发条件与失效条件，而不是只给方向。
- 不把历史完美点位直接背成固定价格，不承诺未来收益，不自动下单。

### R4 — 训练、调参与最终评估隔离

- 将样本划分为用于规则提炼/示例选择的开发集与只用于最终验证的 holdout；优先按时间段隔离，避免同一行情片段同时出现在示例和测试中。
- 当前 `visual-market-analysis-v2-speed-zh` 为基线；候选提示词使用同一批原图/窗口语料对照。
- 至少评估：逐周期 regime 是否符合用户判断、多周期冲突是否合理、完美点正样本是否识别、非入场点是否误报、方向是否相反、入场/失效条件是否有可见证据、viewId 是否合法。
- 入场时间容差（同根 K、相邻一根或其他）和评分 rubric 必须由用户在规划阶段确认；不能由实现者事后选择有利口径。
- 训练/开发集上的提升不能替代 holdout 结果；样本不足时只报告个案与描述性结果，不宣称统计准确率。

### R5 — 兼容与可观测性

- 保持中文摘要和 evidence、5 item worker、自主 bars 1–500、6 视图/8 调用、300 秒 item timeout、取消、原图复查、结构化保存和部分失败行为。
- 新提示词需要独立 version；记录原始输入、样本 split、提示词版本、模型/thinking、耗时、token、Pi 估算费用和全部人工复核结论。
- 真实视觉模型证据不可替代；mock 只用于标签提取、无未来、schema 和调度逻辑。
- 若改动显著增加运行时长或费用，需要同时报告，不得为质量无上限增加取图或上下文。

## Draft Acceptance Criteria

- [ ] AC1：形成用户确认语义的入场语料，稳定回溯到原 Session/positionId；抽取图表无未来，训练与 holdout 隔离。
- [ ] AC2：至少一组正样本与相邻非入场负样本经过用户复核，且分批加仓/平仓不会被误计为多个独立完美入场。
- [ ] AC3：同一 holdout 上完成当前提示词与候选提示词对照，逐周期 regime 与多级别分化按预先批准的 rubric 有改善；不能只展示训练集成功例。
- [ ] AC4：候选策略既能识别 held-out 完美点结构，也能在普通非入场点保持“无候选/等待”，不发生明显全点误报。
- [ ] AC5：入场结论包含方向、触发条件、失效条件、合法 viewId 与中文证据；没有候选时允许明确等待/unknown。
- [ ] AC6：真实模型 smoke 与人工原图复核通过；5 并发、中文、预算、取消、保存和 UI 回归不退化。
- [ ] AC7：报告所有失败与反例，不删除不利样本，不宣传未经验证的胜率、收益或交易优势。

## Out of Scope

- 自动交易、自动下单、修改热度评分或选品排序。
- 模型训练/微调权重；本任务首先研究提示词、示例与可选检索，不默认训练模型。
- 未经评审扩大到全市场历史回测、收益宣传或多模型路由。
- 把 exitTime、未来 K 线或 holdout 标签泄露给被测 Agent。
- 为追求入场识别而取消 unknown、允许无图判断或放宽 viewId 校验。

## Open Questions For Planning

- [ ] Q3a（最高优先级）：如何定义相邻非入场负样本？建议先在同一 Round 附近挖掘候选拐点，排除已有持仓的时段，再由用户复核；不把所有未交易 K 线都自动当坏点。
- [ ] Q3b：入场时间容差按同根 15m、相邻一根 15m，还是其他口径？必须与 anchor 语义和评分 rubric 同时冻结，不能事后选择有利口径。
- [ ] Q4：入场结果需要精确价格、条件区域，还是仅“等待/候选 + 触发/失效条件”？建议先采用条件式表达，避免伪造确定性。
- [ ] Q5：现有多空方向是否都保留，以及用户是否要求只研究做多完美点。
- [ ] Q6：当前样本只有 BTCUSDT/Bitget，holdout 应按哪段时间划分；是否另需少量其他品种仅作泛化验证。
- [ ] Q7：多级别 regime 与入场点学习是否拆为父子任务。若两者可独立验收，建议父任务管样本/总体验收，子任务分别负责 regime 与 entry。

## Handoff To New Conversation

- 本任务已按用户要求停止于 **planning** 并关闭；不要直接恢复实施。
- 用户已确认：49 个已复盘 Round 全部入语料（45 正 / 3 交易负 / 1 弱负），19 个未复盘 Round 暂不纳入；Round 主 anchor 使用 `positionOpenTime/positionOpenPrice` 并严格裁剪完成 K 线。
- 若未来重新启动，应创建新任务并引用本归档的 PRD 与 `research/label-semantics.md`，重新评审 Q3 及后续问题；不要立即修改提示词或运行大规模付费矩阵。
- 任何后续复杂任务仍必须在实施前补齐 design.md、implement.md、implement.jsonl、check.jsonl，并让用户批准最终规划后才能 `task.py start`。
