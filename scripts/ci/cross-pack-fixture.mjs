#!/usr/bin/env node
/**
 * 跨平台 CI 交付态自检与真机 `.dshpack` 夹具生成器（零外部依赖）。
 *
 * 用法：
 *   node scripts/ci/cross-pack-fixture.mjs --out-dir <dir> [--label <win32|linux|darwin>]
 *
 * 完成两件事：
 * 1. 打包交付态验证（盲区 5）：
 *    - 执行 `npm pack --pack-destination <outDir>` 产出真实发布 `.tgz`；
 *    - 在仓库外的临时目录 `npm install --prefix <tmp>/pkg <tgz>`；
 *    - 校验发布包未混入 `tests/` 或 `scripts/`，且 `exports["."]` 与独立 CLI `bin`
 *      在脱离源码树后可正常执行一次 `export -> import -> repair --dry-run` 往返。
 * 2. 真机跨平台 `.dshpack` 夹具生成（盲区 2）：
 *    - 在当前操作系统真实文件系统（NTFS / ext4 / APFS）的一次性 `DSH_HOME` 中构造：
 *      - 含中文与空格路径的工作区目录；
 *      - POSIX 下额外写入 `?` 非法字符文件、`CON.txt` 保留名、`readme.txt`/`README.txt`
 *        大小写重名（若卷区分大小写）、`0o755` 可执行脚本及越界符号链接；
 *      - 合法 DSH 0.3.0 v4 多帧会话：主会话（含 `session/title`、`permission/preset: auto`、
 *        旧 `working-directory/change`、新 `workspace-root/change {cwd, host}`、
 *        `deliverables/presented` 绝对路径、`user/message`）+ `origin: 'side'` 侧栏子会话；
 *    - 调用已安装 `.tgz` 包内的生产函数 `exportAllSessions`（仅传主会话 id，验证 `side`
 *      自动连带）写出 `<outDir>/fixture-<label>.dshpack`，供另一平台的 `host-boot` 交叉导入。
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import zlib from 'node:zlib'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/**
 * 跨平台调用 npm（Windows 走 cmd.exe 包装 npm.cmd，避免 spawnSync EINVAL）。
 * @param {string[]} args
 * @param {{ cwd?: string }} [options]
 */
function runNpm(args, options = {}) {
  const cwd = options.cwd ?? REPO_ROOT
  const result =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
        })
      : spawnSync('npm', args, {
          cwd,
          encoding: 'utf8',
        })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `npm ${args.join(' ')} 失败 (exit=${result.status}):\n${result.stderr || result.stdout}`,
    )
  }
  return result
}

/**
 * 跨平台执行可执行文件或 .cmd shim。
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string }} [options]
 */
function runCommand(command, args, options = {}) {
  const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)
  const result = isCmd
    ? spawnSync('cmd.exe', ['/d', '/c', command, ...args], {
        cwd: options.cwd,
        encoding: 'utf8',
        windowsHide: true,
      })
    : spawnSync(command, args, {
        cwd: options.cwd,
        encoding: 'utf8',
        windowsHide: true,
      })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} 失败 (exit=${result.status}):\n${result.stderr || result.stdout}`,
    )
  }
  return result
}

/**
 * 将 header 与事件数组编码为合法 DSH v4 zstd 多帧会话字节。
 * @param {object} header
 * @param {object[]} events
 * @returns {Buffer}
 */
function encodeV4Session(header, events) {
  const headerFrame = zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`, 'utf8'))
  const bodyLines = events.map((event) => `${JSON.stringify(event)}\n`).join('')
  const bodyFrame = zlib.zstdCompressSync(Buffer.from(bodyLines, 'utf8'))
  return Buffer.concat([headerFrame, bodyFrame])
}

async function main() {
  const { values } = parseArgs({
    options: {
      'out-dir': { type: 'string' },
      label: { type: 'string' },
      'simulate-source-platform': { type: 'string' },
      'same-platform': { type: 'boolean' },
    },
    strict: true,
  })
  const outDir = resolve(values['out-dir'] ?? join(tmpdir(), 'dsh-pack-and-go-ci-out'))
  const simulatedPlatform = values['simulate-source-platform']
  const effectivePlatform = simulatedPlatform ?? process.platform
  const label = values.label ?? effectivePlatform
  // G-1 已销账：夹具恒用 auto，由导入侧统一归一化为 workspace-write。
  const presetMode = 'auto'
  mkdirSync(outDir, { recursive: true })

  const sandbox = mkdtempSync(join(tmpdir(), 'dsh-pack-and-go-e2e-pack-'))
  writeFileSync(join(sandbox, '.dsh-e2e-marker'), 'dsh-e2e\n', 'utf8')

  try {
    // 1. 生成真实发布 tarball 到 outDir（不污染仓库工作树）
    for (const old of readdirSync(outDir)) {
      if (old.endsWith('.tgz')) rmSync(join(outDir, old), { force: true })
    }
    runNpm(['pack', '--silent', '--pack-destination', outDir], { cwd: REPO_ROOT })
    const tgzName = readdirSync(outDir).find((name) => name.endsWith('.tgz'))
    assert.ok(tgzName, 'npm pack 未生成 .tgz 文件')
    const tgzPath = join(outDir, tgzName)
    console.log(`[ci-fixture] packed tarball: ${tgzPath} (${statSync(tgzPath).size} bytes)`)

    // 2. 脱离源码树安装 .tgz，核验 files 白名单、exports 与 bin shim
    const installPrefix = join(sandbox, 'pkg-install')
    mkdirSync(installPrefix, { recursive: true })
    writeFileSync(
      join(installPrefix, 'package.json'),
      JSON.stringify({ name: 'ci-pack-consumer', private: true }),
      'utf8',
    )
    runNpm(
      ['install', '--no-save', '--no-package-lock', '--no-audit', '--no-fund', tgzPath],
      { cwd: installPrefix },
    )

    const installedPkgRoot = join(installPrefix, 'node_modules', 'dsh-pack-and-go')
    assert.ok(existsSync(join(installedPkgRoot, 'cordis.patch.yml')), '缺少 cordis.patch.yml')
    assert.ok(existsSync(join(installedPkgRoot, 'src', 'host', 'index.js')), '缺少 host 入口')
    assert.ok(existsSync(join(installedPkgRoot, 'src', 'client', 'client.js')), '缺少 client 入口')
    assert.equal(existsSync(join(installedPkgRoot, 'tests')), false, '发布包不应包含 tests/')
    assert.equal(existsSync(join(installedPkgRoot, 'scripts')), false, '发布包不应包含 scripts/')

    const hostEntry = await import(
      pathToFileURL(join(installedPkgRoot, 'src', 'host', 'index.js')).href
    )
    assert.equal(hostEntry.name, 'dsh-pack-and-go')
    assert.equal(typeof hostEntry.apply, 'function')

    const binPath =
      process.platform === 'win32'
        ? join(installPrefix, 'node_modules', '.bin', 'dsh-pack-and-go.cmd')
        : join(installPrefix, 'node_modules', '.bin', 'dsh-pack-and-go')
    assert.ok(existsSync(binPath), `未找到已安装的 CLI shim: ${binPath}`)
    const helpOut = runCommand(binPath, ['--help'], { cwd: sandbox })
    assert.match(helpOut.stdout, /dsh-pack-and-go/)

    // 3. 用已安装的包模块在一次性 DSH_HOME 中构造全特征跨平台夹具
    const { sessionDir } = await import(
      pathToFileURL(join(installedPkgRoot, 'src', 'core', 'paths.js')).href
    )
    const { exportAllSessions } = await import(
      pathToFileURL(join(installedPkgRoot, 'src', 'host', 'commands.js')).href
    )
    const { readZip } = await import(
      pathToFileURL(join(installedPkgRoot, 'src', 'core', 'zip-reader.js')).href
    )

    const fixtureHome = join(sandbox, 'dsh-home')
    writeFileSync(join(sandbox, 'outside-secret.txt'), 'must-not-pack\n', 'utf8')
    // 源工作区目录名带金丝雀前缀 `ws-canary-source`：导入后任何结构化字段（含未来未知新事件）
    // 都不得残留它；历史正文（user/message）作为 VERBATIM 对照必须完整保留源路径。
    const wsPath = join(sandbox, 'ws-canary-source', '跨平台 项目')
    const wsExtraPath = join(sandbox, 'ws-canary-source', 'ws-extra-附加库')
    const srcEnvId = 'ws-canary-source-env-001'
    mkdirSync(join(wsPath, 'src'), { recursive: true })
    mkdirSync(join(wsPath, 'docs'), { recursive: true })
    mkdirSync(join(wsExtraPath, 'shared'), { recursive: true })
    writeFileSync(join(wsExtraPath, 'shared', 'helper.js'), 'export const extraHelper = true\n', 'utf8')
    writeFileSync(join(wsPath, 'README.md'), `# Cross-Platform Fixture (${label})\n`, 'utf8')
    writeFileSync(
      join(wsPath, 'src', 'app.js'),
      `export const originPlatform = ${JSON.stringify(process.platform)}\n`,
      'utf8',
    )

    if (process.platform !== 'win32') {
      mkdirSync(join(wsPath, 'scripts'), { recursive: true })
      const shPath = join(wsPath, 'scripts', 'run.sh')
      writeFileSync(shPath, '#!/usr/bin/env sh\necho ok\n', 'utf8')
      chmodSync(shPath, 0o755)

      // Windows 非法字符与保留设备名（供 Linux -> Windows 真机落盘净化验证）
      writeFileSync(join(wsPath, 'docs', 'report?2026.txt'), 'question-mark-file\n', 'utf8')
      writeFileSync(join(wsPath, 'docs', 'CON.txt'), 'reserved-device-name\n', 'utf8')

      // 若底层卷大小写敏感（Linux ext4），同时写入大小写冲突文件
      mkdirSync(join(wsPath, 'case'), { recursive: true })
      writeFileSync(join(wsPath, 'case', 'readme.txt'), 'lower\n', 'utf8')
      writeFileSync(join(wsPath, 'case', 'README.txt'), 'UPPER\n', 'utf8')

      // 越界符号链接：导出时应被安全跳过，绝不能打包进 .dshpack
      symlinkSync(join(sandbox, 'outside-secret.txt'), join(wsPath, 'escape-link'))
    }

    const mainId = `session-ci-main-${label}`
    const sideId = `session-ci-side-${label}`
    const appFilePath = join(wsPath, 'src', 'app.js')
    const srcSubdirPath = join(wsPath, 'src')

    const mainBytes = encodeV4Session(
      {
        type: 'session',
        version: 4,
        id: mainId,
        createdAt: 1700000002000,
        isSeeded: false,
        delegationDepth: 0,
        cwd: wsPath,
      },
      [
        {
          type: 'session/title',
          seq: 0,
          time: 1700000002100,
          data: {
            title: `CI Cross-Platform Main (${label})`,
            messageSeqs: [],
            source: { kind: 'user' },
          },
        },
        {
          type: 'permission/preset',
          seq: 1,
          time: 1700000002200,
          data: { preset: presetMode },
        },
        {
          type: 'working-directory/change',
          seq: 2,
          time: 1700000002300,
          data: { cwd: wsPath },
        },
        {
          type: 'workspace-root/change',
          seq: 3,
          time: 1700000002400,
          data: {
            cwd: srcSubdirPath,
            host: { id: 'ssh-ci-remote', cwd: '/srv/remote-only' },
          },
        },
        {
          type: 'turn/start',
          seq: 4,
          time: 1700000002500,
          data: { turn: 1 },
        },
        {
          type: 'user/message',
          seq: 5,
          time: 1700000002600,
          surfaceOp: 'append',
          data: {
            id: `msg-main-${label}`,
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: `Verify cross-platform pack from ${label}; source workspace: ${wsPath}` }],
          },
        },
        {
          type: 'deliverables/presented',
          seq: 6,
          time: 1700000002700,
          data: {
            files: [{ path: appFilePath, title: 'app.js' }],
          },
        },
        {
          type: 'turn/end',
          seq: 7,
          time: 1700000002800,
          data: { turn: 1, reason: { kind: 'interrupted' } },
        },
        {
          type: 'environment/change',
          seq: 8,
          time: 1700000002900,
          data: { id: srcEnvId },
        },
        {
          type: 'tool/call',
          seq: 9,
          time: 1700000002950,
          data: {
            id: `call-extra-${label}`,
            name: 'read',
            arguments: JSON.stringify({ path: join(wsExtraPath, 'shared', 'helper.js') }),
            meta: { cwd: wsExtraPath },
          },
        },
      ],
    )

    const sideBytes = encodeV4Session(
      {
        type: 'session',
        version: 4,
        id: sideId,
        createdAt: 1700000001000,
        isSeeded: false,
        delegationDepth: 0,
        cwd: wsPath,
        origin: 'side',
        parentSession: mainId,
      },
      [
        {
          type: 'session/title',
          seq: 0,
          time: 1700000001100,
          data: {
            title: `CI Side Session (${label})`,
            messageSeqs: [],
            source: { kind: 'user' },
          },
        },
        {
          type: 'turn/start',
          seq: 1,
          time: 1700000001200,
          data: { turn: 1 },
        },
        {
          type: 'user/message',
          seq: 2,
          time: 1700000001300,
          surfaceOp: 'append',
          data: {
            id: `msg-side-${label}`,
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'Side thread verification' }],
          },
        },
        {
          type: 'turn/end',
          seq: 3,
          time: 1700000001400,
          data: { turn: 1, reason: { kind: 'interrupted' } },
        },
      ],
    )

    const sessionRoot = join(fixtureHome, 'sessions')
    const mainDir = sessionDir(sessionRoot, wsPath, mainId)
    const sideDir = sessionDir(sessionRoot, wsPath, sideId)
    mkdirSync(mainDir, { recursive: true })
    mkdirSync(sideDir, { recursive: true })
    const mainFile = join(mainDir, 'session.v4.jsonl.zstd')
    const sideFile = join(sideDir, 'session.v4.jsonl.zstd')
    writeFileSync(mainFile, mainBytes)
    writeFileSync(sideFile, sideBytes)

    // 4. 先用已安装 CLI shim 跑一次脱离源码树的 export -> import -> repair --dry-run 冒烟
    const cliSmokePack = join(sandbox, 'cli-smoke.dshpack')
    const cliTargetHome = join(sandbox, 'cli-target-home')
    const cliTargetDir = join(sandbox, 'cli-target-ws')
    mkdirSync(cliTargetHome, { recursive: true })
    runCommand(binPath, ['export', '--home', fixtureHome, '--out', cliSmokePack], { cwd: sandbox })
    runCommand(
      binPath,
      ['import', '--home', cliTargetHome, '--pack', cliSmokePack, '--target', cliTargetDir],
      { cwd: sandbox },
    )
    runCommand(binPath, ['repair', '--home', cliTargetHome, '--dry-run'], { cwd: sandbox })
    console.log('[ci-fixture] out-of-tree CLI shim export/import/repair smoke passed')

    // 5. 生成带多目录工作区文件、environment/change 与 side 连带会话的跨平台 `.dshpack`
    const fixturePackPath = join(outDir, `fixture-${label}.dshpack`)
    const srcEnvs = new Map([
      [
        srcEnvId,
        {
          id: srcEnvId,
          resources: [
            { kind: 'dir', path: wsPath },
            { kind: 'dir', path: wsExtraPath },
          ],
        },
      ],
    ])
    const deps = {
      workspaceRegistry: {
        environments: {
          get: (id) => srcEnvs.get(id),
          mainDirectory: (id) => srcEnvs.get(id)?.resources?.[0]?.path,
        },
        list: () => [
          {
            id: 'ws-ci-1',
            title: '跨平台 项目',
            defaultEnvironmentId: srcEnvId,
            sessionIds: [mainId, sideId],
          },
        ],
      },
      sessionPersistence: {
        list: async () => [
          {
            header: {
              id: mainId,
              cwd: wsPath,
              createdAt: 1700000002000,
              version: 4,
              isSeeded: false,
              delegationDepth: 0,
            },
            sizeBytes: mainBytes.length,
            eventCount: 10,
            location: { kind: 'jsonl', path: mainFile },
          },
          {
            header: {
              id: sideId,
              cwd: wsPath,
              createdAt: 1700000001000,
              version: 4,
              isSeeded: false,
              delegationDepth: 0,
              origin: 'side',
              parentSession: mainId,
            },
            sizeBytes: sideBytes.length,
            eventCount: 4,
            location: { kind: 'jsonl', path: sideFile },
          },
        ],
      },
      dshHome: fixtureHome,
      platform: effectivePlatform,
      dshVersion: '0.4.0-rc.1',
    }

    // 只传 mainId：验证 origin='side' 被自动 fork 连带进包，且附加目录被完整打包
    const exported = await exportAllSessions(deps, fixturePackPath, [mainId], true)
    assert.equal(exported.kind, 'success', `夹具导出失败: ${exported.text}`)

    const zipEntries = readZip(readFileSync(fixturePackPath)).entries.map((entry) => entry.name)
    assert.ok(zipEntries.includes(`sessions/${mainId}/session.v4.jsonl.zstd`), '缺少主会话条目')
    assert.ok(
      zipEntries.includes(`sessions/${sideId}/session.v4.jsonl.zstd`),
      'side 子会话未被自动连带导出',
    )
    assert.ok(
      zipEntries.includes('workspaces/ws-1/extra/0/files/shared/helper.js'),
      '缺少工作区附加目录文件 workspaces/ws-1/extra/0/files/shared/helper.js',
    )
    assert.equal(
      zipEntries.some((name) => name.includes('escape-link') || name.includes('outside-secret')),
      false,
      '越界符号链接不应进入迁移包',
    )
    console.log(
      `[ci-fixture] generated ${fixturePackPath} (${statSync(fixturePackPath).size} bytes, ${zipEntries.length} entries)`,
    )
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error('[ci-fixture] FAILED:', error)
  process.exit(1)
})
