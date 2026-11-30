# 键盘推进读取旧 Paper 快照：复现记录

## 用户症状

- 已设置止损，价格达到止损价后没有平仓。
- 随后手动平仓，再推进到下一根 K 线，界面仍显示持仓。

## 现有证据

- `data/review.sqlite` 的 BTCUSDT / `2021-02-28 12:00` 会话保存为 1H、cursor=`1617490800`、progress=`1617494400`。
- 当前 Paper 仍有 `position-38`，唯一 leg 没有 `stopPrice`，`nextId=40`，没有该仓位的平仓 fill。这与“设止损/平仓被旧快照覆盖”一致，但不能仅凭数据库推断用户原始止损价。
- 修复前聚焦测试：`free-replay-paper-trading`、`free-replay-order-execution`、`free-replay-session-lifecycle`、`app-free-replay` 共 132 个用例通过，说明已有按钮路径与纯函数测试未覆盖键盘 stale closure。

## 根因链

1. `src/ui/App.tsx:646-663` 的 `keydown` effect 依赖 `paperTrading.active`，而非完整 `paperTrading`。
2. 开仓、设置/修改止损、手动平仓都不改变 `active`，因此事件监听器继续持有此前 render 的 `revealNextFreeReplayCandle`。
3. `956d654` 之后，`src/ui/use-free-replay-session-lifecycle.ts:335-352` 的普通 reveal 直接读取闭包里的 `paperTrading`，再由 `commitReveal` 用计算结果替换当前 Paper 状态。
4. 所以键盘 ArrowRight 可以把设置止损前或手动平仓前的 Paper 快照重新提交：止损消失/不触发、平仓后持仓复活。
5. 按钮“下一根 K 线”使用最新 render 的 prop，因此已有按钮测试无法发现此问题。

## 可重复反馈回路

临时文件：`.scratch/replay-stale-closure.test.tsx`（从 `tests/app-free-replay.test.tsx` 复制，仅添加两个 `DEBUG-STALE` 用例；实施时迁移为正式测试并删除临时文件）。

运行：

```bash
npx vitest run .scratch/replay-stale-closure.test.tsx -t "DEBUG-STALE" --reporter=verbose
```

修复前结果：2 failed / 70 skipped。

### 用例 A：止损不触发

1. 5m Replay 从 10:00 开始；开始模拟交易并以 100 市价做多。
2. 点击按钮推进到 10:00 K 线，使键盘 effect 以“有持仓、无止损”重新绑定。
3. 设置止损 95；UI 已出现“改仓1止损”。
4. 用 ArrowRight 推进到 10:05 K 线，其 low=94，应触发 95 止损。
5. 预期：产生 -50 USDT 平仓记录，持仓为空。实际：没有该成交，旧持仓和无止损状态被重新提交。

### 用例 B：手动平仓后复活

1. 同样开仓并先点击按钮推进一次，使键盘 effect 持有开仓快照。
2. 点击“市价平仓”；UI 已回到“市价开仓”。
3. 用 ArrowRight 再推进。
4. 预期：仍为“市价开仓”，无持仓。实际：回到“市价加仓/市价平仓”，已平仓位复活。

## 最小修复方向

让键盘监听在每次 `paperTrading` 变化后重新绑定（最小依赖修正为跟踪完整 `paperTrading`），确保 reveal 闭包读取最新 Paper。正式回归必须走 App + ArrowRight，而不只测 hook 或纯函数；保留现有按钮、跨周期精确执行和 ended 冻结测试。

## 修复后记录

- 正式测试迁移到 `tests/app-free-replay.test.tsx`；两条用例均在修复前失败，在 `App.tsx` 依赖从 `paperTrading.active` 改为完整 `paperTrading` 后通过。
- 原始 `.scratch` 反馈回路修复后也为 2 passed，随后已删除；无 DEBUG 残留。
- 根因类别：测试覆盖缺口 + 变更传播遗漏。此前跨周期修复把 Paper 更新改为提交捕获快照，但已有测试只走按钮，没有覆盖 App 键盘订阅的依赖收缩。
- 预防：`hook-guidelines.md` 已加入 stateful shortcut command 的完整依赖/latest-ref 契约和真实键盘回归要求。无需架构重构或数据修复。
- 验证：相关 4 个测试文件 134 passed；`npx tsc --noEmit`、`npx vite build`、`git diff --check` 通过。全量 790 tests passed / 85 files passed，唯一 suite 失败仍是既有 `level-alert-parity` 缺少归档 research pool fixture。
