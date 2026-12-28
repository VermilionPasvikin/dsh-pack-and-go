import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { mkdtemp, rm, mkdir, stat, writeFile, readFile, readdir, symlink } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  parseMoverArgs,
  exportAllSessions,
  exportWorkspacesOnly,
  importPack,
  handleMover,
  createMoverCommand,
  resolveExportTarget,
  listCatalog,
  measureWorkspaces,
  inspectPack,
  scanExistingSessionIds,
} from '../../src/host/commands.js'
import { repairWorkspaceGrouping } from '../../src/host/index.js'
import { buildManifest, buildPackToFile } from '../../src/core/export-pack.js'
import { readZip } from '../../src/core/zip-reader.js'
import { scanFrames } from '../../src/core/zstd-frames.js'
import { sessionDir } from '../../src/core/paths.js'
import { scanWorkspace } from '../../src/core/scan.js'

function makeSessionBytes(id = 's1', cwd = '/p') {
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
  ])
}

async function makeDeps(dir, sessionFile, bytes) {
  return {
    workspaceRegistry: {
      list: () => [{ id: 'w1', path: '/p', title: 'P', sessionIds: ['s1'] }],
      create: async (path, title) => ({ id: `id-${path}`, path, title }),
    },
    sessionPersistence: {
      list: async () => [
        {
          header: { id: 's1', cwd: '/p', createdAt: 1 },
          sizeBytes: bytes.length,
          location: { kind: 'jsonl', path: sessionFile },
        },
      ],
      create: async () => ({
        append: async () => {},
        flush: async () => {},
        close: async () => {},
      }),
    },
    sessionController: {
      fork: async () => ({ sessionId: 'session-forked-1' }),
    },
    sessionQuery: undefined,
    dshHome: join(dir, 'home'),
    platform: 'linux',
    dshVersion: 'test',
  }
}

test('parseMoverArgs 兼容 /mover 前缀与引号路径', () => {
  assert.deepEqual(parseMoverArgs('export /tmp/a.dshpack'), ['export', '/tmp/a.dshpack'])
  assert.deepEqual(parseMoverArgs('/mover import /tmp/a.dshpack /tmp/t'), [
    'import',
    '/tmp/a.dshpack',
    '/tmp/t',
  ])
  assert.deepEqual(parseMoverArgs('export "C:\\My Files\\a.dshpack" s1 s2'), [
    'export',
    'C:\\My Files\\a.dshpack',
    's1',
    's2',
  ])
  assert.deepEqual(parseMoverArgs('   '), [])
})

test('export 生成可读包', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const out = join(dir, 'out.dshpack')
    const result = await exportAllSessions(deps, out)
    assert.equal(result.kind, 'success')
    assert.match(result.text, /已导出 1 个对话/)

    const { entries } = readZip(await readFile(out))
    const names = entries.map((entry) => entry.name)
    assert.ok(names.includes('manifest.json'))
    assert.ok(names.includes('sessions/s1/session.v4.jsonl.zstd'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function makeSqliteDeps(dir, jsonl = [], sqlite = []) {
  const entries = []
  for (const spec of jsonl) {
    const bytes = makeSessionBytes(spec.id, spec.cwd ?? '/p')
    const file = join(dir, `${spec.id}.v4.jsonl.zstd`)
    await writeFile(file, bytes)
    entries.push({
      header: { id: spec.id, cwd: spec.cwd ?? '/p', createdAt: 1 },
      sizeBytes: bytes.length,
      location: { kind: 'jsonl', path: file },
      file,
      bytes,
    })
  }
  for (const spec of sqlite) {
    entries.push({
      header: { id: spec.id, cwd: spec.cwd ?? '/p', createdAt: 2 },
      // 无 location.path：模拟 SQLite 等非 JSONL 持久化后端
    })
  }
  const deps = {
    workspaceRegistry: {
      list: () => [{ id: 'w1', path: '/p', title: 'P', sessionIds: [...jsonl, ...sqlite].map((s) => s.id) }],
      create: async (path, title) => ({ id: `id-${path}`, path, title }),
    },
    sessionPersistence: { list: async () => entries },
    sessionQuery: undefined,
    dshHome: join(dir, 'home'),
    platform: 'linux',
    dshVersion: 'test',
  }
  return { deps, entries }
}

test('非 JSONL（SQLite）会话：全部选中报错、混选默认跳过并提示、strict 中止', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const { deps } = await makeSqliteDeps(dir, [{ id: 's1' }], [{ id: 's2' }])
    const message = '所选 1 个对话采用非 JSONL 存储（如 SQLite），当前版本仅支持导出默认 JSONL 存储的对话。'

    const onlySqlite = await exportAllSessions(deps, join(dir, 'only-sqlite.dshpack'), ['s2'])
    assert.equal(onlySqlite.kind, 'error')
    assert.equal(onlySqlite.text, message)

    const mixed = await exportAllSessions(deps, join(dir, 'mixed.dshpack'))
    assert.equal(mixed.kind, 'success')
    assert.match(mixed.text, /已导出 1 个对话/)
    assert.ok(mixed.text.includes('；已跳过 1 个非 JSONL（SQLite）存储的对话'))
    const names = readZip(await readFile(join(dir, 'mixed.dshpack'))).entries.map((e) => e.name)
    assert.ok(names.includes('sessions/s1/session.v4.jsonl.zstd'))
    assert.ok(!names.includes('sessions/s2/session.v4.jsonl.zstd'))

    const strictOut = join(dir, 'strict.dshpack')
    const strict = await exportAllSessions(deps, strictOut, [], false, { strict: true })
    assert.equal(strict.kind, 'error')
    assert.equal(strict.text, message)
    assert.equal(existsSync(strictOut), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('listCatalog 标注 nonExportableIds；inspect 将 SQLite 冲突标为不可覆盖', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const { deps } = await makeSqliteDeps(dir, [{ id: 's1' }], [{ id: 's2' }])
    const listed = JSON.parse((await listCatalog(deps)).text)
    assert.deepEqual(listed.nonExportableIds, ['s2'])
    assert.ok(listed.workspaces[0].sessions.some((s) => s.id === 's1'))

    // 用仅 s1 的正常环境生成包，再在 s1 由 SQLite 托管的目标机检查冲突。
    const out = join(dir, 's1.dshpack')
    const exported = await exportAllSessions(deps, out, ['s1'])
    assert.equal(exported.kind, 'success')
    const target = await makeSqliteDeps(dir, [], [{ id: 's1' }])
    const preview = JSON.parse((await inspectPack(target.deps, out)).text)
    const conflict = preview.conflictDetails.sessions.find((item) => item.id === 's1')
    assert.equal(conflict.kind, 'sqlite-storage')
    assert.equal(conflict.overwriteSupported, false)
    assert.equal(conflict.currentCwd, '/p')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('import：SQLite 托管会话默认跳过不写盘，overwrite 明确拒绝，新会话仍可写入', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const source = await makeSqliteDeps(dir, [{ id: 's1' }])
    const out = join(dir, 's1.dshpack')
    const exported = await exportAllSessions(source.deps, out, ['s1'])
    assert.equal(exported.kind, 'success')

    const target = await makeSqliteDeps(dir, [], [{ id: 's1' }])
    const targetRoot = join(dir, 'target')
    const sessionRoot = join(dir, 'home', 'sessions')

    const skipped = await importPack(target.deps, out, targetRoot, {})
    assert.equal(skipped.kind, 'success')
    assert.match(skipped.text, /跳过 1 个已存在/)
    assert.equal(existsSync(sessionRoot), false)

    const overwritten = await importPack(target.deps, out, targetRoot, { sessionPolicy: 'overwrite' })
    assert.equal(overwritten.kind, 'error')
    assert.match(overwritten.text, /对话 s1 当前由 SQLite 存储托管，不支持文件级覆盖；请改用「跳过」策略。/)
    assert.equal(existsSync(sessionRoot), false)

    // 全新会话 s2：即使目标存在 SQLite 会话 s1，也照常写 JSONL。
    const bytes2 = makeSessionBytes('s2', '/p')
    const file2 = join(dir, 's2.v4.jsonl.zstd')
    await writeFile(file2, bytes2)
    const manifest2 = buildManifest({
      platform: 'linux',
      dshVersion: 'test',
      mode: 'sessions',
      sessions: [
        {
          id: 's2',
          cwd: '/p',
          messageCount: 0,
          sizeBytes: bytes2.length,
          path: 'sessions/s2/session.v4.jsonl.zstd',
        },
      ],
    })
    const pack2 = join(dir, 's2.dshpack')
    await buildPackToFile({
      plan: { items: [{ path: 'sessions/s2/session.v4.jsonl.zstd' }] },
      sourcePaths: { 'sessions/s2/session.v4.jsonl.zstd': file2 },
      manifest: manifest2,
      outputPath: pack2,
    })
    const fresh = await importPack(target.deps, pack2, targetRoot, {})
    assert.equal(fresh.kind, 'success')
    assert.match(fresh.text, /已导入 1 个对话/)
    // G-2：未归组会话（s2 无 workspaceKey）统一落到 <targetRoot>/_ungrouped（临时口径，
    // Commit 4 的 E-23 生效后 s2 因 cwd 命中已登记工作区会归组到该工作区目录）。
    assert.ok(
      existsSync(
        join(sessionDir(sessionRoot, join(targetRoot, '_ungrouped'), 's2'), 'session.v4.jsonl.zstd'),
      ),
      '全新会话应写入 JSONL',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})


test('import 写回会话并保留可解析 header', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const out = join(dir, 'out.dshpack')
    await exportAllSessions(deps, out)

    const targetRoot = join(dir, 'target')
    await mkdir(targetRoot, { recursive: true })
    // 模拟空 home：已有会话集合为空，避免新冲突检测把本次导入判为 skip
    deps.sessionPersistence.list = async () => []
    const result = await importPack(deps, out, targetRoot)
    assert.equal(result.kind, 'success')
    assert.match(result.text, /已导入 1 个对话/)

    // E-23：会话命中已登记工作区 w1（path '/p'，title 'P'），导入后落在 <targetRoot>/P。
    const imported = join(
      sessionDir(join(deps.dshHome, 'sessions'), join(targetRoot, 'P'), 's1'),
      'session.v4.jsonl.zstd',
    )
    const data = await readFile(imported)
    const frames = scanFrames(data)
    const header = JSON.parse(
      zlib
        .zstdDecompressSync(data.subarray(frames[0].start, frames[0].end))
        .toString('utf8')
        .slice(0, -1),
    )
    assert.equal(header.id, 's1')
    assert.equal(header.cwd, join(targetRoot, 'P'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('用法错误返回 error 文本', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const result = await handleMover(deps, { rawInput: 'unknown' })
    assert.equal(result.kind, 'error')
    assert.match(result.text, /用法/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('createMoverCommand 暴露 name/description/handler', () => {
  const command = createMoverCommand({})
  assert.equal(command.name, 'mover')
  assert.equal(typeof command.description, 'string')
  assert.equal(typeof command.handler, 'function')
})

test('resolveExportTarget：目录自动生成文件名，文件原样，父目录不存在报错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const resolvedDir = await resolveExportTarget(dir)
    assert.ok(resolvedDir.startsWith(dir))
    assert.match(resolvedDir, /dsh-pack-and-go-\d{8}-\d{6}\.dshpack$/)

    const file = join(dir, 'a.dshpack')
    assert.equal(await resolveExportTarget(file), file)

    await assert.rejects(
      () => resolveExportTarget(join(dir, 'missing', 'b.dshpack')),
      /目标目录不存在/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('export 到目录时自动生成包文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const result = await exportAllSessions(deps, dir)
    assert.equal(result.kind, 'success')
    const names = await readdir(dir)
    assert.ok(names.some((name) => /^dsh-pack-and-go-\d{8}-\d{6}\.dshpack$/.test(name)))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('inspect 预览包信息与冲突', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const out = join(dir, 'out.dshpack')
    await exportAllSessions(deps, out)
    const result = await inspectPack(deps, out)
    assert.equal(result.kind, 'success')
    const data = JSON.parse(result.text)
    assert.equal(data.sessions, 1)
    // E-23：includeFiles=false 也会按已登记工作区输出归组元数据。
    assert.equal(data.workspaces, 1)
    assert.equal(data.conflicts.sessions, 1)
    assert.ok(Array.isArray(data.conflictDetails.sessions))
    assert.equal(data.conflictDetails.sessions[0].kind, 'overwrite-in-place')
    assert.ok(data.packBytes > 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('导入冲突策略：默认跳过，overwrite 覆盖', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const out = join(dir, 'out.dshpack')
    await exportAllSessions(deps, out)

    // makeDeps 的 list 返回 s1 → 同 id 冲突
    const skipped = await importPack(deps, out, join(dir, 'target-skip'))
    assert.equal(skipped.kind, 'success')
    assert.match(skipped.text, /已导入 0 个对话/)
    assert.match(skipped.text, /跳过 1 个已存在/)

    const overwritten = await importPack(deps, out, join(dir, 'target-over'), {
      sessionPolicy: 'overwrite',
    })
    assert.equal(overwritten.kind, 'success')
    assert.match(overwritten.text, /覆盖 1 个/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('仅导出工作区（含文件）并导入还原文件结构', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const workspace = join(dir, 'ws-with-files')
    await mkdir(join(workspace, 'sub'), { recursive: true })
    await writeFile(join(workspace, 'a.txt'), 'hello')
    await writeFile(join(workspace, 'sub', 'b.txt'), 'world')
    const deps = await makeDeps(dir, join(dir, 'unused.zst'), Buffer.alloc(0))
    const out = join(dir, 'ws-files.dshpack')
    const exported = await exportWorkspacesOnly(deps, out, [workspace])
    assert.equal(exported.kind, 'success')
    assert.match(exported.text, /2 个文件/)

    const target = join(dir, 'import-target')
    const imported = await importPack(deps, out, target, { sessionPolicy: 'skip' })
    assert.equal(imported.kind, 'success')
    assert.match(imported.text, /登记 1 个工作区/)
    assert.equal(await readFile(join(target, 'ws-with-files', 'a.txt'), 'utf8'), 'hello')
    assert.equal(await readFile(join(target, 'ws-with-files', 'sub', 'b.txt'), 'utf8'), 'world')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('仅导出工作区（含空目录）并导入登记为空工作区', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const emptyWorkspace = join(dir, 'empty-workspace')
    await mkdir(emptyWorkspace)
    const deps = await makeDeps(dir, join(dir, 'unused.zst'), Buffer.alloc(0))
    const out = join(dir, 'ws-only.dshpack')
    const exported = await exportWorkspacesOnly(deps, out, [emptyWorkspace])
    assert.equal(exported.kind, 'success')
    assert.match(exported.text, /已导出 1 个工作区/)

    const target = join(dir, 'import-target')
    const imported = await importPack(deps, out, target, { sessionPolicy: 'skip' })
    assert.equal(imported.kind, 'success')
    assert.match(imported.text, /登记 1 个工作区/)
    assert.match(imported.text, /暂无对话/)
    assert.ok(existsSync(join(target, 'empty-workspace')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('仅导出工作区：文件符号链接解引用并计入统计', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const workspace = join(dir, 'ws-link')
    await mkdir(workspace, { recursive: true })
    await writeFile(join(workspace, 'target.txt'), 'x')
    let linked = false
    try {
      await symlink(join(workspace, 'target.txt'), join(workspace, 'link.txt'), 'file')
      linked = true
    } catch {
      // Windows 未开启开发者模式时无法创建符号链接，跳过本用例
    }
    if (!linked) return
    const deps = await makeDeps(dir, join(dir, 'unused.zst'), Buffer.alloc(0))
    const out = join(dir, 'ws-link.dshpack')
    const exported = await exportWorkspacesOnly(deps, out, [workspace])
    assert.equal(exported.kind, 'success')
    assert.match(exported.text, /解引用 1 个符号链接/)
    const target = join(dir, 'import-target')
    const imported = await importPack(deps, out, target, { sessionPolicy: 'skip' })
    assert.equal(imported.kind, 'success')
    assert.equal(await readFile(join(target, 'ws-link', 'link.txt'), 'utf8'), 'x')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('导出附件时缺少 dshHome 回退到默认 home（不抛 path 错误）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mover-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    delete deps.dshHome
    const out = join(dir, 'out.dshpack')
    const result = await exportAllSessions(deps, out, [], true, { attachments: true })
    assert.equal(result.kind, 'success')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('导入必须指定目标目录且不接受已移除的 new-id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const out = join(dir, 'out.dshpack')
    await exportAllSessions(deps, out)

    const missing = await importPack(deps, out, '')
    assert.equal(missing.kind, 'error')
    assert.match(missing.text, /目标目录/)

    const rejected = await importPack(deps, out, join(dir, 'target'), {
      sessionPolicy: 'new-id',
    })
    assert.equal(rejected.kind, 'error')
    assert.match(rejected.text, /已移除/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('measureWorkspaces 统计目录字节数', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const project = join(dir, 'proj')
    await mkdir(join(project, 'sub'), { recursive: true })
    await writeFile(join(project, 'a.txt'), Buffer.alloc(1000, 0x61))
    await writeFile(join(project, 'sub', 'b.txt'), Buffer.alloc(2000, 0x62))
    const result = await measureWorkspaces([project])
    assert.equal(result.kind, 'success')
    const data = JSON.parse(result.text)
    assert.equal(data.items.length, 1)
    assert.equal(data.items[0].path, project)
    assert.equal(data.items[0].bytes, 3000)
    assert.equal(data.items[0].files, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('listCatalog 返回可解析的 JSON', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const result = await listCatalog(deps)
    assert.equal(result.kind, 'success')
    const data = JSON.parse(result.text)
    assert.equal(data.workspaces.length, 1)
    assert.equal(data.workspaces[0].sessions[0].id, 's1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('导出默认连带 fork 子代理会话，--no-fork 只导出选中', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const parentBytes = makeSessionBytes('s1', '/p')
    const childBytes = makeSessionBytes('s2', '/p')
    const parentFile = join(dir, 's1.v4.jsonl.zstd')
    const childFile = join(dir, 's2.v4.jsonl.zstd')
    await writeFile(parentFile, parentBytes)
    await writeFile(childFile, childBytes)
    const deps = {
      workspaceRegistry: {
        list: () => [{ id: 'w1', path: '/p', title: 'P', sessionIds: ['s1'] }],
      },
      sessionPersistence: {
        list: async () => [
          {
            header: { id: 's1', cwd: '/p', createdAt: 1, isSeeded: false, delegationDepth: 0 },
            sizeBytes: parentBytes.length,
            location: { kind: 'jsonl', path: parentFile },
          },
          {
            header: {
              id: 's2',
              cwd: '/p',
              createdAt: 2,
              parentSession: 's1',
              origin: 'subagent',
              isSeeded: false,
              delegationDepth: 1,
            },
            sizeBytes: childBytes.length,
            location: { kind: 'jsonl', path: childFile },
          },
        ],
      },
      sessionQuery: undefined,
      dshHome: join(dir, 'home'),
      platform: 'linux',
      dshVersion: 'test',
    }

    const withFork = join(dir, 'with-fork.dshpack')
    const result = await exportAllSessions(deps, withFork, ['s1'])
    assert.equal(result.kind, 'success')
    const names = readZip(await readFile(withFork)).entries.map((entry) => entry.name)
    assert.ok(names.includes('sessions/s1/session.v4.jsonl.zstd'))
    assert.ok(names.includes('sessions/s2/session.v4.jsonl.zstd'))

    const withoutFork = join(dir, 'without-fork.dshpack')
    const result2 = await exportAllSessions(deps, withoutFork, ['s1'], false, {
      includeFork: false,
    })
    assert.equal(result2.kind, 'success')
    const names2 = readZip(await readFile(withoutFork)).entries.map((entry) => entry.name)
    assert.ok(names2.includes('sessions/s1/session.v4.jsonl.zstd'))
    assert.ok(!names2.includes('sessions/s2/session.v4.jsonl.zstd'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function makeLineageDeps(dir, specs) {
  const entries = []
  for (const spec of specs) {
    const bytes = makeSessionBytes(spec.id, '/p')
    const file = join(dir, `${spec.id}.v4.jsonl.zstd`)
    await writeFile(file, bytes)
    entries.push({
      header: {
        id: spec.id,
        cwd: '/p',
        createdAt: 1,
        isSeeded: false,
        delegationDepth: 0,
        ...(spec.parentSession ? { parentSession: spec.parentSession } : {}),
        ...(spec.origin ? { origin: spec.origin } : {}),
      },
      sizeBytes: bytes.length,
      location: { kind: 'jsonl', path: file },
    })
  }
  return {
    workspaceRegistry: { list: () => [{ id: 'w1', path: '/p', title: 'P', sessionIds: [] }] },
    sessionPersistence: { list: async () => entries },
    sessionQuery: undefined,
    dshHome: join(dir, 'home'),
    platform: 'linux',
    dshVersion: 'test',
  }
}

test('导出主会话默认连带 side 侧栏会话，--no-fork 时只导出选中', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const deps = await makeLineageDeps(dir, [
      { id: 'main' },
      { id: 'side-1', parentSession: 'main', origin: 'side' },
    ])
    const withFork = join(dir, 'side-fork.dshpack')
    const result = await exportAllSessions(deps, withFork, ['main'])
    assert.equal(result.kind, 'success')
    const names = readZip(await readFile(withFork)).entries.map((entry) => entry.name)
    assert.ok(names.includes('sessions/main/session.v4.jsonl.zstd'))
    assert.ok(names.includes('sessions/side-1/session.v4.jsonl.zstd'))

    const withoutFork = join(dir, 'side-nofork.dshpack')
    const result2 = await exportAllSessions(deps, withoutFork, ['main'], false, {
      includeFork: false,
    })
    assert.equal(result2.kind, 'success')
    const names2 = readZip(await readFile(withoutFork)).entries.map((entry) => entry.name)
    assert.ok(names2.includes('sessions/main/session.v4.jsonl.zstd'))
    assert.ok(!names2.includes('sessions/side-1/session.v4.jsonl.zstd'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('导出 rewind 会话不自动拉取已归档父会话，side 仍向上拉取父主会话', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const deps = await makeLineageDeps(dir, [
      { id: 'main' },
      { id: 'rewound', parentSession: 'main', origin: 'rewind' },
      { id: 'side-1', parentSession: 'main', origin: 'side' },
    ])
    const rewoundOut = join(dir, 'rewind.dshpack')
    const result = await exportAllSessions(deps, rewoundOut, ['rewound'])
    assert.equal(result.kind, 'success')
    const rewoundNames = readZip(await readFile(rewoundOut)).entries.map((entry) => entry.name)
    assert.ok(rewoundNames.includes('sessions/rewound/session.v4.jsonl.zstd'))
    assert.ok(!rewoundNames.includes('sessions/main/session.v4.jsonl.zstd'))

    const sideOut = join(dir, 'side-up.dshpack')
    const result2 = await exportAllSessions(deps, sideOut, ['side-1'])
    assert.equal(result2.kind, 'success')
    const sideNames = readZip(await readFile(sideOut)).entries.map((entry) => entry.name)
    assert.ok(sideNames.includes('sessions/side-1/session.v4.jsonl.zstd'))
    assert.ok(sideNames.includes('sessions/main/session.v4.jsonl.zstd'))
    assert.ok(!sideNames.includes('sessions/rewound/session.v4.jsonl.zstd'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('导出 subagent 会话仍自动向上拉取父主会话', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const deps = await makeLineageDeps(dir, [
      { id: 'main' },
      { id: 'sub-1', parentSession: 'main', origin: 'subagent' },
    ])
    const out = join(dir, 'subagent-up.dshpack')
    const result = await exportAllSessions(deps, out, ['sub-1'])
    assert.equal(result.kind, 'success')
    const names = readZip(await readFile(out)).entries.map((entry) => entry.name)
    assert.ok(names.includes('sessions/sub-1/session.v4.jsonl.zstd'))
    assert.ok(names.includes('sessions/main/session.v4.jsonl.zstd'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test(
  '仅导出工作区包含目录条目 mode（ADR-0016 B2）',
  { skip: process.platform === 'win32' },
  async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const workspace = join(dir, 'ws-dir-mode')
    await mkdir(join(workspace, 'sub'), { recursive: true })
    await writeFile(join(workspace, 'sub', 'a.txt'), 'a')
    const deps = await makeDeps(dir, join(dir, 'unused.zst'), Buffer.alloc(0))
    const out = join(dir, 'dir-mode.dshpack')
    const exported = await exportWorkspacesOnly(deps, out, [workspace])
    assert.equal(exported.kind, 'success')
    const zip = readZip(await readFile(out))
    const dirEntry = zip.entries.find(
      (entry) => entry.name === 'workspaces/ws-1/files/sub/',
    )
    assert.ok(dirEntry, '应包含目录条目')
    // 目录 mode 受当前 umask 影响，按实际创建的目录比较，避免依赖 022 的 CI 假设。
    const expectedMode = (await stat(join(workspace, 'sub'))).mode & 0o777
    assert.equal(dirEntry.mode & 0o777, expectedMode, '目录条目应记录真实 mode')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('导出时无法读取的工作区被列出而不是静默跳过（P1-4）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const missing = join(dir, 'missing-workspace')
    // cwd 指向不存在的目录：scanWorkspace 会抛 SCAN_INVALID（P1-4 的典型场景：
    // 来源机器上的工作区路径在本机不存在）。
    deps.sessionPersistence.list = async () => [
      {
        header: { id: 's1', cwd: missing, createdAt: 1 },
        sizeBytes: bytes.length,
        location: { kind: 'jsonl', path: sessionFile },
      },
    ]

    const out = join(dir, 'ok.dshpack')
    const result = await exportAllSessions(deps, out, [], true, {})
    assert.equal(result.kind, 'success')
    assert.match(result.text, /1 个工作区无法读取已跳过/)
    assert.ok(result.text.includes(missing))
    const { entries } = readZip(await readFile(out))
    const manifestEntry = entries.find((entry) => entry.name === 'manifest.json')
    const manifest = JSON.parse(manifestEntry.data.toString('utf8'))
    assert.equal(manifest.workspaces.length, 0)
    assert.equal(manifest.sessions.length, 1)

    // --strict：中止导出且不产出包文件
    const strictOut = join(dir, 'strict.dshpack')
    const strict = await exportAllSessions(deps, strictOut, [], true, { strict: true })
    assert.equal(strict.kind, 'error')
    assert.match(strict.text, /导出中止（--strict）/)
    assert.ok(strict.text.includes(missing))
    assert.equal(existsSync(strictOut), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('仅导出工作区：显式指定的不存在目录报错且不产出包（P1-4）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const good = join(dir, 'good-workspace')
    await mkdir(good, { recursive: true })
    await writeFile(join(good, 'a.txt'), 'a')

    const okOut = join(dir, 'ws.dshpack')
    const ok = await exportWorkspacesOnly(deps, okOut, [good], {})
    assert.equal(ok.kind, 'success')
    assert.match(ok.text, /已导出 1 个工作区/)
    assert.ok(!ok.text.includes('无法读取已跳过'))

    const missing = join(dir, 'missing-workspace')
    const errOut = join(dir, 'ws-missing.dshpack')
    const err = await exportWorkspacesOnly(deps, errOut, [missing], {})
    assert.equal(err.kind, 'error')
    assert.match(err.text, /工作区目录不存在/)
    assert.equal(existsSync(errOut), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})


test('命令入口默认执行导出预检，--no-preflight 才跳过（P2-8 / D1）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const workspaceDir = join(dir, 'workspace')
    await mkdir(workspaceDir, { recursive: true })
    await writeFile(join(workspaceDir, 'a.txt'), 'a')
    deps.sessionPersistence.list = async () => [
      {
        header: { id: 's1', cwd: workspaceDir, createdAt: 1 },
        sizeBytes: bytes.length,
        location: { kind: 'jsonl', path: sessionFile },
      },
    ]

    const withPreflight = await handleMover(deps, {
      rawInput: `export ${join(dir, 'a.dshpack')} --files`,
    })
    assert.equal(withPreflight.kind, 'success')
    assert.match(withPreflight.text, /预检 \d+ 项/)

    const withoutPreflight = await handleMover(deps, {
      rawInput: `export ${join(dir, 'b.dshpack')} --files --no-preflight`,
    })
    assert.equal(withoutPreflight.kind, 'success')
    assert.ok(!/预检 \d+ 项/.test(withoutPreflight.text))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('inspect 预览展示来源机器名；旧包显示空（ADR-0022 / T13.1）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const out = join(dir, 'out.dshpack')
    await exportAllSessions(deps, out)
    const fresh = JSON.parse((await inspectPack(deps, out)).text)
    assert.equal(typeof fresh.machineName, 'string')
    assert.ok(fresh.machineName.length > 0)

    // 旧包：manifest 未写 machineName（保持旧语义）
    const legacyManifest = buildManifest({
      platform: 'linux',
      dshVersion: 'legacy',
      mode: 'sessions',
      sessions: [
        {
          id: 's1',
          cwd: '/p',
          messageCount: 0,
          sizeBytes: bytes.length,
          path: 'sessions/s1/session.v4.jsonl.zstd',
        },
      ],
    })
    const legacyOut = join(dir, 'legacy.dshpack')
    await buildPackToFile({
      plan: { items: [{ path: 'sessions/s1/session.v4.jsonl.zstd' }] },
      sourcePaths: { 'sessions/s1/session.v4.jsonl.zstd': sessionFile },
      manifest: legacyManifest,
      outputPath: legacyOut,
    })
    const legacy = JSON.parse((await inspectPack(deps, legacyOut)).text)
    assert.equal(legacy.machineName, null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('inspect 预览目标与真实导入同源（P2-7 / T13.2）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const sourceFile = join(dir, 'x.txt')
    await writeFile(sourceFile, 'demo')
    const manifest = buildManifest({
      platform: 'linux',
      dshVersion: 'test',
      mode: 'workspaces',
      workspaces: [
        {
          key: 'w1',
          title: 'Proj',
          sourcePath: '/src/Proj',
          sourcePlatform: 'linux',
          fileCount: 1,
          sizeBytes: 4,
          root: 'workspaces/w1',
        },
      ],
    })
    const packPath = join(dir, 'ws.dshpack')
    await buildPackToFile({
      plan: { items: [{ path: 'workspaces/w1/files/x.txt' }] },
      sourcePaths: { 'workspaces/w1/files/x.txt': sourceFile },
      manifest,
      outputPath: packPath,
    })

    const targetRoot = join(dir, 'target')
    await mkdir(join(targetRoot, 'Proj'), { recursive: true })
    await writeFile(join(targetRoot, 'Proj', 'existing.txt'), 'old')

    const preview = JSON.parse((await inspectPack(deps, packPath, targetRoot)).text)
    assert.equal(preview.targetRoot, targetRoot)
    assert.equal(preview.previewTargets.length, 1)
    assert.equal(preview.previewTargets[0].action, 'rename')
    assert.ok(preview.previewTargets[0].path.endsWith('Proj (1)'))
    assert.equal(preview.conflicts.workspaces, 1)

    const imported = await importPack(deps, packPath, targetRoot, {})
    assert.equal(imported.kind, 'success')
    assert.ok(existsSync(join(targetRoot, 'Proj (1)', 'x.txt')))
    assert.equal(await readFile(join(targetRoot, 'Proj', 'existing.txt'), 'utf8'), 'old')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('inspect 预览统计目标已存在的附件对象（P2-7 / ADR-0022）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-cmd-'))
  try {
    const bytes = makeSessionBytes()
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    const digest = 'a'.repeat(64)
    const manifest = buildManifest({
      platform: 'linux',
      dshVersion: 'test',
      mode: 'sessions',
      sessions: [],
      attachments: [{ id: `sha256:${digest}`, sizeBytes: 1 }],
    })
    const packPath = join(dir, 'att.dshpack')
    await buildPackToFile({ plan: { items: [] }, manifest, outputPath: packPath, sourcePaths: {} })
    const objectDir = join(deps.dshHome, 'attachments', 'v1', 'objects', digest.slice(0, 2))
    await mkdir(objectDir, { recursive: true })
    await writeFile(join(objectDir, digest), 'x')
    const preview = JSON.parse((await inspectPack(deps, packPath)).text)
    assert.equal(preview.conflicts.attachments, 1)
    assert.equal(preview.conflictDetails.attachments[0].kind, 'existing-object')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('handleMover 默认不写 mover-debug.log，DSH_PACK_AND_GO_DEBUG=1 时才写（P2-11）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-debug-'))
  const previousHome = process.env.DSH_HOME
  const previousDebug = process.env.DSH_PACK_AND_GO_DEBUG
  try {
    const sessionFile = join(dir, 's1.v4.jsonl.zstd')
    const bytes = makeSessionBytes()
    await writeFile(sessionFile, bytes)
    const deps = await makeDeps(dir, sessionFile, bytes)
    process.env.DSH_HOME = dir
    delete process.env.DSH_PACK_AND_GO_DEBUG
    const logPath = join(dir, 'mover-debug.log')

    const quiet = await handleMover(deps, { rawInput: 'list' })
    assert.equal(quiet.kind, 'success')
    assert.equal(existsSync(logPath), false)

    process.env.DSH_PACK_AND_GO_DEBUG = '1'
    const verbose = await handleMover(deps, { rawInput: 'list' })
    assert.equal(verbose.kind, 'success')
    assert.equal(existsSync(logPath), true)
    const logged = await readFile(logPath, 'utf8')
    assert.match(logged, /args=\["list"\]/)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (previousDebug === undefined) delete process.env.DSH_PACK_AND_GO_DEBUG
    else process.env.DSH_PACK_AND_GO_DEBUG = previousDebug
    await rm(dir, { recursive: true, force: true })
  }
})

test('E-23：includeFiles=false 仍按已登记工作区输出真实标题与归组元数据', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-e23-'))
  try {
    const specs = [
      { id: 's1', cwd: '/root/dir-x/sub' },
      { id: 's2', cwd: '/root/dir-y/deep' },
      { id: 's3', cwd: '/other' },
    ]
    const listed = []
    for (const spec of specs) {
      const bytes = makeSessionBytes(spec.id, spec.cwd)
      const file = join(dir, `${spec.id}.v4.jsonl.zstd`)
      await writeFile(file, bytes)
      listed.push({
        header: { id: spec.id, cwd: spec.cwd, createdAt: 1 },
        sizeBytes: bytes.length,
        location: { kind: 'jsonl', path: file },
      })
    }
    const deps = {
      workspaceRegistry: {
        list: () => [
          { id: 'w1', path: '/root/dir-x', title: 'My App', sessionIds: ['s1'] },
          { id: 'w2', path: '/root/dir-y', title: 'Second', sessionIds: ['s2'] },
        ],
        create: async (path, title) => ({ id: `id-${path}`, path, title }),
      },
      sessionPersistence: { list: async () => listed },
      sessionQuery: undefined,
      dshHome: join(dir, 'home'),
      platform: 'linux',
      dshVersion: 'test',
    }
    const out = join(dir, 'out.dshpack')
    const result = await exportAllSessions(deps, out, [], false)
    assert.equal(result.kind, 'success', result.text)
    const { entries } = readZip(await readFile(out))
    const names = entries.map((entry) => entry.name)
    assert.equal(names.filter((name) => /^workspaces\/.*\/files\//.test(name)).length, 0)
    const manifest = JSON.parse(entries.find((entry) => entry.name === 'manifest.json').data.toString())
    assert.equal(manifest.mode, 'sessions')
    assert.equal(manifest.sessions[0].workspaceKey, 'ws-1')
    assert.equal(manifest.sessions[1].workspaceKey, 'ws-2')
    assert.equal(manifest.sessions[2].workspaceKey, undefined)
    assert.equal(manifest.workspaces.length, 2)
    assert.deepEqual(
      manifest.workspaces.map((w) => ({
        key: w.key,
        title: w.title,
        fileCount: w.fileCount,
        sizeBytes: w.sizeBytes,
      })),
      [
        { key: 'ws-1', title: 'My App', fileCount: 0, sizeBytes: 0 },
        { key: 'ws-2', title: 'Second', fileCount: 0, sizeBytes: 0 },
      ],
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('E-24：导出置顶/归档互斥归一化写出 pinned 与 archived', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-e24-'))
  try {
    const ids = ['s_pin', 's_arc', 's_norm', 's_both']
    const listed = []
    for (const id of ids) {
      const bytes = makeSessionBytes(id, '/p')
      const file = join(dir, `${id}.v4.jsonl.zstd`)
      await writeFile(file, bytes)
      listed.push({
        header: { id, cwd: '/p', createdAt: 1 },
        sizeBytes: bytes.length,
        location: { kind: 'jsonl', path: file },
      })
    }
    const deps = {
      workspaceRegistry: {
        list: () => [{ id: 'w1', path: '/p', title: 'P', sessionIds: ids }],
        create: async (path, title) => ({ id: `id-${path}`, path, title }),
        pinnedSessionIds: ['s_pin', 's_both'],
        archivedSessionIds: ['s_arc', 's_both'],
      },
      sessionPersistence: { list: async () => listed },
      sessionQuery: undefined,
      dshHome: join(dir, 'home'),
      platform: 'linux',
      dshVersion: 'test',
    }
    const out = join(dir, 'out.dshpack')
    const result = await exportAllSessions(deps, out)
    assert.equal(result.kind, 'success', result.text)
    const { entries } = readZip(await readFile(out))
    const manifest = JSON.parse(entries.find((entry) => entry.name === 'manifest.json').data.toString())
    assert.equal(manifest.schemaVersion, 2)
    const byId = new Map(manifest.sessions.map((s) => [s.id, { pinned: s.pinned, archived: s.archived }]))
    assert.deepEqual(byId.get('s_pin'), { pinned: true, archived: false })
    assert.deepEqual(byId.get('s_arc'), { pinned: false, archived: true })
    assert.deepEqual(byId.get('s_norm'), { pinned: false, archived: false })
    assert.deepEqual(byId.get('s_both'), { pinned: false, archived: true })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('E-09：单次扫描 + 内存预检前置，两种导出模式阶段严格按序', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-e09-'))
  try {
    const workspaceRoot = join(dir, 'proj')
    await mkdir(join(workspaceRoot, 'sub'), { recursive: true })
    await writeFile(join(workspaceRoot, 'a.txt'), 'alpha')
    await writeFile(join(workspaceRoot, 'sub', 'b.txt'), 'beta')
    const bytes = makeSessionBytes('s1', workspaceRoot)
    const file = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(file, bytes)
    const deps = {
      workspaceRegistry: {
        list: () => [{ id: 'w1', path: workspaceRoot, title: 'Proj', sessionIds: ['s1'] }],
        create: async (path, title) => ({ id: `id-${path}`, path, title }),
      },
      sessionPersistence: {
        list: async () => [
          {
            header: { id: 's1', cwd: workspaceRoot, createdAt: 1 },
            sizeBytes: bytes.length,
            location: { kind: 'jsonl', path: file },
          },
        ],
      },
      sessionQuery: undefined,
      dshHome: join(dir, 'home'),
      platform: process.platform,
      dshVersion: 'test',
    }
    const distinctStages = (events) => {
      const order = []
      for (const event of events) {
        if (order[order.length - 1] !== event.stage) order.push(event.stage)
      }
      return order
    }

    let scanCalls = 0
    const eventsA = []
    const resultA = await exportAllSessions(deps, join(dir, 'a.dshpack'), [], true, {
      onProgress: (event) => eventsA.push(event),
      scanWorkspaceFn: (root, options) => {
        scanCalls += 1
        return scanWorkspace(root, options)
      },
    })
    assert.equal(resultA.kind, 'success', resultA.text)
    assert.equal(scanCalls, 1)
    assert.deepEqual(distinctStages(eventsA), [
      'scan',
      'preflight',
      'pack-sessions',
      'pack-workspaces',
      'verify',
      'done',
    ])
    const stageOrder = eventsA.map((e) => e.stage)
    const firstPack = stageOrder.findIndex((s) => s.startsWith('pack-'))
    const lastPreflight = stageOrder.lastIndexOf('preflight')
    assert.ok(lastPreflight >= 0 && lastPreflight < firstPack)

    scanCalls = 0
    const eventsB = []
    const resultB = await exportWorkspacesOnly(deps, join(dir, 'b.dshpack'), [workspaceRoot], {
      onProgress: (event) => eventsB.push(event),
      scanWorkspaceFn: (root, options) => {
        scanCalls += 1
        return scanWorkspace(root, options)
      },
    })
    assert.equal(resultB.kind, 'success', resultB.text)
    assert.equal(scanCalls, 1)
    assert.deepEqual(distinctStages(eventsB), [
      'scan',
      'preflight',
      'pack-workspaces',
      'verify',
      'done',
    ])

    scanCalls = 0
    const eventsC = []
    const resultC = await exportAllSessions(deps, join(dir, 'c.dshpack'), [], true, {
      preflight: false,
      onProgress: (event) => eventsC.push(event),
      scanWorkspaceFn: (root, options) => {
        scanCalls += 1
        return scanWorkspace(root, options)
      },
    })
    assert.equal(resultC.kind, 'success', resultC.text)
    assert.equal(scanCalls, 1)
    assert.equal(eventsC.some((event) => event.stage === 'preflight'), false)
    assert.deepEqual(distinctStages(eventsC), [
      'scan',
      'pack-sessions',
      'pack-workspaces',
      'verify',
      'done',
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('E-10：Host 默认开启附件导出，缺失对象记警告不阻断，显式关闭不收集', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-e10-'))
  try {
    const home = join(dir, 'home')
    const img = 'a'.repeat(64)
    const doc = 'b'.repeat(64)
    const missing = 'c'.repeat(64)
    const imgPath = join(home, 'attachments', 'v1', 'objects', 'aa', img)
    const docPath = join(home, 'attachments', 'v1', 'file-objects', 'bb', doc)
    const refPath = join(home, 'attachments', 'v1', 'files', 'bb', doc, 'note.txt')
    await mkdir(join(home, 'attachments', 'v1', 'objects', 'aa'), { recursive: true })
    await mkdir(join(home, 'attachments', 'v1', 'file-objects', 'bb'), { recursive: true })
    await mkdir(join(home, 'attachments', 'v1', 'files', 'bb', doc), { recursive: true })
    await writeFile(imgPath, 'img-bytes')
    await writeFile(docPath, 'doc-bytes')
    await writeFile(refPath, 'doc-bytes')
    const header = {
      type: 'session',
      version: 4,
      id: 's1',
      createdAt: 1700000000000,
      isSeeded: false,
      delegationDepth: 0,
      cwd: '/p',
    }
    const events = [
      header,
      {
        type: 'user/message',
        data: {
          message: {
            content: [
              { type: 'image', attachment: { attachmentId: `sha256:${img}`, mediaType: 'image/png', bytes: 9 } },
            ],
          },
        },
      },
      {
        type: 'tool/result',
        data: {
          content: [
            { type: 'file', attachment: { attachmentId: `sha256:${doc}`, name: 'note.txt', bytes: 9 } },
            { type: 'file', attachment: { attachmentId: `sha256:${missing}`, name: 'ghost.bin', bytes: 1 } },
          ],
        },
      },
    ]
    const bytes = Buffer.concat(
      events.map((event) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`))),
    )
    const file = join(dir, 's1.v4.jsonl.zstd')
    await writeFile(file, bytes)
    const deps = {
      workspaceRegistry: {
        list: () => [{ id: 'w1', path: '/p', title: 'P', sessionIds: ['s1'] }],
        create: async (path, title) => ({ id: `id-${path}`, path, title }),
      },
      sessionPersistence: {
        list: async () => [
          {
            header: { id: 's1', cwd: '/p', createdAt: 1 },
            sizeBytes: bytes.length,
            location: { kind: 'jsonl', path: file },
          },
        ],
      },
      sessionQuery: undefined,
      dshHome: home,
      platform: 'linux',
      dshVersion: 'test',
    }

    const out = join(dir, 'out.dshpack')
    const result = await exportAllSessions(deps, out)
    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /已跳过缺失附件 1 项/)
    const { entries } = readZip(await readFile(out))
    const names = entries.map((entry) => entry.name)
    assert.ok(names.includes(`attachments/v1/objects/aa/${img}`))
    assert.ok(names.includes(`attachments/v1/file-objects/bb/${doc}`))
    assert.ok(names.includes(`attachments/v1/files/bb/${doc}/note.txt`))
    const manifest = JSON.parse(entries.find((entry) => entry.name === 'manifest.json').data.toString())
    assert.equal(manifest.attachments.length, 2)
    assert.equal(manifest.attachments.filter((a) => a.id === `sha256:${doc}`).length, 1)

    const off = join(dir, 'off.dshpack')
    const offResult = await exportAllSessions(deps, off, [], false, { attachments: false })
    assert.equal(offResult.kind, 'success', offResult.text)
    assert.match(offResult.text, /已关闭附件导出/)
    const offEntries = readZip(await readFile(off))
    assert.equal(offEntries.entries.filter((entry) => entry.name.startsWith('attachments/')).length, 0)

    // 命令通道回退（/mover export）：默认不带 --attachments 也必须开启附件；
    // 带 --no-attachments 必须关闭附件且不能把 --no-attachments 当成 sessionId。
    const cmdDefault = join(dir, 'cmd-default.dshpack')
    const cmdDefaultRes = await handleMover(deps, {
      rawInput: `/mover export "${cmdDefault}" s1`,
    })
    assert.equal(cmdDefaultRes.kind, 'success', cmdDefaultRes.text)
    const cmdDefaultEntries = readZip(await readFile(cmdDefault))
    assert.ok(cmdDefaultEntries.entries.some((entry) => entry.name === `attachments/v1/objects/aa/${img}`))

    const cmdOff = join(dir, 'cmd-off.dshpack')
    const cmdOffRes = await handleMover(deps, {
      rawInput: `/mover export "${cmdOff}" --no-attachments s1`,
    })
    assert.equal(cmdOffRes.kind, 'success', cmdOffRes.text)
    assert.match(cmdOffRes.text, /已关闭附件导出/)
    const cmdOffEntries = readZip(await readFile(cmdOff))
    assert.equal(
      cmdOffEntries.entries.filter((entry) => entry.name.startsWith('attachments/')).length,
      0,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ADR-0027：DSH 0.4.0 无 .path 工作区多目录导出/导入（含 environment/change 二次校准与 --no-extra-dirs）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-v3-roundtrip-'))
  try {
    const srcHome = join(dir, 'src-home')
    const mainDir = join(dir, 'src-main')
    const extraDir = join(dir, 'src-extra')
    await mkdir(join(srcHome, 'sessions'), { recursive: true })
    await mkdir(mainDir, { recursive: true })
    await mkdir(extraDir, { recursive: true })
    await writeFile(join(mainDir, 'index.js'), 'console.log("main")')
    await writeFile(join(extraDir, 'helper.js'), 'console.log("extra")')

    const header = {
      type: 'session',
      version: 4,
      id: 's-env-1',
      createdAt: 1700000000000,
      isSeeded: false,
      delegationDepth: 0,
      cwd: mainDir,
    }
    const events = [
      header,
      { type: 'environment/change', seq: 1, data: { id: 'env-src-old' } },
      { type: 'workspace-root/change', seq: 2, data: { cwd: extraDir } },
    ]
    const sessionBuf = Buffer.concat(
      events.map((e) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(e)}\n`))),
    )
    const sessionFile = join(srcHome, 'sessions', 's-env-1.v4.jsonl.zstd')
    await writeFile(sessionFile, sessionBuf)

    const srcEnvs = new Map([
      [
        'env-src-old',
        {
          id: 'env-src-old',
          resources: [
            { kind: 'dir', path: mainDir },
            { kind: 'dir', path: extraDir },
          ],
        },
      ],
    ])
    const srcDeps = {
      workspaceRegistry: {
        environments: {
          get: (id) => srcEnvs.get(id),
          mainDirectory: (id) => srcEnvs.get(id)?.resources?.[0]?.path,
        },
        list: () => [{ id: 'w-src', title: 'MultiProj', defaultEnvironmentId: 'env-src-old', sessionIds: ['s-env-1'] }],
      },
      sessionPersistence: {
        list: async () => [
          {
            header: { id: 's-env-1', cwd: mainDir, createdAt: 1 },
            sizeBytes: sessionBuf.length,
            location: { kind: 'jsonl', path: sessionFile },
          },
        ],
      },
      dshHome: srcHome,
      platform: process.platform,
      dshVersion: '0.4.0-rc.1',
    }

    // 导出（默认含附加目录）
    const packWithExtra = join(dir, 'with-extra.dshpack')
    const expRes = await exportAllSessions(srcDeps, packWithExtra, [], true)
    assert.equal(expRes.kind, 'success', expRes.text)
    const packZip = readZip(await readFile(packWithExtra))
    assert.ok(packZip.entries.some((e) => e.name === 'workspaces/ws-1/extra/0/files/helper.js'))

    // 导出（关闭附加目录）
    const packNoExtra = join(dir, 'no-extra.dshpack')
    const expNoExtra = await exportAllSessions(srcDeps, packNoExtra, [], true, { includeExtraDirs: false })
    assert.equal(expNoExtra.kind, 'success', expNoExtra.text)
    const noExtraZip = readZip(await readFile(packNoExtra))
    assert.equal(noExtraZip.entries.some((e) => e.name.includes('/extra/')), false)

    // 导入到无 .path 属性的 DSH 0.4.0 mock 宿主
    const dstHome = join(dir, 'dst-home')
    const dstTarget = join(dir, 'dst-target')
    await mkdir(join(dstHome, 'sessions'), { recursive: true })
    await mkdir(dstTarget, { recursive: true })
    const dstEnvs = new Map()
    const dstEntities = []
    const dstDeps = {
      workspaceRegistry: {
        environments: {
          get: (id) => dstEnvs.get(id),
          mainDirectory: (id) => dstEnvs.get(id)?.resources?.[0]?.path,
          setResources: async (id, resources) => {
            const next = { id, resources: [...resources] }
            dstEnvs.set(id, next)
            return next
          },
        },
        list: () => dstEntities,
        create: async (p, title) => {
          const envId = 'env-dst-real-001'
          dstEnvs.set(envId, { id: envId, resources: [{ kind: 'dir', path: p }] })
          const entity = {
            id: 'ws-dst-1',
            title,
            defaultEnvironmentId: envId,
            sessionIds: [],
            attachSession: async (sid) => {
              if (!entity.sessionIds.includes(sid)) entity.sessionIds.push(sid)
            },
          }
          dstEntities.push(entity)
          return entity
        },
      },
      sessionPersistence: { list: async () => [] },
      dshHome: dstHome,
      platform: process.platform,
      dshVersion: '0.4.0-rc.1',
    }
    const impRes = await importPack(dstDeps, packWithExtra, dstTarget)
    assert.equal(impRes.kind, 'success', impRes.text)
    assert.equal(dstEnvs.get('env-dst-real-001').resources.length, 2)
    const extraRestored = join(dstTarget, 'src-extra', 'helper.js')
    assert.equal(await readFile(extraRestored, 'utf8'), 'console.log("extra")')

    // 检查导入后会话内的 environment/change.data.id 已被校准为真实宿主 defaultEnvironmentId
    const importedIds = await scanExistingSessionIds(join(dstHome, 'sessions'))
    assert.ok(importedIds.has('s-env-1'))
    const projects = await readdir(join(dstHome, 'sessions'))
    const logFile = join(dstHome, 'sessions', projects[0], 's-env-1', 'session.v4.jsonl.zstd')
    const logBytes = await readFile(logFile)
    const frames = scanFrames(logBytes)
    const allLines = frames.slice(1).flatMap((f) => zlib.zstdDecompressSync(logBytes.subarray(f.start, f.end)).toString('utf8').split('\n').filter(Boolean))
    const envEvent = allLines.map((l) => JSON.parse(l)).find((e) => e.type === 'environment/change')
    assert.equal(envEvent.data.id, 'env-dst-real-001')

    // 校验 ~deleting- 残留目录被 scanExistingSessionIds 忽略
    const residueDir = join(dstHome, 'sessions', projects[0], 's-del~deleting-123')
    await mkdir(residueDir, { recursive: true })
    await writeFile(join(residueDir, 'session.v4.jsonl.zstd'), logBytes)
    const scannedAfter = await scanExistingSessionIds(join(dstHome, 'sessions'))
    assert.equal(scannedAfter.size, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ADR-0027：repairWorkspaceGrouping 适配无 .path 工作区且不跨工作区抢占已归属会话', async () => {
  const attached = []
  const envs = new Map([
    ['env-1', { id: 'env-1', resources: [{ kind: 'dir', path: '/ws/one' }] }],
    ['env-2', { id: 'env-2', resources: [{ kind: 'dir', path: '/ws/two' }] }],
  ])
  const ws1 = {
    id: 'w1',
    title: 'One',
    defaultEnvironmentId: 'env-1',
    sessionIds: ['s-owned-by-1'],
    attachSession: async (id) => {
      attached.push({ ws: 'w1', id })
      ws1.sessionIds.push(id)
    },
    detachSession: async () => {},
  }
  const ws2 = {
    id: 'w2',
    title: 'Two',
    defaultEnvironmentId: 'env-2',
    sessionIds: [],
    attachSession: async (id) => {
      if (ws1.sessionIds.includes(id)) throw new Error('WorkspaceSessionOwnedError')
      attached.push({ ws: 'w2', id })
      ws2.sessionIds.push(id)
    },
    detachSession: async () => {},
  }
  const ok = await repairWorkspaceGrouping({
    platform: 'linux',
    workspaceRegistry: {
      list: () => [ws1, ws2],
      environments: { get: (id) => envs.get(id) },
    },
    sessionPersistence: {
      list: async () => [
        { header: { id: 's-owned-by-1', cwd: '/ws/two' } },
        { header: { id: 's-orphan', cwd: '/ws/two' } },
      ],
    },
  })
  assert.equal(ok, true)
  assert.deepEqual(attached, [{ ws: 'w2', id: 's-orphan' }])
})

test('ADR-0027：POSIX 符号链接工作区（如 /tmp → /private/tmp）导出时去重为单一 ws-1', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-symlink-dedup-'))
  try {
    const srcHome = join(dir, 'home')
    const realWs = join(dir, 'real-ws')
    const linkWs = join(dir, 'link-ws')
    const outPath = join(dir, 'out.dshpack')
    await mkdir(realWs, { recursive: true })
    await writeFile(join(realWs, 'README.md'), '# symlink dedup\n')
    await symlink(realWs, linkWs)

    const sessionBytes = makeSessionBytes('s-symlink-1', linkWs)
    const sDir = sessionDir(join(srcHome, 'sessions'), linkWs, 's-symlink-1')
    await mkdir(sDir, { recursive: true })
    const sessionFile = join(sDir, 'session.v4.jsonl.zstd')
    await writeFile(sessionFile, sessionBytes)

    const env = { id: 'env-real-1', resources: [{ kind: 'dir', path: realWs }] }
    const deps = {
      dshHome: srcHome,
      platform: process.platform,
      dshVersion: '0.4.0-rc.1',
      workspaceRegistry: {
        list: () => [{ id: 'ws-real', title: 'Real WS', defaultEnvironmentId: 'env-real-1', sessionIds: ['s-symlink-1'] }],
        environments: {
          get: (id) => (id === 'env-real-1' ? env : undefined),
          mainDirectory: (id) => (id === 'env-real-1' ? env.resources[0].path : undefined),
        },
      },
      sessionPersistence: {
        list: async () => [
          {
            header: { id: 's-symlink-1', cwd: linkWs, createdAt: 1700000000000 },
            sizeBytes: sessionBytes.length,
            location: { kind: 'jsonl', path: sessionFile },
          },
        ],
      },
    }

    const res = await exportAllSessions(deps, outPath, [], true, { includeExtraDirs: true })
    assert.equal(res.kind, 'success', res.text)
    const zip = readZip(await readFile(outPath))
    const manifestEntry = zip.entries.find((e) => e.name === 'manifest.json')
    assert.ok(manifestEntry, 'manifest.json 应存在')
    const manifest = JSON.parse(manifestEntry.data.toString('utf8'))
    assert.equal(manifest.workspaces.length, 1, `期望仅 1 个工作区，实际为 ${manifest.workspaces.length}`)
    assert.equal(manifest.workspaces[0].key, 'ws-1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
