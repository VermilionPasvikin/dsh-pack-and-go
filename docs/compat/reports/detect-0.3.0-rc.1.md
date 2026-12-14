# 检出报告：DSH 0.3.0-rc.1（基线 0.2.2-rc.5）

- 日期 / 执行者：2026-12-14 / lead（agent）
- 触发原因：本机 DSH 已升级到 0.3.0-rc.1；按 [UPSTREAM-COMPAT.md](../UPSTREAM-COMPAT.md) §4 执行正式检出
- 本机宿主版本：`F:\dsh\resources\runtime\cli\bin\dsh.cmd --version` → `0.3.0-rc.1`；
  `node scripts/compat/probe-host.mjs` 退出码 0：`{"ok":true,"found":true,"path":"F:\\dsh\\resources\\runtime\\cli\\bin\\dsh.cmd","version":"0.3.0-rc.1"}`；
  宿主自带 Node 为 24.22.3（`F:\dsh\resources\runtime\versions.json`）。
- dist-tags 快照：`{"latest":"0.3.0-rc.1","alpha":"0.3.0-alpha.1","next":"0.3.0-rc.1"}`
- 巡检约束：巡检阶段**只读代码 + 一次性 DSH_HOME 探针**，未修改插件源码/package.json/CI/基线/其它文档；仅新增本报告。
  沙箱放宽后已补齐 D4 带会话数据探针、CDP 冒烟与 R1–R6 回归（结果见下文），巡检阶段仓库内只有本报告变更；后续按用户拍板实施的修复见文末「修复后状态」。

## 差异摘要（D1）

`node scripts/compat/check-upstream.mjs --target auto`（基线 0.2.2-rc.5 → 目标 0.3.0-rc.1）退出码 1：

- 14 个契约包版本变化：`@deepseek-ai/dsh` 0.2.2-rc.5→0.3.0-rc.1；`cordis` 4.1.0→4.2.0；
  `cordis-plugin-loader` / `cordis-plugin-include` 1.1.0→1.2.0；其余 10 个 0.2.2-rc.5→0.3.0-rc.1；
- 汇总 `packagesChanged:14, filesChanged:29, filesAdded:13, filesRemoved:6`。

> **工具缺陷提示（不影响本报告的 D2/D3 结论）**：`scripts/compat/lib/tar.mjs:136` 的 `parseTarGz` 内部
> `zlib.gunzipSync` 后返回的是**解压缓冲**内的 start/end，而 `freeze-baseline.mjs:92` 与
> `check-upstream.mjs:131` 却对**未解压的 .tgz 缓冲**做 `subarray(item.start, item.end)`，导致每文件
> sha256 是 gz 字节任意切片的哈希（并非文件内容哈希）。因此 D1 的 changed 明细不可信（added/removed
> 文件名与包版本仍可信）。本轮 D2/D3 改用「重新 gunzip 后落盘 npm tarball 明文源码」对比，不依赖该 hash；
> 修复该脚本会改变基线签名语义，列入待拍板项。

## 源码对照（D2/D3）

方法：重新下载并解包基线版与目标版 npm tarball，比较其中的**明文 `src/**/*.ts` 与 `lib/types/**/*.d.ts`**
（各包 `lib/*.js` 为加密二进制，未作为证据）。并补采了未在 WATCH_PACKAGES 中的关联包：
`dsh-app-boot`、`dsh-plugin-manager`、`dsh-session-persistence-sqlite`、`dsh-command-*`、
`dsh-client-ui-slots`、`dsh-client-ui-settings`、`dsh-client-ui-layout`、`dsh-client-ui-sidebar`、
`dsh-client-ui-theme`、`dsh-client-modules`、`dsh-session`、`dsh-session-query`、`dsh-session-title`、
`dsh-working-directory`、`dsh-tool-present`、`dsh-permission-presets`、`dsh-deliverable-file-references`。

| 契约包 | 类别 | 判定 | 依据（NEW vs OLD） |
|---|---|---|---|
| `dsh-session-format` / `-catalog` / `-v3-to-v4` | C-1/C-4 | 兼容 | 格式版本仍为 4；header 必填/可选键、cwd 必须绝对路径、zstd 帧扫描、路径规则均未变；`origin` 枚举新增 `side`/`rewind`（只增） |
| `dsh-session-persistence-jsonl` | C-1/B-1 | 兼容 | `list()`/`stat()` 形状未变（两版都无 `eventCount`，`location.path` 仍指向 `session.v4.jsonl.zstd`）；`create()` 新增可选 `parentSource`；插件入口 `name/Config/apply` 未变 |
| `dsh-workspace` | C-2/B-2 | 兼容 | `spec.ts`/`paths.ts` 零 diff；`unit.version:2`、`tables.workspaces`、`global.*` 未变；`create/list/attachSession/detachSession` 未变；新增 `getSessionHeaders()` 与 registry `archiveAllSessions()` |
| `dsh-home-paths` / `dsh-attachment-local` | C-3 | 兼容 | 路径布局不变（`attachments/v1/{objects,file-objects,files}/...`、`sessions/`、`profiles/`、`.credentials.yaml`）；仅新增导出与 `cache/attachments`；`requestImage*` 公开 API 破坏点插件未使用 |
| `dsh-session-query-sqlite` | B-3/D | 兼容 | 仅 5 行变化：`brandString`、`inject` 增 `'sessionProjections'`、`init` 调 super；`readTitleSnapshots` 在 `dsh-session-query`，新旧逐字相同 |
| `cordis` 4.2.0 | A | 兼容（本插件） | 数组 `inject` 语义、`ctx.get`、`ctx.effect` 未变；`Service.config/resolveConfig` 删除、events 聚合为 `AggregateError`、`ctx.root` 变 symbol——插件均未使用 |
| `cordis-plugin-loader` / `include` 1.2.0 | E-1/E-3 | 兼容 | patch 方言 `insert/id/name/config` 未变；新增 `validateOptions()`（本插件条目满足）；`applyPatches` 返回 `{data,index}` 插件未调用 |
| `dsh-client-ui-cordis` / `dsh-client-ui-chat` | D-1/D-2/D-5 | 兼容（静态） | `window.__ModuleLoader__.load({id,factory})` 形式相同；React devDependency ^18.2.0→^19.3.1，插件只用 createElement/class 错误边界/hooks；`sidebar.footer.action`/`shell.overlay`/`settings.section` 槽仍声明；`dsh.client` 字段形状与官方包相同 |
| `dsh`（+ app-boot / plugin-manager） | E-2/E-4 | **破坏（条件）** | 运行时 `0.3.0-rc.1` 满足 `>=0.2.0 <0.3.0`（prerelease 参与匹配），但 **0.3.0 正式版不满足 `<0.3.0` 会被拒载**；宿主 `engines.node` 抬到 `^24.22.3 \|\| >=26.13.1` |
| 可选 `dsh-session-persistence-sqlite` | C/边界 | **需确认** | `list()` 返回的 SQLite 条目只有 `header/formatStatus/eventCount/revision`，**无 `location`/`sizeBytes`**；默认 JSONL 不受影响 |

## 分类结论（对照 UPSTREAM-COMPAT §2）

| 类别 | 判定 | 说明 |
|---|---|---|
| A Cordis 服务/API | **兼容** | 三服务 `inject` 在 D4 全部就绪；`ctx.get` 可选服务可用（FOLLOW-CTRL / CMD-CTRL 为 object）；`ctx.commands.register` 生效 |
| B 服务方法契约 | **基本兼容** | `sessionPersistence.list/stat/create/open`、`workspaceRegistry.create/list/attach/detach`、`sessionQuery.readTitleSnapshots`、`workspaceController.follow` 签名未变；**可选 SQLite 后端的 list 条目不提供 `location.path`** 需边界确认 |
| C 数据文件格式 | **有破坏点** | C-1 格式/路径/帧兼容；**C-4：`working-directory/change` 已废弃，0.3.0 改写 `workspace-root/change`（含 `host`），插件 rewrite/repair 未处理**；C-1 `origin` 新增 `side`/`rewind` |
| D Client UI 运行时 | **兼容（静态 + CDP 冒烟）** | 槽名/remote API/CSS token 均存在；CDP 实测按钮/浮层/CSS 变量/反馈链接正常；**另发现插件既有 `taskProgressView` TDZ 缺陷（非 0.3.0 契约破坏）** |
| E 打包/安装 | **有破坏点** | 当前 rc.1 可加载；**`engines.dsh` 上界 0.3.0 对正式版会阻断**；Node 最低版本需同步评估；loader/include 新校验对本插件满足 |

## 关键证据

### E-2 `engines.dsh` 门禁（根因与运行时结论）

- `@deepseek-ai/dsh@0.3.0-rc.1/src/plugin.ts` 与基线字节相同：仅打 warning 并提示
  `dsh plugin --profile <p> allow-version <name@ver> --dsh-version <runtimeVersion> --accept-risk`（:18-63, :81-83, :100-102），
  真正门禁在 `@deepseek-ai/dsh-plugin-manager` 安装期预检 + `@deepseek-ai/dsh-app-boot` 启动期兼容检查。
- `@deepseek-ai/dsh-app-boot@0.3.0-rc.1/src/plugin-compatibility.ts:51-60`：
  `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`；`engines.dsh` 存在时**仅由它决定**，
  `peerDependencies` 被忽略；未满足返回 `{ 'engines.dsh': range }`。README §Profiles 明确
  「Prereleases participate in range matching… a denied plugin never imports its module」，被拒行置 `disabled: true`。
- 由此：`0.3.0-rc.1` 满足 `>=0.2.0 <0.3.0` → 当前加载不被拦（与 D4 实测一致）；**`0.3.0` 正式版不满足**。
- 豁免机制：profile 的 `compatibility.json`，键为精确 `package@version`、值为精确 DSH 运行时版本列表（升级不继承）。
- D4 安装期证据：`dsh plugin --profile probe-web add "file:F:/PersonalProjects/新建文件夹 (1)"` 成功（pnpm 11.28.5，不校验自定义 `engines.dsh`；本地 path 预检在 rc.1 因范围满足而未拦）。

### E-4 Node 最低版本

- `@deepseek-ai/dsh@0.3.0-rc.1/package.json:195-197`：`engines.node = "^24.22.3 || >=26.13.1"`（OLD 0.2.2-rc.5 为 `>=24.9.0`）；
  注意 `^24.22.3 || >=26.13.1` 不覆盖 Node 25.x。
- 插件 `package.json:8` `engines.node >=22.15`；`.github/workflows/cross-platform.yml` test job 用 Node `22.15.0`，host-boot job 用 Node `24`（未钉到 24.22.3）。
- cordis/loader/include 均无 `engines`；loader `src/internal.ts:133-134` 仍只判 `major < 22`。

### E-1/E-3 loader/include 方言

- `cordis-plugin-include@1.2.0/src/patch.ts:5-16,136-152,154-158`：`insert` 仍按 `structuredClone` 追加到根列表；`insert` 条目可省 id 自动补随机 id；我们的 `cordis.patch.yml`（`id: dsh-pack-and-go`, `name`, `config: {}`）满足新校验。
- `cordis-plugin-loader@1.2.0/src/config/utils.ts:119-160` 新增 `validateOptions()`（name 必填字符串、`group:true` 时 config 必须是数组、`disabled` 仅 boolean/`!!js`、`inject` 数组元素必须字符串），失败抛 `EntryValidationError`；本插件条目全部满足。
- `include` 的 `applyPatches` 返回 `{data,index}`（旧为数组）；插件未直接调用。

### C-1 会话格式与路径

- 版本号仍为 4：`@deepseek-ai/dsh-session-format-catalog/src/generated.ts:17` `currentVersion: 4,`；`:25-31` 迁移链末端 `sessionFormatV3ToV4`（无 v5）。
- 文件名仍 `session.v4.jsonl.zstd`：`persistence-jsonl/src/format.ts:59-61`、`:301-307`（`sessionFormatLogFilename` + compression 后缀）。
- header：`format.ts:97-99` 必填 `['type','version','id','createdAt','isSeeded','delegationDepth']`，可选 `['cwd','parentSession','origin','agentPreset']`；`:176-178` `cwd` 仍须 `isAbsolute`；v3-to-v4 `validation.ts:31-33` 同。
- zstd：`persistence-jsonl/src/zstd.ts` 两版字节相同；DSH **没有** 1 MB 固定帧——物化写入是 2 帧（header + events，`src/index.ts:1515-1522`），追加每批一帧（`:1527,1550`）；`generation.ts:50-51` 的 1 MB 只是迁移分块。插件 `src/core/zstd-frames.js` 按通用帧扫描解码，兼容。
- 路径规则逐字相同（`format.ts` 仅 `:92` origin 类型与 `:179-185` origin 校验两处 hunk）：`encodeSegment` `:202-217`（`.`→`~002E`、`..`→`~002E~002E`、安全字符 `[A-Za-z0-9._-]`、其它 `~`+4 位大写十六进制）；`projectKey` `:228-248`（`/\\:` 折叠为 `-`、去前导 `-`、空则 `root`、截断 251、包装 `--…--`）；`projectDir` `:257-260`（undefined cwd → `_no-cwd`）。插件 `src/core/paths.js` 无需改。
- `list()`/`stat()`：两版形状一致且**均无 `eventCount`**（插件 `catalog.js:143` 读到 undefined→`messageCount: first.eventCount ?? 0`，属既有行为）；`location: {kind:'jsonl', path}` 仍指向 `session.v4.jsonl.zstd`；pending 项仍无 `location`。
- 新增：`persistence-jsonl/src/index.ts:465,482-485` `create(..., options.parentSource)` 可一次灌入分支历史（只增，插件不传则不变）。

### C-4 事件 Schema（最明确的待对齐缺陷）

- `@deepseek-ai/dsh-session@0.3.0-rc.1/src/known-event-types.ts`：63 个事件（OLD 61 个）；NEW-only = `'action-cards/decision'`、`'workspace-root/change'`；`working-directory/change`、`deliverables/presented`、`permission/preset`、`session/title`、`user/message`、`tool/call|result`、`turn/*` 等仍在。
- `@deepseek-ai/dsh-working-directory@0.3.0-rc.1/src/index.ts:52-84`：
  `working-directory/change` 标注 `/** @deprecated No writer records this event. WorkingDirectoryService.set records workspace-root/change. */`；
  新事件 `workspace-root/change: { cwd: string; host?: { id: string; cwd: string } }`（语义：Host 移动会话目录，或选择后续调用目标执行主机；header 保留原项目；无 host 表示本地主机）。
  `:132` projection `apply: (state, event) => event.type === 'workspace-root/change' ? event.data.cwd : state`，stateVersion 3，新增 host projection `workingDirectoryHost`（:135-140）。OLD 0.2.2-rc.5 只认 `working-directory/change`（:106 apply，:163/:222 append）。
- 插件 `src/core/session-rewrite.js`：`rewriteSessionWorkingDirectories`（:303-381）只改 `working-directory/change.data.cwd`（:355），`repairSessionFileReferences`（:689-700）也只修该旧事件；`rewriteSessionFileReferences`（:501-557）只处理 `deliverables/presented.files[].path` 和 `tool/call|tool/result.data.meta.cwd`，**未处理 `workspace-root/change` 的 `cwd` 与 `host.cwd`**。→ 0.3.0 导出的会话跨平台/重定位导入后，header.cwd 被改写，但新事件仍指向源平台路径，restore 后的工作目录投影取事件值；`repair` 也不会修。
- `deliverables/presented` 契约未变（`dsh-tool-present@0.3.0-rc.1/src/types.ts:4-15` 与 OLD 逐字相同，`files[].path` 语义同）。
- `permission/preset` 未变：`dsh-permission-presets@0.3.0-rc.1/src/index.ts` `AUTO_PRESET='auto'`（:84），`approval: union(['ask','never']).nullable()`（:122），sandbox/approval 写入逻辑与 OLD 同形（NEW :509/534/542 ↔ OLD :416/441/449）。
- `tool` 事件 `meta.cwd` 校验同：`dsh-session@0.3.0-rc.1/src/validation.ts:540`（OLD 在 `src/index.ts:1276`）。
- `origin` 头字段新增 `'side'`/`'rewind'`（`session-format/src/types.ts:23`、`persistence-jsonl/src/format.ts:179-185`、`v3-to-v4/src/validation.ts:39-41`、`codec.ts:15,23-28` 仅 header 编解码剥离/回注）。插件 `catalog.js:147` 原样透传、`commands.js:462` 仅判 `=== 'subagent'`；**不建议当成新事件，但需容忍新值**（列表/回放；`rebuild.js:68-72` 重建时会丢 origin，既有行为）。
- 附带发现（两版既有，非 0.3.0 回归）：插件 `catalog.js:31` 兜底标题只认 `session/rename`，但 DSH 已知事件表两版都是 `session/title`（无 `session/rename`）；正常路径走 `sessionQuery.readTitleSnapshots`（`result.status==='fulfilled'` 且 `result.value.title.title`），只有当 sessionQuery 缺失或无标题时兜底会退化为首条 `user/message`。

### C-2 workspace 存储

- `dsh-workspace@0.3.0-rc.1/src/spec.ts:76-83` `defineDomain({ name:'workspace', version:2, tables:{ workspaces: ... } })`；`workspaceRecord`（:24-30）= path/title/sessionIds/createdAt/updatedAt；global = initialized/defaultWorkspaceId/workspaceIds/archivedSessionIds/pinnedSessionIds/pendingMutation；`spec.ts`/`paths.ts` OLD↔NEW 0 行 diff。
- 写入 `src/index.ts:1047-1050` `(this.global).set(state)`、`src/entity.ts:219-228` table.update。该包无 fs 写入。
- `create(path,title?)`（index.ts:341-347，realpathNormalize 同路径复用）、`list()`（:395-403 同步）、`attachSession`（entity.ts:123-163，cwd 不符 reject）、`detachSession`（:188-192）全部未变；新增 `getSessionHeaders()`（types.ts:102-106）、`archiveAllSessions(workspaceId)`（index.ts:506-531，复用 archivedSessionIds 并剔除 pinned）、`WorkspaceActiveSessionsError`、config `indexConcurrency`（默认 4）。
- 插件 CLI `src/cli/index.js:216,222-223,258` 读 `data.tables.workspaces` / `global.workspaceIds` 并整体 `JSON.stringify(data)` 回写（未知字段保留），不校验 `unit.version`；`:227` 用 `tables[key].path === targetPath` 精确字符串比较，Windows 大小写差异可能造重复 path，触发宿主 `workspace domain is inconsistent: path '<p>' is claimed by both ...`（NEW workspace/src/index.ts:898,920-927，OLD 已有）启动硬失败（既有风险）。
- 外层 unit 包装/原子写/权限在 `@deepseek-ai/dsh-storage-domain`（未在本机解包树，未核对）。

### C-3 附件与 DSH_HOME

- `dsh-home-paths@0.3.0-rc.1`：导出 15→18（新增 `DshHomeCategory` :193、`DshPathLocation` :196、`dshPath` :211）；其余 15 个签名逐字不变；:179-181 明确 `sessions/`、`profiles/`、`.credentials.yaml` 位置不变；新增 category 命名空间 config|data|state|cache|backup，唯一实际调用者 `cache/attachments`。
- `dsh-attachment-local@0.3.0-rc.1/src/index.ts:192` `this.root = join(dshHome,'attachments','v1')`；`store.ts:50-53` `objects/<sha256前2>/<sha256>`；`file-store.ts:77-79,83-85` `files/<hex2>/<sha256>/<name>`、`file-objects/<hex2>/<sha256>`——与 OLD 完全一致。公开 API 破坏点（`requestImageVariantId`/`readRequestImageFile` 新增必填 `policy`、`ImageRequestTarget.maxBytes` 拆分、`REQUEST_IMAGE_TRANSFORM_VERSION` v6→v7）插件未使用；插件只搬 `attachments/v1`（`src/core/attachments.js:21`）。

### A/B Host 服务

- `@deepseek-ai/cordis@4.2.0`：`inject` 数组语义不变（registry.ts:16-19）；`ctx.get(name, strict)` 不变（reflect.ts:280-290）；`ctx.effect` 不变（fiber.ts:443-446）；`Service.config/resolveConfig` 删除、events 改抛 `AggregateError`、`ctx.root` 变 symbol——插件均不用。
- 插件 `src/host/index.js`：`inject = ['workspaceRegistry','sessionPersistence','commands']` + `ctx.get('sessionQuery'|'workspaceController'|'sessionController'|'sessions'|'connection')` 形态未变，D4 全部可解析。
- `@deepseek-ai/dsh-session-query@0.3.0-rc.1/src/index.ts:270-281` 与 OLD `:263-274` `readTitleSnapshots(sessionIds, signal)` 逐字相同；`types.ts:179-203` 结果为 `{sessionId,status:'fulfilled',value:{session,title?}}` 或 `{sessionId,status:'rejected',reason}`；`session-title` 的 `SessionTitleSnapshot` 形状未变（title/messageSeqs/source/eventSeq/updatedAt）。
- `dsh` package.json 新增 `dsh-session-persistence-sqlite`；其 `persistence.ts:215-245` `list()` 合并 sqlite scan 与 `jsonl.list()`，`sqlite.ts:1331-1336` `snapshot()` 返回 `{header,formatStatus:'current',eventCount:row.event_count,revision}`——**无 `sizeBytes`、无 `location`**；目录存在未路由 `.json` 时抛 `SESSION_STORAGE_MISSING`。插件 `catalog.js:145` `snapshot.location?.path`，`commands.js:424/452/464` 先判 `typeof session.locationPath === 'string'` 再 `readFile(:570)`，因此启用 SQLite 时清单能列出但导出/打包会走「无法定位」分支。

### D Client UI

- 模块加载器：`window.__ModuleLoader__.load({id,factory})` 形式在官方 `ui-slots`/`ui-chat`/`ui-cordis` 的 `lib/client.js` 继续使用；插件 `src/client/client.js:12` 同形。
- React 19：`ui-cordis`/`ui-chat` 的 devDependencies `react ^18.2.0 → ^19.3.1`（ui-chat peerDependencies 仅 `@deepseek-ai/cordis ~4.2.0`）；插件使用 `React.createElement`、class `MoverBoundary`、`useState/useEffect/useMemo/useRef`，无 ReactDOM/createRoot/findDOMNode/defaultProps 等移除项。
- 插槽（NEW 全部仍声明）：`sidebar.footer.action`（ui-sidebar `src/client/contract/slots.ts:89`，运行时 declare `index.ts:107`）、`shell.overlay`（ui-layout `src/client/index.ts:109,213`；新增仅 `shell.bottom`/`shell.leading`）、`settings.section`（ui-settings `src/client/contract/slots.ts:80`；新增 `settings.section.view` Factory 与 `settings.section.icon`；仍保留 legacy `settings.general.item`）。NEW 文档说明 `label` 通常为 thunk（每次投影重读），插件 `label: () => TEXTS[...]` 正合此。
- **`@deepseek-ai/dsh-client-ui-slots` 公开入口变更**：0.3.0 exports 为 `".": {types: lib/types/client/index.d.ts, default: lib/index.js}`，根 `lib/index.js` 变成 host 侧空 `apply()`（`src/index.js:11`），SlotMap/SlotCore/register 等客户端 API 在 `./client` 子路径（`lib/client.js`）；OLD 只有根入口。插件是纯 JS、不 import 该包类型，运行期只用 `ctx.slots` 服务，无直接影响；若以后加 TS 类型引用须用 `@deepseek-ai/dsh-client-ui-slots/client`。
- remote/context API（client-chat 对照）：`remote.workspace.follow(signal)` baseline 帧值为 `{items, archivedSessionIds, pinnedSessionIds}`（多了 pinnedSessionIds，插件只读 baseline 后 break）；`remote.session.list({})` 返回 `RemoteResult{ok, value:{items}}`（插件 `client.js:543-544` 读 `listResult?.items`）；`remote.commands.execute(sessionId, line, attachments)` 三参不变，返回 `{ok, value:{commandId, result}}`；`ctx.locale.getLocale()/subscribe`、`ctx.uiWorkspace.pickDirectory()/forkSession/openSession` 仍在。
- CSS token：`dsh-client-ui-theme@0.3.0-rc.1/src/styles/design-platform.css` 中插件使用的 9+1 个 `--dsw-alias-*` 全部存在（亮/暗两套：bg-base 177/332、bg-layer-1 182/337、bg-overlay 194/349、border-l1 198/353、border-l2 200/355、brand-primary 206/361、label-primary 262/417、label-secondary 263/418、state-error-primary 291/446、state-success-primary 294/449）。
- 浮层 `zIndex: 1200`（`src/client/client.js:1253`）实测高于宿主引导层（`开始使用` 浮层 zIndex 1000）；关闭宿主「预览版说明」与「开始使用」引导后，浮层完整显示无遮挡（截图见 D4 节）。
- **CDP 运行时冒烟（Edge headless + CDP，一次性 profile）**：侧栏存在并成功点击 `迁移对话或工作区`；浮层标题 `对话与工作区迁移`；导出/导入 tab、会话树、保存位置/包名/迁移包/目标目录输入与导入预览均正常渲染；反馈链接为 `https://github.com/VermilionPasvikin/dsh-pack-and-go/issues`（`target=_blank`、`rel=noopener noreferrer`）；9 个 `--dsw-alias-*` token 在 `document.body` 计算值非空（`bg-overlay #61666b`、`bg-base #151517`、`bg-layer-1 #232324`、`border-l1 #ffffff0f`、`border-l2 #ffffff1f`、`label-primary #f9fafb`、`label-secondary #cfd3d6`、`state-error-primary #f25a5a`、`state-success-primary #22c55e`）；未发现 React 19 相关控制台报错/警告。
- **CDP 新发现（插件既有缺陷，非 0.3.0 回归）**：点击 `开始打包`/`开始导入` 后出现 `MOVER ERROR ReferenceError: Cannot access 'STAGE_LABELS' before initialization at taskProgressView`。根因是 `src/client/client.js:1371-1382` 的 `STAGE_LABELS` 声明位于组件 `return` 之后，永远未初始化，而 `taskProgressView()`（`src/client/client.js:1385-1389`）在任务状态非空时读取它；服务端任务仍继续执行（导出生成 `cdp-test.dshpack` 3861 字节，D4 IMPORT 成功）。这是任务进度条 UI 的既有代码缺陷，不依赖 0.3.0 契约，但会阻断浏览器里的导出/导入完成态。

## 运行时探针（D4，一次性 DSH_HOME，rc.1 实测）

> 环境：`%TEMP%\dsh-nRqt0C\dsh-compat-b71df6ad`（带 `.dsh-e2e-marker`；路径记录在 `%TEMP%\dsh-compat-home.txt`），
> `probe-web --from-default-profile web` 克隆 web 模板 + `plugin add "file:F:/PersonalProjects/新建文件夹 (1)"` 安装插件，未触碰真实 `~/.dsh`。
> 宿主 CLI：`F:\dsh\resources\runtime\cli\bin\dsh.cmd`（Electron Node 24.22.3，pnpm 11.28.5）。

- 安装：成功（pnpm v11.28.5 输出 `+ dsh-pack-and-go dsh-pack-and-go@file:F:/PersonalProjects/新建文件夹 (1)`）；
- 启动日志（port 47773 全量 env，47774 FOLLOW，47775 CMD；`--no-open --host 127.0.0.1`）：
  - `[dsh-pack-and-go] command registered: mover`、`[dsh-pack-and-go] exec route registered: /api/mover/exec`、`[dsh-pack-and-go] apply() reached`；
  - `DSH-PACK-AND-GO-SELFTEST {"workspaces":0,"ungrouped":0,"totals":{"workspaces":0,"sessions":0,"bytes":0},"firstWorkspace":null,"firstSession":null}`；
  - 无 `pending (waiting for service: ...)`、无 `engines.dsh` 拒绝、无 `*FAILED`；
  - FOLLOW：`DSH-PACK-AND-GO-FOLLOW-CTRL object follow=function`、`DSH-PACK-AND-GO-FOLLOW-FRAME baseline {"items":[],"archivedSessionIds":[],"pinnedSessionIds":[]}`、`DSH-PACK-AND-GO-FOLLOW-OK frames=1`；
  - CMD：`DSH-PACK-AND-GO-CMD-CTRL object`、`DSH-PACK-AND-GO-CMD none`（空 home 无会话，属预期）；
  - LIST：`DSH-PACK-AND-GO-LIST count=0`（0 会话，无异常）。
- 带会话数据探针：在一次性 HOME 中生成合法 v4 会话（`turn/start {turn:1}`、`turn/end {turn:1}`；工作区 `C:\Users\15349\AppData\Local\Temp\dsh-nRqt0C\probe-ws`），并在 `storages/workspace.json` 建 `ws-0-3-probe` 挂载该会话，逐项运行 SELFTEST：
  - LIST：`DSH-PACK-AND-GO-SELFTEST {"workspaces":1,"ungrouped":0,"totals":{"workspaces":1,"sessions":1,"bytes":864},"firstWorkspace":"Probe WS","firstSession":"probe-ws"}`、`DSH-PACK-AND-GO-LIST count=1`，会话行 `formatStatus:"current"`、`hasProjections:true`；
  - REBUILD：`{"id":"session-ccbf57f5-5950-492b-8478-eb05312d2b90","events":9,"cwd":"...\\probe-ws"}`，`DSH-PACK-AND-GO-REBUILD-AFTER {"workspaces":1,"sessions":2,"bytes":1673}`；
  - EXPORT：`DSH-PACK-AND-GO-EXPORT C:\Users\15349\AppData\Local\Temp\dsh-pack-and-go-selftest.dshpack 1591`；
  - IMPORT：`DSH-PACK-AND-GO-IMPORT {"sessions":1,"skipped":0,"files":0,"dirs":0,"registered":0,"warnings":[]}`；
  - CMD：`DSH-PACK-AND-GO-CMD-CTRL object`、`CMD-RESOLVE ["agent"]`、`CMD-FIND true`、`CMD-EXEC {"kind":"success",...}`；
  - FOLLOW：`DSH-PACK-AND-GO-FOLLOW-CTRL object follow=function`，baseline 含 `ws-0-3-probe` 与 `archivedSessionIds`/`pinnedSessionIds`，`FOLLOW-OK frames=1`；
  - 所有探针日志均出现 `[dsh-pack-and-go] command registered: mover`、`exec route registered: /api/mover/exec`、`apply() reached`，无 `pending (waiting for service: ...)`、无 `engines.dsh` 拒绝、无 `*FAILED`。
- 探针路径说明：EXPORT 自检只遍历 `catalog.workspaces`（不含 `ungrouped`），空 home 或未挂工作区的会话会得到 `DSH-PACK-AND-GO-EXPORT none`；本次先在临时 `workspace.json` 建工作区再运行。首次 fixture 把 turn 编号写成 0 时宿主报 `SESSION_QUERY_CORRUPT_SESSION` 且 `resolveAgent` 返回 error；改为 1 起始后通过，说明是 fixture 不合法而非 0.3.0 契约破坏（自检把 `{error}` 传给 `commands.execute` 的健壮性缺陷可另行记录）。
- **CDP 冒烟（类 D，已执行）**：以一次性 probe-home 启动宿主（`--no-open --port 0 --host 127.0.0.1`），Edge `--headless=new --remote-debugging-port=9222` 连接；结果 `%TEMP%\dsh-nRqt0C\cdp-full-result.json`，截图 `%TEMP%\dsh-nRqt0C\cdp-full-shots\full-01-home.png`…`full-05-import-after.png`。关闭宿主「预览版说明」与「开始使用」引导后，侧栏按钮、浮层、导出/导入 tab、会话树、保存位置/包名/迁移包/目标目录输入、导入预览、CSS 变量、反馈链接均正常；点击「开始打包」「开始导入」触发插件 `STAGE_LABELS` TDZ（见 D 节与待拍板第 10 项），服务端导出包仍生成（3861 字节）、D4 IMPORT 成功；无宿主服务加载错误。

## 回归验证（R1–R6，沙箱放宽后补齐）

- `node scripts/compat/probe-host.mjs`：退出码 0，输出 `{"ok":true,"found":true,"path":"F:\\dsh\\resources\\runtime\\cli\\bin\\dsh.cmd","version":"0.3.0-rc.1"}`。
- `npm run check`：`[check] OK: 80 个 JS/MJS 语法通过 | 版本 0.3.2 | SPEC v1.9 | DSH 基线 0.2.2-rc.5 | 56 个文档链接有效`。
- `node --test "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs" "tests/compat/**/*.test.mjs"`：tests 304 / pass 294 / fail 0 / skipped 10（10609ms）。
- `DSH_COMPAT_NETWORK=1 node --test --experimental-test-isolation=none "tests/compat/**/*.test.mjs"`：25/25 pass。
- 说明：以上是在当前工作区（未改源码/配置/基线）上的验证结果；对齐改动落地后需再跑一轮。`git status --short` 仅显示本报告未跟踪（本轮唯一写入）。

## 结论

**rc.1 可加载运行，静态兼容 + 带会话数据 D4 探针 + CDP 冒烟 + R1–R6 回归均已完成；本轮未改任何源码/配置/基线/其它文档，等待审核拍板。** 明确破坏/待对齐点：
0.3.0 正式版会因 `engines.dsh` 上界 `<0.3.0` 被拒载（需决策范围并写 ADR）；`working-directory/change`→`workspace-root/change` 的 rewrite/repair 缺失；Node 最低版本需同步评估；可选 SQLite 存储不提供 `location.path` 需明确边界。其它类别在 rc.1 下静态兼容；CDP 冒烟另发现插件既有 `taskProgressView` TDZ 缺陷（非 0.3.0 契约破坏，见 D 节）。

## 与宿主侧的待对齐项目（供审核，不自行改动）

1. **E-2 `engines.dsh` 范围**：当前 `">=0.2.0 <0.3.0"` 对 `0.3.0` 正式版会阻断；请拍板扩为 `">=0.2.0 <0.4.0"`（保留 0.2 用户）还是 `">=0.3.0 <0.4.0"`（只支持新宿主，属破坏性边界，需 ADR）；备选是维持范围 + 依赖 profile `compatibility.json` 豁免（逐版本、升级不继承，不推荐）。
2. **E-4 Node/CI 同步**：插件 `engines.node ">=22.15"` 与宿主 `"^24.22.3 || >=26.13.1"` 不一致；`.github/workflows/cross-platform.yml` 的 test job（Node 22.15.0）/host-boot job（Node 24）是否同步抬到宿主下限，并同步 `@deepseek-ai/dsh@0.3.0-rc.1`。
3. **C-4 `workspace-root/change` 适配**：`src/core/session-rewrite.js` 的 `rewriteSessionWorkingDirectories`、`rewriteSessionFileReferences`、`repairSessionFileReferences` 需要识别新事件（`data.cwd` 与 `data.host.cwd`），同时保留旧 `working-directory/change` 兼容；涉及导入会话跨平台工作目录语义，需要定映射规则（host 字段是否保留/置空）。
4. **C-1/C-3 `origin` 新值 `side`/`rewind`**：列出/回放是否允许新值（当前透传自然兼容），`rebuild.js` 的 create header 是否保留 `origin`（当前既有实现丢失且不写新值），请定策略。
5. **可选 SQLite 会话存储边界**：`dsh-session-persistence-sqlite` 的 `list()` 条目无 `location`/`sizeBytes`（有 `eventCount`）；插件导出依赖 `location.path` 且按 zstd 文件读取。请拍板：a) 仅支持 JSONL 并在文档/报错中明确；b) 后续适配 SQLite（需读取原始数据库/追加 API，属新功能，超出维护期冻结）。
6. **类型/入口迁移（仅潜在）**：`dsh-client-ui-slots` 客户端 API 迁到 `/client` 子路径；当前插件为纯 JS 无 import，但若后续测试/类型引用需同步改子路径。
7. **既有小缺陷（非 0.3.0 回归，是否顺手修需拍板）**：`catalog.js:31` 标题兜底监听 `session/rename`（DSH 两版都无此事件，实为 `session/title`）；CLI `src/cli/index.js:227` 的 workspace path 精确字符串比较在 Windows 大小写差异下可能造重复 path，触发宿主 `workspace domain is inconsistent` 启动失败。
8. **巡检工具缺陷**：`scripts/compat/lib/tar.mjs:136` 返回解压缓冲偏移，但 `freeze-baseline.mjs:92` / `check-upstream.mjs:131` 对未解压 `.tgz` 切片算 hash → 基线逐文件签名无效。请拍板修复并在修复后重新 freeze 基线（旧基线 `0.2.2-rc.5.json` 保留）。
9. **按清单 §6 的联动收尾（拍板后再做）**：`freeze-baseline --version 0.3.0-rc.1`；同步 `.github/workflows/cross-platform.yml` `@deepseek-ai/dsh@0.3.0-rc.1`；同步 `package.json engines`；同步 `README.md`、`docs/RELEASE.md`、`docs/INDEX.md`（及 `docs/DESIGN.md §4`）；对齐改动后重跑 R1–R6（本轮已验证一轮：probe-host 0.3.0-rc.1、`npm run check` OK、全量 304/294 pass/0 fail/10 skipped、网络 compat 25/25）；按 DEVLOG 规则分 commit 并写 `docs/compat/reports/fix-0.3.0-rc.1.md`（若适配）/跨大版本 ADR。
10. **CDP 冒烟发现的插件既有缺陷（是否顺手修需拍板）**：`src/client/client.js:1371-1382` 的 `STAGE_LABELS` 位于组件 `return` 之后，任务进行时 `taskProgressView()`（`:1385-1389`）读取即抛 `ReferenceError: Cannot access 'STAGE_LABELS' before initialization`，浏览器里显示 `MOVER ERROR`；服务端任务与导出包仍成功。非 0.3.0 契约回归，修复只需把常量移到 return 前/模块作用域。

## 修复后状态（2026-12-14，用户拍板后）

用户已拍板实施第 1、2、3、5、6、7、8、9、10 项；第 4 项先作解释（origin 缺省=普通会话，`subagent`/`side`/`rewind` 为 0.3.0 新增语义；`rebuild.js` 仅在自检重建路径使用，原实现会丢 header 字段，已改为保真），其余全部落地。

- 已实施：`engines.dsh` 扩为 `>=0.2.0 <0.4.0`；`engines.node` 与 CI 抬到 Node `24.22.3`，host-boot 的 DSH pin 改为 `0.3.0-rc.1`；upstream-watch 同步 Node。
- 已实施：`catalog.js` 标题优先识别 `session/title` 并保留 `session/rename` 兼容；CLI 工作区路径比较在 Windows 下按小写匹配。
- 已实施：`freeze-baseline.mjs` / `check-upstream.mjs` 改用解压后缓冲区切片；`parseTarGzArchive` 保留 buffer 与条目偏移，并补测试。
- 已实施：`STAGE_LABELS` 移到客户端 factory 作用域，修复任务进度视图 TDZ。
- 已实施（任务 A/B）：`working-directory/change` + `workspace-root/change` 双事件改写并剥离远端 `host`；同平台换目录同样触发重定位；导出 fork 链连带 `side` 而不自动拉 `rewind` 旧父；`rebuildSessionViaService` 保留 `isSeeded`/`delegationDepth`/`origin`/`agentPreset`/`parentSession`。
- 已实施（任务 C）：SQLite 会话（`sessions/.segments/*.json`）仅支持 JSONL 导出/覆盖边界——Host/CLI 全 SQLite 报错、混选跳过/`--strict` 中止、`nonExportableIds` 驱动客户端置灰、导入 `skip` 不写孤儿、`overwrite` 写盘前拒绝、全新会话正常写 JSONL；`inspectPack` 冲突标 `sqlite-storage`。
- 已实施（任务 E）：ADR-0024、SPEC v1.10、README/RELEASE/INDEX/DESIGN/UPSTREAM-COMPAT/TEST-CASES/AGENTS、CI 与 `fix-0.3.0-rc.1.md` 全量联动；`docs/compat/baseline/0.3.0-rc.1.json` 已冻结（14 个契约包）；旧基线 `0.2.2-rc.5.json` 保留。
- 最终复验（宿主 Node 24.22.3）：全量测试 **329 tests / 319 pass / 0 fail / 10 skipped**；网络 compat 25/25；`npm run check` 通过（0 漂移、0 死链）；`check-upstream --baseline ...0.3.0-rc.1.json --target 0.3.0-rc.1` 退出 0 `changed:false`；`npm pack --dry-run` 43 files。
- CDP（修复后）：导出显示「打包完成」、包 3862 bytes，导入预览 3 对话冲突 3 并跳过 3 个已存在，控制台无异常、无 `MOVER ERROR`；D4 一次性 HOME 探针 LIST/REBUILD/EXPORT/IMPORT/CMD/FOLLOW 全部通过，无 pending / engines 拒绝。

上文 D1–D5 与待拍板清单保留为巡检时点证据；最终修复与验证详见 [fix-0.3.0-rc.1.md](fix-0.3.0-rc.1.md)。
