import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import zlib from 'node:zlib'
import { mkdtemp, rm, mkdir, readdir, writeFile, readFile, stat, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

import { buildManifest, buildPackToFile } from '../../src/core/export-pack.js'
import { planExport } from '../../src/core/plan-export.js'
import { readZip } from '../../src/core/zip-reader.js'
import { projectKey } from '../../src/core/paths.js'
import { scanFrames } from '../../src/core/zstd-frames.js'

const CLI = fileURLToPath(new URL('../../src/cli/index.js', import.meta.url))

function sessionBytes(id, cwd) {
  const header = {
    type: 'session',
    version: 4,
    id,
    createdAt: 1700000000000,
    isSeeded: false,
    delegationDepth: 0,
    cwd,
  }
  return Buffer.concat([
    zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`)),
    zlib.zstdCompressSync(Buffer.from('{"type":"turn/start","seq":0}\n')),
    zlib.zstdCompressSync(Buffer.from('{"type":"turn/end","seq":1}\n')),
  ])
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' })
}

async function makeHome(dir, { sessions = [], workspaceRegistry = false } = {}) {
  const home = join(dir, 'home')
  await mkdir(home, { recursive: true })
  if (workspaceRegistry) {
    await mkdir(join(home, 'storages'), { recursive: true })
    await writeFile(
      join(home, 'storages', 'workspace.json'),
      JSON.stringify(
        {
          unit: { name: 'workspace', version: 2 },
          global: {
            initialized: true,
            workspaceIds: [],
            archivedSessionIds: [],
            pinnedSessionIds: [],
          },
          tables: { workspaces: {} },
        },
        null,
        2,
      ),
    )
  }
  for (const session of sessions) {
    const dirPath = join(home, 'sessions', `--${projectKey(session.cwd).slice(2, -2)}--`, session.id)
    await mkdir(dirPath, { recursive: true })
    await writeFile(join(dirPath, 'session.v4.jsonl.zstd'), sessionBytes(session.id, session.cwd))
  }
  return home
}

async function makeImportPack(dir, sessionId = 'session-cli-2') {
  const targetRoot = join(dir, 'imported')
  const sourceSession = join(dir, `src-${sessionId}.zstd`)
  const bytes = sessionBytes(sessionId, 'F:\\Proj')
  await writeFile(sourceSession, bytes)
  const sourceFile = join(dir, 'a.txt')
  await writeFile(sourceFile, 'hello')

  const plan = planExport({
    sessions: [{ packPath: `sessions/${sessionId}/session.v4.jsonl.zstd`, sizeBytes: bytes.length }],
    workspaces: [{ key: 'ws-1', files: [{ relPath: 'a.txt', size: 5 }] }],
    includeFiles: true,
  })
  const manifest = buildManifest({
    platform: 'win32',
    dshVersion: 'cli',
    mode: 'sessions+workspaces',
    sessions: [
      {
        id: sessionId,
        workspaceKey: 'ws-1',
        cwd: 'F:\\Proj',
        messageCount: 2,
        sizeBytes: bytes.length,
        path: `sessions/${sessionId}/session.v4.jsonl.zstd`,
      },
    ],
    workspaces: [
      {
        key: 'ws-1',
        title: 'Proj',
        sourcePath: 'F:\\Proj',
        sourcePlatform: 'win32',
        fileCount: 1,
        sizeBytes: 5,
        root: 'workspaces/ws-1/files',
      },
    ],
  })
  const pack = join(dir, 'in.dshpack')
  await buildPackToFile({
    plan,
    sourcePaths: {
      [`sessions/${sessionId}/session.v4.jsonl.zstd`]: sourceSession,
      'workspaces/ws-1/files/a.txt': sourceFile,
    },
    manifest,
    outputPath: pack,
  })
  return { targetRoot, sessionId, pack }
}

test('CLI export 从 DSH_HOME 生成可读包', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cli-'))
  try {
    const home = await makeHome(dir, { sessions: [{ id: 'session-cli-1', cwd: '/p' }] })
    const out = join(dir, 'pack.dshpack')
    const result = runCli(['export', '--home', home, '--out', out])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /已导出 1 个对话/)

    const { entries } = readZip(await readFile(out))
    const names = entries.map((entry) => entry.name)
    assert.ok(names.includes('manifest.json'))
    assert.ok(names.some((name) => name.startsWith('sessions/session-cli-1/')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI import 写回会话并更新 workspace.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cli-'))
  try {
    const { targetRoot, sessionId, pack } = await makeImportPack(dir)

    const home = await makeHome(dir, { workspaceRegistry: true })
    const result = runCli([
      'import',
      '--home',
      home,
      '--pack',
      pack,
      '--target',
      targetRoot,
    ])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /已导入 1 个对话/)
    assert.match(result.stdout, /workspace.json 已更新/)

    const importedWorkspaceFile = join(targetRoot, 'Proj', 'a.txt')
    assert.equal(await readFile(importedWorkspaceFile, 'utf8'), 'hello')

    const registry = JSON.parse(await readFile(join(home, 'storages', 'workspace.json'), 'utf8'))
    const ids = registry.global.workspaceIds
    assert.equal(ids.length, 1)
    const workspace = registry.tables.workspaces[ids[0]]
    assert.equal(workspace.title, 'Proj')
    assert.ok(workspace.sessionIds.includes(sessionId))

    const sessionsRoot = join(home, 'sessions')
    const dirs = await readdirRecursive(sessionsRoot)
    assert.ok(dirs.some((entry) => entry.endsWith('session.v4.jsonl.zstd')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI import 按文件系统大小写规则匹配已有工作区', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cli-'))
  try {
    // 探测当前临时目录所在卷是否大小写不敏感（Windows / 默认 macOS APFS 为 true，Linux 为 false）。
    const probe = join(dir, 'CaseProbe')
    await mkdir(probe)
    let caseInsensitive = process.platform === 'win32'
    if (!caseInsensitive) {
      try {
        await readFile(join(dir, 'caseprobe'))
      } catch (error) {
        caseInsensitive = error?.code === 'EISDIR'
      }
    }
    await rm(probe, { recursive: true, force: true })

    const { targetRoot, sessionId, pack } = await makeImportPack(dir, 'session-cli-case')
    const home = await makeHome(dir, { workspaceRegistry: true })
    const registryPath = join(home, 'storages', 'workspace.json')
    const registry = JSON.parse(await readFile(registryPath, 'utf8'))
    const existingPath =
      process.platform === 'win32'
        ? join(targetRoot, 'Proj').toLowerCase().replace(/\\/g, '/') + '/'
        : join(targetRoot, 'proj')
    registry.global.workspaceIds.push('ws-existing')
    registry.tables.workspaces['ws-existing'] = {
      path: existingPath,
      title: 'Proj',
      sessionIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    await writeFile(registryPath, JSON.stringify(registry, null, 2))

    const result = runCli([
      'import',
      '--home',
      home,
      '--pack',
      pack,
      '--target',
      targetRoot,
    ])
    assert.equal(result.status, 0, result.stderr)

    const updated = JSON.parse(await readFile(registryPath, 'utf8'))
    if (caseInsensitive) {
      assert.deepEqual(updated.global.workspaceIds, ['ws-existing'])
      assert.equal(updated.tables.workspaces['ws-existing'].path, existingPath)
      assert.ok(updated.tables.workspaces['ws-existing'].sessionIds.includes(sessionId))
    } else {
      assert.equal(updated.global.workspaceIds.length, 2)
      assert.deepEqual(updated.tables.workspaces['ws-existing'].sessionIds, [])
      const addedId = updated.global.workspaceIds.find((item) => item !== 'ws-existing')
      assert.ok(addedId)
      assert.equal(updated.tables.workspaces[addedId].path, join(targetRoot, 'Proj'))
      assert.ok(updated.tables.workspaces[addedId].sessionIds.includes(sessionId))
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function readdirRecursive(root) {
  const out = []
  const entries = await (await import('node:fs/promises')).readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) out.push(...(await readdirRecursive(full)))
    else out.push(full)
  }
  return out
}

test('CLI 缺少参数时返回非零并给出提示', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cli-'))
  try {
    const result = runCli(['export', '--out', join(dir, 'x.dshpack')])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /--home/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI 工作区导出/导入按包内 mode 恢复文件权限（ADR-0016 B1）', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cli-'))
  try {
    const ws = join(dir, 'ws-modes')
    await mkdir(ws, { recursive: true })
    await writeFile(join(ws, 'private.txt'), 's')
    await chmod(join(ws, 'private.txt'), 0o600)
    await writeFile(join(ws, 'plain.txt'), 'p')
    await chmod(join(ws, 'plain.txt'), 0o644)
    await writeFile(join(ws, 'run.sh'), '#!/bin/sh\n')
    await chmod(join(ws, 'run.sh'), 0o755)

    const home = await makeHome(dir)
    const pack = join(dir, 'ws.dshpack')
    const exported = runCli(['export', '--home', home, '--out', pack, '--workspace', ws])
    assert.equal(exported.status, 0, exported.stderr)

    const target = join(dir, 'target')
    const imported = runCli(['import', '--home', home, '--pack', pack, '--target', target])
    assert.equal(imported.status, 0, imported.stderr)
    assert.match(imported.stdout, /恢复权限 3 个/)

    const perms = async (name) => (await stat(join(target, 'ws-modes', name))).mode & 0o777
    assert.equal(await perms('private.txt'), 0o600)
    assert.equal(await perms('plain.txt'), 0o644)
    assert.equal(await perms('run.sh'), 0o755)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI repair 修复已导入会话的失效绝对路径', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cli-'))
  try {
    const home = await makeHome(dir)
    const cwd = join(home, 'zmediakit-repair')
    await mkdir(join(cwd, 'docs'), { recursive: true })
    await writeFile(join(cwd, 'docs', 'a.md'), 'x')
    await writeFile(join(cwd, 'AGENTS.md'), 'y')
    const sessionDir = join(home, 'sessions', '--proj--', 'session-1')
    await mkdir(sessionDir, { recursive: true })
    const header = {
      type: 'session',
      version: 4,
      id: 'session-1',
      createdAt: 1700000000000,
      isSeeded: false,
      delegationDepth: 0,
      cwd,
    }
    const events = [
      {
        type: 'deliverables/presented',
        seq: 1,
        data: {
          files: [{ path: 'F:\\\\proj\\\\docs\\\\a.md' }, { path: 'F:\\\\proj\\\\AGENTS.md' }],
        },
      },
      { type: 'tool/result', seq: 2, data: { meta: { cwd: 'F:\\\\proj' } } },
      { type: 'permission/preset', seq: 3, data: { preset: 'auto' } },
      { type: 'sandbox/mode', seq: 4, data: { mode: 'danger-full-access' } },
      { type: 'turn/end', seq: 5 },
    ]
    const file = join(sessionDir, 'session.v4.jsonl.zstd')
    await writeFile(
      file,
      Buffer.concat([
        zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`)),
        ...events.map((event) =>
          zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`)),
        ),
      ]),
    )

    const result = runCli(['repair', '--home', home, '--session', 'session-1'])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /修复 session-1: 改写 4 处/)
    const files = await readdir(sessionDir)
    assert.ok(files.some((name) => name.includes('.bak-')), '应写备份')

    const buffer = await readFile(file)
    const frames = scanFrames(buffer)
    const decoded = Buffer.concat(
      frames.map((frame) => zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end))),
    )
      .toString('utf8')
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line))
    const presented = decoded.find((event) => event.type === 'deliverables/presented')
    assert.deepEqual(
      presented.data.files.map((item) => item.path),
      ['docs/a.md', 'AGENTS.md'],
    )
    assert.equal(decoded.find((event) => event.type === 'tool/result').data.meta.cwd, cwd)
    assert.equal(decoded.find((event) => event.type === 'permission/preset').data.preset, 'workspace-write')
    assert.equal(decoded.find((event) => event.type === 'sandbox/mode').data.mode, 'workspace-write')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function markSqliteSession(home, id) {
  const segments = join(home, 'sessions', '.segments')
  await mkdir(segments, { recursive: true })
  const name = createHash('sha256').update(id).digest('hex')
  await writeFile(
    join(segments, `${name}.json`),
    JSON.stringify({ id, database: join(segments, 'sessions.sqlite') }),
  )
}

test('CLI export/repair 识别 SQLite 路由会话：跳过残留旧 JSONL、strict 拒绝并提示', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cli-'))
  try {
    const home = await makeHome(dir, { sessions: [{ id: 'session-sqlite', cwd: '/p' }] })
    await markSqliteSession(home, 'session-sqlite')
    const message =
      '检测到 1 个 SQLite 存储会话（sessions/.segments）；当前版本仅支持导出默认 JSONL 存储的对话'

    const onlySqlite = runCli([
      'export',
      '--home',
      home,
      '--out',
      join(dir, 'only-sqlite.dshpack'),
    ])
    assert.notEqual(onlySqlite.status, 0)
    assert.ok(onlySqlite.stderr.includes(message))

    // 残留旧 JSONL：repair 也跳过，不产生备份
    const repaired = runCli(['repair', '--home', home])
    assert.equal(repaired.status, 0, repaired.stderr)
    assert.match(repaired.stdout, /跳过 1 个 SQLite 存储会话（sessions\/\.segments）/)
    const sessionDir = join(home, 'sessions', '--p--', 'session-sqlite')
    const files = await readdir(sessionDir)
    assert.ok(!files.some((name) => name.includes('.bak-')))

    // 混入普通 JSONL 会话：默认导出其余会话并明确提示跳过
    const session2Dir = join(home, 'sessions', '--q--', 'session-jsonl')
    await mkdir(session2Dir, { recursive: true })
    await writeFile(
      join(session2Dir, 'session.v4.jsonl.zstd'),
      sessionBytes('session-jsonl', '/q'),
    )
    const mixed = runCli([
      'export',
      '--home',
      home,
      '--out',
      join(dir, 'mixed.dshpack'),
    ])
    assert.equal(mixed.status, 0, mixed.stderr)
    assert.match(mixed.stdout, /已跳过 1 个 SQLite 存储会话/)
    const { entries } = readZip(await readFile(join(dir, 'mixed.dshpack')))
    const names = entries.map((entry) => entry.name)
    assert.ok(names.includes('sessions/session-jsonl/session.v4.jsonl.zstd'))
    assert.ok(!names.includes('sessions/session-sqlite/session.v4.jsonl.zstd'))

    const strict = runCli([
      'export',
      '--home',
      home,
      '--out',
      join(dir, 'strict.dshpack'),
      '--strict',
    ])
    assert.notEqual(strict.status, 0)
    assert.ok(strict.stderr.includes(message))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI import 对 SQLite 托管会话默认跳过不写孤儿文件，--overwrite 写盘前拒绝', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cli-'))
  try {
    const { targetRoot, sessionId, pack } = await makeImportPack(dir, 'session-cli-sqlite')
    const home = await makeHome(dir)
    await markSqliteSession(home, sessionId)

    const skipped = runCli(['import', '--home', home, '--pack', pack, '--target', targetRoot])
    assert.equal(skipped.status, 0, skipped.stderr)
    assert.match(skipped.stdout, /已导入 0 个对话、跳过 1 个已存在/)
    const afterSkip = await readdirRecursive(join(home, 'sessions'))
    assert.ok(!afterSkip.some((entry) => entry.endsWith('session.v4.jsonl.zstd')))

    const overwritten = runCli([
      'import',
      '--home',
      home,
      '--pack',
      pack,
      '--target',
      targetRoot,
      '--overwrite',
    ])
    assert.notEqual(overwritten.status, 0)
    assert.match(
      overwritten.stderr,
      /对话 session-cli-sqlite 当前由 SQLite 存储托管，不支持文件级覆盖；请改用「跳过」策略。/,
    )
    const afterOverwrite = await readdirRecursive(join(home, 'sessions'))
    assert.ok(!afterOverwrite.some((entry) => entry.endsWith('session.v4.jsonl.zstd')))

    // 全新会话仍可正常写入 JSONL
    const fresh = await makeImportPack(dir, 'session-cli-fresh')
    const imported = runCli([
      'import',
      '--home',
      home,
      '--pack',
      fresh.pack,
      '--target',
      fresh.targetRoot,
    ])
    assert.equal(imported.status, 0, imported.stderr)
    assert.match(imported.stdout, /已导入 1 个对话/)
    const afterFresh = await readdirRecursive(join(home, 'sessions'))
    assert.ok(afterFresh.some((entry) => entry.includes('session-cli-fresh') && entry.endsWith('session.v4.jsonl.zstd')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('R-03：CLI repair --dry-run 零写入；真实 repair 归一化 auto 三件套并保留 data.host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cli-'))
  try {
    const home = await makeHome(dir)
    const cwd = join(home, 'zmediakit-repair')
    await mkdir(cwd, { recursive: true })
    const sessionDir = join(home, 'sessions', '--proj--', 'session-r03')
    await mkdir(sessionDir, { recursive: true })
    const header = {
      type: 'session',
      version: 4,
      id: 'session-r03',
      createdAt: 1700000000000,
      isSeeded: false,
      delegationDepth: 0,
      cwd,
    }
    const host = { id: 'ssh-prod', cwd: '/srv/app' }
    const events = [
      {
        type: 'working-directory/change',
        seq: 1,
        data: { cwd: '/old/machine/project/src' },
      },
      {
        type: 'workspace-root/change',
        seq: 2,
        data: { cwd: '/old/machine/project/src', host: { ...host } },
      },
      { type: 'tool/call', seq: 3, data: { meta: { cwd: '/old/machine/project' } } },
      { type: 'permission/preset', seq: 4, data: { preset: 'auto' } },
      { type: 'sandbox/mode', seq: 5, data: { mode: 'danger-full-access' } },
      { type: 'approval/policy', seq: 6, data: { policy: 'never' } },
      { type: 'user/message', seq: 7, data: { text: '历史正文 /old/machine/project/src 不得改写' } },
      { type: 'plugin:unknown/ext', seq: 8, data: { host } },
    ]
    const eventText = `${events.map((event) => JSON.stringify(event)).join('\n')}\n`
    const original = Buffer.concat([
      zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`)),
      zlib.zstdCompressSync(Buffer.from(eventText, 'utf8')),
    ])
    const file = join(sessionDir, 'session.v4.jsonl.zstd')
    await writeFile(file, original)

    // ① dry-run：退出码 0、零文件写入、零备份、stdout 列出待修复项
    const dry = runCli(['repair', '--home', home, '--session', 'session-r03', '--dry-run'])
    assert.equal(dry.status, 0, dry.stderr)
    assert.match(dry.stdout, /\[dry-run\] session-r03: 将改写 6 处/)
    assert.equal(Buffer.compare(await readFile(file), original), 0, 'dry-run 不得写文件')
    let files = await readdir(sessionDir)
    assert.equal(files.filter((name) => name.includes('.bak-')).length, 0, 'dry-run 不得生成 .bak-*')

    // ② 真实 repair
    const real = runCli(['repair', '--home', home, '--session', 'session-r03'])
    assert.equal(real.status, 0, real.stderr)
    assert.match(real.stdout, /修复 session-r03: 改写 6 处/)
    files = await readdir(sessionDir)
    assert.ok(files.some((name) => /\.bak-[^/\\]+$/.test(name)), '应生成至少一个 .bak-<stamp> 备份')

    const repaired = await readFile(file)
    const framesBefore = scanFrames(original)
    const framesAfter = scanFrames(repaired)
    assert.equal(framesAfter.length, framesBefore.length, '修复后事件帧数不变')
    const decode = (buffer) =>
      Buffer.concat(
        scanFrames(buffer).map((frame) =>
          zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end)),
        ),
      )
        .toString('utf8')
        .split('\n')
        .filter((line) => line.length > 0)
    const linesBefore = decode(original)
    const linesAfter = decode(repaired)
    assert.equal(linesAfter.length, linesBefore.length, '修复后事件行数不变')

    const parsed = linesAfter.map((line) => JSON.parse(line))
    const rootEvent = parsed.find((event) => event.type === 'workspace-root/change')
    assert.equal(rootEvent.data.cwd, cwd)
    assert.deepEqual(rootEvent.data.host, host, '本机原地修复必须保留非空 data.host')
    assert.equal(
      parsed.find((event) => event.type === 'working-directory/change').data.cwd,
      cwd,
    )
    assert.equal(parsed.find((event) => event.type === 'tool/call').data.meta.cwd, cwd)
    assert.equal(parsed.find((event) => event.type === 'permission/preset').data.preset, 'workspace-write')
    assert.equal(parsed.find((event) => event.type === 'sandbox/mode').data.mode, 'workspace-write')
    assert.equal(parsed.find((event) => event.type === 'approval/policy').data.policy, 'ask')

    // 历史正文与未知事件逐字节不变
    assert.equal(linesAfter[7], linesBefore[7])
    assert.equal(linesAfter[8], linesBefore[8])
    const pluginEvent = parsed.find((event) => event.type === 'plugin:unknown/ext')
    assert.deepEqual(pluginEvent.data.host, host)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
