# 开发日志（DEVLOG · 维护期）

> 只追加，不改写历史；每次提交一条，编号连续递增。
> **开发期归档（001–174，0.1.0 → 0.3.2，2026-11-10 ~ 2026-12-14）**：已原样封存至 [archive/DEVLOG-001-174.md](archive/DEVLOG-001-174.md)（覆盖 M0–M14 全部实现、跨平台验证、npm 0.3.2 发布、dsh-market 收录、文档对齐与头部反馈入口）。

## 175 · 2026-12-14 · 文档系统冷热分层与大文件瘦身

**背景**：项目结束 0→1 开发、转入持续维护阶段，对 `docs/` 执行冷热分离与长文档索引化，降低 AI 自动化维护时的上下文噪音与误读过期方案风险。

**变更（仅文档，未改代码）**
- 建立 `docs/archive/` 只读归档区，移入 6 份开发期一次性过程稿（`CODE-REVIEW.md`、`PLAN-FIX-01.md`、`FIX-PLAN-02.md`、`IMPORT-REDESIGN.md`、`UI-REVAMP.md`、`TEST-PLAN.md`）与 3 份阶段快照/早期基线表（`ACCEPTANCE.md`、`FINAL-REPORT.md`、`IMPORT-BEHAVIOR-TREE.md`）。
- 分卷封存：`docs/DEVLOG.md`（001–174）原样归档至 `docs/archive/DEVLOG-001-174.md`，现行 `docs/DEVLOG.md` 从 175 起专记维护期记录；`docs/TASKS.md`（M0–M14）原样归档至 `docs/archive/TASKS-M0-M14.md`，现行 `docs/TASKS.md` 转型为轻量维护工单池。
- `docs/DECISIONS.md`：顶部新增 ADR-0001~0023 状态速查索引表（原文未改动）。
- `docs/SPEC.md`：将顶部 10 层历史变更摘要（v0.2–v1.9）后置至文末附录，开篇直入现行冻结规格；标题去掉「暂名」。
- `docs/INDEX.md`、`docs/DESIGN.md`、`docs/TEST-CASES.md`、`README.md`：同步活文档地图、归档区链接，并移除 `README.md` 中易漂移的硬编码测试总数。

**验证**
- `git status -s` 核对文件重命名与改动仅限文档；无源码变更。

**状态**：文档冷热分层与瘦身完成；下一步重写 `AGENTS.md` 并修补 `UPSTREAM-COMPAT.md`。
