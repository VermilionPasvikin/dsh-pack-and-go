# 项目分解与任务清单（WBS）

> **唯一任务来源。** 需求见 [SPEC.md](SPEC.md)，模块见 [DESIGN.md](DESIGN.md)，决策见 [DECISIONS.md](DECISIONS.md)。
> 任务状态与流转规则见 §0；每完成一个任务，按 [../AGENTS.md](../AGENTS.md) §7 接续下一个。

## 0. 任务流转规则

- 状态标记：`✅ 已完成` / `🟨 进行中` / `⬜ 未开始` / `➖ 暂缓` / `⛔ 阻塞（需 ADR）`。
- **前置写法**：任务 ID（`T1.2`）、里程碑 ID（`M1`，表示该里程碑**全部**任务 ✅）、逗号列表（`T5.2, T5.3`）；范围仅用于里程碑（`M1–M3`）。
- 取任务顺序：按里程碑编号、任务编号**升序**扫描；跳过 `✅/➖/⛔`；只取“所有前置均为 ✅”的**第一个** `⬜`。
- 完成一个任务必须同时做三件事：① 本表状态改 `✅` 并填完成日期；② `DEVLOG.md` 追加一条（编号递增）；③ 一次 commit（信息末尾带 `(devlog NNN)`）。
- 当前里程碑全部 `✅` 时，先执行该里程碑的 **DoD 验收**（§1 表），通过后才进入下一里程碑。
- 任务需要变更范围/顺序时：先写 ADR，再改本表；不改写历史条目。
- 没有可执行任务时：报告阻塞原因并停止，**不自行扩大范围**。

## 1. 里程碑总览

| # | 里程碑 | 目标 | 依赖 | DoD（完成定义） | 状态 |
|---|---|---|---|---|---|
| M0 | 工程基础设施 | 仓库、文档体系、任务分解 | — | 5+ 次提交、文档互链、工作树干净 | ✅ |
| M1 | 核心库（纯 Node） | 包格式、zstd 帧编辑、预检、路径计算，全部可单测 | M0 | `node --test "tests/unit/**/*.test.mjs"` 全绿；无 UI/DSH 依赖 | ✅ |
| M2 | Host 服务与 DSH 对接 | 读取数据、导出/导入编排、进度流、写回与登记 | M1 | 一次性 `DSH_HOME` 中可完成真实导出/导入 | ✅ |
| M3 | Web UI | 入口、选择树、导出/导入流程、进度、错误态 | M1, M2 | 页面可用；全流程手工走通 | ✅（代码完成，渲染验证移交 M4/T4.3） |
| M4 | 插件打包与安装验证 | bundle 元数据、安装、激活 | M1–M3 | `plugin_manager` 安装成功且页面可见 | ✅（安装/加载通过；macOS CDP 渲染验证 2026-11-12） |
| M5 | 跨平台 E2E 与验收 | 规则测试、性能、安全、SPEC §11 走查 | M1–M4 | SPEC §11 每条有证据 | ✅（§11-1/2/8 用户确认；#10 随 T9.1 完成；#3 取消不做） |
| M6 | CLI 入口（阶段待定） | 复用 core 的 export/import 命令 | M1、ADR-0004 更新 | 服务器环境可完成导出 | ✅（ADR-0009） |
| M7 | 发布准备 | 使用说明、版本、安装/卸载、最终报告 | M1–M5 | 可从零安装并使用 | ✅（文档/元数据完成；渲染验收未做） |
| M8 | 导出「仅工作区」（ADR-0015） | 管线 + 导出页模式 + 文档升版 | M1、M2 | 空文件夹工作区可导出并在导入端登记 | ✅ 2026-11-11 |
| M9 | 技术债（2026-11-11 用户决定） | 符号链接/权限位、跨平台 cwd 改写、repair 等 | — | 见任务行 | ✅（T9.2 用户决定不做） |
| M10 | 宿主跨版本维护闭环（ADR-0018） | DSH 更新时检出-修复-回归的流程、脚本、基线与首个正式检出 | M0–M9 | 检出报告 + 回归证据；基线随验证版本升级 | ✅ |
| M11 | 代码审查修复：可信导入（0.3.0） | 导入原子性与目标判定四步判据、路径安全闭环、解析与内存上限、语义修正（ADR-0019/ADR-0020） | M0–M10 | 全量测试绿 + CLI E2E；0.3.0 发布准备就绪 | ✅ |
| M12 | 代码审查修复：真实进度与取消（0.3.1） | 任务注册表、exec task.*、命令层进度与取消、客户端进度条与取消 | M11 | 长任务可进度可取消；单测与手测证据；全量绿 | ✅ |
| M13 | 代码审查修复：预览与界面清理（0.3.2） | machineName、预览真实落点与附件冲突、标题读取性能、尺寸估算、调试残留清理、死代码（ADR-0022） | M11 | P2-7/P2-9/P2-10/P2-11/P2-12 全部有证据；全量绿 | ✅ |
| M14 | 跨平台验证与 0.3.2 发布闸门 | GitHub Actions：ubuntu/macos/windows 纯 Node 测试 + ubuntu 真实宿主 boot | M13 | 三平台绿 + boot 探针通过后才发布 npm | ✅ |

## 2. 任务清单

### M0 工程基础设施（已完成）

| ID | 任务 | 前置 | 验收 | 状态 |
|---|---|---|---|---|
| T0.1 | 初始化 git 仓库、`.gitignore`、`.gitattributes`、README | — | `git log` 有提交，工作树干净 | ✅ 2026-11-10 |
| T0.2 | 建立文档体系（SPEC/DESIGN/DECISIONS/DEVLOG/INDEX） | T0.1 | 文档互链全部可达 | ✅ 2026-11-10 |
| T0.3 | 编写项目分解（本文件）并在 AGENTS 接入接续规则 | T0.2 | `TASKS.md` 可被 AGENTS §7 解析 | ✅ 2026-11-10 |

### M1 核心库（纯 Node，无 Cordis 依赖）

| ID | 任务（做什么） | 前置 | 验收（怎么算完成） | 状态 |
|---|---|---|---|---|
| T1.1 | 建立 `src/core/` 与 `tests/unit/`，根 `package.json` 设 `"type": "module"`；每个模块先给空导出骨架 | — | `node --check` 对每个文件通过；`node --test "tests/unit/**/*.test.mjs"` 可运行 | ✅ 2026-11-10 |
| T1.2 | 定义包格式 v2 的 JS 类型与常量（`manifest`、`session`、`attachment`、`workspace`、`mapping`、`schemaVersion`） | T1.1 | 示例 JSON 通过 `validateManifest()` 单测（合法 + 缺字段 + 版本过高） | ✅ 2026-11-10 |
| T1.3 | 实现 `manifest` 读写与版本校验（SPEC §8 字段） | T1.2 | 单测：合法 manifest 往返一致；未知字段保留；版本过高抛明确错误 | ✅ 2026-11-10 |
| T1.4 | **技术验证**：Node 内置 zstd 对多帧会话文件的解码行为；确定帧扫描方案并写 ADR | T1.1 | 脚本对真实 `session.v4.jsonl.zstd` 解出全部事件；ADR-0007 记录方案与限制 | ✅ 2026-11-10 |
| T1.5 | 实现 zstd 帧扫描 `scanFrames(buffer)`：返回每帧起止偏移 | T1.4 | 单测：header 帧、事件帧、尾帧、截断帧、损坏帧各一例 | ✅ 2026-11-10 |
| T1.6 | 实现 `rewriteSessionCwd(file, newCwd)`：解首帧、改 cwd、重压缩、拼接其余帧原字节 | T1.4, T1.5 | 单测：行数不变、header cwd 正确、其余帧字节完全一致 | ✅ 2026-11-10 |
| T1.7 | 复刻路径规则 `projectKey(cwd)` / `encodeSegment(id)`（对照源码规则） | T1.1 | 单测用例：Windows/POSIX/中文/`..`/超长/空 → 与源码算法一致 | ✅ 2026-11-10 |
| T1.8 | 实现平台预检 `preflightWorkspace(dir, targetPlatform)`：非法文件名、保留名、大小写冲突、路径长度、符号链接、权限位 | T1.7 | 单测覆盖 6 类风险，返回可序列化报告 | ✅ 2026-11-10 |
| T1.9 | 实现工作区扫描与排除规则（流式统计，不读内容） | T1.8 | 单测：排除目录被跳过、大小统计正确；1 万文件扫描 < 2s | ✅ 2026-11-10 |
| T1.10 | 实现 zip 容器写入器（不新增依赖，store + deflate） | T1.1 | 生成的 `.dshpack` 可被 Windows `tar -tf` 或 7-Zip 列出文件 | ✅ 2026-11-10（返工：sink 修复 + 失败清理） |
| T1.11 | 实现 zip 容器读取器与安全校验（路径穿越、绝对路径、截断、校验和） | T1.10 | 单测：正常包、截断包、`../` 条目、校验和不符 | ✅ 2026-11-10 |
| T1.12 | 实现路径映射 `buildPathMap(sourcePlatform, targetRoot, workspaces)` | T1.7 | 单测：多工作区映射、Windows→POSIX、POSIX→Windows | ✅ 2026-11-10 |
| T1.13 | 实现导出计划 `planExport(selection)`：仅对话 / 仅工作区 / 对话+工作区 → 文件清单+预估大小 | T1.2, T1.9 | 单测：三种组合的计划条数与大小符合预期 | ✅ 2026-11-10 |
| T1.14 | 实现导入计划 `planImport(manifest, targetRoot)`：目标路径、冲突、需转换项 | T1.3, T1.12 | 单测：冲突检测、转换项清单、默认冲突策略 | ✅ 2026-11-10 |
| T1.15 | 核心模块统一错误码（`E_PACK_*`、`E_SESSION_*`、`E_PREFLIGHT_*`）与中文消息表 | T1.13, T1.14 | 单测：每个错误码都有稳定消息；无裸 `throw new Error('...')` | ✅ 2026-11-10 |

### M2 Host 服务与 DSH 对接

| ID | 任务（做什么） | 前置 | 验收（怎么算完成） | 状态 |
|---|---|---|---|---|
| T2.1 | 根 `package.json` 声明 bundle（`dsh.bundle.patch`）与 `cordis.patch.yml`；`src/host/index.js` 导出 `apply` 骨架 | M1 | `node --check` 通过；一次性 `DSH_HOME` 中 profile 可加载插件行 | ✅ 2026-11-10 |
| T2.2 | 用 `cordis_inspect_query` 确认 `sessionPersistence.list/stat`、`workspaceRegistry.list/create`、附件服务的实际签名并记录到 DESIGN §4 | T2.1 | DESIGN §4 更新为已核实签名；无猜测接口 | ✅ 2026-11-10 |
| T2.3 | 定义进度协议（帧字段：`taskId/stage/done/total/bytesDone/bytesTotal/message/error`） | T2.1 | 单测：帧序列化/反序列化；DESIGN 增补协议章节 | ✅ 2026-11-10 |
| T2.4 | 实现 Host 侧“列工作区 + 列会话 + 大小”查询函数 | T2.2 | 一次性 `DSH_HOME` 中返回与侧边栏一致的数据 | ✅ 2026-11-10 |
| T2.5 | 实现导出任务编排（扫描→预检→写包→校验），返回任务 id，可取消 | T2.4, T1.13 | 单测 + 一次性 home 生成可读的 `.dshpack` | ✅ 2026-11-10 |
| T2.6 | 实现导入任务编排（校验→预检→冲突→写会话→附件→工作区→登记） | T2.4, T1.14 | 单测：用 T2.5 产物导入到另一一次性 home | ✅ 2026-11-10 |
| T2.7 | 实现会话写入：目标目录计算、cwd 改写、同 id 冲突策略、备份 | T2.6, T1.6 | 导入后 `sessionPersistence.list()` 能列出新会话，header cwd 正确 | ✅ 2026-11-10 |
| T2.8 | 实现附件解析与复制（按会话事件引用；缺失不阻断） | T2.6 | 单测：引用提取正确；导入后附件可读 | ✅ 2026-11-10 |
| T2.9 | 实现工作区登记与合并（`workspaceRegistry.create` 复用；不存在则创建） | T2.6 | 一次性 home 中侧边栏出现工作区与归组会话 | ✅ 2026-11-10 |
| T2.10 | 实现备份与回滚（覆盖前备份、失败恢复） | T2.7 | 单测：覆盖后旧文件在 `backups/mover/<时间戳>`；失败可回滚 | ✅ 2026-11-10 |
| T2.11 | 暴露 `mover` 命令（导出/导入），复用 `commands` 的已有 Remote；UI 等待期显示转圈（ADR-0008） | T2.5, T2.6 | 安装后启动无报错；日志确认命令已注册；`mover export` 可生成包 | ✅ 2026-11-10 |
| T2.12 | 跨版本导入兜底（ADR-0007 方案 C）：用 `sessionPersistence` 读逻辑事件，`create`(新 header) + `append` 重建会话 | T2.2, T2.6 | 单测/一次性 home：v3 源文件可导入为 v4，事件数一致 | ✅ 2026-11-10 |
| T2.13 | fork 链与子代理会话导入（SPEC FR-14）：默认连带，可关闭并提示丢失范围 | T2.6 | 单测：fork 链会话全部导入；关闭时提示 | ✅ 2026-11-10 |

### M3 Web UI

| ID | 任务（做什么） | 前置 | 验收（怎么算完成） | 状态 |
|---|---|---|---|---|
| T3.1 | Client bundle 骨架：`dsh.client` 声明、`src/client/client.js` factory、注册一个空组件 | T2.1 | `node --check` 通过；`dsh.client` 与 factory 结构对照模板正确；在一次性 profile 安装后控制台无报错 | ✅ 2026-11-10 |
| T3.2 | 侧边栏入口（`sidebar.panellist`）+ `main` 页面壳（key `mover`） | T3.1 | 点击图标打开页面；主题/语言跟随 DSH | ✅ 2026-11-10 |
| T3.3 | 选择树组件：工作区（一级）、对话（二级）、未分组、已归档开关 | T3.2, T2.11 | 勾选联动正确（全选/部分选中/仅文件）；数据来自 Host | ✅ 2026-11-10（T3.11–T3.12 补齐） |
| T3.4 | 导出流程：选择 → 项目文件开关 → 高级折叠 → 开始 → 进度 → 完成页 | T3.3, T2.11 | 手工走通；进度 ≤500ms 刷新；完成页显示路径/大小 | ✅ 2026-11-10（T3.13 补齐） |
| T3.5 | 导入流程：拖入/选择 → 校验 → 一行摘要 → 默认落点 → 进度 → 完成 | T3.3, T2.11 | 手工走通；默认零参数可完成 | ✅ 2026-11-10（预览/落点已补；文件选择维持目录+扫描，ADR-0010 取消） |
| T3.6 | 冲突/预检/转换提示：仅在异常时出现，含「查看/更改」 | T3.4, T3.5 | 构造冲突包验证提示；无冲突时不显示 | ✅ 2026-11-10（预览展示冲突数；转换报告随 T3.17） |
| T3.7 | 文案与 locale（中/英）、错误态中文说明与下一步 | T3.4, T3.5 | 切换语言生效；错误码映射到中文建议 | ✅ 2026-11-10 |
| T3.8 | 页面状态与刷新：任务进行中禁止重复提交；完成后刷新列表 | T3.4, T3.5 | 手工验证：重复点击被禁用；完成后侧边栏出现新会话 | ✅ 2026-11-10（列表刷新 + 重启提示） |
| T3.9 | 浮层头部显示当前平台 / `DSH_HOME` / DSH 版本（SPEC FR-1） | T3.2 | 页面可见且与 Host 一致 | ✅ 2026-11-10 |
| T3.10 | 设置页备用入口（`settings.section`，SPEC FR-1） | T3.2 | 设置页可见入口并可打开浮层 | ✅ 2026-11-10 |
| T3.11 | 底部统计与大小估算：已选 N 个工作区 · M 个对话 · 含文件约 X MB（SPEC FR-2） | T3.3 | 勾选后 300ms 内更新；与包大小误差 <10% | ✅ 2026-11-10 |
| T3.12 | 选择树补充：搜索（>20 对话）、行内「只带文件」、已归档显示开关（SPEC FR-2） | T3.3 | 三项均可交互 | ✅ 2026-11-10（归档仅提示，暂不导出） |
| T3.13 | 高级折叠（排除规则/压缩/预检/附件）+ 完成页（路径/大小/耗时/复制路径）（SPEC FR-4/FR-5） | T3.4 | 高级选项可用；完成页信息完整 | ✅ 2026-11-10（附件打包待 T3.17） |
| T3.14 | 导入预览与冲突/转换摘要（命令 `mover inspect` + UI 展示，SPEC FR-6/7/9） | T3.5 | 预览内容与包一致；冲突/转换逐项列出 | ✅ 2026-11-10（冲突数展示，转换摘要待 T3.17） |
| T3.15 | 导入落点与路径映射选择：原路径 / 指定目录（SPEC FR-8） | T3.5 | 两种落点均可用，映射表可查看 | ✅ 2026-11-10 |
| T3.16 | 导入后生效：结果计数（新增/跳过/覆盖）+ 侧边栏通知或重启提示（SPEC FR-12） | T3.8 | 计数准确；重启提示可见 | ✅ 2026-11-10（计数 + 重启提示） |
| T3.17 | 附件显示与缺失报告（SPEC FR-13） | T3.5 | 预览/结果中显示附件数与缺失项 | ✅ 2026-11-10 |

### M4 插件打包与安装验证

| ID | 任务（做什么） | 前置 | 验收（怎么算完成） | 状态 |
|---|---|---|---|---|
| T4.1 | bundle 清单：`meta.title/description`、`locale/zh.json`、`icon.svg`、`files` 列表 | M1–M3 | 元数据检查；图标为合法 SVG | ✅ 2026-11-10 |
| T4.2 | 安装到一次性 profile（CLI `dsh plugin add`，因为 `plugin_manager` 只作用于当前 profile） | T4.1 | 返回成功且 `--dump-config` 含插件行 | ✅ 2026-11-10 |
| T4.3 | 验证行已激活、Client bundle 被加载 | T4.2 | 启动日志含命令注册；boot 含 `client.js` | ✅ 2026-11-10（macOS CDP 渲染验证 2026-11-12） |

### M5 跨平台 E2E 与验收

| ID | 任务（做什么） | 前置 | 验收（怎么算完成） | 状态 |
|---|---|---|---|---|
| T5.1 | 单元测试收尾：核心模块全绿；记录覆盖情况 | M1, M2 | `node --test "tests/unit/**/*.test.mjs"` 全绿；DEVLOG 记录 | ✅ 2026-11-10 |
| T5.2 | 跨平台规则测试：Windows cwd 包在 POSIX 规则下可改写、非法文件名转换、大小写冲突 | T5.1, T1.8 | 测试通过；转换报告逐项可查 | ✅ 2026-11-10 |
| T5.3 | 性能测试：500MB 工作区 + 50 会话导出/导入，记录耗时与内存 | T5.1 | 记录到 DEVLOG；内存峰值 ≤300MB | ✅ 2026-11-10（流式：500MB → 2.9s / RSS 112.3MB） |
| T5.4 | 安全断言：包内无凭据/缓存/node_modules；路径穿越被拒 | T5.2 | 检查脚本输出为空或明确通过 | ✅ 2026-11-10 |
| T5.5 | SPEC §11 验收清单逐条走查并记录证据 | T5.2, T5.3, T5.4 | DEVLOG 列出每条结论与证据 | ✅ 2026-11-10（见 `docs/ACCEPTANCE.md`） |

### M6 CLI 入口（暂缓，等 ADR-0004 更新后启用）

| ID | 任务（做什么） | 前置 | 验收 | 状态 |
|---|---|---|---|---|
| T6.1 | 写 ADR 确定 CLI 形态（子命令 vs 独立包）与阶段 | — | ADR 通过；ADR-0004 标注 Superseded/更新 | ✅ 2026-11-10（ADR-0009） |
| T6.2 | 封装 core 的 export/import 为 CLI 可调用函数 | T6.1 | 单测 | ✅ 2026-11-10 |
| T6.3 | 实现 `export`/`import` 命令与文本进度输出 | T6.2 | 在 Linux 风格路径下跑通 | ✅ 2026-11-10 |
| T6.4 | CLI E2E：服务器导出 → 桌面导入 | T6.3 | 包与 UI 互通 | ✅ 2026-11-10（`tests/e2e/cli.test.mjs`） |

### M7 发布准备

| ID | 任务（做什么） | 前置 | 验收 | 状态 |
|---|---|---|---|---|
| T7.1 | README 使用说明（导出/导入/跨平台注意事项） | M1–M5 | 按文档可从零操作 | ✅ 2026-11-10 |
| T7.2 | 版本号与 package 元数据整理 | T7.1 | `npm pack --dry-run` 文件清单正确 | ✅ 2026-11-10 |
| T7.3 | 安装/卸载/回滚说明 | T7.2 | 按文档安装与卸载成功 | ✅ 2026-11-10 |
| T7.4 | 最终验收报告（SPEC §11 + 已知限制） | T7.1, T7.2, T7.3 | INDEX/DEVLOG 更新，报告链接可用 | ✅ 2026-11-10（`docs/FINAL-REPORT.md`） |

### M8 导出「仅工作区」（ADR-0015，2026-11-11）

| ID | 任务（做什么） | 前置 | 验收 | 状态 |
|---|---|---|---|---|
| T8.1 | Host `exportWorkspacesOnly` + exec `workspaces` + CLI `--workspace` | — | 单测：空目录导出包并可导入登记空工作区 | ✅ 2026-11-11 |
| T8.2 | 导出页「仅工作区」模式（模式切换、工作区列表、至少选一个） | T8.1 | CDP：勾选工作区导出成功 | ✅ 2026-11-11 |
| T8.3 | 文档：ADR-0015、SPEC v1.2、DESIGN 导出决策树 | T8.1, T8.2 | 文档与实现一致 | ✅ 2026-11-11 |

### M9 技术债（2026-11-11 用户决定）

| ID | 任务（做什么） | 前置 | 验收 | 状态 |
|---|---|---|---|---|
| T9.1 | 符号链接/权限位转换（预检 → restore 实现） | — | 单测：符号链接解引用为普通文件；POSIX exec 位保留 | ✅ 2026-11-11（文件链接解引用 + POSIX chmod）；2026-11-12 Linux 实测 exec 位恢复（devlog 134，修复 mode 未传递） |
| T9.2 | 取消功能（导出/导入中断 + 临时清理） | — | **用户决定不做** | ➖ |
| T9.3 | 大工作区打包速度测量（供精确进度判断） | — | 记录 ≥1GB 工作区导出耗时/RSS 到 DEVLOG | ✅ 2026-11-11（1GB → 6.5s，RSS 110MB） |
| T9.4 | 精确进度（NDJSON 流/百分比） | — | **用户决定不做**（沿用转圈 + 阶段文案，ADR-0008） | ➖ |
| T9.5 | 目录权限保真（ADR-0016 B2） | — | POSIX 目标按包内目录 mode 恢复（两阶段 chmod）；win32 源包跳过 | ✅ 2026-11-12 |
| T9.6 | 跨平台导入改写 `working-directory/change` 状态事件 cwd（ADR-0017） | — | 跨平台会话在目标端可通过投影校验（`isAbsolute`）；同平台字节不变 | ✅ 2026-11-12 |
| T9.7 | macOS 全量执行 TEST-CASES 并记录问题（含 P-04b/P-05a/P-05c/P-05d/P-06b/P-07/P-09） | T9.6 | 220 项单测+E2E 通过；CDP E-01/E-02/E-05/E-06/I-02/I-11/I-19/I-23 有证据；问题记录入 DEVLOG 140 | ✅ 2026-11-12 |
| T9.8 | 重定位导入改写 `deliverables/presented` 文件路径 + `tool` meta.cwd（ADR-0017 补充） | T9.6 | 单测/集成：交付文件路径变相对、meta.cwd 变目标 cwd；`repair` 修复已导入会话 | ✅ 2026-11-18（zmediakit-repair repair 101 处） |
| T9.9 | 导入/repair 归一化 `auto` 权限预设状态（ADR-0017 补充二） | T9.8 | 跨平台会话不再因 preset auto 不可恢复而「会话不可用」 | ✅ 2026-11-18（zmediakit-repair repair 2 处） |

### M10 宿主跨版本维护闭环（ADR-0018，2026-11-23）

> 流程定义见 `docs/UPSTREAM-COMPAT.md`；脚本与基线见 `scripts/compat/` 与
> `docs/compat/baseline/`。后续每次宿主更新都按 D0–D5 检出、按 R1–R6 回归，
> 完成后在本节追加任务行（不重写历史）。

| ID | 任务（做什么） | 前置 | 验收（怎么算完成） | 状态 |
|---|---|---|---|---|
| T10.1 | 建立依赖清单（五类契约面）+ 基线快照 `docs/compat/baseline/0.2.2-rc.2.json`（14 包/433 契约文件签名） | — | UPSTREAM-COMPAT §2 覆盖全部 DSH 依赖点；基线由 freeze 脚本可重现 | ✅ 2026-11-23 |
| T10.2 | 零依赖脚本 `scripts/compat/`（freeze-baseline / check-upstream / probe-host + tar/registry 库）与 `tests/compat/` 测试 | T10.1 | 退出码 0/1/2 语义实测正确；compat 测试 20 项通过；rc.2→rc.5 diff 演练出报告 | ✅ 2026-11-23 |
| T10.3 | runbook 文档 `docs/UPSTREAM-COMPAT.md` + ADR-0018 + AGENTS/INDEX 接入 | T10.2 | 文档每步有命令/预期/判据/失败下一步；AGENTS 含引用与触发描述 | ✅ 2026-11-23 |
| T10.4 | **首个正式检出**：对本机已升级的 DSH 0.2.2-rc.5 执行 D0–D5，产出 `docs/compat/reports/detect-0.2.2-rc.5.md` | T10.3 | 报告含 diff 摘要、五类分类结论、D4 探针日志与「是否修复」结论 | ✅ 2026-11-23（五类全部兼容，无需修复） |
| T10.5 | 0.2.2-rc.5 回归与修复：R1–R4（必要时 R5/CDP）；发现破坏则按 §5 决策树修复并写修复记录 | T10.4 | R1–R4 证据齐全；无破坏则记录「兼容」结论 | ✅ 2026-11-23（R1 全量 251 项 241/0/10；R2 compat 25/25；R3 CLI E2E；R4 探针 + rc.2 CLI 黄金对照） |
| T10.6 | 基线升级到 0.2.2-rc.5（freeze 新快照，旧快照保留）并校订 `engines.dsh` 与 `docs/RELEASE.md` 验证版本 | T10.5 | 新基线文件入库；RELEASE.md 验证版本一致 | ✅ 2026-11-23（`docs/compat/baseline/0.2.2-rc.5.json`，14 包/433 文件） |
| T10.7 | 发布准备：版本 0.2.3、README 兼容性行、RELEASE.md、DEVLOG 与 `npm pack --dry-run` 校验 | T10.6 | 版本引用一致；pack 文件清单正确 | ✅ 2026-11-23 |
| T10.8 | npm 发布 0.2.3 + 打 tag v0.2.3 + 推送（**需用户凭据**：`npm login && npm publish`、`git tag/push`） | T10.7 | `npm view dsh-pack-and-go version` = 0.2.3；tag 在 origin | ✅ 2026-11-24（用户发布；验证见 DEVLOG 151：npm 元数据/安装/boot/CLI 往返全通过；origin/main=66ef20e、v0.2.3 在 origin） |

### M11 代码审查修复：可信导入（0.3.0，ADR-0019/ADR-0020，2026-11-27）

> 来源：2026-11-27 AgentCompare 版本 B 代码审查（P1-1..P1-5 / P2-6..P2-14），14 条逐条复核
> 全部成立（3 处需修正报告，见 DEVLOG 152）。B 组（真实进度/取消）与 T9.2/T9.4「用户决定
> 不做」冲突，待用户明确解除后再立里程碑。

| ID | 任务（做什么） | 前置 | 验收（怎么算完成） | 状态 |
|---|---|---|---|---|
| T11.1 | 落地方案：ADR-0019/0020、SPEC v1.8、DESIGN §3.1/§4、TASKS M11 | — | 文档与实施计划一致；FR-7/8/9/10/11 与 NFR-4/6.5 更新 | ✅ 2026-11-27（commit 4c1db34） |
| T11.2 | `zip-reader`：`readCentralDirectory` 只读中央目录；`listZip` 改真元数据；`maxTotalBytes` 默认 4 GiB 抛 `E_PACK_TOO_LARGE`；`inspectPack` 改用 `listZip`（P1-5） | T11.1 | 单测：清单预览不触发 deflate 解压；超限抛错；stored/deflate 大小正确 | ✅ 2026-11-27（devlog 153） |
| T11.3 | `src/core/plan-import.js` 四步判据纯函数 + 单测（P1-1/P1-2，ADR-0019 §2） | T11.2 | 四分支、同包同名、A/a、a?/a* 场景断言；纯函数无 I/O | ✅ 2026-11-27（devlog 154） |
| T11.4 | `workspaces.js`：`sanitizeRelativePath` 全段净化 + 大小写冲突 + 长路径 + conversions（P1-3，ADR-0020） | T11.3 | 单测：目录段非法名/CON/A-a/240 长路径；conversions 正确 | ✅ 2026-11-27（devlog 155） |
| T11.5 | 原子提交：`apply-import` 暂存目录 + 目录级 rename + 失败清理 + 覆盖备份；host/CLI 共用（P1-1/P2-12 部分） | T11.3/T11.4 | 模拟中途失败无半成品；覆盖回滚；CLI 与 host 同一实现 | ✅ 2026-11-27（devlog 156） |
| T11.6 | 导出扫描失败可见：`skippedWorkspaces[]` + 结果/预览文案 + `--strict`（P1-4） | T11.5 | 不可读目录被列出并计数；不静默 | ✅ 2026-11-27（devlog 157） |
| T11.7 | 预检默认执行（D1）+ 符号链接越界（D5）+ 五处边缘 bug（D6） | T11.5 | 各项有单测或实测证据；默认预检有 e2e | ✅ 2026-11-27（devlog 158） |
| T11.8 | 回归与 0.3.0 发布准备：全量测试、CLI E2E、DEVLOG、版本与 RELEASE 校验 | T11.6/T11.7 | 全绿；`npm pack --dry-run` 正确 | ✅ 2026-11-27（devlog 159） |

### M12 代码审查修复：真实进度与取消（0.3.1，ADR-0021，2026-11-27）

> 来源：代码审查 P2-6（进度协议零生产引用）。本里程碑覆盖 2026-11-11 的 T9.2/T9.4「用户决定
> 不做」——2026-11-27 的 CODE REVIEW 全项修复目标明确包含 P2-6，决定由 ADR-0021 取代旧决定。

| ID | 任务（做什么） | 前置 | 验收（怎么算完成） | 状态 |
|---|---|---|---|---|
| T12.1 | 新增 `src/host/task-registry.js`（start/poll/cancel/list/dispose、游标、TTL、AbortController）+ 单测 | M11 | 单测：生命周期/增量帧/取消/TTL 清理；无 I/O | ✅ 2026-11-27（devlog 161） |
| T12.2 | exec 路由加 `task.start`/`task.poll`/`task.cancel`；长任务走注册表；单测覆盖三 action 与错误码 | T12.1 | 路由单测：start 返回 taskId、poll 增量、cancel 中止、未知 taskId 报错 | ✅ 2026-11-27（devlog 161） |
| T12.3 | 命令层 `onProgress`/`signal`：exportAllSessions/exportWorkspacesOnly/importPack/applyImport 按阶段与文件数发帧，取消时抛 `E_TASK_CANCELLED` | T12.2 | 单测：阶段顺序、done/total 递进、取消中止且不留暂存 | ✅ 2026-11-27（devlog 161） |
| T12.4 | 客户端进度条 + 取消；>2s 操作走 task 通道；取消后提示可重试 | T12.3 | 手测：大包导出/导入全程可见进度并可取消；取消后重试成功 | ✅ 2026-11-27（devlog 161；UI 视觉待 T12.5 真机确认） |
| T12.5 | 回归与 0.3.1 发布准备：全量测试、DEVLOG、版本与 README/RELEASE | T12.4 | 全绿；`npm pack --dry-run` 正确 | ✅ 2026-11-27（devlog 162） |

### M13 代码审查修复：预览与界面清理（0.3.2，ADR-0022，2026-11-27）

> 来源：代码审查 P2-7（预览信息不足）、P2-9（标题读取全量解压）、P2-10（尺寸估算跳变）、
> P2-11（生产调试残留）、P2-12（死代码与两套实现）。

| ID | 任务（做什么） | 前置 | 验收（怎么算完成） | 状态 |
|---|---|---|---|---|
| T13.1 | manifest `machineName`（默认写、`--no-machine-name` 关闭）+ 预览展示；单测含旧包兼容 | M12 | 新包预览显示机器名；旧包显示「未知」；包格式版本不变 | ✅ 2026-11-27（devlog 163） |
| T13.2 | 预览与导入同源：冲突/目标路径来自 `planImportTargets`、附件冲突检测、覆盖二次确认（客户端） | T13.1 | 单测：预览 targets 与导入一致、附件冲突计数、重名不合并 | ✅ 2026-11-27（devlog 163） |
| T13.3 | 标题读取性能：只读会话文件头部帧提取标题（不整文件解压）；缓存策略 | M12 | 单测：大文件标题读取不触发全量解压；列表耗时目标 | ✅ 2026-11-27（devlog 164） |
| T13.4 | 尺寸估算：loading 态、依赖数组补全、错误可见；调试残留清理（`DSH_PACK_AND_GO_DEBUG` 门控 console/log 文件、去掉 BUILD_TAG 展示、selftest 不进生产 bundle 或显式门控、repairGrouping 轮询收敛） | M12 | 单测/手测：默认无调试输出与日志文件；debug 开启可见 | ✅ 2026-11-27（devlog 165） |
| T13.5 | 死代码清理：`buildPathMap`/`mapCwdForWorkspace`/`stageAttachments` 或删除或接线、`createBackupTransaction` 接线、CLI registry 写入与 host 统一；`npm run check` 通过 | M12 | 无零引用导出；CLI 与 host 行为一致；全量绿 | ✅ 2026-11-27（devlog 166） |
| T13.6 | 回归与 0.3.2 发布准备：全量测试、DEVLOG、版本与 README/RELEASE/INDEX | T13.5 | 全绿；`npm pack --dry-run` 正确 | ✅ 2026-11-27（devlog 167） |
| T14.1 | 新增 `.github/workflows/cross-platform.yml`：三平台纯 Node 测试 + Linux 真实宿主 boot | T13.6 | workflow 在 GitHub 上跑通；YAML 有效 | ✅ 2026-11-27（devlog 168） |
| T14.2 | 三平台 CI 首轮结果核对，修复跨平台失败（若有） | T14.1 | 三平台 0 失败；boot 探针全绿 | ✅ 2026-11-27（devlog 169，首轮全绿无需修复） |
| T14.3 | 两平台测试完成后发布 0.3.2（npm publish + tag + push） | T14.2 | npm 上 0.3.2 可安装；tag 已推 | ✅ 2026-11-27（用户执行；devlog 170 复核） |

## 3. 当前进度

- 当前里程碑：**M0–M14 全部 ✅**；0.3.2 已发布至 npm 并打 `v0.3.2` tag（2026-11-27，DEVLOG 170），dsh-market 已收录（DEVLOG 171）。M0–M10 任务全部 ✅（2026-11-24：T10.8 发布与验证完成——npm 0.2.3 发布、origin/main=66ef20e、v0.2.3 tag 在 origin，安装/启动/CLI 往返验证全通过，详见 DEVLOG 151）。
- 2026-11-27：**T11.1 完成**——代码审查（AgentCompare 版本 B）14 条问题逐条复核全部成立，方案经用户批准后落地 ADR-0019/ADR-0020、SPEC v1.8、DESIGN §3.1/§4 与本节任务表（详见 DEVLOG 152）。
- 2026-11-27：**T11.2 完成**——`zip-reader` 拆出只读中央目录层，`listZip` 不再解压、`compressedSize` 为真实值，新增 `readZipEntry` 与 4 GiB 解压总量上限（`E_PACK_TOO_LARGE`），`inspectPack` 只解压 manifest；单测 14/14、unit 215/207、e2e 16/15（详见 DEVLOG 153）。
- 2026-11-27：**T11.3 完成**——新增纯函数 `planImportTargets`（四步判据 + ` (n)` 顺延 + 标题净化 + 冲突报告），`plan-import` 单测 18/18、unit 224/216（详见 DEVLOG 154）。
- 2026-11-27：**T11.5 完成**——新增 `apply-import` 原语（暂存 + 目录级 rename + 失败回滚 + 覆盖备份），host/CLI 统一走 `applyImport` 流水线，CLI 与 host 行为分叉消除；apply-import 7/7、import-pack 15/15、全量 254/245 三连、CLI 手测 11/11（详见 DEVLOG 156）。
- 2026-11-27：**T11.6 完成**——导出时无法读取的工作区逐条列出（不再只写日志），`--strict` 下中止导出，CLI 新增 `--workspace` 与 `--strict`；commands 单测 20/19、全量 256/247 两连、CLI 手测 10/10（详见 DEVLOG 157）。
- 2026-11-27：**T11.7 完成**——导出预检默认执行（`--no-preflight` 关闭）、符号链接越界改记 `symlink-outside`、zip 中央目录写真实时间、非法条目名改中文 `E_PACK_INVALID`、标题取最后一次 rename、exec 请求体 32 MiB 上限；新增/更新 5 个测试文件，全量 267/258 三连、手测 5/5（详见 DEVLOG 158）。
- 2026-11-27：**T11.8 完成**——0.3.0 版本与发布材料就绪（README 能力表/兼容性说明、RELEASE 0.3.0、INDEX/TASKS 状态位），全量 267/258 两连、`npm pack` 41 文件 176.9 kB；发布命令待用户执行（详见 DEVLOG 159）。
- 2026-11-27：**T11.4 完成**——`sanitizeRelativePath` 全段净化、win32/darwin 大小写冲突登记 ` (n)`、Windows 240 长路径跳过并记录，workspaces 单测 18/11、unit 229/221、e2e 16/15（详见 DEVLOG 155）。
- 2026-11-27：**T12.5 完成**——0.3.1 发布准备（版本/RELEASE/README/INDEX），全量 277/268 两连、`npm pack` 42 文件 183.1 kB、真实宿主 boot 通过（详见 DEVLOG 162）。
- 2026-11-27：**T12.1–T12.4 完成**——任务注册表（start/poll/cancel/TTL）、exec `task.*` 路由（含 404）、命令层进度帧与取消（`E_TASK_CANCELLED`）、客户端任务通道与进度条/取消按钮；unit 261/253、e2e 16/15、协议手测 10/10（详见 DEVLOG 161）。
- 2026-11-12 追加并完成 **T9.6**（ADR-0017，跨平台状态事件 cwd 改写）。
- 2026-11-12 完成 **T9.7**：macOS 全量执行 TEST-CASES（220/220），问题记录见 DEVLOG 140。
- 2026-11-18 完成 **T9.8**：重定位导入改写 deliverables 文件引用路径 + `repair` 命令；全量 223 项通过。
- 2026-11-18 完成 **T9.9**：导入/repair 归一化 auto 权限预设（workspace-write）；全量 226 项通过。
- 2026-11-23 完成 **T10.1–T10.7**：宿主跨版本维护闭环建立（脚本/基线/runbook/ADR-0018）→ 对 0.2.2-rc.5 正式检出（五类契约全部兼容，报告 `docs/compat/reports/detect-0.2.2-rc.5.md`）→ 回归 R1–R4 全过 → 基线升级 0.2.2-rc.5 → 发布 0.2.3 准备就绪。
- 2026-11-27：**T13.1/T13.2 完成**——manifest 可选 `machineName`（`--no-machine-name` 关闭）、预览目标与冲突来自 `planImportTargets`、附件对象冲突检测、客户端覆盖二次确认；commands 单测 24/23、全量 280/271（DEVLOG 163）。
- 2026-11-27：**T13.3 完成**——`scanFramesPartial` + `readTitleFromFile`（只读 256 KB 头部帧），`loadCatalog` 不再整文件解压；catalog 单测 11/11、全量 266/258（DEVLOG 164）。
- 2026-11-27：**T13.4 完成**——尺寸估算 loading 与依赖补全、诊断行与 `mover-debug.log` 由 `DSH_PACK_AND_GO_DEBUG` 门控、启动修复轮询降频；commands 25/24、全量 267/259（DEVLOG 165）。
- 2026-11-27：**T13.5 完成**——删除零引用实现（`buildPathMap`/`mapCwdForWorkspace`/`stageAttachments`/`createBackupTransaction`），新增 `resolveWorkspaceTitle` 统一 Host/CLI 标题规则，修复净化正则缺 `g` 的真实缺陷；全量 265/257、e2e 16/15、手测 PASS（DEVLOG 166）。
- 2026-11-27：**T13.6 完成**——0.3.2 版本与发布材料就绪（README/RELEASE/INDEX/TASKS），全量 281/272 两连、`npm pack` 43 文件、真实宿主 boot 通过（DEVLOG 167）。
- 2026-11-27：**T14.1–T14.2 完成**——新增 `.github/workflows/cross-platform.yml`（三平台纯 Node 测试 + Ubuntu 真实宿主 boot），首轮全绿无需修复（DEVLOG 168–169）。
- 2026-12-01：**T14.3 完成**——0.3.2 发布确认（npm `latest = 0.3.2`，远端 `v0.3.2` tag 一致，DEVLOG 170）；2026-12-06 补齐 dsh-market 已收录状态（DEVLOG 171）。
- 待办：无（M0–M14 全部完成）。后续宿主更新维护动作按 `docs/UPSTREAM-COMPAT.md` 触发。
- 阻塞/暂缓：T9.2 取消功能、T9.4 精确进度原为「用户决定不做」（2026-11-11），**已由 ADR-0021 取代**（2026-11-27 CODE REVIEW 全项修复目标）；无其余阻塞。
