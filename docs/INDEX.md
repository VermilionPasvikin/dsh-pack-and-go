# 文档索引

## 当前状态（2026-12-23）

- 生命周期：**外围特性冻结 · 上下文等价随宿主受控演进**（`dsh-pack-and-go@0.4.0`、SPEC v2.2、包格式 v2；双轨生命周期见 SPEC §7 / ADR-0025 / ADR-0026 / ADR-0027）。
- 已发布状态：npm `0.3.2` 已发布；`0.4.0` 发布材料就绪（待执行 [RELEASE.md](RELEASE.md) §2–§4 的 `npm publish` 与 `v0.4.0` tag）；`v0.3.2` tag 已推、dsh-market 已收录；开发期 M0–M14 全部完成（见 [archive/TASKS-M0-M14.md](archive/TASKS-M0-M14.md)）；Phase 1 `SPEC v2.0`、Phase 2A 上游契约防线、Phase 2B `DESIGN.md`、Phase 2C `TEST-CASES.md v2.1` 与 **Phase 3 核心重构（DEVLOG 198–203，`SPEC §8` 的 `G-1 ~ G-6` 全部销账关闭）** 均已闭环。
- 宿主兼容基线：DSH `0.3.0-rc.4`（17 个监控契约包基线 `0.3.0-rc.4.json`；本地 Windows 真实宿主全链路探针 + 三道完备性防线通过，[检出报告](compat/reports/detect-0.3.0-rc.4.md)；历史 `0.3.0-rc.1` [检出报告](compat/reports/detect-0.3.0-rc.1.md)/[修复记录](compat/reports/fix-0.3.0-rc.1.md) 保留）；`engines.dsh`: `>=0.2.0 <0.4.0`，`engines.node`: `^24.22.3 || >=26.13.1`。
- 下一步：Phase 3 已全部闭环并完成验收收口（DEVLOG 198–203），`G-1 ~ G-6` 全部由代码重构与自动化测试销账；`docs/TEST-CASES.md` §1~§4 的 101 条用例中 100 条为 `✅ 已就绪`（真实自动化载体）、仅 `P-08` 保留为 `👁️ 人工基线`。待用户 `git push` 触发云端 `0.3.0-rc.4` 双平台 `host-boot` 复验（历史全绿记录为 `0.3.0-rc.1`，2026-12-14，run `49310527234`；`0.3.0-rc.4` 本地 Windows 实测通过，尚未云端复验）与新版 `upstream-watch`（双检查），并待完成 `P-08` 明暗主题 / 双语人工视觉基线核查；发布侧用户按 [RELEASE.md](RELEASE.md) 执行 `npm publish` 与 `v0.4.0` tag 推送；`UPSTREAM-COMPAT` 双轨自更新手册（三道防线 + D0–D6 + R1–R6）按 [UPSTREAM-COMPAT.md](UPSTREAM-COMPAT.md) 执行例行巡检。
- 未决项：origin 缺历史 tag `v0.2.2`（本地有，不影响当前发布）。
- 最近变更：见 [DEVLOG.md](DEVLOG.md) 204（DSH `0.4.0-rc.1` 巡检轨道 β 第 1–4 步：追加 `ADR-0027` 并升版 `SPEC.md` 至 v2.2，归类第 66 种事件 `environment/change` 为 `LOCALIZE_ENV`，定义 `workspace` v3 多目录与导出高级选项默认项；基线暂保持 `0.3.0-rc.4` 待 Step 2–4 代码适配与验证后冻结）。

## 活文档地图（Active Docs）

| 我想知道 | 去哪看 | 维护规则 |
|---|---|---|
| 自动化路由、红线、验证命令与联动清单 | [../AGENTS.md](../AGENTS.md) | 随维护流程更新 |
| 当前状态、基线版本与下一步 | [INDEX.md](INDEX.md)（本文件） | **唯一原地更新状态位** |
| **DSH 宿主更新检出-修复-回归手册（D0–D6 · 三道完备性防线 · 双轨自更新闭环 · R1–R6）** | [**UPSTREAM-COMPAT.md**](UPSTREAM-COMPAT.md) | 增减宿主依赖或上下文载体时必同步（§2 17 契约包对照表） |
| **发布与渠道同步手册（npm / dsh-market）** | [**RELEASE.md**](RELEASE.md) | 每次发版同步 |
| 需求规格与 `.dshpack` v2 契约 | [SPEC.md](SPEC.md)（v2.2，随宿主演进经 ADR 受控迭代） | 仅经 ADR + 升版修改 |
| 技术设计与架构规范（对齐 SPEC v2.1；含需求追溯、导入/导出决策树、单趟管道与 3×3 权限矩阵） | [DESIGN.md](DESIGN.md) | 随实现同步 |
| 架构决策记录（含顶部速查索引） | [DECISIONS.md](DECISIONS.md)（ADR-0001~0027） | 只追加，不删原文 |
| 黑盒用例与跨平台 CI 矩阵 | [TEST-CASES.md](TEST-CASES.md)（v2.1，含 EQ/决策树/3×3 权限矩阵覆盖表与 G-1~G-6 派工单） | 随回归用例补充 |
| 维护期开发日志（175 起） | [DEVLOG.md](DEVLOG.md) | 只追加，编号递增 |
| 维护期活跃工单池 | [TASKS.md](TASKS.md) | 仅登记跨会话专项 |
| 项目简介与安装使用说明 | [../README.md](../README.md) | 随发版与公开用法同步 |

## 历史归档区（`docs/archive/`，只读）

> 以下文件记录 0.1.0–0.3.2 开发过程，**不代表现行实现**；AI 除追溯历史原因外默认不读、绝不修改。

- 开发日志封存：[archive/DEVLOG-001-174.md](archive/DEVLOG-001-174.md)
- 开发期里程碑清单：[archive/TASKS-M0-M14.md](archive/TASKS-M0-M14.md)
- 阶段验收与基线表：[archive/ACCEPTANCE.md](archive/ACCEPTANCE.md)、[archive/FINAL-REPORT.md](archive/FINAL-REPORT.md)、[archive/IMPORT-BEHAVIOR-TREE.md](archive/IMPORT-BEHAVIOR-TREE.md)
- 开发期一次性过程稿：`archive/CODE-REVIEW.md`、`archive/PLAN-FIX-01.md`、`archive/FIX-PLAN-02.md`、`archive/IMPORT-REDESIGN.md`、`archive/UI-REVAMP.md`、`archive/TEST-PLAN.md`
