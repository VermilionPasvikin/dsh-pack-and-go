# 决策记录（ADR）

> 只追加，不改写历史。条目编号递增；被替代时在标题标注 `Superseded by ADR-XXXX` 并保留原文。
> 格式：背景 / 选项 / 决定 / 后果 / 关联。
> 需求变更必须先有新 ADR；包格式变更同样适用。

## 速查索引

| 编号 | 主题 | 状态 | 影响范围 |
|---|---|---|---|
| ADR-0001 | 平台支持矩阵与迁移方向 | Accepted | 全局 |
| ADR-0002 | 选择模型：工作区 → 对话树 | Accepted | Client UI |
| ADR-0003 | 符号链接与权限位策略 | Accepted（权限位由 ADR-0016 扩展） | `core/scan`、`core/workspaces` |
| ADR-0004 | CLI 入口 | Accepted（形态由 ADR-0009 拍板） | `src/cli` |
| ADR-0005 | 会话头 cwd 改写 | Accepted（事件由 ADR-0017 扩展） | `core/session-rewrite` |
| ADR-0006 | 导入冲突与默认值 | Accepted（落点/冲突由 ADR-0013/0014 修订） | 导入流程 |
| ADR-0007 | 会话日志改写策略（方案 A + C 兜底） | Accepted | `core/session-rewrite`、`host/rebuild` |
| ADR-0008 | UI→Host 通信方式（`mover` 命令） | Accepted（主通道由 ADR-0011 接管，保留作兜底） | `host/commands`、`client` |
| ADR-0009 | CLI 入口形态（独立 `dsh-pack-and-go`） | Accepted | `src/cli/index.js` |
| ADR-0010 | 导入文件选择器：Exact Fetch 上传通道 | **Rejected** | — |
| ADR-0011 | 操作入口改为 Exact Fetch 路由（`/api/mover/exec`） | Accepted | `host/exec-route`、`client` |
| ADR-0012 | 预检默认执行 | Accepted（`--no-preflight` 可关，见 SPEC v1.8） | `host/commands`、`core/preflight` |
| ADR-0013 | 导入模式：强制指定目录 + 跳过/覆盖 | Accepted | 导入流程、`client` |
| ADR-0014 | 导入行为决策：迁移覆盖 + 边界规则 | Accepted（决策 10 由 ADR-0026 修订） | `core/import-pack`、`host/commands` |
| ADR-0015 | 导出支持「仅工作区」模式 | Accepted | `host/commands`、`cli`、`client` |
| ADR-0016 | 全权限位保真（B1 文件 + B2 目录两阶段） | Accepted（由 ADR-0026 扩展 0755 归一化、Shebang 推断与只读覆盖解锁） | `core/workspaces`、`core/zip-*` |
| ADR-0017 | 跨平台改写 `working-directory/change` cwd | Accepted | `core/session-rewrite` |
| ADR-0017 补充 | 重定位改写 `deliverables/presented` + `tool.meta.cwd` + `repair` | Accepted | `core/session-rewrite`、`cli` |
| ADR-0017 补充二 | 导入/`repair` 归一化 `auto` 权限预设 | Accepted（由 ADR-0025 扩展至同平台跨机） | `core/session-rewrite`、`cli` |
| ADR-0018 | 建立宿主跨版本维护闭环 | Accepted | `scripts/compat/`、`docs/UPSTREAM-COMPAT.md` |
| ADR-0019 | 导入规划先行（四步判据）与原子提交 | Accepted | `core/plan-import`、`core/apply-import` |
| ADR-0020 | 导入路径安全与跨平台转换闭环 | Accepted | `core/workspaces`、`core/scan` |
| ADR-0021 | 长任务异步化、真实进度与取消（取代 T9.2/T9.4 旧决定） | Accepted | `host/task-registry`、`exec-route`、`client` |
| ADR-0022 | 预览真实性：机器名、真实落点与附件冲突 | Accepted | `host/commands`、`core/manifest`、`client` |
| ADR-0023 | 实现口径收敛：删除零引用实现、统一工作区标题规则 | Accepted | `core/workspace-title`、`host/register`、`cli` |
| ADR-0024 | DSH 0.3.0 兼容边界：引擎范围、工作目录事件、origin 谱系与 SQLite 存储 | Accepted | `package.json`、`core/session-rewrite`、`core/import-pack`、`host/rebuild`、`host/commands`、`cli`、`client` |
| ADR-0025 | 需求规格 v2.0 重构：目标机原生等价性模型、未分组/置顶归档/CLI 对齐与规格自演进契约 | Accepted | docs/SPEC.md、后续 DESIGN/UPSTREAM-COMPAT/core/cli |
| ADR-0026 | 交互理解成本与跨平台体验优化：导出智能联动、自动预览、接力谱系与权限矩阵补强 | Accepted | docs/SPEC.md、docs/DESIGN.md、后续 core/host/cli/client |
| ADR-0027 | 适配 DSH 0.4.0 工作区环境模型（workspace v3 多目录）、`environment/change` 会话事件与导出高级选项默认值 | Accepted | `package.json`、`docs/SPEC.md`、`core/*`、`host/*`、`cli/*`、`client/*`、`scripts/*` |

---

## ADR-0001 · 平台支持矩阵与迁移方向（2026-11-10，Accepted）

**背景**：需求方要求“所有平台上的 DSH 之间”迁移。DSH Host 可运行在 Windows / macOS / Linux，插件运行在 Host 侧，数据在 Host 文件系统上。

**选项**
- A. 只支持三大桌面平台；
- B. 三平台为一级，WSL2 / Termux 为二级（尽力支持 + 限制说明）；
- C. 追加更多平台并逐一验证。

**决定**：B。一级：Windows 10/11（x64/arm64）、macOS 12+（Intel/Apple Silicon）、Linux x64/arm64；二级：WSL2、Termux/Android。迁移方向双向：Windows↔POSIX、macOS↔Linux、同平台不同安装形态。

**后果**
- 平台差异必须显式建模：路径、文件名合法性、大小写、权限位、符号链接、路径长度；
- 二级平台的问题以“限制说明 + 转换报告”处理，不作为首发阻塞；
- 无本地 `DSH_HOME` 的纯远端托管不在支持范围。

**关联**：SPEC §4、§FR-9。

## ADR-0002 · 选择模型：工作区 → 对话树（2026-11-10，Accepted）

**背景**：早期设计用“四种模式卡片”（仅对话 / 多对话 / 对话+工作区 / 仅工作区）作为第一步。需求方提出改为更贴合 DSH 原生的多级目录选择。

**选项**
- A. 保留四模式卡片；
- B. 工作区（一级）→ 对话（二级）树 + 一个全局“含项目文件”开关；
- C. 模式卡片作为捷径 + 树。

**决定**：B。勾工作区默认全选其下未归档对话；未归入任何工作区的对话进虚拟分组；文件开关全局唯一；工作区行悬停提供「只带文件」。

**后果**
- 去掉一层抽象选择，避免“模式”与后续勾选不一致；
- 需要实现“部分选中”“仅文件”两种特殊状态；
- 四种范围能力保留，只是不再显式呈现为模式卡片。

**关联**：SPEC §FR-2、§FR-4、NFR-1.5。

## ADR-0003 · 符号链接与权限位（2026-11-10，Accepted）

**背景**：工作区跨平台打包必须决定 POSIX 符号链接与 exec 位如何表示和恢复。

**选项**
- A. 链接默认解引用；POSIX exec 位在 POSIX 目标保留、Windows 忽略；
- B. 链接默认跳过（更小、更安全）；
- C. 链接默认保留（Windows 目标可能失败）。

**决定**：A。

**后果**
- 解引用可能增大包体积，需在转换报告中记录；
- Windows 目标丢失 exec 位属预期行为，不告警；
- “跳过链接 / 保留链接”保留为高级选项，默认不暴露。

**关联**：SPEC §FR-9、NFR-1.5。

## ADR-0004 · CLI 入口（2026-11-10，Accepted，阶段待定）

**背景**：无 GUI 的 DSH（纯 CLI/TUI，或服务器环境）同样需要迁移能力；需求方确认“提供 CLI 入口”。

**选项**
- A. 第二阶段提供 `dsh mover export/import` 子命令；
- B. 只做 Web UI；
- C. 第一版 CLI + UI 双入口。

**决定**：提供 CLI 入口，与 UI 共用同一包格式与 core；实现阶段待定（推荐第二阶段，不阻塞 Web UI 首发）。

**后果**
- core 必须与入口解耦，不依赖 Cordis UI 或浏览器 API；
- 若第一阶段即做，会推迟 Web UI 首发，需在开工前确认排期。

**关联**：SPEC §13、`docs/INDEX.md` 未决项。

## ADR-0005 · 会话头 cwd 改写（2026-11-10，Accepted）

**背景**：会话 header 的 `cwd` 由宿主平台的 `node:path.isAbsolute` 校验；Windows 路径在 POSIX 上不是绝对路径，会话会被判为非法 header。DSH 已提交的 generation 不可改写。

**选项**
- A. 只改写 header 的 `cwd`（写新 generation 文件）；
- B. 同时改写事件中出现的旧路径（风险高）；
- C. 不改，要求目标平台保持相同路径。

**决定**：A。

**后果**
- 跨平台会话可以打开并正确归组；
- 历史消息中的旧路径文本保持原样（只影响显示，不影响继续对话）；
- 需要实现 zstd 帧级编辑，并在写回后自校验（解回校验 header 与行数）。

**关联**：SPEC §FR-8、§9 风险表。

## ADR-0006 · 导入冲突与默认值（2026-11-10，Accepted）

**背景**：导入需要一组默认策略，避免让 0 技术背景用户做选择题。

**决定**
- 会话同 id 默认“跳过”；覆盖需显式选择，且先备份到 `<DSH_HOME>/backups/mover/<时间戳>/`；
- 工作区同路径默认“合并”；
- 附件按会话事件引用复制，不复制无关对象；
- 工作区默认保留 `.git`，排除 `node_modules`、`.venv`、`__pycache__`、`dist`、`build` 等可再生目录；
- 包为单文件 `.dshpack`（zip 容器，可被普通解压工具打开）；
- Agent 工具接口作为可选项，不阻塞首发。

**后果**
- 导入默认零参数可完成；
- 覆盖路径必须实现备份与回滚；
- 排除规则必须在导出前可见（估算体积），但默认值不暴露为参数。

**关联**：SPEC §FR-9、§FR-10、§FR-13、NFR-1.5。

## ADR-0007 · 会话日志改写策略（2026-11-10，Accepted，用户拍板）

**背景**：跨平台导入必须改写会话 header 的 `cwd`；DSH 日志是**多帧 zstd**（实测真实文件 851 帧、解压 4.89 MB），而 Node 单次解码只返回首帧，必须自行扫描帧边界。

**选项**
- A. 只重写首帧：扫描帧边界 → 解首帧 → 改 `cwd` → 重压首帧 → 其余帧原字节拼接；
- B. 全量解压后整体重压缩；
- C. `sessionPersistence.open(id, 'read')` 读逻辑事件 + `create(header)`/`append(events)` 由官方后端重建。

**决定**（2026-11-10 用户确认）：**A 作为主路径**（同版本迁移，快且保真）；**C 作为跨版本兜底**（在 M2 用 Host 服务实现）；**B 不采用**。

**后果**
- 同版本（v4→v4）：core 纯 Node 完成首帧改写，不依赖 DSH 服务；其余帧字节级保真。
- 跨版本（如源 v3）：core 拒绝改写，由 Host 走 C（`open` 触发历史格式迁移 + `create`/`append`）。
- 需要实现帧扫描与首帧校验；T1.5/T1.6 按 A 实现。
- 新增任务 T2.12（跨版本导入走服务重建），列入 M2。

**关联**：SPEC §FR-8、§9；TASKS T1.5/T1.6/T2.12；DEVLOG 013/014。

## ADR-0008 · UI→Host 通信方式（2026-11-10，Accepted，用户拍板）

**背景**：`@Remote` 是 Typert 装饰器，Client 契约由构建生成；纯 JS 插件无法直接通过 `ctx.remote` 暴露方法。T2.11 原计划因此不成立。

**选项**
- A. 自定义 HTTP 路由（`WebResourceRoute`）+ Client `fetch`，支持流式进度与取消；
- B. session command（`ctx.commands.register`），复用已有的 `commands` Remote；UI 等待期间显示“转圈 + 阶段文案”；
- C. 引入 Typert TS 构建链，使用原生 `ctx.remote`。

**决定**：**B 变体**。用 `ctx.commands.register` 注册 `mover` 命令；UI 在等待期间显示不确定进度（转圈）与阶段文案，完成后显示文本结果。保留纯 JS，不引入构建链。

**后果**
- 不提供精确百分比（用户已明确接受）；命令参数为文本形式；
- 不引入 HTTP 路由的信任模型风险，也不改变工程结构；
- 若未来确需精确进度，可新增 ADR 升级为方案 A；
- SPEC NFR-3 的“进度条 + 阶段文字”由“不确定进度 + 阶段文案”满足。

**关联**：TASKS T2.11、T3.4/T3.5；DEVLOG 042/043。

## ADR-0009 · CLI 入口形态（2026-11-10，Accepted，用户拍板）

**背景**：ADR-0004 确认“提供 CLI 入口，阶段待定”；用户于 2026-11-10 确认启动 M6。无 GUI 的 DSH（服务器/终端）需要迁移能力。

**选项**
- A. 独立 bin `dsh-pack-and-go`（`package.json` `bin`），纯文件访问 `DSH_HOME`；
- B. 作为 `dsh` 子命令（需要侵入 dsh CLI 或 profile 注册）；
- C. 复用 Host 命令（需要 DSH 运行中，无法离线使用）。

**决定**：A。独立 `dsh-pack-and-go` bin：
- `dsh-pack-and-go export --home <DSH_HOME> --out <文件> [--sessions id...]`
- `dsh-pack-and-go import --home <DSH_HOME> --pack <文件> [--target <目录>]`
- 与 UI 共用 core 与 `.dshpack` 格式；导入后写会话/附件/工作区文件，并更新 `workspace.json`（写前备份）。

**后果**
- CLI 不依赖 DSH 进程，可用于服务器导出；
- 导入后需重启 DSH 才能看到新会话（无服务刷新）；
- 工作区登记通过直接更新 `workspace.json`，与运行中的 DSH 并发需用户避免同时操作。

**关联**：ADR-0004、TASKS M6、`src/cli/index.js`。

## ADR-0010 · 导入文件选择器：Exact Fetch 上传通道（2026-11-10，Rejected）

> **2026-11-10 用户决定取消**：不新增上传通道与临时目录，维持现有「目录选择 + 扫描」
> （`uiWorkspace.pickDirectory` + `mover find`）的导入方式。以下内容仅作备选记录，不再实施。

**背景**：DSH 无文件选择服务（Host 无 `directory-picker` 可查询服务；Client 只有
`uiWorkspace.pickDirectory`）。用户要求「在文件选择器里直接选 `.dshpack`」，否决“选目录 + 扫描”。

**方案**：使用官方 **Exact Fetch 路由** 注册上传端点（api-gateway 明确推荐此方式承载 RPC 信封之外的响应）：

```js
ctx.connection.fetch.register({
  path: '/api/mover/upload',
  methods: ['POST'],
  requestBody: 'streaming',
  fetch: (request) => uploadHandler(request),
})
```

- 该通道由 Connection 的共享 Fetch handler 服务，**复用 Host/Origin 检查与浏览器认证**
  （`ConnectionFetchHandler`："Fetch handler for trusted, authenticated requests"），无需复刻信任逻辑；
- 请求体流式写盘到 `<DSH_HOME>/tmp/mover-uploads/<uuid>.dshpack`（上限 2 GiB，仅接受 `.dshpack` 后缀）；
- 返回 `{ path }`；Client 用 `<input type="file" accept=".dshpack">` 选择后 `fetch` 上传，
  成功即把 `path` 填入导入框，删除上传按钮只在文件选择可用时显示；
- 导入成功/失败后删除上传的临时文件；启动时清理 24 小时前的残留。

**前提**：`ctx.get('connection')` 可用且 `fetch.register` 存在（Web profile 默认满足）；
缺失时隐藏「选择文件」按钮并保留文本输入。

**替代方案**：B 复用命令附件（`submittedAttachments` file receipt）——需要额外研究附件 upload
协议，未采用；C 保留目录扫描——用户已否决。

**风险与缓解**
- 上传文件占磁盘：上限 + 24h 清理；
- 路由暴露：仅经 Connection 认证的请求可达；路径随机 UUID；
- 大文件流式写盘，不整包进内存（与 T1.10 流式修复一致）。

**状态**：Rejected（2026-11-10，用户取消）。维持「目录选择 + 扫描」，不新增路由与临时目录。

## ADR-0011 · 操作入口改为 Exact Fetch 路由（2026-11-10，Accepted）

**背景（已确认的缺陷）**
- 当前 UI 通过 `ctx.commands.execute` 调用 `mover` 命令。DSH 的命令实现会在会话日志中追加
  `command/run` 与 `command/done` 两条事件（官方行为，不可关闭）→ **每次导出/导入都让会话文件增长**；
- 命令必须绑定一个 Agent/Session 上下文（`sessionId` 作为 agent id）→ **0 对话时无法操作**；
- 用户要求迁移操作与对话上下文解耦。

**方案**
新增一条 **Connection Exact Fetch 路由**（DSH 官方推荐的 RPC 信封之外入口）：

```
POST /api/mover/exec
Content-Type: application/json
body: { "action": "list" | "export" | "import" | "inspect" | "find" | "size", "args": { ... } }
200:  { "ok": true, "result": <执行结果> }
4xx:  { "ok": false, "error": { "code": "...", "message": "..." } }
```

**Host**
- 在 `apply` 中：`ctx.get('connection')?.fetch.register({ path: '/api/mover/exec', methods: ['POST'], requestBody: 'buffered', fetch })`；
- handler：解析 JSON → 白名单 action → 调用已抽出的 `listCatalog / exportAllSessions / importPack / inspectPack / findPacks / measureWorkspaces`（与命令共用）；
- 认证：由 Connection 的共享 Fetch handler 负责（Host/Origin 检查 + 浏览器凭据），路由不自行复制信任逻辑；
- 缺失 `connection`（非 Web 组合）时不注册路由，UI 回退到命令通道。

**Client**
- `runAction(action, args)` 改为 `fetch('/api/mover/exec', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, args }) })`（同源自动携带 cookie）；
- 导出/导入/list/inspect/size/find 全部改走该通道；
- 命令通道（`/mover ...`）保留给聊天命令行与 CLI，UI 不再使用。

**为什么不是 ADR-0010**：ADR-0010 是**文件上传**通道（接收 `.dshpack` 字节、落临时目录），已被取消；
本 ADR 只增加一个**小型 JSON 操作入口**，不接收文件、不写临时目录。

**风险与缓解**
- 新增路由面：仅 POST + 白名单 action + 参数校验；认证复用 Connection；
- 破坏命令通道：保留命令并共享同一批函数，UI 切换后命令仍可用；
- 版本兼容：`connection.fetch.register` 不存在时回退命令通道（保留旧路径）。

**实施范围**：新增 `src/host/exec-route.js`；`host/index.js` 注册；`client/client.js` 的 `runCommand` → `runAction`；单测（action 分发、错误映射、回退）。

**验收**
1. 在**没有任何对话**的一次性 home 中可完成导出/导入；
2. 操作前后对比会话文件大小：不再增长；
3. 命令通道仍可手动使用。

**状态**：Accepted（用户批准），已实施：`POST /api/mover/exec`（DEVLOG 90/109/118）。

## ADR-0012 · 预检改为“默认执行、不可关闭”（2026-11-10，Accepted）

**背景**
- 当前「导出前预检」是可选勾选项；`preflightWorkspace` 检查的是**跨平台**风险（Windows 非法文件名、
  大小写冲突、路径过长、符号链接、权限位）。同平台导出（Windows→Windows）通常为 0 项 →
  用户观察到“勾了也永远 0 项”，选项显得无意义；
- 用户提议：**取消该选项，导出时默认做一次预检**。

**收益**
1. UI 更简（少一个参数，符合 NFR-1.5 “只暴露必要控制”）；
2. 用户不会因为忘记勾选而在导入端才发现跨平台问题；
3. 预检结果可并入导出完成页摘要（“0 项风险”/“N 项需转换”），信息更完整。

**风险与成本**
1. **每次导出多一次目录遍历**：`preflightWorkspace` 需要扫描文件名/属性（不读内容）。500 MiB
   工作区约 +1–2 s；GB 级工作区可能 +5–10 s（与打包本身同量级，可接受但需实测）；
2. **大目录/权限异常时的失败处理**：预检失败不应阻断导出（建议：记警告、继续导出）；
3. **“0 项”仍可能出现**：同平台导出没有转换需求，默认预检的结果仍是 0 项——只是不再需要用户勾选，
   文案需解释“0 项 = 当前平台无需转换”；
4. 与 T3.13 高级选项的一致性：移除该开关后，高级选项只剩全量/额外排除/包名等。

**建议**
- 采纳用户提议：**默认预检、无开关**；预检结果并入完成页（`预检 N 项` / `预检通过`），失败仅警告不阻断；
- 若实测大工作区预检耗时不可接受，回退为“后台异步预检 + 完成页提示”（不阻塞导出）。

**状态**：Accepted（2026-11-11 用户采纳）；实施：导出默认执行预检，导出页移除「导出前预检」开关。

## ADR-0013 · 导入模式：强制指定目录 + 冲突三选（2026-11-11，Accepted）

> **2026-11-11 用户拍板（Accepted）**：
> 1. 采纳「强制指定目录」：移除「放回原路径」；目标目录必填；
> 2. 会话冲突只暴露 **跳过 / 覆盖** 两个互斥选项（选 3c，不做重命名另存）；
> 3. 附件冲突跟随会话策略（附件捆绑在会话里，同一策略处理）；
> 4. 工作区冲突：用户在源目录时可能复用已有工作区（按路径判断，不重命名）；
> 5. 默认目标目录 `~/dsh-pack-and-go-import`；
> 6. **导入失败时不得自动回退到默认目录**，必须红字报错诚实提示失败。

**背景**：现有导入把「落点（原路径/指定目录）」与「冲突策略（跳过/另存为新对话）」并列。
用户反馈：
- 选择「另存为新对话」时指定目录实际失效（fork 保留源 cwd，会话落回原工作区）；
- 整个导入阶段的选项组合让人难以理解。

**用户提案（OS 复制文件风格，已确认）**：
1. 放弃「放回源路径」选项，导入时**强制指定目录**；
2. 冲突行为由用户选择：**跳过 / 覆盖**（互斥两选）。

## 可行性分析

### 1. 强制指定目录 —— 可行 ✅

- `pathMap` 始终由用户目录生成（`<目标目录>/<工作区标题>`），删除「原路径」分支；
- 原路径恢复场景仍可通过「目标目录手动选为原路径」实现，只是不再作为一键选项；
- 好处：消除跨平台路径校验、语义单一（导入 = 放到你指定的地方）；
- 代价：同机恢复原位多一步（选原路径）；用户选原路径时需定义「复用已有工作区」而非重命名。

### 2. 冲突「跳过 / 覆盖」—— 现有已可用 ✅

- 跳过：同 id 会话不写入；覆盖：直接写盘（覆盖前有备份）。

### 3. 冲突「重命名另存」—— **存在硬约束** ⚠️

用户期望像 OS 复制文件：`x.md` → `x (1).md`。分两层看：

| 对象 | 重命名另存是否可行 | 说明 |
|---|---|---|
| **工作区目录** | ✅ 可行 | 目标目录存在时改为 `<标题> (1)`、`<标题> (2)`；登记标题同步去重 |
| **会话** | ❌ 不可行（跨目录） | DSH 会话有 cwd 锚定；官方复制入口 `fork` **保留源 cwd**；改写 header id 会触发 `delivery marker` 校验失败（已实测） |

因此「会话重命名另存」只能退化为以下三种定义之一，需要用户选择：

- **3a. fork 复制（保留原工作区）**：复制出全新会话，但 cwd 不变 → 仍归原工作区（与「指定目录」矛盾，这正是本次问题的来源）；
- **3b. 只对工作区目录重命名**：会话冲突仍用跳过/覆盖，重命名仅作用于工作区文件目录（OS 风格目录级）；
- **3c. 不做重命名**：只保留跳过/覆盖（最简、无歧义）。

## 优劣势

| 方案 | 优点 | 缺点 |
|---|---|---|
| 强制目录 + 三选（含 3a/3b/3c） | 语义接近 OS 复制；选项少；跨平台一致 | 会话级重命名不可靠（3a 落回原工作区，3b 只是目录级） |
| 现状（落点 + 冲突） | 保留同机复制能力 | 无效组合、概念混乱（用户已否决） |
| ADR-0012 等旧提案 | 两步向导/智能默认 | 均未覆盖「重命名另存」诉求 |

## 建议

- 采纳「强制指定目录」+「跳过 / 覆盖」；
- 「重命名另存」按 **3b** 实现（目录级重命名），并在 UI 说明「对话冲突仍按跳过/覆盖处理」；
- 若坚持会话级重命名，则接受 3a 的 cwd 限制并在 UI 明确提示。

## 待用户拍板

1. 是否批准「强制指定目录 + 跳过/覆盖」？
2. 会话冲突的「重命名另存」选 3a / 3b / 3c？
3. 用户把目标目录选成源路径时：复用已有工作区（更新）还是强制重命名新目录？
4. 默认目标目录：`~/dsh-pack-and-go-import` / 记住上次目录？

**状态**：Accepted（2026-11-11，用户批准）。实施见 DEVLOG 111。

## ADR-0014 · 导入行为决策：迁移覆盖 + 边界规则（2026-11-11，Accepted）

**背景**：ADR-0013 确定「强制指定目录 + 跳过/覆盖」后，审查发现「新目录落点 + 同 id 冲突」等边界行为未定义。
用户审阅 `docs/IMPORT-BEHAVIOR-TREE.md` 后采纳以下规则（全部批准）。

**决策**

1. **迁移覆盖**：覆盖导入且目标 cwd ≠ 现有 cwd 时，备份并移除旧位置的同 id 会话目录，写入目标位置；结果必须提示
   「已迁移覆盖：<原工作区>/<会话> → <新工作区>/<会话>」。目标 cwd = 现有 cwd 时退化为原地恢复。
2. 旧格式包（sessionFormat < 4）：直接写文件，结果提示「旧格式，打开时自动迁移」。
3. 目标目录内已有同名目录（未登记为工作区，非本插件创建）：新建 `标题 (1)`，不复用用户目录。
4. 工作区文件同名冲突：覆盖写，结果统计「覆盖 N 个文件」。
5. 附件同名冲突：覆盖（内容寻址，同名即同内容）。
6. 覆盖但现有会话 cwd 未知：**拒绝覆盖**并红字提示（安全优先）。
7. 纯对话包（无 workspaceKey）：cwd 保留源路径，结果提示「N 个对话未归组」。
8. 目标目录 = 源路径：允许，视为原地恢复（复用工作区）。
9. 包内工作区无有效会话写入：**空工作区也登记并还原其文件**（用户可能先建工作区、后建对话）；结果标注「M 个暂无对话」。
   （2026-11-11 修订：原为「不登记、不还原」，因“先建工作区后建对话”场景与目录复用问题被用户否决；见 DEVLOG 120。）
10. fork 链父子：父会话被跳过时，子会话强制跳过（保持链完整），结果提示。

**后果**：导入结果文本需承载迁移覆盖/覆盖文件/未归组/空工作区等细节；`importSessionsToDisk` 增加旧目录移除与备份；
`planImport` 增加迁移覆盖与父子联动；附件恢复按「实际写入会话引用的附件」过滤。

**状态**：Accepted，实施见后续 DEVLOG。

## ADR-0015 · 导出支持「仅工作区」模式（2026-11-11，Accepted）

**背景**：导出以会话为入口，工作区文件只能随会话导出；无法只导出工作区，也无法导出「有文件无对话」或「完全空文件夹」的工作区（SPEC v1.0 范围包含「仅工作区」）。

**决策（用户拍板，B+C）**：

1. 先做 Host/CLI 管线，再做导出页「仅工作区」模式入口；
2. 包格式：`mode: 'workspaces'`、`sessions: []`、`workspaces` 非空；**不要求向后兼容**（插件尚未发布）；
3. 工作区导出**包含文件内容与目录结构**；空文件夹工作区保留目录骨架（`fileCount: 0`），导入时 `mkdir` + 登记；
4. CLI：`export --workspace <path>`（可多次，至少一个）；exec：`export.workspaces`；
5. 导入端复用「空工作区也登记」（ADR-0014 决策 9 的 E 版），无需新逻辑。

**后果**：导出决策树新增模式分支；新增 `exportWorkspacesOnly`；导出页新增模式切换；SPEC 升 v1.2。

**状态**：Accepted，实施见 DEVLOG 124。

**关联**：TASKS T3.5；ADR-0008。

## ADR-0016 · 全权限位保真（POSIX mode 恢复）（2026-11-12，Accepted，范围 B1）

**背景**

- devlog 134 修复后，导入端只对「带 exec 位」的文件 `chmod`；其余文件与目录按创建时的默认 mode 落盘（文件 `0666 & ~umask`、目录 `0777 & ~umask`）。
- 实测（Linux，本机 umask=`002`）：包内 `normal.txt` 为 `0o100644` → 导入后 `0o664`；目录 `subdir` 为 `0o40775` → 导入后 `0o775`。
- 包格式本身没问题：zip 的 external attributes 已逐条记录 mode（如 `0o100755`），`readZip` 也能读回；**丢失发生在恢复端策略**，不是格式缺陷。
- 影响：
  - 安全面：`0600` 私钥/凭据类文件导入后可能变成 group 可读写（`0664`）；`0700` 目录变 `0775`。
  - 可用性面：`0444` 只读文件被覆盖为可写；`0755` 脚本已由 devlog 134 修复。
- 现有规格只覆盖 exec 位：SPEC FR-9「有 exec 位的文件在 POSIX 目标恢复 `755`」；ADR-0003「POSIX exec 位在 POSIX 目标保留、Windows 忽略」。**全权限位保真属于超出既有规格的新决策**，故立此 ADR。

**范围定义**（避免歧义）：本 ADR 的「全权限位」= 每条目的 `mode & 0o777`（owner/group/other 的 rwx），**不含** setuid/setgid/sticky。

**选项**

| 选项 | 做法 | 收益 | 成本/风险 |
|---|---|---|---|
| A. 维持现状 | 只恢复 exec 位 | 零改动；与 SPEC 字面一致 | 权限漂移继续；`0600`→`0664`、目录放宽；用户需手工 chmod |
| **B. 全量保真（推荐）** | POSIX 目标且源平台为 POSIX 时，文件与目录恢复 `mode & 0o777`；Windows 目标忽略并记录；win32 源包跳过该逻辑 | 往返保真；消除安全漂移；旧包零回归 | 需处理目录两阶段 chmod、setuid 剥离、失败告警；多约 30 行 + 测试 |
| C. 全量保真（不区分源平台） | 同 B，但 win32 源包也按 mode 恢复 | 实现更简单（无源平台分支） | Windows 导出的 mode 是合成值 `0644`，会把目标已有 `0600` 文件**放宽**；跨平台语义倒退 |
| D. 仅报告不恢复 | 统计「N 个文件权限位将变化」写进结果/报告 | 零风险；用户可自行处理 | 不解决保真；每台机器都要人工补救，违背「换台电脑继续」目标 |

**决定（提案，待用户批准）**：**B**，并受以下硬约束：

1. **仅 POSIX 目标**生效；Windows 目标保持现状（忽略并记录，与 ADR-0003 一致）。
2. 只取低 9 位；**显式剥离 setuid/setgid/sticky**（`mode & 0o777`），杜绝「导入一个包就拿到提权位」。
3. **源平台为 `win32` 的包跳过全量恢复**：其 mode 是导出端合成值（默认 `0o100644`），按它恢复会把目标端更严格的权限放宽。
4. **目录两阶段**：先按可写创建目录 → 写完全部文件 → 最后统一 `chmod` 目录；否则包内 `0500`/`0555` 目录会导致后续写入失败。
5. 缺失或为 `0` 的 mode：跳过，不 chmod。
6. `chmod` 失败（`EPERM`、只读挂载、网络文件系统）：记 warning、不阻断导入（与附件策略一致）。
7. 结果与转换报告：统计「恢复权限 N 个文件 / M 个目录，失败 K 个」，`restoreWorkspaceFiles` 返回值新增 `modes: { applied, failed }`；**不新增包格式字段**。
8. 覆盖已有文件时权限一并改写：与「覆盖」语义一致，结果中按 `overwritten` 现有计数提示。

**后果**

- 包格式与 `schemaVersion` 不变，无迁移；`readZip` 已提供 mode，无需改动 zip 层。
- Windows 源包行为与今天完全一致 → **零回归**；POSIX 往返变为保真。
- 新增测试：`0644` 保持、`0600` 保持、`0755` 保持、目录 `0700` 保持、setuid 位被剥离、Windows 目标行为不变、win32 源包跳过、umask 不影响结果。
- 性能：每条目一次 `chmod`；1 万文件量级预计 +20–50 ms（未实测，实施时补测并记 DEVLOG）。
- 回滚：纯恢复端行为，revert 对应提交即回到 ADR-0003 状态。
- 已知风险：FAT/exFAT/部分网络文件系统 chmod 语义缺失 → 只会有 warning；在只读父目录下收紧目录权限会失败 → warning。

**待用户拍板的点**

1. 是否接受方案 B（而非 A/C/D）；
2. 是否接受「win32 源包跳过」这一分支；
3. 是否需要开关（默认开启的 `--preserve-modes` / UI 选项）——若需要，本 ADR 需追加参数与 UI 暴露成本。

**关联**：SPEC §FR-9、ADR-0003、DEVLOG 134、TEST-CASES P-05a、`src/core/workspaces.js`。

**状态**：Accepted（2026-11-12，用户批准；批准范围 **仅 B1（文件权限）**；B2（目录权限）另立 ADR）。

**批准与修订（2026-11-12，用户批准 B1）**

- **批准范围**：仅 **B1（文件权限）**。上文选项 B 中「目录」部分拆出为 **B2**，需另立 ADR 审批后再做。
- **事实更正（win32 合成值）**：Windows 源包的 mode 不是 `0o100644`；libuv `src/win/fs.c`（L1961–1965）按 `FILE_ATTRIBUTE_READONLY` 合成：普通文件 `0o100666`、只读文件 `0o100444`、目录 `0o40766`（无 x 位）。因此 win32 源包必须跳过按 mode 恢复，否则会把 `0666`（world-writable）写到目标。
- **范围收窄**：B1 只恢复**文件**的 `mode & 0o777`；目录仍由 `mkdir` + umask 决定（与 devlog 134 之后一致）。
- **B2 前置条件（记录备查）**：`exportWorkspacesOnly` 的目录条目只带 `isDir: true`（writer 兜底 `0o40755`），`exportAllSessions` 不写目录条目 → 目录保真需同时改导出端记录真实目录 mode；且需「先建后收紧」两阶段（包内 `0500` 目录会导致写入失败）；Windows 目录 mode 无 x 位也需映射策略。

**B1 实施要求（2026-11-12，devlog 136）**

1. 仅 POSIX 目标；Windows 目标行为不变（ADR-0003）。
2. 文件 mode 取 `mode & 0o777`，自动剥离 setuid/setgid/sticky。
3. `manifest.source.platform === 'win32'` → 不按 mode 恢复，回落既有「仅 exec 位」规则。
4. mode 缺失或为 `0`：跳过。
5. `chmod` 失败：记 warning、不阻断导入。
6. 返回值新增 `modes: { applied, failed }`；导入结果文本统计「恢复权限 N 个」。
7. 不新增包格式字段，`schemaVersion` 不变。
8. 测试：`0600`/`0644`/`0755` 保持、setuid/setgid 剥离、win32 源包跳过、Windows 目标忽略、CLI 端到端 0600 往返。

**B2 批准与实施（2026-11-12，devlog 138）**

- **用户批准 B2（目录权限保真）**，与上文选项 B 的目录部分一致；B1（文件权限）此前已实现。
- 实施内容：
  1. 导出端记录目录真实 mode：`exportWorkspacesOnly` 的目录条目与 `exportAllSessions` 新增的目录条目都写入 `mode`（zip external attributes）；
  2. 导入端**两阶段**：目录先按可写创建 → 写完全部文件 → 按「深→浅」统一 `chmod`（`mode & 0o777`，剥离 setuid/setgid/sticky）；
  3. `win32` 源包跳过目录权限恢复（目录 mode 为 libuv 合成 `0o40766`，无 x 位）；Windows 目标忽略；
  4. `restoreWorkspaceFiles` 返回 `modes.dirsApplied/dirsFailed`；结果文本统计「恢复目录权限 N 个」。
- 验证：新增 5 项测试（0700/0755/0500 目录两阶段、setuid/setgid 剥离、win32 源跳过、Windows 目标忽略、导出目录条目 mode）；Windows 全量 **208 项**（199 pass + 9 个 POSIX 用例预期 skip）。
- 已知限制：FAT/exFAT/网络文件系统 chmod 语义缺失 → warning；只读父目录下收紧失败 → warning。

## ADR-0017 · 跨平台导入改写 working-directory/change 状态事件 cwd（2026-11-12，Accepted）

**背景**

- 跨平台（win32 ↔ POSIX）导入时，会话 header 的 cwd 已按 ADR-0005/ADR-0007 改写；但会话日志中的 `working-directory/change` 事件仍保留源平台绝对路径（如 `F:\PersonalProjects\...`）。
- DSH 的 `@deepseek-ai/dsh-working-directory` 投影以 `zod.string().min(1).refine(isAbsolute).nullable()` 作为 `wire.viewSchema`，`apply` 把最近一次 `working-directory/change` 的 `data.cwd` 作为投影状态；在 macOS/Linux 上 `isAbsolute('F:\...') === false`，投影校验失败，整个会话在 `session-query` 的 `preparedProjections()` 阶段抛 `SESSION_QUERY_CORRUPT_SESSION`，UI 表现为「历史加载失败：… Invalid input」，会话完全打不开（实测于 macOS，DSH 0.2.2-rc.2）。
- 该字段是**投影/运行时状态**，不是 Q4 所指的「历史消息正文里的路径文本」，不受「不改历史消息」约束；不迁移会导致跨平台导入的会话不可用。

**方案比较**

- A. 只改 header（现状）：跨平台会话在对端仍打不开，问题依旧；
- B. 删除/替换 `working-directory/change` 事件：丢失「用户中途切换目录」的事实，重放行为改变；
- C. 全量重写所有事件中的 Windows 路径文本：越界（Q4 明确不改历史消息），且会污染工具输出与用户文本；
- **采纳 B 的最小变体：保留事件，仅把 `data.cwd` 重写为目标平台合法路径。**

**决策（用户要求修复该导入问题）**

1. `src/core/session-rewrite.js` 新增 `rewriteSessionWorkingDirectories()`，与 header 改写共用首帧解析与版本校验；
2. 仅当 `session.targetCwd !== undefined` 且 `manifest.source.platform !== targetPlatform` 时启用；同平台继续保持 ADR-0007 方案 A 的字节保真；
3. 只改写 `type === 'working-directory/change'` 事件的 `data.cwd`，其余行逐字节保持不变；header 帧原样保留为唯一首帧；
4. cwd 映射：事件路径等于源根或位于源根之下 → `targetCwd + 相对路径`（分隔符转目标平台，win32 比较忽略大小写）；位于源根之外（用户中途切到别的目录）或源根缺失 → 回落 `targetCwd`；已在目标根下的路径保持不变（幂等）；
5. 事件帧按行边界重压（默认 1 MB 分块，checksum 跟随原首个事件帧），不改变行数与记录语义；
6. 无目标事件或值未变化时返回原 Buffer，零改写路径字节不变。

**后果**

- 跨平台导入后 `workingDirectory` 投影可通过 `isAbsolute` 校验，会话可打开；同平台导入行为与字节完全不变；
- 会话日志体积可能因重压变化（原 4 KB 帧 → 1 MB 分块），但行数、事件顺序与除目标事件外的内容不变；
- 包格式不变（`schemaVersion` 不变）；
- 新增单测覆盖：映射（Win→POSIX、POSIX→Win、源根外回落、大小写/尾斜杠、幂等）、header 帧字节不变、事件帧 checksum、chunkBytes、版本/参数错误、导入端跨平台/同平台/无 workspaceKey 分支；
- 已知边界：包内会话无 `workspaceKey`（无 `targetCwd`）时无目标根可映射，事件保持源路径，跨平台仍可能打不开（记入 SPEC §9 风险与 TEST-CASES P-09 缺口）。

**验证**（devlog 139，macOS）

- 单测 205 项：204 pass + 1 项 macOS 既有环境问题（workspaces B2 用例清理只读目录 EACCES，与本 ADR 无关，另行修复）；
- 一次性 DSH_HOME + 真实 `.dshpack` CLI 导入 → `dsh headless --session-id` 不再报 projection 错，仅到 preset 语义层（headless runner 不复现 UI）；
- 真实 `~/.dsh` 导入会话备份后按本规则修复，待用户在 GUI 打开确认。

**关联**：SPEC Q4/§1.3/§5.1/§9/§11、ADR-0005、ADR-0007、ADR-0016、TEST-CASES P-09、`src/core/session-rewrite.js`、`src/core/import-pack.js`。

## ADR-0017 补充 · 重定位导入改写 deliverables/presented 文件引用路径（2026-11-18，Accepted）

**背景**

- ADR-0017 只改写 `working-directory/change` 的 `data.cwd`；`deliverables/presented` 的 `data.files[].path` 与 `tool/result`/`tool/call` 的 `data.meta.cwd` 仍是源机器绝对路径。
- DSH 的「在工作区中查看」走 `POST /api/present.open` → `workspaceFiles.stat({ workspaceRoot: session.cwd }, file.path)`；旧 Windows 路径（`F:\...`）不在新工作区，报「找不到路径」，文件卡片进入错误态（会话日志/投影缓存本身完好，刷新或重开会话可恢复）。
- 目标是同平台换目录导入（重定位）同样存在；不限于跨平台。

**决策**（用户批准，2026-11-18）

1. 新增 `rewriteSessionFileReferences()`：重定位导入（`source.cwd !== targetCwd`）时，
   - `deliverables/presented` 的 `data.files[].path`：源根下绝对路径 → **工作区相对 POSIX 路径**（DSH `workspaceFiles.stat` 支持相对路径；更可移植）；已在目标根下的绝对路径同样转相对；源根外路径不改；
   - `tool/result` 与 `tool/call` 的 `data.meta.cwd`：按 `mapSessionCwd` 映射到 `targetCwd`；
   - 历史消息正文不改（沿用 ADR-0001 Q4）。
2. 事件帧按行重压（与 ADR-0017 相同的帧重写机制），header 帧字节不变，seq/time/事件数不变。
3. 新增 `dsh-pack-and-go repair --home <DSH_HOME> [--session <id>] [--dry-run]` 修复已导入会话：
   - `deliverables/presented` 的绝对路径按**最长后缀**在 `session.cwd` 下查找真实文件，命中后写成相对路径；
   - `working-directory/change` 的 cwd、`tool` 事件的 `meta.cwd` 置为 `session.cwd`；
   - 写前备份 `<file>.bak-<时间戳>`。

**后果/验证**

- 用户当前会话 `zmediakit-repair`（`session-721899c1...`）执行 repair：改写 101 处（2 个交付文件路径 + 100 个 meta.cwd），备份保留；DSH 重启/重开会话后按钮应恢复。
- 新增单测：deliverables/meta.cwd 改写与幂等、repair 最长后缀、跨平台导入集成；全量 223 项通过。
- 边界：交付文件若在导入时被 Windows 文件名转换重命名，最长后缀匹配可能失败（保留原路径）；源根外绝对路径不改。
- 关联：ADR-0001 Q4、ADR-0017、SPEC §FR-8、TEST-CASES I-24/R-01、`src/core/session-rewrite.js`、`src/core/import-pack.js`、`src/cli/index.js`。

## ADR-0017 补充二 · 导入/repair 归一化权限预设状态（2026-11-18，Accepted）

**背景**

- 会话最后一条 `permission/preset` 可能是源机器的 `auto`。DSH 恢复会话时 `permission: cannot restore preset "auto" without its active integration`（目标 profile 未启用 auto 集成），会话在 UI 中显示「会话不可用」（composer 占位）。
- 同一会话的 `sandbox/mode` 可能是 `danger-full-access`、`approval/policy` 可能是 `never`，与 `auto` 联动；只改 preset 会留下不一致状态。
- 该状态是运行时权限配置，不是历史消息文本；跨平台导入/repair 应落到目标 profile 可用的默认值。

**决策**

1. 新增 `normalizeSessionAgentState()`：仅当会话出现 `permission/preset = auto` 时生效；
   - `permission/preset` 的 `auto` → `workspace-write`；
   - `sandbox/mode` 的 `danger-full-access` → `workspace-write`；
   - `approval/policy` 的 `never` → `ask`。
2. 跨平台导入时自动调用（`manifest.source.platform !== targetPlatform`），结果写入 `agentStateRewritten`。
3. `repair` 命令对已导入会话同样调用（与文件引用/文件路径修复合并计数）。
4. 无 `auto` 的会话零字节改动；同平台导入保持现状。
5. 已知边界：用户自定义的其它 profile 预设名无法自动映射；本次只处理 `auto`（来源机器最常见的不可恢复预设）。

**验证**

- `session-rewrite` 单测、跨平台导入集成、CLI repair 端到端；全量 **226 项通过**。
- 真实 `zmediakit-repair` 会话 repair 追加 2 处（permission auto→workspace-write、sandbox danger-full-access→workspace-write）；debug 副本重启后 composer 从「Session unavailable」恢复为默认输入框。
- 关联：ADR-0017、SPEC v1.7、TEST-CASES I-25、`src/core/session-rewrite.js`、`src/core/import-pack.js`、`src/cli/index.js`。

## ADR-0018 · 建立宿主跨版本维护闭环（2026-11-23，Accepted）

**背景**

- 本插件运行在 DSH 进程内，依赖一批跨版本不承诺稳定的契约：Cordis 服务与 API、
  服务方法签名（DESIGN §4）、会话文件格式（v4 zstd 多帧）、数据目录布局
  （sessions/、storages/workspace.json、attachments/v1）、事件 schema、Client UI 运行时
  （ModuleLoader/remote/slots/token）、插件加载与安装方言（cordis.patch.yml、dsh.bundle）。
- DSH 桌面版走 nightly 自动更新渠道，本机宿主已从 0.2.2-rc.2 自动更新到 0.2.2-rc.5；
  项目验证基线停留在 rc.2，没有任何检出-修复-回归闭环，宿主破坏只能靠用户报障发现。
- 本机 DSH 核心代码打包在 `app.asar` 内不可读；DSH 本体开源
  （github.com/deepseek-ai/deepseek-harness）且发布到 npm（`@deepseek-ai/dsh` 及
  `@deepseek-ai/dsh-*` 分包），可作为稳定的源码/签名基准。

**决策**（用户批准，2026-11-23；选项：文档+零依赖脚本、npm 包+GitHub 按需对照、
基线=0.2.2-rc.2、手动 runbook、修复策略决策树、文档名 UPSTREAM-COMPAT.md）

1. **依赖清单为唯一权威依赖面记录**：`docs/UPSTREAM-COMPAT.md` §2 按五类
   （A Cordis 服务/API、B 方法契约、C 数据文件格式、D Client 运行时、E 打包分发）逐条登记
   「破坏方式/检出/修复/回归」；新增依赖必须同步更新清单、`scripts/compat/config.mjs`
   的 `WATCH_PACKAGES` 并重新冻结基线。
2. **基线快照 = 契约签名**：`docs/compat/baseline/<dshVersion>.json` 记录 14 个契约包的
   version + integrity + 契约文件 sha256（package.json + lib/src 源码，排除 dist/map/min），
   **不复制第三方源码**（避免体积与许可证问题）；基线版本 = 已完整验证的宿主版本
   （当前 0.2.2-rc.2），升级基线用 freeze 脚本生成新文件、旧文件保留。
3. **零依赖脚本**：`scripts/compat/`（freeze-baseline / check-upstream / probe-host + 手写
   ustar 解析与 registry 访问），纯 Node 内置 API、无子进程；退出码 0=无变化、1=有变化、
   2=错误。受限沙箱下 `node --test` 需 `--experimental-test-isolation=none`。
4. **手动 runbook 触发**：不配置 CI 与定时任务；触发条件 = 本机 DSH 升级 / 用户报告升级后
   异常 / 定期巡检（UPSTREAM-COMPAT §1）。
5. **修复策略决策树**（UPSTREAM-COMPAT §5.1）：engines 范围内小版本 → 直接适配并兼容新旧；
   DSH 0.3 等大版本或格式版本升级 → 先写 ADR 定兼容策略（双版本/升上限/冻结）；不可修复 →
   标注功能降级并写 ADR。修复后重跑 freeze 升基线。
6. **源码基准**：npm tarball（registry.npmjs.org，含 integrity 校验）为运行契约基准；
   GitHub 仓库按需浅克隆做语义对照；**不以本地 app.asar 为基准**。
7. **回归分层**（UPSTREAM-COMPAT §6 R1–R6）：单元+compat 测试 → 脚本网络自测 → CLI 导入导出
   E2E → 真实宿主自检（DSH_PACK_AND_GO_SELFTEST*，一次性 DSH_HOME）→ CDP 冒烟 → 记录收尾。

**后果/验证**

- 新增：`docs/UPSTREAM-COMPAT.md`、`scripts/compat/`（6 文件）、`tests/compat/`（3 文件）、
  `docs/compat/baseline/0.2.2-rc.2.json`（14 包 / 433 契约文件签名）。
- 已演练：check-upstream 检出 rc.2→rc.5 —— 11 包版本变化、24 文件变化、0 增 0 删；
  freeze/check/probe 退出码语义与 compat 测试（20 pass）验证通过。
- 首个待办：对本机已升级的 **0.2.2-rc.5 执行正式检出（D0–D5）+ 回归（R1–R4），通过后升级基线**
  （TASKS.md M10）。
- 边界：探针依赖真实 dsh CLI；网络用例由 `DSH_COMPAT_NETWORK=1` 门控；CI 自动化留待需要时再议。
- 关联：`AGENTS.md` §2/§4、`docs/TASKS.md` M10、`docs/RELEASE.md`（验证版本随基线更新）。

## ADR-0019 · 导入规划先行与原子提交（2026-11-27，Accepted）

**背景**

- 代码审查（14 条问题逐条复核，清单见 `docs/DEVLOG.md` 152）确认导入链路有三处结构性
  问题：`src/host/commands.js:899` 先 `importSessionsToDisk` 落盘、`commands.js:903–917`
  才校验覆盖对象（同 id 会话 cwd 未知时拒绝覆盖为时已晚）；`commands.js:851–878` 边循环边
  `stat`+`readdir` 决定工作区落点，同一包内两个同名工作区在第一次写盘后即被第二次判定为
  「已存在空目录」而复用合并；中途失败会留下半成品（会话写了一半、工作区目录已建但未登记）。
- ADR-0014 决策 9（DEVLOG 120，2026-11-11）为「会话全跳过的导入留下空目录」引入 D3 兜底：
  存在 + 空 + 未登记 → 直接复用。该动机仍然成立（避免二次导入误加 ` (1)` 后迁移覆盖回滚），
  缺少的维度是「本次导入已分配但尚未写文件」。
- 预览（FR-7）用 `inspectPack` 自行推导目标路径，与真实导入（`importPack`）两套逻辑，
  已出现预览不带 ` (1)` 的偏差（`commands.js:691–696`）。

**选项**
- A. 保持逐条写入，事后补校验与清理（改动小，但仍是部分写入，失败后半成品与回滚难以保证）。
- B. 先规划（纯函数算出全部落点与冲突）→ 全量预检 → 暂存写入 → 目录级 rename 提交 →
  失败清理/回滚；host 与 CLI 共用同一实现。

**决定**（用户批准，2026-11-27）

1. 新增 `src/core/plan-import.js`，导出纯函数
   `planImportTargets({ manifest, targetRoot, platform, registeredPathKeys, exists, existsNonEmpty, reserved })` →
   `{ targets: [{ workspaceKey, title, path, action: 'create'|'reuse'|'rename', reason, conversions }], conflicts: [...] }`。
   纯函数不碰文件系统（`exists`/`existsNonEmpty` 由调用方注入），可完整单测。
2. **目标目录判定四步**（替代现有边循环判断）：
   1. 包内工作区路径已在目标端登记（`registeredPathKeys` 命中）→ 复用（不重复登记、不合并文件）；
   2. 同一导入内该路径已分配（`reserved` 命中）→ `标题 (n)`，n 从 1 递增并跳过已存在；
   3. 路径存在 + 空目录 + 未登记 → 复用（保留 ADR-0014 决策 9 的 D3 兜底）；
   4. 路径存在 + 非空 + 未登记 → `标题 (n)`。
3. **原子提交**：会话先写 `<DSH_HOME>/sessions/<projKey>/.staging-<uuid>/<id>/`（与目标同一
   文件系统），全部成功后再目录级 `rename` 到 `<id>/`；工作区写 `<target>.import-tmp-<uuid>/`
   再 `rename` 到最终路径；失败时删除全部暂存目录。已覆盖的会话/工作区文件在覆盖前复制到
   `<DSH_HOME>/dsh-pack-and-go-backup/<时间戳>/`（可追溯恢复）；已原子提交的单元保留
   （取消/失败语义见 ADR-0021）。
4. `importPack` 顺序固定为：读包 → 结构与版本校验 → `planImportTargets` → 全部 fatal 预检
   （冲突/大小写/越界/超限）→ 写盘（暂存 + rename）→ 登记与归组。
5. 预览（FR-7）直接消费 `planImportTargets` 的结果，保证预览路径 = 真实落点；CLI 复用同一
   规划与提交实现（`src/core/apply-import.js`），删除 CLI 内自行读写 `storages/workspace.json`
   的第二套实现（P2-12 的一部分）。

**后果**
- 中途 kill 或异常不再产生半成品；重复导入幂等（已登记路径复用、已存在会话按策略跳过/覆盖）。
- 预览与真实落点一致；CLI 与 host 行为一致。
- 新增必需单元测试：四步判据各分支、A/a 与 a?/a* 同时存在、同名工作区两次导入、中途失败回滚。
- SPEC FR-8/FR-11 与 DESIGN §3.1 同步改写；包格式不变。

**关联**：ADR-0013（目标目录必填）、ADR-0014（决策 3/9）、DEVLOG 100/120/659、
ADR-0020（路径安全）、审查清单 P1-1/P1-2。

## ADR-0020 · 导入路径安全与跨平台转换闭环（2026-11-27，Accepted）

**背景**

- FR-9 承诺导入侧对跨平台风险提供可预览、可撤销的处理，但实现只在导出侧做检测：
  `src/core/workspaces.js:95–103` 只净化相对路径的最后一段，目录段在 `workspaces.js:84–88`
  直接 `path.join` 使用；`detectCaseCollisions` 仅在导出预检 `src/core/preflight.js:227` 调用；
  覆盖前只 `stat` 不备份（`backup.js` 只备份会话）；`src/core/scan.js:105–122` 对符号链接只
  判断 `isFile()` 就打包，目标可在工作区之外。
- 导入侧因此可能出现：Windows 目标写入含 `?*:"<>|` 的名字报 `EINVAL`/`TypeError`；A/a 两个
  文件在大小写不敏感文件系统上互相覆盖；覆盖写丢失用户文件且无法恢复；越界符号链接把工作区
  外文件打进包。

**选项**
- A. 交给 DSH/文件系统报错并中止（体验差，与 FR-9 冲突）。
- B. 导出侧直接拒绝（会破坏已能成功导出的包，历史兼容性差）。
- C. 导入侧闭环 + 导出侧继续提示不拒绝（保留既有可导出范围，导入时按目标平台安全转换）。

**决定**（用户批准，2026-11-27）

1. `src/core/workspaces.js` 新增 `sanitizeRelativePath(relative, platform)`：按段净化，返回
   `{ path, conversions[] }`。规则（platform === 'win32' 启用 Windows 规则）：非法字符
   `<>:"|?*\` 与 `/` 段内替换为 `_`；保留名（CON/PRN/AUX/NUL/COM1–9/LPT1–9，含带扩展名形式）
   前缀加 `_`；段尾空格/点去掉；空段跳过；单段长度上限 255 字节，超出截断并记录转换。
2. 大小写冲突：每个目录维护 `Map<小写名, 实际名>`，同目录第二个同小写名追加 ` (1)`、` (2)`；
   `conversions[]` 记录 `{ from, to, reason: 'case-collision' }`，供预览与报告。
3. 路径过长（Windows）：拼出目标绝对路径，超过 240 字符（含工作区根）时缩短文件名不可行则
   跳过该文件并记 `path-too-long`（报告，不静默）。
4. 符号链接：导出侧 `scan` 解引用前先 `realpath` 并与工作区根比对，越界记 `symlink-outside`
   并跳过（不打包）；导入侧沿用 ADR-0013（目标平台不支持链接时解引用为普通文件）。
5. 覆盖备份：工作区文件覆盖前复制到
   `<DSH_HOME>/dsh-pack-and-go-backup/<时间戳>/workspaces/<相对路径>`，与会话备份同一根；
   复制失败则拒绝该文件覆盖并报错（安全优先）。
6. 预检语义修正：命令入口改为默认执行预检（对齐 ADR-0012 与 SPEC FR-4「开」），
   `--no-preflight` 显式关闭；`--preflight` 保留为兼容别名。
7. 转换报告（FR-9 最后一条）由 `planImportTargets` 的 `conversions` 与 `conflicts` 合并生成，
   随导入结果返回，CLI `--json` 亦输出。

**后果**
- Windows/macOS 目标导入不再因文件名非法整包失败；大小写冲突不互相覆盖；覆盖可回滚。
- `conversions` 成为预览与报告的单一数据源，避免两套推导。
- 导出侧行为不变（不新增拒绝路径），仅增加 `skippedWorkspaces` 报告（P1-4）。
- 需要单测覆盖：目录段非法名、`CON`、`A/a` 冲突、240 字符长路径、越界链接、覆盖回滚。

**关联**：ADR-0013（目标目录）、ADR-0014、ADR-0016（权限位）、SPEC FR-9/FR-10、DEVLOG 152、
审查清单 P1-3/P1-4/P2-13。

## ADR-0021 · 长任务异步化、真实进度与取消（2026-11-27，Accepted）

**背景**

- 代码审查 P2-6：`src/core/progress.js` 的进度协议只有定义与再导出（`src/core/index.js:20`），
  host/CLI/client 零引用；`EXPORT_STAGES`/`IMPORT_STAGES` 也无生产消费者。FR-5/FR-11 要求的
  「总进度条 + 已用时间 + 取消」从未接线。
- 2026-11-11 用户曾决定不做取消与精确进度（T9.2/T9.4）。2026-11-27 的 CODE REVIEW 全项修复
  目标（goal-22bc7db4）明确包含 P2-6，故本节覆盖前述决定；旧任务行保留为历史并标注被本 ADR 取代。
- 现有 exec 路由（ADR-0011）是同步请求：1 GB 包的扫描/打包远超单次 fetch 的合理时长，
  长任务塞进同一个响应会超时、无法显示进度、也无法取消。

**选项**

- A. 长任务仍走同步 `/api/mover/exec`：实现最省，但大包不可用（超时、无进度、无法取消）。
- B. 流式响应（SSE/ReadableStream）：进度实时，但 DSH 的 `connection.fetch.register` 只承诺
  普通请求/响应语义，流式解析依赖未验证的运行时行为，跨版本风险高。
- C. Host 侧任务注册表 + 客户端轮询：请求短、语义简单、与现有 exec 路由同构，牺牲 500ms 级实时性。

**决定**（用户目标明确要求后实施）

1. 新增 `src/host/task-registry.js`：内存注册表，`createTaskRegistry({ ttlMs = 30 分钟, now })`
   导出 `start({ kind, title, run })`、`poll(taskId, cursor)`、`cancel(taskId)`、`list()`、`dispose()`。
   - 任务状态：`running` / `success` / `error` / `cancelled`；`frames[]` 单调追加，
     `poll(taskId, cursor)` 返回 `{ status, frames: frames.slice(cursor), nextCursor, result?, error? }`。
   - 每个任务一个 `AbortController`；`cancel()` 置 `cancelled` 并 `abort(reason)`。
   - 超过 TTL 的已完成任务被清理（`dispose()` 清空定时器）。
2. exec 路由新增三个 action（仍是 `/api/mover/exec` 单一入口）：
   - `task.start`：`{ kind: 'export'|'import', args }` → `{ taskId }`，立即返回；
   - `task.poll`：`{ taskId, cursor }` → `{ status, frames, nextCursor, result?, error? }`；
   - `task.cancel`：`{ taskId }` → `{ cancelled: boolean }`。
   `list`/`find`/`size`/`inspect` 维持同步（毫秒级）。
3. 命令层进度：`exportAllSessions`/`exportWorkspacesOnly`/`importPack` 接受
   `options.onProgress(event)` 与 `options.signal`；事件用 `createProgressEvent`，
   stage 取 `EXPORT_STAGES`/`IMPORT_STAGES`，字段固定 `done/total/bytesDone/bytesTotal/message`。
4. 客户端：预计 >2 s 的操作（导出、导入）改走 task 通道；500 ms 轮询（首帧 ≤300 ms 显示），
   进度条 + 已用时间 + 取消按钮；取消后提示「已取消，已完成的原子提交保留」。
5. 取消语义：尽力而为。原子提交保证「进行中的单元不留半成品」，已提交的会话/工作区不删除；
   导入取消后用户可立即重试（规划四步判据保证幂等）。
6. CLI 维持同步执行（非交互场景），不接取消；`--json` 输出最终结果。

**后果**

- 大包导出/导入不再阻塞界面，进度与取消可用；代价是 500 ms 轮询与 30 分钟内存状态。
- 任务注册表是 Host 进程内存态：DSH 重启后任务丢失（客户端提示重新发起）。
- 需要单测：注册表生命周期/游标/取消/TTL；路由三 action；命令层 onProgress 调用次数与阶段。
- FR-5/FR-11 的「取消」重新生效；T9.2/T9.4 标记为「被 ADR-0021 取代」。

**关联**：ADR-0011（exec 路由）、SPEC FR-5/FR-11、DEVLOG 160、审查清单 P2-6。

## ADR-0022 · 预览真实性：机器名、真实落点与附件冲突（2026-11-27，Accepted）

**背景**

- 代码审查 P2-7：`inspectPack` 的预览与真实导入不同构——
  `src/host/commands.js:195/:487` 的 `buildManifest` 未写 `machineName`（FR-7 要求来源机器名）；
  `workspaceConflicts` 用 `sourcePath` 比较（跨平台恒空，`:717–725`）；附件冲突硬编码 `[]`；
  预览目标路径不带 ` (1)` 后缀（`:691–696`），与 `planImportTargets` 的真实落点不一致。

**决定**

1. manifest 增加可选字段 `machineName`（`os.hostname()`，可含用户可读名），导出选项
   `--no-machine-name` 关闭；`parseManifest` 对缺失字段保持兼容（schemaVersion 不变）。
2. 预览的冲突与目标路径一律来自 `planImportTargets`（与真实导入同一函数）：返回
   `targets[]`（含 `path/action/reason`）与 `conflicts[]`；不再用 `sourcePath` 推导冲突。
3. 附件冲突：检查目标会话目录是否已存在相同 sha256 的对象（`attachments/v1/objects/<hex2>/<sha256>`
   与 `file-objects`），存在则记 `attachments.conflicts[]`（共用/覆盖说明），数量与大小随预览返回。
4. 预览返回 `machineName`、`sourceDshVersion`、`sourcePlatform`（已有字段保持）。
5. 客户端：`overwrite` 策略时先展示二次确认（列出将被覆盖的会话 id/标题与工作区路径），
   确认后才发起导入。
6. 兼容性：`machineName` 为可选新增字段，旧包预览显示「未知」；不改变包格式版本。

**后果**

- 预览与真实导入同源，P2-7 的四条偏差消失；客户端多一次确认点击。
- 需要单测：manifest 含/不含 machineName、预览 targets 与导入一致、附件冲突检测、幂等预览。

**关联**：ADR-0019（planImportTargets）、SPEC FR-7、DEVLOG 161、审查清单 P2-7。

## ADR-0023 实现口径收敛：删除未接线实现、统一工作区标题规则（2026-11-27）

**背景**：T13.5 清理代码审查中的死代码（P2-12）时发现三处「只有定义 + 测试」的实现，
以及 Host 与 CLI 两条路径对「工作区标题重名」的规则不一致。

**决策**

1. **删除** `buildPathMap`、`mapCwdForWorkspace`（`src/core/path-map.js`）：目标路径生成已由
   `planImportTargets`（ADR-0019）与 `safeDirName` 承担，旧实现没有任何生产调用方。
2. **删除** `stageAttachments`（`src/core/attachments.js`）：附件导出改为「按引用按需读包内条目」
   （`readZipEntry`），不再复制到暂存目录；`restoreAttachments` 保留。
3. **删除** `src/core/backup.js`（`createBackupTransaction`）：覆盖备份由
   `restoreWorkspaceFiles` 的逐文件复制与 `commitStagedDirectory` 的旧目录整体移入备份承担，
   不再维护第三套回滚事务；ADR-0019 §3 的表述已同步为「原子单元 + 可追溯备份」。
4. **统一标题规则**：新增 `src/core/workspace-title.js` 的 `resolveWorkspaceTitle`，
   Host 的 `registerWorkspaces` 与 CLI 的离线 `workspace.json` 写入共用（路径已登记不改名；
   新路径 + 标题冲突追加 `（导入 N）`）。
5. **修正净化缺陷**：`safeDirName` 与 `sanitizeWindowsName` 的正则缺少 `g`，导致一个名字里
   只有第一个非法字符被替换（`a:b*c` → `a_b*c`）；替换使用全局正则，检测保留非全局版。

**后果**：公共 API 更小、无零引用导出；Host 与 CLI 的重名行为一致；含多个非法字符的文件名
在 Windows 目标上可正常落盘。

## ADR-0024 · DSH 0.3.0 兼容边界：引擎范围、工作目录事件、origin 谱系与 SQLite 存储（2026-12-14，Accepted）

**背景**：DSH 升级到 0.3.0-rc.1 后，按 [UPSTREAM-COMPAT.md](UPSTREAM-COMPAT.md) 检出得到以下事实：
`engines.dsh` 上界 `<0.3.0` 会在 0.3.0 正式版被拒载；宿主 `engines.node` 抬为
`^24.22.3 || >=26.13.1`；`working-directory/change` 已废弃，改由 `workspace-root/change`
（`data.cwd` + 可选 `data.host`）承载；`origin` 新增 `side`/`rewind`；可选 SQLite 持久化的
`list()` 条目不提供 `location.path`/`sizeBytes`，且由 `sessions/.segments/*.json` 路由标记。
相应检出见 [detect-0.3.0-rc.1.md](compat/reports/detect-0.3.0-rc.1.md)。

**决定**

1. **引擎与 CI 范围**：`engines.dsh` 扩为 `>=0.2.0 <0.4.0`（保留 0.2.x 旧宿主，同时容纳 0.3.x
   与后续 0.3 预发布）；`engines.node` 同步为 `^24.22.3 || >=26.13.1`（不覆盖 Node 25.x，与
   宿主声明一致）；CI 的 `test` 与 `host-boot` 统一 Node `24.22.3`，host-boot 钉
   `@deepseek-ai/dsh@0.3.0-rc.1`。
2. **工作目录事件（方案 3A）**：`src/core/session-rewrite.js` 同时识别旧 `working-directory/change`
   与新 `workspace-root/change`，映射 `data.cwd`；`workspace-root/change` 带 `data.host` 时在
   导入改写中剥离 `data.host`（迁移包不携带源机远端执行句柄/凭据，回落目标本机执行），不把
   `host.cwd` 当本机路径映射；`repair` 同样修复两种事件的 `data.cwd`，但保留 `host` 字段。
   导入触发条件从「仅跨平台」扩为「跨平台或源/目标 cwd 不同」（同平台换目录也重定位）。
   旧 `working-directory/change` 兼容保留到 0.2.x 产物；包格式不变。
3. **origin 谱系**：导出默认连带规则保留 `origin='subagent'`，并把 `origin='side'` 视为 fork
   后代随父导出；`origin='rewind'` 的 `parentSession` 指向已归档作废的旧会话，默认不自动向上
   拉取（用户显式勾选仍可导出），避免旧会话在目标机复活。`rebuild.js` 通过 `stat()` 保留源
   header 的 `isSeeded`/`delegationDepth`/`origin`/`agentPreset`/`parentSession`（stat 缺失时
   回落到旧默认）；导入 header 改写继续原样保留其余字段。
4. **SQLite 会话存储边界**：当前版本只支持导出/覆盖默认 JSONL 存储的会话。SQLite 托管的会话
   （`sessions/.segments/*.json` 路由标记或无 `location.path` 的快照）在目录中列出，但导出列表
   置灰并标注暂不支持，Host/CLI 全选时报错、混选时默认跳过并显式提示、`--strict` 中止；导入
   `inspect` 标注 `kind:'sqlite-storage'` 不可覆盖，`skip` 不写孤儿 JSONL，`overwrite` 在写盘前
   以 `PACK_INVALID` 拒绝（即使磁盘存在旧 JSONL 残影）；全新会话仍正常写 JSONL，目标 DSH 可懒
   迁移到 SQLite。未知字段/版本不猜测，不引入 SQLite 原生驱动或第三方依赖。

**选项与取舍**

- 引擎范围选「保留 0.2.x + 0.3.x」而非只支持 `>=0.3.0`：避免已有 0.2 用户被迫升级，且 0.3.0-rc.1
  运行时本身已按 prerelease 匹配加载通过；仅支持新版属破坏性边界，需要额外迁移公告。
- 工作目录选方案 3A（双事件兼容 + 剥离远端 host）而非保留/改写 `host.cwd`：`host` 是源机执行
  主机句柄而非可移植路径，迁移后无法保证远端主机存在；删除可保证本机工作目录投影一致。
- SQLite 选「显式边界」而非适配：读取 SQLite 需原生数据库协议/依赖，属新功能且超出维护期冻结；
  静默忽略或误把残留 JSONL 当会话会造成假覆盖/数据丢失，因此全链路显式拒绝 + 提示。

**后果**

- 包格式 `SCHEMA_VERSION = 2` 不变，0.2.x 历史包仍可导入；CLI 命令/选项与 `/api/mover/exec`
  action、错误码保持只增不删不改义。
- 0.3.0 会话的 `workspace-root/change.data.host` 在跨平台/重定位导入后被剥离（本地化）；同
  平台同目录时字节保真。
- SQLite 会话当前不可导出/不可覆盖，UI 与 CLI 都必须给出明确提示而非静默丢数据。
  相关行为由 `sqlite-routing.js`、`catalog.js`、`commands.js`、`cli/index.js`、`client.js` 与对应
  单测/E2E 覆盖。

**关联**：ADR-0007、ADR-0017 及其补充、ADR-0018、SPEC v1.10 §1.3/FR-8/FR-14/§10/§12、
DESIGN §4/§4.1、fix-0.3.0-rc.1.md、DEVLOG 179–182。

## ADR-0025 · 需求规格 v2.0 重构：目标机原生等价性模型、未分组/置顶归档/CLI 对齐与规格自演进契约（2026-12-22，Accepted）

**背景**：v1.10 及此前各版的 `SPEC.md` 以「跨平台迁移」为主轴逐版打补丁：旧版 `§1 调研结论（源码草稿）` 与 `§13 实现顺序（CLI 阶段待定）` 已过期，增量要求又零散堆在 `FR-8` 末尾，导致「跨平台」被误读为唯一触发条件、CLI 与 Web UI 两条导出入口的闭包范围持续分叉。与此同时，DSH `0.3.0` 已形成完整的持久化上下文面（存储域、Header 与 65 种持久化事件），但宿主仍在演进；如果每次宿主新增持久化域或事件都要求维护者逐行审查 DSH 源码，规格必然再次失速。需要一次以用户可感知结果为中心的需求规格重构，并用 ADR 固定双轨生命周期与自演进职责边界。

**决定**

1. **双轨生命周期定位**：外围产品特性维持冻结——不做云同步、账号/凭据迁移、插件本体搬运等；但「目标机原生等价性」不是一次性交付，它随 DSH 宿主上下文结构演进受控持续迭代，任何规格升版都必须先经 ADR。北极星：导入另一台机器/平台的 DSH 后，使用体验就像该工作从一开始就在目标机器目标目录原生进行一样（除显式声明的物理/安全非等价边界外）。目标覆盖跨平台、跨安装形态（Desktop / Web / CLI / 自定义 `DSH_HOME`）以及同平台跨机器/跨实例。

2. **目标机原生等价性（Native-Origin Equivalence）模型**：在 SPEC v2.0 §1 建立 `EQ-1`~`EQ-5` 五条可证伪公理：EQ-1 视图与组织等价；EQ-2 历史检视与交付物可达等价；EQ-3 无缝续写与执行环境等价；EQ-4 工作区文件系统等价；EQ-5 双入口采集等价（Web UI & CLI Parity）。同时以 DSH `0.3.0` 全量存储域、Header 与 65 种持久化事件为基线，逐项归入五类上下文处置策略：`REMAP_PATH`（重映射路径）、`LOCALIZE_ENV`（剥离/归一化源机环境绑定）、`BUNDLE_CLOSURE`（闭包连带、重映射引用并分配新身份）、`VERBATIM`（历史正文、调用参数/结果与其余身份字段保真）与 `BOUNDARY_EXCLUDE`（显式排除的源机瞬态、外部资产与实验性存储）。分类原则：历史事实不篡改，环境/路径等上下文按策略改写，必须连带或显式边界化的内容不得静默丢失。

3. **四项明确拍板的规格补完**：
   1. **`LOCALIZE_ENV` 跨客户端统一生效**：`workspace-root/change.data.host` 剥离回落目标本机，`permission/preset = 'auto'` 及伴随的 `sandbox/mode = 'danger-full-access'`、`approval/policy = 'never'` 归一化为 `workspace-write` / `ask`，不再局限于跨操作系统；凡跨客户端/重定位导入（含同 OS 跨机器，如 Windows 台式机 → Windows 笔记本）一律生效。`VERBATIM` 仅限历史快照，环境绑定不是历史正文。`repair` 保持同一口径。
   2. **未归入工作区会话（无 `workspaceKey`）落点**：导入时重绑定到 `<目标目录>/_ungrouped`，自动创建该真实目录，但**绝不将其登记进 `workspaceRegistry`**——既满足目标机 `isAbsolute` 与目录存在性要求、保证跨平台可打开续写，又防止被后续登记的工作区误吞并，忠实保留「未分组」视图，不覆盖目标端其它已有会话状态。
   3. **置顶与归档状态恢复**：在 `.dshpack` v2 的 `manifest.sessions[]` 增加可选布尔字段 `pinned?: boolean` 与 `archived?: boolean`（缺省 `false`），利用 `manifest.js` 的未知字段前向兼容能力，**不升级 `schemaVersion = 2`**；新包写出这两个字段、旧导入端忽略未知字段仍可导入，新旧包双向兼容。导入端按 manifest 恢复本次导入会话的置顶/归档状态（`storages/workspace.json` 的 `global.pinnedSessionIds` / `global.archivedSessionIds`），不覆盖目标端其它已有会话的状态；Web UI 与 CLI 导出均从原生状态/`workspace.json` 采集。同时在 manifest 契约中明确已有的 `parentSessionId?: string`、`origin?: 'subagent'|'side'|'rewind'`。
   4. **CLI 与 Web UI 导出规格统一**：独立 CLI `dsh-pack-and-go export` 默认读取 `<DSH_HOME>/storages/workspace.json` 关联工作区元数据与 `pinned`/`archived` 标记，默认连带 `origin='subagent'|'side'` 谱系与被事件引用的附件（`attachments/v1/{objects,file-objects,files}` 的 `attachmentId` 闭包），并支持可选携带工作区文件（如 `--include-files`）；同时 100% 保持既有 CLI 命令与参数、`/api/mover/exec` 既有 action 与错误码只增不删不改义。核心会话改写层应收敛为单趟重绑定管道，消除两入口分叉。

4. **规格自演进与分层原则（What vs How）**：`SPEC.md` 只定义完备性约束原则（What）——静态全集差集为空、动态源路径残留扫描、动态 `DSH_HOME` 落盘文件差集——不写操作命令与脚本细节；具体差集比对脚本与黑盒探针操作流归属 `docs/UPSTREAM-COMPAT.md`（How，下一阶段重构）。维护者只把关用户可感知的等价目标（EQ-1~EQ-5），不承担审查 DSH 源码完备性的责任；由 §7 定义的四类宿主信号触发五步闭环（信号检出 → 归类入 §1.2 五类策略 → `DECISIONS.md` 追加 ADR → 更新 `SPEC.md` 升版 → 驱动 `DESIGN` / `src` / `TEST-CASES` / CI 夹具 / `UPSTREAM-COMPAT` 同步）。SPEC v2.0 §8 如实记录 `0.4.0` 现行实现待对齐的 G-1~G-4 四项增量差项，本阶段只立规格基准，不改 `DESIGN` / `UPSTREAM-COMPAT` / 核心代码。

**选项与取舍**

- 选「规格重构 + 北极星等价模型」而非继续在 `FR-8` 追加补丁：补丁式增量无法表达「同 OS 跨机」「CLI 与 Web UI 对齐」等结构性缺口，也无法给出可证伪验收；重构保留 FR/NFR 编号与全部现行约束，只重组叙事与覆盖。
- 选「双轨生命周期（外围冻结、等价性受控迭代）」而非全面解冻：保留「功能冻结」的产品边界，避免范围蔓延；同时不把紧跟宿主演进误判为「加功能」。
- 选「跨客户端/重定位即本地化 `auto` 权限与 `data.host`」而非仅跨 OS 触发：不同客户端/机器上的 permission/sandbox 预设与远端 host 句柄绑定的是源环境，同 OS 跨机同样不可移植，只按 OS 判断会在真实同平台接力场景恢复会话失败或执行语义不等价。
- 选 `<目标目录>/_ungrouped` 且不登记 `workspaceRegistry` 而非复用某工作区或保留源 cwd：源 cwd 在目标平台可能非 `isAbsolute` 或不存在；落进别的工作区会破坏未分组视图；显式保留真实的独立目录既满足宿主校验又避免误吞并。
- 选「`schemaVersion = 2` 上增可选字段」而非升 v3：`manifest.js` 的未知字段宽容使可选字段天然向前/向后兼容，不破坏 0.2.x/0.3.x 历史包与旧导入器；升 v3 会触发无必要的兼容破坏。
- 选「CLI 默认对齐 Web UI 闭包并新增可选 `--include-files`」而非另立 CLI 专属格式：双入口共用同一闭包规则才可谈 EQ-5；默认不携带工作区文件保持既有 CLI 行为与包体积预期，`--include-files` 为可选增量，既有命令/参数不变。
- 选「SPEC 只写 What、UPSTREAM-COMPAT 承载 How」而非把脚本细节写进规格：规格要稳定、可验证；脚本与探针会随宿主版本演进，放在兼容手册并在下一阶段重构，避免规格再次过期。

**后果**

- `docs/SPEC.md` 升版至 **v2.0**（首行可被 `scripts/check.mjs` 的 `SPEC_VERSION` 正则识别），按 §0–§8 + 附录组织；删除过期的调研草稿与实现顺序章节，完整保留 FR-1~FR-16、线框、NFR-1~NFR-6.6、性能表、300 MB 内存峰值、500 ms 轮询、安全红线、4 GiB 上限、30 min TTL、`.dshpack` v2 布局与 v0.2–v1.10 演进史。
- 三大维护期兼容契约不变：`.dshpack` 维持 `SCHEMA_VERSION = 2` 向后与前向兼容；既有 CLI 命令/参数、`/api/mover/exec` 既有 action 与 `E_*` 错误码只增不删不改义；零外部运行时依赖。
- 规格与现行 `0.4.0` 实现存在已诚实登记的 4 项差项：`G-1`（`LOCALIZE_ENV` 仍绑定跨平台判断，同平台跨机未归一化 `auto`）、`G-2`（未分组会话未重绑定 `_ungrouped`）、`G-3`（`pinned`/`archived` 未采集/恢复）、`G-4`（CLI 未关联 `workspace.json`/未默认连带谱系附件/无 `--include-files`，改写层待收敛单趟管道）。它们作为下一阶段 `DESIGN`/`UPSTREAM-COMPAT`/核心代码重构的销账清单，关闭前不得宣称已通过对应验收；本阶段不改任何源码或非范围文档。
- 版本指针联动：`README.md` 徽章/文档表/状态区、`docs/INDEX.md` 状态与文档地图、`docs/DEVLOG.md` 187 同步到 v2.0 / ADR-0025；`docs/TEST-CASES.md`、`docs/DESIGN.md`、`docs/UPSTREAM-COMPAT.md` 在下一阶段按 §7 五步闭环同步（本阶段禁止修改）。
- 风险：后续宿主新增持久化域/事件若未触发 §7 信号与 ADR，规格会再次滞后；以 `scripts/check.mjs` 的版本校验与 UPSTREAM-COMPAT 巡检作为门禁。

**关联**：ADR-0005、ADR-0007、ADR-0014、ADR-0016、ADR-0017 及其补充一/补充二、ADR-0018、ADR-0020、ADR-0024；SPEC v2.0 §0–§8 与附录、DEVLOG 187、后续 DESIGN/UPSTREAM-COMPAT/TEST-CASES 重构。

---

## ADR-0026 · 交互理解成本与跨平台体验优化：导出智能联动、自动预览、接力谱系与权限矩阵补强（2026-12-23，Accepted）

**背景**：用户验收 Phase 2B 交互评审时，逐条核对了 `SPEC.md v2.0` 的需求文本与 `0.4.0` 现行实现（`host/commands.js`、`core/plan-import.js`、`core/workspaces.js`、`client/client.js`），发现三类漂移与安全缺口：

1. **导出侧理解成本与元数据漂移**：`host/commands.js` 仅在 `includeFiles === true` 时才写入 `manifest.workspaces[]` 与 `session.workspaceKey`，且标题取 `basename(cwd)` 而非工作区真实标题——不带项目文件导出对话时丢失工作区归属，在 `v2.0` 下还会被误判为未分组跌入 `_ungrouped`；`client.js` 的 `includeAttachments` 默认 `false`、`commands.js` 仅在 `options.attachments === true` 时采集附件，与 `FR-4`「附件 默认开」矛盾且藏在高级折叠区；`includeFiles` 开关不随所选工作区联动；`preflightWorkspace` 在 zip 写完之后才二次遍历磁盘（且 `exportWorkspacesOnly` 漏跑预检），磁盘元数据 I/O 翻倍。
2. **导入侧防误操作与接力谱系缺口**：`client.js` 需手动点「预览」；未预览直接以「覆盖」开始导入时因 `preview === null` 绕过了 `ADR-0022` 的覆盖二次确认；`plan-import.js` 按旧 `ADR-0014 #10` 只要父会话本次 `action === 'skip'` 就级联跳过所有子会话，导致默认 `skip` 策略下二次增量接力时，源端在既有主会话下新开的 `side` / `subagent` / fork 会话被静默跳过；`_ungrouped` 未在落点规划阶段预留，用户恰有同名工作区时会碰撞；侧栏标题 `proj（导入 1）` 与物理目录 `proj (1)` 后缀差异不透明；置顶/归档状态未按 DSH `@deepseek-ai/dsh-workspace` 的互斥不变量原子合并。
3. **跨平台权限安全缺口**：`core/workspaces.js` 对 `sourcePlatform === 'win32'` 且 `(fileMode & 0o111) !== 0` 的文件执行 `chmod(target, fileMode & 0o777)`，把 Windows libuv 合成的 `0o100777` 落盘为 **`0777`（world-writable）**；从 Windows 迁出的 `#!` 文本脚本不会推断可执行位；覆盖只读文件（如 `.git/objects/**` `0444`）或合并进收紧目录（`0500` / `0555`）会 `EACCES`/`EPERM`；`* → win32` 目标忽略 POSIX 权限时没有聚合计数，未兑现「忽略并记录」。

**决定**

1. **导出元数据与项目文件实体解耦**：只要导出会话的规范化 `cwd` 命中源端已登记工作区（Host：`workspaceRegistry`；CLI：`<DSH_HOME>/storages/workspace.json`），无论 `includeFiles` 开或关都必须写出 `session.workspaceKey` 与对应 `manifest.workspaces[]` 记录，保留源端真实 `workspace.title` 与原生顺序；`includeFiles === false` 时该条目 `fileCount = 0`、`sizeBytes = 0`，不写 `workspaces/<key>/files/*`，`manifest.mode = 'sessions'`。导入端据元数据在 `<targetRoot>/<title>` 建立或复用工作区目录并归组对话，不覆盖目录内已有项目文件。仅真正不属于任何已登记工作区的会话省略 `workspaceKey`（导入落 `_ungrouped`）。
2. **附件默认开启**：Web UI、Host、CLI 统一 `attachments = true`（Host `options.attachments !== false`；CLI 高级选项或 `--no-attachments` 显式关闭），采集全事件闭包引用的附件，附件缺失不阻断导出但在结果中如实报告。
3. **Web UI 智能联动与零术语摘要**：保留顶部双入口（兼容 `ADR-0015`），左标签改为「按对话与工作区选择（默认）」，右标签改为「仅空工作区或项目文件」（`mode = 'workspaces'`）。「同时打包项目文件（`includeFiles`）」三态：所选会话关联的已登记工作区数为 `0` 时置灰（`disabled = true, checked = false`，提示「所选对话未关联项目文件夹」）；用户未手动切换过（`userTouchedIncludeFiles === false`）时，首次勾选任一工作区行或其下对话使关联工作区数 `> 0` 自动置 `includeFiles = true` 并防抖触发目录体积估算；一旦手动切换过，后续增减会话均尊重用户选择不再改写。底部固定摘要栏：`includeFiles = true` → `已选 M 个工作区 · N 个对话 · 含项目文件约 X MB（默认含对话附件）`；`includeFiles = false` 且 `M > 0` → `已选 N 个对话（保留 M 个工作区归组，不含项目代码文件）`；`includeFiles = false` 且 `M = 0` → `已选 N 个未分组对话（默认含对话附件）`。打开「显示已归档」后允许显式勾选已归档会话（manifest 写 `archived: true`），工作区行级「全选」默认仍只全选未归档会话。
4. **单次扫描 + 预检前置**：`scanWorkspace` 单次遍历产出条目元数据后，在 `pack-sessions` / `pack-workspaces` 之前直接基于内存条目完成 `preflight`，覆盖两种导出模式，磁盘元数据 I/O 减半，严格符合 `EXPORT_STAGES`。
5. **自动轻量预览 + 覆盖二次确认防绕过**：选定或修改 `.dshpack` 路径或目标目录 `targetRoot` 后，前端 250 ms 防抖自动触发 `inspect`（只读 zip 中央目录 + `manifest.json`，满足 `NFR-6.5`），保留手动刷新按钮兜底；当 `importConflictMode === 'overwrite'` 且发起导入时当前 `(packPath, targetRoot)` 无有效 `preview`，必须先 `await inspect` 拿到真实冲突清单，冲突数 `> 0` 时强制弹出二次确认框。
6. **增量接力谱系放行规则（修订 ADR-0014 决策 10）**：区分「父会话在目标机缺失」与「父会话因目标机已存在且可读而被 `skip`」——子会话 `origin === 'rewind'` 放行（`B-2` 本就不连带废弃旧父）；父本次 `action ∈ {'import', 'overwrite'}` 放行；父本次 `action === 'skip'` 且 `existingIds.has(parentId)`（目标机可用会话集已存在）放行新子/`side`/fork 会话导入并挂接目标机既有父会话；仅当父既不在本次写入集也不存在于目标机可用会话集时才降级为 `skip`（`reason: 'missing-parent'`）并写入警告。
7. **`_ungrouped` 双保险**：包内存在无 `workspaceKey` 会话时 `planImportTargets` 预先在 `reserved` 集合中预留 `<targetRoot>/_ungrouped`（用户真有同名工作区时自动顺延为 `_ungrouped (1)`）；无 `workspaceKey` 会话 `targetCwd = <targetRoot>/_ungrouped`，写入阶段幂等 `mkdir`，绝不登记进 `workspaceRegistry` / `storages/workspace.json`；移除 `commands.js` 对无 `workspaceKey` 会话按路径反查工作区挂接的旧兜底；预览与结果中独立列示 `未归入工作区 → <targetRoot>/_ungrouped（N 个对话，不创建侧栏工作区）`。
8. **侧栏标题与物理目录消歧同屏**：`inspectPack` 预览同时经 `resolveWorkspaceTitle` 计算计划侧栏名（如 `proj（导入 1）`）并与 `planImportTargets` 的物理目录路径（如 `.../proj (1)`）并列展示。
9. **置顶/归档互斥原子合并**：遵守 `@deepseek-ai/dsh-workspace` 不变量（`global.pinnedSessionIds` 与 `global.archivedSessionIds` 互斥；归档会话移除置顶但保留在 `workspace.sessionIds`）。导入仅对本次实际写入（`action ∈ {'import', 'overwrite'}`）的会话 ID 集合更新两个全局集合：`archived === true` → 加入 `archivedSessionIds` 并从 `pinnedSessionIds` 移除（同时为 true 时以 `archived` 为准）；否则 `pinned === true` → 加入 `pinnedSessionIds` 并从 `archivedSessionIds` 移除；否则均移除。`skip` 会话及目标机其它无关会话绝不触碰。Host 与 CLI 共享纯 Node 合并原语（拟抽离 `src/core/workspace-state.js`；CLI 走 `<file>.tmp-<pid>-<uuid>` + `rename` 原子替换）。
10. **跨平台权限矩阵（扩展 ADR-0016）**：
    - `win32 / 未知源 → POSIX`：对 `(fileMode & 0o111) !== 0` 的文件强制归一化为 `chmod(target, 0o755)`，绝不透传 Windows 合成的 `0o022` 写位；普通非可执行非脚本文件不执行 `chmod`，保持目标机 `0o666 & ~umask`（默认 `0644`）；
    - 新增 `win32 / 未知源 → POSIX` `#!` Shebang 文本脚本智能赋权 `0755`：仅当目标非 win32、源为 win32 或未知源且文件原本无 exec 位时，对内存中的 `file.data` 做纯内存 O(1) `hasValidShebang(buffer)` 检查（`length >= 4`、`0x23 0x21`、首行至首个 `\n` 或前 128 字节内无 `0x00`、`#!` 后可选空白紧跟 `/`），命中执行 `chmod(target, 0o755)`，计入 `modes.applied++` 与 `modes.inferredExec++`，并在 `conversions[]` / 转换报告记录 `kind: 'inferred-shebang-exec'`；`POSIX → POSIX` 不做 Shebang 改写，严格按源包 `mode & 0o777` 保真；
    - 只读目标与收紧目录解锁：POSIX 目标下待写目标的已存在祖先目录（在 `<targetRoot>` 之内）缺少 owner `rwx` 时临时 `chmod(dir, (st.mode & 0o777) | 0o700)`，并把最终目标 `dirMode`（包内有该目录条目取包内 `mode & 0o777`，否则保留原 `st.mode & 0o777`）压入第二阶段深→浅恢复队列；已存在只读目标文件（POSIX `(st.mode & 0o200) === 0`，Windows `FILE_ATTRIBUTE_READONLY`）在 `copyFile` 备份后先临时 `chmod(target, 0o600)`（Windows 为 `0o666`）再 `writeFile`，写完施加矩阵规定的最终 `mode`；
    - `* → win32`：不对带 exec 或受限权限位的条目 `chmod`，聚合计数 `modes.ignoredOnWin32++` 并在转换报告/结果输出一行汇总；
    - 特权位：POSIX 恢复始终取 `mode & 0o777` 剥离 `setuid (0o4000)` / `setgid (0o2000)` / `sticky (0o1000)`，源 `mode & 0o7000 !== 0` 时额外计入 `modes.strippedSpecialBits++`。

**选项与取舍**

- 选「元数据恒写、文件按开关」而非要求用户先开项目文件：工作区归属是会话组织语义的一部分，与是否携带代码实体正交；`fileCount: 0` 让导入端无需猜测即可恢复归组。
- 选「首次自动开启 + 手动记忆」而非每次强制同步：消除「勾了工作区却没打包文件」的困惑，又不夺走用户显式关闭的意图；置灰态显式解释 `0` 工作区的原因。
- 选「自动预览 + 发起前再校验」而非禁止覆盖模式：保留高级用户的覆盖能力，同时把确认门禁建立在真实 `preview` 冲突清单上，避免 `preview === null` 的旁路。
- 选「父 `skip` 但已在目标机则放行子会话」而非一律级联跳过：增量接力是主流场景；旧规则把「目标机已有父」误当「父缺失」，只有真正缺失才应降级告警。此修订仅放宽 `rewind` 与既有父两处，不改变 `B-2` 语义。
- 选「`_ungrouped` 预留 + 绝不登记」而非复用现有目录：防止用户真实工作区被误吞并或误登记进侧栏。
- 选「win32 源 exec 位一律 0755」而非 `mode & 0o777` 透传：libuv 在 Windows 上为 `.exe/.bat/.cmd` 合成 `0o100777`，透传会制造 world-writable 安全漏洞；`0755` 是脚本类迁移的最小可执行权限且不开放组/其他写。
- 选「Shebang 推断仅限 win32/未知源 → POSIX」而非全矩阵：POSIX 源已有真实 mode，强行推断会覆盖源端刻意 `0644` 的意图。
- 选「聚合计数 `ignoredOnWin32`」而非逐文件告警：Windows 目标忽略 POSIX 权限是常态，逐文件刷屏会淹没真正的失败信息。

**后果**

- `docs/SPEC.md` 升版至 **v2.1**（2026-12-23）：首行标题、顶部状态行与 ADR 指针更新；`§1.2.1 B-2`、`FR-2 / FR-4 / FR-7 / FR-9 / FR-10 / FR-11 / FR-14`、`NFR-5`、`§6.4.3` 按本 ADR 补齐；`§8` 标题更新为 `v2.1 规格与 0.4.0 现行实现待对齐差项表`，保留 `G-1 ~ G-4` 编号与销账门槛不变，新增 `G-5`（交互与接力谱系）与 `G-6`（跨平台权限）且均为 Open，待 Phase 3 实现并由测试销账；附录追加 `v2.1（相对 v2.0，2026-12-23，ADR-0026）` 摘要。`§1.2.2 / §1.2.3 / §1.2.4` 三张表及 `14 域 / 9 Header / 65 事件 / 3 origin / 6+3+2+54=65` 汇总声明逐字不变。
- `docs/DESIGN.md` 按 `SPEC v2.1` 全量重构为 `§0–§9`：需求双向追溯表、导入/导出行为决策树、单趟重绑定管道、3×3 权限矩阵；原 `§4` 核实的 DSH Cordis 服务签名与协议细节保留为 `§9`，并保留 `0.2.2-rc.1 / 0.2.2-rc.5 / 0.3.0-rc.1 / 0.3.0-rc.4` 核实历史。
- 三大维护期兼容契约不变：`.dshpack` 维持 `SCHEMA_VERSION = 2`，`pinned` / `archived` / `parentSessionId` / `origin` 仍为可选字段；CLI `export` / `import` / `repair` 既有选项、`/api/mover/exec` 既有 action、`E_*` / `PACK_INVALID` 错误码与 `EXPORT_STAGES` / `IMPORT_STAGES` 全部保留；零外部运行时依赖，仅用 Node.js `^24.22.3 || >=26.13.1` 内置 API。
- 版本指针联动：`README.md`（`spec-v2.1` 徽章、需求规格 v2.1、状态区 `SPEC v2.1`）、`AGENTS.md`（§0 与 §3 目录树 `v2.1`；§2 服务依赖行指针 `docs/DESIGN.md §4` → `§9`）、`docs/INDEX.md`（状态 `SPEC v2.1`、活文档地图 `ADR-0001~0026`、下一步与最近变更）、`docs/DEVLOG.md` 追加 193（本提交）与 194（DESIGN 重构）。
- 本 ADR 只固化文档契约；`src/`、`tests/`、`scripts/`、`package.json`、`.github/` 与其它文档在 Phase 2B 均不修改，`G-1 ~ G-6` 的代码销账留给 Phase 3。
- 风险：`G-5` / `G-6` 关闭前，`0.4.0` 的现行行为与本 ADR 不一致属已登记差项，不得据此宣称验收通过；`ADR-0014` 决策 10 的原文保持只读，其修订以本 ADR 为唯一依据。

**关联**：ADR-0002、ADR-0003、ADR-0005、ADR-0006、ADR-0007、ADR-0014（决策 10 由本 ADR 修订）、ADR-0015、ADR-0016（由本 ADR 扩展）、ADR-0017 及补充一/补充二、ADR-0019、ADR-0020、ADR-0021、ADR-0022、ADR-0023、ADR-0024、ADR-0025；`SPEC.md v2.1` §1.2.1、FR-2/4/7/9/10/11/14、NFR-5、§6.4.3、§8 `G-5`/`G-6` 与附录；`DESIGN.md` §3/§4/§5/§6/§7/§8；DEVLOG 193、194。

---

## ADR-0027 · 适配 DSH 0.4.0 工作区环境模型（workspace v3 多目录）、`environment/change` 会话事件与导出高级选项默认值（2026-04，Accepted）

**背景**：DSH 宿主发布 `0.4.0-rc.1`（release `dsh-v0.4.0-rc.1`）。按 [UPSTREAM-COMPAT.md](UPSTREAM-COMPAT.md) 执行 D0–D3 巡检与防线 ① 静态差集扫描（`check-upstream` 检出 17 个监控包 147 个文件变更，`audit-context --target 0.4.0-rc.1` 扫描 398 个依赖包）后，确认以下契约与上下文结构变化：

1. **宿主启动兼容性硬门禁**：`@deepseek-ai/dsh-app-boot@0.4.0-rc.1` 新增启动期 `semver.satisfies(hostVersion, manifest.engines.dsh, { includePrerelease: true })` 预检。现行 `engines.dsh: ">=0.2.0 <0.4.0"` 会被判定不兼容，导致插件在启动期被禁用并被 `dsh plugin add` 拒绝。
2. **工作区多目录环境模型与 `storages/workspace.json` v2 → v3**：`@deepseek-ai/dsh-workspace@0.4.0-rc.1` 移除 Host `Workspace` 实体上的 `.path` 属性，改为 `Workspace.defaultEnvironmentId` 指向 `ctx.workspaceRegistry.environments`（`EnvironmentStore`）。落盘结构升至 `unit: { name: 'workspace', version: 3 }`（`compatibleVersions: [2]`）：`tables.workspaces[wsId]` 仅存 `{ title, defaultEnvironmentId, sessionIds, createdAt, updatedAt }`（无 `path` 字段）；`tables.environments[envId]` 存 `{ resources: [{ kind: 'dir', path: mainDir }, ...extraDirs], createdAt, updatedAt }`。同时 `WorkspaceEntity.attachSession(sessionId)` 在会话已归属于其它工作区时会抛 `WorkspaceSessionOwnedError`。
3. **新增第 66 种持久化会话事件 `environment/change`**：`@deepseek-ai/dsh-session-environment@0.4.0-rc.1` 新增 `'environment/change': { id: EnvironmentId }`（`zod.object({ id: zod.string().min(1) }).nullable()`）。`followedAtTurnStart` 仅在会话尚无 `environment/change` 状态时回退绑定工作区 `defaultEnvironmentId`；若迁移会话携带源机 `EnvironmentId`，导入后会产生悬空 ID。
4. **JSONL 删除残留目录中缀**：`@deepseek-ai/dsh-session-persistence-jsonl@0.4.0-rc.1` 删除会话时先将目录重命名为包含 `~deleting-` 中缀（`DELETION_RESIDUE_INFIX`）的临时目录再清理。
5. **导出高级选项默认值优化（用户确认）**：在多语言/自定义构建产物工作区场景下，默认排除 `node_modules` 等目录常导致迁移不完整；同时工作区附加目录需要提供显式可开关的导出选项且默认勾选。

**决定**

1. **宿主引擎范围（A3）**：`package.json` 的 `engines.dsh` 从 `">=0.2.0 <0.4.0"` 放宽为 **`">=0.2.0 <0.5.0"`**，保留 `0.2.x` / `0.3.x` 兼容并容纳 `0.4.x` 及其预发布；插件 `package.json` 的 `"version": "0.4.0"` 保持不变（升版留待后续独立发版流程）。
2. **工作区存储域 v2 → v3 与多目录迁移契约（A1）**：
   - 主目录（`resources[0].path`）始终完整迁移；
   - 附加目录（`resources[1..].path`）作为可选导出项：在 Web UI 导出页「高级选项」下新增复选框「导出工作区附加目录」（`en: 'Export workspace extra folders'`），**默认勾选（`true`）**；CLI / 命令通道支持 `--extra-dirs` 与 `--no-extra-dirs`（默认开启）；
   - 保持 `.dshpack` `SCHEMA_VERSION = 2` 不升级：在 `manifest.workspaces[i]` 新增可选字段 `extraDirectories?: Array<{ index, title, sourcePath, fileCount, sizeBytes, root }>`，附加目录文件打包在 `workspaces/<key>/extra/<index>/files/...`；旧版导入器忽略未知字段与额外前缀仍可读取主目录与会话，新版导入器兼容不含 `extraDirectories` 的历史包；
   - 导入端 `workspace-state.js` 兼容读取 v2 / v3 存储结构；写入时若原文件显式为 v2 则保持 v2 写回，否则统一按原生 v3（`tables.workspaces` + `tables.environments`，不写 `path`）写入；Host 侧通过 `readHostWorkspaceDirectories` 兼容新旧宿主 API，并在 `attachSession` / `repairWorkspaceGrouping` 中避免跨工作区重复认领触发 `WorkspaceSessionOwnedError`。
3. **会话事件 `#66 environment/change` 归类 `LOCALIZE_ENV`（A2）**：
   - 归入 `SPEC.md §1.2.1` 的 `L-5`（`LOCALIZE_ENV`）及 `§1.2.4` 事件表第 17 行；事件计数公式更新为 `REMAP_PATH 6 + LOCALIZE_ENV 4 + BOUNDARY_EXCLUDE 2 + VERBATIM 54 = 66`；
   - 跨机/重定位导入时，将 `environment/change.data.id` 重绑为目标工作区的 `defaultEnvironmentId`（Host 在 `registerWorkspaces` 后如宿主新分配 ID 与落盘预填值不同则原子校准；CLI 预先分配并与 v3 `workspace.json` 单遍对齐）；
   - 无归属工作区（`_ungrouped`）的会话重绑为新生成的本地 `crypto.randomUUID()`（满足宿主 `zod.string().min(1)` 且零源端 ID 残留）；
   - 同机 `repair` 原地修复时保留 `environment/change.data.id` 原样不改写。
4. **Web UI 高级选项「全量打包」默认值（A1）**：Web UI 导出页「高级选项 → 全量打包（不排除任何目录）」（`fullMode`）改为**默认勾选（`true`）**；底层 `src/core/scan.js` 的 `resolveExclusions(options = {})` 在未传 `options.full` 时仍保持 `DEFAULT_EXCLUDED_DIRS` 契约，CLI / 命令回退支持 `--full` 与 `--no-full`。
5. **JSONL 删除残留过滤**：Host `scanExistingSessionIds` 与 CLI `listSessions` / `cmdRepair` 扫描 `sessions/` 时跳过目录名含 `~deleting-` 的残留项。

**选项与取舍**

- 选「`SCHEMA_VERSION = 2` 上增加可选 `extraDirectories` 与 `extra/<index>/files/` 前缀」而非升 `SCHEMA_VERSION = 3`：保持历史 0.2.x/0.3.x/0.4.x 包双向兼容契约，不打破旧版导入器读取主目录与会话的能力。
- 选「`environment/change` 归入 `LOCALIZE_ENV` 并绑定目标 `defaultEnvironmentId`」而非 `VERBATIM` 原样保留或直接删除事件：`VERBATIM` 会留下源机悬空 `EnvironmentId` 导致 `followedAtTurnStart` 跳过工作区默认环境绑定；直接删除则丢失事件历史语义；重绑为目标 `defaultEnvironmentId` 可让导入会话在目标机立即解析附加目录且无源机 ID 残留。
- 选「Web UI 默认 `fullMode = true` 而底层 `resolveExclusions` 保持默认排除集」：既满足用户对开箱完整迁移的确认，又保持 `scan.js` 既有单元测试契约与 CLI 向后兼容行为。

**后果**

- `docs/SPEC.md` 升版至 **v2.2**，防线 ① `audit-context.mjs --target 0.4.0-rc.1` 差集归零；
- 三大维护期兼容契约不变：`.dshpack` `SCHEMA_VERSION = 2` 双向兼容；CLI 既有命令/参数、`/api/mover/exec` 既有 `action` 与 `E_*` 错误码只增不删不改义；零外部运行时依赖；
- `audit-runtime-home.mjs` 需同步扩展检查 v3 `tables.environments[*].resources[*]` 路径合法性与金丝雀残留；`cross-pack-fixture.mjs` 与 `run-host-boot.mjs` 需升级为多目录 + `environment/change` 夹具以持续护航。

**关联**：ADR-0024、ADR-0025、ADR-0026；`SPEC.md v2.2` §1.2/FR-2/3/4/7/8/14/§5/§6；`docs/compat/reports/detect-0.4.0-rc.1.md`、`docs/compat/reports/fix-0.4.0-rc.1.md`；DEVLOG 204–207。
