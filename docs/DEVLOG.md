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

## 176 · 2026-12-14 · 重写 AGENTS.md（维护期路由版）并修补 UPSTREAM-COMPAT.md

**背景**：项目进入功能冻结后的持续维护期，旧 `AGENTS.md` 基于 0→1 线性 WBS 刷任务模式，缺少维护场景路由、联动修改检查清单与完整验证速查；`UPSTREAM-COMPAT.md` 亦存在与 M14 跨平台 CI 脱节的旧表述。

**变更（仅文档，未改代码）**
- `AGENTS.md`：重写为完全自包含的维护期总入口——声明功能冻结与三大兼容契约（包格式 v2、既有接口/错误码兼容、零外部依赖）；用「4 类触发场景路由表」替代固定通读与 WBS 循环；新增「联动修改不变量表（Coupled-Change Matrix）」；补齐完整仓库地图与 `docs/archive/` 只读规则；浓缩标准验证命令、Node 24 glob 引号/沙箱参数与全部诊断/探针环境变量表。
- `docs/UPSTREAM-COMPAT.md`：§5.1 基线升级动作补上同步 `.github/workflows/cross-platform.yml` 与 `README.md`/`INDEX.md`；§8 更新 CI 集成说明。
- `docs/INDEX.md`：同步最近变更指针。

**验证**
- 人工核对文档结构与相对路径链接；下一步通过 `scripts/check.mjs` 做机器自动链接与一致性校验。

**状态**：`AGENTS.md` 与 `UPSTREAM-COMPAT.md` 更新完成；下一步落地 `scripts/check.mjs`。
