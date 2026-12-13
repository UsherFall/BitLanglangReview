# 执行计划：视觉行情 Agent 响应速度与 5 并发优化

## 实施原则

- 先为 Runner 指标和 Service 生命周期建立可控测试，再上固定 5 worker；真实付费验证放在逻辑回归之后。
- 不启用 Skill/AGENTS 自动发现，不改 bars 1–500、6 视图、8 调用、300 秒 item timeout、30 分钟 run timeout或单 active run。
- 原性能阶段真实验证共 **9 次新模型调用**：medium 4 + low 4 + 最终 smoke 1；用户反馈后追加 **1 次中文真实 smoke**，任务最终合计 **10 次**。不再自动进行选择性重跑。
- mock 只验证调度/预算/取消/竞态；真实并发、真实看图和保存必须由真实 Service + Pi + Chromium 证据确认。
- 既有全量测试失败按基线对照，不顺带修 localStorage/jest-dom 或缺失归档 fixture。

## 1. 环境与基线

- [ ] 在主工作区执行 `npm ci`，确认 `@earendil-works/pi-coding-agent@1.9.0` 可导入，package-lock 无漂移。
- [ ] 阅读并遵守 `implement.jsonl` 中的 server/frontend/cross-layer specs 与 `research/performance-and-context.md`。
- [ ] 运行修改前聚焦测试并记录既有全量失败签名；不启动或中断用户复盘服务。
- [ ] 确认上一 worktree 源 DB 可只读打开，四个目标 item、PNG 与 K 线缓存完整；不修改源库。

**验证**：

```bash
npm ls @earendil-works/pi-coding-agent --depth=0
npx vitest run tests/pi-visual-agent.test.ts tests/visual-analysis-service.test.ts tests/visual-analysis-panel.test.tsx --reporter=dot
```

**回滚点**：仅依赖恢复和研究记录，无产品代码变更。

## 2. Runner v2、预算可见性与指标

- [ ] 扩展 `tests/pi-visual-agent.test.ts`：question 必填与长度、bars 仍无 enum 且 1/17/77/333/500 可用；成功/失败结果中的 max/used/remaining budget；重复缓存视图只增加 call；预算拒绝 error code；summary/evidence 上限。
- [ ] 增加 assistant message start/end 的 modelMs、toolMs、total/otherMs 与 chart/save/budget-rejection 指标测试；覆盖取消时未完结区间。
- [ ] 将提示词升级为 `visual-market-analysis-v2-speed-zh`：四周期优先、具体歧义才追加、简短输出、6/8 预算和保存即终止；question、summary、全部 evidence 明确使用简体中文，regime 保持英文枚举；不加载 Skill/AGENTS，不增加语言硬拒绝。
- [ ] 给取图工具增加 `question`，成功/失败 content/details 回显同一预算结构；Renderer 请求仍只使用 timeframe/bars。
- [ ] 保存 schema 将 summary/evidence 上限收紧到 1200/600，保留四周期、viewId 与 unknown 校验。
- [ ] Service 的 `agent_session` 事件持久化 timing/metrics；不把认证或图片 base64 写入证据。

**验证**：`npx vitest run tests/pi-visual-agent.test.ts tests/visual-analysis-service.test.ts --reporter=dot`。

**回滚点**：Runner 变更独立，可恢复 v1 提示词和工具结构；尚未修改调度。

## 3. 固定 5 worker 与生命周期

- [ ] 先写并发回归：至少 6 个可控 pending items，gate 持有前 5 个，断言真实峰值恰好 5；释放一个后第 6 个才开始，始终不超过 5。
- [ ] 覆盖多 item 同时 running、单项失败继续、每 item 独立 timeout、run timeout abort 全部、用户取消 abort 全部并取消 pending、shutdown 等待全部完成。
- [ ] 覆盖不同 item 同 timeframe/bars 的 viewId/PNG/usage 不串写；late evidence 全部在 run finalize 前落库；Renderer dispose 只在最后执行。
- [ ] 将 `ActiveExecution` 改为 item execution Map + peak counter，使用稳定 queue 和 `Promise.allSettled` 等待所有 worker。
- [ ] 保留 render/save 闭包的 run/item identity 检查；每 item 使用自己的 controller/timer，run cancel/timeout 遍历 abort。
- [ ] tracked evidence 在对应 worker 结束前等待，所有 worker settled 后才 finalize、dispose Renderer、释放 active slot。
- [ ] 添加固定常量 `VISUAL_ANALYSIS_ITEM_CONCURRENCY = 5`，不增加环境变量；添加生产默认 baseline mappings 不变的注入 seam 测试。

**验证**：`npx vitest run tests/visual-analysis-service.test.ts tests/visual-analysis-store.test.ts tests/visual-analysis-routes.test.ts --reporter=dot`。

**回滚点**：Service worker 可独立 revert；Store schema 不变。

## 4. 多活动项 UI 与快照

- [ ] `progress` 新增 `activeItems` 和 `itemConcurrencyLimit`，保留 legacy `currentItemId/currentInstrument`。
- [ ] run/item 事件记录 limit、活动数与实际 peak；终态 snapshot 不伪造实时 peak。
- [ ] `VisualAnalysisPanel` 展示全部 running instruments 和“N / 上限 5”，保留原轮询、取消、卡片、原图弹层与 stale-response 规则。
- [ ] 测试多个 running、全部完成、取消失败恢复、窄屏布局不因活动列表产生文档横向溢出。

**验证**：`npx vitest run tests/visual-analysis-panel.test.tsx tests/app-visual-analysis.test.tsx tests/visual-analysis-routes.test.ts --reporter=dot`。

**回滚点**：API 仅 additive，UI 可独立恢复原单活动提示。

## 5. 离线性能重放工具

- [ ] 新增 `tools/visual-analysis-performance-replay.ts`，通过显式 env 接收源 DB/run ID/输出目录，不硬编码旧 worktree或旧任务输出路径。
- [ ] 源 DB 使用 `readonly,fileMustExist`；核验 source run、四个 item、原始 view hash 和 K 线身份，所有运行输出写入独立目录。
- [ ] 实现冻结 CandleSource：相同已完成 K 线服务任意 1–500 bars，历史不足给 warning，禁止网络 fallback；接入真实 VisualCandleWindowReader。
- [ ] 使用真实 VisualAnalysisRunService + PiVisualAgentRunner + VisualChartRenderer，注入空 baseline mappings 仅用于该工具，保持生产默认不变。
- [ ] 报告 run wall-clock、item median、model/tool/other、调用数、预算拒绝、实际并发、usage 和 Pi estimated cost；区分真实图片/保存 gates 与语义准确率（后者不评）。
- [ ] 给冻结窗口、源库只读、四项目标、报告指标和禁止网络写单元测试。
- [ ] 将 smoke 的证据根目录改为 `VISUAL_ANALYSIS_EVIDENCE_DIR` 显式可配且提供安全默认，避免引用不存在的旧任务目录。

**验证**：`npx vitest run tests/visual-analysis-performance-replay.test.ts tests/visual-candle-window.test.ts tests/visual-chart-renderer.test.ts --reporter=dot` 和 `npx tsc --noEmit`。

**回滚点**：工具与测试独立，不影响在线 Service。

## 6. 真实 medium/low 性能批次

- [ ] 逻辑门全过后，用同一显式模型 `zhanlu/moma/kimi-k3.1-pro` 跑 medium 四品种批次；确认 4 个 item 真实重叠、真实 PNG、保存、viewId 和独立 SQLite。
- [ ] 不评价方向准确率，但任一未看图、结构缺失、非法引用、提前 finalize 或浏览器残留都先修复并记录。
- [ ] 用相同冻结输入跑 low 四品种批次，生成 medium/low 对照报告和总耗时/单项中位数/费用对照。
- [ ] 选择结构完整且更快的一档为默认；若 AC2 未达标，返回提示词/流程调整，不通过隐藏失败或缩短 timeout 验收。

**计划命令（路径显式传入，不写认证）**：

```bash
VISUAL_ANALYSIS_PROVIDER=zhanlu \
VISUAL_ANALYSIS_MODEL=moma/kimi-k3.1-pro \
VISUAL_ANALYSIS_THINKING_LEVEL=medium \
VISUAL_ANALYSIS_REPLAY_SOURCE_DB='<readonly-source-db>' \
VISUAL_ANALYSIS_REPLAY_SOURCE_RUN_ID='ee552c55-baee-4273-b1a6-395ad7def616' \
VISUAL_ANALYSIS_REPLAY_OUTPUT_DIR='.trellis/tasks/12-12-visual-agent-efficiency-tuning/research/out/performance-medium' \
npx tsx tools/visual-analysis-performance-replay.ts
```

low 批次仅改变 thinking 和输出目录。两批合计 8 次调用；基础设施失败与模型失败均保留原始证据。

**回滚点**：若 low 结构失败，默认保留 medium；若 v2 整体失败，可恢复 v1 并保留调度修复。

## 7. 最终真实 smoke 与全量质量门

- [ ] 用选定默认档位执行 1 次真实 `tools/visual-analysis-smoke.ts`，验证自主非预设 bars、实际 PNG、预算回显、短输出、合法 viewId、保存与 terminate。
- [ ] 核对原性能阶段 9 次与用户反馈后的中文 smoke 1 次，任务真实调用总数为 10；在最终记录明确区分原 v2 英文证据与 v2-speed-zh 中文证据。
- [ ] 用真实 Chromium App DOM route-mock smoke 同时展示两个 running instruments 与 2/上限 5；manifest 明确其不证明真实后端并发，原图元数据与 env 指定的 PNG/view JSON 一致。
- [ ] 运行视觉聚焦回归、真实 Chromium renderer integration、类型检查、构建、whitespace。
- [ ] 运行全量 `npm test` 与既有失败基线对照，不修改无关测试框架。
- [ ] 记录 `research/performance-results.md`：两批原始证据链接、AC2 数值、默认 thinking 选择、限制与费用口径。

**聚焦回归**：

```bash
npx vitest run \
  tests/pi-visual-agent.test.ts \
  tests/visual-analysis-service.test.ts \
  tests/visual-analysis-store.test.ts \
  tests/visual-analysis-routes.test.ts \
  tests/visual-analysis-panel.test.tsx \
  tests/app-visual-analysis.test.tsx \
  tests/heat-scan-results-visual-analysis.test.tsx \
  tests/visual-analysis-domain.test.ts \
  tests/visual-candle-window.test.ts \
  tests/visual-chart-renderer.test.ts \
  tests/visual-analysis-performance-replay.test.ts \
  tests/heat-scan-results.test.tsx tests/coin-scan-panel.test.tsx tests/scan-routes.test.ts \
  --reporter=dot

VISUAL_ANALYSIS_CHROMIUM=1 npx vitest run tests/visual-chart-renderer.integration.test.ts --reporter=verbose
npx tsc --noEmit
npx vite build
git diff --check
npm test
```

**完成阻断条件**：真实并发未发生、AC2 未达标、真实 smoke 未通过、取消/超时/迟到证据回归失败、bars 变成 enum，或以 mock/语义准确率宣称替代真实流程证据，均不得报告完成。
