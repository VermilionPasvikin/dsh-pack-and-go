# DSH 跨平台迁移助手（dsh-pack-and-go）· 需求规格 v2.2

> 状态：**现行基线 v2.2**（2026-04；外围特性冻结 · 上下文等价随宿主受控演进，须经 ADR 升版；历史版本演进摘要见文末附录）。
> 冻结规则：任何需求变更必须先写 ADR（`docs/DECISIONS.md`）、再更新本文件并升版本号；宿主上下文结构变化触发规格更新的流程见 §7。
> **北极星**：导入另一台机器/平台的 DSH 后，使用体验就像该工作从一开始就在目标机器目标目录原生进行一样——除本规格显式声明的物理/安全非等价边界外。
> 本版取代 v2.1；决策依据见 [ADR-0025](DECISIONS.md)、[ADR-0026](DECISIONS.md) 与 [ADR-0027](DECISIONS.md)（适配 DSH `0.4.0-rc.1`：`workspace` 存储域 v2→v3 多目录环境模型、可选 `extraDirectories`、`#66 environment/change` 归类 `LOCALIZE_ENV`、Web UI 高级选项「全量打包」与「导出工作区附加目录」默认勾选、`~deleting-` 残留过滤）。

---

## 0. 背景、目标与生命周期原则

用户要在**不同平台、不同安装形态的 DSH 之间**搬运工作成果：

1. **跨平台**：Windows ↔ macOS ↔ Linux ↔ WSL，乃至 Termux。
2. **跨安装形态**：DSH Desktop ↔ Web UI ↔ npm CLI（`dsh web` / `dsh`）↔ 自定义 `DSH_HOME` 部署 ↔ 独立 `dsh-pack-and-go` CLI（无宿主 GUI 的导出/导入）。
3. **同平台跨机器/跨实例**：例如 Windows 台式机 → Windows 笔记本、同一台机器上的两个 `DSH_HOME`/两个 DSH 客户端实例——不跨 OS 不等同于无需本地化（ADR-0025）。
4. **范围由选择结果自然表达**：仅单个对话 / 多个对话 / 多个对话 + 工作区 / 仅工作区，不再由前置“模式”决定（见 FR-2）。

**Host 平台定义**：迁移语义中的“平台”指 **DSH Host 进程所在的平台**（数据在它的文件系统上），不是浏览器所在平台。远程 Host + 本地浏览器时，迁移的是 Host 的数据；无本地 `DSH_HOME` 的纯远端托管场景不属本工具范围。

### 0.1 双轨生命周期定位（ADR-0025）

- **轨道 A · 外围产品特性冻结**：不再新增云同步、账号/凭据迁移、插件本体搬运、远程传输等外围产品特性；默认不新增功能，维护工作聚焦宿主升级适配、缺陷与安全修复、跨平台稳定性与文档同步。
- **轨道 B · 目标机原生等价性受控迭代**：DSH 宿主的上下文结构（存储域、Header、持久化事件、恢复/投影校验）会演进；本规格的“目标机原生等价性”随宿主上下文演进而做**受控、可证伪、可追踪的持续迭代**：先有宿主信号与差集证据，再有 ADR，再升版本规格，再驱动实现。轨道 B 不是新功能扩张。

### 0.2 目标机原生等价性（Native-Origin Equivalence）

**目标**：在源机选择导出的工作（对话、工作区、组织状态与上下文）导入目标机后，目标机用户看到、打开、续写和使用的体验，等价于该工作从一开始就在目标机目标目录原生进行；不把源机的机器身份、路径、权限或瞬态运行态带入目标机，不静默丢失数据。等价公理见 §1.1；非等价边界必须显式声明（§1.2 的 `BOUNDARY_EXCLUDE`）。

### 0.3 兼容底线与明确不做

**维护期三大兼容契约（无 ADR 不得破坏）**：

1. **包格式兼容**：`.dshpack` 保持 `SCHEMA_VERSION = 2` 向后兼容（0.2.x/0.3.x/0.4.x 历史包始终可导入），并通过未知字段容忍保持前向兼容；新增可选字段不升 `schemaVersion`（ADR-0025，§5）。
2. **接口兼容**：既有 CLI 命令与参数、`/api/mover/exec` 既有 `action`、错误码 `E_*` / `PACK_INVALID` 等只增不删不改义；`register` 等既有阶段字段不改名。
3. **零外部运行时依赖**：仅用 Node.js 内置 API（`engines.node` 与运行时能力以 `package.json` 为准），不引入 SQLite 原生驱动或第三方运行时依赖。

**明确不做**（沿用 v1.10 §10 并显式归入边界）：

- 不迁移凭据、账号、API Key、`.credentials.yaml`、源机匿名身份；不打包 `cache`、`llm-deepseek`、`profiles/*/node_modules`、`dsh-runtimes`、`electron`、`~/.agents`、`profiles/*` 插件本体。
- 不迁移已安装插件本体（只在清单提示缺失插件）；不迁移全局 `AGENTS.md`、`skills`、`schedules`（后续版本除非另立 ADR）。
- 不做云同步/网络传输（只生成离线文件）；不做自动重启 DSH；不做“无本地 `DSH_HOME`”的纯远端拉取。
- 不导出/不覆盖实验性 SQLite 会话存储（`sessions/.segments/*.json`）的会话；仅支持默认 JSONL 存储的导出与文件级覆盖，SQLite 会话在 UI/CLI 显式标记或报错，全新会话仍可写 JSONL 后由目标宿主懒迁移（ADR-0024、ADR-0025）。

### 0.4 DSH_HOME、安装形态与数据所有权

- **解析**：`$DSH_HOME` 非空则用之（支持 `~` 展开），否则默认 `~/.dsh`（所有平台一致）；可被环境变量、容器部署或 Python SDK 的 `dshHome` 覆盖为任意路径。实现不得假设会话持久化根一定在 `DSH_HOME` 下：`sessionPersistence` 的 root 是配置项，必须从 `ctx.sessionPersistence.list()` 快照的 `location.path` 取得真实绝对路径（无 `location.path` 的 SQLite 条目见上述边界）。
- **安装形态共享数据**：Desktop、Web UI 与 npm CLI 共享同一 `DSH_HOME` 内的会话/工作区/附件；profile 只隔离插件依赖、激活列表与配置，不是数据迁移边界。真正的迁移发生在 `DSH_HOME` 之间、平台/客户端之间、机器之间。
- **能力缺口**：DSH 没有“会话/工作区导入导出”的官方能力（只有单会话日志下载）、没有跨机同步、没有文件复制 API；插件必须自己完成文件搬运、header 改写、工作区登记、状态恢复与平台兼容处理。
- **路径与宿主校验前提**（保留 v1.10 调研中仍成立的有效约束）：会话 `header.cwd` 经 `node:path` 的 `isAbsolute` 校验且必须指向目标机上的真实目录；工作区 `path` 必须为目标平台合法的已存在绝对目录（`realpathNormalize`，按规范化字符串判重）；会话按 cwd 归入已登记的工作区，目录与已登记工作区规范化相等才会落入该工作区。目标宿主不满足这些前提时会话无法激活或 UI 显示加载失败——因此重绑定是等价性必要条件（§1.1 EQ-3）。

---

## 1. 核心规格模型：目标机原生等价性（Native-Origin Equivalence）

### 1.1 五大可证伪等价公理（EQ-1 ~ EQ-5）

> 每条公理都给出可观察对象与可证伪判据；验收清单见 §6。任何实现若在目标机观察到违反判据，即不满足 v2.0 规格。等价性的对照基准是“源包显式选择的上下文 + 目标机目标目录 + 本文声明的五类策略”，不承诺源机瞬态运行态与外部资产等价。

#### EQ-1 视图与组织等价

在目标机完成必要的激活/重启后，导入范围内的：

- 工作区（标题、目标路径、与对话的归属关系、相对顺序）、主对话、`subagent` 子会话、`side` 侧栏会话的谱系、会话标题、会话排序；
- 置顶（`pinned`）与归档（`archived`）状态；
- 未归入工作区（无 `workspaceKey`）的会话在独立视图中保留，不被任何新登记工作区吞并；
- `rewind` 产物的旧父会话不被自动连带、不在目标机复活（除非用户显式选择导出该旧会话）；

与源端的选择结果用户可感知等价；导入不改变目标端其它既有会话的置顶/归档状态。**可证伪判据**：逐项比对目标机侧边栏/API 返回与预期映射；任一组织状态丢失/错位或旧父复活即失败。

#### EQ-2 历史检视与交付物可达等价

导入会话的消息流（user/assistant/system/developer 等对话表面）、推理记录（`assistant/attempt`）、工具调用卡片（`tool/call`/`tool/result`/PTC 子调用），以及所有被引用的内容寻址附件在目标机可正常检视；`deliverables/presented` 的交付物在目标机可点击打开。**可证伪判据**：对照源包的历史记录清单逐项可读；附件可按 `sha256:*` 找到；`deliverables/presented.data.files[].path` 指向目标工作区内真实可打开文件；缺失附件被单独报告且不阻断其他内容。

#### EQ-3 无缝续写与执行环境等价

- 普通会话与 `side` 会话在目标机可激活并续写：激活检查给出 `formatStatus: "current"`、`hasProjections: true`、`agentAvailable: true`，`workingDirectory` 投影值为映射后的目标工作目录，可继续发消息；
- 会话头 `header.cwd`、双工作目录事件（`working-directory/change.data.cwd`、`workspace-root/change.data.cwd`）与工具调用/结果元数据 `data.meta.cwd` 均重绑定到目标目录；
- **未归入工作区会话（无 `workspaceKey`）**：导入时重绑定到 `<目标目录>/_ungrouped`，自动创建该真实目录，但**绝不将其登记进 `workspaceRegistry`**——满足目标机 `isAbsolute` 与目录存在性，保证跨平台可打开续写，又防止被后续登记的工作区误吞并，忠实保留“未分组”视图；
- **环境本地化（LOCALIZE_ENV）跨客户端统一生效**：凡跨客户端/重定位导入（跨 OS，以及同 OS 跨机器/跨实例/跨安装形态/换目录，例如 Windows 台式机 → Windows 笔记本）一律剥离 `workspace-root/change.data.host` 回落目标本机，并把源机 `permission/preset = 'auto'` 连同其伴随 `sandbox/mode = 'danger-full-access'`、`approval/policy = 'never'` 归一化为 `permission/preset = 'workspace-write'`、`sandbox/mode = 'workspace-write'`、`approval/policy = 'ask'`（不再仅以跨 OS 为条件；见 §8 G-1）。

**可证伪判据**：目标机 fresh `DSH_HOME` 中激活会话后读取实际投影/可续写结果；检查上述结构化字段不再含源机路径/远端 host/源机高权限预设；检查 `<目标目录>/_ungrouped` 存在、`isAbsolute` 通过且不在 `workspaceRegistry` 中；再登记另一工作区后该会话仍留在未分组视图。

#### EQ-4 工作区文件系统等价

所选工作区内容在目标机可解压/打开：普通文件内容、空目录、`.git` 按策略保留；POSIX 权限位（文件 mode；目录两阶段先可写后深→浅 chmod）保真并剥离 setuid/setgid/sticky；目标 OS 物理受限项（非法文件名、大小写冲突、Windows 长路径、符号链接、编码错误等）**确定性转换**且 **100% 写入转换报告、零静默丢弃**；Windows 目标忽略 POSIX mode 并记录。**可证伪判据**：逐个文件/目录清单比对内容与结构；每个被重命名/跳过/解引用/忽略/转换项在报告中有对应记录；同输入在同目标平台得到确定性结果。

#### EQ-5 双入口采集等价（Web UI & CLI Parity）

独立 CLI `dsh-pack-and-go export` 与 Web UI 导出共享同一上下文闭包规则（本规格 §1.2 的 `BUNDLE_CLOSURE`/`REMAP_PATH`/`LOCALIZE_ENV` 语义）：CLI 默认读取 `<DSH_HOME>/storages/workspace.json` 关联工作区元数据与 `pinned`/`archived` 标记，默认连带 `side`/`subagent` 谱系与被引用附件，并支持可选携带工作区文件（如 `--include-files`）；同一选择范围下两个入口生成的包在目标机复原出同等的工作区/会话/状态/谱系/附件与可续写能力；既有 CLI 命令与参数 100% 兼容（只增不改义），CLI 旧命令仍可用且不回归。**可证伪判据**：用独立 CLI 导出的包在桌面端导入后，逐项复现工作区、置顶/归档、谱系、附件与续写；对比 Web UI 包的结构与闭包差异为空（允许不影响语义的元数据/压缩差异）。

### 1.2 上下文载体与重绑定策略分类总表

**基线**：DSH `0.4.0`（参考 `0.4.0-rc.1` 源码与运行时探针清点；当前仓库冻结的兼容基线版本以 [docs/INDEX.md](INDEX.md) 为准）全量存储域、`SessionHeader` 全部字段与 `KNOWN_SESSION_EVENT_TYPES` 的 66 种持久化事件；外加 DSH_HOME 顶层资产。宿主新版本新增的载体必须在 §7 的协议下更新本表。

**五种策略的定义（每个载体行只标一种；同一字段不得同时归两种策略）**：

| 策略 | 含义 | 是否改写结构化值 | 是否进包/恢复 |
|---|---|---|---|
| `REMAP_PATH` | 路径绑定从源机目录改写为目标机可用路径并重算目录键 | 是（仅结构化路径） | 进包并重绑定 |
| `LOCALIZE_ENV` | 本地化环境/权限绑定：剥离源机 host 句柄，回落目标客户端安全默认 | 是（去除/归一化） | 进包并本地化 |
| `BUNDLE_CLOSURE` | 上下文依赖闭合：连带采集关联状态/谱系/附件对象并恢复或映射关系 | 仅关系映射/元数据恢复 | 必须进包并在目标恢复 |
| `VERBATIM` | 原始记录/schema 保真，不改写已持久化的语义值 | 否 | 进包原样保留 |
| `BOUNDARY_EXCLUDE` | 显式声明的非等价边界：历史文本不改写、瞬态/外部资产不迁移、实验存储拒绝 | 否 | 明确不进包、不恢复或显式拒绝（详见各行） |

#### 1.2.1 核心载体分类总表（按策略单列）

| # | 策略 | 上下文载体 / 字段 | 规则（What） |
|---|---|---|---|
| R-1 | `REMAP_PATH` | `SessionHeader.cwd` | 重绑定为目标工作目录；无 `workspaceKey` 的会话（含原 cwd 缺失）落到 `<目标目录>/_ungrouped`；结果在目标机为 `isAbsolute` 的真实存在目录 |
| R-2 | `REMAP_PATH` | 会话落盘目录键 `--projectKey(cwd)--`（在目标 `sessionRoot` 下承载 `sessions/<session-id>/…`） | 用重绑定后的 cwd 重新计算 `projectKey`/目录名并落到目标 `sessionRoot`；保留既有迁移生成的新 generation 路径规则（FR-10、NFR-6） |
| R-3 | `REMAP_PATH` | `storages/workspace.json` 工作区记录路径（v2 `path` / v3 `tables.environments[defaultEnvironmentId].resources`） | 主目录映射为 `<目标目录>/<工作区标题>`；已导出的附加目录（`extraDirectories`）逐项映射为 `<目标目录>/<附加目录名>` 并写入目标 v3 `environments.resources`（复用同源路径、冲突避让）；落点按 FR-8 四步判据；原路径仅留作预览/溯源显示 |
| R-4 | `REMAP_PATH` | `working-directory/change.data.cwd`（0.2.x 兼容事件） | 按工作区主目录与已打包附加目录的 `旧路径 → 新路径` 映射改写；源工作区根外路径回落目标工作区 cwd（既有 ADR-0017 口径）；事件其余字段原样 |
| R-5 | `REMAP_PATH` | `workspace-root/change.data.cwd`（0.3.0+） | 同 R-4 改写（覆盖主目录与已打包附加目录）；`data.host` 另按 L-1 处理 |
| R-6 | `REMAP_PATH` | `deliverables/presented.data.files[].path` | 改写为目标工作区相对 POSIX 路径（附加目录命中时映射到对应目标附加目录路径）；目标机可点击打开；同一事件其余字段不改 |
| R-7 | `REMAP_PATH` | `tool/call.data.meta.cwd`、`tool/result.data.meta.cwd` | 若为结构化绝对工作目录（主目录或已打包附加目录）则映射为对应目标目录；工具的 `arguments`、`message` 等对话内容不改（见 V-1、V-2）；与 `tool/result.meta` 同词表的 `tool/ptc-dispatch.data.meta.cwd`（若出现）按同规则处理 |
| L-1 | `LOCALIZE_ENV` | `workspace-root/change.data.host` | 凡跨客户端/重定位导入（含同 OS 跨机器/跨实例）一律**剥离**该字段，回落目标本机；不把 `host.cwd` 当本机路径；`repair` 既有保留/修复语义以 ADR-0017 补充为准，不扩大为源机 host 重建 |
| L-2 | `LOCALIZE_ENV` | `permission/preset = 'auto'` | 源机 `auto` 预设 → `workspace-write`；触发条件为跨客户端/重定位导入（含同 OS 跨机器/跨实例），不以 `source.platform !== targetPlatform` 为唯一开关；`repair` 沿用同一归一化 |
| L-3 | `LOCALIZE_ENV` | 伴随 `auto` 的 `sandbox/mode = 'danger-full-access'` | 同 L-2 触发时归一化为 `workspace-write`；非伴随 `auto` 的显式用户策略不在本条归一化范围 |
| L-4 | `LOCALIZE_ENV` | 伴随 `auto` 的 `approval/policy = 'never'` | 同 L-2 触发时归一化为 `ask`；与 L-2/L-3 三件套一致口径 |
| L-5 | `LOCALIZE_ENV` | `environment/change.data.id`（0.4.0+，`@deepseek-ai/dsh-session-environment`） | 跨机/重定位导入时重绑为目标工作区的 `defaultEnvironmentId`（使 `otherDirectories()` 立即解析目标附加目录，避免源机悬空 ID）；无归属工作区（`_ungrouped`）会话重绑为新生成的本地 UUID（满足 `zod.string().min(1)` 且零源端 ID 残留）；同机 `repair` 原地修复保留原值 |
| B-1 | `BUNDLE_CLOSURE` | `storages/workspace.json` 工作区元数据（v2 `path` / v3 `tables.workspaces` + `tables.environments`、ID、标题、顺序、可选附加目录 `extraDirectories`）与 `global.pinnedSessionIds`、`global.archivedSessionIds` | 导出主目录始终完整采集、附加目录按 `includeExtraDirs`（默认 `true`）采集并写入 `manifest.workspaces[].extraDirectories`；同时读取所选会话的置顶/归档归属写入 `manifest.sessions[].pinned` / `.archived`；导入时按原生版本写回 v3（或显式 v2 兼容）且把**导入的会话**按其 manifest 值（缺省 `false`）恢复到目标 `global` 集合，不覆盖/清除目标端其它已有会话的置顶/归档状态；工作区标题/顺序目标侧按规划重建 |
| B-2 | `BUNDLE_CLOSURE` | `origin='subagent'` / `'side'` 谱系会话、`header.parentSession` 与 `manifest.sessions[].parentSessionId` / `origin` | 默认连带 `side`/`subagent` 谱系及普通 fork 链；导出写 `parentSessionId`/`origin`；导入按包内/目标 ID 映射重建父子归属，`side`/`subagent` 的 UI 分组与父归属不丢；`rewind` 旧父默认不自动连带、不复活（显式选中旧父仍可导出）；增量接力时父会话因目标机已存在且可读而被 `skip`，新子/`side`/fork 会话照常导入并挂接目标机既有父会话；仅当父既不在本次写入集也不存在于目标机可用会话集时，子会话才降级为 `skip`（`reason: 'missing-parent'`）并写入警告；目标端孤立/无需被连带的不相关会话不受影响 |
| B-3 | `BUNDLE_CLOSURE` | 事件中全部 `attachment.attachmentId`（`sha256:*`）引用的附件对象 | 按引用收集并复制 `attachments/v1/{objects,file-objects,files}` 下对应对象（同内容只存一份）；覆盖消息、工具结果、PTC 子调用等所有事件中的附件引用；缺失对象单独报告、不阻断其他内容（FR-13） |
| B-4 | `BUNDLE_CLOSURE` | 会话与工作区/附件之间的归属关系 | 导入时按 `workspaceKey` 归入目标工作区；未分组会话按 R-1 归入 `_ungrouped` 且不登记工作区；deliverables/attachments 关系随 R-6/B-3 恢复 |
| V-1 | `VERBATIM` | 对话表面事件：`user/message`、`assistant/message`、`system/message`、`developer/message`、`assistant/attempt`（及 `agent/inbox/spliced` 等入箱记录） | 日志记录与内容块原样保留；其中自然语言源机路径按 E-1 不改写，附件引用由 B-3 闭合 |
| V-2 | `VERBATIM` | `tool/call.arguments`、`tool/result.message`、`tool/ptc-dispatch-start.arguments`、`tool/ptc-dispatch` 的 content（及 `command/*` 的调用/输出记录） | 历史调用参数、结果/错误文本、stdout/stderr 原样保留；结构化 `meta.cwd` 例外按 R-7；文本中源机路径按 E-1 不改写 |
| V-3 | `VERBATIM` | 压缩与图片卸载：`compaction/start`、`compaction/end`、`compaction/summary`、`compaction/prune`、`image/offload` | 原文保留（不重算摘要/不重新卸载）；关联附件按 B-3 |
| V-4 | `VERBATIM` | 会话内状态与元数据事件：`session/title`、`session/title-llm-request`、`model/selection`、`plan/mode`、`goal/change`、`todo/write`、`turn/*`、`step/*`、`request/*`、`feedback/*`、`subagent/*`、`team/*`、`tool-workflow/*`、`hook/*`、`llm/retry*`、`job/settled`、`approval/asked`、`approval/decided`、`agent-preset/selected`、`action-cards/decision`、`workspace/changes`、`web/deepseek-search-llm-request`、`session-log-deepseek/delivery-accepted`、`session/end-seed` 等 | 原样保留（`request/header` 是请求记录而非会话 Header）；`plugin:*` 等宿主外插件事件若带宿主 `ignorable` 兼容标记，作为不透明记录原文保留；未知必需事件不得静默丢弃 |
| V-5 | `VERBATIM` | `SessionHeader` 其余身份/谱系字段：`version`、`id`、`createdAt`、`isSeeded`、`delegationDepth`、`origin`、`agentPreset` | 值不改；`version` 保持目标可读的 v4 格式（目标过旧按 NFR-5 拒绝并提示升级）；`origin` 仅用于 B-2 连带/映射判断，字段本身原样；格式转换/升级不在迁移中静默降级 |
| V-6 | `VERBATIM` | 迁移包溯源元数据（`manifest.source.platform`/`dshVersion`/`dshHome`/`machineName` 等） | 仅作为预览/溯源显示，不参与目标运行态重绑定；机器名可关闭；不写入目标会话上下文 |
| E-1 | `BOUNDARY_EXCLUDE` | 历史消息自然语言、推理文本与旧工具 `stdout`/`stderr` 文本中的源机路径 | 作为历史快照保真**不改写**；不承诺这些文本中的源机路径在目标机存在或可点击（可点击交付物走 R-6） |
| E-2 | `BOUNDARY_EXCLUDE` | 源机瞬态运行态与外部资产：活跃写锁、`job/registered` 后台进程、`schedule/change` 宿主定时器、`.credentials.yaml`、`~/.agents`、`profiles/*` 插件本体、`profiles/*/node_modules`、`cache`、`llm-deepseek`、`dsh-runtimes`、`electron` | 不迁移、不重建为活跃进程/定时器/权限；事件记录如保留仅作历史/兼容呈现，目标端不得据其启动源机后台任务；凭据/插件缺失在清单中说明，不阻断会话/工作区主体 |
| E-3 | `BOUNDARY_EXCLUDE` | 实验性非 JSONL 会话存储（SQLite `sessions/.segments/*.json` 路由标记，或无 `location.path` 的会话快照） | **显式识别**：UI 列表标注/置灰，CLI 标注/报错；导出默认禁用/跳过并报告，混选报错，`--strict` 拒绝；导入禁止覆盖（`sqlite-storage` 不可覆盖；`skip` 不写孤儿 JSONL；`overwrite` 在写盘前以 `PACK_INVALID` 拒绝）；不引入 SQLite 原生驱动；全新会话仍写 JSONL，由目标宿主按自身策略懒迁移为 SQLite；未知字段/版本不猜测 |
| E-4 | `BOUNDARY_EXCLUDE` | 目标 OS 物理不可表示项（如文件名非法、大小写冲突、Windows 长路径无法表示、损坏/越界/无法表示的符号链接、不可解码编码） | 不是静默丢弃：按 FR-9 确定性重命名/解引用/跳过并在转换报告逐项记录；100% 可追溯（EQ-4） |

#### 1.2.2 DSH 0.4.0 全量存储域（`storageDomain`）归类

| 存储域（0.4.0） | 形态/用途 | 策略 | 规则 |
|---|---|---|---|
| `workspace` | `storages/workspace.json`：v3 `tables.workspaces`（含 `defaultEnvironmentId`）+ `tables.environments`（`resources: [{ kind: 'dir', path }, ...]`）+ `global.workspaceIds`/`archivedSessionIds`/`pinnedSessionIds`（version 3，`compatibleVersions: [2]`） | `BUNDLE_CLOSURE` | 工作区元数据、可选附加目录（`extraDirectories`）与置顶/归档按 B-1 采集/恢复；主目录与附加目录路径另由 R-3 重绑定；向后兼容 v2；目标端其它会话的全局归属不改 |
| `session_projcache` | `storages/session_projcache/sessions/<id>.json`，投影缓存 | `BOUNDARY_EXCLUDE` | 派生缓存，不是可移植真源；不打包，目标宿主从会话日志重建（不得把源机缓存当会话状态） |
| `schedule` | `storages/schedule.json`（tasks / 定时计划，version 2） | `BOUNDARY_EXCLUDE` | 源机宿主定时器；不迁移、不注册；对应 `schedule/change` 事件按 E-2 |
| `remote_config` | 远程配置缓存域 | `BOUNDARY_EXCLUDE` | 宿主/机器级临时缓存，不迁移；目标宿主自取 |
| `session_auto_resume` | 实验性自动恢复运行态域 | `BOUNDARY_EXCLUDE` | 源机运行态，不迁移；目标端自行决定续写状态 |
| `cua_permissions_<sha256(realpath(directory))>` | 计算机使用权限授予（按目录/Profile 绑定） | `BOUNDARY_EXCLUDE` | 机器/策略绑定权限不迁移；目标端重新授权，不继承源机 |
| `claude_code_mods` | 实验性 Claude Code 适配状态域 | `BOUNDARY_EXCLUDE` | 外部集成/实验状态，不迁移 |
| `forge_panel_change_requests` | 实验性 Forge 面板变更请求域 | `BOUNDARY_EXCLUDE` | 宿主外部工具调用状态，不迁移 |
| `im_receipts` | 实验性 IM 回执域 | `BOUNDARY_EXCLUDE` | 外部渠道瞬态状态，不迁移 |
| `im_sessions` | 实验性 IM 会话映射域 | `BOUNDARY_EXCLUDE` | 外部渠道集成状态，不迁移 |
| `im_messages` | 实验性 IM 消息域 | `BOUNDARY_EXCLUDE` | 外部渠道消息状态，不迁移 |
| `im_connector` | 实验性 IM 连接器状态域 | `BOUNDARY_EXCLUDE` | 外部连接器状态，不迁移 |
| `im_session_commands` | 实验性 IM 会话命令域 | `BOUNDARY_EXCLUDE` | 外部渠道命令状态，不迁移 |
| `im_telegram` | 实验性 Telegram 集成域 | `BOUNDARY_EXCLUDE` | 外部渠道集成状态，不迁移 |

> 说明：这些是 DSH `0.4.0`（参考 `0.4.0-rc.1` 源码清点，并保留历史 `0.3.0` 显式排除域）`storageDomain` 定义的全部域；仅 `workspace` 属于迁移用户上下文，其余为派生/瞬态/宿主外部状态，统一显式 `BOUNDARY_EXCLUDE`。未来新增域名按 §7 先归类再入库。`storages/` 之外的核心资产（`sessions/`、`attachments/`、`profiles/`、`.credentials.yaml`、`~/.agents` 等）按下方 Header/事件/资产规则处理。

#### 1.2.3 SessionHeader 字段逐项归类（DSH 0.3.0）

| Header 字段 | 策略 | 规则 |
|---|---|---|
| `cwd` | `REMAP_PATH` | R-1：重绑定；未分组会话 → `<目标目录>/_ungrouped` |
| `parentSession` | `BUNDLE_CLOSURE` | B-2：谱系映射/随包连带；`origin='rewind'` 旧父默认不自动连带不复活 |
| `version` | `VERBATIM` | V-5：保持目标可读格式版本；不静默降级，目标过旧拒绝并提示升级 |
| `id` | `VERBATIM` | 保留会话 ID；同 id 冲突按 FR-10 skip/overwrite，不创建重复 id |
| `createdAt` | `VERBATIM` | 原值保留 |
| `isSeeded` | `VERBATIM` | 原值保留（fork 继承标记不被改写） |
| `origin` | `VERBATIM` | 原值保留（`subagent`/`side`/`rewind`/缺省普通会话）；其连带与映射按 B-2 |
| `delegationDepth` | `VERBATIM` | 原值保留（递归预算随会话重启/续写保持） |
| `agentPreset` | `VERBATIM` | 原值保留（目标端应按该 preset 恢复 agent，关联 EQ-3 的 `agentAvailable`） |

> 旧版 `working-directory/change` 事件为 0.2.x 兼容保留在事件集；新写入使用 `workspace-root/change`。`projectKey`/目录键规则见 §5.2。

#### 1.2.4 `KNOWN_SESSION_EVENT_TYPES` 全量 66 种事件逐项归类

> 按**主要策略**每行归入一类（`REMAP_PATH` 6 + `LOCALIZE_ENV` 4 + `BOUNDARY_EXCLUDE` 2 + `VERBATIM` 54 = 66）；同一事件内不同字段按 §1.2.1 行处理（如 `workspace-root/change` 的 `data.cwd` 按 R-5 而 `data.host` 按 L-1；`tool/call`/`tool/result` 的 `meta.cwd` 按 R-7，其文本按 V-1/V-2）。事件名全集参考 DSH `0.4.0-rc.1` 的 `KNOWN_SESSION_EVENT_TYPES` 清点。

| # | 事件类型 | 策略 | 处理要点 |
|---|---|---|---|
| 1 | `action-cards/decision` | `VERBATIM` | 决策卡历史，原文保留 |
| 2 | `agent-preset/selected` | `VERBATIM` | 原文保留 |
| 3 | `agent/inbox/spliced` | `VERBATIM` | 入箱记录原文；附件引用由 B-3 闭合 |
| 4 | `approval/asked` | `VERBATIM` | 历史审批请求原文；不重建审批/权限授予 |
| 5 | `approval/decided` | `VERBATIM` | 历史审批结果原文 |
| 6 | `approval/policy` | `LOCALIZE_ENV` | L-4：伴随 `auto` 时 `never`→`ask` |
| 7 | `assistant/attempt` | `VERBATIM` | 推理记录原文（EQ-2） |
| 8 | `assistant/message` | `VERBATIM` | 对话正文原文 |
| 9 | `command/done` | `VERBATIM` | 历史命令输出/状态原文（文本路径属 E-1） |
| 10 | `command/run` | `VERBATIM` | 历史命令调用原文（args 中路径不改） |
| 11 | `compaction/end` | `VERBATIM` | 压缩结束记录原文 |
| 12 | `compaction/prune` | `VERBATIM` | 压缩裁剪记录原文 |
| 13 | `compaction/start` | `VERBATIM` | 压缩开始记录原文 |
| 14 | `compaction/summary` | `VERBATIM` | 压缩摘要原文（不重算） |
| 15 | `deliverables/presented` | `REMAP_PATH` | R-6：`data.files[].path`→工作区相对 POSIX；其余字段保留 |
| 16 | `developer/message` | `VERBATIM` | 原文保留 |
| 17 | `environment/change` | `LOCALIZE_ENV` | L-5：绑定目标工作区 `defaultEnvironmentId`（无归属会话新本地 UUID；`repair` 保留原值） |
| 18 | `feedback/message-delete` | `VERBATIM` | 会话内反馈记录原文 |
| 19 | `feedback/message-put` | `VERBATIM` | 会话内反馈记录原文 |
| 20 | `feedback/record` | `VERBATIM` | 会话内反馈记录原文 |
| 21 | `goal/change` | `VERBATIM` | 会话内目标状态原文 |
| 22 | `hook/invoked` | `VERBATIM` | 历史 hook 调用记录原文（不重建 hook 运行态） |
| 23 | `hook/result` | `VERBATIM` | 历史 hook 结果原文 |
| 24 | `image/offload` | `VERBATIM` | 图片卸载记录原文；关联附件 B-3 |
| 25 | `job/registered` | `BOUNDARY_EXCLUDE` | E-2：源机后台进程不迁移/不复活，仅可留历史记录 |
| 26 | `job/settled` | `VERBATIM` | 历史任务结果原文（不复活后台进程） |
| 27 | `llm/retry` | `VERBATIM` | 请求重试记录原文 |
| 28 | `llm/retry-started` | `VERBATIM` | 请求重试记录原文 |
| 29 | `model/selection` | `VERBATIM` | 会话模型选择原文（不跨账号迁移） |
| 30 | `permission/preset` | `LOCALIZE_ENV` | L-2：源机 `auto`→`workspace-write` |
| 31 | `plan/mode` | `VERBATIM` | 计划模式原文 |
| 32 | `request/context` | `VERBATIM` | 请求上下文记录原文 |
| 33 | `request/header` | `VERBATIM` | 请求头记录原文（非会话 Header） |
| 34 | `sandbox/mode` | `LOCALIZE_ENV` | L-3：伴随 `auto` 的 `danger-full-access`→`workspace-write` |
| 35 | `schedule/change` | `BOUNDARY_EXCLUDE` | E-2：宿主定时器不迁移/不注册 |
| 36 | `session-log-deepseek/delivery-accepted` | `VERBATIM` | 投递接受记录原文 |
| 37 | `session/end-seed` | `VERBATIM` | 继承种子标记原文 |
| 38 | `session/title` | `VERBATIM` | 标题原文 |
| 39 | `session/title-llm-request` | `VERBATIM` | 历史标题生成请求原文（仅历史，不重放） |
| 40 | `step/end` | `VERBATIM` | 原文保留 |
| 41 | `step/start` | `VERBATIM` | 原文保留 |
| 42 | `subagent/catalog` | `VERBATIM` | 子代理目录历史原文 |
| 43 | `subagent/descriptor` | `VERBATIM` | 子代理描述原文；谱系由 B-2/Header 决定 |
| 44 | `subagent/model-selection-policy` | `VERBATIM` | 策略原文 |
| 45 | `system/message` | `VERBATIM` | 原文保留 |
| 46 | `team/member` | `VERBATIM` | 团队记录原文 |
| 47 | `team/message/delivered` | `VERBATIM` | 团队消息原文 |
| 48 | `team/message/queued` | `VERBATIM` | 团队消息原文 |
| 49 | `team/mode` | `VERBATIM` | 团队模式原文 |
| 50 | `team/task` | `VERBATIM` | 团队任务原文 |
| 51 | `todo/write` | `VERBATIM` | 待办状态原文 |
| 52 | `tool-workflow/agent-end` | `VERBATIM` | 工具工作流记录原文 |
| 53 | `tool-workflow/agent-start` | `VERBATIM` | 工具工作流记录原文 |
| 54 | `tool-workflow/run-end` | `VERBATIM` | 工具工作流记录原文 |
| 55 | `tool-workflow/run-start` | `VERBATIM` | 工具工作流记录原文 |
| 56 | `tool/call` | `REMAP_PATH` | R-7：`data.meta.cwd` 重绑定；`arguments` 按 V-2 原文不改 |
| 57 | `tool/ptc-dispatch` | `REMAP_PATH` | 同 `tool/result.meta` 词表的 `data.meta.cwd` 若存在按 R-7；content 原文 |
| 58 | `tool/ptc-dispatch-start` | `VERBATIM` | PTC 子调用开始记录/arguments 原文 |
| 59 | `tool/result` | `REMAP_PATH` | R-7：`data.meta.cwd` 重绑定；`message`/错误文本按 V-2 原文不改 |
| 60 | `turn/end` | `VERBATIM` | 回合记录原文 |
| 61 | `turn/start` | `VERBATIM` | 回合记录原文 |
| 62 | `user/message` | `VERBATIM` | 对话原文；附件引用 B-3 |
| 63 | `web/deepseek-search-llm-request` | `VERBATIM` | 历史搜索请求记录原文（不重放） |
| 64 | `working-directory/change` | `REMAP_PATH` | R-4：0.2.x 兼容事件 `data.cwd` 重绑定 |
| 65 | `workspace-root/change` | `REMAP_PATH` | R-5：`data.cwd` 重绑定；`data.host` 见 L-1（LOCALIZE_ENV） |
| 66 | `workspace/changes` | `VERBATIM` | 工作区变更记录原文（不重新执行） |

**事件表之外的插件事件**：宿主外插件的 `plugin:*` 事件不属于 `KNOWN_SESSION_EVENT_TYPES`（由宿主 `ignorable` 兼容机制承载）；持久化记录按 V-4 原文保留，不因未知而静默丢弃，也不迁移插件本体或插件外部状态。

#### 1.2.5 其它顶层资产的边界

| DSH_HOME / 宿主环境资产 | 策略 | 规则 |
|---|---|---|
| 会话 JSONL 及其目录（`sessions/--projectKey--/<session-id>/session.v4.jsonl.zstd` 或 `compression:'none'` 的纯 JSONL） | 字段级：`REMAP_PATH`（Header.cwd/目录键/事件内路径）、`BUNDLE_CLOSURE`（谱系/附件）、`VERBATIM`（其余字段事件） | 按 §1.2.1–1.2.4；迁移包布局见 §5 |
| 附件库 `attachments/v1`（`objects`/`file-objects`/`files`） | `BUNDLE_CLOSURE` | 只复制被引用对象；内容寻址、同内容一份；缺失报告（FR-13、B-3） |
| `~/.agents`、全局 `AGENTS.md`、`skills`、全局 `schedules` | `BOUNDARY_EXCLUDE` | 源机个人/宿主级资产不迁移（沿用 v1.10 §10；后续版本除非 ADR） |
| `profiles/*`（插件依赖、激活列表、配置、node_modules、运行器）、`cache`、`llm-deepseek`、`dsh-runtimes`、`electron` | `BOUNDARY_EXCLUDE` | 不打包、不迁移；仅提示缺失插件（NFR-4、E-2） |
| `.credentials.yaml`、任何 key/token、`.anonymous-user-id` | `BOUNDARY_EXCLUDE` | 绝不打包、不写日志/报告；源机身份/凭据不沿用 |
| 源机活跃写锁、后台进程（`job/registered`）、宿主定时器（`schedule/change`）、实验性 `storages/*` 域（§1.2.2） | `BOUNDARY_EXCLUDE` | 源机运行态/外部资产不迁移；记录如保留仅历史展示（E-2） |
| 实验性 SQLite 会话后端（`sessions/.segments/*.json` 路由标记/无 `location.path`） | `BOUNDARY_EXCLUDE` | 显式边界：识别、禁用/跳过或 `--strict` 拒绝导出；导入禁止覆盖；新会话仍写 JSONL，由目标宿主懒迁移（E-3/FR-8） |

---

## 2. 名词、用户场景与跨平台支持矩阵

### 2.1 名词

| 名词 | 含义 |
|---|---|
| 源 Host / 目标 Host | 产出迁移包的 DSH 进程所在平台；接收并导入的 DSH 进程所在平台 |
| 源平台 / 目标平台 | `win32` / `darwin` / `linux`（WSL、Termux 归入 linux，标注差异） |
| 对话 | 一个 Session（历史、标题、模型选择、关联附件） |
| 工作区 | 侧边栏中的项目目录记录（路径 + 标题 + 其下会话） |
| 工程目录 | 工作区对应的真实文件夹 |
| 路径映射 | 源平台的旧路径 → 目标平台的新路径（`旧路径 → 新路径`） |
| 迁移包 | 单文件 `.dshpack`（zip 容器，`manifest.schemaVersion = 2`） |
| 目标机原生等价性 | Native-Origin Equivalence：导入后在目标机获得如同源工作原生在目标目录进行的使用体验；以 EQ-1~EQ-5 可证伪公理定义（§1.1） |
| 等价公理 EQ-1~EQ-5 | 视图与组织、历史检视与交付物可达、无缝续写与执行环境、工作区文件系统、双入口采集五个可证伪判据 |
| 同平台跨机器 / 跨实例 | 源与目标 Host 操作系统相同（如 Windows → Windows），但机器、`DSH_HOME`、DSH 客户端实例或安装形态不同（如 Desktop → CLI、同一台机的两个 `DSH_HOME`） |
| 跨客户端 / 重定位导入 | 源与目标客户端/安装形态/实例/DSH_HOME/机器不同，或目标落点/工作目录与源不同；不论是否跨 OS 均触发 `LOCALIZE_ENV` 与结构化路径重绑定（ADR-0025） |
| `REMAP_PATH` | 五类上下文处置策略之一：结构化路径重映射（§1.2） |
| `LOCALIZE_ENV` | 五类上下文处置策略之一：剥离源机 host 句柄、归一化源机高权限预设（§1.2） |
| `BUNDLE_CLOSURE` | 五类上下文处置策略之一：工作区元数据、置顶/归档、谱系与附件的上下文闭包（§1.2） |
| `VERBATIM` | 五类上下文处置策略之一：历史内容/schema 原文保真（§1.2） |
| `BOUNDARY_EXCLUDE` | 五类上下文处置策略之一：显式非等价边界（历史文本不改写、瞬态/外部资产不迁移、实验性存储拒绝）（§1.2） |
| 置顶 / 归档 | DSH 工作区系统的会话组织状态：`global.pinnedSessionIds` / `global.archivedSessionIds`；v2.0 用 `manifest.sessions[].pinned` / `.archived` 采集与恢复 |
| 未归入工作区 / 未分组 | DSH 中没有 `workspaceKey` 的会话；导入目标落点 `<目标目录>/_ungrouped`，真实创建目录但不登记进 `workspaceRegistry`，保留独立未分组视图 |
| 规格自演进 | §7 的 Specification Self-Evolution Protocol：随宿主上下文结构变化，按信号检出 → 归类 → ADR → SPEC 升版 → 实现同步闭环受控迭代 |

### 2.2 目标用户与用户场景（S1–S6）

**主要用户：0 技术背景小白**。只会点按钮、拖文件、看进度条、读中文提示。另包含无 GUI 环境下使用 CLI 的开发者/运维用户（S3）。

| # | 场景 | 操作 | 期望 |
|---|---|---|---|
| S1 | Windows 台式机 → MacBook | 导出「对话+工作区」 | 新电脑导入后侧边栏出现同名工作区与全部对话，能继续问；置顶/归档与子/side 谱系保留，附件与交付物可达 |
| S2 | macOS → Windows | 同上 | Windows 非法文件名、大小写冲突被自动处理并汇报；零静默丢弃 |
| S3 | Linux 服务器（CLI，无 GUI）→ Windows 桌面 | 服务器上用命令行导出，Windows 上 UI 导入 | 包格式一致，双向可读；CLI 默认连带工作区元数据、置顶/归档、`side`/`subagent` 谱系与附件，可选携带工作区文件 |
| S4 | 只带一个对话去另一台机器 | 导出「单个对话」 | 导入后可打开历史并续写；来自工作区的对话随带元数据归入对应工作区；**未归入工作区的对话**保留在独立「未归入工作区」视图（落点 `<目标目录>/_ungrouped`，不登记为工作区，不强行引导归入某工作区） |
| S5 | 只备份项目文件（非 DSH 用户也能打开） | 导出「仅工作区」 | 包内是标准可解压的项目文件；空工作区也登记并还原文件，标注「暂无对话」 |
| S6 | **同平台跨机器/跨实例接力**（如 Windows 台式机 → Windows 笔记本） | 源机导出「对话+工作区」（可含 CLI 包），目标机导入到新目录 | 与跨平台同样完成路径重绑定与本地化：`workspace-root/change.data.host` 剥离、源机 `auto` 权限三件套归一化为 `workspace-write`/`ask`（不因同 OS 而跳过）、工作区/置顶归档/谱系/附件/续写全部等价 |

### 2.3 跨平台支持矩阵与范围

| 级别 | 平台 | 说明 |
|---|---|---|
| **一级（必须支持）** | Windows 10/11（x64/arm64）、macOS 12+（Intel/Apple Silicon）、Linux x64/arm64 | 完整功能 |
| **二级（尽力支持）** | WSL2（`/mnt/c` 与 Linux 根文件系统）、Termux/Android | 根据平台差异提示限制 |
| **明确不支持** | 无本地 `DSH_HOME` 的纯远端托管场景 | 迁移应由 Host 侧完成；插件不跨网络拉取 |

**迁移方向必须双向**：Windows→POSIX、POSIX→Windows、macOS↔Linux、**同平台跨机器/跨实例/不同安装形态**（Windows→Windows、macOS→macOS、Linux→Linux，Desktop↔Web↔CLI↔自定义 `DSH_HOME`），以及同一客户端内换目标目录的重定位导入（ADR-0025）。

---

## 3. 功能需求（FR-1 ~ FR-16）

> 编号与标题沿用 v1.10，不重排、不删减；v2.0 的增量以「（v2.0，ADR-0025）」标注并融入对应 FR（重点 FR-2、FR-3、FR-8、FR-14）。每项 FR 与 NFR 仍受 §1 的 EQ-1~EQ-5 约束。

### FR-1 入口与页面

- DSH Web UI 侧边栏底部入口（`sidebar.footer.action`）→ 打开「对话与工作区迁移」可拖动浮层（`shell.overlay`）。
- 设置 → 插件 下提供备用入口。
- 页面顶部始终标注：**当前平台**、`DSH_HOME` 路径、DSH 版本。
- 自适应明暗主题、字号、中英文案。

### FR-2 选择模型：一棵「工作区 → 对话」树（v0.3 重写；v2.0 补充组织状态）

**不再使用前置的“四种模式”卡片。** 四种范围是选择结果的**自然表达**，而不是让用户先做一次抽象选择：

| 用户意图 | 怎么点 |
|---|---|
| 只带走一个对话 | 展开工作区 → 只勾那个对话（“含项目文件”保持关闭） |
| 带走多个对话 | 在多个工作区下各勾若干对话 |
| 带走对话 + 项目 | 勾工作区（默认全选其对话）→ “含项目文件”默认打开 |
| 只带走项目 | 勾工作区 → 点行内「只带文件」（取消对话、打开文件开关） |

树的结构完全对齐 DSH 侧边栏：

- 一级：**工作区**（标题、路径、对话数、项目大小）
- 二级：该工作区下的**对话**（标题、最后活动、大小）
- 虚拟分组「未归入工作区」（DSH 原生也允许对话不属于任何工作区）
- 已归档对话默认隐藏，行尾「显示已归档」可展开

**勾选语义**：

- 勾工作区 = 选中该工作区记录 + 默认全选其下未归档对话；用户可再取消个别对话，工作区行变为“部分选中”。
- 只勾部分对话时，仍会带上该工作区的元数据（用于导入后正确归组），但**不带项目文件**。
- “含项目文件”是**全局一个开关**（不是每个工作区一个）：同一类决策只问一次；开关旁实时显示 `约 840 MB`。
- 联动（v2.1，ADR-0026）：所选会话关联的已登记工作区数为 `0` 时文件开关置灰（`disabled`，提示「所选对话未关联项目文件夹」）；用户尚未手动切换过该开关时，首次勾选任一工作区行或其下对话使关联工作区数 `> 0`，自动打开文件开关并防抖触发目录体积估算；一旦用户手动切换过，后续增减会话均尊重用户选择，不再强行改写。

**组织状态的采集（v2.0，ADR-0025；Gap G-3）**：

- 每个被选中的会话（来自工作区的对话、`side`/`subagent` 谱系或未分组对话）除标题/时间外，同时记录源端 DSH 的置顶（`pinned`）与归档（`archived`）布尔状态；对应 DSH 工作区全局集合 `global.pinnedSessionIds` / `global.archivedSessionIds`（Web UI 走原生工作区服务，CLI 走 `<DSH_HOME>/storages/workspace.json`，见 FR-3/FR-14）。
- 打开「显示已归档」后，可显式勾选已归档对话；被选中的归档对话在 manifest 中 `archived: true`。未选中/缺省为 `false`；置顶不改变会话在树中的归属与是否默认勾选。工作区行级「全选」默认仍只全选未归档会话，避免误把陈旧归档对话打包。DSH `@deepseek-ai/dsh-workspace` 不变量要求 `global.pinnedSessionIds` 与 `global.archivedSessionIds` 互斥、归档会话保留在 `workspace.sessionIds` 中；导入端仅对本次实际写入集合按 `archived` 优先于 `pinned` 的规则互斥合并（见 FR-10）。
- 置顶不改变“工作区 → 对话”的勾选层级（仍按工作区默认全选其未归档对话；置顶会话只是原生排序在前）；不新增第三类主界面控制（NFR-1.5）。
- 未归入工作区的对话同样可勾选；其落点与独立视图规则见 FR-8（不再沿用“保留源 cwd”的旧行为）。

**底部固定栏**（始终可见）：

```
已选 M 个工作区 · N 个对话 · 含项目文件约 X MB（默认含对话附件）
[ 开始打包 ]   [高级选项]
```

- 底部固定摘要栏零术语直白提示（v2.1，ADR-0026）：`includeFiles = true` → `已选 M 个工作区 · N 个对话 · 含项目文件约 X MB（默认含对话附件）`；`includeFiles = false` 且 `M > 0` → `已选 N 个对话（保留 M 个工作区归组，不含项目代码文件）`；`includeFiles = false` 且 `M = 0` → `已选 N 个未分组对话（默认含对话附件）`。
- 未选中任何内容时主按钮禁用，提示“至少选择一个对话，或勾选一个工作区并打开项目文件”。
- 大小估算 300ms 内更新；大工作区只做一次元数据扫描并缓存。

**其他选择能力**（不占主界面）：

- 行内「只带文件」快捷操作（工作区行悬停出现）。
- 「显示已归档」小开关（默认关）；v2.0 起展开后可勾选归档对话（见上）。

**「仅工作区」模式（v1.2 新增，ADR-0015）**：

- 导出页顶部提供双入口模式切换（v2.1，ADR-0026 修正文案）：「按对话与工作区选择（默认）」/「仅空工作区或项目文件」（`mode = 'workspaces'`）；
- 「仅工作区」模式只列出工作区（含空文件夹工作区），导出工作区内容与目录结构（`mode='workspaces'`、`sessions=[]`），不导出任何对话；
- 至少选择一个工作区才能开始导出；导入端按空工作区登记（见 FR-8）。

### FR-3 选择对象的数据来源（v0.3 补充；v2.0 补充组织状态与存储边界）

- 工作区与对话都来自 DSH 原生服务（`workspaceRegistry` / `workspaceController` / `sessionQuery`），不自行扫描目录，保证与侧边栏一致。
- **置顶/归档状态（v2.0，ADR-0025）**：Web UI 从同一原生工作区状态读取 `global.pinnedSessionIds` / `global.archivedSessionIds`（或其 `workspaceRegistry` 等价快照）；独立 CLI 无宿主服务，默认读取 `<DSH_HOME>/storages/workspace.json`（`tables.workspaces` 与 `global.*`）关联工作区元数据与会话状态（FR-14）。两入口用同一语义：`pinned = id ∈ pinnedSessionIds`、`archived = id ∈ archivedSessionIds`，缺省 `false`。不从 UI 展开状态或文件名猜测。
- **会话存储边界（v2.0 显式纳入 FR；沿用 ADR-0024）**：通过 `sessionPersistence` 快照的 `location.path` 识别会话存储；实验性 SQLite 托管（`sessions/.segments/*.json` 路由标记或无 `location.path`）的会话在列表显式置灰/标注暂不支持，全选报错、混选默认跳过并显式提示、`--strict` 拒绝；不猜测底层内容，不引入 SQLite 驱动。
- 会话“大小”优先取持久化快照的 `sizeBytes`；缺失时用一次轻量元数据扫描补齐（不读正文）。
- 排序沿用 DSH：工作区按原生顺序，对话按最近活动，置顶在前。
- 空状态：`还没有可迁移的内容` + 一句引导；加载态用骨架屏，不阻塞页面。

### FR-4 可见控制清单（v0.3 重写）

**主界面只保留两类控制**：选什么、是否含项目文件。其余全部使用推荐默认值。v2.0 的组织状态采集/恢复是数据语义，不新增主界面控制；“显示已归档”仍为次要开关。

| 控制项 | 可见性 | 默认值 |
|---|---|---|
| 工作区/对话勾选树 | 主界面 | — |
| 含项目文件 | 主界面（一个开关） | 勾了工作区则开 |
| 搜索、显示已归档、只带文件 | 次要（行内/超过阈值才出现） | 关 |
| 排除规则 | 高级折叠 | Web UI「全量打包（不排除任何目录）」**默认开启**（`fullMode = true`，v2.2 ADR-0027）；取消勾选或 CLI 未传 `--full` 时排除 `node_modules`、`.venv`、`venv`、`__pycache__`、`.pytest_cache`、`dist`、`build`、`out`、`.next`、`coverage`、`.cache`（`.git` 保留） |
| 工作区附加目录（v2.2，ADR-0027） | 高级折叠 | 「导出工作区附加目录」**默认开启**（`includeExtraDirs = true`）；取消勾选或 CLI 传 `--no-extra-dirs` 时仅导出主目录（`resources[0].path`） |
| 压缩级别 | 高级折叠 | 平衡 |
| 跨平台预检 | 高级折叠 | 开；只在有风险时主界面显示一行摘要 |
| 附件 | 高级折叠 | 开 |
| 机器名、校验和、并发 | 高级折叠 | 记录机器名 / 包级校验 / 自动 |

- **默认开启契约（v2.1，ADR-0026；v2.2 扩展，ADR-0027）**：Web UI、Host、CLI 统一默认 `attachments = true`（Host 判定 `options.attachments !== false`；高级折叠或 CLI `--no-attachments` 显式关闭），消除「与 FR-2 默认含附件矛盾」的静默丢图片/文档漂移。Web UI 导出页「高级选项」下的「全量打包（不排除任何目录）」与「导出工作区附加目录」均默认开启（`fullMode = true`、`includeExtraDirs = true`）；底层 `scanWorkspace` 未传 `options.full` 时仍保持默认排除集契约，CLI/命令通道支持 `--full` / `--no-full` 与 `--extra-dirs` / `--no-extra-dirs`。同时，Web UI、Host、CLI 只要会话规范化 `cwd` 命中源端已登记工作区（含主目录、附加目录与 `sessionIds` 精确归属），无论 `includeFiles` 开或关都写出 `session.workspaceKey` 与对应 `manifest.workspaces[]` 记录（真实 `workspace.title` 与原生顺序）；`includeFiles === false` 时该条目 `fileCount = 0`、`sizeBytes = 0`，不写 `workspaces/<key>/files/*`（及附加目录文件），`manifest.mode = 'sessions'`（G-5）。

### FR-5 打包执行与进度（v1.9 恢复进度与取消，ADR-0021）

- 阶段：`扫描文件 → 平台预检 → 打包对话 → 打包工作区 → 生成校验 → 完成`（`EXPORT_STAGES`）。
- 总进度条 + 当前阶段 + 已写入/总量 + 已用时间 + 取消。
- ≤300ms 出现进度；≤500ms 刷新（任务注册表轮询；见 NFR-3）。
- 取消：尽力而为，已原子提交的文件保留，不产生半成品；取消后可直接重试。
- 完成页：路径、大小、耗时、清单摘要与跳过项（`skippedWorkspaces`）；按钮「复制路径」。
- 导出闭合：默认连带所选会话的 `side`/`subagent`/fork 谱系（`rewind` 旧父除外）、事件引用的全部附件对象（FR-13/FR-14）；导出完成后 manifest 中包含 `pinned`/`archived` 等字段（v2.0；G-3）。

### FR-6 导入：选择与校验（v0.2 增强）

- 拖入或点选 `.dshpack`。
- 校验：包结构、manifest、`schemaVersion`、**源平台**、会话格式版本、可选的校验和。
- 校验失败中文说明原因与下一步（例如“包来自更新的 DSH 版本，请先升级本机 DSH”）。
- v2.0：`manifest.sessions[]` 中可选的 `pinned`/`archived`/`parentSessionId`/`origin` 若存在须类型正确（布尔、字符串、允许枚举）；缺省按 §5 默认处理；旧包缺少这些字段必须可导入（双向兼容）。

### FR-7 导入：清单预览（v0.2 增强）

- 来源：打包时间、源平台、源 DSH 版本、来源机器名（可关闭）。
- 对话列表（标题、所属工作区、消息数、时间，以及 v2.0 的置顶/归档标记）。
- 工作区（名字、原路径、文件数/大小、排除项）。
- 附件数量与大小。
- **跨平台差异摘要**：`源平台 Windows → 本机 macOS；3 个文件名需要转换；1 个符号链接；将重建 2 个权限位`。
- 冲突提示：同 id 会话、同路径工作区、**附件对象冲突**（v1.9：目标已有相同 sha256 的附件对象时列出数量与共用/覆盖说明）。
- **目标落点与冲突来自 `planImportTargets` 的规划结果**（v1.8）：预览给出的目标路径与 `标题 (n)` 即为真实导入落点，不再另行推导；预览与导入调用同一函数（v1.9 强化，ADR-0022）。
- 来源机器名：manifest 可选字段 `machineName`，导出侧默认写入、`--no-machine-name` 关闭；旧包显示「未知」（v1.9，ADR-0022）。
- v2.0：预览应显示未分组会话的落点 `<目标目录>/_ungrouped`（独立条目，不列为工作区）与置顶/归档恢复数量；预览不得宣称能沿用源机 host 或源机高权限预设。
- v2.1（ADR-0026）：选定或修改 `.dshpack` 路径或目标目录 `targetRoot` 后，前端 250 ms 防抖自动触发只读 `inspect` 预览（只读 zip 中央目录 + `manifest.json`，满足 NFR-6.5；保留手动刷新按钮兜底）；预览同时并列展示 `resolveWorkspaceTitle` 计算的计划侧栏标题（如 `proj（导入 1）`）与 `planImportTargets` 给出的物理目录路径（如 `.../proj (1)`），并独立列示 `未归入工作区 → <目标目录>/_ungrouped（N 个对话，不创建侧栏工作区）`。

### FR-8 导入：落点与路径映射（v1.2 重写，ADR-0013；v2.0 重构，ADR-0025）

- **目标目录必填**：导入必须指定一个目标目录（默认预填 `~/dsh-pack-and-go-import`），不提供「放回原路径」。
- 每个包内工作区映射到 `<目标目录>/<工作区标题>`；落点按四步判据确定（v1.8，ADR-0019）：① 包内路径已登记 → 复用；② 同一导入内已分配过该路径 → `标题 (n)`；③ 存在 + 空 + 未登记 → 视为本插件遗留目录复用（ADR-0014 决策 9）；④ 存在 + 非空 + 未登记 → `标题 (n)`。
- 自动生成**路径映射表**：`旧路径 → 新路径`，覆盖所有会话 cwd、工作区记录。
- 明确告知：历史消息中的旧路径文字不会改写（只影响显示，不影响继续对话）。
- **仅对话导入**：会话归属由包内 `workspaceKey` + 目标目录决定；**未归入工作区的会话（无 `workspaceKey`）不再保留源 cwd**：导入时重绑定到 `<目标目录>/_ungrouped`。导入器自动创建该真实目录（`mkdir` 递归，路径为 `<目标目录>` 下的规范绝对路径），但**绝不将其登记进 `workspaceRegistry`**，也不在 `storages/workspace.json` 中为它创建/引用工作区记录——既满足目标机 header `cwd` 的 `isAbsolute` 与目录存在性要求、保证任意源/目标平台（含 Windows→POSIX、POSIX→Windows）可打开续写，又防止后续登记的工作区把该目录误吞并，忠实保留 DSH 的「未归入工作区」独立视图。（v2.0；Gap G-2）
- **`_ungrouped` 落点预留双保险（v2.1，ADR-0026）**：包内存在无 `workspaceKey` 的未分组会话时，`planImportTargets` 必须先在 `reserved` 集合中预留 `<目标目录>/_ungrouped`，确保用户若真有同名 `_ungrouped` 工作区会自动顺延为 `_ungrouped (1)` 而不碰撞；移除对无 `workspaceKey` 会话按路径反查工作区挂接的旧兜底逻辑。预览与结果中独立列示 `未归入工作区 → <目标目录>/_ungrouped（N 个对话，不创建侧栏工作区）`。
- **空工作区**：包内无会话的工作区也登记并还原文件（结果标注「暂无对话」）。`_ungrouped` 是会话落点保留目录，不是工作区；仅工作区/空工作区包不因它产生空工作区登记。
- **结构化文件引用**：`deliverables/presented` 的 `files[].path` 改写为**工作区相对 POSIX 路径**，目标机可点击打开；`tool/call`、`tool/result`（与 `tool/result` 同词表的 `tool/ptc-dispatch`）的 `data.meta.cwd` 映射到目标会话 cwd（ADR-0017 补充；`deliverables` 改为相对 POSIX 的现行口径见 ADR-0025）。历史消息正文、工具 `arguments` 与结果 `message`/stdout/stderr 不改（VERBATIM、E-1）。
- **工作目录事件**：`working-directory/change`（兼容 0.2.x）与 `workspace-root/change`（0.3.0+）的 `data.cwd` 均随 cwd 映射改写；`workspace-root/change.data.host` 的本地化见下。
- **环境本地化跨客户端统一生效（v2.0，ADR-0025；v2.2 补充 `environment/change`，ADR-0027；Gap G-1）**：凡**跨客户端/重定位导入**——源与目标平台不同、安装形态/客户端/实例/`DSH_HOME`/机器不同，或目标落点或工作目录与源路径不同（含同 OS 跨机器如 Windows 台式机 → Windows 笔记本、同机换目录/换 `DSH_HOME`）——一律：
  1. 剥离 `workspace-root/change.data.host`，回落目标本机执行，不把 `host.cwd` 当本机路径；不再以 `source.platform !== targetPlatform` 为唯一条件；
  2. 把源机 `permission/preset = 'auto'` 及伴随的 `sandbox/mode = 'danger-full-access'`、`approval/policy = 'never'` 归一化为 `permission/preset = 'workspace-write'`、`sandbox/mode = 'workspace-write'`、`approval/policy = 'ask'`（仅三件套一同按上述值归一化；非 `auto` 的显式用户策略不改）；
  3. 重绑 `environment/change.data.id`（L-5）为目标工作区 `defaultEnvironmentId`（无归属 `_ungrouped` 会话重绑为新生成的本地 UUID）；
  4. `repair` 对已导入会话沿用同一权限与路径本地化口径，保留本机 `data.host` 与 `environment/change.data.id` 原值不改写。
  5. 唯一不触发“跨客户端/重定位”的情形是源与目标在同一客户端/同一实例/同一机器/同一 `DSH_HOME` 且落点/工作目录完全等价（原生原地场景），此时可保持字节保真。
- **权限状态（保留 v1.7 口径并扩展）**：源机器 `auto` 预设统一按上条归一化（不再只对跨 OS 生效），保证目标 profile 可恢复会话；三件套目标值见上。
- **置顶与归档状态恢复（v2.0，ADR-0025；v2.1 互斥合并，ADR-0026；Gap G-3）**：导入端按 manifest 的 `sessions[].pinned` / `.archived`（缺省 `false`）恢复导入会话在目标 `storages/workspace.json` 的 `global.pinnedSessionIds` / `global.archivedSessionIds` 归属。遵守 `@deepseek-ai/dsh-workspace` 不变量：两个集合互斥（归档会话移除置顶，但保留在 `workspace.sessionIds` 中）。**仅对本次实际写入（`action ∈ {'import', 'overwrite'}`）的会话 ID 集合更新**：`archived === true` → 加入 `archivedSessionIds` 并从 `pinnedSessionIds` 移除（即使输入同时为 `true` 也以 `archived` 为准）；否则 `pinned === true` → 加入 `pinnedSessionIds` 并从 `archivedSessionIds` 移除；否则均移除。`action === 'skip'` 的既有会话及目标机其它无关会话**绝对不动**，绝不清空/改写其状态。Host 与 CLI 共享纯 Node 合并原语，CLI 走 `<file>.tmp-<pid>-<uuid>` + `rename` 原子替换。旧包无这两个字段按缺省 `false` 导入；新包旧宿主/旧导入器不得因未知字段拒绝（§5 双向兼容）。失败/回滚遵循 FR-11 的原子提交与备份语义。
- **SQLite 会话边界**：仅支持导入/覆盖默认 JSONL 会话；SQLite 托管会话在预览中标为不可覆盖（`sqlite-storage`），`skip` 不写孤儿文件，`overwrite` 在写盘前拒绝（ADR-0024）；新会话仍写 JSONL，由目标宿主懒迁移为 SQLite。

### FR-9 文件系统兼容预检与转换（v0.2 新增）

导入前对每个工作区文件做目标平台合法性检查，并提供**可预览、可撤销**的处理：

| 风险 | 默认策略 |
|---|---|
| 非法文件名（Windows） | 自动安全重命名（`?`→`_` 等），在清单中逐项列出；提供“跳过该文件”选项 |
| 大小写冲突 | 保留第一个，其余重命名加后缀；列出冲突组 |
| 路径过长（Windows） | 尝试启用长路径；失败则跳过并报告 |
| 符号链接 | 默认**解引用为普通文件**（体积可能变大）；可选“保留链接”或“跳过” |
| POSIX 权限位 | POSIX→POSIX 导入按包内 **文件** mode 恢复（`mode & 0o777`，剥离 setuid/setgid/sticky，失败仅警告）；**目录** mode 两阶段恢复（先建可写 → 写完文件 → 深→浅 chmod）；`win32 / 未知源 → POSIX` 的带 exec 位文件强制归一化为 `0755`（杜绝 `0777`），无 exec 位且首行含合法 `#!` Shebang 的文本脚本自动赋 `0755` 并记入转换报告，普通文件不 `chmod`；`POSIX → POSIX` 不做 Shebang 推断；Windows 目标忽略 POSIX 权限并聚合记录 `ignoredOnWin32` 汇总计数 |
| 文件名编码 | 统一 UTF-8；无法解码的条目报告为跳过 |
| 空目录 | 保留（可在清单中显示） |

- 转换结果写入包内映射表，导入完成后可导出「转换报告」。
- **默认不静默丢弃任何文件**：跳过必须出现在报告里。
- **v1.8 实现口径（ADR-0020）**：净化对路径**每一段**生效（含目录段）；大小写冲突按目录分组追加 ` (1)`、` (2)`；Windows 长路径（>240 字符）跳过并记 `path-too-long`；导出侧越界符号链接记 `symlink-outside` 不打包；全部转换写入 `conversions`，随预览与结果返回。
- **v2.1 权限矩阵补强（ADR-0026；G-6）**：① `win32 / 未知源 → POSIX` 文件带 exec 位（`(fileMode & 0o111) !== 0`）时一律 `chmod(target, 0o755)`，绝不透传 Windows libuv 合成的 `0o100777` 中的 `0o022` 写位；无 exec 位且非脚本文件保持目标机 `0o666 & ~umask`（默认 `0644`）。② Shebang 推断仅限目标非 win32、源为 win32 或未知源且文件原本无 exec 位：对内存中的 `file.data` 做纯内存 O(1) `hasValidShebang(buffer)` 检查（`length >= 4`、首两字节 `0x23 0x21`、首行至首个 `\n` 或前 128 字节内无 `0x00`、`#!` 后可选空白紧跟 `/` 及至少 1 个非空白解释器路径字符），命中则 `chmod(target, 0o755)`，计入 `modes.applied++` 与 `modes.inferredExec++`，并在 `conversions[]` 记录 `kind: 'inferred-shebang-exec'`。③ 覆盖已存在只读文件（如 `.git/objects/**` `0444`）或合并进收紧目录（`0500`/`0555`）前自动临时解锁：POSIX 目标下缺少 owner `rwx` 的已存在祖先目录临时 `chmod(dir, (st.mode & 0o777) | 0o700)` 并压入第二阶段深→浅恢复队列（POSIX 源且包内有目录条目取包内 `mode & 0o777`，`win32`/未知源或包内无条目则保留原 `st.mode & 0o777`）；已存在只读目标文件在 `copyFile` 备份后先临时 `chmod(target, 0o600)`（Windows 为 `0o666` 清除只读属性）再 `writeFile`，写完恢复矩阵规定的最终 `mode`。④ `* → win32` 不对带 exec 位或受限权限位的条目 `chmod`，聚合计数 `modes.ignoredOnWin32++` 并在转换报告/结果输出一行汇总。⑤ POSIX 目标执行权限恢复时若源 `mode & 0o7000 !== 0`，额外计入 `modes.strippedSpecialBits++`。
- v2.0（EQ-4）：`_ungrouped` 等落点目录与普通目录同样经过目标 OS 合法性/路径净化；文件、空目录、`.git`、POSIX 权限位与特权位剥离属于等价内容，受限项必须确定性转换并 100% 入报告（E-4）。

### FR-10 冲突处理（v1.2 重写，ADR-0013/ADR-0014）

- 会话同 id 已存在：**跳过** / **覆盖**（已移除「另存为新对话」）。
- 覆盖 = 原地恢复（目标 cwd 与现有 cwd 相同）；目标 cwd 不同时**迁移覆盖**：备份并移除旧位置目录、写入目标位置，结果提示「原工作区/会话 → 新工作区/会话」。
- 覆盖但现有会话 cwd 未知：拒绝覆盖并报错（安全优先）。
- 工作区同路径已存在：复用/合并；文件同名覆盖并统计。
- 覆盖前自动备份到 `<DSH_HOME>/dsh-pack-and-go-backup/<时间戳>/`（v1.8：工作区文件覆盖同样需要备份，路径 `workspaces/<相对路径>`；备份失败则拒绝覆盖）。
- v2.0：被覆盖会话的置顶/归档按 FR-8 仅对该会话 id 应用 manifest 值；其它已有会话的组织状态保持不动；SQLite 会话按 FR-8 边界拒绝覆盖。
- v2.1（ADR-0026）：① 增量接力父子谱系——导入规划区分「父会话本次被 `skip`」的两种成因：`origin === 'rewind'` 的子会话放行；父本次 `action ∈ {'import', 'overwrite'}` 放行；父本次 `action === 'skip'` 且父会话在目标机可用会话集中已存在（`existingIds.has(parentId)`）放行新子/`side`/fork 会话并挂接目标机既有父会话；仅当父既不在本次写入集也不存在于目标机可用会话集时，子会话降级为 `skip`（`reason: 'missing-parent'`）并写入警告。② 置顶/归档互斥原子合并见 FR-8，`archived` 优先于 `pinned`，`skip` 会话与无关会话绝不触碰。

### FR-11 执行与进度（v1.9 恢复进度与取消，ADR-0021）

阶段：`verify → preflight → restore-sessions → restore-attachments → restore-workspaces → register → done`（`IMPORT_STAGES`）。
进度、已用时间与取消同 FR-5；覆盖策略在发起前二次确认（ADR-0022）。**覆盖二次确认防绕过（v2.1，ADR-0026）**：当 `importConflictMode === 'overwrite'` 且发起导入时当前 `(packPath, targetRoot)` 无有效 `preview`，前端必须先 `await inspect` 拿到真实冲突清单，冲突数 `> 0` 时强制弹出二次确认框，不得以 `preview === null` 放行；无冲突时按既有无冲突路径继续。自动预览的 250 ms 防抖与竞态请求序号丢弃过期响应规则见 FR-7。
不删除任何现有文件；写入采用暂存目录 + 目录级 rename 原子提交（v1.8，ADR-0019）：中途失败删除暂存并回滚已覆盖文件，不留半成品。
v2.0：置顶/归档的恢复写入目标 `storages/workspace.json` 时须并入同一原子单元/失败回滚（与 `register` 阶段一致性），失败不得留下“会话已导入但状态半写入”的不可追溯状态；`_ungrouped` 目录创建为可重入幂等；会话日志、附件、文件、注册表与组织状态的最终结果全部符合 EQ-1~EQ-5。

### FR-12 生效与提示（v1.2 修订）

- 尽量让新对话/工作区立即出现（激活 + 广播）。
- DSH 内存中的会话与启动索引不会因覆盖自动刷新：导入前已打开的会话需**重启 DSH**；迁移覆盖的新位置需重启 DSH 后出现在左侧；空工作区同理——结果文本逐项提示。
- 必须重启时明确提示，**绝不擅自重启**。
- v2.0：组织状态（置顶/归档）若需重启 DSH 才在 UI 刷新，应在结果中明确说明；未分组的独立视图与 `<目标目录>/_ungrouped` 落点在导入结果中可查看，不写「归入某工作区」。

### FR-13 附件（沿用 v0.1；v2.0 明确闭包范围）

按引用复制，不复制无关对象；缺失附件单独报告，不阻断其他内容。v2.0（B-3）：引用扫描覆盖会话中**全部事件**的 `attachment.attachmentId`（`sha256:*`）——含消息、工具调用/结果、PTC 子调用、图片卸载、压缩摘要等；对应对象从 `attachments/v1/{objects,file-objects,files}` 采集（同内容一份），目标机按相同内容寻址恢复；导出与导入、CLI 与 Web UI 用同一闭包规则（EQ-5）。

### FR-14 分支 / 子会话与独立 CLI 导出对齐（沿用 v0.1；v2.0 扩展，ADR-0025）

- 默认连带 fork 链与子代理/侧栏（`subagent`/`side`）会话，可关闭并提示丢失范围；`rewind` 的旧父会话默认不自动连带（用户显式勾选仍导出），避免已归档旧会话在目标机复活（ADR-0024）。
- `manifest.sessions[]` 为带谱系的会话记录 `parentSessionId`（源父会话 id）与 `origin`（`subagent` / `side` / `rewind`）；头 `parentSession` 按包内或目标 id 映射重建；`isSeeded`、`delegationDepth`、`agentPreset` 等 Header 字段原文保留（V-5）。目标端侧边栏/会话图保留 `side` 独立侧栏与 `subagent` 子归属；未显式选择的 `rewind` 旧父不会因连带被重新拉起。
- **CLI 导出规格与 Web UI 统一（v2.0；Gap G-4）**：独立 CLI `dsh-pack-and-go export` 与 Web UI 导出共享同一上下文闭包规则（EQ-5）：
  1. 默认读取 `<DSH_HOME>/storages/workspace.json` 关联工作区元数据（工作区标题/路径/归属/顺序）与 `global.pinnedSessionIds` / `global.archivedSessionIds`，据此写入 manifest 的 `workspaces` 与各会话 `pinned`/`archived`（缺省 `false`）；
  2. 默认连带 `side`/`subagent`（以及既有 fork 规则）谱系会话与被引用附件；`--strict`/关闭谱系或附件的既有参数语义保持；不能给出与 Web UI 不同的闭包默认；
  3. 支持可选携带工作区文件（如 `--include-files`；具体选项名/既有参数兼容以 ADR/实现为准）；既有无该选项的调用行为不变：仅导对话不自动打包项目文件；
  4. **100% 保持既有 CLI 命令与参数兼容**：既有 `export`/`import`/`repair` 的调用方式、选项名、默认语义、退出码含义、错误码只增不改义；新能力以可选参数或新能力默认增强（不破坏旧调用）方式提供；`import` 消费 CLI 包与 Web UI 包走同一导入核心。
- **核心改写管道（v2.0 规格口径；G-4 后半）**：会话改写层收敛为**单趟重绑定管道**——解码一次 / 识别 Header 与事件帧 / 统一生成 `旧路径→新路径` 映射并应用所有 `REMAP_PATH`、`LOCALIZE_ENV` 与交付物相对化 / 重编码一次；不得在多层循环中多次解析或二次改写导致漂移；历史 `VERBATIM` 内容必须字节级保持。等价性优先于“增量补丁堆叠”；当前 0.4.0 尚未满足的差项记录在 §8 G-4，由下一阶段设计与代码重构销账。
- **增量接力父子规则（v2.1，ADR-0026 部分修订 ADR-0014 决策 10）**：默认 `skip` 冲突策略下做二次增量接力导入时，只要父会话因目标机已存在且可读而被 `skip`，源端在既有主会话下新开的 `side` / `subagent` / fork 会话照常导入并挂接；`rewind` 子会话放行（B-2 本就不连带废弃旧父）。仅当父既不在本次写入集也不存在于目标机可用会话集时，子会话才降级为 `skip`（`reason: 'missing-parent'`）并报告警告（G-5）。

### FR-15 错误与恢复（v0.2 增补）

每条错误给：中文原因 + 影响 + 下一步。新增跨平台错误：平台不支持、路径非法、文件名冲突无法自动解决、符号链接创建失败、格式版本过旧/过新、磁盘空间不足、目标目录不可写。

### FR-16 记录与诊断（低优先，沿用 v0.1）

最近 5 次导出/导入记录；可导出不含隐私的诊断 JSON。

---

## 4. 交互原型与非功能需求（NFR-1 ~ NFR-6.6）

### 交互原型（文本线框）

```
侧边栏 [⇄ 迁移] ──▶ ┌──────────────────────────────────────────────────┐
                    │ 对话与工作区迁移                                  │
                    │ 平台: Windows 11 · DSH_HOME: C:\Users\x\.dsh      │
                    │  [导出]  [导入]                                   │
                    ├──────────────────────────────────────────────────┤
                    │ ▾ [✓] 新建文件夹        F:\…\新建文件夹  3 个对话  │
                    │      [✓] DSH 对话与工作区打包迁移插件              │
                    │      [✓] 另一个对话                                │
                    │      [ ] 第三个对话                                │
                    │ ▸ [ ] unname            F:\…\unname      5 个对话  │
                    │ ▸ [ ] 未归入工作区（2 个对话）                     │
                    ├──────────────────────────────────────────────────┤
                    │ [✓] 同时打包项目文件  约 840 MB                    │
                    │ 已选 1 个工作区 · 3 个对话 · 含项目文件约 840 MB    │
                    │ （默认含对话附件）                                 │
                    │ [ 开始打包 ]   [高级选项]                          │
                    └──────────────────────────────────────────────────┘

导出：顶部「按对话与工作区选择（默认）」/「仅空工作区或项目文件」→ 勾工作区（默认全选未归档对话）
      → 取消个别对话 → 首次勾选工作区自动打开「同时打包项目文件」（手动切换后尊重用户选择）→ 开始
      勾工作区 → 行内「只带文件」= 仅工作区
      只勾对话 → 仅对话
底部摘要三态：含项目文件 →「已选 M 个工作区 · N 个对话 · 含项目文件约 X MB（默认含对话附件）」；
      不含文件且 M>0 →「已选 N 个对话（保留 M 个工作区归组，不含项目代码文件）」；
      未分组（M=0）→「已选 N 个未分组对话（默认含对话附件）」
导入：拖入包或改目标目录 → 250 ms 防抖自动只读预览（可手动刷新）→ 一行摘要（含 N 个对话、M 个工作区、来源平台）→ 开始导入
      覆盖模式必须先拿到当前 (packPath, targetRoot) 的有效预览，冲突数 > 0 时强制二次确认
      落点 / 冲突 / 转换默认自动，异常时才出现「查看 / 更改」
```

文案基调：动词开头、短句、不用术语；“工作区”可补一句“就是你的项目文件夹”。

### NFR-1 易用性（v0.3 补充）

不需要命令行、不需要看懂路径；每页一个主按钮；危险操作二次确认；全中文（附英文 locale）；首次使用 3 行引导。

#### NFR-1.5 最小参数暴露（v0.3 新增，可验收）

- 主流程只允许两类可见控制：**选什么**、**是否包含项目文件**（导入侧为“是否解压项目文件”）。
- 以下参数默认隐藏，只在“高级”折叠或异常时出现：路径映射、排除规则、压缩级别、冲突策略、平台转换策略、机器名、校验和、并发数。
- 任何新增可见参数必须证明其影响 95% 以上的使用场景；否则必须提供推荐默认值并隐藏。
- **验收方式**：找一位没读过文档的人，从“导出”到“在另一台机器导入”全程不应展开“高级选项”。
- v2.0 补充：置顶/归档的采集与恢复、未分组落点、同 OS 跨机本地化、CLI 闭包对齐均为默认行为，不新增主界面参数；“显示已归档”仍为次要开关（FR-2/FR-4）。

### NFR-2 性能（沿用 v0.1，跨平台不降级）

| 操作 | 数据量 | 目标 |
|---|---|---|
| 导出（仅对话） | 50 会话 / 200 MB | ≤ 10 s |
| 导出（对话+工作区） | 500 MB | ≤ 60 s |
| 导出（对话+工作区） | 2 GB | ≤ 4 min |
| 导入 | 同量级 | 不超过导出耗时的 150% |
| 跨平台预检 | 10 万文件 | ≤ 5 s（纯元数据，不读内容） |
| 首屏 | 100 工作区 / 500 会话 | ≤ 1 s |

- 流式读写，内存峰值 ≤ 300 MB 且与工作区大小基本无关；Host 主线程不做长同步计算。
- v2.0：单趟重绑定管道（FR-14）不得使上述指标回退；组织状态/谱系/附件的额外闭包读取不得破坏首屏 ≤ 1 s 与预览仅读中央目录（NFR-6.5）。

### NFR-3 进度可视化（v1.9 修订，ADR-0021）

- 超过 2 秒的操作必须有进度与阶段文字，并可不阻塞地取消。
- 实现为 Host 任务注册表 + Client 500 ms 轮询（`task.poll`）；这是对旧「流式推送」契约的务实替代：
  DSH 的 `connection.fetch.register` 只承诺普通请求/响应，流式响应属未验证行为（跨版本风险）。
- 进度帧字段固定（`taskId/stage/status/done/total/bytesDone/bytesTotal/message`），与 `src/core/progress.js` 一致。

### NFR-4 安全与隐私（沿用 v0.1 + 跨平台补充）

- 绝不打包：`.credentials.yaml`、任何 key/token、`cache`、`llm-deepseek`、`profiles/*/node_modules`、`dsh-runtimes`、`electron`。
- 导入拒绝路径穿越与绝对路径条目；解压目标必须在用户选定目录内；导出不解引用越界符号链接（v1.8）。
- 覆盖前备份；不自动删除。
- **跨平台补充**：包内不记录凭据类路径；机器名可关闭；转换报告不包含文件内容。
- v2.0（ADR-0025）：源机运行态/外部资产（`~/.agents`、`profiles/*` 插件本体、`.credentials.yaml`、`schedule.json`、活跃写锁等）按 `BOUNDARY_EXCLUDE` 不迁移；历史文本中的源机路径不改写不等于允许将其写入任何结构化目标运行态字段——导入后所有结构化绑定字段不得残留源机路径（§7 完备性约束②，动态扫描验收）；`_ungrouped` 只创建在用户选定目标目录内。

### NFR-5 兼容性（v0.2 重写）

- **平台矩阵**：见 §2.3；不支持的组合（如无本地 DSH_HOME）明确拒绝。
- **DSH 版本**：manifest 记录 DSH 版本 + 会话格式版本；目标版本过旧时拒绝并提示“请升级 DSH”，不静默降级。
- **会话格式**：v4 写入；读取历史包时若目标支持迁移链则可用，否则提示。
- **路径**：所有包内路径用 `/` 分隔；导入时按目标平台重建；manifest 保留原始路径字符串用于显示。
- **文件**：保留 POSIX 权限位与 mtime（格式支持时）；`POSIX → POSIX` 按包内 `mode & 0o777` 保真（剥离特权位，不推断 Shebang）；`win32 / 未知源 → POSIX` 的带 exec 位文件强制归一化为 `0755`（绝不 `0777`），无 exec 位而首行含合法 `#!` Shebang 的文本脚本自动赋 `0755` 并记入转换报告，普通文件保持目标机 `0o666 & ~umask`（默认 `0644`）；覆盖只读文件（如 `.git/objects`）或合并进收紧目录（`0500`/`0555`）前自动临时解锁写权限并在写后恢复目标权限；Windows 目标忽略 POSIX 权限并聚合记录 `modes.ignoredOnWin32` 汇总计数（v2.1，ADR-0026；G-6）。
- **Node/Electron**：zstd 使用运行时内置能力，启动时做特性检测；缺失时降级为“不压缩 + 提示”。
- **v2.0/v2.1 包/接口兼容**：包格式字段只增（`pinned` / `archived` / `parentSessionId` / `origin` 为 `sessions[]` 可选字段），`schemaVersion` 保持 2；新旧包双向兼容；既有 CLI 命令/参数、`/api/mover/exec` 既有 action、`E_*` / `PACK_INVALID` 错误码与 `EXPORT_STAGES` / `IMPORT_STAGES` 进度阶段名只增不删不改义；零外部运行时依赖（仅 Node.js `^24.22.3 || >=26.13.1` 内置 API）。

### NFR-6 可靠性（沿用 v0.1）

临时文件 + 原子替换；导入幂等（四步判据 + 已登记复用）；离线单文件；中断可重试（重试时残留暂存目录被清理，不产生重复 id）。

### NFR-6.5 解析与内存上限（v1.8）

- 清单预览只读 zip 中央目录，不解压条目内容（`listZip`）。
- 单条目解压上限 1 GiB（沿用）；单包解压总量上限 4 GiB，超出返回 `E_PACK_TOO_LARGE` 并给出下一步（拆分导出/减少工作区）。

### NFR-6.6 长任务与宿主重启（v1.9）

- 长任务在 Host 进程内存中运行：DSH 重启后任务丢失，客户端提示重新发起（不假装完成）。
- 任务注册表 TTL 30 分钟；已完成任务的帧与结果在 TTL 内可重复读取（客户端重连/刷新后可恢复展示）。
- 任何被取消的任务必须处于可重试状态（规划四步判据 + 暂存清理保证幂等）。
- v2.0：置顶/归档恢复、`_ungrouped` 建目录、CLI 导出任务与 Web UI 长任务同样受上述 TTL/重试/幂等约束；失败后重试不得重复插入或清除目标端其它会话状态。

---

## 5. 迁移包格式 `.dshpack` v2 契约

### 5.1 文件与目录结构（保持不变）

单文件（zip 容器，兼容普通解压工具），内部路径统一 `/`：

```
manifest.json
README.txt
sessions/
  <session-id>/session.v4.jsonl.zstd
attachments/
  v1/objects/<xx>/<hash>
  v1/file-objects/<xx>/<hash>
  v1/files/<xx>/<hash>/<文件名>
workspaces/
  <workspace-key>/
    files/...            # 工作区主目录文件与目录骨架（目录条目以 / 结尾；工作区元数据记在 manifest.json）
    extra/<index>/files/... # 可选：DSH 0.4.0+ 多目录工作区的附加目录文件（由 extraDirectories 描述，v2.2）
```

### 5.2 `manifest.json`（v2）关键字段

```json
{
  "schemaVersion": 2,
  "createdAt": "2026-11-10T15:30:00+08:00",
  "source": {
    "platform": "win32",
    "dshVersion": "0.2.1-rc.5",
    "sessionFormat": 4,
    "dshHome": "C:\\Users\\me\\.dsh",
    "machineName": "DESKTOP-XXX"
  },
  "mode": "sessions+workspaces",
  "sessions": [
    {
      "id": "session-0cf30744-2d48-4c48-bcf8-9bc4dabb7e88",
      "title": "DSH 迁移插件",
      "cwd": "F:\\PersonalProjects\\python\\新建文件夹",
      "workspaceKey": "ws-1",
      "messageCount": 42,
      "sizeBytes": 302044,
      "path": "sessions/session-0cf30744-2d48-4c48-bcf8-9bc4dabb7e88/session.v4.jsonl.zstd",
      "sha256": "...",
      "pinned": true,
      "archived": false,
      "parentSessionId": "session-0cf30744-parent",
      "origin": "subagent"
    }
  ],
  "attachments": [{ "id": "...", "sizeBytes": 12345, "sha256": "..." }],
  "workspaces": [
    {
      "key": "ws-1",
      "title": "新建文件夹",
      "sourcePath": "F:\\PersonalProjects\\python\\新建文件夹",
      "sourcePlatform": "win32",
      "fileCount": 128,
      "sizeBytes": 45678901,
      "excluded": ["node_modules"],
      "root": "workspaces/ws-1/files",
      "extraDirectories": [
        {
          "index": 0,
          "title": "shared-lib",
          "sourcePath": "F:\\PersonalProjects\\shared-lib",
          "fileCount": 12,
          "sizeBytes": 20480,
          "root": "workspaces/ws-1/extra/0/files"
        }
      ]
    }
  ]
}
```

> 注：`manifest.workspaces[].mapping` 与 `manifest.workspaces[].extraDirectories` 为可选字段（供兼容与多目录扩展使用，`SCHEMA_VERSION = 2` 不变；不含 `extraDirectories` 的旧包与旧导入器忽略未知字段/额外路径前缀均双向兼容）。当前实现将工作区元数据直接写入 `manifest.json`，不在包内额外生成 `meta.json` / `mapping.json`。

#### 5.2.1 `manifest.sessions[]` 可选字段（v2.0 新增/明确，ADR-0025）

| 字段 | 类型 | 缺省/出现条件 | 语义与兼容 |
|---|---|---|---|
| `pinned` | `boolean`（可选） | 缺省 `false`；新导出始终写明 | 源端该会话是否在 `global.pinnedSessionIds` 中；导入端只对本次导入（含覆盖）的会话 id 按此值恢复，不碰其它已有会话 |
| `archived` | `boolean`（可选） | 缺省 `false`；新导出始终写明 | 源端该会话是否在 `global.archivedSessionIds` 中；导入端恢复语义同上；归档会话仍可被显式勾选导出 |
| `parentSessionId` | `string`（可选） | 仅带谱系的会话出现；普通根会话省略 | 源端父会话 id；导入端按包内/目标 id 映射重建 `header.parentSession` 与子/`side` 归属（B-2） |
| `origin` | `'subagent'`、`'side'`、`'rewind'`（可选枚举） | 仅出现对应谱系时；普通会话省略 | 谱系类型（与 Header `origin` 同义）；用于连带、UI 分组与 `rewind` 旧父不复活判断；值非法按 manifest 校验失败处理 |

**双向兼容契约（`SCHEMA_VERSION = 2` 不升级）**：

1. **旧包 → 新导入器**：历史 0.2.x/0.3.x/0.4.x 包缺少 `pinned`/`archived` 时按 `false` 处理；缺少 `parentSessionId`/`origin` 时仍按 Header 的 `parentSession`/`origin` 与 `id` 恢复谱系与既有行为；不得拒绝导入。
2. **新包 → 旧导入器**：`schemaVersion` 仍为 2，且仅新增 `sessions[]` 的可选叶子字段；`manifest.js` 的未知字段前向兼容能力必须容忍它们，旧导入器照常导入会话/工作区（旧导入器不恢复置顶/归档，属其版本能力边界）；不得因新增字段报错。
3. **类型保护**：已知可选字段若存在但类型/枚举值错误，校验应拒绝并给出中文原因，不猜测/不强制转换；未知的额外字段一律容忍（前向兼容）。
4. **读写纪律**：新导出默认写入 `pinned`/`archived`（至少为 `false`）；`parentSessionId`/`origin` 有则写无则省；导入器以“字段存在且有效 → 取值；缺省 → 默认”为唯一口径。

### 5.3 会话日志、路径与落盘约束（保留 v1.10 §1.2–1.4 / §9 的有效口径）

- **会话格式**：当前写入器版本 **v4**（`SESSION_FORMAT_VERSION`）；历史 v0–v3 可通过相邻迁移链读取。物理编码默认 **Zstandard 多帧**（一帧 header，之后每批事件一帧），也支持 `compression: 'none'` 的纯 JSONL。目标支持版本**高于**自身支持时，读取方明确拒绝（“请升级 harness”），不静默损坏。
- **generation 纪律**：已提交的 generation 绝不重命名、替换或删除；写入只能发布新的 generation 路径。导入冲突按 FR-10 的跳过/覆盖与备份事务处理，覆盖为 ADR-0019 原子单元。
- **目录键**：
  - `encodeSegment(raw)`：只保留 `[A-Za-z0-9._-]`，其余按 JS UTF-16 code unit 转 `~XXXX`（大写 4 位），`~` 本身也转义；`.`→`~002E`、`..`→`~002E~002E`。
  - `projectKey(cwd)`：把 `/`、`\`、`:` 统一折叠为 `-`（连续合并），其余非法字符 `~XXXX`，去掉前导 `-`，截断 251，外层包 `--…--`；无 cwd 用 `_no-cwd`。同一路径的 Windows/POSIX 写法因分隔符折叠落到同一目录键；键基于原始字符串，不做 realpath、不改大小写。v2.0 重绑定时必须按**目标 cwd** 重新计算（R-2）。
- **Header 与投影校验**：`packages/core/session` 的 header 校验使用 `node:path` 的 `isAbsolute`；Linux/macOS 上 `isAbsolute('C:\\x') === false`，带 Windows cwd 的会话会被判非法无法打开；反向（POSIX→Windows）虽通过绝对性检查但指向不存在路径与工作区归属失败。`@deepseek-ai/dsh-working-directory` 的投影把最近一次工作目录事件（`working-directory/change` 或 `workspace-root/change`）的 `data.cwd` 作为运行时状态并用同一个 `isAbsolute` 校验——结构化路径残留/未映射会导致「历史加载失败 … Invalid input」或指向不存在源机主机。因此 EQ-3 的重绑定与 host 剥离是打开/续写的必要条件。
- **工作区路径校验**：`fullyQualifiedWorkspacePath` 在 win32 要求盘符绝对路径（拒绝 `\`、`/` 根、`C:work`），POSIX 要求 `posix.isAbsolute`；`realpathNormalize` 要求路径**已存在**并经 `realpath` 规范化；唯一性 = 规范化字符串相等（符号链接会碰撞）；工作区记录的 `path` 必须为目标平台合法已存在绝对目录。
- **归属规则**：工作区是“目录 + 标题”的持久记录；会话按目录归组——会话 `cwd` 解析到工作区目录才落到该工作区（workspace 会话在目标端出现在侧边栏须同时满足 header cwd 是真实存在目录且该目录已登记为工作区）。v2.0 的未分组例外：无 `workspaceKey` 的会话落 `<目标目录>/_ungrouped`、**不登记**，仅在独立“未归入工作区”视图展示，不被任何工作区吞并。
- **附件库**：`<DSH_HOME>/attachments/v1` 内容寻址、同内容只存一份、永不被自动删除；官方定位为“本机对象”，不提供跨机同步，故迁移工具自己按引用复制（B-3/FR-13）。
- **`DSH_HOME` 解析**：`$DSH_HOME` 非空则用之，否则 `~/.dsh`，支持 `~` 展开；所有平台默认 `~/.dsh`，但可被环境变量、容器部署、Python SDK `dshHome` 覆盖任意路径。会话持久化 `root` 是配置项（必填），不假设一定在 `DSH_HOME` 下；必须从 `sessionPersistence.list()` 快照的 `location.path` 取真实绝对路径（无 `location.path` 的 SQLite 条目按 E-3 边界处理）。
- **风险缓解口径**：header 改写后解回校验 header 与行数，失败回滚且原文件不动；zstd 帧扫描须覆盖多帧/尾帧/RLE/checksum 并与官方实现对照（单测）；活跃会话写锁要检测并提示先结束，导出只读；远程/虚拟文件系统检测并警告，不支持则拒绝；权限位/符号链接差异走显式策略 + 报告；大工作区默认排除再生目录 + 预估 + 可取消；目标 DSH 版本过旧按 manifest 版本校验提前拒绝。

---

## 6. 验收标准（可测试）

> 验收以“目标机原生等价性”为北极星，按 EQ-1~EQ-5 与性能/安全/可靠性分组。所有跨平台/跨机 E2E 必须在**一次性 `DSH_HOME`**（`%TEMP%` 或 `/tmp`）中运行，禁止使用真实 `~/.dsh`；每组验收需保留可复查证据（命令、JSON 断言、headless 投影输出、转换报告或截图）。
> **§8 的 G-1~G-6 是 0.4.0 已知未满足项**：本清单是 v2.1 规格的验收目标，未销账前相应条目标注「当前 0.4.0 未通过（G-*）」，不得伪造通过。

### 6.1 EQ-1 视图与组织等价

1. **入口与基础可用**：侧边栏入口 2 秒内打开页面；明暗主题正常；中英文案完整；顶部显示当前平台、`DSH_HOME`、DSH 版本。
2. **选择模型**：勾一个工作区默认全选其未归档对话；取消部分对话后仍可导出；「只带文件」只导出项目；只勾对话可导出且导入后正确归组；未归入工作区的对话可选；「显示已归档」可展开并显式勾选归档对话。
3. **工作区与对话视图**：导出含工作区、主对话、`side`/`subagent` 谱系与 `rewind` 场景的包，导入后目标侧边栏出现同名工作区及全部所选对话；标题、目录归属、顺序与源预期一致；`side` 留在侧栏分组，`subagent` 保留父归属；`rewind` 的旧父默认未出现在目标、未复活。
4. **未分组独立保留（v2.0 增补）**：只含无 `workspaceKey` 会话的包（覆盖跨平台，如 Windows→Linux、Linux→Windows，及同平台）导入后：`<目标目录>/_ungrouped` 真实存在且为目录；会话 `header.cwd` 等于该规范绝对路径并通过目标平台 `isAbsolute`；`workspaceRegistry` 中**不存在** `_ungrouped` 的登记；目标 UI/列表显示在「未归入工作区」虚拟分组；随后再登记另一真实工作区（含路径位于 `<目标目录>` 下），该会话不被吞并、仍留在未分组视图。
5. **置顶/归档恢复（v2.0 增补）**：fixture 中至少一个置顶、一个归档、一个普通会话；导入后在目标 `storages/workspace.json` 的 `global.pinnedSessionIds` / `global.archivedSessionIds` 中，导入会话的成员关系与 manifest 的 `pinned`/`archived` 完全一致（缺省 `false` 不在集合）；目标预置的其它会话原有置顶/归档状态与集合成员逐项未变。旧包（无两个字段）导入按 `false` 处理；覆盖已有会话只应用该会话的 manifest 值，其它目标会话不变。
6. **重复导入幂等**：同 id 会话重复导入默认跳过、不产生重复；`skip` 不改变既有会话的组织状态；`overwrite` 后仍只有一份且状态按本次 manifest 应用。

### 6.2 EQ-2 历史检视与交付物可达等价

1. **历史可检视**：导入后打开会话，消息流（user/assistant/system/developer）、`assistant/attempt` 推理记录、`tool/call`/`tool/result` 与 PTC 工具调用卡片可正常检视，消息数/标题与源端一致；`compaction/*`、`image/offload` 等历史记录不造成报错。
2. **附件可达**：包内事件引用的每个 `attachment.attachmentId`（`sha256:*`，含消息、工具结果、PTC 子调用、压缩/图片卸载等）在目标附件库可解析到唯一内容且字节哈希一致；内容寻址相同内容只留一份；未引用对象不打包；缺失附件在结果中单独报告且不阻断其他历史可读。
3. **交付物可点击**：含 `deliverables/presented` 的会话导入后，`data.files[].path` 为工作区相对 POSIX 路径，按目标工作区根解析得到真实存在、可打开的文件；源的 Windows 反斜杠绝对路径不再出现在该结构化字段。

### 6.3 EQ-3 无缝续写与执行环境等价

1. **跨平台结构化重绑定**：Windows 包 → POSIX 规则校验（一次性环境）：会话 `header.cwd` 已改写且目标 `isAbsolute` 通过并指向真实目标目录；`working-directory/change`（兼容 0.2.x）与 `workspace-root/change` 的 `data.cwd` 均已按映射改写；`workspace-root/change.data.host` 已剥离；目标 `working-directory/change` 与 `workspace-root/change` 事件的投影不再失败；`deliverables`/`tool.meta.cwd` 按 §1.2 R-6/R-7 改写，历史正文不改。反向 POSIX→Windows 同样验证。
2. **同平台跨机 LOCALIZE_ENV（v2.0 增补，G-1）**：Windows 台式机（一次性 `DSH_HOME` A）导出含 `permission/preset='auto'` + `sandbox/mode='danger-full-access'` + `approval/policy='never'` + 非空 `workspace-root/change.data.host` 的会话；在 Windows 笔记本/另一 Windows 实例（`DSH_HOME` B，不同目标目录）导入后：`data.host` 已剥离；三个事件值分别为 `workspace-write` / `workspace-write` / `ask`（归一化为 `permission/preset='workspace-write'`、`sandbox/mode='workspace-write'`、`approval/policy='ask'`）；不能再因 `source.platform === targetPlatform` 跳过本地化。跨平台路径同样满足；非 `auto` 的显式权限预设保持不变；`repair` 对已导入会话同样把同 OS 的 `auto` 归一化。
3. **可激活与续写**：在一次性目标 `DSH_HOME` 中，普通会话与 `side` 会话经真实 DSH 宿主加载后激活检查返回 `formatStatus: "current"`、`hasProjections: true`、`agentAvailable: true`，且 `workingDirectory` 投影值等于映射后的目标工作目录（`header.cwd` 对应目录）；可继续发送消息并产生新的持久化事件，UI/API 不出现「历史加载失败」/「Session unavailable」。未分组会话在 `<目标目录>/_ungrouped` 上同样可打开、可激活续写。
4. **历史不回写**：上述改写不改变历史消息自然语言、工具 `arguments`、`tool/result.message`/stdout/stderr 与推理文本中的源机路径文字（VERBATIM/E-1），也不改写与被迁移工作无关的其它会话。
5. **静态字段无残留（与 §7 约束②联动）**：对导入后的结构化字段（header、目录键、工作区登记、两类工作目录事件、`deliverables`、`tool.meta.cwd`、`data.host`）扫描，不得存在仍指向源机路径/源机 host 的绑定。

### 6.4 EQ-4 工作区文件系统等价

1. **文件、目录与 `.git`**：工作区普通文件内容与结构还原；空目录保留并可在清单显示；`.git` 按 FR-4 默认保留；空工作区也登记并还原文件，结果标注「暂无对话」。
2. **跨平台预检**：含 Windows 非法文件名的包 → 预检报告并自动安全重命名（每段净化）；POSIX 大小写冲突包 → 冲突被检测并按目录分组重命名 ` (n)`；长路径（>240）跳过并记 `path-too-long`；越界符号链接导出侧记 `symlink-outside` 不打包；每条转换都在转换报告/`conversions` 中逐项列出，**零静默丢弃**。
3. **POSIX 权限位与特权位（v2.1，ADR-0026）**：POSIX→POSIX 导入按包内文件 `mode & 0o777` 恢复，剥离 setuid/setgid/sticky，失败仅警告不阻断，且不做 Shebang 推断；`win32 / 未知源 → POSIX` 的带 exec 位文件强制归一化为 `0755`（杜绝 `0777` 全局可写），原无 exec 位而首行含合法 `#!` Shebang 的文本脚本自动赋 `0755` 并在转换报告记 `kind: 'inferred-shebang-exec'`（`modes.inferredExec++`），普通无 exec 位文件保持目标机默认 `0644`；目录 mode 两阶段恢复（先可写 → 写完文件 → 深→浅 chmod），同样剥离特权位、失败仅 warning；覆盖已存在只读文件（如 `.git/objects/**` `0444`）或合并进收紧目录（`0500`/`0555`）前自动临时解锁（文件 `0600`，Windows `0666` 清只读属性；目录补 owner `rwx` 并压入深→浅恢复队列），写完再施加矩阵规定的最终 mode；`* → win32` 忽略 POSIX 权限并聚合记录 `modes.ignoredOnWin32++`，在转换报告/结果输出一行汇总（写入报告）；特权位剥离额外计入 `modes.strippedSpecialBits`。
4. **确定性**：同一输入、同一目标平台重复运行得到相同转换结果与清单；转换报告覆盖每一个被重命名/跳过/解引用/忽略的条目且不含文件内容。

### 6.5 EQ-5 双入口采集等价（CLI & Web UI Parity，v2.0 增补，G-4）

1. **CLI 默认闭包**：在无 GUI 的一次性 `DSH_HOME` 上运行独立 CLI `dsh-pack-and-go export`（既有调用方式），生成包应默认包含：由 `<DSH_HOME>/storages/workspace.json` 关联的工作区元数据/归属；所选会话的 `pinned`/`archived` 标记（至少为 `false`）；`side`/`subagent` 谱系与会话（按既有 fork 连带规则）；全部被引用附件。未传 `--include-files` 时不自动附带工作区文件（保持既有语义）。
2. **可选携带工作区文件**：以 `--include-files`（或 ADR 拍板的等价选项）导出时，包内 `workspaces/<key>/files/...` 与 manifest `workspaces` 元数据完整，按 FR-9 转换；桌面端导入后还原文件且 EQ-4 判据通过。
3. **桌面端复现**：独立 CLI 导出的包在 Windows/macOS/Linux 桌面端（一次性 `DSH_HOME`）导入成功后，逐项复现工作区、主/子/`side` 谱系、置顶/归档、附件，以及普通会话与 `side` 会话的可打开续写（`agentAvailable: true`）；与同一选择范围 Web UI 导出的包做语义闭包对比，差异仅为不影响语义的元数据/压缩，无缺项。
4. **兼容性**：既有 CLI 命令 `export` / `import` / `repair` 与参数、默认值、退出码含义、错误码保持只增不删不改义；既有 `--help` 调用方不因新参数破坏；新包旧宿主/旧导入器可读（§5 双向兼容）；`import` 消费 CLI 包与 Web UI 包走同一核心并满足本清单全部条目。

### 6.6 性能、进度与易用性

1. **NFR-2 指标**：导出（仅对话）50 会话 / 200 MB ≤ 10 s；导出（对话+工作区）500 MB ≤ 60 s、2 GB ≤ 4 min；导入同量级不超过导出耗时 150%；跨平台预检 10 万文件 ≤ 5 s（纯元数据不读内容）；首屏 100 工作区 / 500 会话 ≤ 1 s。大工作区导出内存峰值 ≤ 300 MB 且与工作区大小基本无关。
2. **进度与取消**：500 MB 工作区导出进度完整（首帧 ≤300 ms、刷新 ≤500 ms），可取消；取消后清理临时文件/暂存、不产生半成品且可直接重试；导入阶段同样有进度与已用时间。
3. **预览只读中央目录**：清单预览不因解析全部条目内容而破坏首屏/预检性能；解压单条目 ≤1 GiB、单包总量 ≤4 GiB，超限返回 `E_PACK_TOO_LARGE` 并给出拆分/减少工作区指引。

### 6.7 安全、隐私、可靠性与兼容

1. **包内容禁区**：检查脚本断言包内不含 `.credentials.yaml`、任何 key/token、`cache`、`llm-deepseek`、`profiles/*/node_modules`、`dsh-runtimes`、`electron`、`~/.agents`、`profiles/*` 插件本体等 `BOUNDARY_EXCLUDE` 资产；机器名可关闭（`--no-machine-name`/高级选项）；转换报告不含文件内容；诊断 JSON 不含隐私。
2. **路径安全**：含 `../`、绝对路径、驱动器路径条目的恶意包被拒绝；解压目标始终在用户选定目录内；导出不解引用越界符号链接；`_ungrouped` 也只创建在目标目录内。
3. **完整性与错误恢复**：截断/篡改包在导入前被拒绝并给中文原因与下一步；每条错误含中文原因+影响+下一步；版本过旧/过新、磁盘不足、目录不可写、文件名冲突无法解决等有明确提示；绝不静默吞错。
4. **原子性与备份**：覆盖前自动备份到 `<DSH_HOME>/dsh-pack-and-go-backup/<时间戳>/`（工作区文件覆盖同样备份，失败则拒绝覆盖）；写入用暂存目录 + 目录级 rename 原子提交，中途失败回滚已覆盖文件、删除暂存、不留半成品；不自动删除现有文件。
5. **边界与拒绝**：SQLite 托管会话导出列表置灰/标注、全选报错、混选默认跳过并提示、`--strict` 拒绝；导入 `inspect` 标记 `sqlite-storage`，`skip` 不写孤儿 JSONL，`overwrite` 写盘前 `PACK_INVALID` 拒绝；新会话仍写 JSONL 由目标宿主懒迁移。被排除的源机运行态/敏感资产/外部资产不迁移。
6. **长任务**：Host 重启后长任务丢失时提示重新发起；任务注册表 TTL 30 分钟，已完成结果 TTL 内可重复读取；取消/失败任务可重试且幂等（不重复 id、不清除其它会话状态）。
7. **持续完备性门禁（§7）**：发布/CI 应执行三项完备性约束——静态全集差集为空、动态源路径残留扫描为零（E-1 历史文本除外）、动态 `DSH_HOME` 落盘文件差集全部在打包范围或显式排除边界内；任一不满足必须有 ADR/规格更新或修复证据，不得静默放行。

---

## 7. 宿主演进下的规格自更新协议（Specification Self-Evolution Protocol）

> 本协议是 ADR-0025 轨道 B（上下文等价随宿主受控迭代）的操作原则。**本节只定义 What（完备性约束原则、触发信号、闭环与角色），不写具体检出命令、脚本、探针步骤或文件格式实现细节**；这些 How 的唯一归属是 `docs/UPSTREAM-COMPAT.md`（下一阶段重构，届时由该文档承载 D0–D5 类检出、差集比对脚本与一次性 `DSH_HOME` 黑盒探针的操作流），SPEC 不复制命令。

### 7.1 人机职责边界

- **维护者/需求方**：只把关**用户可感知等价目标**（EQ-1~EQ-5）与显式声明的边界（§1.2 的 `BOUNDARY_EXCLUDE`）；审阅 ADR 中的取舍与等价影响，批准 SPEC 升版。维护者**不承担**审查 DSH 源码完备性、逐字段枚举宿主内部符号或复核探针实现细节的责任。
- **AI / 维护工具链**：负责从宿主最新实现与运行时探针中导出完整载体集合、与 §1.2 比对、提出并验证五类策略归类、生成差项证据与 Gap/ADR 草案，并保证三项完备性约束有可重复证据。
- **规格文本**：`SPEC.md` 只写需求、判据与原则（What）；`DESIGN.md` 写设计与机制选择；`UPSTREAM-COMPAT.md` 写上游检出/探针/差集脚本 How；`DECISIONS.md` 记录取舍；代码与测试实现/验证规格。任何层不得越位替代另一层。

### 7.2 三项完备性约束原则（What）

1. **静态全集差集为空**：针对规格认定的最新 DSH 宿主基线，宿主全部**持久化存储域（storageDomain/后端）**、`SessionHeader` 的全部字段与枚举取值、`KNOWN_SESSION_EVENT_TYPES` 的**全量事件类型**，以及规格已纳入的顶层资产与 `DSH_HOME` 数据域，必须**逐一**在 §1.2 总表中显式归入五类策略之一（附带规则/是否进包）。未归类的差集必须为空；不得用“默认忽略/其他”掩盖未声明的载体。宿主新增 `origin` 等枚举值、事件内新字段同样按此约束（若改变处置策略，见 §7.3 信号）。
2. **动态源路径残留扫描**：导入后的目标结构化字段中，不得残留仍作为运行绑定使用的源机路径/源机 host/源机权限预设：至少覆盖 Header `cwd`、磁盘 `--projectKey(cwd)--` 目录键、工作区登记 `path`、两类工作目录事件的 `data.cwd`、`workspace-root/change.data.host`、`deliverables/presented.data.files[].path`、`tool/call`/`tool/result`（及 `tool/ptc-dispatch`）`data.meta.cwd`。历史自然语言与工具 stdout/stderr 文本按 E-1 保留，不属“结构化残留”；目标路径与源路径字符串碰巧相同但语义上已绑定到目标，不以字符串相同误判。
3. **动态 `DSH_HOME` 落盘文件差集**：在一次性隔离 `DSH_HOME` 中运行真实宿主产生的**用户数据文件**，必须全部落在迁移打包范围或 §1.2 的显式 `BOUNDARY_EXCLUDE` 边界内；差集为空。宿主新写入但未归类的文件类型不得静默漏掉，必须决定纳入闭包或写明排除理由（如派生缓存）。检查不得读写用户真实 `~/.dsh`。

### 7.3 四类触发规格迭代的宿主信号

| 信号 | 例子/判据 | 至少需要复核 |
|---|---|---|
| ① 新增持久化域或后端 | 新 `storageDomain`、新 `sessions` 存储（SQLite/其它）、附件新布局 | §1.2.2/§1.2.5 归类、`BUNDLE_CLOSURE`/`BOUNDARY_EXCLUDE` 决定、包格式 |
| ② Header 新增字段或枚举 | `SessionHeader` 新键、`origin` 新取值、版本号升级 | §1.2.3、R-1/V-5/B-2、§5 manifest 可选字段与兼容 |
| ③ `KNOWN_SESSION_EVENT_TYPES` 新增事件，或既有事件携带路径/主机/权限/附件/会话 ID 字段 | 新 `workspace-root` 类事件、新 `data.host`/`data.cwd`/`permission`/`attachmentId`/`parentSession` 字段 | §1.2.4 逐事件归类、重绑定/本地化/闭包规则、EQ-1~EQ-5 |
| ④ 宿主恢复/投影新增校验 | 新 `isAbsolute`/路径归属/权限/profile/激活检查、加载失败条件 | EQ-3 `formatStatus`/`hasProjections`/`agentAvailable`/`workingDirectory` 投影、验收探针、Gap 与实现 |

### 7.4 五步自更新闭环（顺序不可跳过）

1. **信号检出**：由宿主升级巡检/维护工具链产出宿主信号与差集事实（具体检出步骤与脚本见 `docs/UPSTREAM-COMPAT.md`）。
2. **归类入 §1.2 五类策略**：对每个新增/变更载体逐项指定 `REMAP_PATH` / `LOCALIZE_ENV` / `BUNDLE_CLOSURE` / `VERBATIM` / `BOUNDARY_EXCLUDE` 及理由；无法归类或要新边界 → 视为需求变更，先停下来决策。
3. **`DECISIONS.md` 追加 ADR**：按只追加纪律写背景（含宿主版本与证据）、决定、选项与取舍、后果、关联；顶部速查索引同步；不得改写历史 ADR。
4. **更新 `SPEC.md` 升版**：先更新受影响 FR/NFR/§1.2 表/验收/范围与边界，再升规格版本（标题与状态指针同步，版本号防漂移检查通过）；`schemaVersion` 与兼容契约无 ADR 不得变更。
5. **驱动下游同步**：以新 SPEC 驱动 `DESIGN.md`、`src`、`TEST-CASES.md`、CI 夹具/回归与 `docs/UPSTREAM-COMPAT.md` 的检测项同步；把仍不满足的项登记入 §8 Gap Matrix 并作为后续设计/代码阶段销账门槛。未完成第 1–4 步前不得先改实现“试探性适配”。

### 7.5 证据与升版纪律

- 每次规格迭代须附**可复核证据**：宿主版本/探测基线、静态全集清单或差集为空的结果、动态探针与扫描结论；证据由工具链产出，摘要登记于 ADR/兼容报告，不把密钥/用户数据写入仓库。
- 版本号是唯一契约指针：SPEC 标题、README 徽章/文档表/状态区、INDEX 状态与 `scripts/check.mjs` 门禁同步，不允许一处升版另一处滞后。
- 若宿主变更破坏既有 EQ 判据或兼容红线，按 ADR-0025 轨道 B 受控处理：先显式 ADR 声明边界/迁移方案，再升版规格；不得静默丢载体、静默降级或越过三大维护期兼容契约（`.dshpack` `SCHEMA_VERSION=2` 双向兼容、接口/错误码只增不删不改义、零外部运行时依赖）。

---

## 8. v2.1 规格与 0.4.0 现行实现待对齐差项表（Gap Matrix）

> 说明：下表记录 `dsh-pack-and-go@0.4.0` 相对 v2.1 的 6 项增量差项（`G-1` ~ `G-4` 沿用 v2.0 编号与销账门槛，`G-5` / `G-6` 由 ADR-0026 新增），并已由 Phase 3（DEVLOG 198–202）逐项以代码重构与自动化测试销账关闭：状态统一为「✅ 已销账」，各差项的实现模块、DEVLOG 编号与验收用例见末列「销账状态」。三大维护期兼容契约（`SCHEMA_VERSION=2` 双向兼容、接口/错误码只增不删不改义、零外部依赖）始终保持不变。

| 编号 | 对应 v2.1 规格 | 当前 `0.4.0` 实现差项（现状） | 违反的等价判据 / 风险 | 下一阶段销账门槛（可验证） | 销账状态（实现 / DEVLOG / 验收） |
|---|---|---|---|---|---|
| **G-1** | §1.1 EQ-3、§1.2 L-1~L-4、FR-8（v2.0 本地化）、FR-14 | `LOCALIZE_ENV` 仍绑定 `source.platform !== targetPlatform`（是否本地化的判断仍以跨平台为条件）；同平台跨机器/跨实例导入尚未自动归一化 `auto` 权限预设（`permission/preset` + 伴随 `sandbox/mode` + `approval/policy` 三件套），`workspace-root/change.data.host` 亦未按“跨客户端/重定位”统一剥离 | EQ-3 无缝续写与执行环境等价：同 OS 跨机（Windows 台式机 → Windows 笔记本）目标端仍可能继承源机 `auto`/高权限/远端 host 绑定，导致恢复会话失败或执行语义不等价 | 不再只用平台不等作开关；跨客户端/重定位导入（含同机跨 `DSH_HOME`、跨安装形态、换目录）统一剥离 `data.host` 并把 `auto` 三件套归一化为 `workspace-write`/`ask`；跨平台与同平台跨机两种夹具均通过（用一次性的两个 `DSH_HOME` 验证，同平台 fixture 断言三事件值与投影）；`repair` 同一口径；单测 + 真实宿主 boot/投影回归 | ✅ 已销账 · 实现：`src/core/session-rewrite.js`（`rebindSessionBuffer` 单趟重绑定管道）、`src/core/import-pack.js`（统一 `LOCALIZE_ENV` 无平台门控 + 旧格式保护）、`src/cli/index.js` `repair`、`scripts/ci/cross-pack-fixture.mjs` / `scripts/ci/run-host-boot.mjs`（固定 `auto` 夹具、零豁免运行时审计） · DEVLOG 198 · 验收：I-40、I-25、P-09、P-10、R-03 |
| **G-2** | §1.1 EQ-3、§1.2 R-1、FR-8（未分组落点）、§6.1/§6.3 | 无 `workspaceKey` 的未分组会话在导入端尚未重绑定至 `<目标目录>/_ungrouped`；仍保留源 cwd（旧 FR-8 口径） | EQ-3 / EQ-1：跨平台时源 cwd 不满足目标 `isAbsolute` 或不存在，未分组会话打不开/无法续写；若登记为工作区又会失去独立未分组视图 | 导入时对无 `workspaceKey` 会话统一重绑定到 `<目标目录>/_ungrouped`（规范绝对路径、自动创建真实目录、绝不登记 `workspaceRegistry`）；跨平台与同平台导入均可打开并满足 `formatStatus: "current"` + `hasProjections: true` + `agentAvailable: true` + `workingDirectory` 投影为该目录；`workspaceRegistry` 无该目录；再登记其它工作区后会话仍未被吞并；重试幂等且无孤儿工作区条目 | ✅ 已销账 · 实现：`src/core/plan-import.js`（`_ungrouped` 预留/映射/谱系收敛）、`src/core/import-pack.js`、`src/host/commands.js`（移除路径反查兜底、不登记 `_ungrouped`）、`src/core/workspace-state.js` · DEVLOG 200 · 验收：I-13、I-14、I-34、I-35、I-39 |
| **G-3** | §1.1 EQ-1、§1.2 B-1、FR-2/FR-3/FR-7/FR-8/FR-14、§5.2.1、§6.1 | `manifest.sessions[]` 与导出/导入链路尚未采集和恢复 `pinned` / `archived` 状态（无字段、无写出，也无目标 `storages/workspace.json` 的 `global.pinnedSessionIds`/`archivedSessionIds` 恢复） | EQ-1 视图与组织等价：导入后置顶/归档丢失；或粗暴恢复会覆盖目标其它既有会话状态 | 在 `schemaVersion=2` 不升级下，于 `manifest.sessions[]` 增可选 `pinned?: boolean`、`archived?: boolean`（缺省 `false`）；Web UI 与 CLI 导出均从原生状态/`workspace.json` 采集并写字段；导入只按 manifest 恢复本次导入（含覆盖）会话在目标全局集合的成员关系，不触碰其它会话；旧包缺省 `false` 可导入、新包旧导入器不拒绝；单测/E2E 验证源有 pin/archive、目标预置其它会话不受影响、旧包兼容 | ✅ 已销账 · 实现：`src/core/manifest.js`（已知可选字段校验）、`src/core/workspace-state.js`（`normalizeSessionOrganizationFlags` / `mergeSessionOrganizationState` / 原子 `workspace.json`）、`src/core/export-closure.js`（写出互斥归一后的 `pinned`/`archived`）、`src/host/commands.js`、`src/cli/index.js`、`src/client/client.js`（归档会话可单选、工作区全选隔离） · DEVLOG 200、201、202 · 验收：C-04、I-36、E-24、E-27 |
| **G-4** | §1.1 EQ-5、§1.2 B-2/B-3、FR-3/FR-13/FR-14、§6.5 | CLI `export` 尚未关联 `<DSH_HOME>/storages/workspace.json`；未默认连带 `side`/`subagent` 谱系与事件引用附件；未支持 `--include-files`（可选携带工作区文件）；核心会话改写层尚待收敛为**单趟重绑定管道**（多趟/分散改写路径的漂移风险） | EQ-5 双入口采集等价：CLI 包导入后缺工作区元数据/组织状态/谱系/附件，无法达到桌面 Web UI 导出包同等的可复现、可续写体验；改写管道不统一会放大 G-1/G-2 与后续宿主适配的漂移 | CLI 默认读取 `workspace.json` 的元数据与 `pinned`/`archived`，默认连带 `side`/`subagent` 谱系与全部被引用附件（B-3），提供可选 `--include-files`；既有 CLI 命令/参数/默认语义/退出码/错误码保持兼容（只增不改义）；同一实现单趟完成 Header/事件/交付物/本地化重绑定且历史 `VERBATIM` 字节保真；CLI 导出的包在桌面端一次性 `DSH_HOME` 导入后复现工作区、置顶/归档、谱系、附件与续写，并与 Web UI 同范围包做语义闭包对比；单测/E2E 回归通过 | ✅ 已销账 · 实现：`src/core/session-rewrite.js`（单趟管道 + 历史 `VERBATIM` 字节保真）、`src/core/attachments.js`（全事件附件闭包）、`src/core/export-closure.js`（Host/CLI 共用工作区元数据/组织状态/谱系 BFS/附件闭包）、`src/cli/index.js`（`--include-files` 等对齐参数与 `workspace.json` 读取容错） · DEVLOG 198、201 · 验收：I-40、C-02、C-03、E-10、E-24 |
| **G-5** | §1.1 EQ-1/EQ-5、§1.2 B-2/B-3、FR-2/FR-4/FR-5/FR-7/FR-10/FR-11/FR-14、§6.1/§6.5、ADR-0026 | ① `host/commands.js` 仅在 `includeFiles === true` 时写 `manifest.workspaces[]` 与 `session.workspaceKey`，且标题取 `basename(cwd)` 而非真实 `workspace.title`，不带项目文件导出对话即丢工作区归组；② `client.js` 的 `includeAttachments` 默认 `false`、`commands.js` 仅在 `options.attachments === true` 时采集附件，与 FR-4 默认开矛盾；③ Web UI 无 `includeFiles` 三态智能联动，顶部双入口文案与底部摘要仍为旧版；④ `preflightWorkspace` 在 zip 写完后才二次遍历磁盘（且 `exportWorkspacesOnly` 漏跑预检）；⑤ 导入端需手动点预览，`preview === null` 直接以 `overwrite` 开始导入会绕过覆盖二次确认；⑥ `plan-import.js` 只要父会话本次 `action === 'skip'` 就级联跳过所有子会话，已存在父之下的新 `side`/`subagent`/fork 被静默跳过；⑦ `planImportTargets` 未预留 `_ungrouped`，`commands.js` 仍保留无 `workspaceKey` 会话按路径反查工作区挂接的旧兜底；⑧ 预览未并列展示计划侧栏标题与物理目录；⑨ `pinned`/`archived` 未按互斥不变量仅对实际写入集合原子合并 | EQ-1/EQ-5：组织归属、附件、增量接力会话与覆盖确认缺失或被旁路；未分组会话可能被误吞并或误登记；`skip` 与无关会话的组织状态可能被改写 | Phase 3 逐项销账并测试：① `includeFiles === false` 导出仍写真实标题与源端顺序的工作区元数据（`fileCount: 0`、`sizeBytes: 0`、无 `workspaces/<key>/files/*`、`manifest.mode = 'sessions'`），导入按元数据建/复用目录归组且不覆盖已有项目文件；② Web UI/Host/CLI 统一 `attachments = true`（`options.attachments !== false`，CLI `--no-attachments`/高级显式关闭），全事件附件闭包、缺失单独报告不阻断；③ UI 三态联动（0 工作区置灰提示「所选对话未关联项目文件夹」/未手动切换首次勾选自动开并防抖估体积/手动记忆 `userTouchedIncludeFiles`）+ 双入口新文案 + 三态摘要文案 + 打开「显示已归档」可显式勾选归档会话而工作区全选仍只选未归档；④ `EXPORT_STAGES` 顺序 `scan → preflight → pack-sessions → pack-workspaces → verify → done`，单次 `scanWorkspace` 后基于内存条目预检、覆盖 `pack-sessions`/`pack-workspaces` 两模式、预检先于任何打包阶段（磁盘扫描计数断言）；⑤ 选包/改 `targetRoot` 后 250 ms 防抖自动只读 `inspect`（保留手动刷新、竞态序号丢弃过期响应），`overwrite` 发起导入时无有效 `(packPath, targetRoot)` 预览则先 `await inspect`、冲突数 `> 0` 强制二次确认（含 `preview === null` 路径单测）；⑥ `plan-import` 接力矩阵：子 `origin === 'rewind'` 放行，父 `action ∈ {'import','overwrite'}` 放行，父 `skip` 且 `existingIds.has(parentId)` 放行新子/`side`/fork 并挂接目标机既有父，仅父既不写入也不在目标机时降级 `skip`（`reason: 'missing-parent'`）并告警；⑦ `_ungrouped` 在 `planImportTargets` 的 `reserved` 预置（用户同名工作区顺延 `_ungrouped (1)`），无 `workspaceKey` 映射 `<targetRoot>/_ungrouped`、写入幂等 `mkdir`、绝不登记、无路径反查兜底，预览与结果独立列示 `未归入工作区 → <targetRoot>/_ungrouped（N 个对话，不创建侧栏工作区）`；⑧ 预览并列 `resolveWorkspaceTitle` 侧栏名（如 `proj（导入 1）`）与 `planImportTargets` 物理目录（如 `.../proj (1)`）；⑨ `pinned`/`archived` 仅对本次 `action ∈ {'import','overwrite'}` 的写入集合互斥合并（`archived` 优先并移出 `pinned`、`skip` 与无关会话绝不动），Host/CLI 共享纯 Node 合并原语，CLI 用 `<file>.tmp-<pid>-<uuid>` + `rename` 原子替换；以单元测试 + 一次性 `DSH_HOME` E2E + 真实宿主 boot 回归关闭并更新本表与 DEVLOG | ✅ 已销账 · 实现：`src/core/export-closure.js` + `src/core/preflight.js`（`preflightFromScanEntries`）、`src/core/plan-import.js`（父子增量接力四分支）、`src/core/workspace-state.js`、`src/core/import-pack.js` / `src/host/commands.js` / `src/cli/index.js`（预览标题与未分组同源增强、`fileCount=0` 不覆盖）、`src/client/client.js`（三态联动/零术语摘要/250 ms 自动预览竞态丢弃/`overwrite` 二次确认防绕过/预览并列行） · DEVLOG 198–202 · 验收：E-09、E-10、E-23、E-25、E-26、E-27、I-13、I-14、I-34、I-35、I-36、I-37、I-38、I-39 |
| **G-6** | §1.1 EQ-4/EQ-5、§1.2、FR-9、NFR-5、§6.4.3、ADR-0026 | ① `core/workspaces.js` 对 `sourcePlatform === 'win32'` 且 `(fileMode & 0o111) !== 0` 的文件执行 `chmod(target, fileMode & 0o777)`，把 Windows libuv 合成的 `0o100777` 落盘为 `0777`（world-writable）；② 未对 `win32 / 未知源 → POSIX` 的 `#!` 文本脚本推断 `0755`；③ 覆盖只读文件（如 `.git/objects/**` `0444`）或合并进收紧目录（`0500`/`0555`）缺写前临时解锁，导致 `EACCES`/`EPERM`；④ `* → win32` 忽略 POSIX 权限时没有聚合计数 `modes.ignoredOnWin32` 与一行汇总；⑤ 特权位剥离未单独计入 `modes.strippedSpecialBits` | EQ-4：跨平台文件安全（全局可写）与可恢复性（只读/收紧目录崩溃、Windows 脚本不可执行）不等价；忽略权限不可追溯 | Phase 3 逐项销账并测试：① `win32 / 未知源 → POSIX` 带 exec 位文件一律 `chmod(target, 0o755)`（断言最终 mode 非 `0777`、group/other 无写位），无 exec 位普通文件不 `chmod` 并保持 `0o666 & ~umask`（默认 `0644`）；② `hasValidShebang(buffer)` 纯内存 O(1)（`length >= 4`、首两字节 `0x23 0x21`、首行至首个 `\n` 或前 128 字节无 `0x00`、`#!` 后可选空白紧跟 `/` 及至少 1 个非空白解释器路径字符）命中则 `chmod(target, 0o755)`、`modes.applied++`、`modes.inferredExec++`、`conversions[]` 记 `kind: 'inferred-shebang-exec'`；`POSIX → POSIX` 不推断、按源 `mode & 0o777` 保真（源 `0644` 脚本保持 `0644`）；③ 覆盖 `.git/objects` 只读文件与合并进 `0500`/`0555` 目录成功：POSIX 目标对缺 owner `rwx` 的已存在祖先目录临时 `chmod(dir, (st.mode & 0o777) | 0o700)` 并压入第二阶段深→浅恢复队列（POSIX 源且包内有目录条目取包内 `mode & 0o777`，`win32`/未知源或包内无条目则保留原 `st.mode & 0o777`）；已存在只读文件在 `copyFile` 备份后先临时 `chmod(target, 0o600)`（Windows 为 `0o666` 清只读属性）再 `writeFile`，写完施加矩阵最终 `mode`；④ `* → win32` 对带 exec 位或受限权限位的条目不 `chmod`，`modes.ignoredOnWin32++` 聚合并在转换报告/结果输出一行汇总；⑤ POSIX 目标执行权限恢复时若源 `mode & 0o7000 !== 0` 额外 `modes.strippedSpecialBits++`，最终 mode 恒取 `mode & 0o777`；失败仅 warning 不阻断且进报告；以 POSIX 权限断言单测（Windows 宿主跳过 POSIX 断言并覆盖 `ignoredOnWin32`）+ 跨平台 E2E + 转换报告断言关闭并更新本表与 DEVLOG | ✅ 已销账 · 实现：`src/core/workspaces.js`（`hasValidShebang`、3×3 文件权限矩阵、只读解锁/收紧目录写前解锁与深→浅恢复、`ignoredOnWin32` 汇总、`strippedSpecialBits` 计数） · DEVLOG 199 · 验收：P-05b、P-05c、P-11、P-12、P-13、P-14、P-15、P-16 |

**销账状态**：`G-1 ~ G-6` 已在 Phase 3（DEVLOG 198–202）全部由代码重构与自动化测试销账关闭（各差项的现行实现模块与验收用例见上表「销账状态」列，对应用例在 `docs/TEST-CASES.md` 中均为 `✅ 已就绪`）。三大维护期兼容契约（`SCHEMA_VERSION = 2` 双向兼容、接口/错误码只增不删不改义、零外部运行时依赖）保持不变；0.4.0 的历史兼容行为（历史包可导入、既有 CLI/API 接口兼容）继续有效。

---

## 附录：ADR 索引指针与版本演进史（v0.2–v2.2）

### ADR 决策真源

完整 ADR 速查索引、决策背景、取舍与后果统一维护在 [docs/DECISIONS.md](DECISIONS.md)（避免双份维护漂移）；本版核心架构决策见 `ADR-0025`、`ADR-0026` 与 `ADR-0027`。

### 版本演进史（v0.2–v2.2）

> 历史演进记录（由正文顶部迁至此处，内容保留原貌）：v1.0 冻结于 2026-11-10；v1.2 由 ADR-0013/0014/0015 驱动；v1.3/v1.4 由 ADR-0016 B1/B2 驱动；v1.5/v1.6/v1.7 由 ADR-0017 系列驱动；v1.8 由 ADR-0019/0020 驱动；v1.9 由 ADR-0021/0022 驱动；v1.10 由 ADR-0024 驱动；v2.0 由 ADR-0025 驱动；v2.1 由 ADR-0026 驱动；v2.2 由 ADR-0027 驱动。

### v2.2（相对 v2.1，2026-04，ADR-0027）

- **DSH `0.4.0-rc.1` 宿主适配与多目录工作区**：① `engines.dsh` 放宽为 `>=0.2.0 <0.5.0`（适配启动期 `semver.satisfies` 硬门禁，插件版本保持 `0.4.0`）；② `workspace` 存储域升级支持 v3（`tables.workspaces` + `tables.environments`，`compatibleVersions: [2]`），主目录始终完整迁移，附加目录作为可选导出项（Web UI「高级选项 → 导出工作区附加目录」默认 `true`，CLI/命令支持 `--extra-dirs` / `--no-extra-dirs`），`.dshpack` 维持 `SCHEMA_VERSION = 2` 并新增可选 `manifest.workspaces[].extraDirectories` 与 `workspaces/<key>/extra/<index>/files/...`；③ `KNOWN_SESSION_EVENT_TYPES` 新增第 66 种事件 `environment/change`，归类 `LOCALIZE_ENV`（`L-5`），导入重绑为目标工作区 `defaultEnvironmentId`（`_ungrouped` 会话重绑为新本地 UUID，`repair` 保留原值），汇总更新为 `REMAP_PATH 6 + LOCALIZE_ENV 4 + BOUNDARY_EXCLUDE 2 + VERBATIM 54 = 66`；④ Web UI 导出页「高级选项 → 全量打包（不排除任何目录）」默认勾选（`fullMode = true`，底层 `scanWorkspace` 默认排除集契约保持不变，CLI 支持 `--full` / `--no-full`）；⑤ 跳过 JSONL `~deleting-` 删除残留目录。

### v2.1（相对 v2.0，2026-12-23，ADR-0026）

- **交互理解成本与跨平台体验（ADR-0026）**：① 导出侧工作区归组元数据与项目文件实体解耦——`includeFiles` 开关不影响 `session.workspaceKey` 与 `manifest.workspaces[]`（真实标题与源端顺序），关闭时 `fileCount: 0` / `sizeBytes: 0` 且 `manifest.mode = 'sessions'`；Web UI/Host/CLI 统一 `attachments = true`；Web UI 双入口文案修正为「按对话与工作区选择（默认）」/「仅空工作区或项目文件」，`includeFiles` 三态智能联动与底部零术语三态摘要；打开「显示已归档」可显式勾选归档会话而工作区全选仅选未归档；单次扫描 + 预检前置（覆盖两模式）。② 导入侧自动轻量预览（250 ms 防抖只读中央目录 + `manifest.json`，保留手动刷新与竞态丢弃）与 `overwrite` 二次确认防绕过；增量接力中父会话因目标机已存在且可读而被 `skip` 时放行新子/`side`/fork 并挂接（修订 ADR-0014 决策 10，`rewind` 及缺失父规则保留）；`_ungrouped` 预留 + 映射 + 幂等建目录 + 绝不登记 + 移除路径反查兜底，预览/结果独立列示；侧栏标题（导入 N）与物理目录 (n) 同屏并列；`pinned`/`archived` 仅对实际写入集合互斥原子合并（`archived` 优先）。③ 权限矩阵：`win32 / 未知源 → POSIX` 带 exec 位文件强制 `0755`（杜绝 `0777`），合法 `#!` 文本脚本推断 `0755` 并记 `inferred-shebang-exec`（`POSIX → POSIX` 不推断）；覆盖只读文件与收紧目录写前解锁并恢复；`* → win32` 聚合 `ignoredOnWin32` 汇总；特权位剥离计 `strippedSpecialBits`。
- **规格改动面**：§1.2.1 `B-2`、FR-2/FR-4/FR-7/FR-9/FR-10/FR-11/FR-14、NFR-5、§6.4.3、§8（`G-5`/`G-6` 新增，`G-1`~`G-4` 编号与销账门槛不变）与文末演进史；§1.2.2/§1.2.3/§1.2.4 三张表及 `14 域 / 9 Header / 65 事件 / 3 origin / REMAP_PATH 6 + LOCALIZE_ENV 3 + BOUNDARY_EXCLUDE 2 + VERBATIM 54 = 65` 汇总声明逐字不变；`SCHEMA_VERSION = 2` 双向兼容、接口只增不改义、零外部运行时依赖三大契约不变。

### v2.0（相对 v1.10，2026-12-22，ADR-0025）

- **规格重构与双轨生命周期**：正文重整为 §0–§8 + 附录；删除旧版 `§1 调研结论（源码草稿）` 与 `§13 实现顺序（CLI 阶段待定）`（其有效约束并入 §0/§1/§5）；明确外围产品特性冻结、目标机原生等价性随 DSH 宿主上下文结构演进经 ADR 受控迭代。新增北极星、跨安装形态与**同平台跨机器/跨实例**目标。
- **目标机原生等价性（Native-Origin Equivalence）模型**：建立 EQ-1 视图与组织等价、EQ-2 历史检视与交付物可达等价、EQ-3 无缝续写与执行环境等价、EQ-4 工作区文件系统等价、EQ-5 双入口采集等价的五条可证伪公理（§1.1）；建立以 DSH `0.3.0` 全量存储域、Header 字段与 65 种持久化事件为基线的《DSH 上下文载体与重绑定策略分类总表》（§1.2），逐项归入 `REMAP_PATH` / `LOCALIZE_ENV` / `BUNDLE_CLOSURE` / `VERBATIM` / `BOUNDARY_EXCLUDE` 五类策略。
- **四项规格补完（FR-2/3/8/14、§5.2.1）**：① `LOCALIZE_ENV` 跨客户端统一生效——跨客户端/重定位导入（含同 OS 跨机器如 Windows 台式机 → Windows 笔记本）一律剥离 `workspace-root/change.data.host` 并把 `permission/preset='auto'` 连同 `sandbox/mode='danger-full-access'`、`approval/policy='never'` 归一化为 `workspace-write`/`ask`；② 无 `workspaceKey` 未分组会话落点 `<目标目录>/_ungrouped`，自动创建真实目录但绝不登记进 `workspaceRegistry`，保留独立未分组视图；③ `manifest.sessions[]` 增可选 `pinned?: boolean`、`archived?: boolean`（缺省 `false`），并明确 `parentSessionId`/`origin`，`schemaVersion=2` 不升级，新旧包双向兼容，导入恢复且不覆盖目标端其它已有会话状态；④ CLI 导出与 Web UI 统一闭包——默认读取 `<DSH_HOME>/storages/workspace.json` 关联工作区元数据与 `pinned`/`archived`，默认连带 `side`/`subagent` 谱系与被引用附件，支持可选 `--include-files`，既有 CLI 命令/参数 100% 兼容；核心改写层目标为单趟重绑定管道。
- **新场景、验收与 Gap Matrix**：新增场景 S6（同平台跨机器接力）；§6 按 EQ-1~EQ-5 + 性能/安全/可靠性重构可测试验收；§8 如实列出 `0.4.0` 现存的 4 项增量差项 G-1~G-4（`LOCALIZE_ENV` 仍绑定跨平台判断；未分组未重绑定 `_ungrouped`；未采集/恢复 `pinned`/`archived`；CLI 未关联 `workspace.json`/未默认连带谱系附件/无 `--include-files` 且改写层待收敛单趟管道）。
- **规格自演进契约（§7）**：明确维护者只把关 EQ-1~EQ-5 用户可感知等价目标、不承担 DSH 源码完备性审查责任；三项完备性约束（静态全集差集为空、动态源路径残留扫描、动态 `DSH_HOME` 落盘文件差集）只定 What，具体检出/差集脚本与黑盒探针归 `docs/UPSTREAM-COMPAT.md`；四类宿主信号与五步闭环（信号检出 → 归类五类策略 → 追加 ADR → SPEC 升版 → 驱动 DESIGN/src/TEST-CASES/CI 夹具/UPSTREAM-COMPAT 同步）。
- **保留资产**：FR-1~FR-16 编号、交互线框、NFR-1~NFR-6.6（含最小参数暴露、性能表、300 MB 内存峰值、500 ms 轮询、安全红线、4 GiB 上限、30 min TTL）、`.dshpack` v2 目录与结构、文末 v0.2–v1.10 演进史全部保留/整合。

### v1.10（相对 v1.9，2026-12-14）
- **DSH 0.3.0-rc.1 适配（ADR-0024）**：`engines.dsh` 扩为 `>=0.2.0 <0.4.0`、`engines.node` 同步为 `^24.22.3 || >=26.13.1`；`working-directory/change` 与 `workspace-root/change` 双事件改写，导入/重定位剥离远端 `data.host`；`origin='side'` 随父导出、`rewind` 旧父不自动连带、重建保留源 header 谱系；SQLite 会话仅显式标记/拒绝导出与覆盖，默认 JSONL 存储路径不变（§1.3/FR-8/FR-14/§10）。

### v1.9（相对 v1.8，2026-11-27）
- **进度与取消（ADR-0021）**：恢复 FR-5/FR-11 的「总进度、当前文件、已用时间、取消」：Host 侧任务注册表（`task.start`/`task.poll`/`task.cancel`），客户端 500 ms 轮询（首帧 ≤300 ms），取消为尽力而为且已原子提交的单元保留。覆盖 T9.2/T9.4 旧决定（2026-11-11）。
- **预览真实性（ADR-0022）**：manifest 增可选 `machineName`（`--no-machine-name` 关闭）；预览的目标路径与冲突一律来自 `planImportTargets`；附件冲突按目标已有对象检测；覆盖策略客户端二次确认。
- **长任务边界**：预计 >2 s 的导出/导入走任务通道（短操作仍同步）；CLI 维持同步、不接取消。

### v1.8（相对 v1.7，2026-11-27）
- **导入原子性与目标判定（ADR-0019）**：导入改为「规划 → 全量预检 → 暂存写入 → 目录级 rename 提交」；工作区落点四步判据：已登记→复用、本次已分配→`标题 (n)`、存在+空+未登记→复用（ADR-0014 决策 9）、存在+非空未登记→`标题 (n)`；预览目标与真实落点一致（FR-7/FR-8/FR-11）。
- **路径安全闭环（ADR-0020）**：包内相对路径逐段净化（含目录段）、大小写冲突加 ` (n)`、Windows 长路径跳过并报告、越界符号链接跳过、覆盖前备份工作区文件（FR-9/FR-10）。
- **语义修正**：预检默认执行、`--no-preflight` 关闭（FR-4）；导出扫描失败进入 `skippedWorkspaces` 并在结果与预览中显式报告（不静默）。
- **解析与内存（P1-5）**：清单预览只读 zip 中央目录（不解压条目）；解压总大小上限 4 GiB，超出报 `E_PACK_TOO_LARGE`（NFR-2/NFR-6）。

### v1.7（相对 v1.6，2026-11-18）
- **权限状态（ADR-0017 补充二）**：跨平台导入/repair 时，若会话最后权限预设为源机器的 `auto`，归一化为 `workspace-write`（sandbox `danger-full-access`→`workspace-write`、approval `never`→`ask`），避免目标 profile 恢复会话时报「Session unavailable」。

### v1.6（相对 v1.5，2026-11-18）
- **文件引用路径（ADR-0017 补充）**：重定位导入（源 cwd ≠ 目标 cwd，含同平台换目录）时，`deliverables/presented` 的文件路径改写为工作区相对 POSIX 路径，`tool` 事件的 `meta.cwd` 映射到目标 cwd；历史消息正文不改；新增 `repair` 命令修复已导入会话的失效绝对路径。

### v1.5（相对 v1.4，2026-11-12）
- **会话状态事件 cwd（ADR-0017）**：跨平台导入时除 header `cwd` 外，再改写 `working-directory/change` 事件的 `data.cwd`：源根下按相对路径映射到目标根，源根外回落目标根；同平台导入仍只改 header、字节保真；其余事件与历史消息正文不改。

### v1.4（相对 v1.3，2026-11-12）
- **目录权限（ADR-0016 B2）**：导出端记录目录真实 mode；POSIX→POSIX 导入按包内目录 mode 两阶段恢复（先建可写 → 写完全部文件 → 深→浅 chmod，剥离 setuid/setgid/sticky，失败仅 warning）；win32 源包跳过；Windows 目标忽略。

### v1.3（相对 v1.2，2026-11-12）
- **权限位（ADR-0016 B1）**：POSIX→POSIX 导入按包内 **文件** mode 恢复（只取低 9 位，剥离 setuid/setgid/sticky；失败仅 warning 不阻断）；win32 源包仍只恢复 exec 位；Windows 目标忽略。

### v1.2（相对 v1.0，2026-11-11）
- **导入落点（ADR-0013）**：移除「放回原路径」与「另存为新对话」；**目标目录必填**（默认 `~/dsh-pack-and-go-import`）；冲突仅「跳过 / 覆盖」；覆盖 = 原地恢复，目标目录不同时**迁移覆盖**。
- **空工作区（ADR-0014 修订）**：包内无会话的工作区也登记并还原文件，结果标注「暂无对话」。
- **导出（ADR-0015）**：新增「仅工作区」模式（`mode='workspaces'`、`sessions=[]`），空文件夹保留骨架。

### v1.0 冻结说明（2026-11-10）
- Q1 平台范围（§4 矩阵）、Q2 CLI 入口（后由 ADR-0009 落地）、Q3 符号链接/权限位（后由 ADR-0016 扩展）、Q4 cwd 改写边界（后由 ADR-0017 扩展）、Q5 默认值（冲突跳过、`.git` 保留、`node_modules` 排除、单文件 zip）、Q6 选择模型（「工作区 → 对话」树 + 含项目文件开关）。

### v0.3 / v0.2（早期草案演进）
- v0.3：去掉前置“四种模式”卡片，改为「工作区 → 对话」两级树 + 含项目文件开关，新增 NFR-1.5「最小参数暴露」。
- v0.2：目标扩展至任意平台 Host 之间，以 `deepseek-harness` 源码仓库为依据，新增跨平台支持矩阵、预检转换与包格式 v2。
