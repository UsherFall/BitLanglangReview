# 验证记录：删掉主升浪候选与标线监控（2026-12-30）

## 交付摘要

- 选品界面只留「热度」：`CoinScanPanel` 无方法下拉、无 shrink 参数；「品种（加密/股票）」切换保留，仅记录偏好并随 heat 快照恢复，不改变热度池；help 文案如实说明「按品种筛选待后续任务」。
- 服务端：`/api/scan` 删除 `watch`/`shrink` 分支（落 400 `Unsupported scan method`）；`heat` 接受 `crypto|equity` 并把请求 scope 写入快照；`box` 不变；`CoinScanService` 只保留 box。
- 删除：`src/domain/coin-scan.ts`、`src/domain/level-alert.ts`、`src/ui/coin-scan-rows.ts`、`CoinScanResults`、`demotedCoins`/`drawTarget`/选品页旧 level-drawer、`scan-active-method`；保留 heat 筛图抽屉 `board="scan"` 画线、复盘/回放画线、龙头币。
- 快照 heat-only：`SCAN_SNAPSHOT_METHODS=['heat']`；`scan_snapshots` 新表 `check (method='heat')`；旧三方法表构造时事务内重建并只保留 heat 行；`readScanSnapshots` 静默忽略旧 shrink/watch 键（不报 malformed）。
- 文档：`CONTEXT.md` + `.trellis/spec/**` 同步（`coin-scan.md` 694→约 300 行重写）。
- 测试：删除 6 个旧专属测试文件；重写 8 个（服务端 4 + 前端 4）；fixtures 精简为 heat-only；`app-heat-review` 新增「切品种不关筛图/下次扫描用 equity」用例；`app-heat-review`/`app-visual-analysis` 去掉旧方法选择；`tools/visual-analysis-ui-smoke.ts` 去掉方法选择，等「扫描时间点」。

## 自动检查

- `npx tsc --noEmit` → **exit 0，0 errors**（最终树）。
- 聚焦测试（合并服务端+前端，最终树）：
  `npx vitest run tests/coin-scan-panel.test.tsx tests/use-scan-workspace.test.tsx tests/scan-snapshot-view.test.ts tests/app-scan-persistence.test.tsx tests/app-heat-review.test.tsx tests/heat-review.test.ts tests/heat-review-drawer.test.tsx tests/use-heat-review.test.ts tests/heat-scan-results.test.tsx tests/app-visual-analysis.test.tsx tests/scan-routes.test.ts tests/scan-snapshot.test.ts tests/scan-snapshot-store.test.ts tests/scan-scope.test.ts tests/box-brace-service.test.ts tests/box-brace.test.ts`
  → 16 files passed，162 tests passed（新增 `app-heat-review` 用例后该文件 4 passed；最终 oriented 全量见下）。
- `npm test`（最终树，含新增用例与文档修正）：**114 passed | 1 skipped (115 files)，1023 passed | 1 skipped (1024 tests)，exit 0**；无失败（此前日志里的 `bcoin-sync` Windows 路径断言本次也通过）。
- `npx vitest run tests/app-heat-review.test.tsx`（新增用例后）：4 passed（原 3 + 新增「切品种保持筛图浮层并用 equity 扫下一次」）。
- `npx vite build` → exit 0（138 modules transformed；仅验证编译，不含提交）。
- `git diff --check` → exit 0。
- 独立验收代理 verifier：**PASS**，无必须修功能缺陷；提出的 4 处文档准确性问题已修（box 80 根+paging、metadata 降级表述、测试覆盖清单收窄），并新增 AC3 筛图抽屉保持用例。

## 真实服务 + 浏览器（非 mock；dev server 5173 已在跑，Vite 自动重载新代码）

- `GET http://127.0.0.1:5173/api/scan/snapshots` → 200，`snapshots` 只有 `heat`（真实旧库已迁移，旧 `shrink`/`watch` 行被删）；现有 heat 快照 `scope='crypto'`。
- `GET /api/scan?method=shrink` → 400 `{"error":"Unsupported scan method"}`；`method=watch` → 400 同上；`method=heat&scope=bogus` → 400 `Invalid scan parameters`。
- Playwright 脚本 `.scratch/verify-scan-heat-only.mjs`（3 个场景全过，`LIVE_SCAN_HEAT_ONLY_OK`）：
  - A 真实 dev server + 真实 SQLite：选品面板无「主升浪候选」「标线监控」、无方法 select、无数字参数输入、有 1 个「扫描时间点」输入、有「加密/股票」和行情源按钮、有诚实范围提示；真实 heat 快照恢复（`选品结果 · 活跃度`）；进入选品 `/api/scan?` 请求数 0；点「股票」后结果仍在、无 page error、无 `/api/scan`、按钮选中股票。截图 `.scratch/scan-heat-only.png`。
  - B 路由 mock：`scope='equity'` 的 heat 快照水合后恢复「股票」选中与结果，不自动扫描。
  - C 路由 mock：旧 `shrink`/`watch` 快照键被静默忽略、无「部分上次扫描结果无效」、不自动扫；点「股票」后点「扫描」，唯一请求 query 为 `?method=heat&scope=equity&source=bitget`，结果出现，无 page error。

## 独立验收（verifier，只读）

- AC1–AC8 全部 PASS；无必须修缺陷。
- 已采纳并修复：`coin-scan.md`/`CONTEXT.md` 中 box 窗口错误（2×200 → 80 根 + `allowPaging:true`）、metadata 故障表述反转、box 测试覆盖被高估（收窄为真实覆盖并注明既有缺口）、新增「切品种保持筛图浮层」App 用例。
- 可延后：少量源码/测试注释仍提「距线/level drawer/main-rally」（不影响功能/编译）；hydrate 与首次 scan 并发的旧边界（旧实现同样存在，未改）。

## 未运行 / 说明

- `tests/bcoin-sync.test.ts` 曾为既有基线失败（Windows 路径断言），本次全量运行已通过；无新增失败。
- `tools/visual-analysis-ui-smoke.ts` 已做 2 行适配（未运行整套 UI smoke；实际浏览器 smoke 见上）。
- 快照迁移会删除旧 shrink/watch 行（按设计；仅缓存数据）。

## 工作区卫生

- 无关脏文件保持未暂存/未提交：`vite.config.ts`（既有 alt-review 入口改动）、`alt-review.html`、`src/alt-review/`、`analysis/`、`public/`、`浪浪山寨山地图.html`。
- `.scratch/` 脚本/截图/日志未跟踪，不进提交。
