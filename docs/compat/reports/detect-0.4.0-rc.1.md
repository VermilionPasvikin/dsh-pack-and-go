# 检出报告：DSH 0.4.0-rc.1（基线 0.3.0-rc.4）

- 日期 / 执行者：2026-12-28 / Antigravity（维护代理）
- 触发原因：用户报告 DeepSeek Harness 宿主更新至 `dsh-v0.4.0-rc.1`（[官方 Release Notes](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1)）
- 本机宿主版本：`/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh` → `0.4.0-rc.1`（修复前 `probe-host.mjs` 因缺 macOS 桌面端候选路径曾误命中 nvm 下陈旧 `0.1.5-rc.1`，已于 Commit 3 修复）
- dist-tags 快照：`{"latest":"0.4.0-rc.1","alpha":"0.4.0-alpha.3","next":"0.4.0-rc.1","stage":"0.0.0-stage.1"}`
- 目标版本契约包：17 包（`@deepseek-ai/dsh@0.4.0-rc.1`、`@deepseek-ai/cordis@4.3.0`、`@deepseek-ai/cordis-plugin-loader@1.3.0`、`@deepseek-ai/cordis-plugin-include@1.3.0` 及全部 13 个 `dsh-*@0.4.0-rc.1` 契约包）

## 官方 Release Notes（`dsh-v0.4.0-rc.1`）关键变更与影响评估

| 变更项 | 影响判断 | 处理策略 |
|---|---|---|
| **工作区支持配置多个本地目录** | **破坏性（类 B-3 / C-2，信号 ①④）**：`storages/workspace.json` 升至 v3（`tables.workspaces` + `tables.environments`），Host `Workspace` 移除 `.path` 改为 `defaultEnvironmentId` → `EnvironmentStore`；`attachSession` 在跨工作区重复归属时抛 `WorkspaceSessionOwnedError` | 轨道 β + ADR-0027：主目录始终完整迁移，附加目录可选导出（默认勾选），`.dshpack` 维持 `SCHEMA_VERSION = 2` 新增可选 `extraDirectories` |
| **会话环境事件 `environment/change`** | **新上下文载体（信号 ③）**：`KNOWN_SESSION_EVENT_TYPES` 从 65 增至 66 | 轨道 β + ADR-0027：归入 `LOCALIZE_ENV`（`L-5`），导入重绑目标 `defaultEnvironmentId`（`_ungrouped` 新本地 UUID，`repair` 保留原值） |
| **启动期插件 `engines.dsh` 兼容性预检** | **破坏性（类 E-2）**：`@deepseek-ai/dsh-app-boot@0.4.0-rc.1` 在挂载前执行 `semver.satisfies(hostVersion, engines.dsh, { includePrerelease: true })` | 放宽 `engines.dsh` 至 `>=0.2.0 <0.5.0`（插件版本保持 `0.4.0`） |
| **JSONL 删除残留目录 `~deleting-` 中缀** | **低风险（类 C-1）**：`deletion.ts` 先将待删目录重命名为含 `~deleting-` 中缀再 `rm` | Host `scanExistingSessionIds` 与 CLI `listSessions` / `cmdRepair` 过滤含 `~deleting-` 目录 |
| **会话全文搜索（SQLite FTS）** | 无影响：派生索引写入 `cache/session-search/<sha256>.sqlite`，已落在防线 ③ `cache/**` `boundaryExcluded` | 无需改动 |
| **Cordis 4.3.0（服务名分隔符 `.`→`:`、`ctx.on`/`ctx.once` 选项）** | 兼容：历史 `.` 写法仍兼容，本插件 `src/` 零 `ctx.on`/`ctx.once` 调用 | 无需改动 |
| **辅助模型 / CUA / MCP / LiveShare / PTC / IM / 压缩策略** | 无关外围宿主能力 | 无需改动 |

## D1 差异摘要

- 命令：`node scripts/compat/check-upstream.mjs --target 0.4.0-rc.1`（退出码 `1`）
- 概览：`packagesChanged: 17`，`filesChanged: 147`，`filesAdded: 17`，`filesRemoved: 8`（全部 17 个监控包版本号均更新）

## D3 分类结论与宿主信号

| 契约包 | 类别（§2） | 判定 | SPEC §7.3 信号 | 依据 |
|---|---|---|---|---|
| `@deepseek-ai/dsh` | 版本入口 | 破坏（`engines.dsh`） | 无 | 启动期 `dsh-app-boot` 兼容性门禁拒绝 `<0.4.0` |
| `@deepseek-ai/dsh-workspace` | B-3 / C-2 | **破坏** | **① ④** | `Workspace.path` 移除，存储域升级 v3 `tables.environments`；`attachSession` 抛 `WorkspaceSessionOwnedError` |
| `@deepseek-ai/dsh-session` | C-1 / C-4 | **新载体** | **③** | `KNOWN_SESSION_EVENT_TYPES` 新增 `#66 environment/change`（`SESSION_FORMAT_VERSION = 4`、`9` Header、`3` origin 未变） |
| `@deepseek-ai/dsh-session-persistence-jsonl` | C-1 | 兼容（需过滤残留） | 无 | 新增 `deletion.ts` `DELETION_RESIDUE_INFIX = '~deleting-'` |
| `@deepseek-ai/cordis` (`4.2.1 → 4.3.0`) | A | 兼容 | 无 | 关联服务键 `.` 仍兼容；插件无 `ctx.on`/`ctx.once` |
| `@deepseek-ai/cordis-plugin-loader` / `include` (`1.2.1 → 1.3.0`) | E-1 | 兼容 | 无 | `cordis.patch.yml` 方言未变 |
| `@deepseek-ai/dsh-working-directory` | C-4 | 兼容 | 无 | `workingDirectory` / `workingDirectoryHost` 未变 |
| `@deepseek-ai/dsh-session-persistence-sqlite` | C-5 | 兼容 | 无 | `.segments/<sha256>.json` 结构未变 |
| `@deepseek-ai/dsh-attachment-local` / `dsh-home-paths` / `dsh-session-query-sqlite` / `dsh-client-ui-cordis` / `dsh-client-ui-chat` / `dsh-session-format*` | B / C / D | 兼容 | 无 | 附件布局、插槽名、CSS 变量、`connection.fetch.register` 均兼容 |

## 三道完备性防线实测摘要（修复前检出 → 修复后归零）

### 防线 ① · `audit-context`（静态上下文载体全集差集）
- 修复前：`node scripts/compat/audit-context.mjs --target 0.4.0-rc.1`（退出码 `1`，`ok: false`）：
  - `packagesScanned: 398`、`unresolvedPeers: 0`、`officialBundleSeeds: 52`（退役 5 个）
  - `eventTypes`: `upstreamCount: 66`、`specCount: 65`、`unclassified: ["environment/change"]`、`staleInSpec: []`
  - `headerFields`: `9/9`、`headerOrigins`: `3/3`（`subagent`/`side`/`rewind`）、`sessionFormatVersion`: `4 === 4`
  - `storageDomains`: `upstreamCount: 6`、`specCount: 14`、`unclassified: []`、`specOnlyActive: []`、`specOnlyExcluded: 8`
- 修复后（SPEC v2.2，14 域 / 9 头 / 66 事件 / 3 origin）：退出码 `0`，`ok: true`，`unclassified: []`，`staleInSpec: []`，`specOnlyActive: []`，`unresolvedDomains: []`。

### 防线 ② · `scanSourceResidue`（源绑定金丝雀残留扫描）
- 工件：`/tmp/dsh-pack-and-go-e2e-r4-0.4.0-rc.1/logs/runtime-audit.json`
- 结果：`ok: true`、`residueCount: 0`、`violations: []`、`exemptedGaps: []`、`verbatimCanary: { expected: true, found: true, hits: 2 }`；`workspacePaths` 同时检出主目录与附加目录 `ws-extra-附加库` 且均为本地绝对路径、零源金丝雀残留。

### 防线 ③ · `scanDshHomeFootprint`（`DSH_HOME` 落盘文件差集）
- 结果：`footprint.counts: { total: 77, packedSurface: 4, boundaryExcluded: 63, ignored: 10, unclassified: 0 }`、`unclassifiedFiles: []`。

## D4 运行时探针与跨 HOME 接力
- `scripts/ci/cross-pack-fixture.mjs` + `scripts/ci/run-host-boot.mjs`（本地 macOS，真实 DSH `0.4.0-rc.1`）：退出码 `0`。
- 关键输出：`IMPORT → EXPORT → REBUILD → LIST → FOLLOW → CMD` 全部成功；`DSH-PACK-AND-GO-WS` 显示主目录与 `ws-extra-附加库` 均注册至 `defaultEnvironmentId`；`session-ci-main-darwin` 与 `session-ci-side-darwin` 均为 `formatStatus: "current"`、`hasProjections: true`、`agentAvailable: true`。

## D5 Client UI / CDP 冒烟
- 真实 DSH `0.4.0-rc.1` `ci-web` + headless Chrome CDP（一次性 `/tmp/dsh-pack-and-go-e2e-cdp-0.4.0-rc.1`）：
  - CSS 主题变量正常（`--dsw-alias-bg-overlay: #61666b`、`--dsw-alias-label-primary: #f9fafb` 等取自 `BODY`）；
  - 高级选项默认值：`fullMode: { found: true, checked: true }`、`extraDirs: { found: true, checked: true }`；
  - 完整导出 → 自动预览（含 `含 1 个附加目录`）→ 导入闭环通过；`consoleErrors: []`、`exceptions: []`。
  - 截图路径：`/tmp/dsh-pack-and-go-e2e-cdp-0.4.0-rc.1/shots/`（`01-sidebar.png` ~ `05-import-done.png`）。

## 轨道判定 & 文档自更新核对表
- 轨道：**轨道 β（上下文结构/等价性演进）**
- 核对表：
  - [x] `DECISIONS.md`（追加 `ADR-0027` 及顶部索引）
  - [x] `SPEC.md`（升版 `v2.2`，`audit-context` 差集归零）
  - [x] `DESIGN.md`（同步 v3 多目录、`environment/change` 与 `0.4.0-rc.1` 复验记录）
  - [x] `TEST-CASES.md`（同步 C-07 66 事件、§3.1/§6 基线与新用例）
  - [x] `UPSTREAM-COMPAT.md`（同步 §2 `workspace` v3、`66` 事件、`engines.dsh`、`~deleting-`）
  - [x] `RELEASE.md`（同步已验证 DSH `0.4.0-rc.1` 基线与报告路径）
  - [x] `README.md`（同步 `spec-v2.2` 与本地 macOS `0.4.0-rc.1` 实测 vs 云端 CI 待复验口径）
  - [x] `INDEX.md`（同步宿主兼容基线 `0.4.0-rc.1`、SPEC v2.2 与最近变更）
  - [x] `AGENTS.md`（同步 SPEC v2.2 与 ADR-0027）
  - [x] `DEVLOG.md`（追加 204–208）
- 基线冻结与联动：`docs/compat/baseline/0.4.0-rc.1.json`（17 包 / 540 文件）；`.github/workflows/cross-platform.yml` 已更新为 `@deepseek-ai/dsh@0.4.0-rc.1`。
- 未验证 / 风险：GitHub Actions 云端三平台（Windows / macOS / Linux）`cross-platform.yml` 与 `upstream-watch.yml` 尚未推送触发，待用户 `git push` 后复验；桌面端 Electron 人工主题视觉核查未执行。

## 结论
已完成修复与回归，详情见 [fix-0.4.0-rc.1.md](fix-0.4.0-rc.1.md) 与 `ADR-0027`；状态：**已落地**。
