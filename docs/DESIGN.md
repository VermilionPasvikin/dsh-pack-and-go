# 技术设计

> 状态：**现行设计**（对应 SPEC v1.10 与 0.4.0 实现）。
> 需求见 [SPEC.md](SPEC.md)，决策见 [DECISIONS.md](DECISIONS.md)。

## 1. 形态与边界

- **形态**：DSH Cordis bundle（Host + Client），安装到目标 DSH profile。
- **Host**（Node，DSH 进程内）：文件搬运、zstd 帧改写、平台预检、与 DSH 服务对接、`/api/mover/exec` 与长任务注册表。
- **Client**（浏览器 React 组件）：浮层面板、选择树、导出/导入流程、进度条与取消、错误态。
- **CLI**（已实现，ADR-0009）：`src/cli/index.js`（`dsh-pack-and-go export / import / repair`），与 UI 共用 core，不依赖 Cordis / 浏览器 API。
- **不做**：云同步、网络传输、凭据搬运、自动重启 DSH。

## 2. 模块划分（当前结构）

```
src/
  core/           # 纯 Node（平铺）：包格式/manifest、zstd 帧扫描与改写、路径规则与安全净化、
                  # 预检、工作区扫描、zip 读写/流式写入、导入规划(plan-import)、原子提交(apply-import)、
                  # 工作区标题消歧(workspace-title)、进度协议、错误码
  host/           # Cordis 插件：catalog、commands、exec-route、task-registry、register、rebuild、index
  client/         # Web UI：单文件 client.js（侧边栏入口、shell.overlay 浮层、选择树、进度与取消）
  cli/            # 独立 CLI：src/cli/index.js（export / import / repair）
scripts/
  compat/         # 宿主跨版本检出/基线冻结/探测脚本（ADR-0018）
tests/
  unit/           # core 与 host 单元测试
  e2e/            # 一次性 DSH_HOME 下的端到端与 CDP 浏览器脚本
  compat/         # 跨版本维护脚本测试
```

## 3. 数据流

**导出**：读取工作区/会话（DSH 服务）→ 用户选择 → 扫描 + 平台预检 → 流式写包 → 校验 → 完成。

**导入**：读包 → 校验 manifest/版本 → 平台预检与转换 → 冲突处理 → 写会话（含 header cwd 与 `working-directory/change` 状态事件 cwd 改写，ADR-0017）→ 复制附件 → 恢复工作区文件 → 登记工作区 → 完成。

## 3.1 导入行为决策树（强制指定目录模式，2026-11-11）

> 本节为现行 v1.8/v1.9 决策树；2026-11-11 的早期基线决策表已归档至 `docs/archive/IMPORT-BEHAVIOR-TREE.md`。

```
开始导入
├─ 输入校验（v1.8）
│  ├─ 包路径为空 / 目标目录为空 → 红字报错，不启动
│  ├─ 包不存在 / 非 zip / manifest 非法 → 红字报错
│  └─ 结构校验通过
├─ 只读预检（不解压条目内容）
│  ├─ listZip 读中央目录 → 条目清单、压缩/解压大小、格式版本
│  ├─ 解压总大小 > 4 GiB → E_PACK_TOO_LARGE（中止，不写盘）
│  └─ schemaVersion / 会话格式 / 源平台 校验失败 → 中文报错
├─ 目标目录（v1.8）
│  ├─ 不存在 → 自动创建（递归）
│  ├─ 不可写 / 是文件 → 写入失败 → 红字（不回退）
│  └─ = 包内工作区源路径 → 工作区按路径复用（原地）
├─ 导入规划（planImportTargets，纯函数无 I/O；ADR-0019 §2）
│  ├─ 工作区落点四步判据
│  │  ├─ ① 包内路径已在目标端登记 → 复用（不重复登记、不合并文件）
│  │  ├─ ② 同一导入内已分配过该路径 → <标题> (n)
│  │  ├─ ③ 存在 + 空 + 未登记 → 复用（ADR-0014 决策 9 D3 兜底）
│  │  └─ ④ 存在 + 非空 + 未登记 → <标题> (n)
│  ├─ 会话冲突：同 id 已存在 → 跳过 / 覆盖（含迁移覆盖，ADR-0013）
│  ├─ 转换（ADR-0020）：逐段净化、大小写冲突、长路径、越界链接 → conversions[]
│  └─ 全部 fatal 预检通过后才允许写盘
├─ 文件系统转换（ADR-0020）
│  ├─ sanitizeRelativePath：路径每一段净化（含目录段）
│  ├─ 大小写冲突：同目录 Map<小写名, 实际名>，后续加 (n)，记 case-collision
│  ├─ 路径过长（Windows > 240 字符）→ 跳过 + path-too-long（报告）
│  ├─ 符号链接：导出侧越界记 symlink-outside 不打包；导入侧按 ADR-0013 解引用
│  └─ 覆盖前备份工作区文件到 <DSH_HOME>/dsh-pack-and-go-backup/<时间戳>/workspaces/
├─ 会话恢复（按规划）
│  ├─ 无同 id → 写入暂存目录
│  ├─ 同 id + 跳过 → 不写（旧会话保留）
│  └─ 同 id + 覆盖
│     ├─ 目标目录 = 现有 cwd → 原地覆盖（先备份）
│     └─ 目标目录 ≠ 现有 cwd → 迁移覆盖（备份旧位置 → 写新位置 → 提示）
├─ 附件（跟随会话策略）
│  ├─ 正常 → 写回 <DSH_HOME>/attachments/v1
│  ├─ 已存在 → 覆盖写；EPERM → warning 不阻断
│  └─ 会话引用但包内缺失 → warning
├─ 文件/目录权限（ADR-0016 B1+B2，不变）
│  ├─ POSIX 目标 + POSIX 源 → 文件按 mode 恢复；目录两阶段（先建后收紧，深→浅）
│  ├─ win32 源包 → 文件仅恢复 exec 位；目录跳过（Windows mode 是 libuv 合成值）
│  └─ Windows 目标 → 忽略（ADR-0003）
├─ 原子提交（v1.8，ADR-0019 §3）
│  ├─ 会话：<home>/sessions/<projKey>/.staging-<uuid>/<id>/ → rename 为 <id>/
│  ├─ 工作区：<target>.import-tmp-<uuid>/ → rename 为 <target>/
│  └─ 任一失败 → 删除全部暂存 + 回滚已覆盖文件 → 报错（无半成品）
├─ 登记与归组
│  ├─ 登记成功 → attach 会话
│  ├─ cwd 与工作区 path 不匹配 → attach 失败（日志），会话可能进未分组
│  └─ 激活失败（resolveAgent）→ 日志，不阻断
└─ 结果
   ├─ 全部成功 → 绿字（已导入/覆盖/迁移/跳过、附件数、工作区映射、转换数）
   ├─ 部分警告 → 绿字 + 警告数（含 skippedWorkspaces）
   └─ 失败 → 红字（原因 + 影响 + 下一步；已无半成品）
```

## 3.2 导出行为决策树（当前实现，2026-11-11）

```
开始导出
├─ 导出模式（ADR-0015）
│  ├─ 对话 + 工作区（默认）：以会话为入口，工作区文件随所选会话附带
│  └─ 仅工作区：`mode='workspaces'`、`sessions=[]`，写文件内容 + 目录结构（空文件夹保留骨架，`fileCount: 0`）
├─ 输入校验
│  ├─ 未选择任何对话/工作区 → 按钮禁用 + 提示
│  ├─ 目标路径为空 → 红字「请填写保存位置」
│  └─ 通过
├─ 会话集合
│  ├─ 指定了会话 id → 只导出这些
│  ├─ 未指定 → 导出全部可见会话
│  └─ 默认连带 fork 链（祖先 + 子代理后代）；--no-fork 关闭
├─ 目标解析
│  ├─ 目标是目录 → <目录>/<包名或 dsh-pack-and-go-时间戳>.dshpack；同名已存在 → 自动加序号
│  ├─ 目标是文件 → 原样使用
│  └─ 父目录不存在 → 红字报错
├─ 工作区文件（勾选「将工作区一并导出」）
│  ├─ 按会话 cwd 去重扫描
│  ├─ 默认排除 node_modules/.venv/dist 等（.git 默认保留）；「全量打包」不排除；额外排除目录叠加
│  ├─ 预检（默认执行，ADR-0012）→ 跨平台风险统计，附在结果文本
│  └─ 扫描失败/不可读 → 跳过该工作区并记录
├─ 附件（勾选「包含附件」）
│  ├─ 从会话事件提取附件引用（去重）
│  ├─ 缺失附件 → 日志跳过，不阻断
│  └─ 写入包内 attachments/v1（file-objects + files）
├─ 打包
│  ├─ 内存/流式由大小决定；默认压缩（deflate），--no-compress 仅 CLI
│  ├─ manifest 校验（sessions/workspaces/attachments/fork 链）
│  └─ 写包失败 → 清理半成品文件 + 红字
└─ 结果
   └─ 绿字：「已导出 N 个对话[，含 M 个工作区（K 个文件）]到 <路径>（B 字节）[；预检 R 项]」
```

## 4. 关键接口（已用 `cordis_inspect_query` 核实，2026-11-10，DSH 0.2.2-rc.1；2026-11-23 在 DSH 0.2.2-rc.5 上复验通过；2026-12-14 在 DSH 0.3.0-rc.1 上复验通过，见 `docs/compat/reports/detect-0.3.0-rc.1.md` 与 `fix-0.3.0-rc.1.md`；2026-12-22 在 DSH 0.3.0-rc.4 上复验通过，见 `docs/compat/reports/detect-0.3.0-rc.4.md`）

> 来源：当前 Host 的 `Service.listService`（host）。实现时仍须在目标 Host 上以运行时
> `ctx.get()` 校验；不同 DSH 版本可能有差异，不使用未在本文列出的方法。
>
> 本节接口记录与 `WATCH_PACKAGES` 契约包（[UPSTREAM-COMPAT.md](UPSTREAM-COMPAT.md) §2，17 个契约包，含 0.3.0 新增的 `@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-working-directory`、`@deepseek-ai/dsh-session-persistence-sqlite` 三个契约源包）一一关联；上下文载体的权威归类见 [SPEC.md](SPEC.md) §1.2。`DESIGN.md` 的全面重构留待下一阶段，本阶段仅补充复验指针与关联说明。

### sessionPersistence（会话持久化）

- `create(header, options?)` → `SessionHandle`（取得写所有权；id 已存在抛 `SessionAlreadyExistsError`）
- `open(id, 'read'|'write', options?)` → `SessionHandle`（写被占用抛 `SessionAlreadyOwnedError`）
- `stat(id, options?)` → `{ header, formatStatus?, revision, eventCount?, sizeBytes?, location? } | undefined`
- `list(options?)` → `SessionPersistenceSnapshot[]`
- **SQLite 存储边界（ADR-0024）**：默认 JSONL 后端的条目含 `location: { kind: 'jsonl', path }`（`locationPath` 用于读取）；启用 SQLite 存储时，被 SQLite 接管的会话**不含 `location.path`**（快照无可用 JSONL 路径）。插件所有 `location.path` 访问必须保留空值判断；此类会话由 `sessions/.segments/*.json` 识别（`src/core/sqlite-routing.js`），仅支持显式标记/跳过，不导出、不文件级覆盖。
- `SessionHandle`：`read(offset?, length?)` → `{ events, eventState }`；`append(events)`；`flush()`；`close()`

### workspaceRegistry（工作区）

- `create(path, title?)` → `Workspace`（path 必须存在，经 `fs.realpath` 规范化；重复创建返回已有且不改标题）
- `list()` → `Workspace[]`（durable 顺序；`sessionIds` 已按 canonical cwd 过滤）
- `get(id)`、`resolveByPath(path)`、`delete(id)`
- `Workspace`：`{ id, path, title, createdAt, updatedAt, sessionIds, setTitle, attachSession, insertSessionBefore, detachSession, status }`
- 归档/置顶：`archiveSession` / `unarchiveSession` / `pinSession` / `unpinSession`

### attachments（附件）

- `saveFile(input)`、`saveFileStream(input)`、`readFileStream(ref)`、`fileHostPath(ref)`
- `readImage(ref)`、`imageHostPath(ref)`
- 对象位于 `<DSH_HOME>/attachments/v1`（内容寻址，同内容只存一份）

### 路径来源约定

- 会话文件绝对路径：`snapshot.location.path`（**不要**硬编码 `DSH_HOME/sessions`）
- 会话 cwd：`snapshot.header.cwd`
- 工作区路径：`Workspace.path`（canonical）
- 附件根：attachment 服务 / `DSH_HOME` 配置

### UI→Host 通信（ADR-0008 / ADR-0011 / ADR-0021）

- 纯 JS 插件不使用 Typert `@Remote`（它需要 TS 源码分析与 Client 契约生成）。
- **主通道（ADR-0011）**：Host 通过 `connection.fetch.register` 注册 `POST /api/mover/exec`（不依赖会话上下文、不写会话日志，请求体上限 32 MiB）；长任务（`export`/`import`）走 `task.start` / `task.poll` / `task.cancel`（ADR-0021），短操作（`list`/`find`/`size`/`inspect`）同步返回。
- **兜底通道（ADR-0008）**：Host 同时用 `ctx.commands.register` 注册 `mover` 命令，当 exec 路由不可用时 Client 回退到 `ctx.remote.commands.execute()`。

### Client UI 落点

- `sidebar.footer.action`（侧边栏底部入口）+ `shell.overlay`（`id: 'mover-overlay'` 可拖动浮层）+ `settings.section` 兜底

### 进度协议（T2.3；v1.9 改为任务注册表 + 轮询，ADR-0021）

帧结构不变（`src/core/progress.js` 构造与校验）；v1.9 起由 Host 任务注册表持有帧序列，
客户端通过 `task.poll` 增量读取（500 ms 轮询，首帧 ≤300 ms）。帧 JSON：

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

- 校验与构造：`src/core/progress.js` 的 `createProgressEvent()`；百分比用 `progressPercent()`（`success` 恒为 100）。
- 错误帧携带 `describeError()` 的结果，Client 直接展示中文，不再二次翻译。

### 导入规划与提交（ADR-0019 / ADR-0020，v1.8）

- `planImportTargets({ manifest, targetRoot, platform, registeredPathKeys, exists, existsNonEmpty })`
  ——**纯函数，无 I/O**；返回 `{ targets: [{ workspaceKey, title, path, action, reason, conversions }], conflicts, conversions }`。
  四步判据见 ADR-0019 §2；`exists`/`existsNonEmpty` 由调用方注入（host 用 fs，单测用内存表）。
- `applyImport({ buffer, sessionRoot, targetRoot, backupRoot, ... })`（位于 `src/core/import-pack.js`，底层调用 `src/core/apply-import.js` 的暂存与 `commitStagedDirectory` 原语）——暂存写入 + 目录级 rename 提交；
  失败删除暂存，已覆盖文件在覆盖前备份到 `<backupRoot>/<时间戳>/workspaces/...`。**host 命令与 CLI
  共用本函数**（不再各自一套实现，ADR-0023）。
- `resolveWorkspaceTitle({ title, targetPath, existingPathKeys, existingTitles })`——Host 与 CLI 共用的
  工作区标题消歧（`（导入 N）`，ADR-0023）。
- `sanitizeRelativePath(relative, platform)`——逐段净化，返回 `{ path, conversions[] }`；
  大小写冲突在同一目录内用 `Map<小写名, 实际名>` 处理；`detectCaseCollisions` 保留用于导出预检。
- zip 读取：`readCentralDirectory(buffer)` 只解析中央目录（不解压）；`listZip` 用它给出条目清单
  与压缩/解压大小；`readZip` 复用中央目录结果再解压。`maxTotalBytes` 默认 4 GiB，超出抛
  `E_PACK_TOO_LARGE`。

### 长任务注册表（ADR-0021，v1.9）

- `src/host/task-registry.js`：`createTaskRegistry({ ttlMs = 30 * 60_000, now })()` 返回
  `{ start, poll, cancel, list, dispose }`；进程内存态，DSH 重启即丢失（客户端提示重新发起）。
- `start({ kind: 'export'|'import', title, run })` → `{ taskId }`；`run({ onProgress, signal })`
  在后台执行，`onProgress` 写的帧追加到该任务。
- `poll(taskId, cursor)` → `{ status, frames, nextCursor, result?, error? }`；游标单调，重复 poll 幂等。
- `cancel(taskId)` → `{ cancelled }`；置 `cancelled` 并 `abort()`，命令层在检查点抛
  `MoverError(ERROR_CODES.TASK_CANCELLED)`（已原子提交的单元保留）。
- exec 路由：`task.start` / `task.poll` / `task.cancel`（同一 `/api/mover/exec` 入口，ADR-0011）。
  预计 >2 s 的 `export`/`import` 走任务通道；短操作（`list/find/size/inspect`）仍同步。

## 4.1 会话日志改写策略（ADR-0007 / ADR-0017 及其补充）

- **header 改写**：只解压首帧、改 `cwd`/`id`/`parentSession`，其余帧字节原样拼接；
- **状态事件改写（ADR-0017 / ADR-0024）**：导入时若 `targetCwd` 存在，且（跨平台或源 cwd ≠ 目标 cwd，即任意重定位），改写 `working-directory/change` 与 `workspace-root/change` 的 `data.cwd`（按行边界重压，默认 1 MB/帧，checksum 跟随原帧）；`workspace-root/change` 若含远端 `data.host`，一律剥离（cwd 未变也剥离）；同平台同目录且 cwd 相等的会话保持字节不变；
- **谱系保真（ADR-0024）**：导出默认连带 `origin='side'` 与 `subagent` 后代；`origin='rewind'` 的旧父会话不自动连带（显式勾选仍导出）；`rebuildSessionViaService` 重建时通过 `stat()` 保留源 `isSeeded` / `delegationDepth` / `origin` / `agentPreset`，`parentSession` 仅在显式传入时覆盖；
- **结构化文件引用改写（ADR-0017 补充）**：重定位导入（源 cwd ≠ 目标 cwd，含同平台换目录）时，将 `deliverables/presented` 的文件路径改为工作区相对 POSIX 路径，并将 `tool` 事件的 `meta.cwd` 映射到目标 cwd；另提供 CLI `repair` 命令修复已导入会话的失效绝对路径；
- **权限预设归一化（ADR-0017 补充二）**：导入/repair 时将源机器的 `auto` 权限预设归一化为 `workspace-write`（sandbox `danger-full-access`→`workspace-write`、approval `never`→`ask`），避免目标 profile 报「Session unavailable」；
- **映射**：源根下 → 目标根 + 相对路径（分隔符转目标平台，win32 忽略大小写）；源根外/源根缺失 → 目标根；历史消息正文不改；
- **已知边界**：包内会话无 `workspaceKey`（无 `targetCwd`）时不改写 cwd，跨平台仍可能打不开（见 SPEC §9）。

## 5. 包格式

见 SPEC §8（`.dshpack` v2）。实现时需要补充：

- zip 容器的写入/读取方案（不新增依赖）；
- 校验和策略（包级默认；逐文件为可选“严格模式”）；
- 大文件与大量小文件的流式读写与内存上限。

## 6. 风险与缓解

见 SPEC §9 风险表。实现时在 DEVLOG 记录每次实测结果。

## 7. 未决

- CLI 入口阶段与命名（ADR-0004，已实现，保留作历史）。
- UI 进度协议细节（帧结构、节流频率）：v1.9 已定（ADR-0021，500 ms 轮询），保留作历史。
- zstd 帧扫描在损坏帧上的错误恢复边界。
- 流式进度与取消：~~与 T9.2/T9.4「用户决定不做」冲突，待用户解除后另立 ADR~~ → 已由 ADR-0021 落地（任务注册表 + 轮询）。
- D 组流式解压（1 GB 包峰值内存 ≤300 MB）待 0.4 评估；本版只做中央目录预检与总量上限。
