# 修复回溯复盘止损不触发

## Goal

修复回溯复盘通过 ArrowRight 推进时读取旧 Paper Trading 快照的问题，确保新设置的止损能够触发，且手动平仓后持仓不会被下一根 K 线复活。

## Background

- 用户报告：设置止损后价格达到止损价却未平仓；随后手动平仓，再推进到下一根 K 线，界面仍显示持仓。
- App 级临时回归已稳定复现两个症状，修复前结果为 `2 failed / 70 skipped`。完整操作序列见 `research/keyboard-stale-paper-repro.md`。
- 根因：`src/ui/App.tsx:646-663` 的键盘监听仅依赖 `paperTrading.active`，设置止损和手动平仓不会重新绑定；`src/ui/use-free-replay-session-lifecycle.ts:335-352` 随后提交旧闭包中的 Paper 快照，导致止损丢失及已平仓持仓复活。
- 按钮“下一根 K 线”使用最新 render 的回调，因此已有按钮和纯函数测试未覆盖该故障。

## Requirements

### R1 — 键盘推进读取最新 Paper 状态

- 每次 ArrowRight 推进都必须读取执行时最新的 Paper Trading 状态，包括新开仓、设置/修改/删除止损、限价单和手动平仓后的状态。
- 以最小范围修正键盘监听的状态绑定，不改变止损价格比较、成交优先级、成交时间、多腿持仓或部分平仓规则。
- 保留跨周期过渡 K 线的精确细周期执行、防历史 OHLC 误触、pending/ended 守卫及异步响应失效机制。

### R2 — 用户路径回归

- 在 `tests/app-free-replay.test.tsx` 覆盖真实 App + ArrowRight 路径，而非只测试纯函数或 hook。
- 覆盖“此前已推进一次 → 设置止损 → 键盘推进到触价 K 线 → 按止损价平仓”。
- 覆盖“手动平仓成功 → 键盘推进下一根 → 持仓保持为空且平仓成交记录保留”。
- 临时 `.scratch` 复现文件在正式测试迁移完成后删除，不留下 DEBUG 用例。

### R3 — 仅修代码

- 用户明确选择只修代码；不直接修改 `data/review.sqlite` 或其他会话数据。
- 不猜测或补写已被旧快照覆盖的止损价、平仓时点和成交历史。当前已有会话在修复后由用户刷新并重新操作。

## Acceptance Criteria

- [x] **AC1 / R1–R2：** 设置止损后使用 ArrowRight 推进，尚未揭示的多头 K 线最低价触及止损时，按既有止损价平仓；按钮路径不回退。
- [x] **AC2 / R1–R2：** 手动平仓成功后使用 ArrowRight 推进，持仓保持为空，对应平仓成交记录不消失。
- [x] **AC3 / R1：** 未触及止损、仅由推进前历史 OHLC 触及止损、跨周期真实触损及 ended 冻结等现有行为均不回退。
- [x] **AC4 / R2：** 两条新 App 回归在当前代码上失败、修复后通过；临时 DEBUG 文件已清理。
- [x] **AC5：** 相关止损、会话生命周期、App 集成测试通过；`npx tsc --noEmit`、构建和全量测试无新增失败。

## Validation

- 新增 ArrowRight 回归：修复前 2 failed，修复后 2 passed；原始临时复现也通过并已删除。
- 相关测试：4 files / 134 tests passed。
- 全量测试：85 files / 790 tests passed；唯一失败为既有 `level-alert-parity` 缺失归档 research pool fixture，与本次改动无关。
- `npx tsc --noEmit`、`npx vite build`、`git diff --check` 通过。
- 规范更新：`.trellis/spec/frontend/hook-guidelines.md` 记录状态型键盘命令的完整依赖契约。

## Out of Scope

- 现有 SQLite 会话的止损或持仓数据修复。
- 下单交互改版、收益/杠杆/滑点/手续费规则调整、行情源切换。
- 与本次旧 Paper 快照无关的 Replay 或图表重构。
