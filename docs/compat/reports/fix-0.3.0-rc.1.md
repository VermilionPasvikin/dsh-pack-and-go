# 修复记录：适配 DSH 0.3.0-rc.1

- 日期 / 执行者：2026-12-14 / lead（agent）
- 关联检出报告：[detect-0.3.0-rc.1.md](detect-0.3.0-rc.1.md)
- ADR：[ADR-0024](../../DECISIONS.md)（DSH 0.3.0 兼容边界：引擎范围、工作目录事件、origin 谱系与 SQLite 存储）
- 目标版本：DSH `0.3.0-rc.1`（本机 `F:\dsh\resources\runtime\cli\bin\dsh.cmd --version`；宿主 Node `24.22.3`）
- 基线升级：`node scripts/compat/freeze-baseline.mjs --version 0.3.0-rc.1` → 写出 `docs/compat/baseline/0.3.0-rc.1.json`（14 个契约包 / 440 个文件）；旧基线 `0.2.2-rc.5.json` 保留。
- 复检：`node scripts/compat/check-upstream.mjs --baseline docs/compat/baseline/0.3.0-rc.1.json --target 0.3.0-rc.1` → exit 0 `{"ok":true,"changed":false,"baseline":"0.3.0-rc.1","target":"0.3.0-rc.1"}`。

## 修复内容

### E 类别（安装 / 引擎 / 打包契约）
- `package.json`：`engines.dsh` 扩为 `>=0.2.0 <0.4.0`；`engines.node` 升级为 `^24.22.3 || >=26.13.1`（与 DSH 0.3.0 宿主一致）。
- `.github/workflows/cross-platform.yml`：`test` / `host-boot` Node 升到 `24.22.3`，`host-boot` 宿主 pin `@deepseek-ai/dsh@0.3.0-rc.1`；`.github/workflows/upstream-watch.yml` Node 同步 `24.22.3`。
- 兼容工具：`scripts/compat/lib/tar.mjs` 新增 `parseTarGzArchive()` 返回解压 buffer 与条目偏移，`parseTarGz()` 复用之；`freeze-baseline.mjs` / `check-upstream.mjs` 改为对解压后 buffer 切片计算逐文件 sha256，修复旧基线签名语义错误。

### C 类别（数据格式 / 事件 schema）
- `src/core/session-rewrite.js`：cwd 改写同时支持 `working-directory/change` 与 0.3.0 的 `workspace-root/change`；后者若含远端 `data.host` 则剥离，且 cwd 未变也记为已改写；`repairSessionFileReferences` 修复两种事件并保留 `host`。
- `src/core/import-pack.js`：跨平台或源 cwd ≠ 目标 cwd（任意重定位）时触发会话工作目录改写；同平台同目录保持字节不变。
- `src/host/commands.js`：导出 fork 链向上仅当当前会话 `origin !== 'rewind'` 时连带 `parentSession`（避免已归档旧父会话复活，显式勾选仍可导出）；向下连带 `subagent` 与 `side`；`rebuild.js` 通过 `sessionPersistence.stat()` 保留源 `isSeeded` / `delegationDepth` / `origin` / `agentPreset`，`parentSession` 默认继承源 header。
- 标题兜底：`src/host/catalog.js` 识别 0.3.0 的 `session/title` 事件并保留 `session/rename` 兼容。
- SQLite 边界（ADR-0024）：新增 `src/core/sqlite-routing.js`（扫描 `sessions/.segments/*.json`）；Host/CLI 导出对 SQLite 托管会话全量报错、混选显式跳过（`--strict` 中止），`listCatalog` 返回 `nonExportableIds`；导入 `skip` 不写孤儿文件、`overwrite` 在写盘前拒绝并提示改用跳过；全新会话仍写 JSONL 交由目标 DSH 懒迁移；`inspectPack` 冲突类型 `sqlite-storage`、`overwriteSupported:false`。
- `src/cli/index.js`：`export`/`import`/`repair` 接入上述 SQLite 边界与提示；工作区路径比较在 Windows 下按小写匹配，避免重复登记路径（既有缺陷修复）。

### D 类别（Client UI）
- `src/client/client.js`：`STAGE_LABELS` 与 `taskProgressView()` 移到 factory 作用域，修复任务进度渲染的 `ReferenceError: Cannot access 'STAGE_LABELS' before initialization`；导出树根据 `nonExportableIds` 置灰/禁用 SQLite 会话并标注；导入冲突展示「不可覆盖（SQLite 存储）」；`_test` 暴露选择与进度视图辅助。
- 样式隔离下 `--dsw-alias-*` 变量、三个插槽与 `dsh.client.inject` 在实测中仍有效（CDP 证据见下）。

## 修改文件清单
- 兼容工具/基线：`scripts/compat/lib/tar.mjs`、`scripts/compat/freeze-baseline.mjs`、`scripts/compat/check-upstream.mjs`、`tests/compat/tar.test.mjs`、`docs/compat/baseline/0.3.0-rc.1.json`（新增）。
- Host/核心/CLI/客户端：`src/host/catalog.js`、`src/host/commands.js`、`src/host/rebuild.js`、`src/core/session-rewrite.js`、`src/core/import-pack.js`、`src/core/sqlite-routing.js`（新增）、`src/core/index.js`、`src/cli/index.js`、`src/client/client.js`。
- 测试：`tests/unit/catalog.test.mjs`、`tests/unit/commands.test.mjs`、`tests/unit/import-pack.test.mjs`、`tests/unit/rebuild.test.mjs`、`tests/unit/session-rewrite.test.mjs`、`tests/e2e/cli.test.mjs`、`tests/e2e/client-render.test.mjs`。
- 声明/CI/文档：`package.json`、`.github/workflows/cross-platform.yml`、`.github/workflows/upstream-watch.yml`、`README.md`、`AGENTS.md`、`docs/DECISIONS.md`、`docs/SPEC.md`、`docs/DESIGN.md`、`docs/RELEASE.md`、`docs/INDEX.md`、`docs/UPSTREAM-COMPAT.md`、`docs/TEST-CASES.md`、`docs/DEVLOG.md`、`docs/compat/reports/detect-0.3.0-rc.1.md`、本文件。

## 回归证据（R1–R6）
- **R1 单元 / E2E 全量**：宿主 Node `24.22.3` 执行 `node --test --experimental-test-isolation=none "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs" "tests/compat/**/*.test.mjs"` → **329 tests / 319 pass / 0 fail / 10 skipped**（Windows 上 POSIX 权限用例按预期跳过）。
- **R2 兼容脚本自测 + 网络**：`DSH_COMPAT_NETWORK=1 node --test --experimental-test-isolation=none "tests/compat/**/*.test.mjs"` → **25/25 pass**；`check-upstream --baseline docs/compat/baseline/0.3.0-rc.1.json --target 0.3.0-rc.1` → exit 0，`changed:false`；`npm run check` → 通过（0 漂移、0 死链）。
- **R3 CLI 导入导出 E2E**：`tests/e2e/cli.test.mjs` 新增并全部通过（SQLite 导出报错/跳过/strict、repair 跳过、import skip 不写孤儿、`--overwrite` 拒绝、新会话写入、大小写不同路径复用工作区）；`tests/unit/import-pack.test.mjs`、`tests/unit/commands.test.mjs` 覆盖同一边界。
- **R4 真实宿主自检（D4，一次性 DSH_HOME `%TEMP%\dsh-nRqt0C\dsh-compat-b71df6ad`，带 `.dsh-e2e-marker`，未触碰真实 `~/.dsh`）**：日志含 `[dsh-pack-and-go] command registered: mover`、`exec route registered: /api/mover/exec`、`apply() reached`，无 `pending (waiting for service)`、无 engines 拒绝、无 `*FAILED`。带合法会话 fixture 后实测：`LIST count=1`（`SESSION-ROW formatStatus=current`）、`REBUILD` 成功（`events=9`）、`EXPORT` 生成 1591 bytes 包、`IMPORT sessions=1 skipped=0 warnings=[]`、`CMD-EXEC kind=success`、`FOLLOW-OK frames=1`。
- **R5 CDP 无头冒烟（一次性 profile，Edge headless，`%TEMP%\dsh-nRqt0C\cdp-full-result.json` 与 `cdp-full-shots/`）**：预览版说明与登录引导关闭成功；侧栏「迁移对话或工作区」按钮存在；浮层 `position:fixed; z-index:1200`；`--dsw-alias-*` 10 个 token 在 `document.body` 均可解析；反馈链接为 `https://github.com/VermilionPasvikin/dsh-pack-and-go/issues` 且 `target=_blank rel=noopener noreferrer`；导出显示「打包完成」（3862 bytes）；导入预览列出 3 对话 / 3 冲突并成功执行（跳过 3 个已存在）；`console events=[]`，无 `MOVER ERROR`（修复前同一流程曾复现 `STAGE_LABELS` TDZ）。
- **R6 收尾**：`npm pack --dry-run` → `dsh-pack-and-go-0.3.2.tgz`，43 files（新 `src/core/sqlite-routing.js` 已打包，无多余产物）；`git diff --check` 干净。

## 未决风险与未验证项
- GitHub Actions 三平台 + Ubuntu 真实宿主 `host-boot` 未在本地触发（按纪律未 push，需推送后观察）；本机 Windows 实测与单测已通过。
- SQLite 边界通过 `sessions/.segments/*.json` 夹具与 `list()` 无 `location.path` 的服务模拟测试；未在本机启用真实 SQLite 会话存储后端做端到端导入导出验证。
- `origin='side'/'rewind'` 通过单测覆盖导出 fork 链与 `rebuild` header 保真；未用真实 0.3.0 生成的 side/rewind 会话样本在真实宿主上复跑。
- CDP 仅在一次性 profile + Windows Edge headless 验证，未覆盖 Electron 桌面端视觉与完整拖拽交互；Linux/macOS 平台视觉未重验。
- 上游已出现更新的 `dist-tags`（检查时 latest/next 为 `0.3.0-rc.2`），本记录仅冻结并验证用户指定的 `0.3.0-rc.1`；后续可另行巡检。
