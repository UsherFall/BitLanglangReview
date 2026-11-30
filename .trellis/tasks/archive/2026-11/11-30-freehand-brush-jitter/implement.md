# 自由画笔抖动修复执行计划

## 1. 先建立回归信号

- [x] 新增 `tests/chart-brush.test.ts`，用真实语义的 chart mock 覆盖：同 bar 内多个 x、相邻 bar、不等时间间隔、左右外推、空/非法输入、time 与 x 往返。
- [x] 在 `tests/app-drawings.test.tsx` 将自由画笔手势用例改为可切换到真实 bar 量化的 `coordinateToTime`，证明旧路径会把同 bar 点压成相同 time/x。
- [x] 先运行定向测试并记录修复前失败，确保测试能抓住用户问题，而不是继续依赖“1px=1s”的虚假 mock。

## 2. 连续坐标修复

- [x] 新增 `src/ui/chart-brush.ts`，实现 `timeForBrushCoordinate` 及 chart context 类型；只使用 lightweight-charts 公开 API。
- [x] `coordinateForTime` 保留小数秒，不改变旧整数点结果；Free Replay 未揭示 Candlesticks 不作为坐标锚点。
- [x] `pointFromClient` 增加可选连续时间 context；brush pointerdown/move/up 和 brush body drag 接入，其他工具不变。
- [x] 运行坐标 helper 与 App 手势测试，确认同一 Candlestick 内时间和 x 不再塌陷，整笔拖动 delta 连续。

## 3. 轻度平滑渲染

- [x] 安装 `perfect-freehand@^1.2.3`，只导入 `getStrokePoints`。
- [x] 在 `chart-brush.ts` 实现屏幕中心线平滑和 path 生成，覆盖 0/1/2 点、共线、缓慢曲线、急转、重复点、首尾保持。
- [x] `DrawingShape` 的 brush 草稿和已保存形态统一改用固定宽度 `<path>`，配置相同；保留选择、body 拖动、删除、颜色、线宽、圆角和扫描排除。
- [x] 更新 App 测试选择器，断言草稿/保存 path 一致、POST 保留原始点、跨周期 path 一致、旧 brush 可加载和整笔编辑。

## 4. 定向验证与真实浏览器

- [x] 运行定向 Vitest 与 `npx tsc --noEmit`。
- [x] 更新本任务诊断用 Playwright 脚本以读取 path，在真实浏览器重跑同一条 61 点规则斜线；从修复前“39 个不同 time + 重复 x”改善为 61 个不同 time，路径无横向量化阶梯。
- [x] 脚本验证慢速小范围笔画、快速拖动、急转、pointerup 前后形态、整笔拖动、跨周期、pointer capture 和后续 click。修复后截图保存在临时目录，未提交临时产物。

## 5. 全量回归

- [x] 运行 `npm test`：798 项可运行测试全部通过；唯一阻断为既有 `level-alert-parity` 缺失 research/pool fixture，详见 `verification.md`。
- [x] 运行 `npx tsc --noEmit` 和 `git diff --check`。
- [x] 对照 `prd.md` 逐项验收，确认水平线、射线、旧 segment、磁吸、board 和扫描排除无变化。

## 风险文件与回滚点

- **最高风险**：`src/ui/chart-drawing.tsx` 的通用 point 转换不能改变非 brush 行为；按可选 context 隔离。
- **坐标风险**：`chart-brush.ts` 与 `coordinateForTime` 必须以往返用例共同验证，尤其是不等间隔和窗口外推。
- **渲染风险**：polyline→path 会影响测试选择器和命中区域；必须跑 App 交互与真实浏览器，不只检查快照。
- **回滚点 1**：连续坐标完成后可独立验证/还原，尚未引入依赖。
- **回滚点 2**：平滑完成后如手感不合适，可只还原 path/helper 和依赖，保留连续坐标修复。

## 完成记录

实现、全范围质量审查和 frontend spec 更新均已完成；具体命令结果、浏览器指标及既有环境失败见 `verification.md`。
