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
import { createZip } from '../../src/core/zip-writer.js'
import { importPack } from '../../src/host/commands.js'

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

// ---- Commit 3（G-3 / G-5）：I-36 组织状态互斥原子合并（Host 与 CLI 同源一致） ----

function makeOrganizationFixture(dir, homeName) {
  const home = join(dir, homeName)
  const targetRoot = join(dir, 'target-' + homeName)
  const targetCwd = join(targetRoot, 'Team')
  const initial = {
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: true,
      workspaceIds: [],
      archivedSessionIds: ['s_keep_arc'],
      pinnedSessionIds: ['s_keep_pin', 's_skip_pin', 's_ow_clear'],
    },
    tables: { workspaces: {} },
  }
  return { home, targetRoot, targetCwd, initial }
}

function makeOrganizationPack() {
  const sourceCwd = '/src/Team'
  const definitions = [
    { id: 's_new_pin', pinned: true, archived: false },
    { id: 's_new_arc', pinned: false, archived: true },
    { id: 's_both', pinned: true, archived: true },
    { id: 's_ow_clear', pinned: false, archived: false },
    { id: 's_legacy' },
    // 目标既有且本次必须 skip（overwrite 策略下作为父缺失的子会话被谱系收敛降级为 skip）。
    { id: 's_skip_pin', pinned: false, parentSessionId: 'p_gone', origin: 'subagent' },
  ]
  const entries = []
  const sessions = []
  for (const definition of definitions) {
    const bytes = sessionBytes(definition.id, sourceCwd)
    const { pinned, archived, ...rest } = definition
    sessions.push({
      ...rest,
      title: definition.id,
      workspaceKey: 'w1',
      cwd: sourceCwd,
      messageCount: 2,
      sizeBytes: bytes.length,
      path: `sessions/${definition.id}/session.v4.jsonl.zstd`,
      ...(pinned !== undefined ? { pinned } : {}),
      ...(archived !== undefined ? { archived } : {}),
    })
    entries.push({ name: `sessions/${definition.id}/session.v4.jsonl.zstd`, data: bytes })
  }
  const manifest = buildManifest({
    platform: 'linux',
    dshVersion: 'i36',
    mode: 'sessions',
    sessions,
    workspaces: [
      {
        key: 'w1',
        title: 'Team',
        sourcePath: sourceCwd,
        sourcePlatform: 'linux',
        fileCount: 0,
        sizeBytes: 0,
        root: 'workspaces/w1/files',
      },
    ],
  })
  return {
    manifest,
    buffer: createZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
      ...entries,
    ]),
  }
}

async function seedOrganizationHome(dir, fixture, existingIds) {
  await mkdir(join(fixture.home, 'storages'), { recursive: true })
  await writeFile(
    join(fixture.home, 'storages', 'workspace.json'),
    JSON.stringify(fixture.initial, null, 2),
  )
  for (const id of existingIds) {
    const dirPath = join(
      fixture.home,
      'sessions',
      `--${projectKey(fixture.targetCwd).slice(2, -2)}--`,
      id,
    )
    await mkdir(dirPath, { recursive: true })
    await writeFile(join(dirPath, 'session.v4.jsonl.zstd'), sessionBytes(id, fixture.targetCwd))
  }
}

function normalizeOrganizationStorage(data) {
  const tables = data.tables.workspaces
  const workspaces = Object.values(tables)
    .map((workspace) => ({
      folder: workspace.path.split(/[\\/]/).pop(),
      title: workspace.title,
      sessionIds: workspace.sessionIds,
    }))
    .sort((a, b) => a.folder.localeCompare(b.folder))
  return {
    pinnedSessionIds: data.global.pinnedSessionIds,
    archivedSessionIds: data.global.archivedSessionIds,
    workspaceCount: data.global.workspaceIds.length,
    workspaces,
  }
}

test('I-36：Host 导入与 CLI import --overwrite 的组织状态互斥合并逐项一致且原子写入无残留', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-i36-'))
  try {
    const pack = makeOrganizationPack()
    const packPath = join(dir, 'i36.dshpack')
    await writeFile(packPath, pack.buffer)

    // ① Host 导入（sessionPolicy: 'overwrite'）
    const hostFixture = makeOrganizationFixture(dir, 'host-home')
    await seedOrganizationHome(dir, hostFixture, ['s_ow_clear', 's_skip_pin'])
    const hostResult = await importPack(
      {
        dshHome: hostFixture.home,
        platform: process.platform,
        workspaceRegistry: {
          list: () => [],
          create: async (path, title) => ({
            id: 'entity-' + title,
            path,
            title,
            attachSession: async () => {},
          }),
        },
      },
      packPath,
      hostFixture.targetRoot,
      { sessionPolicy: 'overwrite' },
    )
    assert.equal(hostResult.kind, 'success', hostResult.text)

    // ② CLI import --overwrite 独立夹具
    const cliFixture = makeOrganizationFixture(dir, 'cli-home')
    await seedOrganizationHome(dir, cliFixture, ['s_ow_clear', 's_skip_pin'])
    const cliResult = runCli([
      'import',
      '--home',
      cliFixture.home,
      '--pack',
      packPath,
      '--target',
      cliFixture.targetRoot,
      '--overwrite',
    ])
    assert.equal(cliResult.status, 0, cliResult.stderr + cliResult.stdout)

    const hostData = JSON.parse(
      await readFile(join(hostFixture.home, 'storages', 'workspace.json'), 'utf8'),
    )
    const cliData = JSON.parse(
      await readFile(join(cliFixture.home, 'storages', 'workspace.json'), 'utf8'),
    )

    for (const [label, data, fixture] of [
      ['host', hostData, hostFixture],
      ['cli', cliData, cliFixture],
    ]) {
      const { pinnedSessionIds, archivedSessionIds } = data.global
      assert.ok(pinnedSessionIds.includes('s_new_pin'), `${label}: s_new_pin 应置顶`)
      assert.equal(archivedSessionIds.includes('s_new_pin'), false)
      assert.ok(archivedSessionIds.includes('s_new_arc'), `${label}: s_new_arc 应归档`)
      assert.equal(pinnedSessionIds.includes('s_new_arc'), false)
      assert.ok(archivedSessionIds.includes('s_both'), `${label}: 归档优先`)
      assert.equal(pinnedSessionIds.includes('s_both'), false)
      assert.equal(pinnedSessionIds.includes('s_ow_clear'), false, `${label}: 覆盖清除置顶`)
      assert.equal(archivedSessionIds.includes('s_ow_clear'), false)
      assert.equal(pinnedSessionIds.includes('s_legacy'), false)
      assert.equal(archivedSessionIds.includes('s_legacy'), false)
      // 无关 / skip 会话的原成员关系逐项不变
      assert.ok(pinnedSessionIds.includes('s_keep_pin'))
      assert.equal(archivedSessionIds.includes('s_keep_pin'), false)
      assert.ok(archivedSessionIds.includes('s_keep_arc'))
      assert.equal(pinnedSessionIds.includes('s_keep_arc'), false)
      assert.ok(pinnedSessionIds.includes('s_skip_pin'), `${label}: skip 会话仍置顶`)
      assert.deepEqual(
        [...pinnedSessionIds].sort(),
        ['s_keep_pin', 's_new_pin', 's_skip_pin'],
        `${label}: pinnedSessionIds 只应含保留项与新置顶项`,
      )
      assert.deepEqual(
        [...archivedSessionIds].sort(),
        ['s_both', 's_keep_arc', 's_new_arc'],
        `${label}: archivedSessionIds 只应含保留项与新归档项`,
      )
      // s_both 仍在所属工作区 sessionIds 中；skip 会话不进入工作区成员
      assert.equal(data.global.workspaceIds.length, 1)
      const workspace = data.tables.workspaces[data.global.workspaceIds[0]]
      assert.equal(workspace.title, 'Team')
      assert.ok(workspace.sessionIds.includes('s_both'))
      assert.equal(workspace.sessionIds.includes('s_skip_pin'), false)
      assert.deepEqual(
        [...workspace.sessionIds].sort(),
        ['s_both', 's_legacy', 's_new_arc', 's_new_pin', 's_ow_clear'].sort(),
        `${label}: 仅写入集 W 进入工作区成员`,
      )
      // 原子写入：目录中无 .tmp-* 残留
      const storageFiles = await readdir(join(fixture.home, 'storages'))
      assert.equal(
        storageFiles.filter((name) => name.includes('.tmp-')).length,
        0,
        `${label}: 不应残留 .tmp-* 临时文件`,
      )
    }
    assert.deepEqual(
      normalizeOrganizationStorage(hostData),
      normalizeOrganizationStorage(cliData),
      'Host 与 CLI 的 workspace.json 两集合及工作区成员必须逐项相等',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

function sessionV4Bytes(id, cwd, { headerExtra = {}, events = [] } = {}) {
  const header = {
    type: 'session',
    version: 4,
    id,
    createdAt: 1700000000000,
    isSeeded: false,
    delegationDepth: 0,
    cwd,
    ...headerExtra,
  }
  const lines = [header, ...events]
  return Buffer.concat(lines.map((line) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(line)}\n`))))
}

async function writeSessionFile(home, id, cwd, bytes) {
  const dirPath = join(home, 'sessions', `--${projectKey(cwd).slice(2, -2)}--`, id)
  await mkdir(dirPath, { recursive: true })
  await writeFile(join(dirPath, 'session.v4.jsonl.zstd'), bytes)
}

async function writeWorkspaceStorage(home, { workspaces = [], pinned = [], archived = [] }) {
  await mkdir(join(home, 'storages'), { recursive: true })
  const tables = {}
  const ids = []
  for (const workspace of workspaces) {
    ids.push(workspace.id)
    tables[workspace.id] = {
      id: workspace.id,
      path: workspace.path,
      title: workspace.title,
      sessionIds: workspace.sessionIds ?? [],
    }
  }
  const data = {
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: true,
      workspaceIds: ids,
      pinnedSessionIds: pinned,
      archivedSessionIds: archived,
    },
    tables: { workspaces: tables },
  }
  const file = join(home, 'storages', 'workspace.json')
  await writeFile(file, JSON.stringify(data, null, 2))
  return { file, data }
}

function readZipManifest(buffer) {
  const { entries } = readZip(buffer)
  const names = entries.map((entry) => entry.name)
  const manifest = JSON.parse(entries.find((entry) => entry.name === 'manifest.json').data.toString())
  return { manifest, names }
}

test('E-24：CLI export 写出置顶/归档互斥归一化布尔值且不改写源 workspace.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-e24-cli-'))
  try {
    const home = join(dir, 'home')
    await mkdir(home, { recursive: true })
    const ids = ['s_pin', 's_arc', 's_norm', 's_both']
    for (const id of ids) {
      await writeSessionFile(home, id, '/p', sessionBytes(id, '/p'))
    }
    const { file, data } = await writeWorkspaceStorage(home, {
      workspaces: [{ id: 'w1', path: '/p', title: 'P', sessionIds: ids }],
      pinned: ['s_pin', 's_both'],
      archived: ['s_arc', 's_both'],
    })
    const before = await readFile(file, 'utf8')
    const out = join(dir, 'cli.dshpack')
    const result = runCli(['export', '--home', home, '--out', out])
    assert.equal(result.status, 0, result.stderr)
    const { manifest } = readZipManifest(await readFile(out))
    assert.equal(manifest.schemaVersion, 2)
    const byId = new Map(manifest.sessions.map((s) => [s.id, { pinned: s.pinned, archived: s.archived }]))
    assert.deepEqual(byId.get('s_pin'), { pinned: true, archived: false })
    assert.deepEqual(byId.get('s_arc'), { pinned: false, archived: true })
    assert.deepEqual(byId.get('s_norm'), { pinned: false, archived: false })
    assert.deepEqual(byId.get('s_both'), { pinned: false, archived: true })
    assert.equal(await readFile(file, 'utf8'), before, '导出不得改写源 workspace.json')
    assert.equal(data.global.pinnedSessionIds.length, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('C-02：CLI 默认导出含真实标题/组织状态/谱系/附件，workspace.json 缺失或损坏可降级', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-c02-'))
  try {
    const home = join(dir, 'home')
    await mkdir(home, { recursive: true })
    const digest = 'a'.repeat(64)
    const imagePath = join(home, 'attachments', 'v1', 'objects', 'aa', digest)
    await mkdir(join(home, 'attachments', 'v1', 'objects', 'aa'), { recursive: true })
    await writeFile(imagePath, 'img-bytes')
    const attachmentEvent = {
      type: 'user/message',
      data: {
        message: {
          content: [
            { type: 'image', attachment: { attachmentId: `sha256:${digest}`, mediaType: 'image/png', bytes: 9 } },
          ],
        },
      },
    }
    await writeSessionFile(
      home,
      'main',
      '/root/proj-a/sub',
      sessionV4Bytes('main', '/root/proj-a/sub', {
        events: [attachmentEvent],
      }),
    )
    await writeSessionFile(home, 'side', '/root/proj-a', sessionV4Bytes('side', '/root/proj-a', {
      headerExtra: { parentSession: 'main', origin: 'side' },
    }))
    await writeSessionFile(home, 'rewound', '/root/proj-a', sessionV4Bytes('rewound', '/root/proj-a', {
      headerExtra: { parentSession: 'main', origin: 'rewind' },
    }))
    await writeSessionFile(home, 'old', '/root/proj-b', sessionV4Bytes('old', '/root/proj-b', {
      headerExtra: { origin: 'rewind' },
    }))
    await writeWorkspaceStorage(home, {
      workspaces: [
        { id: 'w1', path: '/root/proj-a', title: 'Real Title', sessionIds: ['main', 'side'] },
        { id: 'w2', path: '/root/proj-b', title: 'Second', sessionIds: ['old'] },
      ],
      pinned: ['main'],
      archived: ['old'],
    })
    const out = join(dir, 'default.dshpack')
    const result = runCli(['export', '--home', home, '--out', out, '--sessions', 'main'])
    assert.equal(result.status, 0, result.stderr)
    const { manifest, names } = readZipManifest(await readFile(out))
    assert.equal(manifest.mode, 'sessions')
    assert.equal(names.filter((name) => name.startsWith('workspaces/')).length, 0)
    assert.deepEqual(manifest.workspaces.map((w) => ({ key: w.key, title: w.title, fileCount: w.fileCount, sizeBytes: w.sizeBytes })), [
      { key: 'ws-1', title: 'Real Title', fileCount: 0, sizeBytes: 0 },
    ])
    assert.equal(manifest.workspaces[0].title, 'Real Title', '已登记工作区必须保留真实 title 而非 basename')
    const byId = new Map(manifest.sessions.map((s) => [s.id, s]))
    assert.ok(byId.has('main'))
    assert.ok(byId.has('side'), 'side 子会话应自动连带')
    assert.equal(byId.has('old'), false, '未选中的无关会话不得拉入')
    assert.equal(byId.has('rewound'), false, 'origin=rewind 的子会话不得自动连带')
    assert.equal(byId.get('main').workspaceKey, 'ws-1')
    assert.equal(byId.get('main').pinned, true)
    assert.equal(byId.get('main').archived, false)
    assert.ok(byId.get('side').pinned === false && byId.get('side').archived === false)
    assert.ok(names.includes(`attachments/v1/objects/aa/${digest}`))
    assert.ok(manifest.attachments.some((a) => a.id === `sha256:${digest}`))

    // workspace.json 缺失：静默降级
    const missingHome = join(dir, 'home-missing')
    await mkdir(missingHome, { recursive: true })
    await writeSessionFile(missingHome, 'solo', '/root/standalone', sessionV4Bytes('solo', '/root/standalone'))
    const missingOut = join(dir, 'missing.dshpack')
    const missing = runCli(['export', '--home', missingHome, '--out', missingOut])
    assert.equal(missing.status, 0, missing.stderr)
    const missingManifest = readZipManifest(await readFile(missingOut)).manifest
    assert.deepEqual(missingManifest.sessions.map((s) => s.id), ['solo'])
    assert.equal(missingManifest.workspaces.length, 0)

    // workspace.json 损坏：明确中文降级告警，仍导出会话
    const corruptHome = join(dir, 'home-corrupt')
    await mkdir(join(corruptHome, 'storages'), { recursive: true })
    await writeSessionFile(corruptHome, 'solo', '/root/standalone', sessionV4Bytes('solo', '/root/standalone'))
    await writeFile(join(corruptHome, 'storages', 'workspace.json'), '{ not-valid-json')
    const corruptOut = join(dir, 'corrupt.dshpack')
    const corrupt = runCli(['export', '--home', corruptHome, '--out', corruptOut])
    assert.equal(corrupt.status, 0, corrupt.stderr)
    assert.match(corrupt.stderr, /workspace\.json/)
    assert.match(corrupt.stderr, /解析失败/)
    const corruptManifest = readZipManifest(await readFile(corruptOut)).manifest
    assert.deepEqual(corruptManifest.sessions.map((s) => s.id), ['solo'])
    assert.equal(corruptManifest.workspaces.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('E-10：CLI 默认导出附件，--no-attachments 显式关闭', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-e10-cli-'))
  try {
    const home = join(dir, 'home')
    await mkdir(home, { recursive: true })
    const digest = 'b'.repeat(64)
    const objectPath = join(home, 'attachments', 'v1', 'objects', 'bb', digest)
    await mkdir(join(home, 'attachments', 'v1', 'objects', 'bb'), { recursive: true })
    await writeFile(objectPath, 'img-bytes')
    await writeSessionFile(home, 's1', '/p', sessionV4Bytes('s1', '/p', {
      events: [
        {
          type: 'tool/result',
          data: { content: [{ type: 'image', attachment: { attachmentId: `sha256:${digest}`, mediaType: 'image/png', bytes: 9 } }] },
        },
      ],
    }))
    const onOut = join(dir, 'on.dshpack')
    const on = runCli(['export', '--home', home, '--out', onOut])
    assert.equal(on.status, 0, on.stderr)
    const onZip = readZipManifest(await readFile(onOut))
    assert.equal(onZip.manifest.attachments.length, 1)
    assert.ok(onZip.names.includes(`attachments/v1/objects/bb/${digest}`))

    const offOut = join(dir, 'off.dshpack')
    const off = runCli(['export', '--home', home, '--out', offOut, '--no-attachments'])
    assert.equal(off.status, 0, off.stderr)
    assert.match(off.stdout, /已关闭附件导出/)
    const offZip = readZipManifest(await readFile(offOut))
    assert.equal(offZip.manifest.attachments.length, 0)
    assert.equal(offZip.names.filter((name) => name.startsWith('attachments/')).length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('C-03：同一 DSH_HOME 下 Host 导出与 CLI --include-files 语义闭包一致', async () => {
  const { exportAllSessions } = await import('../../src/host/commands.js')
  const { realpath } = await import('node:fs/promises')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-c03-'))
  try {
    const home = join(dir, 'home')
    const projectRoot = join(dir, 'proj-a')
    await mkdir(join(projectRoot, 'sub'), { recursive: true })
    await mkdir(home, { recursive: true })
    await writeFile(join(projectRoot, 'a.txt'), 'alpha')
    await writeFile(join(projectRoot, 'sub', 'b.txt'), 'beta')
    const canonicalProject = await realpath(projectRoot)
    const digest = 'c'.repeat(64)
    await mkdir(join(home, 'attachments', 'v1', 'objects', 'cc'), { recursive: true })
    await writeFile(join(home, 'attachments', 'v1', 'objects', 'cc', digest), 'img-bytes')
    const bytes = sessionV4Bytes('main', join(canonicalProject, 'sub'), {
      events: [
        {
          type: 'user/message',
          data: { message: { content: [{ type: 'image', attachment: { attachmentId: `sha256:${digest}`, mediaType: 'image/png', bytes: 9 } }] } },
        },
      ],
    })
    await writeSessionFile(home, 'main', join(canonicalProject, 'sub'), bytes)
    const { file } = await writeWorkspaceStorage(home, {
      workspaces: [{ id: 'w1', path: canonicalProject, title: 'Alpha', sessionIds: ['main'] }],
      pinned: ['main'],
    })
    await readFile(file)
    const deps = {
      workspaceRegistry: {
        list: () => [{ id: 'w1', path: canonicalProject, title: 'Alpha', sessionIds: ['main'] }],
        create: async (path, title) => ({ id: `id-${path}`, path, title }),
      },
      sessionPersistence: {
        list: async () => [
          {
            header: { id: 'main', cwd: join(canonicalProject, 'sub'), createdAt: 1 },
            sizeBytes: bytes.length,
            location: { kind: 'jsonl', path: join(home, 'sessions', `--${projectKey(join(canonicalProject, 'sub')).slice(2, -2)}--`, 'main', 'session.v4.jsonl.zstd') },
          },
        ],
      },
      sessionQuery: undefined,
      dshHome: home,
      platform: process.platform,
      dshVersion: 'test',
    }
    const uiPack = join(dir, 'ui.dshpack')
    const hostResult = await exportAllSessions(deps, uiPack, [], true)
    assert.equal(hostResult.kind, 'success', hostResult.text)
    const cliPack = join(dir, 'cli.dshpack')
    const cliResult = runCli(['export', '--home', home, '--out', cliPack, '--include-files'])
    assert.equal(cliResult.status, 0, cliResult.stderr)

    const ui = readZipManifest(await readFile(uiPack))
    const cli = readZipManifest(await readFile(cliPack))
    assert.deepEqual(ui.manifest.sessions.map((s) => ({ id: s.id, workspaceKey: s.workspaceKey, pinned: s.pinned, archived: s.archived })).sort((a, b) => a.id.localeCompare(b.id)), cli.manifest.sessions.map((s) => ({ id: s.id, workspaceKey: s.workspaceKey, pinned: s.pinned, archived: s.archived })).sort((a, b) => a.id.localeCompare(b.id)))
    const wsSummary = (m) => m.workspaces.map((w) => ({ key: w.key, title: w.title, fileCount: w.fileCount, sizeBytes: w.sizeBytes }))
    assert.deepEqual(wsSummary(ui.manifest), wsSummary(cli.manifest))
    const attachmentIds = (m) => m.attachments.map((a) => a.id).sort()
    assert.deepEqual(attachmentIds(ui.manifest), attachmentIds(cli.manifest))
    assert.deepEqual([...ui.names].sort(), [...cli.names].sort())
    assert.ok(ui.names.some((name) => /^workspaces\/ws-1\/files\/a\.txt$/.test(name)))
    const aEntry = readZip(await readFile(uiPack)).entries.find((e) => e.name === 'workspaces/ws-1/files/a.txt')
    assert.equal(aEntry.data.toString(), 'alpha')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ADR-0027：CLI v3 多目录工作区 export/import（含 environment/change 单遍对齐、--no-extra-dirs 与 ~deleting- 过滤）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cli-v3-'))
  try {
    const srcHome = join(dir, 'src-home')
    const mainDir = join(dir, 'src-main')
    const extraDir = join(dir, 'src-extra')
    await mkdir(join(srcHome, 'storages'), { recursive: true })
    await mkdir(mainDir, { recursive: true })
    await mkdir(extraDir, { recursive: true })
    await writeFile(join(mainDir, 'app.js'), 'main-app')
    await writeFile(join(extraDir, 'lib.js'), 'extra-lib')

    const srcEnvId = 'env-cli-src-001'
    const header = {
      type: 'session',
      version: 4,
      id: 's-cli-v3',
      createdAt: 1700000000000,
      isSeeded: false,
      delegationDepth: 0,
      cwd: mainDir,
    }
    const sessionBuf = Buffer.concat([
      zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`)),
      zlib.zstdCompressSync(
        Buffer.from(`${JSON.stringify({ type: 'environment/change', seq: 1, data: { id: srcEnvId } })}\n`),
      ),
    ])
    const projKey = projectKey(mainDir)
    const sDir = join(srcHome, 'sessions', projKey, 's-cli-v3')
    await mkdir(sDir, { recursive: true })
    await writeFile(join(sDir, 'session.v4.jsonl.zstd'), sessionBuf)

    // 注入 ~deleting- 残留目录：CLI export 必须忽略它
    const delDir = join(srcHome, 'sessions', projKey, 's-ghost~deleting-999')
    await mkdir(delDir, { recursive: true })
    await writeFile(
      join(delDir, 'session.v4.jsonl.zstd'),
      sessionBytes('s-ghost', mainDir),
    )

    await writeFile(
      join(srcHome, 'storages', 'workspace.json'),
      JSON.stringify({
        unit: { name: 'workspace', version: 3 },
        global: { initialized: true, workspaceIds: ['w-v3'], archivedSessionIds: [], pinnedSessionIds: [] },
        tables: {
          workspaces: {
            'w-v3': { title: 'V3Proj', defaultEnvironmentId: srcEnvId, sessionIds: ['s-cli-v3'], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
          },
          environments: {
            [srcEnvId]: {
              resources: [{ kind: 'dir', path: mainDir }, { kind: 'dir', path: extraDir }],
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          },
        },
      }),
    )

    const packPath = join(dir, 'v3.dshpack')
    const exp = runCli(['export', '--home', srcHome, '--out', packPath, '--include-files'])
    assert.equal(exp.status, 0, exp.stderr)
    const packZip = readZip(await readFile(packPath))
    const manifest = JSON.parse(packZip.entries.find((e) => e.name === 'manifest.json').data.toString('utf8'))
    assert.deepEqual(manifest.sessions.map((s) => s.id), ['s-cli-v3'])
    assert.equal(manifest.workspaces[0].extraDirectories.length, 1)
    assert.ok(packZip.entries.some((e) => e.name === 'workspaces/ws-1/extra/0/files/lib.js'))

    // --no-extra-dirs 不应包含附加目录
    const noExtraPack = join(dir, 'v3-no-extra.dshpack')
    const expNoExtra = runCli(['export', '--home', srcHome, '--out', noExtraPack, '--include-files', '--no-extra-dirs'])
    assert.equal(expNoExtra.status, 0, expNoExtra.stderr)
    const noExtraZip = readZip(await readFile(noExtraPack))
    assert.equal(noExtraZip.entries.some((e) => e.name.includes('/extra/')), false)

    // CLI import 到全新 v3 workspace.json
    const dstHome = join(dir, 'dst-home')
    const dstTarget = join(dir, 'dst-target')
    await mkdir(join(dstHome, 'storages'), { recursive: true })
    await mkdir(dstTarget, { recursive: true })
    await writeFile(
      join(dstHome, 'storages', 'workspace.json'),
      JSON.stringify({
        unit: { name: 'workspace', version: 3 },
        global: { initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] },
        tables: { workspaces: {}, environments: {} },
      }),
    )
    const imp = runCli(['import', '--home', dstHome, '--pack', packPath, '--target', dstTarget])
    assert.equal(imp.status, 0, imp.stderr)
    const dstStorage = JSON.parse(await readFile(join(dstHome, 'storages', 'workspace.json'), 'utf8'))
    assert.equal(dstStorage.unit.version, 3)
    const wsId = dstStorage.global.workspaceIds[0]
    const wsEntry = dstStorage.tables.workspaces[wsId]
    assert.equal(wsEntry.path, undefined, 'v3 workspace 记录不得写入旧 path 字段')
    const envId = wsEntry.defaultEnvironmentId
    assert.notEqual(envId, srcEnvId)
    assert.equal(dstStorage.tables.environments[envId].resources.length, 2)
    assert.equal(await readFile(join(dstTarget, 'src-extra', 'lib.js'), 'utf8'), 'extra-lib')

    // 会话中的 environment/change.data.id 必须精确等于目标 workspace.json 的 defaultEnvironmentId
    const importedProjects = await readdir(join(dstHome, 'sessions'))
    const logPath = join(dstHome, 'sessions', importedProjects[0], 's-cli-v3', 'session.v4.jsonl.zstd')
    const logBuf = await readFile(logPath)
    const frames = scanFrames(logBuf)
    const eventLines = frames.slice(1).flatMap((f) => zlib.zstdDecompressSync(logBuf.subarray(f.start, f.end)).toString('utf8').split('\n').filter(Boolean))
    const envEvent = eventLines.map((l) => JSON.parse(l)).find((e) => e.type === 'environment/change')
    assert.equal(envEvent.data.id, envId)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
