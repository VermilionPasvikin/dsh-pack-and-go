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

## 177 · 2026-12-14 · 升级 npm run check 为全量语法与防漂移门禁（scripts/check.mjs）

**背景**：`package.json` 原先手写 60 余个 `node --check` 极易漏掉新增文件，且文档版本号、DSH 基线与 CI 版本号缺乏自动一致性校验。

**变更**
- 新增 `scripts/check.mjs`（零外部依赖）：
  1. 自动递归扫描 `src/`、`scripts/`、`tests/` 全部 `.js`/`.mjs` 文件执行 `node --check`（本次覆盖 80 个文件）；
  2. 校验 `package.json` 版本号与 `README.md` / `docs/RELEASE.md` / `docs/INDEX.md` 一致；
  3. 校验 `docs/SPEC.md` 标题版本与 `README.md` / `docs/INDEX.md` 一致；
  4. 校验 `docs/compat/baseline/*.json` 最新基线版本与 `.github/workflows/cross-platform.yml`（`@deepseek-ai/dsh@<ver>`）及 `README.md` / `docs/RELEASE.md` / `docs/INDEX.md` 一致；
  5. 校验 `AGENTS.md`、`README.md`、`docs/INDEX.md`、`docs/UPSTREAM-COMPAT.md` 中所有本地相对链接无死链（本次检查 56 条）。
- `package.json`：`scripts.check` 改为 `node scripts/check.mjs`（自动接入现有三平台 GitHub Actions CI）。
- `docs/INDEX.md`：更新最近变更指针。

**验证**
- `npm run check` → `[check] OK: 80 个 JS/MJS 语法通过 | 版本 0.3.2 | SPEC v1.9 | DSH 基线 0.2.2-rc.5 | 56 个文档链接有效`（exit 0）。
- `node --test --experimental-test-isolation=none "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs" "tests/compat/**/*.test.mjs"` → **304 项 / 294 通过 / 0 失败 / 10 跳过**。

**状态**：防漂移门禁已落地；下一步新增上游 DSH 契约定时巡检 Action。

## 178 · 2026-12-14 · 新增上游 DSH 契约定时巡检 Action（upstream-watch.yml）

**背景**：插件进入持续维护期且外部用户报障少，DSH 上游升级导致的静默破坏需依靠自动化提前预警。

**变更**
- 新增 `.github/workflows/upstream-watch.yml`：每周一 02:00 UTC 定时及支持 `workflow_dispatch` 手动传参（`target` 默认 `auto`），复用现有零依赖脚本 `scripts/compat/check-upstream.mjs`，在退出码为 `1`（检出到契约变化）或 `2`（执行错误）时上传 `upstream-report.json` / `upstream-check.log` 工件并输出 `::error::` 告警，引导按 `docs/UPSTREAM-COMPAT.md` §4–§6 处理。
- `docs/INDEX.md`：更新最近变更指针。

**验证**
- `npm run check`：通过（80 个 JS/MJS 语法 + 版本/SPEC/基线一致性 + 56 个文档链接全绿）。
- 未验证：GitHub Actions 云端实际触发运行需推送到远端后在 Actions 页手动 `workflow_dispatch` 确认（按纪律未自动 `git push`）。

**状态**：维护期 AGENTS.md、文档冷热分层、防漂移门禁与上游巡检 Action 全部落地完成。

## 179 · 2026-12-14 · 修复 compat tarball 解压切片哈希并重冻 0.3.0-rc.1 基线

**背景**：巡检发现 `parseTarGz` 返回解压缓冲偏移，但 freeze/check 对未解压 `.tgz` 切片计算 sha256，导致基线逐文件签名无效；同时完成 DSH 0.3.0-rc.1 契约基线冻结。

**变更**
- `scripts/compat/lib/tar.mjs`：新增 `parseTarGzArchive()` 返回 `{ buffer, entries }`，`parseTarGz()` 复用并保持旧签名。
- `scripts/compat/freeze-baseline.mjs` / `check-upstream.mjs`：改用解压后 buffer 按条目偏移切片计算文件 sha256。
- `tests/compat/tar.test.mjs`：覆盖解压缓冲与条目偏移一致性。
- 新增 `docs/compat/baseline/0.3.0-rc.1.json`（14 个契约包 / 440 文件），保留旧 `0.2.2-rc.5.json`。

**验证**
- 定向 compat 测试与网络 compat 25/25 通过；`check-upstream` 对新基线返回 `changed:false`。基线冻结后的文档/CI 基线漂移在 devlog 182 统一收敛。

**状态**：兼容工具缺陷已修复，0.3.0-rc.1 基线已冻结。

## 180 · 2026-12-14 · 修复会话标题兜底事件识别

**背景**：`src/host/catalog.js` 标题兜底只监听 `session/rename`，而 DSH 两版实际写入为 `session/title`，导致无 `sessionQuery` 时标题兜底失效。

**变更**
- `src/host/catalog.js`：`titleFromEvents` 同时识别 `session/title` 与 `session/rename`，取最新标题。
- `tests/unit/catalog.test.mjs`：新增 `session/title` 用例并保留旧 `session/rename` 兼容覆盖。

**验证**
- `node --test tests/unit/catalog.test.mjs` 通过；全量回归见 devlog 181/182。

**状态**：标题兜底事件兼容修复完成。

## 181 · 2026-12-14 · 适配 DSH 0.3.0 会话契约与 SQLite 边界

**背景**：DSH 0.3.0-rc.1 将工作目录事件改为 `workspace-root/change {cwd, host?}`、新增 `origin='side'/'rewind'`、提供可选 SQLite 会话存储；同时修复巡检发现的 CLI 工作区路径大小写比较与客户端进度条 TDZ 缺陷。

**变更**
- 工作目录：`src/core/session-rewrite.js` 同时改写 `working-directory/change` 与 `workspace-root/change`，剥离新事件远端 `data.host`；`repair` 保留 host；`src/core/import-pack.js` 在跨平台或 cwd 重定位时触发改写。
- 谱系：`src/host/commands.js` 导出 fork 链连带 `side`/`subagent`，不自动拉 `rewind` 旧父（显式勾选仍导出）；`src/host/rebuild.js` 保留源 `isSeeded`/`delegationDepth`/`origin`/`agentPreset`/`parentSession`。
- SQLite 边界：新增 `src/core/sqlite-routing.js`；Host/CLI 导出对 SQLite 托管会话全量报错、混选跳过（`--strict` 中止）；`listCatalog` 返回 `nonExportableIds`；导入 `skip` 不写孤儿、`overwrite` 写盘前拒绝；新会话仍写 JSONL；客户端置灰/禁用并标注，导入冲突显示「不可覆盖（SQLite 存储）」。
- 既有缺陷：`src/cli/index.js` 工作区路径 canonical 比较（Windows 忽略大小写）；`src/client/client.js` 将 `STAGE_LABELS`/`taskProgressView` 移入 factory 作用域，修复进度条 TDZ。
- 测试：补充 `session-rewrite`/`commands`/`rebuild`/`import-pack`/`cli`/`client-render` 用例。

**验证**
- 宿主 Node 24.22.3 全量测试 329 / 319 pass / 0 fail / 10 skipped；网络 compat 25/25；CDP 导出/导入流程无控制台异常；D4 探针 LIST/REBUILD/EXPORT/IMPORT/CMD/FOLLOW 通过（详见 `docs/compat/reports/fix-0.3.0-rc.1.md`）。

**状态**：DSH 0.3.0 运行时契约适配与缺陷修复完成；引擎/CI/文档收尾见 devlog 182。

## 182 · 2026-12-14 · 升级 DSH 0.3.0 引擎声明、CI 与联动文档收尾

**背景**：完成 DSH 0.3.0-rc.1 适配后的联动同步，消除版本/基线与文档漂移。

**变更**
- 声明/CI：`package.json` `engines.dsh >=0.2.0 <0.4.0`、`engines.node ^24.22.3 || >=26.13.1`；`cross-platform.yml` test/host-boot Node 24.22.3、host-boot `@deepseek-ai/dsh@0.3.0-rc.1`；`upstream-watch.yml` Node 24.22.3。
- 文档：新增 ADR-0024，SPEC 升 v1.10；同步 README、RELEASE、INDEX、DESIGN、UPSTREAM-COMPAT、TEST-CASES、AGENTS；新增 `docs/compat/reports/fix-0.3.0-rc.1.md` 并更新 `detect-0.3.0-rc.1.md` 修复后状态。

**验证**
- `npm run check` 0 漂移 0 死链通过；全量 329/319 pass/0 fail/10 skip；网络 compat 25/25；`check-upstream` 对 0.3.0-rc.1 基线 `changed:false`；`npm pack --dry-run` 43 files；未触发云端 CI（未 push）。

**状态**：DSH 0.3.0-rc.1 适配与收尾完成。

## 183 · 2026-12-14 · 修正 0.3.0-rc.1 修复报告断链与文档口径

**背景**：核验 devlog 179–182 产出时，检出 1 处相对路径断链及 2 处历史/未推送状态的文档口径偏差。

**变更（仅文档，未改源码）**
- `docs/compat/reports/fix-0.3.0-rc.1.md`：修复 `[ADR-0024](../DECISIONS.md)` 断链为 `../../DECISIONS.md`。
- `docs/RELEASE.md`：恢复 0.3.2 / 0.3.1 历史发布摘要段落的实际兼容性口径（`>=0.2.0 <0.3.0` / `Node >=22.15`），并注明当前主干的 0.3.0 引擎声明将在下次发版随新版本号发布；`## 0. 前置条件` 保持当前主干基线 `0.3.0-rc.1`。
- `README.md`：明确 Linux 真实 DSH `0.3.0-rc.1` `host-boot` CI 已配置待推送触发（当前仅 Windows 本地 D4 探针实测通过），避免与未 push 状态矛盾。
- `docs/INDEX.md`：同步最近变更指针至 183。

**验证**
- `npm run check` 通过（语法、版本/SPEC/基线一致性与文档链接全绿）；人工核对 `docs/compat/reports/fix-0.3.0-rc.1.md` 相对路径目标 `docs/DECISIONS.md` 存在。

**状态**：文档细节修正完成，工作区干净可推送触发远端三平台 CI 与 `host-boot`。

## 184 · 2026-12-14 · 修复宿主归组路径大小写折叠与自检探针互斥并补全基线校验

**背景**：跨平台 CI 专项审计检出 3 处代码与测试缺口：① `src/host/index.js` 启动归组修复对所有平台无条件 `.toLowerCase()`，在 Linux 大小写敏感文件系统上可能误合并同目录不同大小写工作区；② `DSH_PACK_AND_GO_SELFTEST_*` 探针采用 `else if` 互斥分支（导致组合探针被短路）、导入/导出探针未走生产入口 `importPack`/`exportAllSessions`，且无 `TEMP` 环境变量时会把 `mover-selftest.log` 写进当前工作目录；③ `tests/compat/cli.test.mjs` 仅硬编码校验旧基线 `0.2.2-rc.2.json`。

**变更**
- `src/host/index.js`：抽取 `normalizeWorkspacePathKey`（仅 `win32` 按小写折叠，POSIX 保留大小写）与 `repairWorkspaceGrouping`；抽取 `runSelftestProbes` 按 `IMPORT → EXPORT → REBUILD → LIST → FOLLOW → CMD → DONE` 因果顺序串联执行，导入/导出探针直接复用生产入口 `importPack` 与 `exportAllSessions`，`logLine` 默认写 `os.tmpdir()/mover-selftest.log` 并支持 `DSH_PACK_AND_GO_SELFTEST_LOG` 隔离文件。
- `tests/unit/host-index.test.mjs`（新增）：覆盖 `normalizeWorkspacePathKey`、`repairWorkspaceGrouping`（Linux 区分大小写 / Windows 折叠）与 `runSelftestProbes` 全链路串联不短路。
- `tests/compat/cli.test.mjs`：遍历校验 `docs/compat/baseline/*.json` 全部基线快照结构与 64 位十六进制 sha256 签名，并将联网同版本复检对齐到 `0.3.0-rc.1`。
- `docs/INDEX.md`：更新最近变更指针至 184。

**验证**
- `node --test --experimental-test-isolation=none "tests/unit/host-index.test.mjs" "tests/compat/cli.test.mjs"` 通过；全量套件（含 `DSH_COMPAT_NETWORK=1`）332 项 / 323 通过 / 0 失败 / 9 跳过。

**状态**：宿主自检与路径归一修复完成；下一步落地跨平台 CI 双向工件接力与双宿主 `host-boot`。

## 185 · 2026-12-14 · 升级跨平台 CI 为双宿主双向迁移包接力、tgz 交付态与 Node 26 矩阵

**背景**：原先 `cross-platform.yml` 存在 4 项覆盖盲区：① 未运行 `tests/compat` 且未覆盖 `engines.node` 声明的 Node 26；② 未校验 `npm pack` `.tgz` 脱离源码树的真实安装与 CLI `bin`；③ 缺少「Windows 真机打包 ↔ Linux 真机解包」的跨机工件接力；④ `host-boot` 仅在 Ubuntu 空 `DSH_HOME` 启动并硬等 `timeout 90`，未在 Windows 验证宿主挂载、也未在真实宿主中验证跨平台迁移包导入投影与命令执行。

**变更**
- 新增 `scripts/ci/cross-pack-fixture.mjs`（零依赖）：执行 `npm pack --pack-destination`、在仓库外临时目录安装 `.tgz` 核验 `files` 白名单/`exports`/CLI `bin` 往返，并在当前 OS 真实文件系统上生成全特征 v4 `.dshpack`（含中文空格目录、`workspace-root/change {cwd, host}`、`working-directory/change`、`deliverables/presented`、`permission/preset: auto`、`origin: 'side'` 连带，以及 POSIX 下的非法字符/保留名/大小写冲突/可执行位/越界软链）。
- 新增 `scripts/ci/run-host-boot.mjs`（零依赖）：跨平台驱动一次性 `DSH_HOME` 安装 `.tgz`、启动真实 DSH 宿主串联执行 `IMPORT → EXPORT → REBUILD → LIST → FOLLOW → CMD`，监测 `SELFTEST-DONE` 后清理整棵子进程树（Windows `taskkill /T /F`），并严格断言无 `pending`/`*-FAILED`/`CORRUPT_SESSION`、导入会话 `formatStatus:"current"` + `hasProjections:true` + `agentAvailable:true`、`/mover list` 执行成功及磁盘事件改写/文件名净化正确（单次耗时从 90s 降至 ~15s）。
- `.github/workflows/cross-platform.yml`：`test` 矩阵扩为 `ubuntu (Node 24.22.3 + Node 26.x)`、`macos (Node 24.22.3)`、`windows (Node 24.22.3)` 并补跑 `tests/compat` 与 `.tgz` 交付态自检，上传 `win32`/`linux` 夹具包；`host-boot` 扩为 `ubuntu-latest <= win32 pack` 与 `windows-latest <= linux pack` 双向交叉验证矩阵。
- `docs/TEST-CASES.md`、`AGENTS.md`、`README.md`、`docs/INDEX.md`：同步跨平台 CI 矩阵说明、仓库地图与最近变更指针。

**验证**
- `npm run check`：`84 个 JS/MJS 语法通过 | 版本 0.3.2 | SPEC v1.10 | DSH 基线 0.3.0-rc.1 | 59 个文档链接有效`。
- `npm pack --dry-run`：43 files（`scripts/ci/*` 与 `tests/*` 未混入发布包）。
- 本机真实 Windows DSH `0.3.0-rc.1` 实测 `cross-pack-fixture.mjs` + `run-host-boot.mjs`（同平台重定位包与模拟 Linux 跨平台包两轮）：均在 ~15s 内一次性通过全部 6 项宿主探针与 NTFS 文件名/大小写冲突净化断言。
- 未验证：GitHub Actions 云端 `ubuntu-latest (Node 24.22.3 / 26.x)`、`macos-latest`、`windows-latest` 实际排队运行结果（按纪律未自动 `git push`）。

**状态**：跨平台 CI 方案 A 全部落地并完成本地真宿主验证，可推送触发云端工作流。

## 186 · 2026-12-14 · 准备 0.4.0 npm 发布（版本与发布文档联动）

**背景**：DSH 0.3.0-rc.1 适配、工作目录/origin/SQLite 边界与跨平台 CI 已落地并推送（devlog 179–185），准备下一版 npm 发布。

**变更**
- `package.json`：版本 `0.3.2` → `0.4.0`（DSH 0.3.0 适配 + Node 引擎最低要求提升，按 0.x 语义化升 minor）。
- `README.md`：安装/本地 `.tgz`/状态区版本号与 0.4.0 行为变更说明；测试命令补上 `tests/compat`。
- `docs/RELEASE.md`：标题、§0.1 本次发布要点、历史发布摘要、前置版本、unpublish/deprecate、tag 与 engines 说明升级至 0.4.0。
- `docs/INDEX.md`：版本与发布状态、下一步同步；`docs/DESIGN.md`/`docs/TEST-CASES.md` 状态与 CI 小节口径同步。

**验证**
- `npm run check` 通过（84 个 JS/MJS、版本 0.4.0、SPEC v1.10、基线 0.3.0-rc.1、61 个文档链接）；全量测试 332 项 / 322 通过 / 0 失败 / 10 跳过（`DSH_COMPAT_NETWORK=1` 时 323 通过 / 9 跳过；网络 compat 25/25）；`npm pack --dry-run` 43 files；实际产物 `dsh-pack-and-go-0.4.0.tgz`（189262 bytes，sha256 `3AED78CBF96FBFB8EC65D4744F962E1CA9843AB1B3199735AF0D8E725538A5B0`）。
- 云端 `cross-platform` run `49310527234`（a5deee1）全绿：`test` 4 个矩阵（Ubuntu Node 24.22.3/26.x、macOS、Windows）+ `host-boot` 双向（Ubuntu <= win32 pack、Windows <= linux pack）全部 success；本地 npm `whoami` 返回 E401（需用户登录后执行 publish）。

**状态**：0.4.0 发布材料就绪，待用户 `npm publish` 与 `v0.4.0` tag。

## 187 · 2026-12-22 · 重构需求规格至 SPEC v2.0 并确立 ADR-0025

**背景**：v1.10 规格仍带有过期的 0.2.1-rc.5 调研草稿与「实现顺序（CLI 阶段待定）」，增量要求堆在 `FR-8` 末尾；宿主 0.3.0 的上下文面已扩展，且同平台跨机器、未分组会话、置顶/归档与 CLI/Web UI 导出存在口径缺口。本阶段仅做需求规格重构，为下一阶段 `DESIGN`/`UPSTREAM-COMPAT`/核心代码重构建立可证伪基线。

**变更**
- `docs/DECISIONS.md`：顶部速查索引为 ADR-0017 补充二标注「由 ADR-0025 扩展至同平台跨机」，末行追加 ADR-0025 索引；文末追加 ADR-0025（背景 / 决定 / 选项与取舍 / 后果 / 关联），记录双轨生命周期、Native-Origin Equivalence 模型（EQ-1~EQ-5 与五类策略）、四项拍板补完与 SPEC What / UPSTREAM-COMPAT How 分层。
- `docs/SPEC.md`：升版至 v2.0 并重构为 §0–§8 + 附录：北极星与生命周期、EQ-1~EQ-5、DSH 0.3.0 基线（存储域/Header/65 事件）五类策略分类总表、S1–S6 场景与矩阵、完整 FR-1~FR-16、线框与 NFR-1~NFR-6.6、`.dshpack` v2 契约（`pinned`/`archived`/`parentSessionId`/`origin` 可选字段，schemaVersion 仍为 2，双向兼容）、按 EQ 重构的验收标准、§7 规格自演进协议、§8 如实登记 `0.4.0` 待对齐的 G-1~G-4、历史 ADR 索引与 v0.2–v2.0 演进史；删除过期调研草稿与实现顺序章节。
- `README.md`：spec 徽章、文档表与状态区同步 SPEC v2.0（状态区指向 SPEC §8 待对齐增量）。
- `docs/INDEX.md`：状态日期与 SPEC 版本更新；下一步加入「基于 SPEC v2.0 §8 差项推进下一阶段 DESIGN/UPSTREAM-COMPAT/代码重构」（保留 0.4.0 发布状态与 CI run `49310527234`），活文档地图与最近变更指针（DEVLOG 187）同步。
- `docs/DEVLOG.md`：追加本条。

**验证**
- `npm run check`：`[check] OK: 84 个 JS/MJS 语法通过 | 版本 0.4.0 | SPEC v2.0 | DSH 基线 0.3.0-rc.1 | 61 个文档链接有效`。
- 全量测试：`tests 332 | pass 322 | fail 0 | skipped 10`（`node --test --experimental-test-isolation=none "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs" "tests/compat/**/*.test.mjs"`；跳过项为无网络的 compat 用例与 POSIX 权限位在 Windows 上的用例）。
- `git diff --check`：无告警；改动范围仅限 `docs/DECISIONS.md`、`docs/SPEC.md`、`README.md`、`docs/INDEX.md`、`docs/DEVLOG.md` 5 个文件。未改 `src/`、`tests/`、`scripts/`、`docs/DESIGN.md`、`docs/UPSTREAM-COMPAT.md`、`docs/TEST-CASES.md`、`docs/RELEASE.md`、`AGENTS.md`、`package.json` 及 `docs/archive/`；未触碰真实 `~/.dsh`、未 `git push`。

**状态**：需求规格 v2.0 与 ADR-0025 已定稿并提交；G-1~G-4 留待下一阶段逐项销账，关闭前 0.4.0 实现不得宣称已满足对应 v2.0 判据。

## 188 · 2026-12-22 · 修正 SPEC v2.0 验收审计检出的术语混写、笔误与附录重复表

**背景**：审计 `451d7e4`（SPEC v2.0 重构）时发现 4 处把 `formatStatus: "current"` 与 `workingDirectory` 投影值混写的表述、3 处轻微笔误、基线版本标注措辞以及附录重复拷贝全量 ADR 表的双维护风险。

**变更**
- `docs/SPEC.md`：
  - 将 §1.1 EQ-3、§6.3、§7.3、§8 G-2 中的投影验收表述统一拆清为 `formatStatus: "current"`、`hasProjections: true`、`agentAvailable: true` 与 `workingDirectory` 投影值；
  - 修正 3 处笔误（`外层特性冻结` → `外围特性冻结`、`如果文件名非法` → `如文件名非法`、`` `nodes/path` 的 `path` `` → `工作区记录的 \`path\``）；
  - §1.2 基线说明明确区分「参考 `0.3.0-rc.4` 源码清点」与「当前仓库冻结基线以 `docs/INDEX.md` 为准」；
  - 附录中重复的 25 行 ADR 速查表收敛为指向 `docs/DECISIONS.md` 的单一真源指针。
- `docs/INDEX.md`：最近变更指针更新至 DEVLOG 188。
- `docs/DEVLOG.md`：追加本条。

**验证**
- `npm run check` 与 `git diff --check` 通过。

**状态**：SPEC v2.0 验收收尾完成，可进入下一阶段（`UPSTREAM-COMPAT` / `DESIGN` / `G-1~G-4` 销账）。

## 189 · 2026-12-22 · 补齐宿主上下文完备性三道防线脚本、扩充 17 个监控契约包并接入 CI 与门禁

**背景**：SPEC v2.0 §7.2 要求三道自动化完备性防线（① 静态上下文载体全集差集、② 源绑定金丝雀残留扫描、③ `DSH_HOME` 落盘文件差集），但仓库仅有 14 包 `WATCH_PACKAGES` 的 `check-upstream`，缺少 0.3.0 三个核心契约源包（`dsh-session` / `dsh-working-directory` / `dsh-session-persistence-sqlite`）与对应脚本；`latestBaseline()` 用字符串排序在 prerelease 场景会选错基线；同版本短路口径也会掩盖基线缺失的新监控包。

**变更**
- `scripts/compat/lib/registry.mjs`：`compareSemver(a,b)` 支持标准 SemVer prerelease 比较（正式版 > 同版本 prerelease；逐段比较，数字段按数值如 `rc.10 > rc.4`，数字段 < 非数字段，其余按字典序）。
- `scripts/compat/config.mjs`：`WATCH_PACKAGES` 14 → **17** 包，新增 `@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-working-directory`、`@deepseek-ai/dsh-session-persistence-sqlite`；新增导出 `walkDshPackageGraph({ dshVersions, dshVersion, includePeerDeps=false, extraSeeds=[], maxDepth=6, concurrency=10 })`：统一 `depth <= 6`、零依赖有界并发池（默认 10）按层 BFS 拉取 packument，`includePeerDeps=true` 时解析 `peerDependencies`，未发布/无法命中的内部 peer 容错跳过并记入 `unresolvedPeers`；`resolveWatchVersions` 复用同一遍历。
- `scripts/compat/check-upstream.mjs`：`latestBaseline()` 改用 `compareSemver` 选最大版本；当 `target === baseline.dshVersion` 但 `WATCH_PACKAGES` 有包不在 `baseline.packages` 时不再短路 `changed:false`，而是逐包比对并输出 `missing-in-baseline`（退出码 1）。
- 新增 `scripts/compat/audit-context.mjs`（防线 ①，零依赖）：导出 `parseSpecContextTables` / `validateSpecContextTables` / `extractDshSessionContract` / `extractStorageDomainsFromArchive` / `diffContextInventories` / `runContextAudit` / `runAuditContextCli`；解析 `SPEC.md` §1.2.2/§1.2.3/§1.2.4 三张表（动态域名 `cua_permissions_<...>` 归一化为前缀 `cua_permissions_` 并保留 rawName）、`origin` 枚举与引导段汇总计数；从 npm tarball 解析 `KNOWN_SESSION_EVENT_TYPES`、`SessionHeader` 字段/`origins`/`SESSION_FORMAT_VERSION`，扫描全部依赖包 `package/src/**/*.ts` 的 `defineDomain` 与 `storages/` 写入；`--spec-only` 离线校验（退出码 0/1/2），在线模式 `--target <ver|tag|auto>` 打印紧凑 JSON 报告（`eventTypes/headerFields/headerOrigins/storageDomains/sessionFormatVersion`），`BOUNDARY_EXCLUDE` 且未在公开 npm 依赖树出现的域记入 `specOnlyExcluded`（信息项），活跃存储域消失记入 `specOnlyActive` 并失败，其余 `unclassified`/`staleInSpec` 均判失败（退出码 1）。
- 新增 `scripts/compat/audit-runtime-home.mjs`（防线 ②③，零依赖）：导出 `auditRuntimeHome` / `scanSourceResidue` / `scanDshHomeFootprint` / `assertIsolatedDshHome` / `runAuditRuntimeHomeCli`。硬安全门禁要求 `--home` 目录存在且含 `.dsh-e2e-marker` 文件、解析路径不等于用户默认 `~/.dsh`（realpath 校验），否则退出码 2 且不读取内容。防线 ②：用 `src/core/zstd-frames.js` 的 `scanFrames` + `zstdDecompressSync` 解码 `sessions/**/session.v*.jsonl(.zstd)` 与 `.jsonl`；校验 `header.cwd` 为平台绝对路径且目录存在、磁盘父目录键 = `projectKey(cwd)`、`workspace-root/change` 不得残留 `data.host`、`deliverables/presented.data.files[].path` 为相对 POSIX 路径、`working-directory/change` / `workspace-root/change` 的 `data.cwd` 与工具事件 `data.meta.cwd` 绝对且不含 canary、最终 `permission/preset` 不得为 `auto`（仅 `--same-platform` + `--allow-open-gaps G-1` 时记入 `exemptedGaps` 并注明过渡期豁免）、`storages/workspace.json` 工作表路径绝对且不含 canary；对所有事件（含未来未知事件）递归扫描结构化字段中的 `canary`/`canaryHost`，仅跳过显式 VERBATIM 白名单（消息类事件、`command/*`、`compaction/summary`、`session/title`、`tool/call.data.arguments`、`tool/result.data.message`、`tool/ptc-dispatch*.data.arguments|content`），`--expect-verbatim-canary` 正向断言历史正文保留金丝雀。防线 ③：枚举 `<home>` 全部文件归类为 `packedSurface` / `boundaryExcluded` / `--ignore-rel` 忽略 / `unclassifiedFiles`（SPEC §1.2.2 的 `BOUNDARY_EXCLUDE` 域从 `SPEC.md` 动态读取，不硬编码）。
- `scripts/ci/cross-pack-fixture.mjs`：源工作区改为 `ws-canary-source/跨平台 项目`，主会话 `user/message` 正文包含源 `wsPath`（VERBATIM 对照）。`scripts/ci/run-host-boot.mjs`：第 5 步磁盘断言之后、清理前调用 `auditRuntimeHome({ canary:'ws-canary-source', canaryHost:'ssh-ci-remote', expectVerbatimCanary:true, samePlatform, ignoreRel:['artifacts','imported-workspaces','re-exported.dshpack'], allowOpenGaps:['G-1','G-2','G-3','G-4'] })`，写 `runtime-audit.json` 并断言 `ok===true`、`residueCount===0`、`unclassifiedFiles.length===0`。
- `scripts/check.mjs`：新增第 6 步 `validateSpecContextTables(specDoc)`，OK 摘要体现 `SPEC v2.0 (14域/9头/65事件)`；基线排序改用 `compareSemver`。`.github/workflows/upstream-watch.yml`：`check-upstream` 之后追加 `audit-context --target "$TARGET"`，分别捕获两个退出码并给出轨道 α / β 分流提示，上传 `upstream-report.json`、`upstream-check.log`、`upstream-context-audit.json`、`upstream-context-audit.log`。
- 测试：`tests/compat/registry.test.mjs` 补 prerelease 比较与 17 包断言；`tests/compat/cli.test.mjs` 语法清单纳入两个新脚本，并验证旧 `0.3.0-rc.1` 14 包基线对同版本目标输出 `missing-in-baseline` 退出码 1；新增 `tests/compat/audit-context.test.mjs`（离线表校验/三次差集注入检出 + 网络 rc.4 用例）与 `tests/compat/audit-runtime-home.test.mjs`（10 个隔离 `DSH_HOME` 用例）。因 `--experimental-test-isolation=none` 受限环境禁止子进程 spawn，测试通过脚本导出的进程内 CLI 入口验证退出码；真实命令行另行手工验证。

**验证**
- `npm run check`：`[check] OK: 88 个 JS/MJS 语法通过 | 版本 0.4.0 | SPEC v2.0 (14域/9头/65事件) | DSH 基线 0.3.0-rc.1 | 61 个文档链接有效`。
- 离线全量：`node --test --experimental-test-isolation=none ...` → tests 357 / pass 346 / fail 0 / skipped 11。
- 联网 compat：tests 50 / pass 50 / fail 0 / skipped 0。
- `node scripts/compat/audit-context.mjs --target 0.3.0-rc.4`（真实 npm registry）：退出码 0，ok=true，elapsedMs≈14132，17 个监控包 → 依赖图 resolved=395、officialBundleSeeds=53（退役 4）、packagesScanned=395、unresolvedPeers=0；eventTypes 65/65 unclassified 0 stale 0；headerFields 9/9；headerOrigins `subagent,side,rewind` 一致；storageDomains upstream=6 spec=14 unclassified=0 specOnlyExcluded=8 specOnlyActive=0；sessionFormatVersion 4=4 match=true。
- `git diff --check` 通过；未改 `src/`、`package.json` 版本/engines、`docs/SPEC.md` 语义契约与 `docs/archive/`。工作区既有未跟踪的 `docs/compat/reports/detect-0.3.0-rc.4.md` 本提交不收编（留待 Commit 3）。

**状态**：三道防线脚本、17 包监控与 CI/门禁接入完成；尚未跑真实宿主 `run-host-boot` 的防线 ②/③ 动态实测（Commit 3 执行并收编到 `detect-0.3.0-rc.4.md`）。

---

## 190 · 重构 UPSTREAM-COMPAT 手册：植入三道完备性防线与双轨文档自更新闭环，并同步入口路由

**背景**：DEVLOG 188 落到 SPEC v2.0 的 §7 只定义了 What（完备性约束原则、四类触发信号、五步闭环与人机职责），How 仍散落在旧的 UPSTREAM-COMPAT 手册中且缺少三道防线的操作说明；AGENTS.md 的场景 A 路由与联动矩阵、DESIGN.md §4 的复验指针也需随 17 契约包与新防线同步。本条为 Commit 2（纯文档重构，不改 `src/`、`SPEC.md` 语义、`package.json` 与 `docs/archive/`）。

**变更**
- **`docs/UPSTREAM-COMPAT.md` 整体重写（8 章 + 附录 A）**，完整承接 SPEC v2.0 §7 的操作指南（How）：
  - §1 定位、人机职责边界（维护者只把关 EQ-1~EQ-5 与显式边界，不要求读 DSH 源码；上下文完备性由三道自动化防线兜底）、轨道 α（实现契约适配，不改 SPEC）与轨道 β（上下文结构/等价性演进，触发五步文档自更新闭环）、术语与红线；
  - §2 宿主契约依赖面 A–E 五类表 + 17 个 `WATCH_PACKAGES` 全对照：新增 `@deepseek-ai/dsh-session`（`KNOWN_SESSION_EVENT_TYPES` / `SessionHeader` / `validateSessionHeader` / `SESSION_FORMAT_VERSION`）、`@deepseek-ai/dsh-working-directory`（`workspace-root/change` / `working-directory/change` 投影与 `workingDirectoryHost`）、`@deepseek-ai/dsh-session-persistence-sqlite`（SQLite `snapshot()` 无 `location.path` 形态与 `sessions/.segments/*.json` 路由），并对 `SPEC.md` §1.2 总表建立显式引用（V-5 / §1.2.3 / §1.2.4 / §1.2.2 / §1.2.5 / E-3）；
  - §3 工具链清单（`probe-host` / `check-upstream` / `audit-context` / `audit-runtime-home` / `freeze-baseline` / `cross-pack-fixture` / `run-host-boot`）与退出码 `0/1/2` 契约；三道完备性防线的执行方式、JSON 字段解读、失败分流、`specOnlyExcluded` 诚实性设计、`--allow-open-gaps` 过渡期纪律；
  - §4 标准化检出流程 D0→D6：D0 探测、D1 17 包签名 diff（含 `missing-in-baseline` 不短路说明）、D2 防线 ① 静态差集、D3 差异源码对照与 SPEC §7.3 四类宿主信号定级、D4 标准化 `cross-pack-fixture` + `run-host-boot`（含 `runtime-audit.json` 断言、金丝雀源路径 `ws-canary-source/跨平台 项目`、`<名字>-web` profile 命名陷阱、手动探针环境变量清单，移除过时版本/硬编码路径）、D5 CDP 冒烟、D6 检出报告；
  - §5 双轨适配与全库文档自更新闭环：ASCII + Mermaid 决策树（无破坏直接升基线 / 轨道 α / 轨道 β）、轨道 β 五步（证据固化 → 五类策略归类，新边界先向维护者确认 → `DECISIONS.md` 追加 ADR → `SPEC.md` §1.2/FR/NFR/§6/§8 更新并升版至 `audit-context` 差集归零 → 下游 `DESIGN.md`/`src/`/`TEST-CASES.md`/`cross-pack-fixture.mjs`/`UPSTREAM-COMPAT.md` §2 同步；禁止跳步试探性改代码）、源码对照方法与分类修复指引、**《全库活文档自更新影响矩阵》**（`DECISIONS.md` / `SPEC.md` / `DESIGN.md` / `TEST-CASES.md` / `UPSTREAM-COMPAT.md` / `RELEASE.md` / `README.md` / `INDEX.md` / `AGENTS.md` / `DEVLOG.md` 十行的触发条件、同步动作与校验门禁）；
  - §6 回归测试与基线冻结 R1→R6（R1 `npm run check` + 全量离线测试；R2 联网 compat + `audit-context` 差集归零；R3 CLI E2E；R4 `cross-pack-fixture` + `run-host-boot` 含防线 ②/③ `runtime-audit.json`；R5 CDP UI 冒烟；R6 `freeze-baseline` + 基线联动同步 + DEVLOG/commit；附 PowerShell 5.1 反 `&&`/`||` 与 glob 加引号提示）；
  - §7 升级版维护记录模板：`detect-<ver>.md` 与 `fix-<ver>.md` 均强制包含「三道完备性防线实测摘要（防线 ①/②/③）」与「轨道判定 & 文档自更新核对表」；
  - §8 已知边界与风险：`app.asar`、prerelease（`compareSemver` 语义）、abbreviated metadata、依赖图遍历参数与实测规模、npm 未发布的实验性 `BOUNDARY_EXCLUDE` 域、真实落盘文件以实测为准、沙箱限制、CI 集成（新版 `upstream-watch.yml` 双检查与退出码分流提示；`cross-platform.yml` 双平台 host-boot 自动防线 ②/③）、过渡期 `--allow-open-gaps` 约束；附录 A 历史报告指针（`detect-0.2.2-rc.5.md`、`detect-0.3.0-rc.1.md`、`fix-0.3.0-rc.1.md`）。
- **`AGENTS.md`**：§0 生命周期对齐 SPEC v2.0 双轨定位「**外围特性冻结 · 上下文等价随宿主受控演进**」（ADR-0025）；§1 场景 A 动作流改为「D0–D6（含三道完备性防线）→ 写 `detect-<ver>.md` → 轨道 α（实现契约适配）/ 轨道 β（ADR → SPEC v2.x 自更新 → 下游联动）→ R1–R6 回归 → `freeze-baseline` 并完成 §2 联动同步」；§2 联动矩阵新增「**宿主新增/变更上下文载体（触发 SPEC §7.3 信号或任一完备性防线报新载体）**」一行（证据固化 → 五类策略归类 → ADR → SPEC 升版至差集归零 → 下游同步 → 报告与重新冻结基线）；§3 仓库地图三处描述与 §5 标准验证命令表补充 `audit-context.mjs --spec-only/--target` 与 `audit-runtime-home.mjs` 两行（含退出码与 `--allow-open-gaps` 说明）。
- **`docs/DESIGN.md`**：仅 §4 标题核实记录处追加「2026-12-22 在 DSH 0.3.0-rc.4 上复验通过，见 `docs/compat/reports/detect-0.3.0-rc.4.md`」，并在节首来源说明块补充与 `UPSTREAM-COMPAT.md` §2（17 契约包，含 0.3.0 新增三包）及 `SPEC.md` §1.2 的关联说明；其余章节未动（全面重构留待下一阶段）。
- 未改 `src/`、`package.json` 版本号与 `engines`、`docs/SPEC.md` 语义契约、`docs/archive/`；工作区既有未跟踪的 `docs/compat/reports/detect-0.3.0-rc.4.md` 留待 Commit 3 收编；未改 README/RELEASE/INDEX/CI 的基线指针（留 Commit 3 统一联动）。

**验证**
- `node scripts/check.mjs`：`[check] OK: 88 个 JS/MJS 语法通过 | 版本 0.4.0 | SPEC v2.0 (14域/9头/65事件) | DSH 基线 0.3.0-rc.1 | 89 个文档链接有效`（exit 0；重写过程中首次检查报 2 个死链已修复）。
- `git diff --check`：exit 0。
- 文档重构前后 `audit-context --spec-only`（exit 0）/ `--target 0.3.0-rc.4`（exit 0，实测摘要见 DEVLOG 189）结论未变化；本次未改脚本。

**状态**：UPSTREAM-COMPAT How 手册重构与入口路由同步完成；接下来 Commit 3 冻结 17 包 `0.3.0-rc.4` 基线、真实宿主实跑防线 ②/③、收编 `detect-0.3.0-rc.4.md` 并完成全库指针联动。

---

## 191 · 冻结 17 包 DSH 0.3.0-rc.4 基线、收编检出报告并完成全库指针联动

**背景**：Commit 1（devlog 189）落地三道完备性防线与 17 包监控，Commit 2（devlog 190）落地 `UPSTREAM-COMPAT.md` 双轨自更新手册；本条收尾 Phase 2A：冻结 `0.3.0-rc.4` 的 17 个契约包基线，在真实本机 DSH `0.3.0-rc.4` + 一次性 `DSH_HOME` 上实跑防线 ①/②/③，把工作区既有的未跟踪 `detect-0.3.0-rc.4.md` 按新版 §7.1 模板收编，并完成基线联动指针同步。不改 `src/`、`package.json` 版本号/engines、`SPEC.md` 语义契约（保持 v2.0）或 `docs/archive/`；未 `git push`。

**变更**
- **冻结基线**：`node scripts/compat/freeze-baseline.mjs --version 0.3.0-rc.4` → `{"ok":true,"outputPath":"docs/compat/baseline/0.3.0-rc.4.json","dshVersion":"0.3.0-rc.4","packages":17,"files":531}`；新增 `docs/compat/baseline/0.3.0-rc.4.json`（17 个契约包签名：原 14 包 + `@deepseek-ai/dsh-session` 35 文件、`@deepseek-ai/dsh-working-directory` 11 文件、`@deepseek-ai/dsh-session-persistence-sqlite` 45 文件），历史 `0.2.2-rc.2.json` / `0.2.2-rc.5.json` / `0.3.0-rc.1.json` 保持不动。
- **防线 ① 实测（`audit-context.mjs --target 0.3.0-rc.4`，exit 0，15933 ms）**：`packagesScanned:395`、`graphResolved:395`、`unresolvedPeers:0`、`officialBundleSeeds:53`（退役 4 个 bundle 已排除）；`eventTypes` 65/65、`headerFields` 9/9、`headerOrigins` 3/3（`subagent`/`side`/`rewind`）、`sessionFormatVersion` 4=4 全部 `unclassified:[]` / `staleInSpec:[]`；`storageDomains` 上游 6 域（`cua_permissions_` 动态、`forge_panel_change_requests`、`schedule`、`session_auto_resume`、`session_projcache`、`workspace`）全部已归类，`specOnlyActive:[]`；`specOnlyExcluded` 8 个（`remote_config`、`claude_code_mods`、`im_receipts`、`im_sessions`、`im_messages`、`im_connector`、`im_session_commands`、`im_telegram`，均为 SPEC §1.2.2 已声明 `BOUNDARY_EXCLUDE` 且未在公共 npm 依赖树检出的实验域，信息项不判失败，脚本不硬编码域名）。`--spec-only` exit 0（14 域 / 9 Header / 65 事件 / 3 origin，`REMAP_PATH 6 + LOCALIZE_ENV 3 + BOUNDARY_EXCLUDE 2 + VERBATIM 54 = 65`）。
- **防线 ②/③ 实测（本机真实 DSH `0.3.0-rc.4`，`win32`，一次性 `%TEMP%` 隔离 `DSH_HOME`）**：`cross-pack-fixture.mjs --out-dir "$env:TEMP\dsh-compat-verify-out" --label local --same-platform`（exit 0，`.tgz` 189694 bytes、`fixture-local.dshpack` 3123 bytes（最终验证运行；zip 时间戳使字节数在多次运行间有数字节浮动）/ 8 entries / 2 sessions / 1 workspace / 2 files，脱离源码树 CLI shim smoke passed）+ `run-host-boot.mjs --tgz ... --pack ... --expect-source-platform local --log-dir "$env:TEMP\dsh-compat-verify-logs"`（exit 0，IMPORT/EXPORT/REBUILD/LIST/FOLLOW/CMD 全通过，`[host-boot] runtime-audit OK: residueCount=0 violations=0 exemptedGaps=0 unclassifiedFiles=0 files=69`，`[host-boot] OK (win32, source=local, listed=3, sessionsOnDisk=3)`）。`runtime-audit.json` 核心：`ok:true`、`residueCount:0`、`violations:[]`、`exemptedGaps:[]`、`sessionsScanned:3`、`verbatimCanary:{expected:true,canary:"ws-canary-source",found:true,hits:2,...}`（主会话与 `session-ci-main-local` 的 `user/message` 正文保留源路径，正向断言通过）、`footprint.counts:{total:69,packedSurface:4,boundaryExcluded:60,ignored:5,unclassified:0}`、`unclassifiedFiles:[]`。`packedSurface` 4 = 3 个 `session.v4.jsonl.zstd` + `storages/workspace.json`；`boundaryExcluded` 60 = `.dsh-e2e-marker`/`.credentials.yaml`/`.anonymous-user-id`/`profiles/ci-web/**` 55 个/`storages/session_projcache/sessions/*.json` 2 个（来源 `@deepseek-ai/dsh-session-projection-cache` `src/spec.ts`，SPEC §1.2.2 `BOUNDARY_EXCLUDE` 派生投影缓存，不打包）；`ignoredRelFiles` 5 = `artifacts/*.tgz`、`artifacts/fixture-local.dshpack`、`imported-workspaces/跨平台 项目/{README.md,src/app.js}`、`re-exported.dshpack`。**额外观察**：真实 DSH `0.3.0-rc.4` 本次一次性 HOME 未生成任何 SQLite 索引/`-wal`/`-shm`、`sessions/.segments/*.json`、`session.lock` 或 `workspace.json` 临时文件；脚本未为此添加无依据通配符，保留 `.segments/*.json` 与锁文件的 `boundaryExcluded` 规则（命中 0）。
- **脚本小修**：`scripts/compat/audit-runtime-home.mjs` 中 `BOUNDARY_EXCLUDE` 存储域规则文本原引用不存在的 `domain.policy` 导致 `（undefined）`，改为 `domain.rawName ?? domain.name`；重跑 `run-host-boot.mjs` 后 `runtime-audit.json` 规则文本干净。
- **收编 `docs/compat/reports/detect-0.3.0-rc.4.md`**：按重构后 `UPSTREAM-COMPAT.md` §7.1 模板重写——保留原 D1/D3/D4/CDP 证据（14 包 16 文件差异仅 `client-ui-chat` 两处 JSDoc 链接；CDP 冒烟 `consoleErrors=[]`/`exceptions=[]`、导出 `cdp-rc4-test.dshpack` 2356 bytes），修正原死链 `../UPSTREAM-COMPAT.md` → `../../UPSTREAM-COMPAT.md`；补入 17 包冻结表、D3 17 行分类结论（全兼容、四类宿主信号全无）、防线 ①/②/③ 实测 JSON 摘要、`--allow-open-gaps` 说明、十份文档「轨道判定 & 文档自更新核对表」；原「与宿主侧的待对齐项目（待用户拍板）」更新为「基线升级落地状态」；轨道判定：**无破坏直接升基线**（零代码改动，不触发轨道 α/β，无需新 ADR 或 SPEC 升版）。
- **基线联动同步**：`.github/workflows/cross-platform.yml`（注释与 `host-boot` 安装命令 `@deepseek-ai/dsh@0.3.0-rc.1` → `@deepseek-ai/dsh@0.3.0-rc.4`）；`README.md`（平台支持表与测试段如实区分「本地 Windows `0.3.0-rc.4` 真实宿主全链路探针 + 三道防线通过」与「云端双平台 CI 历史全绿记录为 `0.3.0-rc.1` run `49310527234`，待 push 后复验 `0.3.0-rc.4`」；兼容性注记指向 `detect-0.3.0-rc.4.md` 与 `0.3.0-rc.4.json`，保留 rc.1 历史修复记录链接）；`docs/RELEASE.md` §0（验证基线、检出报告、17 包基线路径同步，无代码修复记录）；`docs/TEST-CASES.md` §3.1 `host-boot` 行（`@deepseek-ai/dsh@0.3.0-rc.4`，注明自动执行防线 ②/③ 落盘审计与 `runtime-audit.json` 断言）；`docs/INDEX.md`（生命周期对齐 SPEC v2.0 双轨定位；宿主兼容基线 `0.3.0-rc.4` 附 `detect-0.3.0-rc.4.md` 链接；下一步如实区分本地实测与云端历史；活文档地图 `UPSTREAM-COMPAT.md` 说明更新；最近变更 DEVLOG 191）；`tests/compat/cli.test.mjs`（最新基线断言切至 `0.3.0-rc.4.json` 且断言 17 包，历史文件维持 `>=14`；旧 rc.1 基线网络用例保留；新增「最新基线 0.3.0-rc.4 对同版本目标 changed:false 且退出码 0」联网用例）。
- 未改 `src/`、`package.json` 版本/engines、`docs/SPEC.md` 既有语义契约（未升版，仍 v2.0）、`docs/archive/`。

**验证（最终工作区）**
- `node scripts/check.mjs`：`[check] OK: 88 个 JS/MJS 语法通过 | 版本 0.4.0 | SPEC v2.0 (14域/9头/65事件) | DSH 基线 0.3.0-rc.4 | 93 个文档链接有效`（exit 0）。
- 离线全量：`node --test --experimental-test-isolation=none "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs" "tests/compat/**/*.test.mjs"` → `tests 358 / pass 346 / fail 0 / skipped 12`（exit 0）。
- 联网 compat：`DSH_COMPAT_NETWORK=1` 下 `node --test --experimental-test-isolation=none "tests/compat/**/*.test.mjs"` → `tests 51 / pass 51 / fail 0 / skipped 0`（exit 0；新增 1 条 rc.4 同版本用例）。
- `check-upstream.mjs --baseline docs/compat/baseline/0.3.0-rc.4.json --target 0.3.0-rc.4` → exit 0，`{"ok":true,"changed":false,"baseline":"0.3.0-rc.4","target":"0.3.0-rc.4"}`。
- `audit-context.mjs --spec-only` → exit 0；`audit-context.mjs --target 0.3.0-rc.4` → exit 0（差集全空，详见上）。
- `cross-pack-fixture.mjs --out-dir "$env:TEMP\dsh-compat-verify-out" --label local --same-platform` → exit 0；`run-host-boot.mjs --tgz "$env:TEMP\dsh-compat-verify-out" --pack "$env:TEMP\dsh-compat-verify-out\fixture-local.dshpack" --expect-source-platform local --log-dir "$env:TEMP\dsh-compat-verify-logs"` → exit 0（`runtime-audit OK`、`OK (win32, source=local, listed=3, sessionsOnDisk=3)`）。
- `npm pack --dry-run` → exit 0（`dsh-pack-and-go-0.4.0.tgz`，package size 189.7 kB，unpacked 481.1 kB，`total files: 43`）；`git diff --check` → exit 0。

**状态**：Phase 2A 三项 Commit（189 工具链/防线/17 包/CI 与门禁 → 190 手册重构/入口路由 → 191 基线冻结/报告收编/全库指针联动）全部落地；未 `git push`，GitHub Actions 上 `0.3.0-rc.4` 云端双平台 `host-boot` 与新版 `upstream-watch.yml` 双检查尚未触发，待用户 push 后复验。

---

## 192 · 2026-12-22 · 修复 audit-runtime-home 最终权限预设追踪逻辑与 UPSTREAM-COMPAT 验收细节

**背景**：审计验收 Phase 2A（`5977e3a`、`e375c02`、`8c186da`）时检出 1 处真实逻辑缺陷与多处手册字段/退出码/临时口吻残留，统一在一个小型修复提交中收口。

**变更**
- `scripts/compat/audit-runtime-home.mjs`：修复 `permission/preset` 最终生效值追踪（原仅在 `preset === 'auto'` 时赋值，导致历史曾出现 `auto` 但后续切换为 `workspace-write` 时误报 `permission-preset-auto`；改为凡 `typeof preset === 'string'` 均更新 `lastPreset`）。
- `tests/compat/audit-runtime-home.test.mjs`：补充「历史出现过 `auto` 但最终生效为 `workspace-write` 时不误报」回归单测。
- `docs/UPSTREAM-COMPAT.md`：修正 `audit-context --spec-only` 表校验失败退出码归类（`2` → `1`，与代码对齐）；移除不存在的 `lib/https.mjs`；将 4 处 `verbatimCanaryPreserved` 统一对齐到真实 JSON 字段 `verbatimCanary.found`；清理 2 处「本阶段」临时任务口吻与 1 处笔误（`勾选 E 上述十份文档`）。
- `scripts/ci/cross-pack-fixture.mjs`：夹具模拟 `dshVersion` 对齐至 `'0.3.0-rc.4'`。
- `AGENTS.md` / `docs/INDEX.md` / `docs/DEVLOG.md`：目录树 `SPEC.md` 注释对齐双轨生命周期，更新最近变更指针至 DEVLOG 192 并追加本条。

**验证**
- `npm run check`、全量离线测试（`unit` + `e2e` + `compat`）与 `git diff --check` 全部通过。

**状态**：Phase 2A 验收修复全部收口，工作区干净（未 `git push`）。

---

## 193 · 2026-12-23 · 追加 ADR-0026 并升版 SPEC v2.1 固化交互、接力谱系与跨平台权限优化

**背景**：Phase 2B 交互评审确认，现行 `0.4.0` 在导出理解成本、导入防误操作与跨平台权限矩阵上存在漂移与安全缺口：不带项目文件导出时丢失工作区归属元数据且标题取 `basename(cwd)`；附件默认关闭；导入未自动预览且 `preview === null` 可绕过 `overwrite` 二次确认；父会话已在目标机仍级联跳过新子/`side`/fork；`win32 → POSIX` 将 exec 位透传为 `0777`；无 Shebang 推断、只读覆盖与收紧目录无写前解锁、`* → win32` 无聚合忽略计数。用户已拍板将上述优化在 Phase 2B 以文档契约闭环、代码实现留给 Phase 3。

**变更**
- `docs/DECISIONS.md`：顶部速查索引追加 `ADR-0026` 行，`ADR-0014` 标注「决策 10 由 ADR-0026 修订」、`ADR-0016` 标注「由 ADR-0026 扩展 0755 归一化、Shebang 推断与只读覆盖解锁」；末尾按「背景 / 决定 / 选项与取舍 / 后果 / 关联」追加 `ADR-0026`（导出侧元数据解耦、附件默认开、三态智能联动与零术语摘要、单次扫描预检前置；导入侧自动预览与覆盖二次确认、接力谱系放行、`_ungrouped` 预留双保险、侧栏与物理目录同屏、置顶/归档互斥原子合并；权限矩阵 0755 归一化、`hasValidShebang` 推断、只读目标与收紧目录解锁、`ignoredOnWin32` 聚合、特权位剥离统计）。
- `docs/SPEC.md`：升版 `v2.0 → v2.1`（首行标题、状态行与 ADR 指针）；按 ADR-0026 更新 §1.2.1 `B-2`、FR-2/4/7/8/9/10/11/14、交互线框、NFR-5、§6.4.3；§8 标题更新为 `v2.1` 差项表，保留 `G-1 ~ G-4` 编号与销账门槛不变，新增 `G-5`（交互与接力谱系）、`G-6`（跨平台权限）并更新销账状态；附录追加 `v2.1（相对 v2.0，2026-12-23，ADR-0026）` 演进摘要。`§1.2.2 / §1.2.3 / §1.2.4` 三张表及 `14 域 / 9 Header / 65 事件 / 3 origin / REMAP_PATH 6 + LOCALIZE_ENV 3 + BOUNDARY_EXCLUDE 2 + VERBATIM 54 = 65` 汇总声明逐字不变。
- `README.md` / `AGENTS.md` / `docs/INDEX.md`：版本指针同步至 `SPEC v2.1`、`ADR-0001~0026`、DEVLOG 193。
- 三大维护期兼容契约不变：`.dshpack` 保持 `SCHEMA_VERSION = 2` 双向兼容；CLI 既有选项、`/api/mover/exec` 既有 action、`E_*` / `PACK_INVALID` 错误码与 `EXPORT_STAGES` / `IMPORT_STAGES` 全部保留；零外部运行时依赖。本提交不改 `src/`、`tests/`、`scripts/`、`package.json`、`.github/` 或其它只读文档。

**验证**
- `npm run check`、`node scripts/compat/audit-context.mjs --spec-only`、三份文档相对链接检查、全量离线测试（`unit` + `e2e` + `compat`）与 `git diff --check` 全部通过（完整输出见提交前终端记录与最终报告）。

**状态**：Commit 1（`ADR-0026` + `SPEC v2.1` + 版本指针）完成；`G-1 ~ G-6` 均为 Open，代码销账与 `DESIGN.md` 全量重构由后续提交/阶段承接，未 `git push`。

---

## 194 · 2026-12-23 · 重构 DESIGN.md 对齐 SPEC v2.1（需求追溯表、导入导出决策树、单趟管道与 3×3 权限矩阵）

**背景**：`docs/DESIGN.md` 旧稿停留在开发期结构（§1 形态与边界、§4 接口、§7 未决），未按需求编号建立追溯，也缺少导出/导入两侧完整决策树、单趟会话重绑定管道与跨平台权限设置规则矩阵；`SPEC v2.1` 与 `ADR-0026` 已固化目标契约，需要唯一技术设计规范承接。

**变更**
- `docs/DESIGN.md`：全量重写为 `§0–§9` 十章，定位为对齐 `SPEC.md v2.1` 与 `ADR-0001~0026` 的唯一技术设计规范：§0 文档分工与三大维护期兼容契约的架构抓手（`SCHEMA_VERSION = 2` 可选字段、接口只增不删不改义、零外部运行时依赖）及 `G-1~G-6` 索引；§1 等价公理、§1.2 载体规则/14 域/9 Header/65 事件策略分发与 `FR-1~FR-16`/`NFR-1~NFR-6.6` 的「需求 → 章节 → 源码模块（现行 / 拟抽离 `src/core/export-closure.js`、`src/core/workspace-state.js`）→ 不变量 → 状态」双向追溯总表；§2 四层架构图、`src/` 全部既有模块职责表、`zip-stream.js` Data Descriptor 流式写包与 `zip-reader.js` 只读中央目录解析（单条目 ≤1 GiB、整包 ≤4 GiB `E_PACK_TOO_LARGE`）、`DSH_HOME` 白名单与 13 个排除存储域、`MoverError`/`ERROR_CODES` 中文原因+影响+下一步与 `DSH_PACK_AND_GO_DEBUG` 门控；§3 Host/CLI 统一闭包采集、导出决策树（Mermaid + 分支表）、工作区元数据与 `includeFiles` 解耦、附件默认开启、单次扫描 + 预检前置、Web UI 三态联动与零术语摘要；§4 预览与执行同源管线、`planImportTargets` 四步落点与 `_ungrouped` 预留、`planImport` 冲突/覆盖拒绝、增量接力谱系放行（父已在 `existingIds` 则放行，`rewind` 放行，否则 `missing-parent` 降级）、`overwrite` 强制二次确认、暂存原子提交与备份回滚、导入决策树（Mermaid + 7 阶段表）；§5 Zstd 多帧与 `rebindSessionBuffer` 单趟管道（一次 `scanFrames`、未命中行复用原始切片 `VERBATIM`、无变化零拷贝、按 1 MB 行边界重压并验证）、旧 4 个导出函数保留为委托薄包装、`LOCALIZE_ENV` 统一触发条件（`G-1`）与 `repair`、v0–v3 经 `rebuild.js` 的 `open`/`stat`/`create(v4)` 与 CLI 懒迁移；§6 Host/CLI 共享状态合并层、`_ungrouped` 绝不登记双保险、`pinnedSessionIds`/`archivedSessionIds` 仅对实际写入集合 W 的互斥原子合并、重启提示判定矩阵；§7 路径净化/大小写消歧/长路径/符号链接、完整 3×3 权限矩阵（`POSIX → POSIX`、`win32/未知源 → POSIX`、`任意源 → win32`）、`hasValidShebang(buffer)` 前 128 字节 O(1) 判定与 `modes` 统计（`applied`, `failed`, `dirsApplied`, `dirsFailed`, `inferredExec`, `ignoredOnWin32`, `strippedSpecialBits`）及 100% 可追溯转换报告；§8 `/api/mover/exec` 主通道与 `ctx.commands.register('mover')` 兜底、`task-registry.js` 生命周期与游标轮询、进度帧 JSON 契约、Client UI 落点与导入自动预览防抖状态机及 `overwrite` 闭环；§9 完整保留原 §4 已核实 Cordis 服务签名（`sessionPersistence` 含 SQLite 无 `location.path` 边界、`workspaceRegistry` 含归档/置顶方法、`attachments`、路径来源约定）与四次核实历史（0.2.2-rc.1、0.2.2-rc.5、0.3.0-rc.1、0.3.0-rc.4）、向 `UPSTREAM-COMPAT.md` §2 与 `SPEC.md` §1.2 的单向引用、已知演进边界，移除已收口的旧开发期未决口吻。
- `AGENTS.md`：§2 联动不变量表中「新增/变更 DSH 服务或存储格式依赖」的 `docs/DESIGN.md §4` 指针同步为 `§9`。
- `docs/INDEX.md`：标记 Phase 2B `DESIGN.md` 全量重构完成，下一步推进 Phase 2C `TEST-CASES.md` 重构与 Phase 3 `src/` 核心重构销账 `G-1~G-6`；最近变更指针更新为 DEVLOG 194；活文档地图中 `DESIGN.md` 简介同步。
- 本提交仅文档变更，不改 `src/`、`tests/`、`scripts/`、`package.json`、`.github/`、`docs/UPSTREAM-COMPAT.md`、`docs/TEST-CASES.md`、`docs/RELEASE.md`、`docs/compat/**`、`docs/archive/**`。

**验证**
- `npm run check`、`node scripts/compat/audit-context.mjs --spec-only`、三份文档（`DESIGN.md`/`SPEC.md`/`DECISIONS.md`）相对链接检查、全量离线测试（`unit` + `e2e` + `compat`）与 `git diff --check` 全部通过（完整输出见最终报告）。

**状态**：Commit 2（`DESIGN.md` 全量重构与指针同步）完成；`G-1~G-6` 仍为 Open，待 Phase 3 代码实现并由测试销账；未 `git push`。

---

## 195 · 2026-12-23 · 修正 Phase 2B 验收检出的 DESIGN.md 流程图/权限矩阵偏差与 SPEC.md 格式细节

**背景**：对 Phase 2B 两个提交（`e7b368b`、`f6fa6ba`）执行逐行审计后，检出 3 处会影响 Phase 3 实现的实质性文档偏差（导出流程图误标「单趟重绑定」且两模式分支汇流不严谨、导入流程图将覆盖拒绝连入写入主干、`win32 → POSIX` 合并进收紧目录误采信包内目录条目合成 mode），以及符号名、Shebang 边界、表格空行与笔误等细节，统一在本收口提交中修正。

**变更**
- `docs/DESIGN.md`：
  - §3.5 导出流程图移除 `pack-sessions` 节点误标的「单趟重绑定」（导出原样写会话，重绑定仅在导入/`repair` 执行），拆清 `mode='workspaces'`、`includeFiles=false` 与 `preflight` 的分支流向；
  - §4.9 导入流程图将既有会话为 SQLite / 未知 `cwd` 时的 `overwrite` 拒绝拆为独立终止节点（`E_PACK_INVALID`，零写盘），不再连入 `L1 → restore-sessions`；
  - §7.3 权限矩阵修正 `win32 / 未知源 → POSIX` 合并进收紧目录的恢复口径为**仅恢复目标原目录 `st.mode & 0o777`**（绝不采信 `win32` 包内目录条目的合成 `0766` mode），并明确 `strippedSpecialBits` 仅在 POSIX 目标真实剥离时统计、Windows 目标统一归入 `ignoredOnWin32`；
  - §7.2 `hasValidShebang` 补全「`/` 后须紧跟至少 1 个非空白解释器路径字符」以与 `#! /` 不命中反例一致；
  - 修正不存在的符号名（`rewriteSessionHeaderCwd` → `rewriteSessionHeader` / `rewriteSessionCwd`，`markWorkspace` → `Workspace.sessionIds`）与三处笔误（`writeZipStream()`、`共用`、`以上游巡检`）。
- `docs/SPEC.md`：修复 §8 Gap Matrix 中 `G-4` 与 `G-5` 之间破坏 Markdown 表格渲染的空行；将 §8 表头对齐为 `对应 v2.1 规格` 并更新说明段；移除 §4 线框中的英文变量名 `（includeFiles）`；同步 FR-9 与 §8 `G-6` 中 `win32 → POSIX` 收紧目录恢复、`hasValidShebang` 边界与 `strippedSpecialBits` 的一致性口径（§1.2.2–§1.2.4 三张表零改动）。
- `docs/INDEX.md` / `docs/DEVLOG.md`：更新最近变更指针至 DEVLOG 195 并追加本条。

**验证**
- `npm run check`、`node scripts/compat/audit-context.mjs --spec-only`、三份文档互链校验、全量离线测试（`unit` + `e2e` + `compat`）与 `git diff --check` 全部通过。

**状态**：Phase 2B 验收收口完成，工作区干净（未 `git push`）。

## 196 · 2026-12-23 · 重构 TEST-CASES.md 至 v2.1：建立零歧义可证伪判据、3×3 权限矩阵 24 格覆盖与 G-1~G-6 测试派工单

**背景**：Phase 2B 已将 `SPEC.md` 升版至 v2.1 并完成 `DESIGN.md` 全量重构，但 `docs/TEST-CASES.md` 仍是 v1.10 的旧七列表格：描述含模糊措辞、未区分 0.4.0 已满足与未满足的 v2.1 判据、缺少 `E-23~E-27` / `I-34~I-40` / `R-03` / `P-11~P-16` / `C-01~C-09` 的派工，且权限矩阵、预览确认、未分组预留、组织状态合并等 `G-1~G-6` 差项没有可写进 `assert.*` 的验收口径。本提交只重构验收规范，不动源码与测试。

**变更**
- `docs/TEST-CASES.md`（v2.1）：
  - 建立 §0 用例契约：统一八列固定表头；§0.1 零歧义准则（正向精确断言 + 负向无副作用边界 + 禁用模糊词）；§0.2 六种执行层级 `Unit / E2E / Compat / Host-Boot / CDP / Manual-Visual` 及其真实命令；§0.3 六类目标平台谓词与显式 `skip` 纪律；§0.4 四态状态标签定义。
  - §1 导出：按八列重写既有 `E-01~E-22`（`E-09`、`E-10` 标 `⏳ 待修订（G-5）`，其余 20 条 `✅ 已就绪`），新增 `E-23`（`includeFiles=false` 与工作区归组元数据解耦）、`E-24`（`pinned`/`archived` 采集与互斥归一）、`E-25`（顶部双入口文案与 `includeFiles` 三态联动）、`E-26`（底部固定摘要栏零术语三态文案逐字断言）、`E-27`（显示已归档与工作区行全选隔离）。
  - §2 导入与修复：按八列重写既有 `I-01~I-33`、`R-01~R-02`（`I-13`、`I-14`、`I-25` 标 `⏳ 待修订`，其余 32 条 `✅ 已就绪`），新增 `I-34~I-40`（`_ungrouped` 预留、`fileCount=0` 不覆盖现有文件、组织状态仅对写入集 `W` 互斥合并、250 ms 自动只读预览与 `reqSeq` 过期丢弃、`overwrite` 二次确认防绕过、预览/结果并列侧栏标题与物理目录及未分组独立行、单趟 `rebindSessionBuffer` 字节级 `VERBATIM`）与 `R-03`（CLI `repair` 同平台 `auto` 归一与本机原地修复保留 `data.host`）。
  - §3 跨平台：重写 `P-01~P-10`（`P-05b`、`P-05c`、`P-09`、`P-10` 标 `⏳ 待修订`，`P-08` 唯一 `👁️ 人工基线`），新增 `P-11~P-16` 覆盖 3×3 权限矩阵全部规则（`win32/未知源→POSIX` 强制 `0755` 杜绝 `0777`、Shebang 五类负向、只读文件与收紧目录解锁恢复、`chmod EPERM` 降级计数）；严格保留 `### 3.1` 章节号并对齐 `cross-platform.yml` / `upstream-watch.yml`，给出 POSIX Bash 与 PowerShell 5.1 两套本地等价复跑命令（PS 5.1 不用 `&&`/`||`、用 `$env:TEMP` 与双引号 glob）。
  - §4 CLI 双入口与非功能专项：`C-01~C-09`，其中 `C-02`/`C-03` 为 `🆕 待新增（G-4）`、`C-04` 为 `⏳ 待修订（G-3 / G-4）`，其余为 `✅ 已就绪`；覆盖 CLI 默认元数据/组织状态/谱系/附件闭包、`--include-files` 与 Web UI 语义闭包比对、500 MB 性能、安全禁区、三道完备性防线。
  - §5 四维覆盖：§5.1 等价公理 `EQ-1~EQ-5` 与 NFR 覆盖表；§5.2 导出/导入决策树全节点覆盖表；§5.3 3×3×8 权限矩阵 24 格逐格覆盖（零空白）；§5.4 `G-1~G-6` 待销账差项 → `⏳ 待修订`/`🆕 待新增` 用例与目标测试文件派工总表。
  - §6 收敛为三条现行有效基线（本地 Windows DSH 0.3.0-rc.4 全链路 359 离线 / 51 联网 compat / 防线①~③；云端 rc.1 历史全绿并如实注明 rc.4 云端待 push 复验；Linux/macOS 真机历史证据索引），删除已关闭的旧 §5 缺口表与旧 §6 逐轮流水账。
- `README.md`：文档表 `TEST-CASES.md` 行更新为 `黑盒用例 v2.1 + 等价公理/决策树/权限矩阵覆盖表`。
- `docs/INDEX.md`：更新「下一步」（Phase 2C 完成，下一步 Phase 3 按 `TEST-CASES.md §5.4` 销账 `G-1~G-6`）、「最近变更」→ DEVLOG 196、活文档地图 `TEST-CASES.md` 版本简介。

**验证**
- `npm run check`；`docs/TEST-CASES.md` 专项机审（相对链接零死链、非「拟新增」`tests/.../*.mjs` 与 `scripts/.../*.mjs` 路径 100% 存在、既有+新增 ID 全覆盖且无重复、`### 3.1` 存在）；全量离线 `node --test --experimental-test-isolation=none "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs" "tests/compat/**/*.test.mjs"`；`git diff --check` 与禁区 diff 为空、`git status -s` 干净。

**状态**：Phase 2C 文档重构完成；`⏳ 待修订` 与 `🆕 待新增` 用例待 Phase 3 改测试转绿；未改 `src/`/`tests/`/`scripts/`，未 `git push`。

---

## 197 · 2026-12-23 · 修正 Phase 2C 验收检出的 TEST-CASES.md 权限解锁掩码、fork 预期与 NFR 锚点偏差

**背景**：对 Phase 2C 提交（`1afbeb6`）执行逐行审计后，检出 5 处会影响 Phase 3 测试编写的细节偏差（§5.3 权限矩阵 POSIX 行误写 `0o666`、E-07 与 E-21 的 fork 双向连带口径冲突、`✅ 已就绪` 用例 `I-03`/`P-05d` 混入未实现的 `G-2`/`G-6` 断言、不存在的 `NFR-6.1/6.2/6.3` 编号与错位 `NFR-3`/`NFR-6.6` 锚点及 1 处临时口吻），在本收口提交中统一修正。

**变更**
- `docs/TEST-CASES.md`：
  - §5.3 修正 `win32 / 未知源 → POSIX` × `覆盖已存在只读文件` 的写前解锁掩码为 `chmod 0o600`（与 `P-14` 及 `DESIGN §7.3` 一致，`0o666` 仅用于 Windows 目标清只读属性）；
  - `E-07` 将不连带对照组改为无父子关系的独立会话 `u`，消除与 `E-21` / `ADR-0024`（`includeFork` 双向连带祖先与 `side`/`subagent` 后代）的矛盾；
  - `I-03` 明确聚焦带 `workspaceKey:'ws-1'` 的新建目标目录场景（`_ungrouped` 归 `I-13` `⏳ 待修订`），`P-05d` 移除尚未实现的 `G-6` 新增计数器断言（由 `P-05b`/`P-05c`/`P-15` 验收），确保全部 `✅ 已就绪` 用例与现行 `0.4.0` 实测 100% 一致；
  - 修正全部 `NFR` 规格锚点（删除不存在的 `NFR-6.1/6.2/6.3`，对齐 `SPEC v2.1` 真实编号 `NFR-1 / NFR-3 / NFR-5 / NFR-6 / NFR-6.5 / NFR-6.6`，同步更新 §5.1）；
  - §6 将「本阶段未 `git push`」改为常青表述「当前未 `git push`」。
- `docs/INDEX.md` / `docs/DEVLOG.md`：更新最近变更指针至 DEVLOG 197 并追加本条。

**验证**
- `npm run check`、`git diff --check` 与全量离线测试（`unit` + `e2e` + `compat`）全部通过。

**状态**：Phase 2C 验收收口完成，文档四件套（Phase 1 + Phase 2A/2B/2C）全部闭环，工作区干净（未 `git push`）。

---

## 198 · 2026-12-23 · 收敛会话单趟重绑定管道并统一跨客户端 LOCALIZE_ENV 归一化

**背景**：Phase 3 Commit 1，销账 `G-1`（同平台导入不执行 `LOCALIZE_ENV`）与 `G-4` 下半段（CLI `repair` 遗漏 `approval/policy` 归一化）。原实现 4 次串行解压/重压会话帧，且以 `manifest.source.platform !== targetPlatform` 门控环境归一化。

**变更**
- `src/core/session-rewrite.js`：新增单趟入口 `rebindSessionBuffer(buffer, options)` —— 仅 1 次 `scanFramesFn` 扫描；支持 `headerPatch`、`fromCwd/toCwd/sourcePlatform/targetPlatform`、`rewriteWorkingDirs`（R-4/R-5）、`rewriteFileRefs`（R-6/R-7 工具事件 `meta.cwd`）、`localizeEnv`（默认开启 `stripRemoteHost` + `normalizeAutoPermissions`）、`stripRemoteHost`（L-1 删除 `workspace-root/change.data.host`，不映射远端 `host.cwd`）、`normalizeAutoPermissions`（仅在会话出现 `permission/preset: 'auto'` 时执行 L-2~L-4）、`chunkBytes` 行边界重压；未改写行原样保留字符串切片（VERBATIM 零漂移），零改写时返回同一 `Buffer` 引用；既有 5 个导出函数与 `repairSessionFileReferences` 改为薄包装，保持签名/返回结构；`repair` 固定 `stripRemoteHost: false` 保留本机 `data.host`。
- `src/core/import-pack.js`：v4 会话导入固定 `localizeEnv: true`（删除跨平台门控），单次 `rebindSessionBuffer` 完成 header 与全部事件规则；`sessionFormat < 4` 旧格式会话保持原样直写（I-20）。
- `src/cli/index.js`：`cmdRepair` 不再单独调用 `normalizeSessionAgentState`（已并入 `rebindSessionBuffer`）。
- `scripts/ci/cross-pack-fixture.mjs` / `scripts/ci/run-host-boot.mjs`：夹具固定 `presetMode = 'auto'`；同平台 boot 也断言 `permission/preset === 'workspace-write'`；`allowOpenGaps: []` 并断言 `exemptedGaps.length === 0`（`audit-runtime-home.mjs --allow-open-gaps` 参数保留）。
- 测试：`tests/unit/session-rewrite.test.mjs` 新增 `I-40`、`P-09`、`P-10` 单测；`tests/unit/import-pack.test.mjs` 修订/新增 `I-25`、`P-09`、`P-10`；`tests/e2e/cli.test.mjs` 新增 `R-03`。

**验证**
- `npm run check` 通过；全量离线测试 `394 tests / pass 371 / fail 0 / skipped 23`；CLI e2e `8 pass / 1 skip(win32)`。

**状态**：Commit 1 完成，`G-1` 与 `G-4`（`R-03`、`R-03` 对应的 `approval/policy`）关闭；未 `git push`。

---

## 199 · 2026-12-23 · 实现 3×3 跨平台文件权限矩阵、Shebang 推断与只读解锁恢复

**背景**：Phase 3 Commit 2，销账 `G-6`（`win32/未知源 → POSIX` 误透传 `0777`、Shebang 推断缺失、只读文件与收紧祖先目录覆盖失败、`chmod` 失败计数不完整）。

**变更**
- `src/core/workspaces.js`：
  - 新增并导出纯内存 O(1) 判定 `hasValidShebang(buffer)`（前两字节严格 `#!`、前 128 字节首行边界、首行拒绝 NUL、`#!` 后可跳过空格/Tab、必须紧跟 `/` 且其后至少 1 个非空白字节；前导空格 / UTF-8 BOM 均不命中）。
  - `restoreWorkspaceFiles(input)` 支持 `fsOps?.chmod` 注入；`modes` 扩展为 `{ applied, failed, dirsApplied, dirsFailed, inferredExec, ignoredOnWin32, strippedSpecialBits }`；源平台分类 `isPosixSource = linux || darwin`。
  - 写前解锁：POSIX 目标已存在收紧祖先目录（含 `targetRoot`）缺 owner `rwx` 时临时补 `0o700` 并记录 `origMode`，写后恢复；已存在只读文件在 `copyFile` 备份之后、写入之前解锁（POSIX `chmodOp(target, 0o600)`；Win32 `chmod(target, 0o666)` 清只读属性，不触发 POSIX 权限调用）。
  - 3×3 权限矩阵：`POSIX→POSIX` 按 `fileMode & 0o777` 恢复且不做 Shebang 推断，特权位剥离并记 `stripped-special-bits`；`win32/未知源→POSIX` 带 exec 位强制 `0o755`（杜绝 `0777`）、无 exec 但 `hasValidShebang` → `0o755` + `inferredExec` + `inferred-shebang-exec`、普通文件不 `chmodOp`（曾解锁只读则恢复 `0o666 & ~umask`）；任意源→`win32` 不调用 `chmodOp`、不推断、`strippedSpecialBits === 0`，按规则聚合 `ignoredOnWin32` 并只输出单行汇总告警 `Windows 目标忽略 N 项 POSIX 权限（已记录）`。
  - 第二阶段目录恢复仅 POSIX 目标执行，按绝对路径去重并深→浅恢复：POSIX 源按包内目录 `mode & 0o777`（特权位计入剥离）；`win32/未知源` 完全忽略包内合成目录 mode，仅恢复写前解锁过的既有目录 `origMode`。
  - 文件 / 目录 `chmodOp` 失败分别累计 `failed` / `dirsFailed` 并推入含相对路径的告警，不中止导入。
- `src/host/commands.js` / `src/cli/index.js`：`importPack` 与 `cmdImport` 结果摘要透传 `files.warnings`（含 Win32 单行汇总提示）。
- `tests/unit/workspaces.test.mjs`：修订/新增 `P-05b`、`P-05c`、`P-11`、`P-12`、`P-13`、`P-14`、`P-15`、`P-16` 与 `hasValidShebang` 边界断言；POSIX 专属用例显式 `{ skip: process.platform === 'win32' }`。

**验证**
- `npm run check` 通过；`tests/unit/workspaces.test.mjs` 33 tests（15 pass / 18 skip，均为 win32 平台跳过）、`tests/unit/commands.test.mjs` 与 `tests/e2e/cli.test.mjs` 合跑 `53 pass / 0 fail / 20 skipped`。POSIX-only 断言未在本机真实 Linux/Darwin 上运行（本机无 WSL/Docker），由 CI 双平台复核。

**状态**：Commit 2 完成，`G-6` 关闭；未 `git push`。

## 200 · 2026-12-23 · 实现未分组 _ungrouped 隔离、父子增量接力与置顶归档互斥原子合并

**背景**：Phase 3 Commit 3，销账 `G-2` + `G-3` 导入侧 + `G-5` 导入规划层（未归组会话被 cwd 反查吞并进工作区、`_ungrouped` 目录碰撞、`fileCount:0` 仅归组工作区被清空、缺失父会话未降级、置顶/归档被逐条写入相互覆盖）。

**变更**
- `src/core/manifest.js`：`validateSession` 补齐已知可选字段校验（`pinned`/`archived` 必须 boolean，`parentSessionId` 非空字符串，`origin ∈ {subagent, side, rewind}`），缺省与未知扩展字段继续容忍。
- `src/core/plan-import.js`：
  - `planImportTargets` 在存在无 `workspaceKey` 会话时先把 `<targetRoot>/_ungrouped` 预置进 `reserved`，并返回 `ungroupedPath`；用户工作区标题恰为 `_ungrouped` 时自动顺延为 `_ungrouped (1)`（`rename`）。
  - `planImport` 将无 `workspaceKey` 会话映射到 `<_ungroupedPath>`（旧调用方不传 `targetRoot`/`ungroupedPath` 时保持 `undefined` 兼容）并标 `isUngrouped: true`。
  - 谱系收敛四分支：rewind 放行；父在包内且本次写入放行；父已在目标 `existingIds` 放行；其余降级 `skip + reason:'missing-parent'` 并输出中文告警（结果含 `warnings`），循环收敛并修正 `summary.sessions`。
- 新增 `src/core/workspace-state.js`（`src/core/index.js` 导出）：`normalizeSessionOrganizationFlags`（归档优先互斥）、`mergeSessionOrganizationState`（仅更新实际写入集 `W`，无关与 skip 会话成员关系 100% 不变）、`readWorkspaceStorage`、`writeWorkspaceStorageAtomic`（同目录 `.tmp-<pid>-<uuid>` + `rename`，异常清理残留）、`mergeImportedWorkspacesIntoStorage`、`applyOrganizationStateToStorage`。
- `src/core/import-pack.js`：`applyImport` 传 `targetRoot: resolve(targetRoot)`；幂等创建 `_ungrouped`；`fileCount === 0` 的仅归组工作区只 `mkdir`，不清空/覆盖/备份既有文件（`I-35`）；`importSessionsToDisk` 为写入项附带规范化 `{ pinned, archived, workspaceKey }`。
- `src/host/commands.js`：`importPack` 移除未分组会话按 `canonicalCwd` 反查 `workspaceByPath` 的旧挂接兜底；对本次写入集同步置顶/归档（互斥）到实时 registry 或 `workspace.json` 原子写入；`inspectPack` 预览按 `resolveWorkspaceTitle` 生成 `sidebarTitle` 与绝对 `path`，顶层输出 `ungroupedTarget: { count, path }`；成功摘要追加 `未归入工作区 → <targetRoot>/_ungrouped（N 个对话，不创建侧栏工作区）`。
- `src/cli/index.js`：`cmdImport` 改用 `writeWorkspaceStorageAtomic` 一次性更新 `tables.workspaces`（仅 `manifest.workspaces`，绝不含 `_ungrouped`）、`global.workspaceIds` 与互斥合并后的置顶/归档集合。
- 测试：`tests/unit/manifest.test.mjs`（`C-04` 已知可选字段合法/非法/未知字段容忍）、`tests/unit/plan-import.test.mjs`（`I-13`/`I-14` 四分支/`I-34`）、`tests/unit/import-pack.test.mjs`（`I-13`/`I-35` 等）、`tests/unit/register.test.mjs`（Host `I-36`）、`tests/e2e/cli.test.mjs`（`I-36` Host 与 CLI 逐项一致、零 `.tmp-*` 残留）。

**验证**
- `npm run check` 通过（89 个 JS/MJS 语法通过，0.4.0 / SPEC v2.1 / DSH 0.3.0-rc.4，93 个文档链接有效）。
- 全量离线测试 `408 tests / 385 pass / 0 fail / 23 skipped`。

**状态**：Commit 3 完成，`G-2` 关闭、`G-3` 导入侧与 `G-5` 导入规划层完成；未 `git push`。

## 201 · 2026-12-23 · 抽离双入口统一导出闭包、单次扫描内存预检前置并对齐 CLI 导出能力

**背景**：Phase 3 Commit 4，销账 `G-3` 导出侧 + `G-4` 上半段 + `G-5` 导出/预检/附件层（Host 与 CLI 导出语义各自为政、`--include-files` 未对齐、`workspace.json` 缺失/损坏降级不一致、预检二次扫描、附件导出未收敛到全事件闭包且未默认开启、仅扫文件时丢失已登记工作区真实标题与置顶/归档状态）。

**变更**
- `src/core/attachments.js`：`extractAttachmentRefs` 升级为全事件树递归提取（`attachment.attachmentId` 与直接 `attachmentId`，合并保留非空 `name`/`bytes`/`kind`），`collectPackAttachments` 按首选分桶缺失回退探测另一分桶，两桶皆缺记入 `missingAttachments[]` 但不阻断导出。
- `src/core/preflight.js`：新增 `preflightFromScanEntries(scanResult, targetPlatform)`，直接消费 `scanWorkspace` 的 `entries` 在内存中运行 `classifyEntry` + `detectCaseCollisions`，与 `preflightWorkspace` 同构返回 `{ platform, totalFiles, risks, summary }`，不访问磁盘。
- 新增 `src/core/export-closure.js`（`src/core/index.js` 导出 `collectExportClosure`）：Host 与 CLI 共用同一会话/工作区/谱系 BFS/组织状态/附件闭包采集与单次扫描预检；`workspace.json` 缺失按无工作区静默降级、损坏给中文告警不崩溃；无论 `includeFiles` 真假均按已登记工作区（相等或子目录最长前缀）归组并写出真实 `workspace.title`；`includeFiles: false` 时 `fileCount: 0 / sizeBytes: 0` 且 ZIP 无 `workspaces/*/files/*`；`manifest.sessions[]` 写出互斥归一后的 `pinned`/`archived`；附件默认开启；`scan` 每工作区仅 1 次 `scanWorkspaceFn`，`preflight` 前置到任何 `pack-*` 之前，`preflight: false` 不发帧不预检；`attachments/` 引用类额外条目直接入包。
- `src/cli/index.js`：导出改为复用 `collectExportClosure`，保留完整会话表供谱系 BFS（SQLite 路由会话清 `locationPath` 交闭包按非 JSONL 跳过）；`export` 对齐 `--include-files`/`--files`、`--no-attachments`、`--attachments`、`--no-fork`、`--full`、`--exclude`、`--no-compress`、`--no-preflight`、`--no-machine-name` 等参数；成功/失败输出对齐附件与缺失提示。
- `src/host/commands.js`：`exportAllSessions`/`exportWorkspacesOnly` 统一委托闭包，阶段顺序固定为 `scan → preflight → pack-sessions → pack-workspaces → verify → done`（workspaces 模式无 `pack-sessions`）。
- `tests/unit/commands.test.mjs`：新增 `E-23`、`E-24`、`E-09`、`E-10`（含 `scanWorkspaceFn` 计数 spy 与阶段序列断言）。
- `tests/e2e/cli.test.mjs`：新增 `E-24`（CLI）、`C-02`（真实标题/组织状态/谱系连带/附件/缺失与损坏降级）、`E-10`（CLI 默认导出附件与 `--no-attachments`）、`C-03`（同一 `DSH_HOME` 下 Host 与 CLI `--include-files` 语义闭包一致）。

**验证**
- `npm run check` 通过（90 个 JS/MJS 语法通过，0.4.0 / SPEC v2.1 / DSH 0.3.0-rc.4，93 个文档链接有效）。
- 全量离线测试 `416 tests / 393 pass / 0 fail / 23 skipped`。

**状态**：Commit 4 完成，`G-3` 导出侧与 `G-4` 上半段关闭；未 `git push`。

## 202 · 2026-12-23 · 完成客户端三态联动、自动预览与防绕过确认并全量销账 G-1~G-6

**背景**：Phase 3 Commit 5，销账 `G-5` 的 Web UI 交互层（导出模式文案与 `includeFiles` 三态联动、附件默认开启、归档会话单选与工作区行级全选隔离、导入 250 ms 防抖只读预览与竞态丢弃、`overwrite` 二次确认防绕过、预览并列侧栏标题/物理目录与未分组独立行），并同步 `SPEC.md §8` / `TEST-CASES.md` / `README.md` / `INDEX.md` 收口。

**变更**
- `src/client/client.js`：`TEXTS.zh/en` 顶部双入口文案改为「按对话与工作区选择（默认）」/「仅空工作区或项目文件」；`includeAttachments` 默认 `true`，命令回退在关闭时拼 `--no-attachments`；新增 `userTouchedIncludeFiles`，`M = selectedWorkspaceGroups.length`（未分组虚拟组 `cwd === undefined` 不计入），`M === 0` 时文件复选框禁用且不请求 `size`，`M > 0` 且用户未手动改过时自动开启 `includeFiles`，手动改过后不再自动改写；`size` 估算 250–300 ms 防抖且优先 `runAction('size')`、仅 `unsupported` 时回退命令通道；底部摘要栏三态零术语文案及 `_test.formatSelectionSummary` 纯函数；`groupFromWorkspaces` 为会话附加 `archived` 标记，`toggleGroupSelection`/`renderGroup` 全选只纳入未归档可导出会话，归档会话可单选，切换「显示已归档」直接本地重派生分组不丢失选区；`requestPreview` 以 `previewSeqRef` 序号丢弃过期响应（含过期错误）；`importPackPath`/`importTarget` 变化后 250 ms 防抖自动预览并清除挂起定时器；`startImport` 在 `overwrite` 模式下若预览缺失或 `_packPath`/`_targetInput` 不匹配会先强制 `requestPreview`，冲突数 > 0 且未确认时只置 `overwriteConfirmed` 并提示，显式「确认覆盖」/「取消」按钮，取消不调用 `task.start('import')`；预览行渲染 `${sidebarTitle ?? title} → ${path}（动作）` 与未分组独立行「未归入工作区 → …（N 个对话，不创建侧栏工作区）」。
- `tests/e2e/client-render.test.mjs`：新增约 50 行有状态 Fake React + 虚拟定时器驱动器（`makeVirtualTimers` / `makeStatefulReact` / `openMoverDialog`，可控 `inspect` Promise、`size`、`task.start`/`task.poll` 与命令通道回退），新增并通过 `E-25`、`E-26`、`E-27`、`I-37`（慢响应 A 晚于快响应 B 被丢弃、过期错误同样丢弃、手动预览清理定时器）、`I-38`（`preview === null` 先补预览、改目标后重检、冲突 > 0 取消 0 次导入 / 确认 1 次、冲突 === 0 直接导入）、`I-39`（侧栏标题 `Proj（导入 1）` 与物理目录 `<target>/Proj (1)` 同屏、未分组独立一行且互斥计数）。
- `docs/SPEC.md`：仅更新 `§8` Gap Matrix——`G-1 ~ G-6` 全部标注已销账（实现模块、DEVLOG 198–202 与验收用例编号）；`§1.2.2–§1.2.4` 与提交前 `12c8148` 逐字节一致。
- `docs/TEST-CASES.md`：31 条原 `⏳ 待修订` / `🆕 待新增` 用例行全部更新为 `✅ 已就绪 — <真实测试文件路径>`（`P-08` 保持唯一 `👁️ 人工基线`），同步更新导言、`§5.4` 派工总表状态与 `§6` 实测总数（101 条 = 100 已就绪 + 1 人工基线）。
- `README.md`：CLI 用法小节补充 `--include-files` / `--files` / `--no-attachments` / `--attachments` / `--no-fork` / `--exclude` / `--no-compress` / `--no-preflight` / `--no-machine-name` 等参数说明；版本徽章与 `npm（已发布 0.4.0）`、`spec-v2.1` 徽章未改。
- `docs/INDEX.md`：当前状态更新为 Phase 3 完成（`G-1 ~ G-6` 全部销账，HEAD 至 DEVLOG 202），下一步改为待用户 `git push` 触发云端 `0.3.0-rc.4` 双平台 `host-boot` 复验与 `P-08` 人工视觉基线目视确认，最近变更指针指向 DEVLOG 202。
- `docs/DEVLOG.md`：追加本条（198–202 共 5 条递增）。

**验证**
- `npm run check` 通过（90 个 JS/MJS 语法通过，0.4.0 / SPEC v2.1 / DSH 0.3.0-rc.4，文档链接有效）。
- 全量离线测试 `422 tests / 399 pass / 0 fail / 23 skipped`（`client-render.test.mjs` 15/15 通过，含新增 6 条）。
- 其余最终验证（SPEC §1.2 SHA-256、联网上游兼容测试、`npm pack --dry-run`、真实 `0.3.0-rc.4` 宿主挂载零豁免 `runtime-audit.json`、`TEST-CASES.md` 机审、禁区 diff 与工作树干净）见交付报告。

**状态**：Phase 3 Commit 5 完成，`G-1 ~ G-6` 全部由代码重构与自动化测试销账关闭；未 `git push`。

---

## 203 · 2026-12-23 · 修复命令通道附件默认与负向标志、workspace.json 迁移覆盖解绑及 targetRoot 透传

**背景**：对 Phase 3 提交（DEVLOG 198–202）做逐行代码审计时检出 3 处边界缺陷与 1 处文档数字未同步：① `src/host/commands.js` 的 `handleMover` 命令入口仍以 `args.includes('--attachments')` 决定附件开关（导致聊天框 `/mover export` 或客户端 404 回退命令通道时默认漏导附件），且 `flags` 未纳入 `--no-attachments`（会被误当作 `sessionId`）；② `src/core/workspace-state.js` 的 `mergeImportedWorkspacesIntoStorage` 在迁移覆盖或覆盖变更为未分组时未从旧工作区 `sessionIds` 移除会话，会在 `storages/workspace.json` 留下双记账；③ `src/core/import-pack.js` 的 `importSessionsToDisk` 直接调用时漏向 `planImport` 透传 `input.targetRoot`；④ `docs/TEST-CASES.md §6` 联网 compat 与落盘计数未同步到最新实测值。按 Trigger B 先补 3 条失败单测再最小修复。

**变更**
- `src/host/commands.js`：`handleMover` 导出分支改为 `attachmentMode = !args.includes('--no-attachments')`，`flags` 与 `USAGE` 补齐 `--no-attachments` 与 `--include-files` 别名。
- `src/core/workspace-state.js`：`mergeImportedWorkspacesIntoStorage` 对本次实际写入集 `W`（`action !== 'skip'`）先从非目标工作区的 `sessionIds` 中移除会话（含覆盖变更为无 `workspaceKey` 的未分组场景），再写入目标工作区，保证唯一归属。
- `src/core/import-pack.js`：`importSessionsToDisk` 调用 `planImport` 时透传非空 `input.targetRoot`。
- 测试与文档：`tests/unit/commands.test.mjs`、`tests/unit/register.test.mjs`、`tests/unit/import-pack.test.mjs` 新增 3 组回归断言；`docs/TEST-CASES.md §6` 与 `docs/INDEX.md` 同步最新实测基线计数与 DEVLOG 203 指针。

**验证**
- 修复前 3 条新增回归单测均精准失败；修复后 `npm run check`、`git diff --check` 与全量离线测试 `424 tests / 401 pass / 0 fail / 23 skipped` 全部通过。

**状态**：Phase 3 验收收口完成，工作区干净（未 `git push`）。

---

## 204 · 2026-04 · 追加 ADR-0027 并升版 SPEC v2.2 适配 DSH 0.4.0 多目录工作区与 environment/change

**背景**：DeepSeek Harness 宿主发布 `0.4.0-rc.1`（release `dsh-v0.4.0-rc.1`）。按 Trigger A 跑完 D0–D3 与防线 ①（`check-upstream` 17 包 / 147 变更文件，`audit-context --target 0.4.0-rc.1` 扫描 398 包检出 1 个未归类事件 `environment/change` 及 `workspace` 存储域 v2→v3）后，按轨道 β 五步闭环顺序先完成第 1–4 步（文档先于实现）。

**变更**
- `docs/DECISIONS.md`：顶部索引与文末追加 `ADR-0027`，固化用户确认的三项决策（`engines.dsh >=0.2.0 <0.5.0` 插件版本维持 `0.4.0`；`workspace` v3 主目录完整迁移 + 可选附加目录 `extraDirectories` 且 Web UI 高级选项「导出工作区附加目录」与「全量打包」默认勾选；`environment/change` 归类 `LOCALIZE_ENV` 重绑目标 `defaultEnvironmentId` / 未分组新 UUID、`repair` 保留原值；跳过 `~deleting-` JSONL 删除残留目录）。
- `docs/SPEC.md`：升版 `v2.1 → v2.2`（§1.2.1 更新 `R-3~R-7`/`B-1` 并新增 `L-5`，§1.2.2 更新 `workspace` v3 描述，§1.2.4 插入 `#17 environment/change` 并更新公式为 `REMAP_PATH 6 + LOCALIZE_ENV 4 + BOUNDARY_EXCLUDE 2 + VERBATIM 54 = 66`；更新 FR-4/FR-8、§5.1/§5.2 `extraDirectories` 与附录 `v2.2`）。
- `AGENTS.md`、`README.md`、`docs/INDEX.md`：同步 SPEC 版本指针至 `v2.2` 与 `ADR-0001~0027`；基线快照指针暂维持 `0.3.0-rc.4` 待 Step 4 冻结。

**验证**
- `npm run check` 与 `node scripts/compat/audit-context.mjs --target 0.4.0-rc.1`（见提交前实测输出）。

**状态**：轨道 β 第 1–4 步完成，静态上下文差集归零；下一步进入 Step 2 源码适配（未 `git push`）。

---

## 205 · 2026-04 · 适配 DSH 0.4.0 工作区 v3 多目录、environment/change 本地化与全量打包默认项

**背景**：完成 Step 1（`ADR-0027` + `SPEC v2.2` + `audit-context --target 0.4.0-rc.1` 归零）后，按轨道 β 第 5 步全面适配核心库、Host 服务、独立 CLI 与 Web UI，并放宽 `engines.dsh` 至 `>=0.2.0 <0.5.0`（插件版本保持 `0.4.0`）。

**变更**
- `package.json`：`engines.dsh` 更新为 `">=0.2.0 <0.5.0"`。
- `src/core/`：
  - `manifest.js`：校验可选字段 `manifest.workspaces[].extraDirectories`（`SCHEMA_VERSION = 2` 不变，双向兼容）；
  - `workspace-state.js`：新增 `extractWorkspacesFromStorage` 与 `allocateWorkspaceEnvironmentIds`；`mergeImportedWorkspacesIntoStorage` 兼容读写 v2 与 DSH 0.4.0 原生 v3（`tables.workspaces` 含 `defaultEnvironmentId` 且无 `path`，`tables.environments` 存 `[main, ...extras]`）；
  - `plan-export.js` / `export-closure.js`：支持 `includeExtraDirs`（默认 `true`），按 `cwd`（含附加目录）优先匹配并保留 `sessionIds` 消歧与无 `cwd` 回退，支持 `workspaces/<key>/extra/<index>/files/...`；修复 `includeExtraDirs` TDZ；
  - `plan-import.js` / `workspaces.js`：为 `extraDirectories` 规划冲突安全落点与 `byRoot` 映射，按需挂接字段（不破坏无附加目录的历史快照结构）；`restoreWorkspaceFiles` 复用 3×3 权限与备份逻辑还原附加目录；
  - `session-rewrite.js` / `import-pack.js`：支持 `extraPathMappings` 与 `environment/change.data.id` 本地化重绑（`targetEnvironmentId` / 未分组新本地 UUID / `repair` 保留原值）。
- `src/host/`：`catalog.js` 新增 `readHostWorkspaceDirectories` 兼容旧 `workspace.path` 与 0.4.0 `environments`；`register.js` 支持 `setResources` 写入附加目录并返回 `defaultEnvironmentId`；`commands.js` 在 `registerWorkspaces` 后原子校准 `environment/change.data.id`、支持 `--no-extra-dirs` / `--no-full`、过滤 `~deleting-` 残留目录；`exec-route.js` 透传 `options`；`index.js` 修复 `repairWorkspaceGrouping` 避免无 `.path` 崩溃与 `WorkspaceSessionOwnedError`。
- `src/cli/index.js`：支持 v3 `workspace.json` 读写、预分配 `environmentIdByWorkspaceKey` 单遍对齐、`--extra-dirs`/`--no-extra-dirs`/`--no-full` 与 `~deleting-` 过滤。
- `src/client/client.js`：导出页「高级选项」双导出模式均展示，「全量打包（不排除任何目录）」与「导出工作区附加目录」默认勾选（`true`）；同步读取 `baseline.environments` / `listCatalog` 的 `extraPaths` 并纳入体积测算与预览摘要。
- 测试：`tests/compat/audit-context.test.mjs` 对齐 SPEC v2.2（14/9/66）；`tests/unit/{manifest,session-rewrite,register,commands}.test.mjs` 与 `tests/e2e/{client-render,cli}.test.mjs` 补齐 v3 多目录、`environment/change`、`~deleting-`、`repairWorkspaceGrouping` 与 UI 默认勾选项覆盖。

**验证**
- `npm run check` 与全量离线测试（见提交前实测输出）。

**状态**：Step 2 完成；下一步进入 Step 3 探测、审计与 CI 夹具增强（未 `git push`）。

---

## 206 · 2026-04 · 增强 macOS 宿主探测、v3 运行时审计与跨平台多目录 CI 夹具

**背景**：配合 DSH `0.4.0-rc.1` 巡检与后续 R4/R5 真机回归，补齐 macOS 桌面版 CLI 探测路径、防线 ② 对 `workspace.json` v3 `tables.environments` 的金丝雀检查，以及 CI 跨平台夹具的多目录 + `environment/change` 覆盖。

**变更**
- `scripts/compat/probe-host.mjs` & `scripts/ci/run-host-boot.mjs`：新增 macOS 桌面版 CLI 候选路径（`/Applications/DeepSeek Harness.app/...` 与 `~/Applications/...`）；`run-host-boot.mjs` 在 `CI` 环境下保持 `PATH` 优先，本地非 `CI` 下优先桌面端避免命中陈旧 nvm 全局包。
- `scripts/compat/audit-runtime-home.mjs` & `tests/compat/audit-runtime-home.test.mjs`：防线 ② 额外遍历 v3 `tables.environments[*].resources[*]` 检查 `path.isAbsolute` 及 `canary`/`canaryHost` 残留，并补充正反单测。
- `scripts/ci/cross-pack-fixture.mjs` & `scripts/ci/run-host-boot.mjs`：源端夹具升级为 v3 双目录工作区（主目录 + `ws-extra-附加库/shared/helper.js`）+ `environment/change`（`ws-canary-source-env-001`）+ 引用附加目录的 `tool/call.meta.cwd`；`run-host-boot.mjs` 新增附加目录落盘、v3 `workspace.json` 双目录 `resources` 与 `environment/change.data.id === targetEnvId` 断言。

**验证**
- `npm run check` 与全量离线测试（见提交前实测输出）。

**状态**：Step 3 完成；下一步进入 Step 4 R4/R5 真机实测、冻结基线与文档/CI 联动收口（未 `git push`）。

---

## 207 · 2026-12-28 · 修复 POSIX 符号链接工作区重复打包与跨平台夹具 v4 事件序

**背景**：在真实 macOS DeepSeek Harness `0.4.0-rc.1` 宿主上执行 R4（`cross-pack-fixture` + `run-host-boot` + 防线 ②/③）与 R5（Headless Chrome CDP Web UI 冒烟）实测时，捕获到 2 处真实问题。

**变更**
- `src/core/export-closure.js`：`exportPathKey` 在非 `win32` 环境下对现存路径执行 `realpathSync` 归一（不存在路径回退原字符串），修复 macOS `/tmp` 与 `/private/tmp` 符号链接导致同一工作区被重复打包为 `ws-1` / `ws-2` 的缺陷。
- `tests/unit/commands.test.mjs`：新增 POSIX 符号链接工作区去重回归单测（`{ skip: process.platform === 'win32' }`），断言 `workspaceRegistry` 注册 `real-ws`、`header.cwd` 为 `link-ws` 时仅产出单一 `ws-1`。
- `scripts/ci/cross-pack-fixture.mjs`：修正合成会话事件顺序（将 `environment/change` 置于 `turn/start` 之前，附加目录路径改用合法 `workspace-root/change`），通过 DSH `0.4.0-rc.1` `decodeStoredLog` 严格校验。

**验证**
- `npm run check` 与全量离线/联网测试（见提交前实测输出）；
- R4 真机 `run-host-boot`：`runtime-audit OK: residueCount=0 violations=0 exemptedGaps=0 unclassifiedFiles=0 files=77`；`OK (darwin, source=darwin, listed=3, sessionsOnDisk=3)`；
- R5 真机 Headless Chrome CDP：CSS 变量、`fullMode` & `extraDirs` 默认 `checked: true`、导出 → 自动预览（含 `含 1 个附加目录`）→ 导入闭环通过，`consoleErrors: []`、`exceptions: []`。

**状态**：代码修复与回归测试完成；下一步冻结 `0.4.0-rc.1` 基线并收编报告与全库联动文档（DEVLOG 208，未 `git push`）。

---

## 208 · 2026-12-28 · 冻结 DSH 0.4.0-rc.1 基线、收编检出与修复报告并同步全库文档与 CI

**背景**：继 Commit 4（`9b4697d` / DEVLOG 207）修复 macOS `/tmp` 符号链接重复 `ws-2` 缺陷与跨平台夹具 v4 事件序后，冻结 DSH `0.4.0-rc.1` 基线并完成 `AGENTS.md §2` 联动矩阵收口。

**变更**
- `docs/compat/baseline/0.4.0-rc.1.json`：冻结 17 个契约包 / 540 文件基线（保留全部历史基线快照）。
- `docs/compat/reports/detect-0.4.0-rc.1.md` & `fix-0.4.0-rc.1.md`：按 `UPSTREAM-COMPAT.md` §7.1/§7.2 模板收编 Release Notes 映射、D0–D5 证据、三道防线结果、R1–R6 实测与 10 文档核对表。
- `.github/workflows/cross-platform.yml`、`tests/compat/cli.test.mjs`、`docs/DESIGN.md`、`docs/UPSTREAM-COMPAT.md`、`docs/TEST-CASES.md`、`docs/RELEASE.md`、`README.md`、`docs/INDEX.md`：全面同步 `0.4.0-rc.1` 基线、`engines.dsh >=0.2.0 <0.5.0`、SPEC `v2.2`（14 域 / 9 头 / 66 事件）；诚实区分本地 macOS 实测与云端 CI 待 push 复验。

**验证**
- `npm run check`：退出码 `0`（`90 个 JS/MJS 语法通过 | 版本 0.4.0 | SPEC v2.2 (14域/9头/66事件) | DSH 基线 0.4.0-rc.1 | 93 个文档链接有效`）
- 离线全量测试：`433` 项 / `430` 通过 / `0` 失败 / `3` 跳过（仅联网用例）
- 联网 `DSH_COMPAT_NETWORK=1` compat 套件：`53` 项 / `53` 通过 / `0` 失败 / `0` 跳过
- `check-upstream.mjs --target 0.4.0-rc.1`：退出码 `0`（`{"ok":true,"changed":false,"baseline":"0.4.0-rc.1","target":"0.4.0-rc.1"}`）
- `audit-context.mjs --target 0.4.0-rc.1`：退出码 `0`（`ok: true`，`packagesScanned: 398`，`66/66` 事件、`9/9` Header、`3/3` origin、`0` unclassified / `0` specOnlyActive）
- `probe-host.mjs`：退出码 `0`（`/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`，`0.4.0-rc.1`）
- `npm pack --dry-run`：退出码 `0`（`45` 文件，`219.6 kB`）

**状态**：DSH `0.4.0-rc.1` 巡检与轨道 β 适配闭环完成（未 `git push`）。

---

## 209 · 2026-12-30 · 准备 0.5.0 npm 发版（版本与发布文档联动）

**背景**：`4fbca94` 推送后云端 CI 已通过（用户确认）。检查 npm registry 发现已发布 `0.4.0` 与 `0.4.1`（git 亦有 `tag: v0.4.1`），而 `package.json` 仍为 `0.4.0`；经用户确认，因包含 DSH `0.4.0-rc.1` 工作区 v3 多目录适配与默认行为变更，按 0.x 语义化升 minor 发布 `0.5.0`。

**变更**
- `package.json`：`version` `0.4.0` → `0.5.0`。
- `docs/RELEASE.md`：标题、§0.1 发布要点、历史发布摘要（合并 `0.4.1 / 0.4.0`）、§0 前置条件、§2 回滚命令与 §4 tag 命令同步至 `0.5.0`。
- `README.md`：npm 安装状态、本地 `.tgz` 示例、状态区同步 `0.5.0`，并补写 `0.5.0` 行为变更说明。
- `docs/INDEX.md`：更新当前状态日期、`0.5.0` 版本与发布状态、下一步与最近变更指针（DEVLOG 209）。

**验证**
- `npm run check`、全量离线测试、`npm pack --dry-run` 与 `git diff --check`（见提交前输出）。
- `npm whoami` 返回 `E401`（本机未登录 npm），需用户执行 `npm login` 后手动 `npm publish --access public` 并推送 `v0.5.0` tag。

**状态**：`0.5.0` 发布材料就绪，待用户执行 `npm publish` 与 `v0.5.0` tag（未 `git push`）。
