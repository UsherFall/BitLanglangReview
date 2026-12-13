# 性能验证结果：固定 5 并发与 Runner v2

## 结论

- 同一冻结真实输入上，`visual-market-analysis-v2-speed` 的 medium 与 low 批次均完成 4/4 品种，实际峰值并发均为 4（本批只有 4 个目标项），每项均为 4 张实看图、4 次取图、0 次预算拒绝、1 次保存。
- **最终默认保持 medium**：medium 的四品种 wall-clock 为 **95.093 秒**，低于 low 的 **162.601 秒**。low 的单项中位数更短，但 WOOUSDT 在 low 下推理/输出增加并形成尾延迟；按预先批准的选择规则，以整批总耗时选择 medium。
- medium 相比 v1 串行基线：整批约 **617.912 → 95.093 秒（下降 84.6%）**；单品种中位数约 **165.968 → 80.594 秒（下降 51.4%）**。AC2 的 310 秒/110 秒门均通过。
- 最终第 9 次真实 smoke 通过：4 张真实 Chromium PNG、非预设自主 bars、合法 viewId、短结构化输出、保存并 terminate，耗时 **57.217 秒**。
- 本记录只证明本次小样本的流程和性能结果，不证明统计显著性、方向判断准确率、交易优势或 provider 实际账单。

## 输入与基线

- v1 基线：上一 worktree run `ee552c55-baee-4273-b1a6-395ad7def616`，Bitget anchor `1797088319030`，current v1 + medium、串行。
- 目标品种：SANTOSUSDT / WOOUSDT / DYMUSDT / JOEUSDT。
- 新批次从源 SQLite 只读加载相同 K 线与 24 张存档 PNG；冻结 CandleSource 无网络 fallback，新批次经过真实 `VisualAnalysisRunService + PiVisualAgentRunner + VisualChartRenderer`。
- v1 四项总耗时之和 617.912 秒，均值 154.478 秒，中位数 165.968 秒。此前的“约 154 秒”是均值，不与新批次中位数混用。

## medium / low 对照

| 指标 | v2 medium | v2 low |
| --- | ---: | ---: |
| Run ID | `9b98920b-0e65-4ffb-b0b3-e0ab9606bf3e` | `7c4cd1b6-49b1-4c50-aa1d-ed43ecfd72c1` |
| Run status | completed | completed |
| Wall-clock | **95.093s** | **162.601s** |
| Item median | **80.594s** | **73.408s** |
| Peak item concurrency | 4 / 5 | 4 / 5 |
| Chart calls / successful | 16 / 16 | 16 / 16 |
| Budget rejections | 0 | 0 |
| Views used | 16 | 16 |
| Successful saves | 4 | 4 |
| Total tokens | 97,929 | 96,504 |
| Pi estimated cost | 0.8370376 | 0.8384868 |
| 310s / 110s gates | PASS | PASS |
| 方向准确率评价 | 未执行 | 未执行 |

逐品种：

| 品种 | v1 串行总耗时 | v2 medium | v2 low |
| --- | ---: | ---: | ---: |
| SANTOSUSDT | 187.691s | 84.890s | 46.558s |
| WOOUSDT | 178.516s | 94.990s | 162.488s |
| DYMUSDT | 153.419s | 76.297s | 86.476s |
| JOEUSDT | 98.286s | 74.005s | 60.340s |

low 的 WOOUSDT 使用 26,542 total tokens，其中 output 3,931、reasoning 2,964；medium 的 WOOUSDT 为 24,077 total tokens，其中 output 2,221、reasoning 1,319。本次不重跑、不剔除该尾延迟样本。

## 最终真实 smoke

证据：`research/out/smoke-final/latest-smoke-evidence.json`。

- 模型：`zhanlu/moma/kimi-k3.1-pro`，medium，prompt `visual-market-analysis-v2-speed`。
- 总耗时 57.217 秒；Runner timing：total 57.142 秒、model 33.653 秒、tool 1.938 秒、other 21.550 秒。
- 四个自主非预设窗口：1D/137、4H/167、1H/193、15m/227；4 次取图、0 次预算拒绝、1 次保存，共 10 个工具 start/end 事件。
- summary 288 字符；四周期 evidence 分别为 231/211/194/240 字符，均低于新上限。
- usage：24,167 total tokens；Pi 估算 cost 0.1566864，`totalFromProvider=false`。
- 所有真实 gates 为 true：图片能力、双工具白名单、零资源发现、text+PNG、动态预算、timing/metrics、短输出、原图 hash/尺寸、合法 viewId、四周期保存和 terminate。

原性能阶段的 8 次性能调用 + 1 次 smoke 合计 **9 次新模型调用**；总 token 218,600，Pi 估算费用合计 **1.8322108**。随后因用户实际要求中文输出，追加 1 次中文 smoke，任务最终合计 **10 次新模型调用、243,597 tokens、Pi 估算费用 1.9955104**。以上均不是实际账单。

## 原图抽查

- 人工打开 medium 批次 SANTOSUSDT 4H/200 原图：Bitget/instrument/timeframe/bars/anchor 身份栏清晰，蜡烛与坐标可读，无成交量、指标或未来数据。
- 人工打开最终 smoke BTCUSDT 1D/137 原图：固定 fixture 身份栏清晰，裸 K 可读，无额外面板或标记。
- 所有新批次视图均另经 bytes/SHA-256/PNG 尺寸自动核验，viewId 归属和保存引用 gates 通过。

## AC 对照

| AC | 结果 | 证据 |
| --- | --- | --- |
| AC1 | 通过 | 真实两批峰值均为 4；可控调度测试在 ≥5 项时峰值恰好 5 且不越界。 |
| AC2 | 通过 | medium 95.093s < 310s，item median 80.594s < 110s；low 也达标但未选为默认。 |
| AC3 | 通过 | 两批及 smoke 均为每品种 4 图/4 调用/0 预算拒绝；预算在成功与失败结果中可见。 |
| AC4 | 通过 | schema/测试保持任意整数 1–500，无 enum；最终 smoke 使用 137/167/193/227。 |
| AC5 | 通过（逻辑与真实协议） | 结构保存、viewId、unknown、取消、超时、图片和 UI 聚焦测试通过；未评价方向准确率。 |
| AC6 | 通过 | 可控取消/shutdown/迟到证据测试验证全部底层操作、证据和 worker 完成后才 finalize/dispose。 |
| AC7 | 通过 | 两批真实 Service/Runner/Renderer 与最终真实 smoke；timing、并发、token、估算费用完整。 |
| AC8 | 通过 | 未发生未看图、非法 viewId、缺失保存或结构损坏；方向准确率未纳入验收。 |
| AC9 | 通过 | 中文真实 smoke 的 summary、全部 evidence/question 均含简体中文且 regime 枚举不变；真实 Chromium App DOM 同时展示 BTCUSDT/ETHUSDT 与 2/上限 5，UI route mock 与真实后端并发证据分开记录。 |

## 质量门

- 完整视觉聚焦 Vitest：**14 files / 150 tests passed**。
- 真实 Chromium Renderer integration：**1/1 passed**。
- `npx tsc --noEmit`：通过。
- `npx vite build`：通过。
- `git diff --check`：通过。
- 全量 `npm test -- --reporter=dot`：99 files 中 **90 passed / 8 failed / 1 skipped**；931 tests 中 **811 passed / 119 failed / 1 skipped**，另有 1 个缺失归档 fixture suite。失败签名仍为既有 `window.localStorage.setItem` 和 `.trellis/tasks/archive/2026-10/.../research/pool` ENOENT，无新增视觉失败。

## 保留限制

- 真实批次只有 4 个目标品种，因此真实峰值是 4；固定上限 5 的满载行为由可控并发测试证明。
- low/medium 各只有一批，模型尾延迟可能波动；不得据此宣称 medium 在所有样本上都更快。
- 多活动项 UI 已有真实 Chromium App DOM smoke；其 API/PNG 使用 route mock，只证明界面同时展示多个 running items，不冒充后端并发证据。后端真实重叠仍由 medium/low 两批 Service 运行证明。
- 未执行方向准确率、证据语义质量或历史回测；这些需要后续独立任务。

## 用户实测反馈后的中文与 UI 补充验证

### 环境根因

用户最初没有看到并发，是因为浏览器连接旧 **5174** 服务；该服务来自旧 worktree，仍运行 `visual-market-analysis-v1`。旧运行 `51d41d22-8c32-40f7-8d12-bd53828d1732` 中只有 SANTOSUSDT 为 running，其余均 pending。当前主工作区 **5173** 的模块则包含固定 5 worker 与多活动项 UI。旧任务和旧数据库未被停止或修改。

随后用户在 5173 创建时遇到“热度结果缺少服务端 source/anchor”。直接请求证明：5173 旧进程的实际 `/api/scan?method=heat` 响应缺少 source/anchor，尽管磁盘路由源码已有字段；5174 的响应反而包含字段。根因是 **5173 后端路由处理器未重启**，不是前端筛选或模型逻辑。

仅重启 5173 后，实际响应已验证包含 `source:'bitget'` 和数值 `anchor`，同时加载固定 5 worker 与 `visual-market-analysis-v2-speed-zh`；主库无遗留 active run。旧 5174 进程仍保持运行。

### 用户生产运行复核（不计入上述受控 10 次调用）

- 最新 run `fa2406b9-c520-400c-a26d-8b3c74fb1162`：`visual-market-analysis-v2-speed-zh`，8/8 items completed，run completed，实际 `peakItemConcurrency=5`；5 个首批 item 的 started_at 均落在同一毫秒，随后空位被后续品种补上。
- 该次 8 个品种的综合摘要全部为简体中文，包含多周期趋势/震荡分化描述；没有新增失败。
- 另一次 run `638abbee-8a0e-4cbe-8b43-1b0ca0facea7` 为 partial：7 completed / 1 failed，实际峰值同样为 5，完成项摘要为中文，失败项保持明确失败而没有阻塞其他品种。
- 这些是用户通过实际 5173 UI 发起的生产复核，不属于研究团队执行的受控 10 次性能/中文调用，也不把 usage 混入上述实验费用合计。

### 中文真实 smoke

证据：`research/out/smoke-chinese/latest-smoke-evidence.json`。

- prompt 升级为 `visual-market-analysis-v2-speed-zh`，显式要求 question、summary、evidence 使用简体中文，regime 枚举不变。
- medium，实际耗时 **56.204 秒**；4 张 PNG、4 次取图、0 次预算拒绝、1 次保存。
- 自主窗口：1D/137、4H/173、1H/211、15m/149。
- 摘要、四周期 evidence 和四个 question 均实际包含简体中文，三个新增中文 gates 及全部既有 gates 通过。
- usage：24,997 tokens；Pi 估算 cost 0.1632996，`totalFromProvider=false`。

### 多活动项真实 Chromium UI smoke

证据：`research/out/ui-smoke/manifest.json` 与 `ui-running.png`。

- 实际 App DOM 同时显示 BTCUSDT、ETHUSDT 两张“分析中”卡片，以及“并行分析中 2 / 上限 5”。
- 保存 running、terminal、原图弹层和 700px 响应式共 4 张截图；无 page error 或文档横向溢出。
- 原图弹层的 instrument/timeframe/bars/anchor 与 env 指定的真实 smoke PNG 及其相邻 view JSON 一致，不再把任意 PNG 与静态 BTC/15m/77 元数据混配。
- 这是真实 Chromium + Vite + App DOM 的 route mock，不是付费模型或真实后端并发证据；证据分类在 manifest 中明确记录。

复现命令（只读取已有证据，不调用模型或真实后端；metadata 默认取同名 `.json`，也可用 `VISUAL_ANALYSIS_UI_SOURCE_METADATA` 显式覆盖）：

```bash
VISUAL_ANALYSIS_UI_SOURCE_PNG='.trellis/tasks/12-12-visual-agent-efficiency-tuning/research/out/smoke-chinese/2026-12-13T00-22-14-103Z-f1345408/dcd696f2-07a2-4448-b8bb-4e9d778f8262.png' \
VISUAL_ANALYSIS_UI_EVIDENCE_DIR='.trellis/tasks/12-12-visual-agent-efficiency-tuning/research/out/ui-smoke' \
npx tsx tools/visual-analysis-ui-smoke.ts
```
