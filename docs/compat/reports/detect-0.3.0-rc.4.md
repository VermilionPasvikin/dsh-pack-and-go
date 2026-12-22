# 检出报告：DSH 0.3.0-rc.4（基线 0.3.0-rc.1 → 冻结基线 0.3.0-rc.4）

- 日期 / 执行者：2026-12-22 / AI（DSH 维护期巡检，devlog 189–191 收编）
- 触发原因：DSH 宿主升级到 `0.3.0-rc.4`（prerelease 巡检；dist-tag `latest`/`next` 已指向它）
- 本机宿主版本：`probe-host.mjs` → `{"ok":true,"found":true,"path":"F:\\dsh\\resources\\runtime\\cli\\bin\\dsh.cmd","version":"0.3.0-rc.4"}`
- dist-tags 快照：`{"alpha":"0.3.0-alpha.1","latest":"0.3.0-rc.4","next":"0.3.0-rc.4"}`
- 目标版本契约包：17 个 `WATCH_PACKAGES`（见 [UPSTREAM-COMPAT.md §2.6](../../UPSTREAM-COMPAT.md)，Commit 1 由 14 扩充至 17）
- 关联手册：[UPSTREAM-COMPAT.md](../../UPSTREAM-COMPAT.md)（Commit 2 重构后的双轨自更新手册）、[SPEC.md](../../SPEC.md) v2.0 §1.2 / §7 / §8

## D1 差异摘要

检出时（`docs/compat/baseline/0.3.0-rc.1.json` 为基线，14 个契约包）运行 `node scripts/compat/check-upstream.mjs --target 0.3.0-rc.4`：

- 退出码 `1`（检出变化）；`packagesChanged:14`、`packagesSame:0`、`filesChanged:16`、`filesAdded:0`、`filesRemoved:0`。
- 实质变化仅 `@deepseek-ai/dsh-client-ui-chat` 的 `tool.ts` / `tool.d.ts` 两处 JSDoc 链接文本；其余 13 个包仅 `package/package.json` 版本号变化。
- 17 包扩充后，用新基线 `docs/compat/baseline/0.3.0-rc.4.json` 复检同版本目标：`node scripts/compat/check-upstream.mjs --baseline docs/compat/baseline/0.3.0-rc.4.json --target 0.3.0-rc.4` → 退出码 `0`，`{"ok":true,"changed":false,"baseline":"0.3.0-rc.4","target":"0.3.0-rc.4"}`。
- 旧 `0.3.0-rc.1.json` 为 14 包历史快照：同版本目标也不得短路 `changed:false`，新逻辑输出 `missing-in-baseline`（缺失 3 个新监控包 `@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-session-persistence-sqlite`、`@deepseek-ai/dsh-working-directory`）并退出 `1`，由 `tests/compat/cli.test.mjs` 网络用例固定。

### 17 包冻结信息（`freeze-baseline.mjs --version 0.3.0-rc.4`）

```json
{"ok":true,"outputPath":"docs/compat/baseline/0.3.0-rc.4.json","dshVersion":"0.3.0-rc.4","packages":17,"files":531}
```

| # | 契约包 | 冻结版本 | 契约文件数 |
|---|---|---|---|
| 1 | `@deepseek-ai/dsh` | 0.3.0-rc.4 | 27 |
| 2 | `@deepseek-ai/cordis` | 4.2.1 | 20 |
| 3 | `@deepseek-ai/cordis-plugin-loader` | 1.2.1 | 20 |
| 4 | `@deepseek-ai/cordis-plugin-include` | 1.2.1 | 8 |
| 5 | `@deepseek-ai/dsh-session-format` | 0.3.0-rc.4 | 18 |
| 6 | `@deepseek-ai/dsh-session-format-catalog` | 0.3.0-rc.4 | 20 |
| 7 | `@deepseek-ai/dsh-session-format-v3-to-v4` | 0.3.0-rc.4 | 36 |
| 8 | `@deepseek-ai/dsh-session-persistence-jsonl` | 0.3.0-rc.4 | 29 |
| 9 | `@deepseek-ai/dsh-workspace` | 0.3.0-rc.4 | 17 |
| 10 | `@deepseek-ai/dsh-attachment-local` | 0.3.0-rc.4 | 20 |
| 11 | `@deepseek-ai/dsh-home-paths` | 0.3.0-rc.4 | 4 |
| 12 | `@deepseek-ai/dsh-session-query-sqlite` | 0.3.0-rc.4 | 8 |
| 13 | `@deepseek-ai/dsh-client-ui-cordis` | 0.3.0-rc.4 | 30 |
| 14 | `@deepseek-ai/dsh-client-ui-chat` | 0.3.0-rc.4 | 183 |
| 15 | `@deepseek-ai/dsh-session`（本次新增） | 0.3.0-rc.4 | 35 |
| 16 | `@deepseek-ai/dsh-working-directory`（本次新增） | 0.3.0-rc.4 | 11 |
| 17 | `@deepseek-ai/dsh-session-persistence-sqlite`（本次新增） | 0.3.0-rc.4 | 45 |

历史基线 `0.2.2-rc.2.json` / `0.2.2-rc.5.json` / `0.3.0-rc.1.json` 保持不动。

## D3 分类结论与宿主信号

| 契约包 | 类别（§2） | 判定（破坏/兼容/未知） | SPEC §7.3 信号（①–④ / 无） | 依据 |
|---|---|---|---|---|
| `@deepseek-ai/dsh` | A / E | 兼容 | 无 | 仅版本号变化 |
| `@deepseek-ai/cordis` | A / D | 兼容 | 无 | 仅版本号变化 |
| `@deepseek-ai/cordis-plugin-loader` | A / E | 兼容 | 无 | 仅版本号变化 |
| `@deepseek-ai/cordis-plugin-include` | A / E | 兼容 | 无 | 仅版本号变化 |
| `@deepseek-ai/dsh-session-format` | C | 兼容 | 无 | 仅版本号变化；`SESSION_FORMAT_VERSION` 仍为 `4` |
| `@deepseek-ai/dsh-session-format-catalog` | C | 兼容 | 无 | 仅版本号变化 |
| `@deepseek-ai/dsh-session-format-v3-to-v4` | C | 兼容 | 无 | 仅版本号变化 |
| `@deepseek-ai/dsh-session-persistence-jsonl` | B / C | 兼容 | 无 | 仅版本号变化；`session.v*.jsonl(.zstd)` 布局不变 |
| `@deepseek-ai/dsh-workspace` | B / C | 兼容 | 无 | 仅版本号变化；`storages/workspace.json` 不变 |
| `@deepseek-ai/dsh-attachment-local` | B / C | 兼容 | 无 | 仅版本号变化；`attachments/v1/**` 不变 |
| `@deepseek-ai/dsh-home-paths` | B / C | 兼容 | 无 | 仅版本号变化 |
| `@deepseek-ai/dsh-session-query-sqlite` | B / C | 兼容 | 无 | 仅版本号变化；托管 SQLite 会话边界不变 |
| `@deepseek-ai/dsh-client-ui-cordis` | D | 兼容 | 无 | 仅版本号变化 |
| `@deepseek-ai/dsh-client-ui-chat` | D | 兼容 | 无 | 仅 `tool.ts` / `tool.d.ts` 的 JSDoc 链接文本变化，无运行时接口变化 |
| `@deepseek-ai/dsh-session`（新） | C | 兼容 | 无 | `KNOWN_SESSION_EVENT_TYPES` 65 项、9 个 `SessionHeader` 字段、3 个 `origin`、`SESSION_FORMAT_VERSION=4` 与 SPEC §1.2 完全一致（防线 ① 双向差集为空） |
| `@deepseek-ai/dsh-working-directory`（新） | B / C | 兼容 | 无 | `workingDirectoryHost` 与 `workspace-root/change` / `working-directory/change` 投影契约未变 |
| `@deepseek-ai/dsh-session-persistence-sqlite`（新） | B / C | 兼容 | 无 | `snapshot()` 无 `location.path` 形态与 `sessions/.segments/*.json` 路由契约未变 |

四类宿主信号（SPEC §7.3 ①–④）全为「无」：无新增/更名事件类型、无 `SessionHeader` 字段或枚举变化、无新增 `storageDomain`、无新增落盘文件类型。

## 三道完备性防线实测摘要

### 防线 ① · audit-context（静态上下文载体全集差集）

- 命令与退出码：`node scripts/compat/audit-context.mjs --spec-only` → `0`；`node scripts/compat/audit-context.mjs --target 0.3.0-rc.4` → `0`（2026-12-22，耗时 15933 ms）。
- 报告摘要（stdout 末行紧凑 JSON）：
  - `ok:true`、`target:"0.3.0-rc.4"`、`packagesScanned:395`、`graphResolved:395`、`unresolvedPeers:0`、`officialBundleSeeds:53`、`retiredBundlesExcluded:["@deepseek-ai/dsh-deepseek-chat-import","@deepseek-ai/dsh-experimental-agent-team-profile","@deepseek-ai/dsh-experimental-schedule-bundle","@deepseek-ai/dsh-personalized-recommendations"]`
  - `watchPackages` 17 个全部为 `0.3.0-rc.4`（`cordis` 4.2.1、`cordis-plugin-loader`/`cordis-plugin-include` 1.2.1，其余 14 个均为 `0.3.0-rc.4`）
- 差集：
  - `eventTypes`：`upstreamCount:65`、`specCount:65`、`unclassified:[]`、`staleInSpec:[]`
  - `headerFields`：`upstreamCount:9`、`specCount:9`、`unclassified:[]`、`staleInSpec:[]`
  - `headerOrigins`：`upstream:["subagent","side","rewind"]`、`spec:["subagent","side","rewind"]`、`unclassified:[]`、`staleInSpec:[]`
  - `sessionFormatVersion`：`upstream:4`、`spec:4`、`match:true`
  - `storageDomains`：`upstreamCount:6`、`specCount:14`、`unclassified:[]`、`specOnlyActive:[]`
    - 上游 npm 公开依赖树检出的 6 个域：`cua_permissions_`（动态，`@deepseek-ai/dsh-cua` `package/src/permission-store.ts`）、`forge_panel_change_requests`（`@deepseek-ai/dsh-experimental-client-ui-forge` `states.ts`）、`schedule`（`@deepseek-ai/dsh-schedule` `storage.ts`）、`session_auto_resume`（`@deepseek-ai/dsh-session-auto-resume` `domain.ts`）、`session_projcache`（`@deepseek-ai/dsh-session-projection-cache` `spec.ts`）、`workspace`（`@deepseek-ai/dsh-workspace` `spec.ts`）。全部已在 SPEC §1.2.2 归类。
    - `specOnlyExcluded`（8，信息项，不判失败）：`remote_config`、`claude_code_mods`、`im_receipts`、`im_sessions`、`im_messages`、`im_connector`、`im_session_commands`、`im_telegram`。这些是 SPEC §1.2.2 标记为 `BOUNDARY_EXCLUDE` 的实验性/未发布到公共 npm registry 的存储域；**脚本不硬编码它们**，只如实报告「上游公开依赖树未检出且 SPEC 声明为边界排除」。未发现任何「上游检出但 SPEC 未归类」的载体（`unclassified` 为空），也未发现非 `BOUNDARY_EXCLUDE` 的活跃域消失（`specOnlyActive` 为空）。
- SPEC 表规模：14 域 / 9 Header / 65 事件 / 3 origin；事件策略汇总 `REMAP_PATH 6 + LOCALIZE_ENV 3 + BOUNDARY_EXCLUDE 2 + VERBATIM 54 = 65` 与引导段声明一致（`--spec-only` 与 `npm run check` 第 6 步均通过）。

### 防线 ② · scanSourceResidue（源绑定金丝雀残留扫描）

- 工件：`%TEMP%\dsh-compat-verify-logs\runtime-audit.json`（由最终验证命令 `run-host-boot.mjs` 自动写出，完整 JSON 保留于临时目录供复查）。
- 命令：`node scripts/ci/cross-pack-fixture.mjs --out-dir "$env:TEMP\dsh-compat-verify-out" --label local --same-platform` → 退出 `0`；`node scripts/ci/run-host-boot.mjs --tgz "$env:TEMP\dsh-compat-verify-out" --pack "$env:TEMP\dsh-compat-verify-out\fixture-local.dshpack" --expect-source-platform local --log-dir "$env:TEMP\dsh-compat-verify-logs"` → 退出 `0`。
- 结果核心字段：`ok:true`、`residueCount:0`、`residues:[]`、`violations:[]`、`exemptedGaps:[]`、`sessionsScanned:3`（`session-ci-main-local`、`session-ci-side-local`、`session-<uuid>`）。
- `verbatimCanary`：`{expected:true, canary:"ws-canary-source", found:true, hits:2, locations:[{sessionId:"session-<uuid>",seq:5,eventType:"user/message",fieldPath:"(verbatim)"},{sessionId:"session-ci-main-local",seq:5,eventType:"user/message",fieldPath:"(verbatim)"}]}` —— `VERBATIM` 历史正文对照组的源路径被正向保留，其余结构化字段（含未知事件深扫）零残留。
- fixture 源工作区已改为 `ws-canary-source\跨平台 项目`，主会话 `user/message` 正文包含 `wsPath`；导入后磁盘上结构化字段（`header.cwd`、`working-directory/change.data.cwd`、`workspace-root/change.data.cwd`、`tool/*` 的 `data.meta.cwd`、`storages/workspace.json` 的 `path`）已全部改写为新绝对路径，`workspace-root/change` 无 `data.host`，`deliverables/presented` 的 `path` 为相对 POSIX 路径，会话最终 `permission/preset` 为 `workspace-write`（非 `auto`）。
- 过渡期豁免：本机 `--same-platform` 探测未触发 `G-1`（preset 非 `auto`），`exemptedGaps` 为空；`--allow-open-gaps` 仅接受 `G-1..G-4`，非法编号报错退出 `2`。

### 防线 ③ · scanDshHomeFootprint（DSH_HOME 落盘文件差集）

- 结果：`footprint.counts = {total:69, packedSurface:4, boundaryExcluded:60, ignored:5, unclassified:0}`、`unclassifiedFiles: []`。
  - `packedSurface`（4）：`sessions/<项目键>/<session-id>/session.v4.jsonl.zstd` × 3（主会话、侧会话、REBUILD 新会话；项目键由 `projectKey(cwd)` 复算与 `header.cwd` 一致）、`storages/workspace.json`。
  - `boundaryExcluded`（60）：`.dsh-e2e-marker`、`.credentials.yaml`、`.anonymous-user-id`、`profiles/ci-web/**`（55 个，含 `node_modules/**`、`pnpm-lock.yaml`、`.plugin-manager/logs/**`）、`storages/session_projcache/sessions/*.json` × 2（SPEC §1.2.2 `BOUNDARY_EXCLUDE` 域 `session_projcache`；来源包 `@deepseek-ai/dsh-session-projection-cache` `src/spec.ts`，是会话投影派生缓存，随会话读取生成，不进入 `.dshpack`）。
  - `ignoredRelFiles`（5，`--ignore-rel` 指定的测试暂存路径）：`artifacts/dsh-pack-and-go-0.4.0.tgz`、`artifacts/fixture-local.dshpack`、`imported-workspaces/跨平台 项目/README.md`、`imported-workspaces/跨平台 项目/src/app.js`、`re-exported.dshpack`。
- 额外观察（真实 DSH `0.3.0-rc.4`，`win32`，`dsh-session-query-sqlite` 已安装）：本次一次性 `DSH_HOME` 中**未出现** SQLite 索引文件（`.sqlite`/`-wal`/`-shm`）、未出现 `sessions/.segments/*.json` 路由标记、未出现 `session.lock`、未出现 `storages/workspace.json` 原子写临时文件。`audit-runtime-home.mjs` 已按 SPEC §1.2.5 为 `.segments/*.json` 与会话锁文件保留 `boundaryExcluded` 规则（实测命中 0），但**没有**为 sqlite 索引/临时文件添加无依据通配符；若后续真实宿主探测生成此类文件，防线 ③ 会将其报为 `unclassifiedFiles` 触发轨道 β 分类，而不是静默吞掉。
- `audit-runtime-home.mjs` 输出 rule 文本修复：原 `SPEC §1.2.2 BOUNDARY_EXCLUDE 存储域 session_projcache（undefined）` 已改为 `SPEC §1.2.2 BOUNDARY_EXCLUDE 存储域 session_projcache`（读取 `rawName`），重跑后的 `runtime-audit.json` 中 `rule` 干净可读。

## D4 运行时探针与跨 HOME 接力

- 标准化工件链（一次性 `%TEMP%` 目录，带 `.dsh-e2e-marker`）：`cross-pack-fixture.mjs --label local --same-platform` 生成 `.tgz`（`dsh-pack-and-go-0.4.0.tgz`，189694 bytes）与 `fixture-local.dshpack`（最终验证运行为 3123 bytes，8 entries，2 sessions / 1 workspace / 2 files；zip 时间戳会使字节数在多次运行间有数字节浮动），并先跑脱离源码树的 CLI shim `export/import/repair` 冒烟（passed）；`run-host-boot.mjs` 在本机真实 DSH CLI（`F:\dsh\resources\runtime\cli\bin\dsh.cmd`，version `0.3.0-rc.4`）的一次性 `DSH_HOME` 安装 `.tgz`，串联执行 `IMPORT → EXPORT → REBUILD → LIST → FOLLOW → CMD`，并在第 5 步磁盘断言后、清理前自动调用 `auditRuntimeHome`（`canary:"ws-canary-source"`、`canaryHost:"ssh-ci-remote"`、`expectVerbatimCanary:true`、`ignoreRel:["artifacts","imported-workspaces","re-exported.dshpack"]`、`allowOpenGaps:["G-1","G-2","G-3","G-4"]`）写出 `<log-dir>/runtime-audit.json`。
- 关键日志（`boot.log` / `selftest.log`）：
  - `command registered: mover`、`exec route registered: /api/mover/exec`、`apply() reached`
  - IMPORT：`已导入 2 个对话（覆盖 0 个）、跳过 0 个已存在；工作区文件 2 个，附件 0 个，登记 1 个工作区，归组 2 个对话`；路径映射 `...\ws-canary-source\跨平台 项目 → ...\imported-workspaces\跨平台 项目`
  - EXPORT 3273 bytes（最终验证运行观测值）；REBUILD 生成会话 `session-<uuid>`（events 9）；LIST `count=3`，主/侧会话 `formatStatus:"current",hasProjections:true,agentAvailable:true`（REBUILD 新会话 `hasProjections:false,agentAvailable:false` 属预期，与历史一致）
  - `DSH-PACK-AND-GO-FOLLOW frames=1`、`DSH-PACK-AND-GO-CMD-EXEC {"kind":"success",...}`、`DSH-PACK-AND-GO-SELFTEST-DONE`
  - `[host-boot] runtime-audit OK: residueCount=0 violations=0 exemptedGaps=0 unclassifiedFiles=0 files=69`
  - `[host-boot] OK (win32, source=local, listed=3, sessionsOnDisk=3)`
- 跨 HOME 接力（检出阶段早期证据）：在原 `DSH_HOME`（`...dsh-pack-and-go-e2e-rc4-UVmWOB`，`probe-web` profile）与全新 `DSH_HOME`（`...dsh-pack-and-go-e2e-rc4-fresh-Y3rPcd`）分别以探针日志 `%TEMP%\dsh-ci-rc4\rc4-phase1-selftest.log`、`rc4-fresh-import-selftest.log` 验证 IMPORT/EXPORT/REBUILD/LIST/FOLLOW/CMD 全通过、`hasProjections:true` / `agentAvailable:true`，无 `pending` / `*-FAILED` / `CORRUPT_SESSION`。

## D5 Client UI / CDP 冒烟（类 D 变化或基线升级必跑）

- 检出阶段对 `0.3.0-rc.4` 真实宿主运行 CDP 无头冒烟（脚本 `%TEMP%\dsh-ci-rc4\cdp-rc4.mjs`，结果 `%TEMP%\dsh-ci-rc4\cdp-rc4-result.json`，截图 `%TEMP%\dsh-ci-rc4\cdp-rc4-shots-UzfCGI\{01-home,02-overlay,03-export-done,04-import-preview,05-import-done}.png`）。
- 结果：侧栏按钮渲染、浮层 `zIndex 1200`、9 个 CSS token、反馈链接、导出 `cdp-rc4-test.dshpack` 2356 bytes、导入跳过 1 个已存在会话；`consoleErrors=[]`、`exceptions=[]`；5 张截图均正常生成。类 D 包 `dsh-client-ui-chat` 仅 JSDoc 变化，UI 无回归。

## 轨道判定 & 文档自更新核对表

- 轨道：**无破坏直接升基线**（零代码改动；不触发轨道 α 实现适配，不触发轨道 β 文档自更新闭环——三道完备性防线差集归零、无任何新增上下文载体、无 SPEC §7.3 信号，故无需新增 ADR 或升版 SPEC；本轮变更仅为监控/防线工具链、手册重构、基线快照冻结与指针联动）
- 核对表（触发则同步，未触发标 N/A）：
  - [x] DECISIONS.md（新增 ADR 及索引）—— **N/A**：无新增载体/边界/策略变更，无需新 ADR；已有 ADR-0025（SPEC §7 双轨生命周期）为手册重构依据
  - [x] SPEC.md（§1.2 / FR / NFR / §6 / §8 与版本升版，audit-context 差集归零）—— **N/A（不改语义契约，未升版，保持 v2.0）**：防线 ① 双向差集为空，`--spec-only` 校验 14 域 / 9 头 / 65 事件 / 3 origin 通过
  - [x] DESIGN.md（§4 复验指针 / 接口记录）—— 已补 `0.3.0-rc.4` 复验指针与 `UPSTREAM-COMPAT.md §2` 17 契约包关联说明（仅 §4 标题处，Commit 2）
  - [x] TEST-CASES.md（host-boot / CI 矩阵）—— §3.1 `host-boot` 行已同步 `@deepseek-ai/dsh@0.3.0-rc.4` 并注明自动执行防线 ②/③ 落盘审计
  - [x] UPSTREAM-COMPAT.md（§2 契约包/依赖面、§3 工具、§7 模板）—— 已重构为 8 章双轨手册，§2.6 含 17 包对照（Commit 2）
  - [x] RELEASE.md（验证基线/报告/快照路径）—— §0 前置条件已同步 `0.3.0-rc.4`、本报告与 17 包基线快照路径
  - [x] README.md（版本与测试口径，区分本地实测与云端 CI 历史）—— 平台表/测试段已如实区分本地 Windows `0.3.0-rc.4` 全链路探针 + 三道防线通过，与云端双平台 CI 历史全绿（`0.3.0-rc.1`，run `49310527234`，待 push 后复验 `0.3.0-rc.4`）
  - [x] INDEX.md（宿主兼容基线、活文档地图、最近变更）—— 基线更新至 `0.3.0-rc.4`（附本报告链接），活文档地图与最近变更（DEVLOG 191）已同步
  - [x] AGENTS.md（纪律/路由/联动矩阵/验证命令，如适用）—— §0 生命周期对齐 SPEC v2.0 双轨定位、§1 场景 A 更新为 D0–D6 含三道防线、§2 新增上下文载体联动行、§5 补两道防线命令（Commit 2）
  - [x] DEVLOG.md（编号递增条目）—— 189（工具链/防线/17 包/CI）、190（手册重构/入口路由）、191（基线冻结/报告收编/全库指针联动）均已追加
- 基线冻结与联动：`{"ok":true,"outputPath":"docs/compat/baseline/0.3.0-rc.4.json","dshVersion":"0.3.0-rc.4","packages":17,"files":531}`；`.github/workflows/cross-platform.yml` `host-boot` 安装 `@deepseek-ai/dsh@0.3.0-rc.4`；`tests/compat/cli.test.mjs` 最新基线断言切至 `0.3.0-rc.4.json`（17 包）并新增同版本 `changed:false` 联网用例；`package.json` 版本 `0.4.0` 与 `engines` 未改（规范未跨范围）。
- 验证摘要：`npm run check` → `[check] OK: 88 个 JS/MJS 语法通过 | 版本 0.4.0 | SPEC v2.0 (14域/9头/65事件) | DSH 基线 0.3.0-rc.4 | 93 个文档链接有效`；离线全量 `358 tests / 346 pass / 0 fail / 12 skipped`；联网 compat `51 tests / 51 pass / 0 fail / 0 skipped`；`npm pack --dry-run` 与 `git diff --check` 通过（详见 DEVLOG 191）。
- 未验证 / 风险：**未 `git push`**，因此 GitHub Actions 上 `0.3.0-rc.4` 的云端双平台 `host-boot`（含防线 ②/③）与新版 `upstream-watch.yml` 双检查（`check-upstream` + `audit-context` 分流提示）尚未实际触发；本地仅 Windows `win32` 实测，Linux/macOS 真实宿主待云端复验。8 个 `specOnlyExcluded` 实验域未在公共 npm 发布，属预期信息项，但若未来发布需重新归类。

## 结论

**无需修复，状态：基线升级已落地（2026-12-22，devlog 191）。** `0.3.0-rc.4` 与 `0.3.0-rc.1` 五类契约完全兼容，仅 `dsh-client-ui-chat` 两处 JSDoc 链接文本差异；三道完备性防线全部通过（`audit-context` 0 个 `unclassified`/`staleInSpec`/`specOnlyActive`；`runtime-audit.json` `residueCount=0`、`exemptedGaps=[]`、`unclassifiedFiles=[]`、`VERBATIM` 金丝雀正向保留）；17 个契约包签名已冻结为 `docs/compat/baseline/0.3.0-rc.4.json`，全库指针联动完成。无代码修复、无新增 ADR。

### 基线升级落地状态（替代原「与宿主侧的待对齐项目（待用户拍板）」）

1. **升基线到 `0.3.0-rc.4`**：✅ 已落地（`freeze-baseline.mjs --version 0.3.0-rc.4` → 17 包 / 531 文件；`cross-platform.yml` 已切到 `@deepseek-ai/dsh@0.3.0-rc.4`）。
2. **联动清单同步**：✅ 已落地（`UPSTREAM-COMPAT.md`、`AGENTS.md`、`DESIGN.md §4`、`SPEC` 未改、`TEST-CASES.md`、`README.md`、`RELEASE.md`、`INDEX.md`、`tests/compat/cli.test.mjs`、`DEVLOG.md` 189–191）。
3. **不升级的替代方案（固定 rc.1）**：❌ 未采用——`rc.4` 已在本地实测零冲突，且 `engines.dsh` 覆盖范围不变。
4. **宿主源码修复**：不适用——本报告未发现任何宿主侧需修复项，未向 DSH 上游提交任何 issue/PR。
5. **待复验**：云端双平台 `cross-platform.yml` 与新版 `upstream-watch.yml` 需在用户 push 后由 GitHub Actions 实际触发复验。
