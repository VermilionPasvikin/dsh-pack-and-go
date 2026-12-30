# dsh-pack-and-go

> **打包就走。** 把 DSH 的「对话 + 工作区」装进一个 `.dshpack` 文件，换台电脑（或换个平台）继续用。

[![MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./package.json)
[![tests](https://img.shields.io/badge/tests-passing-brightgreen.svg)](./tests)
[![spec](https://img.shields.io/badge/spec-v2.2-informational.svg)](./docs/SPEC.md)

---

## ✨ 它能做什么

| 能力 | 说明 |
|---|---|
| 💬 **对话迁移** | 把对话（含历史消息、附件引用）完整带到另一个 DSH |
| 📁 **工作区迁移** | 项目文件、目录结构一起带走；空文件夹也保留骨架 |
| 🎯 **只导工作区** | 不带任何对话，只搬项目（适合代码库/素材库） |
| 🔁 **覆盖即回滚** | 重新导入旧包 = 把对话恢复到导出时的状态 |
| 🧩 **fork 链** | 分支/子代理对话默认连带导出 |
| 📎 **附件** | 图片、文档等按内容寻址打包与恢复 |
| 🔗 **符号链接** | 文件链接自动解引用（目标必须仍在工作区内）；目录/损坏/越界链接跳过并报告 |
| 🔐 **权限保真** | POSIX 目标按包内文件/目录 mode 恢复（剥离 setuid/setgid；目录两阶段）；Windows 目标忽略（ADR-0016 B1+B2） |
| 🧱 **原子导入** | 先规划再写盘：会话与工作区都先写暂存目录、成功后整体改名，中途失败不留半成品 |
| 🛡 **路径安全** | 目录段逐个净化（非法字符、保留名、尾随空格点、大小写冲突、Windows 长路径），冲突改名并逐条报告 |
| 🚀 **零额外依赖** | 只用 Node 内置能力（zstd、zip、流式 IO） |

导入时如果对话已存在，你可以选择 **跳过** 或 **覆盖**；覆盖会先把旧文件备份到 `<DSH_HOME>/dsh-pack-and-go-backup/<时间戳>/`，目标目录不同时会自动执行「**迁移覆盖**」并明确提示原/新位置。同名工作区不再静默合并：本次导入内已分配的目录会顺延为 `标题 (1)`、`标题 (2)`（ADR-0019 四步判据）。

| 导出 | 导入 |
|---|---|
| ![导出面板](docs/screenshots/market-export.png) | ![导入面板](docs/screenshots/market-import.png) |

---

## 🧭 平台支持

| 平台 | 状态 |
|---|---|
| Windows 10/11 | ✅ 本地 Windows 真实 DSH `0.3.0-rc.4` 宿主全链路探针 + 三道完备性防线通过（2026-12-22）；云端双平台 CI 历史全绿为 `0.3.0-rc.1`（run `49310527234`，待 push 后复验 `0.4.0-rc.1`） |
| macOS | ✅ **本地 macOS 真实 DSH `0.4.0-rc.1` 宿主全链路探针（多目录 + `environment/change`）+ Headless Chrome CDP UI 冒烟 + 三道完备性防线通过（2026-12-28）** |
| Linux（含服务器） | ✅ CI 全量通过 + 真实 DSH `0.3.0-rc.1` 宿主双向交叉导入 `host-boot`（2026-12-14 云端 run `49310527234` 全绿；待 push 后复验 `0.4.0-rc.1`） |
| WSL / Termux | 🧪 按 Node 运行环境支持（未单独验证） |

要求：**Node.js `^24.22.3 || >=26.13.1`**、装有 DSH 的任意 profile。

---

## 🚀 快速开始

### 安装

**一条命令（GitHub，无需等 npm 发布）**

```bash
dsh plugin --profile desktop add github:VermilionPasvikin/dsh-pack-and-go
# Web / 其他 profile 把 desktop 换成对应 profile 名
```

重启 DSH 后，侧边栏出现「**迁移对话或工作区**」入口。

**npm（已发布 0.5.0）**

```bash
dsh plugin --profile desktop add dsh-pack-and-go
```

**插件市场（dsh-market）**

1. 安装 dsh-market 插件：`dsh plugin --profile web add dshmarket`，重启 DSH；
2. 打开「插件 → 插件市场」，搜索 **Pack and Go** / **对话与工作区迁移**，点「安装」。

> 市场已收录（2026-11-14 合入 awesome-dsh-plugin）；也可以在 DSH「发现」的索引源里添加 dsh-market 目录。

**本地开发 / 内测**

```bash
dsh plugin --profile <profile> add /path/to/dsh-pack-and-go
dsh plugin --profile <profile> add ./dsh-pack-and-go-0.5.0.tgz
```

也可以在 DSH 插件管理页添加本地路径，或直接输入 npm / GitHub 坐标。安装后侧边栏出现「**迁移对话或工作区**」入口。

> 兼容性：DSH `>=0.2.0 <0.5.0`（当前 `0.4.0-rc.1` 已被本地 macOS 真实宿主全链路探针、Headless Chrome CDP 与三道完备性防线验证，2026-12-28 检出报告见 [`docs/compat/reports/detect-0.4.0-rc.1.md`](docs/compat/reports/detect-0.4.0-rc.1.md)，修复记录见 [`docs/compat/reports/fix-0.4.0-rc.1.md`](docs/compat/reports/fix-0.4.0-rc.1.md)，冻结基线见 [`docs/compat/baseline/0.4.0-rc.1.json`](docs/compat/baseline/0.4.0-rc.1.json)；历史 `0.3.0-rc.4` / `0.3.0-rc.1` 报告保留）；Node.js `^24.22.3 || >=26.13.1`。
>
> 0.5.0 行为变更（ADR-0027 / SPEC v2.2）：适配 DSH `0.4.0-rc.1`（`engines.dsh >=0.2.0 <0.5.0`），支持工作区 v3 多本地目录（附加目录默认勾选导出、`extraDirectories` 可选字段）、`environment/change`（`#66`）导入重绑、过滤 `~deleting-` 残留目录、Web UI 高级选项默认勾选全量打包与附加目录，并修复 POSIX 符号链接（macOS `/tmp` → `/private/tmp`）工作区重复打包缺陷。
>
> 0.4.0 行为变更（ADR-0024）：适配 DSH 0.3.0-rc.1（`engines.dsh >=0.2.0 <0.4.0`），Node 要求提升至 `^24.22.3 || >=26.13.1`；双事件改写 `working-directory/change` / `workspace-root/change` 并剥离远端 `data.host`；`origin=side` 随父导出、`rewind` 不自动连带旧父；SQLite 托管会话置灰/拒绝导出与覆盖；并修复 tarball 哈希、会话标题 `session/title`、工作区路径大小写、进度条 TDZ 与宿主自检探针。
>
> 0.3.2 行为变更（ADR-0022 / ADR-0023）：预览的目标路径与冲突与真实导入一致；`manifest.source.machineName` 默认写入（`--no-machine-name` 关闭）；诊断日志默认关闭（`DSH_PACK_AND_GO_DEBUG=1` 开启）；尺寸估算显示「正在估算」；会话标题只读文件头部（不再整文件解压）。
>
> 0.3.0 行为变更（ADR-0019 / ADR-0020）：同名工作区不再静默合并；导入前完成全部预检（未知覆盖提前报错）；工作区文件覆盖前备份；目录段路径净化与大小写冲突改名；Windows 超过 240 字符的路径跳过并报告。

### 使用（Web UI）

1. 打开侧边栏 →「迁移对话或工作区」；
2. **导出**：选择「对话 + 工作区」或「仅工作区」→ 填保存位置 → 开始打包；
3. **导入**：选包 → 填目标目录（默认 `~/dsh-pack-and-go-import`，可改）→ 选冲突策略 → 开始导入。

### 使用（CLI，无 GUI 环境）

```bash
# 导出对话（默认不含工作区文件；可选 --sessions id1,id2、--no-machine-name）
dsh-pack-and-go export --home /path/to/.dsh --out /tmp/pack.dshpack

# 仅导出工作区（可多次 --workspace）
dsh-pack-and-go export --home /path/to/.dsh --out /tmp/ws.dshpack \
  --workspace /path/to/workspace-a --workspace /path/to/workspace-b

# --strict：任一工作区无法读取就中止（默认是「跳过并在结果里列出」）
dsh-pack-and-go export --home /path/to/.dsh --out /tmp/ws.dshpack \
  --workspace /path/to/workspace-a --strict

# 导入（--target 必填；--overwrite 覆盖已存在对话）
dsh-pack-and-go import --home /path/to/.dsh --pack /tmp/pack.dshpack \
  --target /path/to/import-dir [--overwrite]

# 修复已导入会话中失效的绝对路径与权限预设（可选 --session <id>、--dry-run）
dsh-pack-and-go repair --home /path/to/.dsh [--session <id>] [--dry-run]
```

> CLI 导出参数已与 Web UI 对齐：
> - `--include-files`（别名 `--files`）：把所选对话关联工作区的项目代码文件一并打包（默认只导出工作区归组元数据，不打包项目文件）；
> - `--no-attachments` / `--attachments`：关闭 / 显式开启对话附件导出（**默认开启**，全事件闭包收集）；
> - `--no-fork`：不自动连带子代理 / 分支等谱系会话（默认连带导出，`origin === 'rewind'` 的旧父不自动拉取）；
> - `--full`：扫描工作区时包含默认排除项（如 `node_modules`、`.git` 等）；`--exclude <dir1,dir2>` 可自定义跳过的相对目录；
> - `--no-compress`：以无压缩（store）方式写入包；`--no-preflight`：关闭导出前的大小写冲突 / 符号链接等预检；
> - `--no-machine-name`：不写入 `manifest.source.machineName`。
>
> 导入始终对 v4 会话执行统一的本地化重绑定（`LOCALIZE_ENV`）：剥离远端 `workspace-root/change.data.host`、把曾在 `auto` 预设下写入的 `workspace-write` / `ask` 三件套归一，并重写工作目录、工作区根与工具事件中的 `cwd`；旧格式（`sessionFormat < 4`）会话原样直写不改造。

> 命令入口在聊天框也可用：`/mover export ...`、`/mover import ...`（命令名保留 `mover`）。

---

## 🧠 工作原理

```mermaid
flowchart LR
  A[DSH · 源机器] -->|导出 export| P[.dshpack]
  P -->|导入 import| B[DSH · 目标机器]
  subgraph 插件内部
    H[Host 插件<br/>命令 + /api/mover/exec 路由] --- C[Core<br/>zip · zstd · 路径映射]
    U[Web 面板<br/>侧边栏入口] --- H
  end
```

- **Host 插件**：读取 DSH 的会话/工作区/附件服务，执行导出/导入；不依赖会话上下文，不写会话日志。
- **Web 面板**：侧边栏入口，负责选择、预览、冲突提示与结果反馈。
- **Core**：`.dshpack` 的 zip 容器、zstd 多帧会话读写、路径映射、预检、扫描、附件与工作区恢复。

几个关键设计：

- 会话日志是 **zstd 多帧**（header 帧 + 事件帧）。导入时按需改写 header 的 `cwd`、`working-directory/change` / `workspace-root/change` 状态事件（并剥离后者远端 `data.host`）、`deliverables/presented` 文件引用与 `tool.meta.cwd`，并归一化源机器的 `auto` 权限预设；历史消息正文里的路径文本不动；
- 附件按 **sha256 内容寻址**存储，打包/恢复都按引用去重；
- 导入后通过 DSH 服务登记工作区并 attach 会话；启动时自动修复「迁移后未归组/双记账」的会话；
- DSH 已打开的会话缓存在内存里，**覆盖回滚/迁移后的新位置需要重启 DSH** 才能显示——结果文本会明确提示。

---

## 📦 `.dshpack` 包结构协议

一个包就是**单个 zip 文件**（默认 deflate 压缩），导出端与导入端共享以下协议（`schemaVersion: 2`）。

```
我的包.dshpack
├─ manifest.json                     # 包清单（见下）
├─ README.txt                        # 人类可读说明
├─ sessions/                         # 对话
│  └─ <sessionId>/session.v4.jsonl.zstd
├─ workspaces/                       # 工作区文件
│  └─ <workspaceKey>/files/<相对路径>   # 目录条目以 / 结尾（保留空目录）
└─ attachments/v1/                   # 附件（内容寻址）
   ├─ objects/<sha前2>/<sha256>            # 图片对象
   ├─ file-objects/<sha前2>/<sha256>       # 文件对象
   └─ files/<sha前2>/<sha256>/<文件名>      # 文件引用
```

### `manifest.json` 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `schemaVersion` | number | 当前 `2`；过新/过旧会明确拒绝 |
| `createdAt` | string | 导出时间（ISO） |
| `source` | object | `{ platform, dshVersion, sessionFormat, dshHome?, machineName? }` |
| `mode` | string | `sessions` / `workspaces` / `sessions+workspaces` |
| `sessions[]` | object[] | `{ id, title?, cwd, messageCount, sizeBytes, path, parentSessionId?, workspaceKey? }` |
| `workspaces[]` | object[] | `{ key, title, sourcePath, sourcePlatform, fileCount, sizeBytes, root }` |
| `attachments[]` | object[] | `{ id, kind, sizeBytes, path }` |

### 导入端语义

1. **路径映射**：每个工作区落到 `<目标目录>/<工作区标题>`；同名目录按 ADR-0019 四步判据决定（已登记→复用、本次已分配→`标题 (n)`、存在+空+未登记→复用、存在+非空未登记→`标题 (n)`）；
2. **会话写入**：改写 header `cwd` 到目标位置；同 id 冲突按「跳过 / 覆盖」处理；覆盖且目标不同 → **迁移覆盖**（备份并移除旧目录，结果提示原/新工作区与会话名）；
3. **空工作区**：包内无会话的工作区也登记并还原文件；
4. **附件**：只恢复实际写入会话引用的附件；
5. **旧格式**：`sessionFormat < 4` 直接写文件，由目标 DSH 打开时自动迁移（结果提示）。

---

## 🛡️ 安全与边界

- **不删除用户数据**：覆盖前备份到 `<DSH_HOME>/dsh-pack-and-go-backup/<时间戳>/`；
- **SQLite 会话边界**：当前仅支持导出/覆盖默认 JSONL 存储的会话；实验性 SQLite 存储（`sessions/.segments/*.json`）托管的会话在列表中置灰并标注暂不支持，Host/CLI 全选报错、混选显式跳过，导入时 `skip` 不写孤儿文件、`overwrite` 写盘前拒绝；全新会话仍写 JSONL 由目标 DSH 懒迁移（ADR-0024）；
- **失败不回退**：目标目录不可写、包损坏等直接红字报错，不会静默换目录；
- **拒绝危险包**：路径穿越、绝对路径、截断/损坏 zip 在校验阶段拒绝；
- **重启提示**：已打开会话、迁移覆盖的新位置、空工作区需要重启 DSH 后显示（DSH 的内存缓存/启动索引限制）。

---

## 📚 文档

| 文档 | 内容 |
|---|---|
| [docs/SPEC.md](docs/SPEC.md) | 需求规格 v2.2 |
| [docs/DESIGN.md](docs/DESIGN.md) | 技术设计（含导入/导出行为决策树） |
| [docs/DECISIONS.md](docs/DECISIONS.md) | ADR 决策记录 |
| [docs/TEST-CASES.md](docs/TEST-CASES.md) | 黑盒用例 v2.1 + 等价公理/决策树/权限矩阵覆盖表 |
| [docs/DEVLOG.md](docs/DEVLOG.md) | 开发日志 |
| [docs/INDEX.md](docs/INDEX.md) | 当前状态与文档地图 |
| [docs/RELEASE.md](docs/RELEASE.md) | 发布流程（npm / dsh-market） |

---

## 🧪 测试

```bash
node --test "tests/unit/**/*.test.mjs" "tests/e2e/**/*.test.mjs" "tests/compat/**/*.test.mjs"
```

Linux / macOS / Windows（含 Node 24.22.3 与 Node 26）CI 覆盖全量单测、E2E、compat 与 `.tgz` 脱离源码树交付态校验，并在 Ubuntu 与 Windows 双向交叉运行真实 DSH 宿主 `host-boot` 探针。**已验证状态如实区分**：

- **本地 macOS `0.4.0-rc.1`（2026-12-28，ADR-0027 / SPEC v2.2）**：真实宿主全链路探针通过（`cross-pack-fixture` + `run-host-boot`，含多目录工作区 `ws-extra-附加库` 与 `environment/change` 重绑，`runtime-audit.json` 为 `ok:true`、`residueCount:0`、`violations:[]`、`unclassifiedFiles:[]`）；Headless Chrome CDP UI 冒烟通过（`fullMode` 与 `extraDirs` 默认勾选 `true`，导出 → 自动预览含附加目录 → 导入闭环，0 控制台错误 / 0 异常）；防线 ① `audit-context --target 0.4.0-rc.1` 差集归零（17 契约包基线见 [`docs/compat/baseline/0.4.0-rc.1.json`](docs/compat/baseline/0.4.0-rc.1.json)，报告见 [`docs/compat/reports/detect-0.4.0-rc.1.md`](docs/compat/reports/detect-0.4.0-rc.1.md) 与 [`docs/compat/reports/fix-0.4.0-rc.1.md`](docs/compat/reports/fix-0.4.0-rc.1.md)）。
- **云端双平台 CI 历史全绿记录（`0.3.0-rc.1`，2026-12-14，run `49310527234`）**：Ubuntu 与 Windows 双向交叉 `host-boot` 通过；**待 push 后复验 `0.4.0-rc.1`**（本轮按纪律未推送，新版 `cross-platform.yml` 与 `upstream-watch.yml` 尚未在 GitHub Actions 实际触发）。

另有 CDP 无头浏览器用例覆盖真实 UI 路径（导出/导入/冲突/迁移提示/仅工作区）。

---

## 🗺️ 状态与限制

- 版本 `0.5.0`（SPEC v2.2）；发布渠道：npm（`0.4.1` 已发布，`0.5.0` 发布材料就绪，`dsh plugin add dsh-pack-and-go`）/ GitHub（可用）→ dsh-market（已收录）；发布步骤见 [docs/RELEASE.md](docs/RELEASE.md)；
- Web UI 长任务支持阶段进度条与尽力而为的取消（任务注册表 + 500 ms 轮询，ADR-0021）；CLI 维持同步执行；
- 三平台自动化 CI（Windows / macOS / Linux + Ubuntu 真实宿主 boot）已作为发布闸门就绪；
- 已打开会话的回滚/迁移位置显示需要重启 DSH（DSH 未提供会话 reload API）。

---

## 📄 许可

MIT
