# 发布手册（0.5.0）

> 目标：用户一条命令安装（GitHub / npm），并在 [dsh-market](https://github.com/dsh-market/dsh-market) 里一键安装。

## 0.1 本次发布（0.5.0）要点

- 主题：**DSH 0.4.0-rc.1 适配：工作区 v3 多目录、`environment/change` 本地化与默认全量打包**（ADR-0027 / SPEC v2.2）。
  - DSH 0.4.0 适配：支持工作区 v3 存储域（`tables.workspaces` + `tables.environments`）与多本地目录，主目录始终完整迁移，附加目录默认勾选导出（`extraDirectories` 可选字段，`.dshpack` 维持 `schemaVersion: 2`）；`environment/change`（`#66`）归入 `LOCALIZE_ENV`（`L-5`）并在导入时重绑目标 `defaultEnvironmentId`；过滤 JSONL 删除残留 `~deleting-` 目录。
  - 引擎声明：`engines.dsh >=0.2.0 <0.5.0`、`engines.node ^24.22.3 || >=26.13.1`（满足 DSH `0.4.0-rc.1` 启动期 `dsh-app-boot` 预检）。
  - 体验与修复：Web UI 高级选项「全量打包」与「导出工作区附加目录」默认勾选 `true`（底层 `scan.js` 默认排除规则不变）；修复 POSIX 符号链接工作区（macOS `/tmp` → `/private/tmp`）导出重复 `ws-2` 的缺陷；增强 macOS 桌面端 CLI 探测与 v3 运行时审计防线。
  - 规格与防线：SPEC 升版至 `v2.2`（14 域 / 9 Header / 66 事件 / 3 origin），`audit-context --target 0.4.0-rc.1` 差集归零；冻结 17 契约包基线 `docs/compat/baseline/0.4.0-rc.1.json`。
  - 差异清单：`docs/DEVLOG.md` 204–208；验收：`npm run check`、离线全量 433 项 / 430 通过 / 0 失败 / 3 跳过、联网 compat 53/53、真机 macOS DSH `0.4.0-rc.1` `host-boot` 与 Headless Chrome CDP 通过、云端 CI 已通过（用户确认）。

### 历史发布摘要

- 0.4.1 / 0.4.0（已发布 npm）：主题：**DSH 0.3.0-rc.1 适配与 SQLite 存储边界**（ADR-0024）。
  - DSH 0.3.0：`working-directory/change` 与 `workspace-root/change` 双事件改写、剥离远端 `data.host`；`origin='side'/'rewind'` 谱系导出与重建保真。
  - 引擎声明：`engines.dsh >=0.2.0 <0.4.0`、`engines.node ^24.22.3 || >=26.13.1`。
  - SQLite 边界：实验性 SQLite 托管会话（`sessions/.segments/*.json`）在 UI/CLI/Host 显式标注并拒绝导出与覆盖；全新会话仍写 JSONL 由目标 DSH 懒迁移。
  - 缺陷修复：compat tarball 解压切片哈希、会话标题 `session/title`、CLI/宿主工作区路径大小写折叠、客户端进度条 `STAGE_LABELS` TDZ、宿主自检探针互斥与工作区归组；`0.4.1` 另含命令通道附件默认与负向标志、`workspace.json` 迁移覆盖解绑及 `targetRoot` 透传修复（DEVLOG 203）。
  - 差异清单：`docs/DEVLOG.md` 179–203。

- 0.3.2（已发布 2026-11-27）：主题：**预览与界面清理**（代码审查 P2-7 / P2-9 / P2-10 / P2-11 / P2-12，ADR-0022 / ADR-0023）。
  预览目标路径与冲突与真实导入同源（`planImportTargets`）、来源机器名（`machineName`，可
  `--no-machine-name` 关闭）、附件对象冲突检测、覆盖二次确认；会话标题只读文件头部帧（不再整文件
  解压）；尺寸估算增加「正在估算」状态与依赖补全；诊断输出与 `mover-debug.log` 由
  `DSH_PACK_AND_GO_DEBUG=1` 门控、启动修复轮询降频；删除零引用实现并统一 Host/CLI 标题规则。
  兼容性（0.3.2 已发布包）：DSH `>=0.2.0 <0.3.0`、Node `>=22.15`；包格式仍为 v2（`schemaVersion: 2`，`manifest.source.machineName` 为可选字段，
  旧包与新包互通）。
- 0.3.1 / 0.3.0（未单独发布，随 0.3.2 发布）：长任务真实进度与取消（ADR-0021 / P2-6）；
  **可信导入**（ADR-0019/ADR-0020）：同名工作区不再静默合并、导入先规划再写盘、目录段路径净化与大小写冲突改名、
  导出扫描失败可见、`listZip` 只读中央目录/4 GiB 总量上限、导出预检默认执行、符号链接越界跳过、exec 请求体 32 MiB 上限。
- 差异清单：`docs/DEVLOG.md` 163–167（0.3.2：预览、标题性能、界面清理）；0.3.1 见 160–162；验收：全量测试 281 项 / 272 通过 / 0 失败 / 9 跳过。

## 0. 前置条件

- Node.js `^24.22.3 || >=26.13.1`；DSH `>=0.2.0 <0.5.0`（当前验证：DSH `0.4.0-rc.1`，本地 macOS 真实宿主全链路探针 + Headless Chrome CDP + 三道完备性防线通过，云端 CI 已通过；检出报告 `docs/compat/reports/detect-0.4.0-rc.1.md`、修复记录 `docs/compat/reports/fix-0.4.0-rc.1.md`，17 契约包基线 `docs/compat/baseline/0.4.0-rc.1.json`；历史 `0.3.0-rc.4` 基线与报告保留）
- npm 已登录且能发布 `dsh-pack-and-go`：`npm whoami`
- GitHub 已登录（后续更新 dsh-market 条目用）：`gh auth status`
- 版本号在 `package.json`：`0.5.0`；`engines.dsh` 已声明

## 1. 本地校验

```bash
npm run check
node --test "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs" "tests/compat/**/*.test.mjs"
npm pack --dry-run          # 确认 files 列表：README / screenshots / src / manifest
```

`npm pack` 产物只用于本地验证，`*.tgz` 已在 `.gitignore` 中。

## 2. 发布 npm

```bash
npm publish --access public
npm view dsh-pack-and-go version repository
```

- `repository` 必须指回 GitHub 仓库，dsh-market 才会把 npm 包和收录条目关联起来（下载量统计依赖它）。
- 失败回滚：72 小时内可 `npm unpublish dsh-pack-and-go@0.5.0 --force`；超过则用 `npm deprecate dsh-pack-and-go@0.5.0 "..."`。
- npm 可能先创建 `0.0.0-stage` 占位版本（staged publishing），正式版本通常在半分钟内上线；若 `npm view` 仍只看到占位，稍等重查，**不要重复 publish**（会报 `cannot publish over the previously published versions`）。

## 3. 一条命令安装验证

用一次性 `DSH_HOME`，不要动真实 `~/.dsh`：

```bash
TMP=$(mktemp -d /tmp/dsh-pack-and-go-release-XXXXXX)

# GitHub 渠道（无需 npm）
DSH_HOME=$TMP dsh plugin --profile verify add github:VermilionPasvikin/dsh-pack-and-go
DSH_HOME=$TMP dsh --profile verify --dump-config | grep -q dsh-pack-and-go && echo OK-github

# npm 渠道（发布后）
DSH_HOME=$TMP dsh plugin --profile verify-npm add dsh-pack-and-go
DSH_HOME=$TMP dsh --profile verify-npm --dump-config | grep -q dsh-pack-and-go && echo OK-npm

# 启动 Web，确认侧边栏出现「迁移对话或工作区」
DSH_HOME=$TMP dsh --profile verify --no-open --port 0 --host 127.0.0.1
```

2026-11-12 本机实测：GitHub 渠道安装 3.6s，日志出现
`[dsh-pack-and-go] command registered: mover` 与 `exec route registered: /api/mover/exec`；
浏览器（CDP）确认侧边栏按钮存在。

## 4. 打 tag 与推送

```bash
git tag -a v0.5.0 -m "dsh-pack-and-go 0.5.0"
git push origin main
git push origin v0.5.0
```

## 5. dsh-market 收录（已完成 2026-11-14）

> 状态：已合入 awesome-dsh-plugin（PR #14727，commit `4afb06f5`，2026-11-14）；条目文件
> `data/plugins/VermilionPasvikin__dsh-pack-and-go.yml` 已在对方主分支，dsh-market 目录
> （`dsh-plugin-catalog`）已包含 `dsh-pack-and-go`。以下流程保留，供后续更新条目内容时参考。

dsh-market 的目录数据来自 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)：
在对方的 fork 里新增 **一个文件**，然后提 PR。本仓库已备好内容：
`docs/market/awesome-dsh-plugin.yml`。

```bash
# 在 awesome-dsh-plugin 的 fork 中
cp docs/market/awesome-dsh-plugin.yml \
   data/plugins/VermilionPasvikin__dsh-pack-and-go.yml
git checkout -b add-dsh-pack-and-go
git add data/plugins/VermilionPasvikin__dsh-pack-and-go.yml
git commit -m "Add dsh-pack-and-go"
git push
gh pr create --title "Add dsh-pack-and-go" --body-file pr-body.md
```

收录要求自查：

- [x] `package.json` 声明 `dsh.bundle.patch`（不是只有 `dsh.client`）
- [x] 仓库真实可运行（含单元/E2E/CDP 证据）
- [x] 仓库创建满 1 天
- [x] 说明使用引号包裹（含 `.dshpack` 等符号，避免 YAML 解析问题）
- [x] category 取 `session`（对话与工作区迁移）
- [x] icon 为 GitHub 托管的位图：`docs/icon-180.png`
- [x] `screenshots.json` + `docs/screenshots/*.png`（1–8 张，详情页展示）

目录会随 awesome-dsh-plugin 重建并进入 dsh-market；npm 下载量按 `repository` 自动关联。用户也可以先用 GitHub 渠道安装。

## 6. 发布后验收

```bash
# 在装好 dshmarket 的 DSH 里（一次性 home）
dsh plugin --profile web add dshmarket
# 重启，插件市场搜索 "Pack and Go"，安装，确认侧边栏入口

# 或直接验证目录索引里的条目
curl -fsSL https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json | grep -o '"dsh-pack-and-go"' | head
```

## 7. 已知注意

- 桌面 App 的 `desktop` profile 由 Electron 管理；CLI 安装后需要重启 DSH，且不要同时让 App 与 CLI 写同一 profile。
- 市场安装与 CLI 安装走同一个 `pluginManager.installBundle`，兼容性只认 `engines.dsh`（范围 `>=0.2.0 <0.5.0`）与 `engines.node`（`^24.22.3 || >=26.13.1`）。
- 仅当仓库没有 npm 包或源码不可直接安装时，才需要在收录 YAML 里加 `tarball`；本项目不需要。
