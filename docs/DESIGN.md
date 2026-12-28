# 技术设计 · dsh-pack-and-go（对齐 SPEC v2.2）

> 本文件是 `dsh-pack-and-go` 的**唯一技术设计规范**，与 [SPEC.md](SPEC.md) **v2.2** 及 [ADR-0001 ~ ADR-0027](DECISIONS.md) 对齐。
> 现行实现版本 `0.4.0`；`SPEC §8` 的 `G-1 ~ G-6` 已在 Phase 3（DEVLOG 198–203）全部销账；DSH `0.4.0-rc.1` 适配（工作区 v3 多目录、`extraDirectories`、`#66 environment/change` `LOCALIZE_ENV`、Web UI 高级选项默认勾选 `fullMode`/`includeExtraDirs` 与 `~deleting-` 过滤）见 `ADR-0027` 与 [fix-0.4.0-rc.1.md](compat/reports/fix-0.4.0-rc.1.md)。

---

## 0. 设计定位、兼容红线与文档分工

### 0.1 定位与文档分工

| 文档 | 回答的问题 | 本文如何使用它 |
|---|---|---|
| [SPEC.md](SPEC.md)（v2.1） | **What**：用户可感知的目标、等价公理、功能/非功能需求、`.dshpack` v2 契约 | 需求编号（EQ/FR/NFR/§1.2 R/L/B/V/E）是本文追溯总表的左列；本文不重复抄写 65 事件大表，只阐述设计如何落实每一类策略 |
| [DESIGN.md](DESIGN.md)（本文件） | **How**：分层、模块、决策树、单趟管道、权限矩阵、协议与状态机 | 唯一技术设计规范；供缺陷修复、Phase 3 重构与架构审查逐节对照 |
| [UPSTREAM-COMPAT.md](UPSTREAM-COMPAT.md) | 上游检出与回归 **How**：D0–D6、三道完备性防线、巡检命令 | 本文 §9 只保留已核实的 Cordis 服务契约与历史，巡检流程与命令一律单向引用该手册 |
| [DECISIONS.md](DECISIONS.md) | **Why**：取舍与历史 | 本文的设计决策标注对应 ADR；ADR 原文只追加不改写 |

### 0.2 三大维护期兼容契约与架构抓手

| 契约 | 约束 | 架构层抓手 |
|---|---|---|
| **包格式双向兼容** | `.dshpack` 保持 `SCHEMA_VERSION = 2` 不升版；`manifest.sessions[]` 的 `pinned` / `archived` / `parentSessionId` / `origin` 均为**可选**字段；0.2.x / 0.3.x / 0.4.x 历史包始终可导入，新包旧导入器不拒绝 | `src/core/constants.js` 的 `SCHEMA_VERSION` 常量不递增；`src/core/manifest.js` 的 `validateManifest()` 只校验类型、不要求新字段存在；`src/core/plan-import.js` 对缺省字段按 `false` / `undefined` 处理；`src/core/export-pack.js` 只在有值时写入可选字段 |
| **外部接口只增不删不改义** | CLI `export` / `import` / `repair` 既有选项、`/api/mover/exec` 既有 `action`、`E_*` / `PACK_INVALID` 错误码、`EXPORT_STAGES` / `IMPORT_STAGES` 阶段名全部保留 | `src/host/exec-route.js` 的 action 分发只新增分支；`src/core/errors.js` 的 `ERROR_CODES` 只新增键；`src/core/constants.js` 的阶段数组元素不改名不删除；`src/host/commands.js` 的 CLI 解析保留旧选项与默认语义 |
| **零外部运行时依赖** | 仅使用 Node.js `^24.22.3 || >=26.13.1` 内置 API（`node:zlib`、`node:fs`、`node:path`、`node:stream`、`node:crypto` 等） | `src/core/*` 不 import 任何第三方包或 Cordis；Host/Client 只用宿主注入的服务与浏览器内置能力；Zstd 走运行时内置能力或纯 JS 帧处理（`src/core/zstd-frames.js`） |

### 0.3 现行 `0.4.0` 到目标设计的增量差项清单

完整定义、现状与 Phase 3 销账门槛以 `SPEC.md §8` 为唯一真源，此处只做索引：

| 编号 | 主题 | 设计章节 |
|---|---|---|
| `G-1` | `LOCALIZE_ENV` 跨客户端统一触发条件（含同 OS 跨机/跨实例/换目录） | §5.4 |
| `G-2` | `_ungrouped` 未分组落点、预留与绝不登记 | §4.2、§4.3、§6.2 |
| `G-3` | `pinned` / `archived` 采集与互斥恢复 | §6.3 |
| `G-4` | CLI 采集闭包对齐与单趟重绑定管道 | §3.1、§5.2 |
| `G-5` | 导出元数据解耦、附件默认开启、UI 三态联动、单次扫描预检前置、自动预览与覆盖二次确认、增量接力谱系放行、`_ungrouped` 预留、侧栏/目录消歧、互斥原子合并 | §3、§4、§6、§8.4 |
| `G-6` | `win32 → POSIX` `0755` 归一化、Shebang 推断、只读目标与收紧目录解锁、`* → win32` 聚合计数、特权位剥离统计 | §7 |

---

## 1. 需求 ↔ 设计双向追溯总表

> 状态列：**已就绪** = `0.4.0` 已有对应实现；**G-n** = 该项由对应差项在 Phase 3 补齐（现行实现不满足 SPEC v2.1）。
> 路径栏中「拟抽离」模块当前**不存在**，是 Phase 3 的既定拆分。

### 1.1 等价公理与 §1.2 上下文载体规则 → 设计章节与模块

| 需求 / 规则 | 设计章节 | 源码模块（现行 / 拟） | 核心不变量 | 状态 |
|---|---|---|---|---|
| EQ-1 视图与组织等价 | §3、§4、§6 | `host/catalog.js`、`host/register.js`、`core/plan-import.js`、拟抽离 `src/core/workspace-state.js` | 工作区标题/顺序、会话归组、`pinned`/`archived` 目标原生可见；归档与置顶互斥 | G-1 / G-2 / G-3 / G-5 |
| EQ-2 历史检视与交付物可达等价 | §5.3、§7.1 | `core/session-rewrite.js`、`core/workspaces.js`、`core/paths.js` | 历史文本不改写；`deliverables/presented` 文件路径改为工作区相对 POSIX 路径 | 已就绪（`deliverables` 相对化按 ADR-0025 口径） |
| EQ-3 无缝续写与执行环境等价 | §4、§5.4、§6.2 | `core/session-rewrite.js`、`core/plan-import.js`、`src/host/rebuild.js` | Header `cwd` 是目标机真实存在的绝对路径；`auto` 三件套与 `data.host` 本地化；未分组落 `_ungrouped` | G-1 / G-2 |
| EQ-4 工作区文件系统等价 | §7 | `core/workspaces.js`、`core/scan.js`、`core/preflight.js`、`core/zip-stream.js` | 文件/目录/`.git`/权限/特权位剥离确定性转换并 100% 入报告；`win32 → POSIX` 不产生 `0777` | G-6 |
| EQ-5 双入口采集等价 | §3.1、§5.2 | `src/cli/index.js`、`src/host/commands.js`、拟抽离 `src/core/export-closure.js` | CLI 与 Web UI 默认闭包、改写管道、导入核心完全一致 | G-4（后续接 G-5） |
| §1.2.1 `R-1` Header `cwd` | §4.3、§5.3 | `core/session-rewrite.js`、`core/plan-import.js` | 重绑定为目标工作目录；无 `workspaceKey` 落 `<targetRoot>/_ungrouped` | G-2 |
| `R-2` 会话落盘目录键 | §4.6、§5.3 | `core/paths.js`（`projectKey`/`projectDir`/`sessionDir`）、`core/import-pack.js` | 用重绑定后的 cwd 重算 `projectKey` 并落目标 `sessionRoot` | 已就绪 |
| `R-3` `workspace.json` 的 `path` | §4.2、§6.1 | `core/plan-import.js`、`host/register.js`、`src/cli/index.js` | 映射为 `<targetRoot>/<标题>` 并登记；原路径只作溯源 | 已就绪 |
| `R-4` `working-directory/change.data.cwd` | §5.3 | `core/session-rewrite.js` | 按工作区旧→新路径映射改写，根外回落目标 cwd；其余字段原样 | 已就绪 |
| `R-5` `workspace-root/change.data.cwd` | §5.3、§5.4 | `core/session-rewrite.js` | 同 R-4；`data.host` 另按 L-1 处理 | 已就绪（L-1 见 G-1） |
| `R-6` `deliverables/presented` 文件路径 | §5.3 | `core/session-rewrite.js`、`src/cli/index.js`（`repair`） | 改写为工作区相对 POSIX 路径 | 已就绪 |
| `R-7` `tool/call` / `tool/result` 的 `meta.cwd` | §5.3 | `core/session-rewrite.js` | 结构化 `meta.cwd` 映射为目标会话 cwd；arguments / message 不改 | 已就绪 |
| `L-1` `workspace-root/change.data.host` 剥离 | §5.4 | `core/session-rewrite.js` | 凡跨客户端/重定位导入一律剥离；不把源机 `host.cwd` 当本机路径 | G-1 |
| `L-2` `permission/preset = 'auto'` | §5.4 | `core/session-rewrite.js` | 跨客户端/重定位导入归一化为 `workspace-write` | G-1 |
| `L-3` 伴随 `auto` 的 `sandbox/mode` | §5.4 | `core/session-rewrite.js` | 归一化为 `workspace-write`；非伴随的显式策略不改 | G-1 |
| `L-4` 伴随 `auto` 的 `approval/policy` | §5.4 | `core/session-rewrite.js` | 归一化为 `ask`；与 L-2/L-3 三件套一致 | G-1 |
| `B-1` 工作区元数据与置顶/归档 | §3.2、§4.8、§6.3 | `core/plan-export.js`、`src/host/commands.js`、`src/cli/index.js`、拟抽离 `src/core/workspace-state.js` | 导出采集 `pinned`/`archived`；导入仅对实际写入集合互斥合并，不触碰其它会话 | G-3 / G-5 |
| `B-2` 谱系会话与 `parentSession` | §3.2、§4.4、§5.5 | `core/plan-export.js`、`core/plan-import.js`、`host/rebuild.js` | 默认连带 `side`/`subagent`/fork；`rewind` 不自动拉旧父；父已在目标机则放行新子并挂接；仅父缺失才降级 `missing-parent` | 部分就绪；接力放行见 G-5 |
| `B-3` 事件引用的附件对象 | §3.2、§4.7 | `core/attachments.js` | 全事件 `attachmentId` 闭包采集，同内容一份；缺失单独报告不阻断 | 已就绪（默认值见 G-5） |
| `B-4` 会话与工作区/附件归属 | §3.2、§4.2、§4.7、§6.2 | `core/manifest.js`、`core/plan-import.js`、`core/attachments.js` | 按 `workspaceKey` 归组；无 `workspaceKey` 落 `_ungrouped` 且不登记；交付物/附件关系随 R-6/B-3 恢复 | 部分就绪；`_ungrouped` 见 G-2 |
| `V-1` 对话表面事件 | §5.2 | `core/session-rewrite.js` | 日志记录与内容块原样保留；自然语言源机路径不改写 | 已就绪 |
| `V-2` 工具调用 arguments / 输出文本 | §5.2、§5.3 | `core/session-rewrite.js` | 文本原样保留；仅结构化 `meta.cwd` 按 R-7 | 已就绪 |
| `V-3` 压缩与图片卸载事件 | §5.2 | `core/session-rewrite.js`、`core/attachments.js` | 原文保留，不重算摘要/不重新卸载；关联附件按 B-3 | 已就绪 |
| `V-4` 会话内状态与元数据事件 | §5.2 | `core/session-rewrite.js` | 原样保留；`plugin:*` 等宿主外事件不透明保留；未知必需事件不静默丢弃 | 已就绪 |
| `V-5` SessionHeader 其余 8 字段 | §5.2、§5.5 | `core/session-rewrite.js`、`host/rebuild.js` | `version`/`id`/`createdAt`/`isSeeded`/`delegationDepth`/`origin`/`agentPreset` 值不改；`parentSession` 按 B-2 映射 | 已就绪 |
| `V-6` 溯源元数据 | §4.1、§8.1 | `core/manifest.js`、`core/export-pack.js` | `source.platform`/`dshVersion`/`dshHome`/`machineName` 只作预览溯源；机器名可关闭 | 已就绪 |
| `E-1` 历史文本中的源机路径 | §5.2、§7.1 | `core/session-rewrite.js` | 作为历史快照保真不改写，不承诺可点击 | 已就绪 |
| `E-2` 源机瞬态运行态与外部资产 | §2.4 | `core/scan.js`、`src/host/commands.js` | 不迁移、不重建为活跃进程/定时器/凭据/插件主体 | 已就绪 |
| `E-3` 实验性非 JSONL 会话存储 | §3.1、§4.3、§9.4 | `core/sqlite-routing.js`、`core/plan-import.js`、`src/host/commands.js` | 显式识别与拒绝；不导出、不覆盖、不写孤儿 JSONL；不引入 SQLite 驱动 | 已就绪（列示/标注） |
| `E-4` 目标 OS 物理不可表示项 | §7.1、§7.4 | `core/workspaces.js`、`core/preflight.js`、`core/paths.js` | 确定性重命名/解引用/跳过并 100% 写入 `conversions` 报告，零静默丢弃 | 已就绪（新增统计见 G-6） |
| §1.2.2 14 个存储域 | §2.4、§6.1 | `core/constants.js`、`core/scan.js`、`src/cli/index.js` | 仅 `workspace` 域（`tables.workspaces` + `global` 的置顶/归档/工作区顺序）允许选择性读取；其余 13 域（`session_projcache`、`schedule`、`remote_config`、`session_auto_resume`、`cua_permissions_*`、`claude_code_mods`、`forge_panel_change_requests`、`im_receipts`、`im_sessions`、`im_messages`、`im_connector`、`im_session_commands`、`im_telegram`）一律不扫描、不导出、不导入 | 已就绪 |
| §1.2.3 9 个 Header 字段 | §5.2、§5.5 | `core/session-rewrite.js`、`host/rebuild.js` | `cwd` → `R-1`，`parentSession` → `B-2`，其余 `version`/`id`/`createdAt`/`isSeeded`/`origin`/`delegationDepth`/`agentPreset` → `V-5` 保留；`origin` 仅 `subagent`/`side`/`rewind` 三种 | 已就绪 |
| §1.2.4 65 种事件策略分发 | §5.2 | `core/session-rewrite.js` | 按主要策略归类：`REMAP_PATH` 6 + `LOCALIZE_ENV` 3 + `BOUNDARY_EXCLUDE` 2 + `VERBATIM` 54 = 65；同一事件内不同字段按 §1.2.1 行分别处理（如 `workspace-root/change` 的 `data.cwd` 按 R-5、`data.host` 按 L-1）；未命中改写规则的记录复用原始 UTF-8 字节切片 | 已就绪（分发改写由 §5 单趟管道承载） |

### 1.2 功能需求（FR）与非功能需求（NFR）→ 设计章节、模块与不变量

| 需求 | 设计章节 | 源码模块（现行 / 拟抽离） | 核心不变量 | 状态 |
|---|---|---|---|---|
| FR-1 入口与页面 | §8.1、§8.4 | `src/client/client.js`、`src/host/exec-route.js`、`src/host/commands.js` | `sidebar.footer.action` + `shell.overlay` + `settings.section`；主通道 `/api/mover/exec`，命令通道兜底 | 已就绪 |
| FR-2 选择模型 | §3.1、§3.4 | `src/client/client.js`、`src/host/catalog.js`、`src/host/commands.js` | 树对齐侧边栏；顶部双入口；`includeFiles` 三态联动；归档可显式勾选但行级全选只选未归档；工作区元数据恒写 | G-5 |
| FR-3 选择对象来源 | §3.1、§9.1–§9.3 | `src/host/catalog.js`、`src/host/commands.js`、`src/cli/index.js`、`core/sqlite-routing.js` | 数据来自原生服务或 `workspace.json`；SQLite 托管会话置灰/跳过/`--strict` 拒绝；不猜文件名 | 部分就绪；CLI 见 G-4 |
| FR-4 可见控制清单 | §3.4 | `src/client/client.js`、`src/host/commands.js`、`src/cli/index.js` | 主界面只保留「选什么」「是否含项目文件」；附件默认开（高级折叠/`--no-attachments` 可关）；其余推荐默认值 | G-5 |
| FR-5 打包执行与进度 | §3.3、§8.2、§8.3 | `src/host/task-registry.js`、`core/progress.js`、`core/scan.js`、`core/preflight.js`、`core/zip-stream.js` | 阶段固定 `scan → preflight → pack-sessions → pack-workspaces → verify → done`；单次扫描 + 预检前置；取消清理半成品 | G-5（预检前置） |
| FR-6 导入选择与校验 | §4.1 | `core/manifest.js`、`core/manifest-io.js`、`core/zip-reader.js`、`src/host/commands.js` | 校验包结构、manifest、`schemaVersion`、源平台、会话格式版本、可选校验和；失败给中文原因+下一步 | 已就绪 |
| FR-7 清单预览 | §4.1、§8.4 | `src/host/commands.js`（`inspectPack`）、`core/plan-import.js`、`core/workspace-title.js` | 预览与导入同源；只走中央目录 + manifest（不解压条目）；选包/改 `targetRoot` 后 250 ms 防抖自动预览；并列侧栏标题与物理目录；未分组单列 | G-5 |
| FR-8 落点与路径映射 | §4.2、§4.3、§6.2 | `core/plan-import.js`、`core/paths.js`、`core/path-map.js`、`src/cli/index.js`、`src/host/commands.js` | 四步判据；`_ungrouped` 预留且不登记；无 `workspaceKey` 绝不保留源 cwd；工作区 `includeFiles=false` 时只建/复用目录归组 | G-1 / G-2 / G-5 |
| FR-9 文件系统兼容预检与转换 | §7 | `core/workspaces.js`、`core/preflight.js`、`core/paths.js`、`core/scan.js` | 3×3 权限矩阵；`win32 → POSIX` 带 exec 位一律 `0755`、合法 `#!` 脚本推断 `0755`；只读文件/收紧目录写前解锁写后恢复；`* → win32` 聚合 `ignoredOnWin32`；零静默丢弃 | G-6 |
| FR-10 冲突处理 | §4.3、§4.4、§4.5、§6.3 | `core/plan-import.js`、`core/import-pack.js`、`core/apply-import.js` | 同 ID 会话 `skip`/`overwrite`；覆盖前备份；SQLite 覆盖拒绝；增量接力父已在目标机则放行新子；置顶/归档互斥合并仅对实际写入集合 | G-5 |
| FR-11 执行与进度 | §4.5、§4.6、§8.2 | `core/import-pack.js`、`core/apply-import.js`、`core/progress.js`、`src/host/task-registry.js` | 阶段固定 `verify → preflight → restore-sessions → restore-attachments → restore-workspaces → register → done`；暂存 + 原子提交 + 覆盖备份回滚；`overwrite` 无有效预览先自动 `inspect` 再强制二次确认 | G-5 |
| FR-12 生效与提示 | §6.4 | `src/host/register.js`、`src/host/rebuild.js`、`src/host/commands.js`、`src/cli/index.js` | 尽量立即可见；覆盖已打开会话/迁移覆盖/空工作区须提示重启 DSH 才可见，绝不擅自重启 | 已就绪 |
| FR-13 附件 | §3.2、§4.7 | `core/attachments.js`、`src/host/commands.js`、`src/cli/index.js` | 全事件闭包引用复制，同内容一份；缺失单独报告不阻断；目标按内容寻址恢复 | 已就绪（默认开启见 G-5） |
| FR-14 分支/子会话与 CLI 对齐 | §3.1、§3.2、§5.2、§5.5 | `core/plan-export.js`、`src/cli/index.js`、`core/session-rewrite.js`、`src/host/rebuild.js` | 默认连带 `side`/`subagent`/fork；`rewind` 旧父不自动拉；CLI 读取 `workspace.json` 元数据与 `pinned`/`archived`、默认连带谱系与附件、可选 `--include-files`；既有参数/退出码不变 | G-1 / G-4 / G-5 |
| FR-15 错误与恢复 | §2.5 | `core/errors.js` | `MoverError` 携带 `code`，`describeError()` 统一「中文原因 + 影响 + 下一步」，Client 不二次翻译 | 已就绪 |
| FR-16 记录与诊断 | §2.5 | `src/host/commands.js`、`src/host/exec-route.js`、`src/client/client.js` | 默认静默，排障时 `DSH_PACK_AND_GO_DEBUG=1` 写 `%TEMP%/mover-debug.log`；`window.__DSH_PACK_AND_GO_DEBUG__`；诊断不写入文件内容/凭据 | 已就绪（低优先，未新增持久化记录） |
| NFR-1 易用性 | §3.4、§8.4 | `src/client/client.js` | 每页一个主按钮；危险操作二次确认；动词开头、短句、零术语摘要；全中文（附英文 locale） | 部分就绪；文案与三态见 G-5 |
| NFR-1.5 最小参数暴露 | §3.4、§8.4 | `src/client/client.js` | 主界面只有「选什么」「是否含项目文件」；其余全部在高级折叠或异常时出现 | G-5 |
| NFR-2 性能 | §2.3、§5.2、§7 | `core/zip-stream.js`、`core/scan.js`、`core/session-rewrite.js` | 流式写包内存 O(1)；单次扫描预检前置（磁盘元数据 I/O 减半）；单趟重绑定零二次 Zstd 编解码；10 万文件预检 ≤5 s | 部分就绪；单次扫描/单趟管道见 G-4/G-5 |
| NFR-3 进度可视化 | §8.2、§8.3 | `src/host/task-registry.js`、`core/progress.js`、`src/client/client.js` | 首帧 ≤300 ms、500 ms 游标轮询、总进度条 + 阶段 + 已写入/总量 + 已用时间 + 取消 | 已就绪（单次扫描预检前置由 G-5） |
| NFR-4 安全与隐私 | §0.2、§2.4、§4.1、§7 | `core/paths.js`、`core/zip-reader.js`、`core/scan.js`、`core/errors.js` | 绝不触碰真实 `~/.dsh` 凭据与非白名单域；zip 路径穿越拒绝；1 GiB/4 GiB 解压门禁 `E_PACK_TOO_LARGE`；不写源机路径到目标结构化字段 | 已就绪；权限安全见 G-6 |
| NFR-5 兼容性 | §5.2、§7.1、§7.3 | `core/session-rewrite.js`、`core/workspaces.js`、`core/plan-import.js`、`core/progress.js` | v4 写入、历史包经目标宿主迁移链；包/接口只增不改义；权限矩阵见 §7.3 | G-1 / G-6 |
| NFR-6 可靠性 | §4.6、§6 | `core/apply-import.js`、`core/import-pack.js`、`core/workspaces.js` | 临时文件 + 原子替换；导入幂等（四步判据 + 已登记复用）；暂存清理；不产生重复 id | 已就绪（组织状态原子性见 G-3） |
| NFR-6.5 解析与内存上限 | §2.3 | `core/zip-reader.js`、`core/zip-stream.js`、`core/scan.js` | 预览只读中央目录；单条目 ≤1 GiB；整包解压总量 ≤4 GiB，超出 `E_PACK_TOO_LARGE`；大工作区导出内存 ≤300 MB 且与工作区大小基本无关 | 已就绪 |
| NFR-6.6 长任务与宿主重启 | §8.2 | `src/host/task-registry.js`、`src/host/exec-route.js`、`src/host/commands.js` | 任务在 Host 进程内存；DSH 重启即丢（客户端提示重新发起，不假装完成）；30 min TTL；取消后必可重试 | 已就绪（CLI 对等兜底见 G-4） |

---

## 2. 系统分层、模块拓扑、流式容器与数据禁区

### 2.1 四层架构

```mermaid
flowchart TB
  subgraph L1["client 层 · 零构建单文件 UI"]
    UI["src/client/client.js<br/>sidebar.footer.action + shell.overlay + settings.section"]
  end
  subgraph L2["host 层 · Cordis 适配与长任务"]
    REG["src/host/register.js / index.js"]
    CAT["src/host/catalog.js"]
    CMD["src/host/commands.js"]
    EXEC["src/host/exec-route.js<br/>POST /api/mover/exec"]
    TASK["src/host/task-registry.js<br/>export/import 长任务"]
    REB["src/host/rebuild.js"]
  end
  subgraph L3["core 层 · 纯 Node 零依赖"]
    CORE["zip-stream / zip-reader / zstd-frames<br/>session-rewrite / scan / preflight / workspaces<br/>plan-export / plan-import / export-pack / import-pack / apply-import<br/>manifest / manifest-io / attachments / paths / path-map / progress / errors<br/>workspace-title / sqlite-routing"]
    NEW1["拟抽离 export-closure.js"]
    NEW2["拟抽离 workspace-state.js"]
  end
  subgraph L4["cli 层 · 离线 DSH_HOME 薄壳"]
    CLI["src/cli/index.js<br/>export / import / repair"]
  end
  UI -->|"POST /api/mover/exec（主通道）<br/>ctx.commands mover（兜底）"| EXEC
  EXEC --> TASK
  EXEC --> CMD
  CMD --> CAT
  CMD --> REB
  CMD --> CORE
  CLI --> CORE
  CLI -.->|"Phase 3 复用"| NEW1
  CLI -.->|"Phase 3 复用"| NEW2
  CMD -.->|"Phase 3 复用"| NEW1
  CMD -.->|"Phase 3 复用"| NEW2
  CORE -.->|"Phase 3 抽离来源"| NEW1
  CORE -.->|"Phase 3 抽离来源"| NEW2
```

### 2.2 `src/` 模块职责清单（现行全部模块 + Phase 3 拟抽离）

| 层 | 文件 | 职责 | 状态 |
|---|---|---|---|
| core | `src/core/constants.js` | `SCHEMA_VERSION = 2`、`SESSION_FORMAT_VERSION = 4`、`EXPORT_STAGES` / `IMPORT_STAGES`、包内目录名与扩展名 | 现行 |
| core | `src/core/errors.js` | `MoverError` / `ManifestError`、`ERROR_CODES`、`ERROR_MESSAGES`、`describeError()` | 现行 |
| core | `src/core/manifest.js` | `MANIFEST_FIELDS`、`SESSION_FIELDS`、`WORKSPACE_FIELDS`、`CONVERSION_ACTIONS`、`MODES`、`PLATFORMS` 与 `validateManifest()` / `validateMappingEntry()` | 现行 |
| core | `src/core/manifest-io.js` | manifest 读取/序列化与校验和辅助 | 现行 |
| core | `src/core/zip-reader.js` | `assertSafeEntryName()`、`readCentralDirectory()`、`listZip()`、`readZip()`、`readZipEntry()`；只读中央目录的预览与 1 GiB/4 GiB 门禁 | 现行 |
| core | `src/core/zip-writer.js` | 普通 ZIP 写入（小/内存包与非流式路径） | 现行 |
| core | `src/core/zip-stream.js` | `crc32Init()` / `crc32Update()` / `crc32Final()`、`writeZipStream()`；Data Descriptor 流式写包，内存 O(1) | 现行 |
| core | `src/core/zstd-frames.js` | Zstd 多帧扫描与解码/编码（`scanFrames` 等）、checksum 标志读取 | 现行 |
| core | `src/core/session-rewrite.js` | `mapSessionCwd()`、`rebindSessionBuffer()`（Phase 3 单趟入口，见 §5）、既有兼容薄包装、`repairSessionFileReferences()`、`readSessionHeaderFromBuffer()`、`rewriteSessionCwdFile()` | 现行；`rebindSessionBuffer` 为 Phase 3 目标 |
| core | `src/core/paths.js` | `encodeSegment()`、`projectKey()`、`projectDir()`、`sessionDir()`；会话落盘目录键 | 现行 |
| core | `src/core/path-map.js` | `safeDirName()` 与旧→新路径映射表构造 | 现行 |
| core | `src/core/scan.js` | `DEFAULT_EXCLUDED_DIRS`、`resolveExclusions()`、`scanWorkspace()`；单次遍历产出条目元数据（相对路径、`isDir`、`mode`、大小、数据引用/句柄） | 现行；单次扫描供预检与打包复用见 G-5 |
| core | `src/core/preflight.js` | `WINDOWS_RESERVED_NAMES`、`RISK_KINDS`、`sanitizeWindowsName()`、`classifyEntry()`、`detectCaseCollisions()`、`preflightWorkspace()`；跨平台风险分类 | 现行；内存条目预检入口见 G-5 |
| core | `src/core/workspaces.js` | `sanitizeRelativePath()`、`restoreWorkspaceFiles()`；路径净化、大小写冲突消歧、符号链接策略、权限恢复与转换报告 | 现行；3×3 权限矩阵见 G-6 |
| core | `src/core/attachments.js` | 附件路径映射（`parseAttachmentId()`、`imageObjectPath()`、`fileObjectPath()`、`fileReferencePath()`、`packAttachmentPath()`）、`decodeSessionEvents()`、`extractAttachmentRefs()`、`restoreAttachments()` | 现行 |
| core | `src/core/workspace-title.js` | `resolveWorkspaceTitle()`——侧栏标题消歧 `标题（导入 N）`（ADR-0023） | 现行 |
| core | `src/core/plan-export.js` | `EXPORT_MODES`、`inferMode()`、`planExport()`；会话/工作区闭包与导出计划（含 `pinned`/`archived` 采集扩展见 G-3） | 现行 |
| core | `src/core/export-pack.js` | `buildManifest()`、`buildPack()`、`buildPackToFile()`；组装包与写包 | 现行 |
| core | `src/core/plan-import.js` | `SESSION_ACTIONS`、`WORKSPACE_ACTIONS`、`WORKSPACE_TARGET_ACTIONS`、`DEFAULT_IMPORT_POLICY`、`planImportTargets()`、`planImport()`；预览与导入共用的纯规划层 | 现行 |
| core | `src/core/import-pack.js` | `importSessionsToDisk()`、`applyImport()`；暂存写入、附件恢复、原子提交编排 | 现行 |
| core | `src/core/apply-import.js` | 暂存目录原语、`commitStagedDirectory` 与覆盖备份/回滚（由 `import-pack.js` 调用） | 现行 |
| core | `src/core/progress.js` | `ALL_STAGES`、`PROGRESS_STATUS`、`createProgressEvent()`、`progressPercent()`、`serializeProgress()`、`parseProgress()` | 现行 |
| core | `src/core/sqlite-routing.js` | `scanSqliteRoutedSessionIds()`；`sessions/.segments/*.json` 路由标记识别 | 现行 |
| core | `src/core/index.js` | core 公共出口（`export *`），不含 Host/浏览器代码 | 现行 |
| core | `src/core/export-closure.js`（**拟抽离，当前不存在**） | `collectExportClosure()`：Host（`workspaceRegistry` / `sessionPersistence`）与 CLI（`storages/workspace.json` / `sessions/`）共用的会话/谱系/附件/工作区元数据闭包采集 | Phase 3（G-4 / G-5） |
| core | `src/core/workspace-state.js`（**拟抽离，当前不存在**） | 纯 Node 的 `pinnedSessionIds` / `archivedSessionIds` 互斥合并原语与 `workspace.json` 原子读写（临时文件 + `rename`），Host 与 CLI 共享 | Phase 3（G-3） |
| host | `src/host/index.js` | Cordis 插件入口、服务注入与装配 | 现行 |
| host | `src/host/register.js` | `registerWorkspaces()`；经 `workspaceRegistry` 登记/复用目标工作区 | 现行 |
| host | `src/host/catalog.js` | `titleFromEvents()`、`readTitleFromFile()`、`fallbackTitle()`、`assembleCatalog()`、`loadCatalog()`；侧边栏同源目录 | 现行 |
| host | `src/host/commands.js` | `handleMover()`、`createMoverCommand()`、`listCatalog()`、`inspectPack()`、`importPack()`、`exportAllSessions()`、`exportWorkspacesOnly()`、`measureWorkspaces()`、`findPacks()`、`resolveExportTarget()`、`tokenizeMoverInput()`、`parseMoverArgs()`、`scanExistingSessionIds()` | 现行；单次扫描/自动预览/接力等在 Phase 3 见 G-5 |
| host | `src/host/exec-route.js` | `createExecHandler()`；`POST /api/mover/exec` 路由、32 MiB 上限、同步短操作与 `task.start/poll/cancel` 分发 | 现行 |
| host | `src/host/task-registry.js` | `TASK_STATUS`、`DEFAULT_TTL_MS`、`DEFAULT_PRUNE_INTERVAL_MS`、`createTaskRegistry()`（`start`/`poll`/`cancel`/`list`/`dispose`） | 现行 |
| host | `src/host/rebuild.js` | `rebuildSessionViaService()`；历史格式 v0–v3 经 `open('read')` 内存迁移 + `stat` 保留谱系字段 + `create()` 写回 v4 | 现行 |
| cli | `src/cli/index.js` | 独立 CLI：`export`/`import`/`repair`、参数解析、`cmdExport`/`cmdImport`/`cmdRepair`、`updateWorkspaceRegistry()`、`listSessions()` | 现行；闭包对齐与组织状态原子写见 G-3 / G-4 |
| client | `src/client/client.js` | 零构建单文件 Web UI：状态、i18n、导出树/三态联动、导入自动预览与确认、长任务轮询、设置区 | 现行；三态/自动预览见 G-5 |

### 2.3 流式容器：ZIP 写入与只读解析

- **写入（`src/core/zip-stream.js`）**：`writeZipStream()` 逐条目顺序写入本地文件头（UTF-8 名称 flag）、流式压缩数据与 **Data Descriptor**（CRC32、压缩/未压缩大小后置写入），不在内存中持有整包或整条目；`crc32Init/Update/Final` 增量计算校验，期间内存占用与归档大小无关（满足 NFR-2 的 ≤300 MB 峰值目标）。中央目录在流结束时一次性写出；流式写包失败/取消时由调用方删除不完整目标文件，不留下半成品。
- **读取（`src/core/zip-reader.js`）**：`readCentralDirectory(buffer, options)` 只解析 EOCD 与中央目录，不解压条目；`listZip()` 基于它返回条目名、压缩/解压大小与偏移；`readZip()` / `readZipEntry()` 复用中央目录结果再按需解压单个条目。`assertSafeEntryName()` 拒绝绝对路径、`..` 段、盘符、NUL 与控制字符——路径穿越在解压前被拒绝。
- **门禁**：单条目解压上限 **1 GiB**；整包解压总量上限 **4 GiB**（`maxTotalBytes` 默认值），超出抛 `E_PACK_TOO_LARGE` 并给出下一步（拆分导出/减少工作区）。预览（`inspect`）只需中央目录 + `manifest.json`，不触碰文件内容（满足 SPEC NFR-6.5 与 ADR-0022）。

### 2.4 `DSH_HOME` 白名单访问边界

- **允许读取**：`<DSH_HOME>/sessions/`（会话日志与 `.segments/*.json` 路由标记，仅用于识别 SQLite 托管会话）；`<DSH_HOME>/attachments/v1/{objects,file-objects,files}`（按引用寻址）；`<DSH_HOME>/storages/workspace.json`（仅 `tables.workspaces`、`global.workspaceIds` / `global.pinnedSessionIds` / `global.archivedSessionIds`）；Host 侧会话路径只取 `sessionPersistence` 快照的 `location.path`，不硬编码。
- **绝不扫描**：`.credentials.yaml`、`profiles/`（插件本体与 `node_modules`）与 `<DSH_HOME>` 下的其它 `storages/*`——即 SPEC §1.2.2 中除 `workspace` 外的 13 个存储域（`session_projcache`、`schedule`、`remote_config`、`session_auto_resume`、`cua_permissions_*`、`claude_code_mods`、`forge_panel_change_requests`、`im_receipts`、`im_sessions`、`im_messages`、`im_connector`、`im_session_commands`、`im_telegram`）与缓存/运行时目录。
- **写入边界**：会话写入 `<sessionRoot>/<projectKey(cwd)>/<session-id>/`（经 `sessionPersistence` 或 CLI 原子写）；附件只写内容寻址对象；工作区文件写入用户显式选择的 `<targetRoot>`；备份写 `<DSH_HOME>/dsh-pack-and-go-backup/<stamp>/{sessions,workspaces}`；注册与组织状态经 `workspaceRegistry`（Host）或 `storages/workspace.json`（CLI）落盘。
- **数据禁区**：真实用户 `~/.dsh` 永不作为开发/测试数据；所有自动化与 E2E 只用 `%TEMP%` / `/tmp` 下带 `.dsh-e2e-marker` 的一次性 `DSH_HOME`。

### 2.5 结构化错误与静默诊断门控

- `src/core/errors.js` 定义 `MoverError`（字段 `code`、`message`、`details`）与 `ManifestError`；`ERROR_CODES` 是唯一错误码来源：`E_MANIFEST_INVALID`、`E_MANIFEST_VERSION_TOO_NEW`、`E_MANIFEST_VERSION_UNSUPPORTED`、`E_SESSION_FRAME_INVALID`、`E_SESSION_HEADER_INVALID`、`E_SESSION_VERSION_UNSUPPORTED`、`E_PATH_INVALID`、`E_PREFLIGHT_INVALID`、`E_SCAN_INVALID`、`E_PACK_INVALID`、`E_PACK_TOO_LARGE`、`E_TASK_CANCELLED`、`E_TASK_NOT_FOUND`、`E_PLAN_INVALID`、`E_PROGRESS_INVALID`、`E_CATALOG_INVALID`、`E_REBUILD_FAILED`（另含通用 `E_UNKNOWN`）。
- 每个错误码在 `ERROR_MESSAGES` 中登记 `{ title, next }`：`title` 是中文原因，`message` 说明影响，`next` 是下一步；`describeError(error)` 产出进度帧 `error` 字段所需的 `{ code, title, next, message }`，Client 直接展示中文（FR-15）。
- **诊断门控默认静默**：Host 侧仅在 `DSH_PACK_AND_GO_DEBUG=1` 时写 `%TEMP%/mover-debug.log`；浏览器仅 `window.__DSH_PACK_AND_GO_DEBUG__ = true` 时输出调试日志；日志不包含文件内容或凭据（FR-16 / NFR-4）。

---

## 3. 导出子系统设计与导出侧行为决策树

### 3.1 双入口统一闭包采集架构

- **Web UI / Host 路径**：`src/host/commands.js` 的 `exportAllSessions()` / `exportWorkspacesOnly()` 通过 `workspaceRegistry.list()`、`workspaceRegistry` 的原生快照与 `sessionPersistence.list()` / `stat()` 得到工作区（真实 `title`、原生顺序、`path`、`sessionIds`）与会话元数据（`cwd`、`origin`、`parentSession`、`title`、`lastActivity`、`sizeBytes`、`pinned`、`archived`）。
- **CLI 路径**：`src/cli/index.js` 的 `cmdExport()` 离线读取 `<DSH_HOME>/storages/workspace.json`（`tables.workspaces` 与 `global.*`）关联工作区元数据与组织状态，读取 `sessions/` 下的会话头与事件帧。
- **统一闭包**：目标设计（Phase 3，G-4）把两条路径的会话选择、谱系连带、附件引用、工作区元数据采集收敛到拟抽离的 `src/core/export-closure.js` 的 `collectExportClosure()`，再由 `core/plan-export.js` 的 `planExport()` / `inferMode()` 出计划、`core/export-pack.js` 的 `buildPack()` / `buildPackToFile()` 组装包；`src/cli/index.js` 与 `src/host/commands.js` 只保留各自的 I/O 适配。现行 `0.4.0` 的 CLI 尚未完成该默认闭包对齐（`G-4`）。
- **模式**：`EXPORT_MODES = ['sessions', 'workspaces', 'sessions+workspaces']`；`manifest.mode` 取值 `sessions` / `workspaces` / `sessions+workspaces`。纯工作区导出写 `mode = 'workspaces'`、`sessions = []`。

### 3.2 导出闭包规则

1. **会话选择**：UI 树选择（工作区行、其下对话、未分组对话、归档对话的显式勾选）；`--strict` CLI 语义保留。工作区行被勾选时默认全选其下**未归档**对话。
2. **SQLite 会话门禁**：`core/sqlite-routing.js` 的 `scanSqliteRoutedSessionIds()` 识别 `sessions/.segments/*.json` 路由标记；SQLite 托管会话（或 `location.path` 缺失）在全选时拒绝并提示升级/取消选择、混选时默认跳过并显式说明，`--strict` 直接拒绝（E-3）。
3. **谱系连带**：默认连带 `origin = 'side'` / `'subagent'` 后代与普通 fork 链（`manifest.sessions[].parentSessionId` / `origin` 如实写出）；`origin = 'rewind'` 的旧父默认不自动连带、不复活（用户显式勾选仍导出）；可关闭并提示丢失范围（SPEC FR-14）。
4. **工作区归组元数据与 `includeFiles` 解耦（SPEC v2.1，ADR-0026；现行 0.4.0 尚未满足，见 G-5）**：只要导出会话的规范化 `cwd` 命中源端已登记工作区，**无论 `includeFiles` 开或关**，都写出 `session.workspaceKey` 与 `manifest.workspaces[]` 中对应记录（真实 `workspace.title`、源端原生顺序）；`includeFiles === false` 时该条目 `fileCount = 0`、`sizeBytes = 0`，不写入 `workspaces/<key>/files/*`，`manifest.mode = 'sessions'`。仅真正不属于任何已登记工作区的会话省略 `workspaceKey`（导入落 `<targetRoot>/_ungrouped`）。
5. **附件默认开启（SPEC v2.1，ADR-0026；见 G-5）**：Web UI、Host、CLI 统一默认 `attachments = true`（Host 判定 `options.attachments !== false`；CLI 高级选项或 `--no-attachments` 显式关闭）。`core/attachments.js` 的 `decodeSessionEvents()` / `extractAttachmentRefs()` 对全事件闭包（消息、工具调用/结果、PTC 子调用、图片卸载、压缩摘要等）收集 `attachment.attachmentId`（`sha256:*`），按引用复制 `attachments/v1/{objects,file-objects,files}` 对象；缺失对象单独报告、不阻断导出。现行 `0.4.0` 的 `client.js` 默认 `includeAttachments = false`、`commands.js` 仅在 `options.attachments === true` 时采集，属 G-5。
6. **`pinned` / `archived` 采集（G-3）**：源端 `global.pinnedSessionIds` / `global.archivedSessionIds` 的成员关系写入 `manifest.sessions[].pinned` / `.archived`（缺省 `false`；均为可选字段，旧包兼容）。置顶/归档状态从原生工作区状态或 `workspace.json` 读取，不从 UI 展开态或文件名猜测。归档会话可被显式勾选（`archived: true`），工作区行级「全选」默认仍只选未归档。
7. **`manifest.workspaces[]` 字段**：`key`、`title`、`sourcePath`、`fileCount`、`sizeBytes`、`order` 等稳定字段；`sourcePath` 仅作溯源与预览显示；`title` 取源端真实工作区标题（不是 `basename(cwd)`）。
8. **`skippedWorkspaces`**：预检判定为不可导出/被排除的工作区在结果中列示原因；`--strict` 将警告升级为拒绝。
9. **流式写包与取消**：`core/export-pack.js` 调 `src/core/zip-stream.js` 的 `writeZipStream()` 流式写入；取消（`AbortSignal` / `task.cancel`）抛 `E_TASK_CANCELLED`，删除不完整的目标包并保留已成功提交的别处文件；用户可重试。

### 3.3 单次扫描 + 预检前置管线（SPEC v2.1，ADR-0026；现行 0.4.0 见 G-5）

- `core/scan.js` 的 `scanWorkspace()` 对每个所选工作区**单次递归遍历**，产出条目元数据（相对路径、`isDir`、`mode`、大小、文件数据读取器/引用），同时产出排除统计；之后所有阶段只消费该内存条目集合。
- 预检在 `pack-sessions` / `pack-workspaces` **之前**执行，直接基于内存条目调用预检（`core/preflight.js` 的 `classifyEntry()` / `detectCaseCollisions()` 等纯判定；目标设计提供内存入口，现行 `preflightWorkspace(root, targetPlatform)` 会再次遍历磁盘），覆盖 `sessions` 与 `workspaces` 两种导出模式，磁盘元数据 I/O 减半。阶段顺序严格为 `scan → preflight → pack-sessions → pack-workspaces → verify → done`（`EXPORT_STAGES`）。
- 现行 `0.4.0` 的 `host/commands.js` 在 zip 写完后才二次遍历执行 `preflightWorkspace`，且 `exportWorkspacesOnly` 漏跑预检——由 G-5 销账。

### 3.4 Web UI 导出交互：双入口、三态智能联动与零术语摘要（SPEC v2.1，ADR-0026；现行 0.4.0 见 G-5）

- **顶部双入口（兼容 ADR-0015）**：左「按对话与工作区选择（默认）」；右「仅空工作区或项目文件」（`mode = 'workspaces'`）。`仅工作区` 只列出工作区（含空文件夹工作区），至少选一个工作区才能开始导出。
- **`includeFiles` 三态**：
  - **置灰态**：当前所选会话关联的已登记工作区数为 `0`（如仅选了「未归入工作区」对话）→ 复选框 `disabled = true, checked = false`，提示「所选对话未关联项目文件夹」；
  - **自动开启态**：`userTouchedIncludeFiles === false` 时，首次勾选任一工作区行或其下对话使关联工作区数 `> 0` → 自动置 `includeFiles = true` 并 250–300 ms 防抖触发目录体积估算（显示 `约 X MB`）；
  - **手动记忆态**：`userTouchedIncludeFiles === true` 后，后续增减会话均尊重用户选择，不再强行改写。
- **底部固定摘要栏（零术语）**：
  - `includeFiles = true`：`已选 M 个工作区 · N 个对话 · 含项目文件约 X MB（默认含对话附件）`；
  - `includeFiles = false` 且 `M > 0`：`已选 N 个对话（保留 M 个工作区归组，不含项目代码文件）`；
  - `includeFiles = false` 且 `M = 0`：`已选 N 个未分组对话（默认含对话附件）`。
- **归档**：打开「显示已归档」后允许显式勾选归档会话（manifest `archived: true`）；工作区行级「全选」默认只选未归档会话。
- **其余控件**：主界面只有「选什么」「是否含项目文件」；搜索、显示已归档、只带文件为次要/行内；排除规则（默认排除 `node_modules`、`.venv`、`venv`、`__pycache__`、`.pytest_cache`、`dist`、`build`、`out`、`.next`、`coverage`、`.cache`，保留 `.git`）、压缩级别、跨平台预检（默认开）、附件（默认开，可在高级折叠/`--no-attachments` 关）、机器名/校验和/并发全部收在高级折叠。

### 3.5 导出侧行为决策树

```mermaid
flowchart TD
  E0["开始导出（Web UI / CLI）"] --> E1{"mode = 'workspaces'？"}
  E1 -- "是（仅工作区/空项目）" --> E1a["只枚举工作区；sessions = []；mode = 'workspaces'"]
  E1 -- "否（对话+工作区）" --> E2["读取工作区与会话元数据（原生服务或 workspace.json）"]
  E1a --> S1["scan：scanWorkspace 单次遍历产出内存条目"]
  E2 --> E3{"会话存储是 SQLite/无 location.path？"}
  E3 -- "全选或 --strict" --> E3a["拒绝：E 系列中文提示，要求取消选择或升级插件"]
  E3 -- "混选" --> E3b["显式跳过并提示；其余会话继续"]
  E3 -- "否" --> E4
  E3b --> E4
  E4{"会话有 side/subagent/fork 谱系？"}
  E4 -- "是" --> E4a["默认连带后代；rewind 旧父不自动拉（显式选中仍导出）"]
  E4 -- "否（或无谱系）" --> E5
  E4a --> E5{"cwd 命中已登记工作区？"}
  E5 -- "是" --> E5a["恒写 workspaceKey + manifest.workspaces[]（真实 title、原生顺序）<br/>includeFiles=false → fileCount:0、sizeBytes:0"]
  E5 -- "否" --> E5b["省略 workspaceKey（导入落 _ungrouped）"]
  E5a --> E6{"attachments 开关（默认 true）"}
  E5b --> E6
  E6 -- "开" --> E6a["全事件闭包收集引用附件；缺失单独报告不阻断"]
  E6 -- "显式关（--no-attachments）" --> E6b["不收集附件，结果中提示"]
  E6a --> E7{"includeFiles = true？"}
  E6b --> E7
  E7 -- "否（仅对话与归组元数据）" --> S4["pack-sessions：原样写入会话与闭包附件（含谱系，不改写会话内容）"]
  E7 -- "是" --> S1
  S1 --> S2{"preflight 开关（默认开）"}
  S2 -- "开" --> S2p["preflight：基于内存条目判定（先于任何 pack 阶段）"]
  S2 -- "显式关（--no-preflight）" --> S3
  S2p --> S2a{"有不可导出/越界 symlink/超长路径？"}
  S2a -- "警告（默认）" --> S3["skippedWorkspaces / conversions 记录；继续"]
  S2a -- "--strict" --> S2b["拒绝导出并列出原因"]
  S2a -- "无问题" --> S3
  S3 --> S3m{"含会话（非 workspaces 模式）？"}
  S3m -- "是" --> S4
  S3m -- "否（仅工作区）" --> S5a["pack-workspaces：流式写 workspaces/<key>/files/*"]
  S4 --> S5{"includeFiles = true？"}
  S5 -- "是" --> S5a
  S5 -- "否" --> S6["verify：包级校验、中央目录、manifest 完整性"]
  S5a --> S6
  S6 --> S7{"取消或写入失败？"}
  S7 -- "是" --> S7a["删除半成品包；E_TASK_CANCELLED / MoverError；可重试"]
  S7 -- "否" --> S8["done：返回路径、大小、耗时、摘要、skippedWorkspaces、conversions"]
```

| 分支 | 判据 | 结果 | 不变量 |
|---|---|---|---|
| 仅工作区 | `mode = 'workspaces'` | `sessions = []`，按工作区逐条写 `files/`；`manifest.mode = 'workspaces'` | 空文件夹保留骨架；至少选一个工作区 |
| 会话选择模式 | 默认左入口 | 树选择结果 → `planExport()` | `side`/`subagent`/fork 默认连带；`rewind` 旧父不自动拉 |
| SQLite 门禁 | 无 `location.path` 或 `.segments/*.json` 路由 | 全选/`--strict` 拒绝；混选跳过并提示 | 不猜底层内容，不引入 SQLite 驱动 |
| 工作区元数据 | `cwd` 命中已登记工作区 | 恒写 `workspaceKey` 与 `workspaces[]`；`includeFiles=false` 时 `fileCount:0`、`sizeBytes:0` | 真实 `title` 与原生顺序；不因关文件而丢归组 |
| 附件 | 默认开；显式 `--no-attachments` 关 | 全事件闭包采集；缺失报告不阻断 | Web UI/Host/CLI 同默认（G-5 销账） |
| 组织状态 | `pinnedSessionIds` / `archivedSessionIds` | 写入 `sessions[].pinned` / `.archived`（可选字段） | 旧包缺省 `false`；归档显式勾选可导出 |
| 预检 | 默认开；内存条目判定先于 pack | `skippedWorkspaces` / `conversions` 记录；`--strict` 升级为拒绝 | 阶段严格 `scan → preflight → pack-sessions → pack-workspaces → verify → done` |
| 写包取消 | `AbortSignal`/`task.cancel` | 删除半成品包，已提交文件保留 | 可重试、不留半成品 |

---

## 4. 导入子系统设计与导入侧行为决策树

### 4.1 预览与执行完全同源

- `src/host/commands.js` 的 `inspectPack(deps, packPath, targetRoot)` 与 `importPack(deps, packPath, targetRoot, options)`（以及 CLI `cmdImport()`）共用：`core/import-pack.js` 读包 → `core/plan-import.js` 的 `planImportTargets()` → `planImport()` → `core/workspace-title.js` 的 `resolveWorkspaceTitle()`。预览给出的落点、`标题 (n)`、`标题（导入 N）` 与冲突清单就是真实导入的执行结果，不另行推导（ADR-0022）。
- **只读预览**：`inspect` 只读 zip 中央目录与 `manifest.json`（`listZip` / `readCentralDirectory`），不解压会话或文件条目（NFR-6.5）。
- **自动预览（SPEC v2.1，ADR-0026；现行 0.4.0 需手动点击，见 G-5）**：选定或修改 `.dshpack` 路径，或修改 `targetRoot` 后，前端 250 ms 防抖自动触发 `inspect`；保留手动刷新按钮兜底；竞态请求以请求序号丢弃过期响应（§8.4）。
- **同屏消歧（G-5）**：预览同时展示 `resolveWorkspaceTitle()` 计算的计划侧栏标题（如 `proj（导入 1）`）与 `planImportTargets()` 给出的物理目录路径（如 `.../proj (1)`），两类后缀差异一目了然。
- **未分组独立列示**：`未归入工作区 → <targetRoot>/_ungrouped（N 个对话，不创建侧栏工作区）`，不列为工作区。

### 4.2 `planImportTargets()`：四步落点判据与 `_ungrouped` 预留

`planImportTargets({ manifest, targetRoot, platform, registeredPathKeys, exists, existsNonEmpty })` 是**纯函数、无 I/O**（`exists` / `existsNonEmpty` 由调用方注入：Host 用 fs，单测用内存表；`platform` 决定名称净化），返回 `{ targets: [{ workspaceKey, title, path, action, reason, conversions }], conflicts, conversions }`。

**逐工作区四步判据（ADR-0019 §2）**：

1. 包内路径已登记（`registeredPathKeys` 命中）→ **复用**既有登记；
2. 同一导入内已分配给同一路径 → 物理目录 `标题 (n)`；
3. 目标存在 + 空 + 未登记 → 视为本插件遗留目录，**复用**（ADR-0014 决策 9）；
4. 目标存在 + 非空 + 未登记 → 物理目录 `标题 (n)`。

**`_ungrouped` 预留（SPEC v2.1，ADR-0026；现行 0.4.0 见 G-5）**：包内存在无 `workspaceKey` 的未分组会话时，`planImportTargets()` 必须**先**把 `<targetRoot>/_ungrouped` 加入 `reserved` 集合，再规划用户工作区；若用户确有同名 `_ungrouped` 工作区，会自动顺延为 `_ungrouped (1)`，不与其碰撞、不被误吞并。`_ungrouped` 不进入 `targets` 的工作区登记清单。

**标题消歧**：`core/workspace-title.js` 的 `resolveWorkspaceTitle({ title, targetPath, existingPathKeys, existingTitles })` 为侧栏计划名追加 `（导入 N）`（全角括号，ADR-0023），与物理目录的 ` (n)`（半角）语义不同但同屏并列展示。

### 4.3 `planImport()`：会话映射、冲突与覆盖

`planImport(input)` 返回逐会话动作（`SESSION_ACTIONS = ['import', 'skip', 'overwrite', 'new-id']`，现行仅使用 `import` / `skip` / `overwrite`）、警告与映射。`DEFAULT_IMPORT_POLICY` 缺省冲突策略为 `skip`。

- **工作区会话**：按包内 `workspaceKey` 查 `planImportTargets()` 的落点，`targetCwd = target.path`。
- **未分组会话（无 `workspaceKey`）**：`targetCwd = <targetRoot>/_ungrouped`（规范绝对路径），标记 `isUngrouped = true`，**不保留源 cwd**；写入阶段幂等 `mkdir` 递归创建。现行 `0.4.0` 仍保留源 cwd 与按路径反查工作区挂接的旧兜底，由 `G-2` / `G-5` 销账；目标设计**移除**该反查兜底。
- **同 ID 已存在**：`skip`（默认）或 `overwrite`（按调用方策略）；`importConflictMode` / `sessionPolicy` 决定。无「另存为新 ID」选项（`new-id` 仅保留在常量中）。
- **写盘前拒绝**：被覆盖的既有会话为 SQLite 托管 → `sqlite-storage`，`skip` 不写孤儿文件、`overwrite` 在写盘前以 `E_PACK_INVALID` 拒绝（ADR-0024）；覆盖但既有会话 cwd 未知 → 拒绝覆盖（安全优先）。
- **原地覆盖 vs 迁移覆盖**：既有会话 `cwd` 与 `targetCwd` 相同 → 原地恢复；不同 → 迁移覆盖（备份并移走旧位置目录，写入目标位置），结果提示「原工作区/会话 → 新工作区/会话」（ADR-0014）。
- **工作区同路径**：复用/合并，文件同名覆盖并统计；覆盖前备份。

### 4.4 谱系完整性收敛（`ADR-0026` 修订 `ADR-0014` 决策 10）

规划完成逐会话动作后、进入写盘前，对带 `parentSessionId` 的子会话按以下优先级收敛：

| 优先级 | 条件 | 结果 |
|---|---|---|
| 1 | 子会话 `origin === 'rewind'` | **放行**（B-2 本就不连带废弃旧父，不参与级联） |
| 2 | 父本次 `action ∈ {'import', 'overwrite'}` | **放行**（父会在本次写入集，目标 ID 映射后重建 `parentSession`） |
| 3 | 父本次 `action === 'skip'` **且** `existingIds.has(parentId)`（目标机可用会话集已存在父会话，且可读——`skip` 即证明其已存在） | **放行**：新子/`side`/fork 会话照常导入并挂接目标机既有父会话，不改动父会话本身 |
| 4 | 其它（父既不在本次写入集，也不在 `existingIds`） | 子会话降级为 `skip`，`reason: 'missing-parent'`，写入警告提示 |

- 现行 `0.4.0` 的 `plan-import.js` 只要父本次 `action === 'skip'` 即级联跳过所有子会话（旧 `ADR-0014 #10`），导致默认 `skip` 策略下二次增量接力时父会话新增的 `side`/`subagent`/fork 被静默跳过——由 `G-5` 销账。
- `existingIds` 由 `host/commands.js` 的 `scanExistingSessionIds()`（或 CLI 对应的会话扫描）得到，即目标机可用会话集合；仅「存在且可读」的父才放行。

### 4.5 前端 `overwrite` 二次确认防绕过门禁（SPEC v2.1，ADR-0026；现行 0.4.0 见 G-5）

- 用户选择「覆盖」冲突策略并以 `importConflictMode === 'overwrite'` 点击开始导入时：
  1. 检查当前 `(packPath, targetRoot)` 是否有**有效** `preview`（由自动预览或手动刷新获得，且其 `packPath`、`targetRoot` 与当前输入一致）；
  2. 无有效 `preview` → 必须先 `await inspect(...)` 拿到真实冲突清单（不信任 `null` 或过期预览）；
  3. 冲突数 `> 0` → 强制弹出二次确认框，用户确认后才真正发起 `importPack`；用户取消 → 中止，不写任何文件；
  4. 冲突数 `= 0` → 按既有无冲突路径继续（`skip` 策略沿用现行流程）。
- 现行 `0.4.0` 的 `client.js` 在 `preview === null` 时直接以覆盖开始导入，绕过 `ADR-0022` 的二次确认——由 `G-5` 销账。

### 4.6 暂存目录原子提交与覆盖备份回滚

- **会话**：写入 `<sessionRoot>/<projectKey(targetCwd)>/.staging-<uuid>/<id>`（`core/paths.js` 的 `projectDir` / `sessionDir`），成功后目录级 `rename` 原子提交到目标会话目录；失败删除暂存并恢复被覆盖的旧会话。
- **工作区文件**：`core/workspaces.js` 的 `restoreWorkspaceFiles()` 先写 `<target>.import-tmp-<uuid>` 再目录级 `rename`（文件级由 `core/apply-import.js` 的暂存原语与 `commitStagedDirectory` 保证）；移走旧目录的迁移覆盖保留旧目录于备份区。
- **备份**：任何覆盖前备份到 `<DSH_HOME>/dsh-pack-and-go-backup/<stamp>/sessions/...` 与 `.../workspaces/<key>/...`（相对路径保持）；备份失败则拒绝覆盖。中途失败用备份回滚已覆盖文件，不留半成品。
- **附件恢复**：`core/attachments.js` 的 `restoreAttachments()` 只恢复**实际写入**会话所引用的附件对象，内容寻址写入，不触碰无关对象。
- **`fileCount === 0` 的归组元数据工作区**（SPEC v2.1，ADR-0026；见 G-5）：导入端据 `manifest.workspaces[]` 在 `<targetRoot>/<title>` 建立/复用目录并归组对话，但**不覆盖目录内已有项目文件**，不写入任何 `files/*`。
- **`_ungrouped`**：写入阶段仅 `mkdir` 幂等创建，绝不登记进 `workspaceRegistry` / `storages/workspace.json`。
- **幂等**：四步判据与已登记复用保证重复导入不产生重复 ID / 重复登记。

### 4.7 附件恢复

`restoreAttachments()` 校验包内 `attachments/v1/{objects,file-objects,files}` 的 `sha256` 与大小；目标机已有同内容对象时复用（不覆盖无关对象）；缺失或校验失败单独报告为警告，不阻断会话主体（FR-13 / B-3）。

### 4.8 注册、状态合并与重启提示

`core/plan-import.js` 产出目标清单 → `src/host/register.js` 的 `registerWorkspaces()` 经 `workspaceRegistry.create(path, title)` / `resolveByPath(path)` 登记（`path` 必须已存在并 realpath 规范化）；`pinned` / `archived` 按 §6.3 对实际写入集合互斥合并；最后按 §6.4 判定哪些结果需要提示用户手动重启 DSH。

### 4.9 导入侧行为决策树

```mermaid
flowchart TD
  I0["用户选定 .dshpack 与 targetRoot（自动预览）"] --> V1["verify：ZIP 完整性 / 路径穿越拒绝 / 1 GiB·4 GiB 门禁 / schemaVersion=2 双向兼容 / 源 sessionFormat 过高拒绝 / targetRoot 校验"]
  V1 --> V1a{"校验失败？"}
  V1a -- "是" --> VE["中文原因+影响+下一步；不写盘"]
  V1a -- "否" --> T1["planImportTargets：四步落点；存在未分组会话 → 先预留 <targetRoot>/_ungrouped"]
  T1 --> T2["并列输出：侧栏标题（导入 N）与物理目录 (n)；未分组单列"]
  T2 --> P1["planImport：工作区会话 → targetCwd；无 workspaceKey → _ungrouped 且 isUngrouped"]
  P1 --> P2{"同 ID 已存在？"}
  P2 -- "否" --> P5["action = import"]
  P2 -- "是" --> P3{"既有会话是 SQLite 或 cwd 未知？"}
  P3 -- "是且策略为 overwrite" --> P3e["写盘前整包拒绝：E_PACK_INVALID（零磁盘写入）"]
  P3 -- "是且策略为 skip" --> P4a["action = skip（不写孤儿文件）"]
  P3 -- "否" --> P4{"冲突策略？"}
  P4 -- "skip（默认）" --> P4a
  P4 -- "overwrite" --> P4b["action = overwrite（原地或 migrateFrom 迁移覆盖）"]
  P5 --> L1["谱系完整性收敛"]
  P4a --> L1
  P4b --> L1
  L1 --> L2{"子会话 origin=rewind？"}
  L2 -- "是" --> L5["放行"]
  L2 -- "否" --> L3{"父本次写入（import/overwrite）？"}
  L3 -- "是" --> L5
  L3 -- "否" --> L4{"父本次 skip 且 existingIds.has(parentId)？"}
  L4 -- "是" --> L5
  L4 -- "否" --> L4a["子会话降级 skip，reason: missing-parent，写入警告"]
  L5 --> W1{"overwrite 且当前无有效 preview 或冲突数>0？"}
  W1 -- "是" --> W1a["先 await inspect；冲突数>0 强制弹二次确认；取消则中止"]
  W1 -- "否" --> S1
  W1a --> S1["restore-sessions：暂存 .staging-uuid → 目录级 rename；覆盖前备份"]
  S1 --> S2["restore-attachments：仅恢复实际写入会话引用对象"]
  S2 --> S3["restore-workspaces：restoreWorkspaceFiles；只读/收紧目录写前解锁；深→浅恢复目录权限"]
  S3 --> S4["register：workspaceRegistry 登记 / CLI workspace.json；_ungrouped 绝不登记"]
  S4 --> S5["组织状态互斥合并（仅实际写入集合 W）；原子写 workspace.json"]
  S5 --> S6{"失败/取消？"}
  S6 -- "是" --> S6a["删除暂存 + 用备份回滚已覆盖文件；E_TASK_CANCELLED / MoverError"]
  S6 -- "否" --> S7["done：结果列示侧栏标题/物理目录/未分组；按 §6.4 提示是否需重启 DSH"]
```

| 阶段 | 输入 | 输出 / 副作用 | 失败语义 |
|---|---|---|---|
| 1. `verify` | 包 buffer、`targetRoot`、目标平台 | 校验通过的 manifest 与条目索引；不信任的包在写盘前拒绝 | `E_PACK_INVALID` / `E_MANIFEST_*` / `E_PACK_TOO_LARGE` / `E_SESSION_VERSION_UNSUPPORTED`；不写盘 |
| 2. `planImportTargets` | manifest、`targetRoot`、`registeredPathKeys`、`exists` / `existsNonEmpty` | 四步判据目标、`_ungrouped` 预留、侧栏名与物理目录并列、冲突/转换清单 | 纯函数抛错即中止，无副作用 |
| 3. `planImport` | 目标、包内会话、目标既有会话、策略 | 逐会话动作（`import`/`skip`/`overwrite`）、`targetCwd`、警告 | SQLite 覆盖 / 未知 cwd 覆盖在写盘前拒绝 |
| 4. 谱系完整性收敛 | 逐会话动作、子会话 `origin` / `parentSessionId`、`existingIds` | 放行或降级 `skip`（`missing-parent`）并告警 | 仅降级并告警，不中止无关会话 |
| 5. 前端确认门禁 | `importConflictMode`、`preview`、`packPath`、`targetRoot` | 必要时自动 `inspect` 并强制二次确认 | 用户取消 → 不调用导入 |
| 6. 暂存提交与回滚 | 包内条目、闭包附件、备份根 | 会话/附件/工作区落盘，覆盖前备份，失败回滚 | 删除暂存 + 从备份恢复；返回错误与已回滚说明 |
| 7. 注册与状态合并 | 目标工作区、实际写入会话集合 W、manifest 组织状态 | `workspaceRegistry` / CLI `workspace.json` 登记；`pinnedSessionIds` / `archivedSessionIds` 互斥合并；重启提示 | 原子写；失败不留“会话已导入但状态半写入” |

> 上述 7 阶段与 `IMPORT_STAGES`（`verify → preflight → restore-sessions → restore-attachments → restore-workspaces → register → done`）的对应：阶段 2–5 属于 `preflight` 规划与确认；阶段 6 对应 `restore-sessions`、`restore-attachments`、`restore-workspaces`；阶段 7 对应 `register` 与 `done`。阶段名本身不增删不改名（兼容契约）。

---

## 5. 单趟会话重绑定管道（Single-Pass Rebind Pipeline）与跨版本重建

### 5.1 Zstd 多帧结构与会话日志

会话日志文件由**多个 Zstd 帧**顺序拼接：首帧是 `SessionHeader`（JSON，一行）；后续若干帧是事件记录（每帧解压后为若干行 JSON 文本）。帧可独立解压，因此「只改某几行、其余原样」在帧粒度上可行。`src/core/zstd-frames.js` 提供帧扫描（`scanFrames` 语义：识别帧边界、decompressed size、checksum 标志与原始字节切片）与单帧解码/编码；写回时保持帧头/checksum 标志一致，事件按行边界（默认 1 MB 行边界）重压。

### 5.2 `rebindSessionBuffer(buffer, options)` 单趟架构（Phase 3 目标；现行 `0.4.0` 为多轮分散改写，见 `G-4` 后半）

```mermaid
flowchart LR
  A["输入 buffer（Zstd 多帧）"] --> B["scanFrames：一次扫描帧边界"]
  B --> C["首帧解压：SessionHeader 校验"]
  C --> D{"需要改写 R-1 cwd？"}
  D -- "是" --> D1["改 header.cwd → targetCwd"]
  D -- "否" --> E["其余 8 字段 V-5 原样；序列化 header JSON"]
  D1 --> E
  E --> F["顺序解压事件帧 → 按 \\n 切行为行切片"]
  F --> G{"行内容快速子串预筛：含旧根/源分隔符/auto 等候选？"}
  G -- "否 / 无变化" --> V["复用原始 UTF-8 字节切片（VERBATIM 零漂移）"]
  G -- "可能命中" --> H["单趟应用改写：R-4/R-5/L-1/R-6/R-7 + L-2~L-4 两阶段三件套判定"]
  H --> I{"行是否变化？"}
  I -- "否" --> V
  I -- "是" --> J["记入新行序列"]
  V --> J
  J --> K{"全会话有变化？"}
  K -- "否" --> Z["零拷贝返回原 buffer（字节不变）"]
  K -- "是" --> L["按 1 MB 行边界重压事件帧；继承 checksum 标志"]
  L --> M["解回验证：帧数与行数一致；返回新 buffer"]
```

**规范（目标行为）**：

1. **一次 `scanFrames`**：由 `src/core/zstd-frames.js` 定位每帧原始切片与解压尺寸，不做多轮扫描。
2. **Header 单帧处理**：只解压首帧；校验 `version` 与必需字段（`E_SESSION_HEADER_INVALID` / `E_SESSION_VERSION_UNSUPPORTED`）；仅 `cwd` 按 `R-1` 需要时改写，其余 8 字段（`version`、`id`、`createdAt`、`isSeeded`、`delegationDepth`、`origin`、`agentPreset`、`parentSession`）按 `V-5`/`B-2` 保留（`parentSession` 仅在显式传入映射时改写）。
3. **事件帧顺序解压**：按 `\n` 切成**原始 UTF-8 行切片**；先做快速子串预筛（仅当行中可能出现旧根路径、分隔符或 `auto` 相关词时才解析与改写）。
4. **命中行单趟改写**：一次 `JSON.parse` 后在同一趟内应用 `R-4`（`working-directory/change.data.cwd`）、`R-5`（`workspace-root/change.data.cwd`）、`L-1`（剥离 `workspace-root/change.data.host`）、`R-6`（`deliverables/presented` 相对 POSIX）、`R-7`（`tool/call` 与 `tool/result` 的 `meta.cwd`，含同词表的 `tool/ptc-dispatch` 若出现）；`L-2`~`L-4` 采用两阶段内存判定——先识别 `permission/preset = 'auto'` 及**伴随**的 `sandbox/mode`、`approval/policy`，再统一归一化为 `workspace-write` / `workspace-write` / `ask`（非伴随的显式用户策略不改）。其中 `event.payload` 无变化的行与未命中行直接复用原始 UTF-8 切片。
5. **`VERBATIM` 零漂移**：`V-1`~`V-4` 的所有对话表面事件、工具 `arguments`/结果文本/`stdout`/`stderr`、压缩/图片卸载事件与未知事件在**字节级**保持（未命中/未变化行原样复用原始切片；命中行只改上述结构化字段，不改同事件其它字段）。
6. **全会话无变化 → 零拷贝**：直接返回原 `buffer`（同引用或同字节），不重压不重写。
7. **有变化 → 重压并验证**：按 1 MB 行边界重压事件帧（首帧 Header 单独重压），继承每帧 checksum 标志（`frameChecksumFlag`），解回验证帧数与行数一致后返回新 buffer；验证失败抛 `E_SESSION_FRAME_INVALID`。
8. **兼容薄包装**：既有导出函数 `rewriteSessionHeader`、`rewriteSessionCwd`、`rewriteSessionWorkingDirectories`、`rewriteSessionFileReferences`、`normalizeSessionAgentState` **保留原签名与语义**，Phase 3 改为委托 `rebindSessionBuffer` 的兼容薄包装（接口只增不删不改义）；`rewriteSessionCwdFile` 与 `repairSessionFileReferences` 同样复用该管道。现行 `0.4.0` 的 `src/core/session-rewrite.js` 仍逐项分散改写、多轮编解码，属 `G-4` 后半差项。

### 5.3 映射与改写口径细节

- **映射生成**：`旧工作区根 → targetRoot/<标题>`（分隔符按目标平台；`win32` 比较忽略大小写）；源根外或源根缺失的路径回落目标工作区 `cwd`；未分组会话整条重绑定到 `<targetRoot>/_ungrouped`。历史消息正文不改写（`E-1`）。
- **Header `cwd`**：R-1 决定目标 `targetCwd`；`R-2` 用新 cwd 重算 `projectKey(cwd)` 并落目标 `sessionRoot`（`src/core/paths.js`）。
- **`working-directory/change` / `workspace-root/change`**：`data.cwd` 随映射改写（R-4 / R-5）；`workspace-root/change` 的 `data.host` 在跨客户端/重定位导入时一律剥离（L-1，G-1 修订触发条件）。
- **`deliverables/presented`**：`files[].path` 改为工作区相对 POSIX 路径（R-6），目标机可点击打开；CLI `repair` 对既有绝对路径做同等修复（`repairSessionFileReferences()`）。
- **`meta.cwd`**：`tool/call` / `tool/result` 的 `data.meta.cwd` 映射到目标会话 cwd（R-7）；`arguments` / `message` 不改。
- **`repair` 语义**：CLI `repair` 支持 `--dry-run` 与 `--session <id>`；对已导入会话修复失效绝对路径（最长后缀交付物修复策略：用目标工作区根替换可识别的最长源根后缀），沿用同一本地化口径；`preserveHostOnInPlaceRepair` 只用于源码同实例原地修复场景，**不**扩大到跨客户端/重定位导入。

### 5.4 `LOCALIZE_ENV` 跨客户端统一触发条件（`G-1`）

- **触发**：凡「跨客户端 / 重定位」——源与目标平台不同、安装形态/客户端/实例/`DSH_HOME`/机器不同，或目标落点/工作目录与源路径不同（含同 OS 跨机如 Windows 台式机 → Windows 笔记本、同机换目录/换 `DSH_HOME`）——一律：
  1. 剥离 `workspace-root/change.data.host`（L-1），回落目标本机执行，不把 `host.cwd` 当本机路径；
  2. `permission/preset = 'auto'` 及伴随的 `sandbox/mode = 'danger-full-access'`、`approval/policy = 'never'` 归一化为 `permission/preset = 'workspace-write'`、`sandbox/mode = 'workspace-write'`、`approval/policy = 'ask'`（L-2/L-3/L-4 三件套一致口径；非 `auto` 的显式策略不改）；
  3. `repair` 对已导入会话沿用同一归一化口径。
- **不触发**：仅当源与目标在同一客户端/同一实例/同一机器/同一 `DSH_HOME` 且落点与工作目录完全等价（原生原地场景），允许字节保真。
- **现行 0.4.0 差项**：`LOCALIZE_ENV` 仍以 `source.platform !== targetPlatform` 为条件（`G-1`），由 Phase 3 改为上述统一判定。

### 5.5 跨版本重建路径（历史格式 `v0–v3`）

- **Host**：`src/host/rebuild.js` 的 `rebuildSessionViaService({ sessionPersistence, sourceId, newId?, newCwd?, createdAt?, logger? })`——旧格式会话由 `sessionPersistence.open(id, 'read')` 读取（后端在内存中完成历史格式迁移并返回当前逻辑事件），`stat()` 保留源 `isSeeded` / `delegationDepth` / `origin` / `agentPreset`，`parentSession` 仅在显式传入时覆盖；再以 `create(新 header { version: 4, id, cwd, parentSession })` + `append(events)` 交给官方后端写回 v4。这样不手写旧格式 zstd 帧，跨版本由宿主迁移链保证正确；格式过旧/目标不支持时抛 `E_SESSION_VERSION_UNSUPPORTED` / `E_REBUILD_FAILED`。
- **CLI**：离线导入不复刻迁移链；旧格式会话文件落盘到目标 `sessionRoot`，由目标宿主下次打开时**懒迁移**为当前格式（写入内容保持原格式字节；仅在需要重绑定时使用 `rebindSessionBuffer` 对 v4 帧操作）。
- **导出**：导出不升级会话格式（V-5：`version` 值不改）；目标 DSH 过旧时导入端按 `E_SESSION_VERSION_UNSUPPORTED` 拒绝并提示升级。

---

## 6. 工作区登记、组织状态互斥合并与宿主生效机制

### 6.1 Host 与 CLI 双路径

- **Host**：`workspaceRegistry.list()` / `resolveByPath(path)` / `create(path, title?)` / `get(id)`；`Workspace` 记录 `{ id, path, title, createdAt, updatedAt, sessionIds, ... }`，`path` 经 `fs.realpath` 规范化；`registerWorkspaces()` 在登记时复用已有路径记录、不重复创建。
- **CLI**：直接读改写 `<DSH_HOME>/storages/workspace.json`（`tables.workspaces`、`global.workspaceIds`、`global.pinnedSessionIds`、`global.archivedSessionIds`）；现行 `src/cli/index.js` 的 `updateWorkspaceRegistry()` 处理登记。
- **目标设计（Phase 3，G-3/G-5）**：两者共享拟抽离的 `src/core/workspace-state.js` 纯 Node 合并层（登记合并 + 组织状态互斥合并 + 原子读写），CLI 走 `<file>.tmp-<pid>-<uuid>` 临时文件 + `rename` 原子替换；Host 的写入继续经 `workspaceRegistry` 服务语义（`create` / `pinSession` / `archiveSession` 等），以同一互斥不变量为准。

### 6.2 `_ungrouped` 绝不登记双保险

1. `planImportTargets()` 先在 `reserved` 中预留 `<targetRoot>/_ungrouped`（用户同名工作区顺延 `_ungrouped (1)`）；
2. 写入阶段仅幂等 `mkdir` 创建该真实目录；`registerWorkspaces()` 与 CLI 的 `updateWorkspaceRegistry()` 只登记 `planImportTargets()` 的 `targets`（有 `workspaceKey` 的工作区），**禁止**登记 `_ungrouped`；并**移除** `commands.js` 对无 `workspaceKey` 会话按 `targetCwd` 反查工作区挂接的旧兜底逻辑（G-2/G-5）。

结果：会话头 `cwd` 是 `isAbsolute` 且真实存在的目录，可打开续写；目标 `workspaceRegistry` 无该目录记录，会话在侧边栏保持「未归入工作区」独立视图，后续登记工作区也不会吞并它。

### 6.3 `pinnedSessionIds` / `archivedSessionIds` 互斥原子合并（SPEC v2.1；现行 0.4.0 见 G-3 / G-5）

遵守 `@deepseek-ai/dsh-workspace` 不变量：`global.pinnedSessionIds` 与 `global.archivedSessionIds` **互斥**；归档会话移除置顶但保留在 `workspace.sessionIds` 中。

设 `W` 为本次**实际写入**的会话 ID 集合（`action ∈ {'import', 'overwrite'}`；`skip` 不进入 `W`）：

```text
for id in W:
  if manifest.session(id).archived === true:
      archivedSessionIds.add(id); pinnedSessionIds.delete(id)
  else if manifest.session(id).pinned === true:
      pinnedSessionIds.add(id); archivedSessionIds.delete(id)
  else:
      pinnedSessionIds.delete(id); archivedSessionIds.delete(id)
```

- 仅对 `W` 做增删；目标端其它无关会话与所有 `skip` 会话的成员关系**绝不触碰**；
- 输入同时 `pinned: true` 与 `archived: true` 时以 `archived` 为准（归档优先）；
- 旧包缺字段按 `false`：即对本次写入的新会话，若两个字段皆缺省则确保不在两集合（新 ID 本就不在）；
- 原子性：CLI 先写 `<workspace.json 同目录>/.tmp-<pid>-<uuid>`（或 `<file>.tmp-<pid>-<uuid>`）再 `rename` 覆盖；写入失败不留下半写文件；与 `register` 阶段同属导入原子单元，失败回滚不出现“会话已导入但组织状态半写入”；
- Host 通过 `workspaceRegistry` 的 `pinSession` / `unpinSession` / `archiveSession` / `unarchiveSession`（或等价快照写回）执行同一算法；`Workspace.sessionIds` 成员关系独立，不因归档而删除会话。

### 6.4 宿主生效与精准重启提示判定矩阵

| 导入内容 | 写入后是否需要重启 DSH 才可见 | 依据 |
|---|---|---|
| 新工作区（含空文件夹工作区）/ 新会话（目标机此前无该 ID） | 由宿主服务广播/激活后尽量立即可见；`registerWorkspaces()` 经 `workspaceRegistry` 创建并 `attachSession` 后通常在侧边栏出现；若未激活则提示用户刷新或重启 | FR-12：尽量立即生效 |
| 覆盖目标机**已打开**的会话（同 ID `overwrite`） | **必须提示重启 DSH**：DSH 内存中的会话与启动索引不会因覆盖自动刷新 | FR-12 |
| 迁移覆盖（既有会话 cwd 改变，旧位置目录被移走） | **必须提示重启 DSH** 后新位置才出现在左侧；结果逐项提示「原工作区/会话 → 新工作区/会话」 | FR-12 |
| 空工作区 | 同新工作区：`registerWorkspaces()` 后尽量可见；若宿主未激活则提示重启 | FR-12 |
| 置顶 / 归档状态变更 | 若目标 UI 未即时刷新，结果中明确说明「重启 DSH 后可看到」；不擅自重启 | FR-12 / §5.2 |
| 仅新增未分组会话（`_ungrouped`） | 不登记工作区；会话 ID 新则尽量立即可见，结果独立列示落点，不写「归入某工作区」 | FR-8 / FR-12 |
| 附件恢复 | 随会话可见；无需额外重启提示 | FR-13 |
| 任何情况 | **绝不擅自重启 DSH**；必须重启时用中文明确提示用户手动操作 | FR-12 |

---

## 7. 跨平台文件系统转换与 3×3 权限设置规则矩阵

### 7.1 路径净化、大小写消歧、长路径与符号链接

- **路径净化 `sanitizeRelativePath(relative, platform)`**：对路径**每一段**（含目录段）生效；Windows 下 `? * : " < > |` 与控制字符替换为 `_`；保留设备名（`CON`、`PRN`、`AUX`、`NUL`、`COM1`–`COM9`、`LPT1`–`LPT9`，含带扩展名形式）加前缀/后缀逃避；去掉段尾点与空格；单段超过 255 字节按 UTF-8 边界截断并保留扩展名。返回 `{ path, conversions[] }`；每处转换附带 `{ from, to, kind: 'renamed' }`。
- **目录级大小写冲突消歧**：在不区分大小写的目标（`win32`、默认 `darwin`）上，每个目录维护 `Map<小写名, 实际名>`；后出现者追加 ` (n)`（` (1)`、` (2)`…，半角），记 `kind: 'case-collision'`。`core/preflight.js` 的 `detectCaseCollisions()` 用于导出预检的同口径报告；`core/path-map.js` 的 `safeDirName()` 用于目录段安全化。
- **Windows 长路径**：目标 `win32` 且完整目标路径 `> 240` 字符的条目跳过写入，记 `kind: 'path-too-long'` 并写入警告（不静默丢弃）；不尝试自行改造系统长路径开关。
- **符号链接**：导出侧——指向工作区根之外的链接记 `symlink-outside`，不打包；悬空/损坏链接记入跳过；**目录软链**跳过（不递归展开，防环与越界）；**区内文件软链**默认解引用为普通文件打包（内容并入，目标端不保留链接属性），并记 `conversions` 的 `symlink` 相关转换；用户可选的“保留链接/跳过”策略在预检中以风险清单体现，默认策略以“不丢内容、不越界”为准。
- **文件名编码**：统一 UTF-8；无法解码的 zip 条目名报告为跳过。

### 7.2 `hasValidShebang(buffer)` 纯内存 O(1) 判定（SPEC v2.1，ADR-0026；现行 0.4.0 无，见 `G-6`）

仅当 `targetPlatform !== 'win32'`、`sourcePlatform === 'win32'`（或未知源）且该文件原本**无** exec 位（`(fileMode & 0o111) === 0`）时，对已在内存中的 `file.data` 执行：

1. `buffer.length >= 4` 且 `buffer[0] === 0x23`（`#`）、`buffer[1] === 0x21`（`!`）；
2. 首行（至首个 `\n`（`0x0A`）或最多前 **128** 字节窗口，取先到者）内**不含 `0x00`**（NUL，排除二进制误判）；`#!` 本身出现在窗口内；
3. 跳过 `#!` 之后的可选空白（空格/制表符），紧随的字节必须是 `/`（`0x2F`），且 `/` 后须紧跟至少 1 个非空白解释器路径字符——如 `#!/bin/sh`、`#!/usr/bin/env bash`、`#!/usr/bin/env python3`、`#! /usr/bin/node` 均命中；`#!sh`、`#! /`（后面无路径）等不命中。

判定是纯内存 O(1)（最多读 128 字节），不落临时文件、不做系统调用；命中后施加 `chmod(target, 0o755)`，并记录 `modes.applied++`、`modes.inferredExec++`、`conversions` 追加 `{ kind: 'inferred-shebang-exec', from, to, mode: '0755' }`（100% 可追溯）。**`POSIX → POSIX` 不做 Shebang 改写**：严格按源包真实 `mode & 0o777` 保真（源端刻意 `0644` 的脚本保持 `0644`）。

### 7.3 3×3 权限设置规则矩阵（SPEC v2.1，ADR-0026 扩展 ADR-0016；现行 0.4.0 见 `G-6`）

**POSIX 目标恢复的始终是低 9 位 `mode & 0o777`**；POSIX 目标执行权限恢复时若源 `mode & 0o7000 !== 0`，额外计 `modes.strippedSpecialBits++`（`setuid 0o4000` / `setgid 0o2000` / `sticky (0o1000)` 一律剥离，POSIX 目标绝不落地特权位）；Windows 目标忽略 POSIX 权限，统一归入 `modes.ignoredOnWin32` 不重复计入 `strippedSpecialBits`。

| 源 → 目标 | 普通非可执行文件 | 源带 exec 位文件 `(mode & 0o111) !== 0` | `#!` Shebang 文本脚本（源无 exec 位） | 特权位 `mode & 0o7000` | 目录（两阶段） | 覆盖已存在只读文件（如 `.git/objects/**` `0444`） | 合并进收紧目录（`0500`/`0555`） | `chmod` 失败 |
|---|---|---|---|---|---|---|---|---|
| **POSIX → POSIX** | 按源 `mode & 0o777` 恢复（不推断 Shebang） | 按源 `mode & 0o777` 恢复（源端 `0755` 保持 `0755`） | **不推断**：按源真实 mode 保真（源 `0644` 保持 `0644`） | 取低 9 位；剥离特权位并计 `strippedSpecialBits` | 两阶段：先建可写 → 写完 → 深→浅按包内目录条目 `mode & 0o777` 恢复；剥离特权位 | 先 `copyFile` 备份 → 只读则临时 `chmod(target, 0o600)` → `writeFile` → 施加矩阵最终 mode | 已存在祖先目录缺少 owner `rwx` 时临时 `chmod(dir, (st.mode & 0o777) \| 0o700)`，最终 `dirMode`（包内有目录条目取 `mode & 0o777`，否则保留原 `st.mode & 0o777`）压入深→浅恢复队列 | 仅 warning，不阻断；计入 `modes.failed` / `modes.dirsFailed` 并写进转换报告 |
| **win32 / 未知源 → POSIX** | **不 `chmod`**，保持目标机默认 `0o666 & ~umask`（通常 `0644`） | **强制归一化 `chmod(target, 0o755)`**（绝不透传 Windows libuv 合成的 `0o100777`；杜绝 `0777`） | `hasValidShebang` 命中 → `chmod(target, 0o755)`；`modes.applied++`、`modes.inferredExec++`；`conversions` 记 `kind: 'inferred-shebang-exec'` | 同上，恢复仅低 9 位；源特权位计 `strippedSpecialBits` | 目标目录按规划创建；`win32` 源目录 mode 不是权限事实，不据此恢复；收紧目录仍按解锁规则处理 | 同上：备份 → POSIX 只读（`(st.mode & 0o200) === 0`）临时 `chmod(0o600)` → `writeFile` → 施加最终 mode（带 exec 位 0755 / 普通默认） | POSIX 目标已存在祖先目录缺 owner `rwx` 时临时补 `0o700`，写完后**仅恢复目标原目录的 `st.mode & 0o777`**（绝不采信 `win32` 包内目录条目的合成 `0766` mode） | 仅 warning，计入 `modes.failed` / `modes.dirsFailed` |
| **任意源 → win32** | **不 `chmod`**；路径合法性净化；普通文件按 Windows 默认语义落盘 | **不 `chmod`**；带 exec 位条目聚合 `modes.ignoredOnWin32++` | **不推断**（目标为 win32）；不 `chmod` | 不 `chmod`；特权位天然不落地，统一归入 `modes.ignoredOnWin32`（不重复计 `strippedSpecialBits`） | 不 `chmod`；目录正常创建；带受限权限位的条目聚合 `ignoredOnWin32++` | 若目标文件带 `FILE_ATTRIBUTE_READONLY`：备份后先 `chmod(target, 0o666)` 清除只读位 → `writeFile` → 不再恢复 POSIX 权限（保持默认） | 收紧目录在 Windows 上由 ACL 决定，不做 POSIX `chmod`；如需写前解锁仅针对只读属性，不强行改变 ACL | 忽略（不调用 `chmod`），不计 `failed`；汇总一行输出 |

**汇总与成员口径**：

- `modes = { applied, failed, dirsApplied, dirsFailed, inferredExec, ignoredOnWin32, strippedSpecialBits }`（均为非负整数计数；`applied` 为文件 `chmod` 成功数（含 Shebang 赋权），`dirsApplied` / `dirsFailed` 为第二阶段目录恢复成功/失败数，`failed` / `dirsFailed` 同时记警告并写入报告）。
- `* → win32` 的「忽略 POSIX 权限」不逐文件刷屏：对带 exec 位（`(fileMode & 0o111) !== 0`）或带受限权限位（源 mode 非默认 `0644`/`0666` 或含特权位）的条目聚合计数，转换报告/结果输出**一行汇总**（如 `Windows 目标忽略 N 项 POSIX 权限（已记录）`）。
- **只读与收紧目录解锁（POSIX 目标，G-6）**：写入目标前，对 `<targetRoot>` 之内已存在的每个祖先目录检查 `(st.mode & 0o700) !== 0o700` 时补 owner `rwx` 并压入恢复队列；已存在文件在 `copyFile` 备份之后，若只读（POSIX `(st.mode & 0o200) === 0`；Windows `FILE_ATTRIBUTE_READONLY`）先临时 `chmod(target, 0o600)`（Windows `0o666`）再 `writeFile`；写完（或第二阶段）恢复矩阵规定的最终 mode / 清除只读后的默认属性。这样覆盖 `.git/objects/**` `0444` 或合并进 `0500`/`0555` 目录不再 `EACCES`/`EPERM`，且最终权限与备份一致。
- **100% 零静默丢弃的转换报告契约**：每一次重命名（`renamed`）、大小写消歧（`case-collision`）、长路径跳过（`path-too-long`）、越界/损坏/目录软链跳过、文件软链解引用、Shebang 推断（`inferred-shebang-exec`）、权限恢复/失败、Windows 目标忽略计数都进入 `conversions` 与汇总 `modes`，随预览与导入结果返回；报告只含路径与计数、不含文件内容。

---

## 8. Host-Client 通信协议、长任务注册表与前端交互状态机

### 8.1 双通道协议（ADR-0008 / ADR-0011 / ADR-0021）

- 纯 JS 插件**不使用** Typert `@Remote`。
- **主通道**：Host 经 `connection.fetch.register` 注册 `POST /api/mover/exec`（不依赖会话上下文、不写会话日志，请求体上限 **32 MiB**）。请求体 `{ action, params?, taskId?, cursor? }`；响应 `{ ok, result? , error? }`。
  - **同步短操作**：`list` / `find` / `size` / `inspect`——在 32 MiB 请求内直接返回；`inspect` 只读中央目录与 manifest。
  - **异步长任务**：`task.start` / `task.poll` / `task.cancel`（`export` / `import` 等预计 >2 s 的操作走任务通道）；`task.start` 立即返回 `{ taskId }`。
- **兜底通道**：`ctx.commands.register('mover', ...)` → `createMoverCommand(deps)` / `handleMover(deps, invocation)`；exec 路由不可用时 Client 回退到 `ctx.remote.commands.execute()`；`tokenizeMoverInput()` / `parseMoverArgs()` 解析命令文本；既有 `action`（`export`/`import`/`repair`/`list`/`find`/`size`/`inspect` 等）只增不删不改义。
- **错误**：路由统一捕获 `MoverError`，经 `describeError()` 转为 `{ code, title, next, message }`；非 `MoverError` 归一为 `E_UNKNOWN`。

### 8.2 长任务注册表 `src/host/task-registry.js`

- `createTaskRegistry({ ttlMs = 30 * 60_000, now })` → `{ start, poll, cancel, list, dispose }`；进程内存态，DSH 重启即丢——客户端收到 `E_TASK_NOT_FOUND` 后提示重新发起（不假装完成）。
- 状态机：`TASK_STATUS = ['running', 'success', 'error', 'cancelled']`。
- `start({ kind: 'export'|'import', title, run })` → `{ taskId }`；`run({ onProgress, signal })` 在后台执行，`onProgress` 写入的帧追加到任务帧序列（`src/core/progress.js` 的 `createProgressEvent()` 构造）。
- `poll(taskId, cursor)` → `{ status, frames, nextCursor, result?, error? }`：**游标单调**，只返回 `cursor` 之后的增量帧；重复 poll 幂等；Client 500 ms 轮询；首帧 ≤300 ms（任务 `start` 后立即推一帧 running）。
- `cancel(taskId)` → `{ cancelled }`：置 `cancelled` 并 `abort()`（`AbortController`）；命令层在检查点抛 `MoverError(ERROR_CODES.TASK_CANCELLED)`；已原子提交的单元保留，未完成暂存清理，任务可重试。
- TTL 30 分钟：终态任务的帧与结果在 TTL 内可重复读取（客户端重连/刷新后可恢复展示）；过期后 `poll` 返回 `E_TASK_NOT_FOUND`；`dispose()` 释放资源。

### 8.3 进度帧固定 JSON 契约（`src/core/progress.js`）

```json
{
  "taskId": "export-<uuid>",
  "stage": "scan|preflight|pack-sessions|pack-workspaces|verify|restore-sessions|restore-attachments|restore-workspaces|register|done",
  "status": "running|success|error|cancelled",
  "done": 3,
  "total": 10,
  "bytesDone": 1024,
  "bytesTotal": 4096,
  "message": "正在扫描",
  "error": { "code": "E_PACK_INVALID", "title": "…", "next": "…", "message": "…" }
}
```

- `ALL_STAGES = [...EXPORT_STAGES, ...IMPORT_STAGES]`；`PROGRESS_STATUS` 取值如上；`createProgressEvent()` 构造、`progressPercent()`（`success` 恒为 100）、`serializeProgress()` / `parseProgress()` 往返；不合契约抛 `E_PROGRESS_INVALID`。`error` 字段携带 `describeError()` 结果。阶段名不增删不改名（兼容契约）。

### 8.4 Client UI 落点与前端交互状态机（`src/client/client.js`）

- **落点**：`sidebar.footer.action`（侧边栏底部入口）+ `shell.overlay`（`id: 'mover-overlay'` 可拖动浮层）+ `settings.section`（兜底）。零构建单文件、无打包器依赖、i18n 中文（附英文 locale）。
- **导出状态机**：`selection`（工作区行/对话/未分组/归档显式勾选）→ 派生 `M`（被选会话关联的已登记工作区数）与 `N`（已选对话数）；`userTouchedIncludeFiles` 记录用户是否手动切换过 `includeFiles`；`includeFiles` 三态（置灰 / 首次自动开启并防抖估体积 / 手动记忆态）；摘要栏三态文案直接由 `(includeFiles, M, N, X)` 计算；`estimate` 防抖 250–300 ms 调 `size`；开始打包经 `task.start('export')` + 500 ms `task.poll` 驱动进度条与取消。
- **导入自动预览防抖状态机（SPEC v2.1，ADR-0026；现行 0.4.0 需手动点击，见 G-5）**：

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Debouncing: packPath 或 targetRoot 变更
  Debouncing --> Debouncing: 250 ms 内再次变更（重置计时器）
  Debouncing --> Inspecting: 250 ms 到期
  Inspecting --> Inspecting: 发起请求（seq = ++reqSeq，记录 key = packPath|targetRoot）
  Inspecting --> Fresh: 响应 seq === reqSeq 且 key 仍匹配 → preview 有效
  Inspecting --> Stale: 响应 seq !== reqSeq 或 key 已变 → 丢弃过期响应
  Stale --> Idle
  Fresh --> Debouncing: 路径/目标再次变更
  Fresh --> Inspecting: 手动刷新按钮
  Fresh --> ConfirmingOverwrite: overwrite 且发起导入、冲突数 > 0
  Fresh --> Starting: overwrite 无冲突，或 skip 策略
  Idle --> Inspecting: overwrite 发起导入但无有效 preview → 先 await inspect
  Inspecting --> ConfirmingOverwrite: 自动 inspect 返回冲突数 > 0
  Inspecting --> Starting: 自动 inspect 返回冲突数 === 0
  ConfirmingOverwrite --> Starting: 用户确认
  ConfirmingOverwrite --> Idle: 用户取消（不写盘）
  Starting --> Polling: task.start('import') 成功
  Polling --> Done: 终态 success / error / cancelled
  Done --> Idle: 结果展示（侧栏名/物理目录/未分组/重启提示）
```

  - **请求序号丢弃过期响应**：每次 `inspect` 递增 `reqSeq` 并以 `packPath + '\0' + targetRoot` 为键；响应仅在 `seq === reqSeq` 且键与当前输入一致时写回 `preview`；否则丢弃（避免旧包/旧目录的预览被当成当前有效预览）。
  - **`overwrite` 强制二次确认闭环**：`preview` 只对与其 `packPath`、`targetRoot` 完全匹配的当前输入有效；发起导入时若 `importConflictMode === 'overwrite'` 且无有效 `preview`，必须先 `await inspect`；冲突数 `> 0` 一律强制弹确认框（无论预览是自动还是手动得到），用户取消则停在 Idle 不触发 `task.start`。`preview === null` 绝不作为跳过确认的理由。
- **结果展示**：成功/失败均显示中文摘要（成功：路径、大小、耗时、`skippedWorkspaces`、`conversions` 计数、未分组落点与「不创建侧栏工作区」说明、重启提示；失败：`describeError()` 的 code/title/message/next）。

---

## 9. 宿主 Cordis 服务契约与已知演进边界

> 本节完整保留并更新原 `DESIGN.md` §4 已核实的 DSH Cordis 服务签名、路径来源约定与通信/进度/规划/任务注册表契约。核实历史：**2026-11-10** 用 `cordis_inspect_query` 核实于 DSH **0.2.2-rc.1**；**2026-11-23** 在 **0.2.2-rc.5** 复验通过；**2026-12-14** 在 **0.3.0-rc.1** 复验通过（见 `docs/compat/reports/detect-0.3.0-rc.1.md` 与 `fix-0.3.0-rc.1.md`）；**2026-12-22** 在 **0.3.0-rc.4** 复验通过（见 `docs/compat/reports/detect-0.3.0-rc.4.md`）；**2026-12-28** 在 macOS 真实宿主 **0.4.0-rc.1** 复验并完成轨道 β 适配（见 `docs/compat/reports/detect-0.4.0-rc.1.md` 与 `fix-0.4.0-rc.1.md`）。来源：当前 Host 的 `Service.listService`（host）与 npm tarball 源码；实现时仍须在目标 Host 上以运行时 `ctx.get()` 校验，不同 DSH 版本可能有差异，不使用未在本文列出的方法。
>
> 接口记录与 `WATCH_PACKAGES` 契约包（[UPSTREAM-COMPAT.md](UPSTREAM-COMPAT.md) §2，**17 个契约包**，含 0.3.0 新增的 `@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-working-directory`、`@deepseek-ai/dsh-session-persistence-sqlite` 三个契约源包）一一关联；上下文载体的权威归类见 [SPEC.md](SPEC.md) §1.2；巡检命令与防线流程一律见 [UPSTREAM-COMPAT.md](UPSTREAM-COMPAT.md)。

### 9.1 `sessionPersistence`（会话持久化）

- `create(header, options?)` → `SessionHandle`（取得写所有权；id 已存在抛 `SessionAlreadyExistsError`）
- `open(id, 'read'|'write', options?)` → `SessionHandle`（写被占用抛 `SessionAlreadyOwnedError`）
- `stat(id, options?)` → `{ header, formatStatus?, revision, eventCount?, sizeBytes?, location? } | undefined`
- `list(options?)` → `SessionPersistenceSnapshot[]`
- **SQLite 存储边界（ADR-0024）**：默认 JSONL 后端的条目含 `location: { kind: 'jsonl', path }`（`locationPath` 用于读取）；启用 SQLite 存储时，被 SQLite 接管的会话**不含 `location.path`**（快照无可用 JSONL 路径）。插件所有 `location.path` 访问必须保留空值判断；此类会话由 `sessions/.segments/*.json` 识别（`src/core/sqlite-routing.js`），仅支持显式标记/跳过，不导出、不文件级覆盖。
- `SessionHandle`：`read(offset?, length?)` → `{ events, eventState }`；`append(events)`；`flush()`；`close()`

### 9.2 `workspaceRegistry`（工作区 · DSH 0.4.0 升级为 v3 多目录环境模型）

- `create(path, title?)` → `Workspace`（path 必须存在，经 `fs.realpath` 规范化；重复创建返回已有且不改标题）
- `list()` → `Workspace[]`（durable 顺序；`sessionIds` 已按归属账户维护）
- `get(id)`、`resolveByPath(path)`、`delete(id)`
- **DSH 0.4.0 变更（ADR-0027）**：Host `Workspace` 实体移除 `.path`，改为 `{ id, title, defaultEnvironmentId, createdAt, updatedAt, sessionIds, setTitle, attachSession, insertSessionBefore, detachSession, status }`；`workspaceRegistry.environments`（`EnvironmentStore`）暴露 `get(id)` / `require(id)` / `mainDirectory(id)` / `setResources(id, resources)`（`resources: [{ kind: 'dir', path }, ...]`，`resources[0]` 为主目录，后续为附加目录）；`storages/workspace.json` 升至 `unit.version = 3`（`compatibleVersions: [2]`）；`attachSession` 在跨工作区重复归属时抛 `WorkspaceSessionOwnedError`。插件通过 `readHostWorkspaceDirectories`（`src/host/catalog.js`）与 `extractWorkspacesFromStorage`（`src/core/workspace-state.js`）同时兼容 v2 与 v3，并通过 `extraDirectories` / `workspaces/<key>/extra/<index>/files/...` 在 `.dshpack` v2 上可选迁移附加目录（Web UI「高级选项」默认勾选 `fullMode` 与 `includeExtraDirs`）。
- 归档/置顶：`archiveSession` / `unarchiveSession` / `pinSession` / `unpinSession`（互斥不变量见 §6.3；存储形态为 `global.pinnedSessionIds` 与 `global.archivedSessionIds`，归档会话移除置顶但保留在 `workspace.sessionIds` 中）

### 9.3 `attachments`（附件）

- `saveFile(input)`、`saveFileStream(input)`、`readFileStream(ref)`、`fileHostPath(ref)`
- `readImage(ref)`、`imageHostPath(ref)`
- 对象位于 `<DSH_HOME>/attachments/v1`（内容寻址，同内容只存一份）

### 9.4 路径来源约定

- 会话文件绝对路径：`snapshot.location.path`（**不要**硬编码 `DSH_HOME/sessions`）
- 会话 cwd：`snapshot.header.cwd`
- 工作区路径：优先经 `readHostWorkspaceDirectories(ws, workspaceRegistry)` 从 `environments.get(ws.defaultEnvironmentId).resources` 读取主目录与附加目录（旧宿主回退 `Workspace.path`）
- 附件根：attachment 服务 / `DSH_HOME` 配置
- 实验性 SQLite 托管会话无 `location.path`：按 §9.1 边界处理（显式跳过，不猜测路径）

### 9.5 宿主侧关键接口（已在现行 `src/` 落地）

- **导入规划与提交（ADR-0019 / ADR-0020 / ADR-0023）**：
  - `planImportTargets({ manifest, targetRoot, platform, registeredPathKeys, exists, existsNonEmpty })`——**纯函数，无 I/O**；返回 `{ targets: [{ workspaceKey, title, path, action, reason, conversions }], conflicts, conversions }`（四步判据见 §4.2；`exists`/`existsNonEmpty` 由调用方注入）。
  - `planImport(input)`——逐会话动作、目标 cwd、警告与映射（§4.3/§4.4）。
  - `applyImport({ buffer, sessionRoot, targetRoot, backupRoot, ... })`（`src/core/import-pack.js`，底层调用 `src/core/apply-import.js` 的暂存与 `commitStagedDirectory` 原语）——暂存写入 + 目录级 rename 提交；失败删除暂存，已覆盖文件在覆盖前备份到 `<backupRoot>/<时间戳>/workspaces/...`。**Host 命令与 CLI 共用本函数**（不再各自一套实现，ADR-0023）。
  - `resolveWorkspaceTitle({ title, targetPath, existingPathKeys, existingTitles })`——Host 与 CLI 共用的侧栏标题消歧（`（导入 N）`，ADR-0023）。
  - `sanitizeRelativePath(relative, platform)`——逐段净化，返回 `{ path, conversions[] }`（§7.1）；大小写冲突在同目录内用 `Map<小写名, 实际名>` 处理；`detectCaseCollisions` 保留用于导出预检。
  - zip 读取：`readCentralDirectory(buffer)` 只解析中央目录（不解压）；`listZip` 用它给出条目清单与压缩/解压大小；`readZip` 复用中央目录结果再解压；`maxTotalBytes` 默认 4 GiB，超出抛 `E_PACK_TOO_LARGE`（§2.3）。
- **长任务注册表（ADR-0021）**：`src/host/task-registry.js` 的 `createTaskRegistry({ ttlMs = 30 * 60_000, now })` 返回 `{ start, poll, cancel, list, dispose }`；`start({ kind, title, run })` → `{ taskId }`；`poll(taskId, cursor)` → `{ status, frames, nextCursor, result?, error? }`（游标单调、重复 poll 幂等）；`cancel(taskId)` → `{ cancelled }`（`abort()`，检查点抛 `MoverError(ERROR_CODES.TASK_CANCELLED)`）；exec 路由 `task.start` / `task.poll` / `task.cancel` 同一 `/api/mover/exec` 入口；预计 >2 s 的 `export`/`import` 走任务通道，短操作（`list`/`find`/`size`/`inspect`）同步（§8.1/§8.2）。
- **会话日志改写策略（ADR-0007 / ADR-0017 及其补充二 / ADR-0024 / ADR-0026）**：现行分散改写由 `src/core/session-rewrite.js` 承载，Phase 3 收敛为 §5 的 `rebindSessionBuffer` 单趟管道；口径要点为：header 只改 `cwd`/`id`/`parentSession`，其余帧字节原样拼接；任意重定位时改写 `working-directory/change` 与 `workspace-root/change` 的 `data.cwd`（按行边界重压，默认 1 MB/帧，checksum 跟随原帧），`workspace-root/change.data.host` 在跨客户端/重定位时一律剥离；谱系保真（默认连带 `side`/`subagent` 后代，`rewind` 旧父不自动连带；`rebuildSessionViaService` 经 `stat()` 保留 `isSeeded`/`delegationDepth`/`origin`/`agentPreset`，`parentSession` 仅显式传入时覆盖）；`deliverables/presented` 相对 POSIX 化 + `meta.cwd` 映射到目标 cwd + CLI `repair` 修复已导入会话的失效绝对路径；`auto` 权限预设三件套归一化（`workspace-write`/`workspace-write`/`ask`）；映射源根下 → 目标根 + 相对路径（分隔符转目标平台，win32 忽略大小写），源根外/缺失 → 目标根，历史消息正文不改；无 `workspaceKey` 的历史「不改写 cwd」边界已由 v2.0 `_ungrouped` 统一落点（`G-2`）取替。
- **历史格式重建**：`src/host/rebuild.js` 的 `rebuildSessionViaService()`（§5.5）。

### 9.6 已知演进边界（已收口的开发期未决项不再保留）

1. **解压上限与全流式解压的权衡**：单条目 1 GiB、整包 4 GiB 的显式上限（`E_PACK_TOO_LARGE`）是现有内存模型下的安全边界；导出侧已用 `writeZipStream`（Data Descriptor）做到内存 O(1)，导入侧对超大单条目仍按上限拒绝而非无限流式解压；若未来要取消上限，需要把 `restore-sessions`/`restore-workspaces` 改为全流式解压实现并同步 SPEC。
2. **SQLite 托管会话**：仅显式识别、跳过/拒绝覆盖，不引入 SQLite 原生驱动；新会话仍写 JSONL，由目标宿主懒迁移为 SQLite（ADR-0024 / `E-3`）。若宿主改变 `.segments/*.json` 路由格式，须触发 `SPEC §7.3` 自更新闭环（轨道 β）。
3. **`G-1 ~ G-6` 未销账前**：`0.4.0` 现行行为与本设计/SPEC v2.1 的差异以 `SPEC §8` 为准；本文件描述的目标设计不因现行未实现而降级。
4. **Zstd 内置能力**：依赖运行时内置 zstd（`node:zlib`）；若某安装形态缺失，按 NFR-5 启动时特性检测并降级为“不压缩 + 提示”。
5. **宿主服务契约漂移**：`sessionPersistence` / `workspaceRegistry` 等签名以上游巡检（`UPSTREAM-COMPAT.md` D0–D6 与三道防线）的实际宿主探针为准；本文 §9.1–§9.3 记录的是 0.2.2-rc.1 / 0.2.2-rc.5 / 0.3.0-rc.1 / 0.3.0-rc.4 已核实快照，不代表未来版本。
