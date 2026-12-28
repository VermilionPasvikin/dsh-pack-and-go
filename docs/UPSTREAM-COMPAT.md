# DSH 宿主跨版本维护手册（UPSTREAM-COMPAT）

> 目标读者：**执行维护任务的 agent** 与维护者本人。本文档是 [SPEC.md](SPEC.md) §7 **规格自更新协议（Specification Self-Evolution Protocol）的唯一 How 操作手册**：把「DSH 宿主更新 → 检出变化 → 双轨分流 → 适配/自更新 → 回归 → 冻结基线」拆成可逐条执行的步骤，每一步给出：要运行什么、预期看到什么、退出码如何判读、不满足时下一步去哪。
>
> 文档分层：`SPEC.md` 只写 What（需求、判据、原则）；`DESIGN.md` 写设计机制；**本文档写上游检出、探针、差集脚本与操作流（How）**；`DECISIONS.md` 记录取舍（ADR，只追加）；代码与测试兑现规格。任何一层不得越位替代另一层。决策依据：ADR-0018、ADR-0024、ADR-0025；维护记录模板见 §7。

---

## 1. 定位、人机职责边界与双轨分流

### 1.1 为什么需要这份手册

dsh-pack-and-go 运行在 DSH 宿主进程内，依赖一批**跨版本不承诺稳定**的契约：Cordis 服务与 API、会话文件格式、`DSH_HOME` 数据目录布局、Client UI 运行时、插件加载与分发方言。DSH 升级（尤其 nightly/rc 渠道）可能改变这些契约，且破坏不一定立刻报错——可能表现为导入/导出静默出错、上下文载体被漏打包、或目标端会话打不开。

更隐蔽的风险是**上下文载体的完备性**：宿主新增一个 `storageDomain`、一个 `SessionHeader` 字段或一种 `KNOWN_SESSION_EVENT_TYPES` 事件时，插件代码本身不会报错，但迁移后的上下文已经不等价。为此 SPEC v2.0 §7 定义了三项完备性约束，本文档 §3 把它们落地为**三道自动化防线**：

| 防线 | 脚本 | 回答的问题 | 落地约束 |
|---|---|---|---|
| 防线 ① · 静态上下文载体全集差集 | `scripts/compat/audit-context.mjs` | 宿主新版本是否有任何事件 / Header 字段 / `origin` 枚举 / 存储域未在 `SPEC.md` §1.2 总表归类？ | SPEC §7.2 ① |
| 防线 ② · 源绑定金丝雀残留扫描 | `scripts/compat/audit-runtime-home.mjs`（`scanSourceResidue` / `auditRuntimeHome`） | 真实宿主导入后，结构化字段里是否仍残留源机路径 / 源机 host / 源机高权限预设？历史正文是否真的按 `VERBATIM` 保真？ | SPEC §7.2 ② |
| 防线 ③ · `DSH_HOME` 落盘文件差集 | `scripts/compat/audit-runtime-home.mjs`（`scanDshHomeFootprint`） | 真实宿主在一次性 `DSH_HOME` 里写出的每个文件，是否都落在打包面或显式 `BOUNDARY_EXCLUDE` 边界内？ | SPEC §7.2 ③ |

### 1.2 人机职责边界（SPEC §7.1）

- **维护者 / 需求方**：只把关**用户可感知等价性目标**（EQ-1~EQ-5，见 SPEC §1.1）与**显式声明的边界**（§1.2 的 `BOUNDARY_EXCLUDE`）；审阅 ADR 中的取舍与等价影响，批准 SPEC 升版。维护者**不需要**阅读 DSH 源码、逐字段枚举宿主内部符号或复核探针实现细节。
- **AI / 维护工具链**：负责从宿主最新实现与运行时探针中导出完整载体集合、与 §1.2 逐项比对、提出并验证五类策略归类、生成差项证据与 Gap / ADR 草案，并保证三项完备性约束有可重复证据。**上下文分解的完备性由三道自动化防线兜底**，不是靠人工记忆或阅读源码清单。
- **规格文本**：`SPEC.md` 写需求、判据与原则（What）；`DESIGN.md` 写设计与机制选择；本文档写 How；`DECISIONS.md` 记录取舍；代码与测试实现并验证规格。

### 1.3 双轨分流（ADR-0025）

| 轨道 | 名称 | 触发条件 | 是否改 `SPEC.md` | 流程 |
|---|---|---|---|---|
| **轨道 α** | 实现契约适配 | 宿主变化只触及插件与宿主之间的**实现级接口**（服务名/方法签名/返回字段/Client 运行时/slot/CSS token/patch 方言/依赖版本），或只是常规版本升级且未触发 §7.3 四类信号、三道防线差集为空、既有 EQ 判据仍成立 | **否**（只同步必要的版本指针与接口记录） | 证据固化 → 实现适配（含 `DESIGN.md` §4 等接口记录同步）→ R1–R6 回归 → `freeze-baseline` + 基线联动同步（AGENTS §2）→ DEVLOG/commit |
| **轨道 β** | 上下文结构 / 等价性演进 | 触发 SPEC §7.3 四类信号之一，或防线 ①/②/③ 任一新载体被检出（未归类事件、Header 字段、`origin` 枚举、存储域、落盘文件、结构化残留） | **是**（升 `v2.x`） | **五步文档自更新闭环（顺序不可跳过，§5.2）**：证据固化 → 五类策略归类 → `DECISIONS.md` 追加 ADR → 更新 `SPEC.md` 并升版至 `audit-context` 差集归零 → 驱动下游全库同步；禁止跳步先改实现试探性适配 |

> **无破坏直接升基线**：`check-upstream` 与 `audit-context` 退出码均为 `0`（17 包签名无变化、差集为空），且本机真宿主探针 + 防线 ②/③ 全通过时，不需要实现改动，直接按 R6 冻结并升级基线即可（但若目标版本为本机新版本、仍属基线升级，D5 的 CDP 冒烟必须跑）。

### 1.4 触发条件

满足任一，就按 §4 跑一次检出：

- 本机 DSH 升级后第一次使用本插件前；
- npm registry 上 `@deepseek-ai/dsh` 的 `latest/next/alpha` 变化（`upstream-watch` 每周巡检或 D1 手动检查）；
- 用户报告「升级 DSH 之后」插件异常；
- 定期巡检（建议每次 DSH 版本号变化时至少一次）。

### 1.5 术语

| 词 | 含义 |
|---|---|
| 基线 | 已完整验证过插件的 DSH 版本及其契约签名快照（`docs/compat/baseline/<dshVersion>.json`） |
| 目标版本 | 检出的对象：registry 的 dshVersion / dist-tag（`auto` = `next`），或本机 `dsh --version` 的值 |
| 契约包 | `scripts/compat/config.mjs` 的 `WATCH_PACKAGES`（17 个）：承载插件依赖契约的 npm 包 |
| 依赖图 | 从 `@deepseek-ai/dsh@<版本>` 出发、深入 `dependencies`（可选 `peerDependencies`）与 `@deepseek-ai/dsh-official-bundles` 种子包枚举出的全部 `@deepseek-ai/*` 包（深度 `<= 6`，并发 10） |
| 检出 | 发现「目标版本相对基线的契约变化」并分类为是否破坏/是否触发轨道 β 的过程（§4） |
| 探针 | 在真实 DSH 进程里验证服务/命令/迁移投影可用的运行时测试（§4 D4） |
| 过渡期豁免 | 通过 `--allow-open-gaps G-1` 等显式记录到 `exemptedGaps` 的已知 Gap 豁免（§3.4），绝不静默忽略 |

### 1.6 红线

- 检出与回归**绝不读写真实 `~/.dsh` 数据**（`sessions/`、`storages/`、`attachments/`、`profiles/`、`.credentials.yaml` 等）；验证一律用一次性 `DSH_HOME`（`%TEMP%` 下带 `.dsh-e2e-marker` 的唯一目录），遵循全局 AGENTS §3 与项目 AGENTS §0。
- 所有脚本零 npm 依赖、只用 Node.js 内置 API（`engines.node ^24.22.3 || >=26.13.1`）；不引入 SQLite 原生驱动。
- **三大维护期兼容契约不变**：`.dshpack` `SCHEMA_VERSION = 2` 双向兼容；CLI/exec/错误码只增不删不改义；零外部运行时依赖。
- 严禁伪造检查结果：`audit-context` 与 `audit-runtime-home` 必须真实从 DSH tarball / 一次性 `DSH_HOME` 解析与扫描；不得硬编码假列表或假通配符凑退出码 0。
- 任何实施改动按轨道与 ADR 推进。

---

## 2. 宿主契约依赖面（A–E 五类 + 17 个 `WATCH_PACKAGES` 全对照）

> 这是「宿主更新会破坏什么」的总表。**每加一条新依赖（代码里用了新的 DSH 服务/字段/格式），必须同步更新本表、`scripts/compat/config.mjs` 的 `WATCH_PACKAGES`、[DESIGN.md](DESIGN.md) §4，并重新冻结基线**（AGENTS §2）。

### 2.1 类别 A：Cordis 服务与 API（Host 侧）

使用位置：`src/host/index.js`、`src/host/catalog.js`、`src/host/commands.js`、`src/host/exec-route.js`。

| 依赖点 | 破坏方式（宿主更新的何种变化会破坏） | 检出 | 修复 | 回归 |
|---|---|---|---|---|
| `inject = ['workspaceRegistry','sessionPersistence','commands']` | 服务改名/删除 → 插件不激活或启动失败 | D3 类 A-1；探针日志缺 `host plugin loaded` | 改 `inject` 与服务名 | 单测 + D4 探针 |
| `ctx.get('sessionQuery'\|'workspaceController'\|'sessionController'\|'sessions'\|'connection')` | 服务改名/删除 → 运行时 undefined（代码有 `typeof ctx.get==='function'` 防护，会**静默降级**，需探针确认） | D3 类 A-2 | 改服务名；确认降级路径可接受或移除该功能 | 单测 + D4 探针 |
| `ctx.commands.register/execute/find` | Cordis 命令 API 签名变化 | D3 类 A-3；探针 `DSH-PACK-AND-GO-CMD-*` 日志 | 适配新签名（对照 cordis 包 `lib/index.js` 类型） | D4 CMD 探针 |
| `ctx.effect`、`ctx.logger` | Cordis 内核 API 变化（cordis 大版本） | 契约包 `@deepseek-ai/cordis` 版本与文件 diff | 按 cordis 迁移说明适配 | 单测 + D4 |
| `connection.fetch.register({path,methods,requestBody,fetch})` | 路由注册签名/行为变化 → `/api/mover/exec` 失效，UI 回落命令通道 | D3 类 A-4 | 适配注册参数（对照 dsh-web-app 源码） | D4 EXEC 探针 |

### 2.2 类别 B：服务方法契约

已核实签名记录在 [DESIGN.md](DESIGN.md) §4（以 `cordis_inspect_query` 为准，实现时仍须运行时校验）。

| 服务 / 方法 | 破坏方式 | 检出 | 修复 | 回归 |
|---|---|---|---|---|
| `sessionPersistence.list() → Snapshot[]`；`Snapshot.{header,sizeBytes,eventCount,formatStatus,location.path}` | 返回字段改名/删除（如 `location.path` 移动）→ 目录读取失败或路径为空；SQLite 后端条目无 `location.path`（0.3.0 已确认，ADR-0024；`dsh-session-persistence-sqlite` 定义该形态） | D3 类 B-1；探针 `DSH-PACK-AND-GO-LIST` 日志 | 改字段访问；保持 `location?.path` 空值判断，无路径条目归为不可导出/不可覆盖并提示 | 单测 `catalog.test.mjs` + D4 |
| `sessionPersistence.create/open`、`SessionHandle.read/append/flush/close` | 签名/行为变化（ADR-0007 方案 C 依赖） | D3 类 B-2；探针 `DSH-PACK-AND-GO-REBUILD` | 适配 handle API | 单测 `rebuild.test.mjs` + D4 |
| `workspaceRegistry.create(path,title)/list()`；`Workspace.{id,defaultEnvironmentId,title,sessionIds,attachSession,detachSession}` + `environments.{get,require,mainDirectory,setResources}`（旧宿主含 `Workspace.path`） | 方法改名/实体移除 `.path`/重复 `attachSession` 抛 `WorkspaceSessionOwnedError` → 登记/归组失败 | D3 类 B-3；探针 `DSH-PACK-AND-GO-WS` 日志 | 通过 `readHostWorkspaceDirectories` 读取主目录与附加目录，`setResources` 写附加目录（对照 `@deepseek-ai/dsh-workspace`） | 单测 `register.test.mjs` / `commands.test.mjs` + D4 |
| `sessionQuery.readTitleSnapshots(ids)` | 返回结构变化 → 标题失败（有兜底，非致命） | D3 类 B-4 | 适配或维持兜底 | 单测 + D4 |
| `sessionController.list/resolveAgent`、`workspaceController.follow`、`sessions` 服务 | 仅自检/修复分组使用；变化影响自检与启动修复 | D3 类 B-5 | 适配或降级 | D4 探针 |

### 2.3 类别 C：数据文件格式与上下文载体（**最高风险**）

插件**直接读写**这些文件/目录，宿主更新改格式不会在插件加载时报错，而是导出/导入后会话损坏、上下文载体漏打包或 DSH 拒读。所有上下文载体的**权威归类**见 [SPEC.md](SPEC.md) §1.2：

- §1.2.1 核心载体分类总表（按五类策略 `REMAP_PATH` / `LOCALIZE_ENV` / `BUNDLE_CLOSURE` / `VERBATIM` / `BOUNDARY_EXCLUDE` 单列，编号 R-1~R-7 / L-1~L-4 / B-1~B-4 / V-1~V-6 / E-1~E-4）；
- §1.2.2 `storageDomain` 全量存储域（14 域：`workspace` 为 `BUNDLE_CLOSURE`，其余 13 域 `BOUNDARY_EXCLUDE`）；
- §1.2.3 `SessionHeader` 字段逐项归类（9 字段 + `origin` 枚举 `subagent` / `side` / `rewind`）；
- §1.2.4 `KNOWN_SESSION_EVENT_TYPES` 全量 66 种事件逐项归类（`REMAP_PATH` 6 + `LOCALIZE_ENV` 4 + `BOUNDARY_EXCLUDE` 2 + `VERBATIM` 54 = 66）；
- §1.2.5 其它顶层资产的边界（`sessions/`、`attachments/v1`、`profiles/*`、`.credentials.yaml`、实验性 SQLite 后端等）。

| 数据 | 插件中的位置 | 权威归类 | 破坏方式 | 检出 | 修复 | 回归 |
|---|---|---|---|---|---|---|
| 会话目录 `sessions/<--projectKey(cwd)-->/<id>/session.v4.jsonl.zstd`（zstd 多帧：首帧 header JSON `{type:'session',version:4,...}` + 事件帧） | `src/core/paths.js`（复刻 `projectKey/encodeSegment`）、`session-rewrite.js`、`zstd-frames.js`、`constants.js`（`SESSION_FORMAT_VERSION=4`） | SPEC §1.2.1 R-1/R-2、V-5；§1.2.3；§1.2.4；§1.2.5 | 格式版本升 v5/文件名变/header 字段变化/帧结构变化（如不再按行分帧） | **防线 ①** `dsh-session`（`KNOWN_SESSION_EVENT_TYPES` / `SessionHeader` / `SESSION_FORMAT_VERSION` / `origin`）+ `dsh-session-format*` + `dsh-session-persistence-jsonl` diff；D4 探针 REBUILD；**防线 ②** 落盘会话结构校验 | 优先走 ADR-0007 方案 C（服务重建）；若文件名/目录规则变，更新 `paths.js` 复刻算法与测试向量；新增载体先走轨道 β | 单测 `paths/session-rewrite/zstd-frames` + 导入导出 E2E + `run-host-boot` |
| `storages/workspace.json`（v3 `unit.version:3`、`compatibleVersions:[2]`，`tables.workspaces` 含 `defaultEnvironmentId` + `tables.environments` 存 `resources`，`global.workspaceIds/archivedSessionIds/pinnedSessionIds`） | 存储结构升级 / 附加目录遗漏 → CLI 直接读写后 DSH 不识别；`path` 字段属于 R-3 | SPEC §1.2.2 `workspace`（`BUNDLE_CLOSURE`，含 R-3/B-1）；§1.2.5 | 领域结构变化 | **防线 ①** `storageDomains` 中 `workspace` 定义（`@deepseek-ai/dsh-workspace`）仍在且被归类；**防线 ②** 检查 v3 `tables.environments[*].resources[*]` 路径合法性与金丝雀残留；D3 类 C-2 diff | `workspace-state.js` 兼容读写 v2/v3，主目录完整迁移 + 可选 `extraDirectories` | `tests/e2e/cli.test.mjs` + `audit-runtime-home.test.mjs` + D4 |
| `attachments/v1/{objects,file-objects,files}/<hex2>/<sha256>` | 布局变化（目录名/寻址方式） | SPEC §1.2.1 B-3；§1.2.5 | 附件寻址变化 | D3 类 C-3：契约包 `dsh-attachment-local` diff | 更新 `src/core/attachments.js` 路径常量 | 单测 `attachments.test.mjs` + E2E |
| 事件 schema：`working-directory/change.data.cwd`（0.2.x 兼容）、`workspace-root/change.{cwd,host?}`、`environment/change.data.id`（0.4.0+）、`deliverables/presented.data.files[].path`、`tool/call` / `tool/result` / `tool/ptc-dispatch` 的 `meta.cwd`、`permission/preset`、`sandbox/mode`、`approval/policy`、`session/title` 等 | 事件类型/字段变化 → 改写失效或改写错字段 | SPEC §1.2.4（66 事件）；§1.2.1 R-4~R-7、L-1~L-5、V-1~V-5 | 新增事件类型/既有事件新增路径、host、环境 ID、权限、附件、会话 ID 字段；`origin` 新枚举 | **防线 ①** `eventTypes` / `headerFields` / `headerOrigins` 严格双向匹配（`dsh-session`）；`dsh-working-directory` diff；D3 类 C-4；**防线 ②** 金丝雀深扫（含未来未知事件） | 同时改写两代 cwd 事件并剥离 `data.host`；权限三件套与 `environment/change.data.id` 本地化；新事件先归类再实现 | 单测 + 真实会话导入回归 + `run-host-boot` |
| SQLite 会话后端与路由 `sessions/.segments/*.json`（`{id}` 记录）；`sessionPersistence` 返回无 `location.path` 的快照 | 布局/文件名变化 → 收不到 SQLite 会话清单，残留旧 JSONL 被误导出或覆盖；或误把 `snapshot.location.path` 当必填 | SPEC §1.2.2、§1.2.5；§1.2.1 E-3 | 路由布局变化、快照形态变化 | 契约包 `dsh-session-persistence-sqlite`（`snapshot()` 无 `location.path` 形态与 `sessions/.segments/*.json` 路由）+ `dsh-session-query-sqlite` diff；**防线 ③** 落盘文件归类（`sessions/.segments/*.json` 为 `boundaryExcluded`） | `src/core/sqlite-routing.js` 容错扫描；仅支持 JSONL 导出/覆盖，SQLite 会话显式跳过/拒绝 | 单测 + CLI E2E + `run-host-boot` |

### 2.4 类别 D：Client UI 运行时

使用位置：`src/client/client.js`、`package.json` 的 `dsh.client`。

| 依赖点 | 破坏方式 | 检出 | 修复 | 回归 |
|---|---|---|---|---|
| `window.__ModuleLoader__.load({id,factory})` | 模块加载器改名/移除 → client 不加载 | D3 类 D-1 | 对照 `dsh-client-ui-cordis` 包改入口 | CDP 冒烟 |
| `ctx.remote.workspace.follow`、`ctx.remote.session.list`、`ctx.remote.commands.execute` 及返回结构 `RemoteResult/CommandExecution` | 远端方法/结构变化 | D3 类 D-2 | 适配调用与结果解析 | CDP 冒烟 |
| `ctx.slots.inject/register`（`sidebar.footer.action`、`shell.overlay`、`settings.section`） | slot 名变化 → 入口消失 | D3 类 D-3 | 更新 slot 名 | CDP 冒烟 |
| CSS 主题变量 `--dsw-alias-*` | token 改名 → 界面样式异常（非致命） | D3 类 D-4 | 更新 token 表 | 视觉检查 |
| `dsh.client.inject = ['@deepseek-ai/dsh-client-ui-chat']` | 注入包改名 → UI 运行时缺失 | D3 类 D-5 | 改 package.json | CDP 冒烟 |

### 2.5 类别 E：打包 / 分发 / 安装契约

| 依赖点 | 破坏方式 | 检出 | 修复 | 回归 |
|---|---|---|---|---|
| `cordis.patch.yml` 方言（`insert: [{id,name,config}]`） | loader patch 方言变化 → 安装后不加载 | D3 类 E-1：契约包 `cordis-plugin-loader/include` diff | 按新方言改 patch 文件 | 一次性 profile 安装验证 |
| `package.json`：`dsh.bundle.patch`、`dsh.client.*`、`engines.dsh`、`exports` | 清单语义变化 | D3 类 E-2 | 更新清单字段 | `npm pack --dry-run` + 安装验证 |
| `dsh plugin add` 安装链路、`DSH_HOME`/`DSH_VERSION` 环境变量 | 安装方式/环境变量变化 | D3 类 E-3 | 更新文档与 README | 安装验证 |
| Node/Electron 运行时（`engines.node ^24.22.3 || >=26.13.1`；`node:zlib` zstd 能力） | 运行时降级/能力移除 | D3 类 E-4 | 更新 engines 或替换实现 | 单测 + E2E |

### 2.6 契约包 → 依赖类别对照（17 个 `WATCH_PACKAGES`）

`WATCH_PACKAGES`（`scripts/compat/config.mjs`）与上表、与 [SPEC.md](SPEC.md) §1.2 总表的显式对应关系：

| # | 契约包 | 覆盖的依赖类别 | 对应 `SPEC.md` §1.2 / 宿主契约源 |
|---|---|---|---|
| 1 | `@deepseek-ai/dsh` | 版本图基线、CLI、全类别的聚合版本号 | —（版本入口） |
| 2 | `@deepseek-ai/cordis` | A（内核 API） | — |
| 3 | `@deepseek-ai/cordis-plugin-loader` | E-1（patch 方言） | — |
| 4 | `@deepseek-ai/cordis-plugin-include` | E-1（patch 方言） | — |
| 5 | `@deepseek-ai/dsh-session-format` | C-1、C-4（会话格式与事件 schema） | §1.2.4 / §1.2.5 |
| 6 | `@deepseek-ai/dsh-session-format-catalog` | C-4（事件 schema 目录） | §1.2.4 |
| 7 | `@deepseek-ai/dsh-session-format-v3-to-v4` | C-1（历史格式迁移） | §1.2.1 V-5 / §1.2.5 |
| 8 | `@deepseek-ai/dsh-session-persistence-jsonl` | C-1（sessions 目录、帧写入、projectKey 来源） | §1.2.1 R-1/R-2、V-5；§1.2.5 |
| 9 | `@deepseek-ai/dsh-workspace` | B-3、C-2（workspace 服务与存储） | §1.2.2 `workspace`（`BUNDLE_CLOSURE`，含 R-3/B-1） |
| 10 | `@deepseek-ai/dsh-attachment-local` | C-3（附件布局） | §1.2.1 B-3；§1.2.5 |
| 11 | `@deepseek-ai/dsh-home-paths` | C 全部（`DSH_HOME` 顶层布局） | §1.2.5 |
| 12 | `@deepseek-ai/dsh-session-query-sqlite` | B-4（标题查询） | — |
| 13 | `@deepseek-ai/dsh-client-ui-cordis` | D 全部 | — |
| 14 | `@deepseek-ai/dsh-client-ui-chat` | D 全部 | — |
| 15 | `@deepseek-ai/dsh-session` | **C-1 / C-2 / C-4（核心契约源）**：定义 `KNOWN_SESSION_EVENT_TYPES`、`SessionHeader`、`validateSessionHeader`、`SESSION_FORMAT_VERSION`、`origin` 枚举 | **§1.2.3 SessionHeader（9 字段）、§1.2.4 66 事件、§1.2.1 V-5** |
| 16 | `@deepseek-ai/dsh-working-directory` | **C-4（0.3.0 核心契约源）**：定义 `workspace-root/change` / `working-directory/change` 投影与 `workingDirectoryHost` | **§1.2.4 `working-directory/change`（R-4）、`workspace-root/change`（R-5 + L-1）；§1.2.1 R-4/R-5/L-1** |
| 17 | `@deepseek-ai/dsh-session-persistence-sqlite` | **C-5（0.3.0 核心契约源）**：定义 SQLite `snapshot()` 无 `location.path` 形态与 `sessions/.segments/*.json` 路由 | **§1.2.2、§1.2.5（E-3 实验性 SQLite 后端边界）** |

---

## 3. 工具链、三道完备性防线（SPEC §7.2 How 落地）与退出码契约

### 3.1 工具清单

| 脚本 / 产物 | 位置 | 用途 | 命令 |
|---|---|---|---|
| `probe-host.mjs` | `scripts/compat/probe-host.mjs` | 定位本机 dsh CLI 并输出版本 | `node scripts/compat/probe-host.mjs [--verbose]` |
| `check-upstream.mjs` | `scripts/compat/check-upstream.mjs` | 基线 vs 目标版本 17 包签名 diff | `node scripts/compat/check-upstream.mjs [--baseline <file\|auto>] [--target <dshVersion\|dist-tag\|auto>]` |
| `audit-context.mjs` | `scripts/compat/audit-context.mjs` | **防线 ①** 静态上下文载体全集差集（SPEC 三张表 vs DSH tarball / 依赖图） | `node scripts/compat/audit-context.mjs --spec-only`；`node scripts/compat/audit-context.mjs [--target <dshVersion\|dist-tag\|auto>] [--spec <path>] [--cache-dir <dir>]` |
| `audit-runtime-home.mjs` | `scripts/compat/audit-runtime-home.mjs` | **防线 ② + ③** 源绑定金丝雀残留扫描 + `DSH_HOME` 落盘文件差集 | `node scripts/compat/audit-runtime-home.mjs --home <dir> [--target-root <dir>] [--canary <str>] [--canary-host <str>] [--expect-verbatim-canary] [--same-platform] [--ignore-rel <a,b>] [--allow-open-gaps <G-1,...>]` |
| `freeze-baseline.mjs` | `scripts/compat/freeze-baseline.mjs` | 生成某 DSH 版本的 17 包基线快照 | `node scripts/compat/freeze-baseline.mjs --version <dshVersion>` |
| `cross-pack-fixture.mjs` | `scripts/ci/cross-pack-fixture.mjs` | 校验 `.tgz` 交付态并在一次性目录生成全特征 `.dshpack` 夹具 | `node scripts/ci/cross-pack-fixture.mjs --out-dir <dir> [--label <win32\|linux\|darwin\|local>] [--same-platform] [--simulate-source-platform <p>]` |
| `run-host-boot.mjs` | `scripts/ci/run-host-boot.mjs` | 真实 DSH 宿主安装 `.tgz`、导入跨平台夹具、串联 6 项自检探针、磁盘断言 + 自动调用防线 ②/③ | `node scripts/ci/run-host-boot.mjs --tgz <path-or-dir> --pack <fixture.dshpack> --expect-source-platform <win32\|linux\|darwin\|local> --log-dir <dir> [--timeout-ms 90000]` |
| 共享配置 | `scripts/compat/config.mjs` | `WATCH_PACKAGES`（17）、契约文件过滤 `isContractFile`、依赖图遍历 `walkDshPackageGraph`、`resolveWatchVersions` | 被上述脚本 import |
| 库 | `scripts/compat/lib/registry.mjs`、`lib/tar.mjs` | registry 访问、SemVer（含 prerelease 比较）、ustar 解析 | — |
| 纯函数模块 | `scripts/compat/audit-context.mjs`、`scripts/compat/audit-runtime-home.mjs` | 可导出纯函数与 CLI 入口，供单测、`check.mjs`、`run-host-boot.mjs` 复用 | `import` / 直接运行 |
| 基线快照 | `docs/compat/baseline/<dshVersion>.json` | 契约签名（每包 version+integrity+文件 sha256；17 包） | `freeze-baseline.mjs` 生成；历史快照只增不删 |
| 检出/修复报告 | `docs/compat/reports/detect-<ver>.md`、`fix-<ver>.md` | 每次检出的记录（模板见 §7） | 人工/agent 按模板撰写 |
| 测试 | `tests/compat/*.test.mjs` | 纯函数 + CLI 入口 smoke（网络用例用 `DSH_COMPAT_NETWORK=1` 门控） | `node --test ...` |

**前置条件**：Node `^24.22.3 || >=26.13.1`；网络可达 `registry.npmjs.org`（防线 ①/`check-upstream`/`freeze-baseline` 在线模式）；本机有 dsh CLI（用于 D4/D5，路径以 `probe-host.mjs` 输出为准，或用 `DSH_CLI` 显式指定；也可以 `npm i -g @deepseek-ai/dsh@<版本>`）。缓存目录默认 `%TEMP%/dsh-compat-cache`（POSIX 为 `/tmp` 或 `$TMPDIR` 下）。

### 3.2 退出码契约

| 脚本 | `0` | `1` | `2` |
|---|---|---|---|
| `check-upstream` | 无变化 | 检出到变化（含 `missing-in-baseline`：同版本但基线缺少 `WATCH_PACKAGES` 中的包） | 错误（基线缺失 / 网络失败 / 参数等） |
| `audit-context` | 完备性差集为空 | 检出未归类或漂移上下文载体（触发 SPEC 轨道 β），或 `--spec-only` 表校验失败 | 错误（网络 / 解析 / 参数失败） |
| `audit-runtime-home` | 防线 ②/③ 全通过 | 检出源残留或未归类落盘文件 | 参数 / 安全门禁 / 执行错误 |
| `freeze-baseline` | 成功 | — | 错误 |
| `probe-host` | 找到 dsh CLI | — | 未找到 / 运行失败 |
| `cross-pack-fixture` | 夹具生成成功 | — | 断言失败 / 错误（退出码非 0 视为失败） |
| `run-host-boot` | 全部宿主探针 + 防线 ②/③ 通过 | — | 断言失败 / 超时 / 错误（退出码非 0 视为失败） |

> `audit-context` 与 `audit-runtime-home` 的 **stdout 最后一行**均为紧凑 JSON 报告；过程日志一律走 stderr。PowerShell 5.1 下建议重定向到文件再读取（直接管道捕获外部命令 stdout 易受编码/分句影响），例如 `node scripts/compat/audit-context.mjs --target 0.3.0-rc.4 > upstream-context-audit.json 2> upstream-context-audit.log`。

### 3.3 防线 ① · `audit-context.mjs`（静态上下文载体全集差集）

**执行方式**：

- `--spec-only`：零网络、纯离线（目标 < 50ms），解析 `docs/SPEC.md` 三张表并做确定性自检：三张表均非空解析；每行策略严格属于 `{REMAP_PATH, LOCALIZE_ENV, BUNDLE_CLOSURE, VERBATIM, BOUNDARY_EXCLUDE}`；表内无重复载体名；§1.2.4 事件总数与各策略分类计数必须与引导段声明 `REMAP_PATH 6 + LOCALIZE_ENV 3 + BOUNDARY_EXCLUDE 2 + VERBATIM 54 = 65` 完全一致。`npm run check` 第 6 步每次自动调用同一纯函数，OK 摘要输出 `SPEC v2.0 (14域/9头/65事件)`。
- 在线模式（默认 `--target auto`，即 `@deepseek-ai/dsh` 的 `next` dist-tag）：解析目标版本的 `WATCH_PACKAGES` 版本表 → 调用共享的 `walkDshPackageGraph({ dshVersion, includePeerDeps: true, extraSeeds: <official-bundles 种子>, maxDepth: 6, concurrency: 10 })`，并发拉取 packument 与 tarball（缓存于 `%TEMP%/dsh-compat-cache`，校验 sha512 integrity）→ 从每个 tarball 的 `package/src/**/*.ts`（不含 `.d.ts`）提取上下文载体 → 与 SPEC 表计算双向差集。

**从真实宿主提取什么**：

| 来源 | 提取内容 |
|---|---|
| `@deepseek-ai/dsh-session` tarball：`package/src/known-event-types.ts` | `KNOWN_SESSION_EVENT_TYPES` 全部字符串字面量 |
| `@deepseek-ai/dsh-session` tarball：`package/src/types.ts`、`package/src/validation.ts` | `SESSION_FORMAT_VERSION` 数值；`SessionHeader` 字段集合（`version, id, createdAt, cwd, parentSession, isSeeded, origin, delegationDepth, agentPreset`）；`origin` 允许枚举值（`subagent` / `side` / `rewind`） |
| 依赖图内全部 `@deepseek-ai/*` 包的 `package/src/**/*.ts`（不含 `.d.ts`） | `defineDomain({ name: '...' })` 静态域名；动态域名模板（如 `` `cua_permissions_${...}` ``）归一化为前缀 `cua_permissions_` 并保留原始模板；明确写入 `storages/` 的域（如 `session_projcache`） |
| `@deepseek-ai/dsh-official-bundles` | `bundles.ts` / `plugin-manager.ts` / `catalog.generated.ts` 中全部 `@deepseek-ai/*` 种子包（自动剔除已退役 bundle 并记录 `retiredBundlesExcluded`） |
| `peerDependencies` | 内部 peer 包（如 `@deepseek-ai/dsh-storage-domain` / `@deepseek-ai/dsh-storage`）若未发布到 npm 或范围无法命中，容错跳过并记入 `unresolvedPeers`，不阻断全树（只要关键包缺失导致差集异常仍以退出码 2 或 1 暴露） |

**JSON 报告解读**（stdout 最后一行；`ok:true` 当且仅当差集为空且无漂移）：

| 字段 | 含义 |
|---|---|
| `ok` | 总体判定（退出码 0 ↔ `true`） |
| `target` / `generatedAt` / `elapsedMs` / `cacheDir` | 目标版本、生成时间、耗时、缓存目录 |
| `watchPackages` | 解析出的 17 包版本表（含 `@deepseek-ai/dsh` 本身） |
| `packagesScanned` / `graphResolved` / `unresolvedPeers` / `officialBundleSeeds` / `retiredBundlesExcluded` | 依赖图遍历统计（实测 0.3.0-rc.4：395 包、53 种子、0 未解析 peer、4 退役） |
| `spec.counts` | 解析到的 SPEC 表规模：`storageDomains` 14 / `headerFields` 9 / `eventTypes` 65 / `headerOrigins` 3 |
| `eventTypes` | `{ upstreamCount, specCount, unclassified, staleInSpec }`，**严格双向匹配**：任一非空 → 退出码 1 |
| `headerFields` | `{ upstreamCount, specCount, unclassified, staleInSpec }`，严格双向匹配 → 任一非空 → 退出码 1 |
| `headerOrigins` | `{ upstream, spec, unclassified, staleInSpec }`，严格双向匹配 → 任一非空 → 退出码 1 |
| `sessionFormatVersion` | `{ upstream, spec, match }`；`match:false` → 退出码 1 |
| `storageDomains` | `{ upstreamCount, specCount, unclassified, unclassifiedDetail, specOnlyExcluded, specOnlyActive, upstream }`；`unclassified` 非空 → 退出码 1；`specOnlyExcluded` 是**信息项**：SPEC 中声明为 `BOUNDARY_EXCLUDE`、但当前公开 npm 依赖树未发布对应包的实验性域（如 `im_*`、`claude_code_mods`）；`specOnlyActive` 非空（SPEC 中非 `BOUNDARY_EXCLUDE` 的活跃存储域在上游消失）→ 退出码 1 |
| `domainsScanned` / `unresolvedDomains` | 每个检出域的 `{name, kind: static\|dynamic, pkg, file}` 证据；`unresolvedDomains` 为无法从 tarball 解出的残留 |

**诚实性设计**：`specOnlyExcluded` 是脚本据「SPEC 策略为 `BOUNDARY_EXCLUDE` 且上游依赖图未检出该域」计算出的信息项，**绝不在脚本里硬编码伪造实验域被发现**；若这些域在未来 npm 包中真正出现，它们会被正常纳入 `upstream` 并仍因已归类为 `BOUNDARY_EXCLUDE` 而通过；若出现任何未在 SPEC 出现的域名，`unclassified` 立即非空并退出码 1。

**失败分流**：退出码 1 → **轨道 β**（§5.2），按 `unclassified` / `staleInSpec` 逐项固化证据，先归类五类策略并确认边界（不确定/新边界先问维护者），再 ADR → SPEC 升版；不得直接改代码或私自扩充 `BOUNDARY_EXCLUDE` 通配符。退出码 2 → 检查网络/registry 可达性、tarball 解析、`--spec`/`--target` 参数；保留原始 stderr，不基于猜测修复。

### 3.4 防线 ② · `scanSourceResidue`（源绑定金丝雀残留扫描）

**硬安全门禁（不可绕过）**：`audit-runtime-home.mjs` 要求 `--home <dir>` 解析后的目录真实存在、含 `.dsh-e2e-marker` 文件（普通文件），且解析后的路径（含 realpath 比较）不等于用户默认 `~/.dsh`（`os.homedir()/.dsh`）；否则**不读取任何内容**，直接退出码 2。脚本不写 `DSH_HOME`，只读扫描。`auditRuntimeHome(options)` 在进程内调用时同样执行该门禁（抛错由 CLI 映射为 2）。

**扫描范围与解码**：`<home>/sessions/**/session.v*.jsonl.zstd`（用 `src/core/zstd-frames.js` 的 `scanFrames` 定位 zstd 帧边界 + `node:zlib.zstdDecompressSync` 解码各帧，兼容 header 帧 + 事件帧的多帧结构）与 `*.jsonl`（明文逐行）；以及 `<home>/storages/workspace.json`。

**结构化硬规则**（任何违规 → 退出码 1，并记入 `residues` / `violations`）：

| 规则 | 细节 |
|---|---|
| `header.cwd` 有效性 | 必须是当前平台 `path.isAbsolute()` 且是真实存在的目录；磁盘父目录键 `--projectKey(cwd)--`（用 `src/core/paths.js` 的 `projectKey` 复算）必须与 `header.cwd` 对应的会话父目录一致 |
| `workspace-root/change` | 不得残留 `data.host`（L-1 剥离） |
| `deliverables/presented` | `data.files[].path` 必须为相对 POSIX 路径：不含反斜杠、不含 Windows 盘符（如 `C:`）、`path.posix.isAbsolute === false` |
| 结构化 cwd 字段 | `working-directory/change.data.cwd`、`workspace-root/change.data.cwd`、`tool/call` / `tool/result` / `tool/ptc-dispatch` 的 `data.meta.cwd`（若存在）均须通过当前平台 `path.isAbsolute()`，且不得包含 `--canary` 源路径 |
| `permission/preset` | 会话最终生效的 preset 不得为 `'auto'`；**唯一例外**：传入 `--same-platform` 且 `--allow-open-gaps` 含 `G-1` 时，记入 `exemptedGaps` 并注明「G-1 过渡期豁免：same-platform 导入暂保留源机 permission preset=auto，非静默忽略」，绝不静默忽略；不带对应参数仍判失败 |
| `storages/workspace.json` | 每个工作区的 `path` 须为当前平台绝对路径且不得包含 `--canary` 源路径 |

**未知事件/字段金丝雀深扫（黑盒防漏网）**：当传入 `--canary <prefix>`（可选 `--canary-host <hostId>`）时，递归遍历每条会话事件（**含未来未知的新事件类型**）的全部 JSON 字段，检查是否残留 `canary` 子串或 `canaryHost`；仅跳过显式 `VERBATIM` 历史文本载荷白名单：

- 整条事件正文跳过：`user/message`、`assistant/message`、`system/message`、`developer/message`、`assistant/attempt`、`agent/inbox/spliced`、`command/*`（`command/run`、`command/done`）、`compaction/summary`、`session/title`；
- 字段级跳过：`tool/call.data.arguments`、`tool/result.data.message`、`tool/ptc-dispatch*.data.arguments` 与 `tool/ptc-dispatch*.data.content`（`tool/ptc-dispatch` / `tool/ptc-dispatch-start`）。

一旦命中即记录 `{ sessionId, seq, eventType, fieldPath, value }` 到 `residues` 并判失败（退出码 1）。若传入 `--expect-verbatim-canary`，同时**正向断言**至少在一条 `VERBATIM` 消息正文（如 `user/message` / `assistant/message` 文本载荷）中保留了该金丝雀字符串，确保历史正文未被误改写；若没有任何 VERBATIM 载荷保留金丝雀 → 同样失败（防止「全量清空正文」式假通过）。

### 3.5 防线 ③ · `scanDshHomeFootprint`（`DSH_HOME` 落盘文件差集）

递归枚举 `<home>` 下**所有**相对文件路径，对照 [SPEC.md](SPEC.md) §1.2.2 与 §1.2.5 逐一归类为四类（报告字段）：

| 分类 | 覆盖范围 |
|---|---|
| `packedSurface` | 打包面：`sessions/<dir>/<id>/session.v*.jsonl(.zstd)`（及路径段包含会话 id 的明文 `.jsonl`）、`storages/workspace.json`、`attachments/v1/{objects,file-objects,files}/**` |
| `boundaryExcluded` | 显式边界：`.dsh-e2e-marker`；`profiles/**`、`cache/**`、`llm-deepseek/**`、`dsh-runtimes/**`、`electron/**`；`.credentials.yaml`、`.anonymous-user-id`、`dsh-pack-and-go-backup/**`；`sessions/.segments/*.json`；会话锁文件（`sessions/**/*.lock` 等，按实现识别并报告）；SPEC §1.2.2 中全部 `BOUNDARY_EXCLUDE` 存储域（**从 `SPEC.md` 动态读取**，不硬编码：`storages/session_projcache/**` 及 `storages/<domain>/**` 或 `storages/<domain>.*`，含 `cua_permissions_*` 前缀动态域、`claude_code_mods`、`forge_panel_change_requests`、`im_*`、`remote_config`、`schedule`、`session_auto_resume`） |
| `ignored`（`--ignore-rel`） | 仅测试暂存路径：`run-host-boot` 传入 `artifacts`、`imported-workspaces`、`re-exported.dshpack`（这些是本插件/测试脚本自己在 `DSH_HOME` 中创建的测试产物，不是 DSH 宿主落盘；全局目录/文件按相对路径前缀或精确项匹配，记录在报告 `ignored` 字段） |
| `unclassifiedFiles` | 其余一切文件；**任一非空 → 退出码 1** |

**实测校验要求**：每次基线升级/真实宿主探针时，都要实际运行 `run-host-boot.mjs` 观察一次性 `DSH_HOME` 中真实生成的每一类文件（例如 `session-query-sqlite` 是否在 `DSH_HOME` 下生成 sqlite 索引文件或 wal/shm 文件、`storages/workspace.json` 同级是否有原子写临时/辅助文件、会话锁文件等）。若真实 DSH 生成了已知派生索引/日志类文件（如 `session-query` 派生索引、SQLite 会话后端 `.segments` 路由），必须先核实其来源包，再在 `audit-runtime-home.mjs` 与报告中如实归类说明——**不盲猜、不扩大通配符吞掉未知目录**。发现的新落盘文件若属于新持久化载体，先走轨道 β 更新 SPEC 边界/闭包，再同步本脚本与报告。

### 3.6 过渡期 `--allow-open-gaps` 纪律

- 仅允许 `G-1,G-2,G-3,G-4` 四个合法编号；传入其他编号 → `audit-runtime-home` 直接报错退出码 2。
- 当前 `0.4.0` 实现尚未关闭 SPEC §8 的 G-1~G-4（均为 Open，留待下一阶段设计/代码重构销账）。因此在真实宿主 boot 驱动中以 `--same-platform` + `--allow-open-gaps G-1,G-2,G-3,G-4` 运行：**`exemptedGaps` 明确记录每项豁免与原因**（例如 G-1 的 `auto` 预设同平台暂保留），不会被当作「已验证通过」；任何未被豁免的残留仍会失败。
- 新增 Gap 或关闭 Gap 时必须同步更新 `SPEC.md` §8 Gap Matrix 与本节/脚本的允许列表（关闭后从 `run-host-boot` 的 `allowOpenGaps` 中移除，让对应断言真正生效）；**禁止**把未知问题塞进 `--allow-open-gaps` 或扩展白名单来「跑绿」。
- `--same-platform` 只用于同平台跨机/跨 `DSH_HOME` 重定位场景（`expectSource === process.platform || expectSource === 'local'`），用于区分「同平台导入是否已自动本地化」；跨平台场景不得使用该开关变相放宽断言。

---

## 4. 标准化检出流程（D0 → D6 Runbook）

> 按 D0 → D1 → … 顺序执行；全部命令在仓库根目录执行（Windows PowerShell 5.1：**禁止 `&&` / `||`**，用 `;` 并检查 `$LASTEXITCODE`；`node --test` 的 glob 参数必须加双引号）。

### D0 · 探测本机宿主

- 命令：`node scripts/compat/probe-host.mjs`（可加 `--verbose` 看候选路径）。
- 预期：`{"ok":true,"found":true,"path":"…","version":"<实际版本>"}`。
- 判据：本机 DSH 版本 ≠ 当前冻结基线版本（`docs/compat/baseline/` 下按 `compareSemver` 取最大版本号，见 `docs/INDEX.md`）→ 继续 D1。相同也建议跑 D1/D2（巡检场景）。
- 失败下一步（退出码 2）：未找到 CLI → 安装 dsh CLI，或设置 `DSH_CLI` 指向可执行文件；也可直接以 registry 版本为目标从 D1 开始。

### D1 · `check-upstream.mjs` 17 包签名 diff

- 命令：`node scripts/compat/check-upstream.mjs --target auto`（或 `--baseline <基线json> --target <版本>`）。
- 预期：前几行是 `@deepseek-ai/dsh` 的 dist-tags 快照（`latest/next/alpha`），随后逐包对比日志，最后一行 JSON 报告（`report` 含 `baseline`、`target`、`changed`、`missingInBaseline`、`packageDiffs[]`）。
- 判据：退出码 `0` 且 `changed:false` → D1 无签名变化；仍须跑 D2（防线 ① 可能独立失败）；退出码 `1` 且 `changed:true` → 记录 JSON 报告为检出证据，继续 D2/D3；若 `missing-in-baseline` 非空（同版本但基线快照缺少新增的 `WATCH_PACKAGES` 包）→ 退出码 1，需按 D3/D4 验证后重新 `freeze-baseline` 补全基线（不会短路成 `changed:false`）。
- 失败下一步：退出码 2（网络/基线缺失/参数）→ 检查网络与 `docs/compat/baseline/` 后重试；保留原始 stderr，不基于猜测修复。
- 噪声说明：`package/package.json` 变更常只反映依赖版本图变化，先看 `dependencies` 字段；关注 `package/src/**` 契约文件变化。

### D2 · 防线 ① · 静态上下文载体全集差集

- 命令：`node scripts/compat/audit-context.mjs --target <dshVersion|dist-tag|auto>`（离线快速校验可先跑 `node scripts/compat/audit-context.mjs --spec-only`）。
- 预期：stdout Last line 紧凑 JSON（字段见 §3.3），`ok:true`、全部 `unclassified`/`staleInSpec` 为空、`specOnlyActive` 为空、`sessionFormatVersion.match=true`（实测 0.3.0-rc.4：`eventTypes 65/65`、`headerFields 9/9`、`headerOrigins` 双向一致、`storageDomains upstreamCount=6 / specCount=14 / unclassified=0 / specOnlyExcluded=8 / specOnlyActive=0`）。
- 判据：退出码 `0` → 静态上下文完备性无漂移；退出码 `1` → **轨道 β 信号**（出现未归类事件 / Header 字段 / `origin` 枚举 / 存储域，或 SPEC 有漂移/活跃域消失）；退出码 `2` → 工具/网络错误。
- 判据细则：无需读全量源码即可判「是否有新事件 / 新 Header / 新存储域」；`specOnlyExcluded` 仅为信息项，但若其中有域在真实依赖树出现则会被正常纳入 `upstream`。
- 失败下一步：退出码 1 → 进入 §5.2 轨道 β 五步闭环；退出码 2 → 查网络/缓存/参数。

### D3 · 差异源码语义对照与四类宿主信号定级

- 动作：对 D1 标记的变化文件，下载两个版本 tarball 对照（源码对照方法见 §5.3），确认变化是否触及 §2 表中的插件依赖点、是否有向后兼容路径（DSH 常见做法：保留旧字段 + 迁移层）；同时把 D2 与真实源码对照结果归入 SPEC §7.3 四类触发信号，逐项定级：

| 信号（SPEC §7.3） | 例子 / 判据 | 至少需要复核 | 轨道 |
|---|---|---|---|
| ① 新增持久化域或后端 | 新 `storageDomain`、新 `sessions` 存储（SQLite/其它）、附件新布局 | §1.2.2 / §1.2.5 归类、`BUNDLE_CLOSURE` / `BOUNDARY_EXCLUDE` 决定、包格式 | β |
| ② Header 新增字段或枚举 | `SessionHeader` 新键、`origin` 新取值、版本号升级 | §1.2.3、R-1/V-5/B-2、§5 manifest 可选字段与兼容 | β |
| ③ `KNOWN_SESSION_EVENT_TYPES` 新增事件，或既有事件携带路径/主机/权限/附件/会话 ID 字段 | 新 `workspace-root` 类事件、新 `data.host` / `data.cwd` / `permission` / `attachmentId` / `parentSession` 字段 | §1.2.4 逐事件归类、重绑定/本地化/闭包规则、EQ-1~EQ-5 | β |
| ④ 宿主恢复/投影新增校验 | 新 `isAbsolute` / 路径归属 / 权限 / profile / 激活检查、加载失败条件 | EQ-3 `formatStatus` / `hasProjections` / `agentAvailable` / `workingDirectory` 投影、验收探针、Gap 与实现 | β |

- 判据：每个变化标记为 `破坏` / `兼容` / `未知` 并给出受影响类别（如 C-1、D-2）、是否触发四类信号、轨道 α 或 β，写入报告草稿；若只是依赖版本/pin/内部接口变化且无四类信号、防线 ① 为 0 → 轨道 α；出现任一四类信号或防线 ①/②/③ 报新载体 → 轨道 β。
- 失败下一步：无法从源码判断 → 用 D4 运行时探针实测；仍不确定 → 标「未知」并按保守方向走轨道 β 证据固化。

### D4 · 真实宿主挂载与跨 HOME 接力探针 + 防线 ②/③ 动态扫描

> 用一次性隔离 `DSH_HOME`（`%TEMP%` 下带 `.dsh-e2e-marker` 的唯一目录）起真实 DSH 实例，**绝不使用真实 `~/.dsh`**。标准化使用 `cross-pack-fixture.mjs` + `run-host-boot.mjs`；它们自动完成「`npm pack` → 仓库外安装 `.tgz` → 生成含金丝雀源路径的全特征 `.dshpack` → 在一次性 `DSH_HOME` 建 `ci-web` profile 并安装 → 启动宿主 → 串联 `IMPORT → EXPORT → REBUILD → LIST → FOLLOW → CMD` → 磁盘断言 → 防线 ②/③ 审计 → 清理」。

**标准命令（PowerShell 5.1）**：

```powershell
$dshCli = (node scripts/compat/probe-host.mjs | ConvertFrom-Json).path   # 仅作参考；run-host-boot 自行探测
node scripts/ci/cross-pack-fixture.mjs --out-dir "$env:TEMP\dsh-compat-verify-out" --label local --same-platform
if ($LASTEXITCODE -ne 0) { throw "cross-pack-fixture failed: $LASTEXITCODE" }
node scripts/ci/run-host-boot.mjs --tgz "$env:TEMP\dsh-compat-verify-out" --pack "$env:TEMP\dsh-compat-verify-out\fixture-local.dshpack" --expect-source-platform local --log-dir "$env:TEMP\dsh-compat-verify-logs"
if ($LASTEXITCODE -ne 0) { throw "run-host-boot failed: $LASTEXITCODE" }
```

跨平台接力场景（两端各自执行）：源端 `cross-pack-fixture.mjs --out-dir <dir> --label win32`（或 `linux`，可加 `--simulate-source-platform linux` 模拟跨平台源；不加 `--same-platform` 时夹具保留 `permission/preset: auto` 等迁移前形态）；目标端 `run-host-boot.mjs --tgz <tgz-dir> --pack <fixture-win32.dshpack> --expect-source-platform win32 --log-dir <logs>`。

**输出与判据**（`<log-dir>` 下）：

- `runner.log` / 宿主日志：出现 `host plugin loaded`、`command registered: mover`、`DSH-PACK-AND-GO-SELFTEST {…}`、`DSH-PACK-AND-GO-LIST …`、`DSH-PACK-AND-GO-IMPORT …`、`DSH-PACK-AND-GO-EXPORT …`、`DSH-PACK-AND-GO-REBUILD …`、`DSH-PACK-AND-GO-CMD-EXEC …`、`DSH-PACK-AND-GO-FOLLOW …`、`DSH-PACK-AND-GO-SELFTEST-DONE`；不得出现 `pending`、`DSH-PACK-AND-GO-SELFTEST-FAILED`、`*-FAILED`、`CORRUPT_SESSION`。
- 宿主自检断言：`sessionController.list()` 返回 `formatStatus: "current"` + `hasProjections: true` + `agentAvailable: true`（`/mover list` 执行 `kind: "success"`）；磁盘上 `workspace-root/change` 已映射为目标平台绝对路径、`data.host` 已剥离；工作区文件真实落盘（含跨平台非法字符/保留名/大小写冲突净化）。
- **`runtime-audit.json`**：由 `run-host-boot.mjs` 在磁盘断言之后、清理 `dshHome` 之前调用 `auditRuntimeHome({ dshHome, targetRoot, canary: 'ws-canary-source', canaryHost: 'ssh-ci-remote', expectVerbatimCanary: true, samePlatform: expectSource === process.platform || expectSource === 'local', ignoreRel: ['artifacts','imported-workspaces','re-exported.dshpack'], allowOpenGaps: ['G-1','G-2','G-3','G-4'] })` 写出。必查 `audit.ok === true`、`residueCount === 0`、`unclassifiedFiles.length === 0`、`verbatimCanary.found === true`；并人工审阅 `packedSurface` / `boundaryExcluded` / `ignored` / `exemptedGaps` 是否合理。
- 夹具约定：源工作区为 `%TEMP%` 沙箱内 `ws-canary-source/跨平台 项目`（金丝雀前缀 `ws-canary-source`），主会话 `user/message` 正文包含源 `wsPath`（`VERBATIM` 历史文本对照组——导入后历史正文必须保留源路径，而结构化字段零残留）；`workspace-root/change` 夹具带 `data.host: { id: 'ssh-ci-remote', ... }`（`canaryHost`），导入后必须被剥离。

**失败下一步**：`runtime-audit.json` 中 `residues[]` / `unclassifiedFiles[]` 指明具体 `sessionId`、`seq`、`eventType`、`fieldPath` 或文件路径。残留 → 定位插件改写逻辑或新增载体（若属新事件/新字段/新文件先走轨道 β 归类，再实现）；`unclassifiedFiles` → 核实来源包与文件语义务必如实归类（§3.5），不得盲加通配符；`exemptedGaps` 仅记录已登记的 §8 Gap。沙箱无 spawn 权限时 R4 记为「未验证」并保留原因，不得假装通过。

**手动探针与 profile 命名陷阱（备用/排障时）**：

- ⚠️ **profile 命名陷阱（必读）**：`dsh <名字>-web --from-default-profile web --dump-config` 创建的是名为 `<名字>-web` 的 profile（bundles 含 `dsh-web-app`，workspace 服务才存在）；而 `dsh plugin --profile <名字> add <插件>` 会把插件装进**自动创建的 base-only profile `<名字>`**（只有 `dsh-base` + 插件）→ boot 报 `dsh-pack-and-go: pending (waiting for service: workspaceRegistry)`。插件必须装到 `<名字>-web`，boot 也必须用 `--profile <名字>-web`（`run-host-boot.mjs` 的 `ci-web` 即按此命名）。
- 手动流程（仅用于排障，需自行创建唯一临时目录并写 `.dsh-e2e-marker`；`<dshCli>` 取 `probe-host.mjs` 输出，不要硬编码本机路径）：

  ```powershell
  $e2eHome = Join-Path $env:TEMP ('dsh-e2e-manual-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $e2eHome | Out-Null
  Set-Content -LiteralPath (Join-Path $e2eHome '.dsh-e2e-marker') -Value 'dsh-e2e'
  $env:DSH_HOME = $e2eHome
  & $dshCli ci-web --from-default-profile web --dump-config
  & $dshCli plugin --profile ci-web add (Join-Path (Get-Location) '')   # 或已安装的 .tgz / npm 包名
  $env:DSH_PACK_AND_GO_SELFTEST = '1'
  & $dshCli ci-web --no-open --port 0 --host 127.0.0.1
  ```

- 可组合探针环境变量（仅在子进程/一次性 `DSH_HOME` 中设置）：`DSH_PACK_AND_GO_SELFTEST=1`（必开，`apply()` 与 catalog 读取）；`DSH_PACK_AND_GO_SELFTEST_LIST=1`、`_FOLLOW=1`、`_CMD=1`、`_REBUILD=1`、`_EXPORT=1`、`_IMPORT=1`（配合 `_PACK` 与 `_TARGET`）；自检日志 `DSH_PACK_AND_GO_SELFTEST_LOG` 或默认 `os.tmpdir()/mover-selftest.log`。用完清理仅允许带 `.dsh-e2e-marker` 且位于 `%TEMP%` 的本次临时目录。

### D5 · Client UI / CDP 无头冒烟（类 D 变化或基线升级必跑）

- 目的：验证迁移浮层可打开、会话/工作区列表有数据、导出/导入按钮可用、设置入口与 host 通信正常。
- 动作：优先用 Chrome/Edge CDP（`--headless=new --remote-debugging-port=9222` + Node 内置 `WebSocket`），指向 D4 的一次性宿主实例（`http://127.0.0.1:<port>`）；参考 `tests/e2e/cdp/*.mjs` 现有脚本。产物（截图、DOM 文本摘要、控制台错误）保留在 `%TEMP%` 并于报告中给出路径/摘录。
- 判据：浮层与列表渲染正常、无未捕获控制台错误、关键按钮可交互；类 D 变化或基线升级时**必跑**，无浏览器环境时显式标「未验证」并说明原因。

### D6 · 产出检出报告

- 动作：按 §7.1 模板写 `docs/compat/reports/detect-<目标版本>.md`，包含：D0 本机版本、D1 的 `check-upstream` JSON 报告原文/摘要、D2 防线 ① 实测输出摘要、D3 分类与四类宿主信号定级、D4 手工/`run-host-boot` 日志关键行与 `runtime-audit.json` 摘要（防线 ②/③）、D5 CDP 证据、以及「轨道判定 & 文档自更新核对表」与「是否进入修复/自更新流程」的结论。若修复/自更新落地，另写 `fix-<目标版本>.md`（§7.2）。
- 判据：报告能让另一人或另一次会话的 agent 不读代码就复现全部判断；证据不足的条目标注「未验证」，不写成结论。

---

## 5. 双轨适配与全库文档自更新闭环（Self-Updating Documentation Pipeline）

### 5.1 决策树

```text
宿主版本变化 / 巡检触发
├─ D1 check-upstream：17 包签名无变化（退出码 0）
│  └─ D2 audit-context：差集为空（退出码 0） + 真宿主探针与防线 ②/③ 通过
│     └─ 无破坏直接升基线：freeze-baseline → 按 AGENTS §2 同步指针 → R1–R6 → DEVLOG/commit
├─ D1 检出变化（退出码 1）且 D2 差集为空、D3 未触发 SPEC §7.3 四类信号
│  └─ 轨道 α（实现契约适配，不改 SPEC）：
│     按 §5.3 对照源码做最小实现适配（含 DESIGN §4 接口记录）→ R1–R6 → freeze-baseline + 联动同步
├─ D2 audit-context 退出码 1（unclassified / staleInSpec / specOnlyActive / formatVersion 不匹配）
│  或 D3 命中四类宿主信号 ①–④
│  或 D4 防线 ②/③ 检出新的上下文载体 / 未归类落盘文件（按 §3.5 核实来源）
│  └─ 轨道 β（上下文结构 / 等价性演进）：严格执行五步文档自更新闭环（禁止跳步试探性改代码）
│     1 证据固化 → 2 五类策略归类（新边界先问维护者）→ 3 DECISIONS.md 追加 ADR
│     → 4 更新 SPEC.md（§1.2/FR/NFR/§6/§8）并升版 v2.x，重跑 audit-context 至差集归零
│     → 5 以新 SPEC 驱动 DESIGN.md / src / TEST-CASES.md / cross-pack-fixture.mjs / 本文档 §2 同步
│       → R1–R6 → freeze-baseline + 联动同步 → DEVLOG/commit
└─ 破坏不可修复（上游移除能力且无替代）
   └─ 走轨道 β：ADR 声明功能降级/边界，更新 SPEC 与 README/说明并登记 Gap
```

同一判定用 Mermaid 表达（便于在支持 Mermaid 的查看器渲染）：

```mermaid
flowchart TD
  A["宿主版本变化 / 巡检"] --> B{"D1 check-upstream 有变化?"}
  B -- "否 (0)" --> C{"D2 audit-context 差集为空?"}
  B -- "是 (1)" --> C
  C -- "是 (0)" --> D{"D3 命中 SPEC §7.3 四类信号，或 D4 防线②/③ 发现新载体?"}
  C -- "否 (1)" --> BETA["轨道 β：五步文档自更新闭环"]
  D -- "否" --> E["无破坏直接升基线 / 轨道 α 实现契约适配（不改 SPEC）"]
  D -- "是" --> BETA
  E --> R["R1–R6 回归 → freeze-baseline + AGENTS §2 联动同步 → DEVLOG/commit"]
  BETA --> R
```

### 5.2 轨道 β 五步闭环（顺序不可跳过，SPEC §7.4）

1. **信号检出 / 证据固化**：由 D1–D4 产出宿主信号与差集事实——保存 `check-upstream` JSON、`audit-context` JSON（`unclassified` / `staleInSpec` / `specOnlyActive` / `sessionFormatVersion.match`）、`runtime-audit.json`（`residues` / `unclassifiedFiles` / `exemptedGaps`）与本机 `probe-host` 输出；把宿主版本、证据摘要写入 ADR 草案与检出报告。**不得**先改代码、或先私自扩充 SPEC/脚本白名单「凑绿」。
2. **归类入 §1.2 五类策略**：对每个新增/变更载体逐项指定 `REMAP_PATH` / `LOCALIZE_ENV` / `BUNDLE_CLOSURE` / `VERBATIM` / `BOUNDARY_EXCLUDE` 及理由；无法归类或要引入新边界 → 视为**需求变更**，先停下来向维护者确认（维护者只把关 EQ-1~EQ-5 与边界，不需要看源码）。
3. **`DECISIONS.md` 追加 ADR**：按只追加纪律写背景（含宿主版本与证据）、决定、选项与取舍、后果、关联；同步顶部速查索引；不得改写历史 ADR。
4. **更新 `SPEC.md` 升版**：先更新受影响 `§1.2` 表（§1.2.2 存储域 / §1.2.3 Header+origin / §1.2.4 事件逐项及汇总计数）、FR/NFR、§6 验收与 §8 Gap Matrix，再升规格版本号 `v2.x`（标题、README 徽章/文档表、INDEX 状态、check.mjs 门禁联动，见 §5.4 矩阵）；重跑 `node scripts/compat/audit-context.mjs --target <版本>` 至差集归零（`ok:true`）；`schemaVersion` 与三大兼容契约无 ADR 不得变更。
5. **驱动下游同步**：以新 SPEC 驱动 `docs/DESIGN.md`、`src/`、`docs/TEST-CASES.md`、`scripts/ci/cross-pack-fixture.mjs`（夹具注入新载体场景，供防线 ②/③ 黑盒捕获）、本文档 §2 与 §7 模板同步；把仍不满足的项登记入 SPEC §8 Gap Matrix 并作为后续设计/代码阶段的销账门槛。**未完成第 1–4 步前不得先改实现「试探性适配」**。

### 5.3 源码对照方法与分类修复指引

**源码对照方法（D3/轨道 α 必用）**：

1. 下载基线版本与目标版本的 tarball 到临时缓存目录（默认 `%TEMP%/dsh-compat-cache`（POSIX 为 `$TMPDIR` / `/tmp` 下）由脚本管理；也可用 `curl.exe -L -o <临时目录>/pkg.tgz "https://registry.npmjs.org/@deepseek-ai/<包名>/-/<包名尾段>-<版本>.tgz"`，Windows PowerShell 5.1 用 `curl.exe` 或 `Invoke-WebRequest`，不要用 `&&`）。
2. 解包：用 `scripts/compat/lib/tar.mjs` 的 `parseTarGzArchive` 写一次性 Node 脚本导出条目（`package/src/**`），或任意 tar/7z 工具。
3. 对比基线版本与目标版本的同名文件，定位字段/签名/字面量/枚举变化；重点确认是否落入 §2 A–E 依赖面或 SPEC §7.3 四类信号。
4. **语义不清楚时**：到上游仓库按需对照 `https://github.com/deepseek-ai/deepseek-harness`（monorepo；如会话格式在 `packages/session/session-persistence-jsonl/src/...`）——`git clone --depth 1 --branch v<版本> https://github.com/deepseek-ai/deepseek-harness <临时目录>/dsh-src`。**不要**以本地桌面安装目录为 diff 基准（`app.asar` 不可读，见 §8）。

**分类修复指引（轨道 α / 轨道 β 第 5 步的实现动作）**：

| 类别 | 修复步骤（最小改动） | 必改文件 | 注意 |
|---|---|---|---|
| A | 改服务名/API 调用点；删除不再存在的功能并写 ADR | `src/host/index.js` 等 | 保持 `typeof ctx.get === 'function'` 防护风格；探测日志保留 |
| B | 改字段/方法访问；更新 `DESIGN.md` §4 签名记录 | `src/host/*.js`、`docs/DESIGN.md` | 标题/归组兜底逻辑要同步 |
| C | 优先走服务重建（ADR-0007 方案 C）；格式/布局/上下文载体变化先按轨道 β 归类并更新 SPEC，再更新 `src/core/*` 复刻算法与测试向量；SQLite 会话只做显式边界识别（不引入原生驱动） | `src/core/*`、`tests/unit/*`、`scripts/ci/cross-pack-fixture.mjs` | **必须**用真实宿主样本做导入导出 E2E + `run-host-boot` 防线 ②/③；旧包兼容策略写 ADR |
| D | 改 client 入口/slot/remote 调用；更新 CSS token | `src/client/client.js`、`package.json` | CDP 冒烟必跑 |
| E | 改 patch 方言/清单字段/文档 | `cordis.patch.yml`、`package.json`、`docs/*` | 一次性 profile 安装验证必跑 |

### 5.4 全库活文档自更新影响矩阵

> 每次轨道 α / β 或基线升级落地，按下表逐行核对：**左侧触发即必须同步右侧，不得遗漏**。最终以 `npm run check`、R1–R6 与 `git diff --check` 为门禁。

| 文档 | 触发条件 | 同步动作 | 校验门禁 |
|---|---|---|---|
| [DECISIONS.md](DECISIONS.md) | 轨道 β（触发 SPEC §7.3 四类信号或任一防线报新载体）；任何改变等价边界/策略取舍/兼容契约的决定 | 只追加新 ADR（背景含宿主版本与证据、决定、选项与取舍、后果、关联）；顶部速查索引追加一行；历史 ADR 不改写 | 人工复核 ADR 编号连续、索引与正文一致；`npm run check` 文档链接有效 |
| [SPEC.md](SPEC.md) | 轨道 β：新载体归类、边界/等价判据变化、Gap 增删或关闭 | 先更新 §1.2（§1.2.2 存储域 / §1.2.3 Header+origin / §1.2.4 事件逐项与引导段汇总计数 / §1.2.5）、受影响 FR/NFR/§6 验收/§8 Gap Matrix，再升 `v2.x`（标题、状态指针） | `npm run check`（含第 6 步 `validateSpecContextTables`：`14域/9头/65事件` 类摘要）；`audit-context --spec-only` 退出码 0；`audit-context --target <ver>` 差集归零；README 徽章/文档表与 INDEX 的 SPEC 版本指针一致 |
| [DESIGN.md](DESIGN.md) | 轨道 α 接口/机制变化；轨道 β 规格驱动设计更新 | 更新 §4 接口签名/复验记录（宿主版本、报告指针、与 UPSTREAM-COMPAT §2 17 契约包关联）；轨道 β 时按新 SPEC 同步相关设计章节 | `npm run check` 文档互链；人工复核签名与 `cordis_inspect_query`/源码一致 |
| [TEST-CASES.md](TEST-CASES.md) | 轨道 α/β 实现行为、夹具、CI 矩阵或基线变化 | 同步 `host-boot` 行的 `@deepseek-ai/dsh@<ver>` 与防线 ②/③ 落盘审计说明；新增/调整跨平台矩阵与黑盒用例 | `npm run check`；与 `.github/workflows/cross-platform.yml`、`scripts/ci/*` 实参一致；R1–R5 实测 |
| [UPSTREAM-COMPAT.md](UPSTREAM-COMPAT.md) | 新增/变更 DSH 服务、存储、事件、Header、`WATCH_PACKAGES`、脚本/防线/退出码、模板或边界 | 同步 §2 A–E 表与 17 包对照（新增包同步 `scripts/compat/config.mjs`）、§3 工具/防线/退出码、§4 D0–D6、§5 决策树与矩阵、§7 模板 | `npm run check` 链接有效；`tests/compat/cli.test.mjs` 等语法/一致性断言；与脚本 `--help`/退出码实测一致 |
| [RELEASE.md](RELEASE.md) | 升级 DSH 验证基线、发布新插件版本、冻结新基线快照/新检出报告 | 同步 §0 前置条件的验证基线、检出报告与基线快照路径；发布时同步版本号/发布日期/引擎说明 | `npm run check`（最新基线版本须出现）；`npm pack --dry-run` |
| [README.md](../README.md) | 基线升级、插件版本/SPEC 版本变化、测试段验证口径变化 | 同步顶部徽章/文档表/状态区版本号；测试段如实区分「本地真宿主全链路探针 + 三道防线通过」与「云端 CI 历史全绿记录（版本/run），待 push 后复验」 | `npm run check`（版本/SPEC/基线包含检查）；人工核对措辞不把未跑的云端门禁写成已通过 |
| [INDEX.md](INDEX.md) | 任意基线升级、阶段推进、DEVLOG 新增 | 状态与下一步、宿主兼容基线版本与 `detect-<ver>.md` 链接、活文档地图中 `UPSTREAM-COMPAT.md` 说明、最近变更指针 | `npm run check`（版本/SPEC/基线包含检查）；链接有效 |
| [AGENTS.md](../AGENTS.md) | 维护纪律、触发场景路由、联动矩阵、验证命令或脚本入口变化 | 同步 §0 生命周期（外围特性冻结 · 上下文等价随宿主受控演进）、§1 场景 A 动作流（D0–D6 含三道防线 → detect 报告 → 轨道 α/β → R1–R6 → freeze-baseline + §2 联动）、§2 联动矩阵（含「宿主新增/变更上下文载体」行）、§5 标准验证命令 | `npm run check` 链接有效；人工复核矩阵与本文档/脚本一致 |
| [DEVLOG.md](DEVLOG.md) | 每个原子提交前（维护纪律：DEVLOG 先行） | 追加一条递增编号记录：背景、变更（含真实文件与关键取舍）、验证（命令 + 真实输出/退出码 + 跳过项原因）、状态/未验证项；只追加不改写历史 | 编号递增无跳号；提交信息格式 `<type>: <中文摘要> (devlog NNN)`；`git diff --check`；`git status -s` 干净 |

---

## 6. 回归测试与基线冻结流程（R1 → R6）

> 全部命令在仓库根目录执行（Windows PowerShell 5.1：禁 `&&`/`||`，用 `;` 并检查 `$LASTEXITCODE`；`node --test` 的 glob 必须加双引号）。**未跑完 R1–R6 不得宣称修复完成或基线已升级。**

### R1 · 静态门禁 + 全量 unit / compat 离线测试

```powershell
npm run check
if ($LASTEXITCODE -ne 0) { throw "check failed: $LASTEXITCODE" }
node --test --experimental-test-isolation=none "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs" "tests/compat/**/*.test.mjs"
if ($LASTEXITCODE -ne 0) { throw "tests failed: $LASTEXITCODE" }
```

- 预期：`npm run check` 输出 `[check] OK: … | 版本 0.4.0 | SPEC v2.0 (14域/9头/65事件) | DSH 基线 <ver> | <N> 个文档链接有效`；测试 `fail 0`（POSIX 专属用例在 Windows 上 skip 属正常）。
- 判据：`check` 退出码 0；`fail 0`。受限沙箱 spawn 被禁时 `--experimental-test-isolation=none` 必加。

### R2 · 联网 compat + 防线 ① 差集归零

```powershell
$env:DSH_COMPAT_NETWORK = "1"
node --test --experimental-test-isolation=none "tests/compat/**/*.test.mjs"
$env:DSH_COMPAT_NETWORK = "0"
node scripts/compat/check-upstream.mjs --baseline docs/compat/baseline/<最新基线>.json --target <目标版本>
node scripts/compat/audit-context.mjs --spec-only
node scripts/compat/audit-context.mjs --target <目标版本>
```

- 预期：联网 compat 全绿；`check-upstream` 同版本退出码 0（`changed:false`）；`audit-context --spec-only` 退出码 0；`audit-context --target <目标版本>` 退出码 0、`ok:true`、全部 `unclassified`/`staleInSpec`/`specOnlyActive` 为空、`sessionFormatVersion.match:true`。若 `check-upstream` 对同版本仍返回 `missing-in-baseline`（退出码 1），说明基线缺少新增监控包 → 重新 freeze-baseline 后复跑。
- 判据：各命令退出码符合预期；R2 未通过不得继续 R6。

### R3 · CLI 导入导出 E2E（数据格式回归，类 C 修复必跑）

```powershell
node --test --experimental-test-isolation=none "tests/e2e/cli.test.mjs"
```

- 预期：导出/导入往返、`workspace.json` 更新、`repair --dry-run` 等通过；失败按用例定位格式差异（对比 §2.3 契约包 diff）。

### R4 · 真实宿主跨 HOME 接力 + 防线 ②/③ `runtime-audit.json`

先确保 `probe-host.mjs` 找到目标版本的真机 DSH（基线升级时确认 `version` 即目标版本）。按 §4 D4 标准命令运行 `cross-pack-fixture.mjs` 与 `run-host-boot.mjs`；分别观察：

- `cross-pack-fixture`：`/tmp` 或 `%TEMP%` 一次性目录内生成 `fixture-<label>.dshpack` 与 `.tgz`，退出码 0；输出 JSON 报告列出交付态检查、往返结果与夹具路径。
- `run-host-boot`：退出码 0；日志无 `pending`/`*-FAILED`/`CORRUPT_SESSION`；`<log-dir>/runtime-audit.json` 中 `audit.ok === true`（按顶层字段如实记录 `residueCount === 0`、`unclassifiedFiles.length === 0`、`verbatimCanary.found === true`，并审阅 `packedSurface`、`boundaryExcluded`、`ignored`、`exemptedGaps`、`residues`、`unclassifiedFiles`）。
- 判据：真实宿主全链路 + 防线 ②/③ 通过；任何 `exemptedGaps` 仅限 SPEC §8 已登记 Gap 且被明确记录，不得当作「无 Gap」。无 DSH CLI 或沙箱禁 spawn → 标「未验证」并说明原因。

### R5 · CDP UI 冒烟（类 D 修复或基线升级必跑）

按 §4 D5 用 Chrome/Edge headless CDP 打开一次性宿主页面，验证迁移浮层、会话/工作区列表、导出/导入按钮与 `/api/mover/exec` 回退链路；记录截图/DOM 文本/控制台日志路径与结论。

### R6 · 冻结基线 + 基线联动同步 + DEVLOG / commit

1. 冻结新基线（历史快照保留，不删）：`node scripts/compat/freeze-baseline.mjs --version <目标版本>` → 产出 `docs/compat/baseline/<目标版本>.json`（含 17 个 `WATCH_PACKAGES` 签名，每包 `version`+`integrity`+契约文件 sha256）；核对 stdout 摘要与退出码 0。
2. 基线联动同步（AGENTS §2 与 `scripts/check.mjs` 强制）：`.github/workflows/cross-platform.yml` 中 `@deepseek-ai/dsh@<目标版本>`；`package.json` `engines.dsh`（若跨范围）；`README.md` 与 `docs/RELEASE.md` 验证口径；`docs/TEST-CASES.md` §3.1 `host-boot` 行；`docs/INDEX.md` 宿主兼容基线与 `detect-<ver>.md` 链接；`tests/compat/cli.test.mjs` 最新基线/同版本联网断言；`docs/compat/reports/detect-<目标版本>.md`（收编实测证据）；`docs/DEVLOG.md` 追加条目；必要时同步 `AGENTS.md` / 本文档。
3. 最终验证（提交前）：`npm run check`、全量测试、`npm pack --dry-run`、`git diff --check`、`git status -s`；保留真实输出与退出码。`README.md` 必须如实区分本地实测与云端 CI 历史记录（云端尚未复验的新版本不得写成 CI 已绿）。
4. 按 [AGENTS.md](../AGENTS.md) 提交纪律做原子 commit（`<type>: <中文摘要> (devlog NNN)`），**不推送**；由用户决定何时 push 触发云端 `cross-platform`（三平台测试 + 双宿主 `host-boot`）与 `upstream-watch`。

---

## 7. 升级版维护记录模板（`detect-<ver>.md` & `fix-<ver>.md`）

### 7.1 检出报告模板（`docs/compat/reports/detect-<目标版本>.md`）

```markdown
# 检出报告：DSH <目标版本>（基线 <基线版本>）

- 日期 / 执行者：YYYY-MM-DD / <agent 或人名>
- 触发原因：<本机升级 / 用户报告 / 定期巡检>
- 本机宿主版本：<probe-host 输出>
- dist-tags 快照：<check-upstream 前几行>
- 目标版本契约包：<WATCH_PACKAGES 数量，如 17 包>

## D1 差异摘要
<check-upstream 的 JSON 报告（或摘要 + 路径），changed / missingInBaseline / packageDiffs 概览>

## D3 分类结论与宿主信号
| 契约包 | 类别（§2） | 判定（破坏/兼容/未知） | SPEC §7.3 信号（①–④ / 无） | 依据 |
|---|---|---|---|---|

## 三道完备性防线实测摘要
### 防线 ① · audit-context（静态上下文载体全集差集）
- 命令与退出码：<node scripts/compat/audit-context.mjs --target <ver>；exit 0/1/2>
- 报告摘要：`ok`、`target`、`watchPackages` / `packagesScanned` / `graphResolved` / `unresolvedPeers` / `officialBundleSeeds` / `retiredBundlesExcluded`
- 差集：`eventTypes`（upstream/spec/unclassified/staleInSpec）、`headerFields`、`headerOrigins`、`sessionFormatVersion.match`、`storageDomains`（upstreamCount/specCount/unclassified/specOnlyExcluded/specOnlyActive）
- SPEC 表规模：<如 14 域 / 9 头 / 65 事件 / 3 origin>

### 防线 ② · scanSourceResidue（源绑定金丝雀残留扫描）
- 工件：`<log-dir>/runtime-audit.json`（完整 JSON 或关键字段摘录）
- 结果：`residueCount`、`residues`（sessionId/seq/eventType/fieldPath/value）、`verbatimCanary.found`、`exemptedGaps`

### 防线 ③ · scanDshHomeFootprint（DSH_HOME 落盘文件差集）
- 结果：`packedSurface` / `boundaryExcluded` / `ignored` 各代表性文件、`unclassifiedFiles`（应为空）
- 额外观察：真实 DSH 是否生成预期外的派生索引/锁文件/临时文件；来源包核实与归类说明

## D4 运行时探针与跨 HOME 接力
<cross-pack-fixture / run-host-boot 命令、退出码、关键日志行、DOM/磁盘断言结论>

## D5 Client UI / CDP 冒烟（类 D 变化或基线升级必跑）
<截图与 DOM 文本摘要、控制台错误、结论或「未验证」及原因>

## 轨道判定 & 文档自更新核对表
- 轨道：<无破坏直接升基线 / 轨道 α / 轨道 β>
- 核对表（触发则同步，未触发标 N/A）：
  - [ ] DECISIONS.md（新增 ADR 及索引）
  - [ ] SPEC.md（§1.2 / FR / NFR / §6 / §8 与版本升版，audit-context 差集归零）
  - [ ] DESIGN.md（§4 复验指针 / 接口记录）
  - [ ] TEST-CASES.md（host-boot / CI 矩阵）
  - [ ] UPSTREAM-COMPAT.md（§2 契约包/依赖面、§3 工具、§7 模板）
  - [ ] RELEASE.md（验证基线/报告/快照路径）
  - [ ] README.md（版本与测试口径，区分本地实测与云端 CI 历史）
  - [ ] INDEX.md（宿主兼容基线、活文档地图、最近变更）
  - [ ] AGENTS.md（纪律/路由/联动矩阵/验证命令，如适用）
  - [ ] DEVLOG.md（编号递增条目）
- 基线冻结与联动：<freeze-baseline 输出行；cross-platform.yml 等指针同步清单>
- 未验证 / 风险：<如云端 CI 待 push 复验、无 CLI 环境未跑 R4 等>

## 结论
<需要修复 / 无需修复；若需修复指向 `fix-<ver>.md` 与 ADR 编号；状态（Open/已落地）>
```

### 7.2 修复记录模板（同目录 `fix-<目标版本>.md`）

```markdown
# 修复记录：适配 DSH <目标版本>

- 关联检出报告：<链接>
- 轨道：<轨道 α / 轨道 β>
- ADR：<编号或「无需」>
- 修改文件：<清单>
- 三道完备性防线复测摘要：
  - 防线 ①（audit-context）：<命令、退出码、差集计数>
  - 防线 ②（scanSourceResidue）：<runtime-audit.json 摘要：residueCount/verbatimCanary.found/exemptedGaps>
  - 防线 ③（scanDshHomeFootprint）：<unclassifiedFiles 为空；新落盘类型与归类依据>
- 轨道判定 & 文档自更新核对表：<逐项勾选上述十份文档；N/A 标原因>
- 回归证据：R1 <…> / R2 <…> / R3 <…> / R4 <…> / R5 <…> / R6 <…>
- 基线升级：<freeze-baseline 输出行>
- 未决风险 / 未验证项：<…或「无」>
```

---

## 8. 已知边界与风险

- **`app.asar` 不可读**：桌面版 DSH 核心代码打包在 `app.asar` 内，普通文件工具无法读取；源码对照一律走 npm 包 tarball / GitHub 仓库，**不要**以本地安装目录为 diff 基准。
- **prerelease 语义**：DSH 生态大量 `-rc/-alpha` 版本；`compareSemver` 支持标准 SemVer prerelease 比较（同主次补丁下正式版 > prerelease；逐段比较，纯数字段按数值如 `rc.10 > rc.4`，数字段 < 非数字段，其余按字典序），`latestBaseline()` 与 `check.mjs` 均按此排序取最大版本。`resolveRange` 按「range 不含 prerelease 则排除 prerelease」处理，精确版本（含 prerelease）直接命中；解析异常时先看 registry 版本表。
- **abbreviated metadata**：脚本用 `application/vnd.npm.install-v1+json`，字段比完整 packument 少；若未来需要完整元数据（readme/时间），在 `lib/registry.mjs` 调整 Accept 头。
- **依赖图遍历**：统一 `depth <= 6`，默认 `concurrency = 10` 有界并发池；`@deepseek-ai/dsh-official-bundles` 种子 + `peerDependencies`（仅 `includePeerDeps:true` 时解析，未发布/无法命中的内部 peer 容错跳过并记入 `unresolvedPeers`）。0.3.0-rc.4 实测约 367 个 `@deepseek-ai/*` 相关包中扫描 395 个（含 peer 与种子扩展），串行约 80s、并发 10 约 10–20s。若 registry 出现新 unpublished peer 导致 `unresolvedPeers` 增长，应人工核对其是否影响完整性，而不是静默忽略。
- **实验性存储域的诚实边界**：`SPEC.md` §1.2.2 中部分实验性域（如 `im_*`、`claude_code_mods` 等）仅存在于 monorepo / desktop-only 包而**未发布到公共 npm registry**。`audit-context` 将「SPEC 声明 `BOUNDARY_EXCLUDE` 且当前公开依赖树未检出」如实记入 `specOnlyExcluded`（信息项，不判失败，也不硬编码伪造发现）；任何公开 npm 包中检出但 SPEC 未归类的域（`unclassified` 非空）一律失败（退出码 1）；SPEC 中非 `BOUNDARY_EXCLUDE` 的活跃域在上游消失记入 `specOnlyActive` 并失败。未来这些实验性包发布后会被正常纳入 `upstream`（已归类为 `BOUNDARY_EXCLUDE`，不改变通过判定）。
- **真实宿主落盘文件分类以实测为准**：防线 ③ 只按 SPEC §1.2.2/§1.2.5 显式归类，不用宽泛通配符掩盖未知目录；每次真实宿主 boot 后必须人工审阅 `packedSurface` / `boundaryExcluded` / `ignored` 与额外观察（SQLite 索引/wal/shm、原子写临时文件、会话锁文件等），发现新持久化载体先走轨道 β 更新 SPEC 再同步脚本与报告。
- **探针依赖真实 dsh CLI**：无 CLI 环境 R4/R5 标「未验证」，不得假装通过；`probe-host` 在受限沙箱需要允许 spawn（受限环境得到退出码 2 与 hint 属预期）。
- **沙箱限制**：受限环境 `node --test` 需 `--experimental-test-isolation=none`；`tests/compat/audit-*.test.mjs` 通过脚本导出的进程内 CLI 入口（`runAuditContextCli` / `runAuditRuntimeHomeCli`）验证退出码与 JSON，真实命令行另行手工验证。所有脚本本身无第三方依赖。
- **CI 集成**：
  - 发布闸门 `.github/workflows/cross-platform.yml`：三平台测试（Ubuntu Node 24.22.3 + Node 26.x、macOS、Windows）+ `.tgz` 交付态自检 + 双平台真实宿主交叉 `host-boot`（`ubuntu-latest <= win32 pack`、`windows-latest <= linux pack`，安装 `@deepseek-ai/dsh@<最新基线>`，自动执行防线 ②/③ 并保留 `runtime-audit.json` 工件）。
  - 上游巡检 `.github/workflows/upstream-watch.yml`：每周定时及手动触发，依次运行 `check-upstream.mjs` 与 `audit-context.mjs --target "$TARGET"`，上传 `upstream-report.json`、`upstream-check.log`、`upstream-context-audit.json`、`upstream-context-audit.log`，并按两个退出码分流：仅 `check-upstream` 为 1 且 `audit-context` 为 0 → 提示「检出契约包变化（优先按轨道 α 复核）」；`audit-context` 为 1 → 提示「检出未归类上下文载体（触发轨道 β，须按 UPSTREAM-COMPAT.md §5 执行 ADR → SPEC 自更新闭环）」。工作流只预警不自动改代码/不改基线；发现变化后仍按本手册 §4–§6 人工/AI 复核并完成基线升级。
- **过渡期 `--allow-open-gaps` 约束**：`0.4.0` 的 G-1~G-4 均 Open，`run-host-boot` 在真实宿主中仅以显式 `--allow-open-gaps G-1,G-2,G-3,G-4` 记录豁免到 `exemptedGaps`（不静默忽略），且非法编号退出码 2；Gap 关闭后必须同步缩减允许列表并让断言真正生效。`audit-context` / `audit-runtime-home` 的完整实测结论始终以 SPEC 与报告为准，不得将「带豁免通过」写成「无 Gap 已验证」。

---

## 附录 A · 历史维护记录指针

- 首个基线 `docs/compat/baseline/0.2.2-rc.2.json`（14 契约包）→ `0.2.2-rc.5` 首次正式检出（五类契约全部兼容，无修复，基线升级；ADR-0018）：见 [detect-0.2.2-rc.5.md](compat/reports/detect-0.2.2-rc.5.md)。
- 0.3.0-rc.1 适配：见 [detect-0.3.0-rc.1.md](compat/reports/detect-0.3.0-rc.1.md) 与 [fix-0.3.0-rc.1.md](compat/reports/fix-0.3.0-rc.1.md)（ADR-0024）。
- SPEC v2.0 与 ADR-0025（双轨生命周期、Native-Origin Equivalence、三道完备性防线、G-1~G-4 Gap Matrix）：见 [SPEC.md](SPEC.md) §7/§8、[DECISIONS.md](DECISIONS.md) 与 [DEVLOG.md](DEVLOG.md) 187–191。
- 当前冻结基线与最新检出报告以 [INDEX.md](INDEX.md) 与 `docs/compat/baseline/` 为准（活文档地图同步更新）。
