# 验证记录：回溯复盘焦点单结果视图

## 行为验收

- AC1：通过。`hides candles after the focused order open point and restores them` 在首次 Focus 锚定后清空视口 mock，两个方向都断言完整 `setData` 时间戳序列逐项不变，并恢复点击前的 timeRange；模拟 `setData` 同步范围通知，验证零新增 earlier/later。隐藏后点集只剩本单开点，平仓点不借空白时间位泄露。
- AC2：通过。既有严格开仓边界、右缘翻页闸和未来隐藏用例全部保持通过。
- AC3：通过。新增三回合用例选择中间单，查看结果后 primitive 点集严格为 `position-2#open` + `fill-2#close`。
- AC4：通过。眼睛可显式恢复六点；再次经隐藏态查看结果会重新过滤为本单两点，按钮名称同步验证。
- AC5：通过。新增用例继续切到 15m，等待目标周期真实渲染后仍只有本单两点；既有换单、退出 Focus、active/ended 跨周期用例保持通过。

## 真实浏览器定位闭环

首次实现只删除显式定位，用户复查仍会移动。用独立 headless Chrome 打开真实 dev server，在 Focus 落地后记录 `getVisibleRange` / `getVisibleLogicalRange`：

1. 初版点击隐藏后 logical range 从 `349→649` 变成 `199→499`；拦截两个视口 API 均无调用，确认是 full `setData` 的内部更新，而不是业务代码重新锚定。
2. 只稳定时间戳仍不够：LWC 会按最后一根真实蜡烛改变 base index。第一次恢复又触发 `mode=earlier`，数据从 701 增至 851，造成二次位移。
3. 最终实现在 `setData` 前抑制范围事件并登记 earlier/later 去重范围，随后用 `restoreViewportTimeRange` 恢复原时间范围。logical 优先恢复实测仍会偏一根，因此这里必须 timeRange 优先。
4. 最终两个方向实测点击前后均为 timeRange `1621814400→1626134400`、logicalRange `648→948`，新增 Candlestick 请求为 0。

`timelineCandles` 仍用于保持完整时间戳序列和空白占位；primitive 点集显式按 `revealBoundary` 过滤。临时 `__DEBUG_replayChart` 探针、CDP 脚本和 headless Chrome 均已清理。

## 命令结果

| 命令 | 结果 |
| --- | --- |
| `npx vitest run tests/app-free-replay.test.tsx tests/free-replay-paper-trading.test.ts tests/free-replay-chart.test.ts` | 3 files / 115 tests 全通过 |
| `npx tsc --noEmit` | 通过，无输出 |
| `git diff --check` | 通过，无输出 |
| `npx vitest run --exclude tests/level-alert-parity.test.ts` | 86 files / 806 tests 全通过 |
| `npm test` | 86 files / 806 tests 通过；唯一失败套件为下述既有研究数据依赖 |

当前 Node v26.15.0 下 jsdom 测试需要临时 `NODE_OPTIONS=--localstorage-file=<temp-file>`，否则所有 App 用例会在既有 `window.localStorage.setItem` 处失败。本次仅在命令环境传入临时文件，没有修改项目配置。

## 既有全量套件阻断

`tests/level-alert-parity.test.ts` 在收集阶段读取：

```text
.trellis/tasks/archive/2026-10/10-20-anomaly-level-tracker/research/pool
```

该目录不存在，触发 `ENOENT: scandir`；这是归档研究脚本所需的批量数据，不是本次修改路径。未生成、提交或伪造这批数据，也未为本任务修改无关测试。

