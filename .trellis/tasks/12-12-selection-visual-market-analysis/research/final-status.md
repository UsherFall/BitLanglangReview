# 当前原型最终状态

## 可用状态

- 选品页热度结果已支持 N=5/10/20 和 AI 行情分析；当前任务面板、取消、逐周期结果与原图弹层已实现。
- Pi SDK 真实视觉 smoke 已通过；模型可自主使用任意整数 1–500 的窗口，图片工具结果、结构化保存和白名单均有真实证据。
- 用户实际运行确认可以正常返回内容。第一次真实运行暴露 120 秒预算不足；修复为 300 秒后，同一 SANTOS 历史锚点真实重放 183 秒完成保存。
- 最新真实榜单运行中 SANTOS/WOO/DYM/JOE 完成，每项均为 6 实看视图、8 次取图调用（含预算拒绝）、1 次保存；平均约 154 秒/品种。ZKC 被取消，三个基础资产未开始。该记录是下一阶段效率优化的基线，不是交易有效性证明。

## 质量证据

- `verification-stage-1-3.md`：领域、无未来窗口、真实 Chromium PNG。
- `verification-stage-4.md`：真实 Pi SDK + 视觉模型 + 自主窗口 + 结构化保存。
- `verification-stage-5.md`：Store/Service/API/取消/预算。
- `verification-stage-6.md`：UI 测试和真实 Playwright DOM smoke。
- `verification-real-item-timeout.md`：真实超时回归与修复。
- 最新修复后聚焦测试为 17 files / 188 tests passed；类型检查、Vite build、diff-check 通过。
- 全量测试仍有既有 localStorage 与缺失归档 pool 失败；失败签名与基线一致，没有在本任务顺带修测试框架。

## 保留限制

- 真实 Pi 模型协议与真实 UI DOM 分别验证；未再消耗模型费用跑“默认 5+基础资产”的完整 UI 当前/历史双锚点任务。
- 当前效率提示词偏谨慎，模型不知道剩余视图预算，普遍用满 6 张并额外触发 2 次预算拒绝。下一阶段应优先调收束策略、预算可见性、输出长度和 thinking level，再考虑并发。
- 独立体验服务最后运行于 `http://127.0.0.1:5174/`，代码 worktree 为 `E:/vibe/bl-review-worktrees/visual-analysis`。后续新对话可直接使用合入主分支的代码，不必依赖该进程。
- 未做历史批量回测、准确率验证、自动交易或窗口根数枚举化。
