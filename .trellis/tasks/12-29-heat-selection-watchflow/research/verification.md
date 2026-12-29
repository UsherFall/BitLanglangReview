# 验证记录：热度连续看图（最终范围）

日期：2026-12-29

> 范围变更：用户先后要求删掉榜单「结论」列，随后指出「开始筛图」图内结论栏仍在；最终已撤掉全部结论系统（逐只认可/淘汰/待定、计数、进度、localStorage 状态）。当前功能只剩币名复制 + 连续看图下一只。

## 自动化检查

- `npx tsc --noEmit`：通过。
- 热度聚焦测试：
  `npx vitest run tests/heat-review.test.ts tests/use-heat-review.test.ts tests/heat-review-drawer.test.tsx tests/heat-scan-results.test.tsx tests/heat-scan-results-visual-analysis.test.tsx tests/app-heat-review.test.tsx`
  结果：6 个文件、32 个测试全部通过。
- 相关回归（扫描结果/快照/面板/符号）：
  `npx vitest run tests/coin-scan-results.test.tsx tests/scan-snapshot-view.test.ts tests/app-scan-persistence.test.tsx tests/coin-scan-panel.test.tsx tests/instrument-symbol.test.ts`
  结果：5 个文件、100 个测试全部通过。
- 全量测试（排除既有环境路径断言）：
  `npx vitest run --exclude tests/bcoin-sync.test.ts`
  结果：116 个文件通过、1 个跳过（117 个）；1107 个测试通过、1 个跳过（1108 个）。
- 已知既有失败：`tests/bcoin-sync.test.ts` 断言期望旧机器路径 `/mnt/e/vibe/bl-review`，当前仓库在 `/mnt/d/haveFun/BitLanglangReview`；该文件本次未修改。
- 全量并发运行中曾出现 `tests/app-tag-management.test.tsx`、`tests/app-scan-persistence.test.tsx` 偶发时序失败；两文件单跑均通过，最终全量也通过。
- `git diff --check`：通过；无新增 localStorage key。

## 真实浏览器 smoke

用本机 Chromium headless（Playwright）访问已运行的 `http://127.0.0.1:5173`，API 用隔离 mock 拦截，不写真实数据。脚本：`.scratch/heat-review-smoke.mjs`（ignored）。

最终结果：

- 榜单表头不含「结论」，页面没有本轮计数/进度条（`.heat-triage-counts` 不存在）；只保留「开始筛图」及排序入口。
- 「开始筛图」打开 ETHUSDT；图内只有位置、币种名/复制、周期、下一只、关闭，没有「结论」文字或认可/淘汰/待定按钮。
- 列表与图内复制得到 `ethusdt`，按钮显示「已复制」；切到下一只 BTCUSDT 后复制反馈复位。
- 「下一只」在浮层内切到 BTCUSDT，再切到 SOLUSDT，不关闭浮层、不触发 `/api/scan`，并请求对应 Bitget K 线。
- 到 SOLUSDT（末尾）时「下一只」变为禁用的「已到末尾」，不回绕。
- 刷新后不恢复浮层、也不保留任何结论/进度；重新「开始筛图」从 ETHUSDT 开始。
- 1600×1000 与 1366×900 视口下浮层均在视口内，无横向溢出；页面无脚本错误。
- 截图（ignored）：`.scratch/heat-review-list.png`、`.scratch/heat-review-drawer.png`、`.scratch/heat-review-drawer-1366.png`。

## 独立审查回归

早期 verdict 版审查发现并修复过 3 项（前后端 savedAt 差异、复制旧请求覆盖、末尾剩余未看数）；在用户要求撤掉 verdict 后，三者对应的逻辑/测试/文案已一并删除。最终版无 verdict、无进度持久化、无「结论」UI。

## 资金面 + 市场温度补充验证

- `npx tsc --noEmit`：通过。
- `tests/capital-flow-badge.test.tsx` + 热度/快照相关聚焦测试：38 个测试通过；覆盖「资金面」命名、按显示快照 anchor 请求、与市场温度同时展示。
- 真实浏览器中显示「资金面：回暖」与「市场温度 / 热市」，候选与连续看图不变；未产生 `/api/scan` 请求。
