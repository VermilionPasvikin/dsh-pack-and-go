# 项目维护纪律与自动化地图（dsh-pack-and-go）

> 本文件是面向 AI 与维护者的**自包含总入口（规则 + 路由 + 索引）**，不依赖外部 `~/.dsh/AGENTS.md` 即可独立生效。

## 0. 项目定位与硬红线

- **项目**：`dsh-pack-and-go` —— 跨平台 DSH Cordis 插件（Host + Client + 独立 CLI），把 DSH 的「对话 + 工作区」打包为 `.dshpack` 并在任意平台 DSH 间恢复。
- **生命周期**：**外围特性冻结 · 上下文等价随宿主受控演进**（[docs/SPEC.md](docs/SPEC.md) v2.2 双轨生命周期定位，ADR-0025 / ADR-0026 / ADR-0027）。外围特性冻结、默认不新增功能；维护工作聚焦于 DSH 宿主升级适配（轨道 α 实现契约适配）与上下文结构/等价性演进（轨道 β，经 SPEC §7.4 五步文档自更新闭环受控推进），以及缺陷与安全修复、跨平台稳定性及文档同步。
- **三大维护期兼容契约**（无 ADR 禁止破坏）：
  1. **包格式兼容**：`SCHEMA_VERSION = 2` 向后兼容，历史版本（0.2.x / 0.3.x）导出的 `.dshpack` 必须始终可被新版导入；
  2. **接口兼容**：CLI 既有命令与选项、`/api/mover/exec` 既有 `action`、错误码 `E_*` 只增不删不改义；
  3. **零外部依赖**：仅使用 Node.js 内置 API（`engines.node ^24.22.3 || >=26.13.1`），不引入第三方运行时依赖。
- **绝对禁止**：
  - **绝不读写用户真实 `~/.dsh` 下的产品数据与凭据**（`sessions/`、`storages/`、`attachments/`、`profiles/`、`.credentials.yaml`），绝不把真实用户数据写进仓库、日志或测试；
  - 绝不为了“跑通”而跳过校验、静默吞错误或删除用户文件；
  - 绝不在无 ADR 的情况下修改已冻结的需求规格或包格式。

## 1. 进场必读与维护任务路由（Trigger → Runbook）

聊天记录不是事实来源。每次新会话只先读两份轻量文档：

1. [docs/INDEX.md](docs/INDEX.md) —— 当前版本、宿主兼容基线、下一步与未决项
2. [docs/DEVLOG.md](docs/DEVLOG.md) 最近 2 条 —— 刚刚发生了什么

随后按**触发场景**路由，只加载本次任务需要的文档，避免无谓通读全库：

| 触发场景 | 必读文档 | 标准动作流 |
|---|---|---|
| **A. DSH 宿主升级巡检 / 升级后异常** | [docs/UPSTREAM-COMPAT.md](docs/UPSTREAM-COMPAT.md) | 跑 D0–D6（含三道完备性防线：`audit-context` 静态上下文载体差集 + `audit-runtime-home` 源绑定金丝雀残留与 `DSH_HOME` 落盘文件差集）→ 写 `docs/compat/reports/detect-<ver>.md` → 按轨道 α（实现契约适配，不改 SPEC）或轨道 β（ADR → SPEC v2.x 自更新 → 下游联动）处理 → R1–R6 回归 → `freeze-baseline` 升级基线并完成 §2 联动同步 |
| **B. Bug / 边界缺陷修复** | [docs/DESIGN.md](docs/DESIGN.md) 对应节 + [docs/TEST-CASES.md](docs/TEST-CASES.md) | 在一次性 `DSH_HOME` 最小复现 → **先补失败自动化测试** → 最小代码修复（不顺手重构）→ 全量回归 → 视需补录用例 |
| **C. 版本发布与渠道同步** | [docs/RELEASE.md](docs/RELEASE.md) | 跑 `npm run check` + 全量测试 + `npm pack --dry-run` → push 等 `.github/workflows/cross-platform.yml` 三平台与 `host-boot` 全绿 → 用户执行 `npm publish` 与 tag 推送 |
| **D. 破例改需求 / 兼容策略取舍** | [docs/DECISIONS.md](docs/DECISIONS.md) + [docs/SPEC.md](docs/SPEC.md) | 先与用户确认 → 在 `DECISIONS.md` 追加 ADR 并更新顶部速查索引 → 升版 `SPEC.md` → 再实现 |

发现文档与代码不一致：以代码与 git 历史为准，并单独提交修正文档。

## 2. 联动修改不变量表（Coupled-Change Matrix）

修改左侧项时，**必须**同步检查右侧全部关联文件，防止文档、配置与 CI 漂移：

| 变更动作 | 必须同步的位置 |
|---|---|
| **升级 DSH 验证基线版本** | ① `docs/compat/baseline/<ver>.json`（`freeze-baseline.mjs`） ② [.github/workflows/cross-platform.yml](.github/workflows/cross-platform.yml) 中的 `@deepseek-ai/dsh@<ver>` ③ [package.json](package.json) `engines.dsh`（若跨范围） ④ [README.md](README.md) 与 [docs/RELEASE.md](docs/RELEASE.md) 的已验证版本 ⑤ `docs/compat/reports/detect-<ver>.md` ⑥ [docs/INDEX.md](docs/INDEX.md) |
| **发布插件新版本** | ① [package.json](package.json) `version` ② [docs/RELEASE.md](docs/RELEASE.md) ③ [README.md](README.md) 版本号 ④ [docs/INDEX.md](docs/INDEX.md) 当前状态 |
| **增删源码或测试文件** | ① 运行 `npm run check` 确认新文件被自动语法检查覆盖 ② 运行 `npm pack --dry-run` 确认 [package.json](package.json) `files` 白名单无遗漏或误打 |
| **新增/变更 DSH 服务或存储格式依赖** | ① [docs/UPSTREAM-COMPAT.md](docs/UPSTREAM-COMPAT.md) §2 ② [scripts/compat/config.mjs](scripts/compat/config.mjs) `WATCH_PACKAGES` ③ [docs/DESIGN.md](docs/DESIGN.md) §9 ④ 重新 `freeze-baseline` |
| **宿主新增/变更上下文载体（触发 SPEC §7.3 信号或任一完备性防线报新载体）** | ① 证据固化：`audit-context` JSON、`runtime-audit.json`、`probe-host` 输出 ② 逐项归类五类策略（新边界先向维护者确认）③ [docs/DECISIONS.md](docs/DECISIONS.md) 追加 ADR 及顶部索引 ④ [docs/SPEC.md](docs/SPEC.md) §1.2 / FR / NFR / §6 / §8 更新并升版 `v2.x` 至 `audit-context` 差集归零 ⑤ 下游同步：[docs/DESIGN.md](docs/DESIGN.md)、`src/`、[docs/TEST-CASES.md](docs/TEST-CASES.md)、[scripts/ci/cross-pack-fixture.mjs](scripts/ci/cross-pack-fixture.mjs)、[docs/UPSTREAM-COMPAT.md](docs/UPSTREAM-COMPAT.md) §2 ⑥ 更新 `detect-<ver>.md` 并重新 `freeze-baseline`（详见 `UPSTREAM-COMPAT.md` §5.2/§5.4；未完成前不得先改实现试探性适配） |

## 3. 仓库地图与文档导航

```
.
├─ AGENTS.md                         # 本文件：维护纪律、路由表与验证速查
├─ README.md                         # 用户安装、Web UI / CLI 用法与包协议简介
├─ package.json                      # 唯一版本号真源、engines、bundle/client 声明
├─ cordis.patch.yml                  # DSH Cordis 插件加载声明
├─ locale/ & icon.svg & screenshots.json # 国际化文案与市场展示元数据
├─ .github/workflows/
│  ├─ cross-platform.yml             # 发布闸门：三平台（含 Node 26）+ 双平台真实宿主交叉导入 boot
│  └─ upstream-watch.yml             # 上游 DSH 契约定时/手动巡检（check-upstream + audit-context 双检查）
├─ scripts/
│  ├─ check.mjs                      # 零依赖语法检查、文档/CI 防漂移与 SPEC §1.2 上下文总表门禁（npm run check）
│  ├─ ci/                            # 跨平台 .tgz 交付态、迁移夹具与真实宿主 boot 驱动
│  └─ compat/                        # 宿主跨版本工具链（probe-host / check-upstream / audit-context / audit-runtime-home / freeze-baseline）
├─ src/
│  ├─ core/                          # 纯 Node 核心（zip、zstd 帧、路径净化、规划、原子提交）
│  ├─ host/                          # Cordis Host 服务（catalog、commands、exec-route、task-registry）
│  ├─ client/                        # Web UI 单文件组件（sidebar.footer.action + shell.overlay）
│  └─ cli/                           # 独立 CLI（export / import / repair）
├─ tests/
│  ├─ unit/                          # core 与 host 单元测试
│  ├─ e2e/                           # 一次性 DSH_HOME 端到端与 CDP 脚本
│  └─ compat/                        # 跨版本维护脚本测试
└─ docs/
   ├─ INDEX.md                       # 唯一原地更新的状态面板与文档地图
   ├─ UPSTREAM-COMPAT.md             # DSH 宿主升级检出-修复-回归手册（D0–D6 · 三道完备性防线 · 双轨自更新闭环 · R1–R6）
   ├─ RELEASE.md                     # 发布与回滚手册（npm / dsh-market）
   ├─ SPEC.md                        # 需求规格与 .dshpack v2 契约（v2.2，双轨生命周期）
   ├─ DESIGN.md                      # 现行技术设计与导入/导出行为决策树
   ├─ DECISIONS.md                   # ADR 决策记录（顶部含速查索引，只追加）
   ├─ TEST-CASES.md                  # 黑盒用例与跨平台 CI 矩阵
   ├─ DEVLOG.md                      # 维护期开发日志（只追加，编号递增）
   ├─ TASKS.md                       # 维护期活跃工单池（仅跨会话多步专项使用）
   ├─ compat/                        # DSH 契约基线快照（baseline/）与检出报告（reports/）
   └─ archive/                       # 只读历史封存区（开发期过程稿与旧卷，默认不读不改）
```

> **归档区规则**：`docs/archive/` 存放开发期（0.1.0–0.3.2）的历史过程稿、旧卷日志与已完成 WBS，**不代表现行实现**。除追溯历史原因外，AI 默认不读取、绝不修改其中文件。

## 4. 提交、DEVLOG 与工单纪律

- **原子提交**：每个逻辑变更一个 commit；功能修复、重构、文档、CI 配置不混在同一次提交。
- **DEVLOG 先行**：提交前在 [docs/DEVLOG.md](docs/DEVLOG.md) 追加一条（编号递增），提交信息格式 `<type>: <中文摘要> (devlog NNN)`，`type ∈ {feat, fix, docs, chore, refactor, test, ci}`。
- **禁止擅自推送**：不擅自 `git push`、不 force-push、不改写已提交历史。
- **维护闭环 vs 多步工单**：
  - 单次可闭环的维护动作（例行巡检、小缺陷修复、文档更新）直接走「复现/验证 → DEVLOG → commit」，无需在 `docs/TASKS.md` 建里程碑；
  - 仅当遇到跨会话、多步骤的大维护专项（如 DSH 大版本破坏性升级）时，在 [docs/TASKS.md](docs/TASKS.md) 登记工单并按序推进，每完成一项同步更新状态、DEVLOG 与 commit。

## 5. 测试优先：验证命令、沙箱陷阱与诊断开关速查

**原则**：每次修改完成后先自己尽最大努力自动验证，**不要**未自测就请用户复测；仅把无法自动化的最后一公里（视觉观感、Electron 桌面端交互）留给人工，并附最小复现步骤与明确确认项。未验证项必须显式标注「未验证」。

### 标准验证命令（仓库根目录执行）

| 用途 | 命令 | 说明 / 陷阱 |
|---|---|---|
| 语法 + 文档/CI 防漂移门禁 | `npm run check` | 运行 `scripts/check.mjs`，自动校验全量 JS/MJS 语法、版本与基线一致性、核心文档互链 |
| 全量单测 + E2E + 兼容测试 | `node --test "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs" "tests/compat/**/*.test.mjs"` | **Node 24 下 glob 必须加引号**；受限沙箱（禁子进程 spawn）加 `--experimental-test-isolation=none` |
| 联网验证上游兼容脚本 | `DSH_COMPAT_NETWORK=1 node --test --experimental-test-isolation=none "tests/compat/**/*.test.mjs"` | 需网络可达 `registry.npmjs.org` |
| 宿主版本探测 / 上游检出 / 冻结基线 | `node scripts/compat/probe-host.mjs`<br>`node scripts/compat/check-upstream.mjs --target auto`<br>`node scripts/compat/freeze-baseline.mjs --version <ver>` | 退出码：`check-upstream` `0=无变化 / 1=检出变化 / 2=错误`；`probe-host` / `freeze-baseline` `0=成功 / 2=错误` |
| 静态上下文完备性差集（防线 ①） | `node scripts/compat/audit-context.mjs --spec-only`<br>`node scripts/compat/audit-context.mjs --target <ver>` | 退出码：`0=差集为空 / 1=检出未归类或漂移上下文载体（触发轨道 β）/ 2=错误`；`--spec-only` 纯离线校验 `SPEC.md` §1.2 三张表（`npm run check` 第 6 步自动调用）；在线模式最后一行输出紧凑 JSON 报告 |
| 源绑定金丝雀残留 + `DSH_HOME` 落盘文件差集（防线 ②/③） | `node scripts/compat/audit-runtime-home.mjs --home <带 .dsh-e2e-marker 的临时 DSH_HOME> --canary <prefix> [--canary-host <host>] [--expect-verbatim-canary] [--same-platform] [--ignore-rel a,b] [--allow-open-gaps G-1,...]` | 退出码：`0=通过 / 1=检出源残留或未归类落盘文件 / 2=参数、安全门禁（缺标记/指向真实 ~/.dsh）或执行错误`；`run-host-boot.mjs` 自动调用并写 `<log-dir>/runtime-audit.json`；`--allow-open-gaps` 仅接受 `G-1,G-2,G-3,G-4` 且豁免记入 `exemptedGaps`（不静默忽略） |
| CLI 一次性往返与会话修复预演 | `node src/cli/index.js export\|import\|repair --home <临时HOME> ...` | `repair` 支持 `--dry-run` 与 `--session <id>` |
| 发布包清单预检 | `npm pack --dry-run` | 核对 `files` 白名单与包体积，不残留 `.tgz` |

### 诊断与宿主探针环境变量

- **生产诊断门控**（默认静默，排障时开启）：Host 侧 `DSH_PACK_AND_GO_DEBUG=1`（写 `%TEMP%/mover-debug.log`）；浏览器控制台 `window.__DSH_PACK_AND_GO_DEBUG__ = true`。
- **宿主启动探针**（仅在一次性 `DSH_HOME` 中使用，详见 `docs/UPSTREAM-COMPAT.md` §4 D4）：
  - `DSH_PACK_AND_GO_SELFTEST=1`（必开，`apply()` 与 catalog 读取）
  - 可组合：`DSH_PACK_AND_GO_SELFTEST_LIST=1` / `_FOLLOW=1` / `_CMD=1` / `_REBUILD=1` / `_EXPORT=1` / `_IMPORT=1`（配合 `_PACK` 与 `_TARGET`）。
- **无头浏览器验证**：优先 Chrome/Edge CDP（`--headless=new --remote-debugging-port=9222` + Node 内置 `WebSocket`，参考 `tests/e2e/cdp/*.mjs`）。

### 一次性测试工作区约定

- 统一建在 `%TEMP%\dsh-pack-and-go-e2e-<随机>`（POSIX 为 `/tmp/dsh-pack-and-go-e2e-<随机>`），目录内写入 `.dsh-e2e-marker` 标记文件；
- 验收必须附可复查证据（命令与真实输出、JSON 断言、日志片段或截图路径）；测试产物保留在临时目录供复查，不污染仓库，**绝不触碰真实 `~/.dsh`**。
