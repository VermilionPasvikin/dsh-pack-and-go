# 修复记录：适配 DSH 0.4.0-rc.1

- 关联检出报告：[detect-0.4.0-rc.1.md](detect-0.4.0-rc.1.md)
- 轨道：**轨道 β**（`ADR-0027` → `SPEC.md v2.2` → 实现与回归 → 基线冻结）
- ADR：[ADR-0027](../../DECISIONS.md)
- 提交链路（原子提交，未 `git push`）：
  1. `2f098b9`（DEVLOG 204）：追加 `ADR-0027` 并升版 `SPEC.md v2.2`（`audit-context` 差集归零）；
  2. `1ea0a57`（DEVLOG 205）：适配 `package.json`、`src/core/*`、`src/host/*`、`src/cli/*`、`src/client/*` 与测试；
  3. `a8bf013`（DEVLOG 206）：增强 macOS 宿主探测、v3 运行时审计防线与多目录 CI 夹具；
  4. Commit 4（DEVLOG 207）：修复 macOS `/tmp` 符号链接重复 `ws-2` 缺陷、补 POSIX 回归单测并修正跨平台夹具 v4 事件序；
  5. Commit 5（DEVLOG 208）：冻结 `0.4.0-rc.1` 基线、收编检出/修复报告并同步全部联动文档与 CI。

## 修改文件清单

- 配置与 CI：`package.json`（`engines.dsh >=0.2.0 <0.5.0`，插件 `version` 保持 `0.4.0`）、`.github/workflows/cross-platform.yml`（`@deepseek-ai/dsh@0.4.0-rc.1`）
- 核心库 `src/core/`：`manifest.js`、`workspace-state.js`、`plan-export.js`、`export-closure.js`（含 macOS `/tmp` `realpathSync` 归一）、`plan-import.js`、`workspaces.js`、`session-rewrite.js`、`import-pack.js`
- Host 服务 `src/host/`：`catalog.js`、`register.js`、`exec-route.js`、`index.js`、`commands.js`
- CLI & Client：`src/cli/index.js`、`src/client/client.js`
- 维护脚本：`scripts/compat/probe-host.mjs`、`scripts/compat/audit-runtime-home.mjs`、`scripts/ci/cross-pack-fixture.mjs`、`scripts/ci/run-host-boot.mjs`
- 测试：`tests/compat/{audit-context,audit-runtime-home,cli}.test.mjs`、`tests/unit/{manifest,session-rewrite,register,commands}.test.mjs`、`tests/e2e/{client-render,cli}.test.mjs`

## 三道完备性防线复测摘要

- 防线 ①（`audit-context`）：`node scripts/compat/audit-context.mjs --target 0.4.0-rc.1` → 退出码 `0`，`ok: true`，`packagesScanned: 398`，`unresolvedPeers: 0`，`eventTypes: 66/66`，`headerFields: 9/9`，`headerOrigins: 3/3`，`storageDomains: 6 upstream / 14 spec / 0 unclassified / 0 specOnlyActive / 8 specOnlyExcluded`。
- 防线 ②（`scanSourceResidue`）：`runtime-audit.json` → `ok: true`，`residueCount: 0`，`violations: []`，`exemptedGaps: []`，`verbatimCanary: { expected: true, found: true, hits: 2 }`，`workspacePaths` 含主目录与附加目录共 2 条合法本地路径。
- 防线 ③（`scanDshHomeFootprint`）：`unclassifiedFiles: []`，`footprint.counts: { total: 77, packedSurface: 4, boundaryExcluded: 63, ignored: 10, unclassified: 0 }`。

## 真实测试中额外捕获并修复的问题

1. **R4 夹具事件顺序**：早期合成夹具把 `tool/call` 写在 `turn/end` 之后，被 DSH `0.4.0-rc.1` `decodeStoredLog` 精准拦截（`tool/call does not match an open turn and step`）；已修正为合法 `environment/change` + `turn/start` → `user/message` → `workspace-root/change`（附加目录）→ `deliverables/presented` → `turn/end` 序列，R4 全绿。
2. **R5 macOS `/tmp` → `/private/tmp` 符号链接**：导出时 `session.cwd`（`/tmp/...`）与 DSH `workspaceRegistry` 规范化的 `resources[0].path`（`/private/tmp/...`）字符串不等，导致 `export-closure.js` 将同一工作区重复打包为 `ws-1` 与 `ws-2`。已在 `exportPathKey` 中对非 `win32` 现存路径做 `realpathSync` 归一化（不存在路径回退原字符串），重跑 R4 与 R5 均全绿且仅生成单一 `ws-1`。

## 轨道判定 & 文档自更新核对表

- [x] `DECISIONS.md`（ADR-0027 及顶部索引）
- [x] `SPEC.md`（v2.2，14 域 / 9 头 / 66 事件 / 3 origin）
- [x] `DESIGN.md`（同步 v3 多目录、`environment/change`、`0.4.0-rc.1` 服务契约）
- [x] `TEST-CASES.md`（同步 `0.4.0-rc.1` 与 66 事件基线）
- [x] `UPSTREAM-COMPAT.md`（同步 §2 契约依赖面）
- [x] `RELEASE.md`（同步已验证基线 `0.4.0-rc.1`）
- [x] `README.md`（同步 `spec-v2.2`、本地实测 vs 云端 CI 待复验）
- [x] `INDEX.md`（同步当前状态面板与文档地图）
- [x] `AGENTS.md`（同步 SPEC v2.2 与 ADR-0027）
- [x] `DEVLOG.md`（204–208）

## 回归证据（R1–R6）

- R1 `npm run check`：退出码 `0`（`DSH 基线 0.4.0-rc.1`）
- R2 离线全量单测 + E2E + compat：0 失败
- R3 联网 `DSH_COMPAT_NETWORK=1` compat 套件：0 失败；`check-upstream --target 0.4.0-rc.1` 退出码 `0`（`changed: false`）；`audit-context --target 0.4.0-rc.1` 退出码 `0`（`ok: true`）
- R4 真实 macOS DSH `0.4.0-rc.1` `cross-pack-fixture` + `run-host-boot`：退出码 `0`（`runtime-audit OK: residueCount=0 violations=0 exemptedGaps=0 unclassifiedFiles=0 files=77`）
- R5 真实 macOS DSH `0.4.0-rc.1` + Headless Chrome CDP：退出码 `0`（`fullMode` & `extraDirs` 默认勾选 `true`，导出 → 自动预览含 `含 1 个附加目录` → 导入闭环，`consoleErrors: []`、`exceptions: []`；截图 `/tmp/dsh-pack-and-go-e2e-cdp-0.4.0-rc.1/shots/`）
- R6 基线冻结：`docs/compat/baseline/0.4.0-rc.1.json`（17 包 / 540 文件）；`npm pack --dry-run` 与 `git diff --check` 通过。

## 未决风险 / 未验证项

- GitHub Actions 云端三平台（Windows / macOS / Linux）`cross-platform.yml` 与 `upstream-watch.yml` 尚未推送触发，待用户执行 `git push` 后复验；
- Electron 桌面端人工明暗主题与视觉排版确认（未验证）。
