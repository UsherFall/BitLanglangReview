# 执行计划：回溯复盘焦点单结果视图

## 实施顺序

- [x] **1. 先补/改 App 回归测试。** 在 `tests/app-free-replay.test.tsx` 覆盖：开关两个方向均零视口重定位且完整时间戳序列不变；三个回合中查看结果只保留本单开/平点；眼睛可显式恢复全部，再次查看结果会重新过滤。
- [x] **2. 移除剪刀开关定位并稳定时间轴。** 删除 `FreeReplayChart` 中 `focusCutoffMs` 改变时的 `setVisibleRange` effect；隐藏区保留空白时间位，`setData` 首尾和补白由截至游标的固定 timeline 决定。保留严格揭示边界、磁吸边界和右缘翻页闸。
- [x] **3. 接通结果视图。** 主按钮在退出隐藏态时同时切到 `focusPoints`；更新主按钮与 Focus 下眼睛按钮的文案、`aria-pressed` 和局部状态命名。保持首次 Focus、切周期、回光标定位不动。
- [x] **4. 更新既有用例。** 将跨周期、换单、退出 Focus、结束复盘等流程中的旧「显示开仓点后的 K 线」查询改为「查看本单结果」，不放宽原断言。
- [x] **5. 更新前端契约。** 实施完成后更新 `.trellis/spec/frontend/component-guidelines.md`：开关不再锚定；查看结果自动只留本单两点；眼睛是显式全部标记覆盖。
- [x] **6. 最终检查。** 审查 diff 只包含本任务前端、测试、spec 与任务文档，无 Dataset/服务端改动。

## 验证命令

```bash
npx vitest run tests/app-free-replay.test.tsx tests/free-replay-paper-trading.test.ts tests/free-replay-chart.test.ts
npm test
npx tsc --noEmit
git diff --check
```

重点人工核对（如可运行 dev server）：进入/退出开仓前视图时画面不跳；结果视图只保留本单两点；眼睛恢复全部后再次查看结果仍回到本单两点。

## 风险与回滚点

- **视口回归**：不要误删 Focus 初次锚定、切周期锚定或 Cursor 舒适区跟随；只删除剪刀 cutoff 的专用 effect。
- **未来泄露**：不要把 `visibleCandles` 换成完整 `renderedCandles`；点集和 series 必须继续使用同一揭示边界。
- **状态串联**：只有「查看本单结果」自动切本单点集；进入隐藏态不强制改眼睛状态，避免破坏用户浏览历史的偏好。
- **测试误放宽**：跨周期用例仍有合法 Focus 重锚，不能把其中的视口断言一并删除。
- **回滚**：还原 `src/ui/App.tsx` 与对应测试/spec 即可，无数据或协议回滚步骤。
