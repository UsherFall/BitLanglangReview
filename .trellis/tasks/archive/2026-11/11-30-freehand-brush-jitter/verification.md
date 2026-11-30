# 自由画笔抖动修复验证记录

## 修复前回归信号

- `tests/app-drawings.test.tsx` 的画笔手势改用真实语义的 bar 时间量化后，旧实现失败：期望草稿保留 `10,120 20,120 40,120`，实际只剩 `300,120`。
- 真实 Chromium 的规则斜线基线：61 个有序输入点，POST 61 点，但只有 39 个不同 time；多个相邻点的重投影 x 完全相同。

## 自动化验证

- `npx vitest run tests/chart-brush.test.ts tests/app-drawings.test.tsx tests/app-drawing-snap.test.tsx tests/drawing-store.test.ts tests/level-alert.test.ts`：65 项通过（随后新增边界用例也分别通过）。
- 最终 brush 定向集合：`tests/chart-brush.test.ts` + `tests/app-drawings.test.tsx` 共 20 项通过。
- `npx tsc --noEmit`：通过。
- `git diff --check`：通过。
- 最终 `npm test`：**798 项测试、86 个测试文件通过**；唯一失败是 `tests/level-alert-parity.test.ts` 在收集阶段读取不存在的既有目录 `.trellis/tasks/archive/2026-10/10-20-anomaly-level-tracker/research/pool`，0 项测试运行。该目录不在本次改动中；Git 历史也显示这些 research 数据曾有意移出索引。未为本任务擅自补 fixture 或跳过测试。
- 全量中的 `app-free-replay` gap-heal 用例首次曾失败，单独重跑通过；最终全量重跑也已通过。

## 真实 Chromium 复验

使用真实 Vite/React/lightweight-charts，API 由确定性 301 根 Candlestick fixture 拦截；临时脚本和截图不进入提交。

| 场景 | 结果 |
| --- | --- |
| 同一条 61 点规则斜线 | 保存 61 点、61 个不同 time（修复前为 39）；路径离理想直线最大垂直偏差约 0.000013px |
| 草稿 → 保存 | `d` 完全一致，无 pointerup 换形 |
| 慢速小范围曲线 | 26 个有序原始点、26 个不同 time |
| 快速拖动 | 保存 7 个有效点，无丢失成空笔画 |
| 有意直角转弯 | 11 个原始点，保留转弯并输出轻度曲线路径 |
| 整笔拖动 | 每个点共享连续 time/price delta；路径平移采样误差约 0.097px |
| 跨周期 | 4 条 brush 均保留，无额外 POST |
| 浏览器异常 | `pageerror` 为空 |

临时证据：

- 修复前：`C:/Users/Fuzz/AppData/Local/Temp/bl-review-brush-before.png`
- 修复后：`C:/Users/Fuzz/AppData/Local/Temp/bl-review-brush-after.png`
- 整笔拖动后：`C:/Users/Fuzz/AppData/Local/Temp/bl-review-brush-after-drag.png`

## 验收结论

R1–R6 与 AC1–AC5 已覆盖；AC6 的定向、类型、diff 和真实浏览器检查通过。`npm test` 的所有可运行测试通过，但整个命令仍被上述既有缺失 fixture 阻断，不能宣称命令本身全绿。
