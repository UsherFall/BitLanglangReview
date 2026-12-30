# Workspace Index - Fuzz

> Journal tracking for AI development sessions.

---

## Current Status

<!-- @@@auto:current-status -->
- **Active File**: `journal-1.md`
- **Total Sessions**: 27
- **Last Active**: 2026-12-30
<!-- @@@/auto:current-status -->

---

## Active Documents

<!-- @@@auto:active-documents -->
| File | Lines | Status |
|------|-------|--------|
| `journal-1.md` | ~655 | Active |
<!-- @@@/auto:active-documents -->

---

## Session History

<!-- @@@auto:session-history -->
| # | Date | Title | Commits | Branch |
|---|------|-------|---------|--------|
| 27 | 2026-12-30 | 删除主升浪候选与标线监控两个选品方法 | `690b015`, `7d7cb45` | `master` |
| 26 | 2026-12-29 | 交易复盘支持只看开仓点前 K 线 | `b9db427` | `master` |
| 25 | 2026-12-13 | 停止视觉入场学习规划并归档 | - | `feat/visual-agent-efficiency-tuning` |
| 24 | 2026-12-13 | 视觉行情 Agent 并发与中文输出优化 | `ce0247d`, `75c6258` | `feat/visual-agent-efficiency-tuning` |
| 23 | 2026-12-12 | 选品页视觉行情分析原型 | `7dad2af` | `master` |
| 22 | 2026-12-12 | 优化回溯复盘焦点单结果视图 | `bd1bcb9` | `master` |
| 21 | 2026-12-07 | 个人交割单自动增量续拉 | `288a4d0` | `master` |
| 20 | 2026-11-30 | 修复自由画笔抖动与轻度平滑 | `5c89914` | `master` |
| 19 | 2026-11-30 | 修复回溯键盘推进旧持仓快照 | `d74d9c1` | `master` |
| 18 | 2026-11-27 | 修复跨周期误触止损并恢复合并持仓 | `956d654` | `fix/replay-coarse-stop-correction` |
| 17 | 2026-11-26 | 修复回溯切周期开仓前视图 | `1a689c3`, `877a9d1`, `e9e3b11` | `master` |
| 16 | 2026-11-24 | 画线新增自由画笔 | `5e39b27`, `e00af7f`, `883e2f4` | `master` |
| 15 | 2026-11-23 | BTC 回放研究与活跃度扫描升级 | `97a9f96`, `08d54ac` | `research/btc-2020-05-12-review` |
| 14 | 2026-11-14 | 结束复盘切周期保留单子开仓定位 | `490f3a3`, `5153d66` | `master` |
| 13 | 2026-11-14 | 修复回溯复盘100%平仓浮点尘仓 | `ac85732`, `9556fb7` | `fix/replay-duplicate-close` |
| 12 | 2026-11-10 | 回溯复盘结束与恢复复盘 | `7a24f8e`, `06e803a` | `feat/replay-end-review` |
| 11 | 2026-11-05 | 完成架构深化全部七项交付 | `9e627a6`, `665ad0d`, `d4e55a1`, `81896b4`, `720367d`, `9f771a2`, `4c78c8d` | `feat/architecture-deepening` |
| 10 | 2026-11-05 | 修复回溯复盘 StrictMode K 线空白 | `d4e55a1`, `52d4748` | `fix/replay-candlestick-regression` |
| 9 | 2026-11-04 | 回溯复盘侧栏列表自适应 + 模拟单库交互 + 切周期视图回右缘 | `9c3cbce`, `5813069`, `16ea543`, `f31793d` | `master` |
| 7 | 2026-11-03 | 回溯复盘行情源可选 + K线缓存洞回填与自愈 + 模拟交易权益制 | `cde0c3d`, `4f2ced8` | `master` |
| 6 | 2026-11-02 | 回溯复盘标记层对齐交割单复盘 + 会话切换面板跟随 | `84b48f1`, `1fd7cff` | `master` |
| 5 | 2026-10-28 | 复盘图表画线与步进体验修复 | `f227862`, `ccb9e7e`, `41c03c7` | `master` |
| 4 | 2026-10-22 | 画线跨周期可见性回归修复 + 标线监控端到端验证 | `5952104` | `master` |
| 3 | 2026-10-22 | 修复 Bitget later K线未收盘bar进入缓存 | `f565490` | `master` |
| 2 | 2026-10-21 | 选品正名「主升浪候选」+ 新增「标线监控」视图 | `d0541d7`, `2b8570b` | `master` |
| 1 | 2026-10-21 | 修复 Bitget K线翻页两处死角（老锚点空图 / later 首根丢失） | `f2aa379` | `master` |
<!-- @@@/auto:session-history -->

---

## Notes

- Sessions are appended to journal files
- New journal file created when current exceeds 2000 lines
- Use `add_session.py` to record sessions