#!/usr/bin/env node
/**
 * 跨平台真实 DSH 宿主挂载与迁移包交叉导入验证驱动（零外部依赖）。
 *
 * 用法：
 *   node scripts/ci/run-host-boot.mjs \
 *     --tgz <path-to-dsh-pack-and-go.tgz> \
 *     --pack <path-to-foreign.dshpack> \
 *     --expect-source-platform <win32|linux|darwin> \
 *     --log-dir <dir> \
 *     [--timeout-ms 90000]
 *
 * 验证闭环（Ubuntu / Windows 通用，绝不触碰真实 ~/.dsh）：
 * 1. 创建带 `.dsh-e2e-marker` 的一次性 `DSH_HOME`，将 `.tgz` 复制到仓库外独立目录；
 * 2. 调用真实 `dsh` CLI 克隆 `ci-web` profile 并执行 `dsh plugin --profile ci-web add <tgz>`；
 * 3. 启动 `dsh ci-web --no-open --port 0 --host 127.0.0.1`，一次性串联执行：
 *    `IMPORT`（导入跨平台包）→ `EXPORT`（重导出）→ `REBUILD` → `LIST` → `FOLLOW` → `CMD`；
 * 4. 捕获 `DSH-PACK-AND-GO-SELFTEST-DONE` 后跨平台清理整个子进程树（Windows 走 `taskkill /T /F`，
 *    避免残留子进程锁死 GitHub Actions 管道）；
 * 5. 断言：
 *    - 命令与 `/api/mover/exec` 路由均已注册，无 `pending`、无 `*-FAILED`、无 `CORRUPT_SESSION`；
 *    - 真实宿主 `sessionController.list()` 返回 `formatStatus: "current"` 且 `hasProjections: true`；
 *    - `/mover list` 命令执行返回 `kind: "success"`；
 *    - 磁盘上改写后的会话 `workspace-root/change` 已映射为目标平台绝对路径且远端 `data.host` 已剥离；
 *    - 工作区文件（含 Linux -> Windows 非法字符/保留名/大小写冲突净化）已真实落盘。
 *    - 防线 ②/③ 动态审计（`scripts/compat/audit-runtime-home.mjs`）：源绑定金丝雀零残留、DSH_HOME 落盘文件无未归类项，
 *      完整报告写入 `<log-dir>/runtime-audit.json`。
 */

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import zlib from 'node:zlib'
import { auditRuntimeHome } from '../compat/audit-runtime-home.mjs'

import { scanFrames } from '../../src/core/zstd-frames.js'

/**
 * 查找可用的 dsh CLI：
 * 1. DSH_CLI 环境变量；
 * 2. PATH 中的 dsh / dsh.cmd（CI 中 npm i -g @deepseek-ai/dsh 安装位置优先）；
 * 3. Windows 桌面版常见安装路径（便于本地无全局安装时直接复跑）。
 * @returns {string}
 */
function findDshCli() {
  const candidates = []
  if (process.env.DSH_CLI) candidates.push(process.env.DSH_CLI)

  const pathCandidates = []
  const sep = process.platform === 'win32' ? ';' : ':'
  const names = process.platform === 'win32' ? ['dsh.cmd', 'dsh'] : ['dsh']
  for (const dir of (process.env.PATH ?? '').split(sep)) {
    if (!dir) continue
    for (const name of names) {
      pathCandidates.push(join(dir, name))
    }
  }

  const desktopCandidates = []
  if (process.platform === 'darwin') {
    desktopCandidates.push('/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh')
    desktopCandidates.push(
      join(homedir(), 'Applications', 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'),
    )
  } else if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      desktopCandidates.push(
        join(
          process.env.LOCALAPPDATA,
          'Programs',
          'DeepSeek Harness',
          'resources',
          'runtime',
          'cli',
          'bin',
          'dsh.cmd',
        ),
      )
    }
    for (const drive of ['C', 'D', 'E', 'F']) {
      desktopCandidates.push(join(`${drive}:\\dsh`, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'))
    }
  }

  if (process.env.CI) {
    candidates.push(...pathCandidates, ...desktopCandidates)
  } else {
    candidates.push(...desktopCandidates, ...pathCandidates)
  }

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    const res = runDshSync(candidate, ['--version'], process.env, 30_000)
    if (res.status === 0) return candidate
  }
  throw new Error('未找到可用的 dsh CLI（请安装 @deepseek-ai/dsh 或设置 DSH_CLI）')
}

/**
 * 同步调用 dsh CLI。
 * @param {string} cli
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 * @param {number} [timeout]
 */
function runDshSync(cli, args, env, timeout = 120_000) {
  const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cli)
  return isCmd
    ? spawnSync('cmd.exe', ['/d', '/c', cli, ...args], {
        env,
        encoding: 'utf8',
        timeout,
        windowsHide: true,
      })
    : spawnSync(cli, args, {
        env,
        encoding: 'utf8',
        timeout,
        windowsHide: true,
      })
}

/**
 * 终止子进程树（Windows 用 taskkill /T /F 杀掉 cmd -> node/electron 整棵树）。
 * @param {import('node:child_process').ChildProcess} child
 */
function killProcessTree(child) {
  if (!child || child.pid === undefined) return
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      try {
        child.kill('SIGTERM')
      } catch {
        // 已退出
      }
    }
  }
}

/**
 * 递归查找目录下所有 `session.v4.jsonl.zstd` 文件。
 * @param {string} root
 * @returns {string[]}
 */
function collectSessionFiles(root) {
  if (!existsSync(root)) return []
  const result = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name === 'session.v4.jsonl.zstd') result.push(full)
    }
  }
  walk(root)
  return result
}

/**
 * 解码 zstd 多帧会话文件的全部 JSON 行（第 0 行为 header，后续为事件）。
 * @param {string} filePath
 * @returns {object[]}
 */
function decodeSessionRecords(filePath) {
  const buf = readFileSync(filePath)
  const records = []
  for (const frame of scanFrames(buf)) {
    const text = zlib.zstdDecompressSync(buf.subarray(frame.start, frame.end)).toString('utf8')
    for (const line of text.split('\n')) {
      if (line.trim().length > 0) records.push(JSON.parse(line))
    }
  }
  return records
}

async function main() {
  const { values } = parseArgs({
    options: {
      tgz: { type: 'string' },
      pack: { type: 'string' },
      'expect-source-platform': { type: 'string' },
      'log-dir': { type: 'string' },
      'timeout-ms': { type: 'string' },
    },
    strict: true,
  })

  assert.ok(values.tgz, '缺少 --tgz')
  assert.ok(values.pack, '缺少 --pack')
  let tgzInput = resolve(values.tgz)
  assert.ok(existsSync(tgzInput), `--tgz 不存在: ${tgzInput}`)
  if (statSync(tgzInput).isDirectory()) {
    const found = readdirSync(tgzInput).find((name) => name.endsWith('.tgz'))
    assert.ok(found, `--tgz 目录中未找到 .tgz 文件: ${tgzInput}`)
    tgzInput = join(tgzInput, found)
  }
  const packInput = resolve(values.pack)
  const expectSource = values['expect-source-platform'] ?? ''
  const logDir = resolve(values['log-dir'] ?? join(tmpdir(), 'dsh-pack-and-go-host-logs'))
  const timeoutMs = Number(values['timeout-ms'] ?? 90_000)

  assert.ok(existsSync(packInput), `--pack 不存在: ${packInput}`)
  mkdirSync(logDir, { recursive: true })

  const dshCli = findDshCli()
  const verRes = runDshSync(dshCli, ['--version'], process.env)
  console.log(`[host-boot] dsh CLI: ${dshCli} (version: ${String(verRes.stdout).trim()})`)

  // 一次性隔离 DSH_HOME（绝不触碰真实 ~/.dsh）
  const dshHome = mkdtempSync(join(tmpdir(), 'dsh-pack-and-go-e2e-host-'))
  writeFileSync(join(dshHome, '.dsh-e2e-marker'), 'dsh-e2e\n', 'utf8')
  const dumpLogPath = join(logDir, 'dump.log')
  const addLogPath = join(logDir, 'plugin-add.log')
  const bootLogPath = join(logDir, 'boot.log')
  const selftestLogPath = join(logDir, 'selftest.log')
  writeFileSync(selftestLogPath, '', 'utf8')

  try {
    // 把 .tgz 与 .dshpack 复制到仓库外独立目录，确保脱离源码树测试
    const isolatedDir = join(dshHome, 'artifacts')
    mkdirSync(isolatedDir, { recursive: true })
    const isolatedTgz = join(isolatedDir, basename(tgzInput))
    const isolatedPack = join(isolatedDir, basename(packInput))
    copyFileSync(tgzInput, isolatedTgz)
    copyFileSync(packInput, isolatedPack)

    const baseEnv = { ...process.env, DSH_HOME: dshHome }

    // 1. 初始化 ci-web profile
    const dumpRes = runDshSync(
      dshCli,
      ['ci-web', '--from-default-profile', 'web', '--dump-config'],
      baseEnv,
    )
    writeFileSync(dumpLogPath, `${dumpRes.stdout ?? ''}\n${dumpRes.stderr ?? ''}`, 'utf8')
    assert.equal(
      dumpRes.status,
      0,
      `初始化 ci-web profile 失败 (exit=${dumpRes.status}):\n${dumpRes.stderr || dumpRes.stdout}`,
    )

    // 2. 从真实 .tgz 安装插件
    const addRes = runDshSync(
      dshCli,
      ['plugin', '--profile', 'ci-web', 'add', isolatedTgz],
      baseEnv,
      180_000,
    )
    writeFileSync(addLogPath, `${addRes.stdout ?? ''}\n${addRes.stderr ?? ''}`, 'utf8')
    assert.equal(
      addRes.status,
      0,
      `dsh plugin add <tgz> 失败 (exit=${addRes.status}):\n${addRes.stderr || addRes.stdout}`,
    )
    console.log(`[host-boot] installed plugin tarball: ${isolatedTgz}`)

    // 3. 启动真实宿主并串联执行 IMPORT -> EXPORT -> REBUILD -> LIST -> FOLLOW -> CMD
    const targetRoot = join(dshHome, 'imported-workspaces')
    const reExportPath = join(dshHome, 're-exported.dshpack')
    const bootEnv = {
      ...baseEnv,
      DSH_PACK_AND_GO_SELFTEST: '1',
      DSH_PACK_AND_GO_SELFTEST_LOG: selftestLogPath,
      DSH_PACK_AND_GO_SELFTEST_IMPORT: '1',
      DSH_PACK_AND_GO_SELFTEST_PACK: isolatedPack,
      DSH_PACK_AND_GO_SELFTEST_TARGET: targetRoot,
      DSH_PACK_AND_GO_SELFTEST_EXPORT: '1',
      DSH_PACK_AND_GO_SELFTEST_OUT: reExportPath,
      DSH_PACK_AND_GO_SELFTEST_REBUILD: '1',
      DSH_PACK_AND_GO_SELFTEST_LIST: '1',
      DSH_PACK_AND_GO_SELFTEST_FOLLOW: '1',
      DSH_PACK_AND_GO_SELFTEST_CMD: '1',
    }

    const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(dshCli)
    const bootArgs = ['ci-web', '--no-open', '--port', '0', '--host', '127.0.0.1']
    const child = isCmd
      ? spawn('cmd.exe', ['/d', '/c', dshCli, ...bootArgs], {
          env: bootEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
      : spawn(dshCli, bootArgs, {
          env: bootEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true,
        })

    const chunks = []
    child.stdout?.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    child.stderr?.on('data', (chunk) => chunks.push(Buffer.from(chunk)))

    let childExited = false
    child.on('exit', () => {
      childExited = true
    })

    const deadline = Date.now() + timeoutMs
    let finishedMarker = false
    while (Date.now() < deadline && !childExited) {
      const sidecar = existsSync(selftestLogPath) ? readFileSync(selftestLogPath, 'utf8') : ''
      if (
        sidecar.includes('DSH-PACK-AND-GO-SELFTEST-DONE') ||
        sidecar.includes('DSH-PACK-AND-GO-SELFTEST-FAILED')
      ) {
        finishedMarker = true
        break
      }
      await new Promise((r) => setTimeout(r, 250))
    }

    // 稍等日志刷盘后彻底清理宿主子进程树
    await new Promise((r) => setTimeout(r, 400))
    killProcessTree(child)
    child.stdout?.destroy()
    child.stderr?.destroy()

    const bootStdout = Buffer.concat(chunks).toString('utf8')
    const selftestText = existsSync(selftestLogPath) ? readFileSync(selftestLogPath, 'utf8') : ''
    writeFileSync(bootLogPath, bootStdout, 'utf8')
    const combined = `${bootStdout}\n${selftestText}`
    console.log('--- [host-boot] selftest.log ---')
    console.log(selftestText || '(empty selftest.log)')

    // 4. 严格契约与跨平台落盘断言
    for (const forbidden of [
      'pending (waiting for service',
      'DSH-PACK-AND-GO-SELFTEST-FAILED',
      'DSH-PACK-AND-GO-IMPORT-FAILED',
      'DSH-PACK-AND-GO-EXPORT-FAILED',
      'DSH-PACK-AND-GO-REBUILD-FAILED',
      'DSH-PACK-AND-GO-LIST-FAILED',
      'DSH-PACK-AND-GO-FOLLOW-FAILED',
      'DSH-PACK-AND-GO-CMD-FAILED',
      'SESSION_QUERY_CORRUPT_SESSION',
    ]) {
      assert.equal(
        combined.includes(forbidden),
        false,
        `宿主启动日志出现禁止错误标记 "${forbidden}"`,
      )
    }

    assert.ok(finishedMarker, `宿主探针在 ${timeoutMs}ms 内未完成 (未见 SELFTEST-DONE)`)
    for (const required of [
      '[dsh-pack-and-go] command registered: mover',
      '[dsh-pack-and-go] exec route registered: /api/mover/exec',
      'DSH-PACK-AND-GO-SELFTEST ',
      'DSH-PACK-AND-GO-IMPORT {"kind":"success"',
      'DSH-PACK-AND-GO-EXPORT ',
      'DSH-PACK-AND-GO-REBUILD ',
      'DSH-PACK-AND-GO-FOLLOW-OK frames=1',
      'DSH-PACK-AND-GO-CMD-EXEC {"kind":"success"',
      'DSH-PACK-AND-GO-SELFTEST-DONE',
    ]) {
      assert.ok(combined.includes(required), `宿主启动日志缺少预期标记: ${required}`)
    }

    // 校验导入后 catalog 总数（main + side 至少 2 个会话）
    const afterMatch = /DSH-PACK-AND-GO-AFTER (\{.*\})/.exec(selftestText)
    assert.ok(afterMatch, '缺少 DSH-PACK-AND-GO-AFTER 记录')
    const afterSummary = JSON.parse(afterMatch[1])
    assert.equal(afterSummary.totals.workspaces, 1, '导入后工作区数应为 1')
    assert.ok(
      afterSummary.totals.sessions >= 2,
      `导入后会话数应 >= 2（含自动连带的 side 子会话），实际=${afterSummary.totals.sessions}`,
    )

    // 校验真实 DSH sessionController.list() 投影状态
    const rowLines = selftestText
      .split(/\r?\n/)
      .map((line) => {
        const idx = line.indexOf('DSH-PACK-AND-GO-SESSION-ROW ')
        return idx >= 0 ? JSON.parse(line.slice(idx + 'DSH-PACK-AND-GO-SESSION-ROW '.length)) : null
      })
      .filter(Boolean)
    assert.ok(rowLines.length >= 2, 'sessionController.list() 返回的会话行数不足')
    const importedRows = rowLines.filter((row) => String(row.id ?? '').startsWith('session-ci-'))
    assert.equal(
      importedRows.length,
      2,
      `sessionController.list() 应包含导入的主会话与 side 子会话，实际=${importedRows.length}`,
    )
    for (const row of rowLines) {
      assert.equal(row.formatStatus, 'current', `会话 ${row.id} formatStatus 非 current`)
      assert.ok(isAbsolute(row.cwd), `会话 ${row.id} cwd 在当前平台不是绝对路径: ${row.cwd}`)
    }
    for (const row of importedRows) {
      assert.equal(row.hasProjections, true, `导入会话 ${row.id} 投影缺失`)
      assert.equal(row.agentAvailable, true, `导入会话 ${row.id} agentAvailable 应为 true`)
    }

    // 校验重导出包生成成功
    assert.ok(existsSync(reExportPath) && statSync(reExportPath).size > 0, '重导出包未生成')

    // 校验磁盘上改写后的会话事件与多目录工作区文件
    const wsDirs = readdirSync(targetRoot, { withFileTypes: true }).filter((d) => d.isDirectory())
    assert.ok(wsDirs.length >= 1, `targetRoot 下工作区目录数异常: ${wsDirs.length}`)
    const mainDirEntry = wsDirs.find((d) => d.name.includes('跨平台 项目')) ?? wsDirs[0]
    const importedWsPath = join(targetRoot, mainDirEntry.name)
    assert.ok(existsSync(join(importedWsPath, 'README.md')), '缺少工作区 README.md')
    assert.ok(existsSync(join(importedWsPath, 'src', 'app.js')), '缺少工作区 src/app.js')
    const extraDirEntry = wsDirs.find((d) => d.name.includes('ws-extra-'))
    assert.ok(extraDirEntry, `targetRoot 下未找到还原的工作区附加目录: ${wsDirs.map((d) => d.name).join(',')}`)
    assert.ok(
      existsSync(join(targetRoot, extraDirEntry.name, 'shared', 'helper.js')),
      '缺少工作区附加目录文件 shared/helper.js',
    )

    // 校验目标 storages/workspace.json 为 v3 多目录结构
    const wsStoragePath = join(dshHome, 'storages', 'workspace.json')
    assert.ok(existsSync(wsStoragePath), '缺少 storages/workspace.json')
    const wsStorage = JSON.parse(readFileSync(wsStoragePath, 'utf8'))
    assert.equal(wsStorage.unit?.version, 3, `storages/workspace.json 应为 v3，实际=${wsStorage.unit?.version}`)
    const wsEntry = Object.values(wsStorage.tables?.workspaces ?? {})[0]
    assert.ok(wsEntry && typeof wsEntry.defaultEnvironmentId === 'string', 'v3 workspace 记录缺少 defaultEnvironmentId')
    const targetEnvId = wsEntry.defaultEnvironmentId
    const envRecord = wsStorage.tables?.environments?.[targetEnvId]
    assert.ok(envRecord && Array.isArray(envRecord.resources), 'tables.environments 缺少对应记录')
    assert.equal(envRecord.resources.length, 2, `environment.resources 应含 2 个目录，实际=${envRecord.resources.length}`)
    for (const res of envRecord.resources) {
      assert.equal(res.kind, 'dir')
      assert.ok(existsSync(res.path), `environment resource 目录不存在: ${res.path}`)
    }

    if (expectSource === 'linux' && process.platform === 'win32') {
      assert.ok(
        existsSync(join(importedWsPath, 'docs', 'report_2026.txt')),
        'Linux -> Windows 非法字符文件 report?2026.txt 未净化为 report_2026.txt',
      )
      assert.ok(
        existsSync(join(importedWsPath, 'docs', '_CON.txt')),
        'Linux -> Windows 保留名 CON.txt 未净化为 _CON.txt',
      )
      const caseFiles = existsSync(join(importedWsPath, 'case'))
        ? readdirSync(join(importedWsPath, 'case'))
        : []
      assert.equal(
        caseFiles.length,
        2,
        `Linux -> Windows 大小写冲突目录应通过重命名保留 2 个文件，实际: ${caseFiles.join(',')}`,
      )
    }

    const sessionFiles = collectSessionFiles(join(dshHome, 'sessions'))
    assert.ok(sessionFiles.length >= 2, '磁盘上会话文件数量不足')
    let verifiedMainSession = false
    for (const file of sessionFiles) {
      const records = decodeSessionRecords(file)
      const header = records[0]
      if (!String(header?.id ?? '').startsWith('session-ci-main-')) continue
      verifiedMainSession = true
      assert.equal(header.cwd, importedWsPath, '主会话 header.cwd 未映射到目标工作区')

      const rootChange = records.find((r) => r.type === 'workspace-root/change')
      assert.ok(rootChange, '缺少 workspace-root/change 事件')
      assert.equal(
        rootChange.data.cwd,
        join(importedWsPath, 'src'),
        'workspace-root/change.data.cwd 未映射到目标子目录',
      )
      assert.equal(
        Object.hasOwn(rootChange.data, 'host'),
        false,
        '导入重定位后未剥离远端 data.host',
      )

      const presented = records.find((r) => r.type === 'deliverables/presented')
      assert.ok(presented, '缺少 deliverables/presented 事件')
      assert.equal(
        presented.data.files[0].path,
        'src/app.js',
        'deliverables/presented 文件路径未改写为相对 POSIX 路径',
      )

      // G-1：无论跨平台还是同平台，导入都统一 LOCALIZE_ENV，auto 预设一律归一化。
      const preset = records.find((r) => r.type === 'permission/preset')
      assert.equal(
        preset?.data?.preset,
        'workspace-write',
        '导入未将 auto 权限预设归一化为 workspace-write',
      )

      // ADR-0027：environment/change.data.id 必须重绑为目标工作区 defaultEnvironmentId。
      const envChange = records.find((r) => r.type === 'environment/change')
      assert.ok(envChange, '缺少 environment/change 事件')
      assert.equal(
        envChange.data?.id,
        targetEnvId,
        `environment/change.data.id 未重绑为目标 defaultEnvironmentId（期望=${targetEnvId}，实际=${envChange.data?.id}）`,
      )
      assert.equal(
        String(envChange.data?.id ?? '').includes('ws-canary-source'),
        false,
        'environment/change.data.id 仍残留源金丝雀',
      )
    }
    assert.ok(verifiedMainSession, '未在目标 sessions 目录找到导入的主会话文件')

    // 防线 ②（源绑定金丝雀残留扫描）+ 防线 ③（DSH_HOME 落盘文件差集）：必须在 finally 清理 dshHome 之前实跑。
    const runtimeAudit = auditRuntimeHome({
      dshHome,
      targetRoot,
      canary: 'ws-canary-source',
      canaryHost: 'ssh-ci-remote',
      expectVerbatimCanary: true,
      samePlatform: expectSource === process.platform || expectSource === 'local',
      ignoreRel: ['artifacts', 'imported-workspaces', 're-exported.dshpack'],
      allowOpenGaps: [],
    })
    const runtimeAuditPath = join(logDir, 'runtime-audit.json')
    writeFileSync(runtimeAuditPath, `${JSON.stringify(runtimeAudit, null, 2)}\n`, 'utf8')
    assert.equal(runtimeAudit.residueCount, 0, `防线 ② 检出结构化金丝雀残留: ${JSON.stringify(runtimeAudit.residues.slice(0, 3))}`)
    assert.equal(
      runtimeAudit.unclassifiedFiles.length,
      0,
      `防线 ③ 检出未归类落盘文件: ${runtimeAudit.unclassifiedFiles.join(', ')}`,
    )
    assert.equal(runtimeAudit.ok, true, `runtime audit 未通过: ${JSON.stringify({ violations: runtimeAudit.violations.slice(0, 3) })}`)
    assert.equal(
      runtimeAudit.exemptedGaps.length,
      0,
      `防线 ②/③ 仍有开放差项豁免: ${JSON.stringify(runtimeAudit.exemptedGaps)}`,
    )
    console.log(
      `[host-boot] runtime-audit OK: residueCount=${runtimeAudit.residueCount} violations=${runtimeAudit.violations.length} exemptedGaps=${runtimeAudit.exemptedGaps.length} unclassifiedFiles=${runtimeAudit.unclassifiedFiles.length} files=${runtimeAudit.footprint.counts.total}`,
    )

    console.log(
      `[host-boot] OK (${process.platform}, source=${expectSource || 'any'}, listed=${rowLines.length}, sessionsOnDisk=${sessionFiles.length})`,
    )
  } finally {
    rmSync(dshHome, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error('[host-boot] FAILED:', error)
  process.exit(1)
})
