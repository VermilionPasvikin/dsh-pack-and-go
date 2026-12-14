# 项目纪律（dsh-pack-and-go）

> 本文件是**入口**，不是全部内容。全局纪律见 `~/.dsh/AGENTS.md`（自动加载），本文件只补充项目特定规则；两者冲突时取更严格者。

## 0. 开工前必读（上下文不可靠）

聊天记录不是事实来源。每次新会话或新任务，按顺序读：

1. `docs/INDEX.md` —— 当前阶段、下一步、未决项
2. `docs/TASKS.md` —— 当前任务与下一个任务（唯一任务来源）
3. `docs/DEVLOG.md` 最近 3 条 —— 刚刚发生了什么
4. 本次任务涉及的 `docs/SPEC.md` 章节；写代码前再读 `docs/DESIGN.md`
5. 涉及取舍时查 `docs/DECISIONS.md`

发现文档与代码不一致：以代码与 git 历史为准，并立即修正文档（单独提交）。

## 1. 项目事实

- 名称：dsh-pack-and-go（暂名）；形态：DSH Cordis 插件（Host + Client），跨平台。
- 目标：任意平台 DSH 之间打包/导入「对话 + 工作区」。
- 规格：当前规格见 `docs/SPEC.md`（冻结后经 ADR 升版）。

## 2. 文档导航

| 要查什么 | 去哪个文档 |
|---|---|
| 需求、范围、验收标准 | `docs/SPEC.md` |
| 决策、备选方案、后果 | `docs/DECISIONS.md` |
| 技术设计、模块、接口 | `docs/DESIGN.md` |
| 开发日志、验证记录 | `docs/DEVLOG.md` |
| 当前状态、下一步、未决项 | `docs/INDEX.md` |
| **任务分解与下一个任务** | **`docs/TASKS.md`** |
| **DSH 宿主更新后的检出-修复-回归流程** | **`docs/UPSTREAM-COMPAT.md`**（宿主升级/用户报升级后异常时必读） |

## 3. 提交纪律

- **每个逻辑变更一个 commit**；功能、重构、文档不混在同一次提交。
- **提交前**在 `docs/DEVLOG.md` 追加一条（编号递增），提交信息末尾写 `(devlog NNN)`。
- 提交信息：`<type>: <中文摘要>`，type ∈ feat/fix/docs/chore/refactor/test。
- 不擅自 `push`、不 force-push、不改写已提交历史。
- 重大取舍先写 ADR（`docs/DECISIONS.md`），再实现。

## 4. 开发纪律

- 先读后改：相关 SPEC 节 + DESIGN + 现有代码；不凭记忆改接口。
- 最小改动；不顺手重构；范围外问题记入 DEVLOG，不顺手修。
- 用证据验收：写清命令与真实输出；未验证必须标注“未验证”。
- 不新增依赖；确需新增时先写 ADR（理由 + 替代方案 + 影响）。
- 核心逻辑必须有单元测试；E2E 只用一次性 `DSH_HOME`（`%TEMP%` 下带标记的目录），**绝不读写真实 `~/.dsh` 数据**。
- **宿主跨版本维护**：本机 DSH 升级后、或用户报告「升级 DSH 后插件异常」时，先按 `docs/UPSTREAM-COMPAT.md` §4 执行检出（D0–D5）；需要修复时按 §5 决策树；修复后必须走 §6 回归（R1–R6）并升级基线（freeze-baseline）。任何新增 DSH 依赖都要同步更新该文档 §2 与 `scripts/compat/config.mjs` 的 `WATCH_PACKAGES`。
- 临时文件放 `%TEMP%`；不删除用户数据。

## 5. 目录结构

```
.
├─ AGENTS.md           # 本文件：纪律与导航
├─ README.md           # 项目简介
├─ docs/
│  ├─ INDEX.md         # 当前状态 + 文档地图
│  ├─ SPEC.md          # 需求规格（v1.0，已冻结）
│  ├─ DESIGN.md        # 技术设计
│  ├─ DECISIONS.md     # ADR（只追加）
│  ├─ TASKS.md         # 项目分解与任务清单（唯一任务来源）
│  └─ DEVLOG.md        # 开发日志（只追加）
├─ src/                # 实现（core / host / client / cli）
└─ tests/              # 单元与 E2E
```

## 6. 禁止

- 把真实 `~/.dsh`、用户会话、凭据写进仓库、日志或测试。
- 为了“跑通”而跳过校验、静默吞错误、删除用户文件。
- 在无 ADR 的情况下改变已冻结的需求或包格式。

## 7. 任务接续（每完成一个任务后自动取下一个）

唯一任务来源：`docs/TASKS.md`。每完成一个任务，按顺序执行：

1. 在 `TASKS.md` 把该任务标记 `✅` 并填完成日期；
2. 在 `DEVLOG.md` 追加一条（编号递增）；
3. 提交一次（信息末尾带 `(devlog NNN)`）；
4. **取下一个任务**：按“里程碑编号 → 任务编号”升序扫描，跳过 `✅/➖/⛔`，取第一个“前置任务全为 `✅`”的 `⬜`；
5. 当前里程碑全部 `✅` 时：先执行该里程碑的 DoD 验收（`TASKS.md` §1 表），通过后再进入下一里程碑；
6. 开始前复述三件事：任务 ID、要做什么、验收方式。

没有可执行任务时：报告阻塞原因并停止，**不自行扩大范围**。任务范围或顺序需要变化时，先写 ADR 再改 `TASKS.md`。

## 8. 测试优先：先自己验证，再请人复测

**原则**：每次修复/功能完成后，先自己尽最大努力验证，**不要**在未自测的情况下直接请用户重测。
用户只做“自测无法覆盖”的最后一公里（例如只能人工判断的视觉/交互观感）。

按以下顺序尝试（能走通就不停下）：

1. **纯逻辑/核心**：`node --test "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs"`；新增场景先补自动化测试。
2. **CLI 路线**：用一次性 `DSH_HOME`（`%TEMP%` 下带 `.dsh-e2e-marker`）跑
   `node src/cli/index.js export/import`，校验导出包、导入结果、会话文件、workspace 登记。
3. **Host 自检**：用插件内置的 `DSH_PACK_AND_GO_SELFTEST*` 环境变量验证命令/exec 路由与真实 DSH 服务交互。
4. **无头浏览器**：优先用 **Chrome/Edge 的 CDP**（`--headless=new --remote-debugging-port=9222` +
   Node 内置 `WebSocket`）驱动页面：导航、`Runtime.evaluate` 点击/取值、`Page.captureScreenshot` 截图；
   或 `npx playwright`（网络可用时）。截图与 DOM 文本作为证据。
5. 以上都不可行时，才把**最小复现步骤 + 已排除的假设 + 期望现象**交给用户，明确说“哪一步需要人工”。

**测试工作区**：在 `%TEMP%\dsh-pack-and-go-e2e-<随机>` 下创建（带 `.dsh-e2e-marker`），用于存放
导出包、日志、截图、临时 home；测试结束保留证据、不删除。**禁止**对真实 `~/.dsh` 做清空/导入验证。

**证据要求**：每个用例的“通过”必须附可复查证据（命令输出、JSON 断言、日志片段、截图路径）；
无法自动化时在计划文档里标注“人工”，并给出精确步骤。
