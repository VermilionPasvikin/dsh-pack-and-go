import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, readFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import { applyImport, importSessionsToDisk } from '../../src/core/import-pack.js'
import { createZip } from '../../src/core/zip-writer.js'
import { sessionDir } from '../../src/core/paths.js'
import { scanFrames } from '../../src/core/zstd-frames.js'
import { ERROR_CODES, MoverError } from '../../src/core/errors.js'

function makeSessionBytes({ cwd = 'F:\\proj', version = 4, id = 's1', parentSession } = {}) {
  const header = {
    type: 'session',
    version,
    id,
    createdAt: 1700000000000,
    isSeeded: false,
    delegationDepth: 0,
    cwd,
    ...(parentSession !== undefined ? { parentSession } : {}),
  }
  return Buffer.concat([
    zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`)),
    zlib.zstdCompressSync(Buffer.from('{"type":"turn/start","seq":0}\n')),
    zlib.zstdCompressSync(Buffer.from('{"type":"turn/end","seq":1}\n')),
  ])
}

function makeForkPack(parentBytes, childBytes) {
  const manifest = {
    schemaVersion: 2,
    createdAt: '2026-11-10T15:30:00+08:00',
    source: { platform: 'win32', dshVersion: 'test', sessionFormat: 4 },
    mode: 'sessions',
    sessions: [
      {
        id: 'parent-1',
        title: '父会话',
        cwd: 'F:\\proj',
        messageCount: 1,
        sizeBytes: parentBytes.length,
        path: 'sessions/parent-1/session.v4.jsonl.zstd',
      },
      {
        id: 'child-1',
        title: '子会话',
        parentSessionId: 'parent-1',
        cwd: 'F:\\proj',
        messageCount: 1,
        sizeBytes: childBytes.length,
        path: 'sessions/child-1/session.v4.jsonl.zstd',
      },
    ],
    attachments: [],
    workspaces: [],
  }
  return createZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
    { name: 'sessions/parent-1/session.v4.jsonl.zstd', data: parentBytes },
    { name: 'sessions/child-1/session.v4.jsonl.zstd', data: childBytes },
  ])
}

function makeLegacyPack() {
  const bytes = makeSessionBytes({ version: 3 })
  const manifest = {
    schemaVersion: 2,
    createdAt: '2026-11-10T15:30:00+08:00',
    source: { platform: 'win32', dshVersion: 'test', sessionFormat: 3 },
    mode: 'sessions',
    sessions: [
      {
        id: 's1',
        title: '旧格式',
        cwd: 'F:\\proj',
        messageCount: 1,
        sizeBytes: bytes.length,
        path: 'sessions/s1/session.v3.jsonl.zstd',
      },
    ],
    attachments: [],
    workspaces: [],
  }
  return createZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
    { name: 'sessions/s1/session.v3.jsonl.zstd', data: bytes },
  ])
}

test('旧格式包（sessionFormat 3）直接写入 v3 会话文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const result = await importSessionsToDisk({
      buffer: makeLegacyPack(),
      sessionRoot,
      pathMap: { byKey: {} },
      existingSessionIds: [],
    })
    assert.equal(result.written.length, 1)
    assert.ok(result.written[0].path.endsWith('session.v3.jsonl.zstd'))
    const data = await readFile(result.written[0].path)
    const frames = scanFrames(data)
    const header = JSON.parse(
      zlib
        .zstdDecompressSync(data.subarray(frames[0].start, frames[0].end))
        .toString('utf8')
        .slice(0, -1),
    )
    assert.equal(header.version, 3)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('fork 链：new-id 导入时子会话 parentSession 映射到新父 id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const parentBytes = makeSessionBytes({ id: 'parent-1' })
    const childBytes = makeSessionBytes({ id: 'child-1', parentSession: 'parent-1' })
    const result = await importSessionsToDisk({
      buffer: makeForkPack(parentBytes, childBytes),
      sessionRoot,
      pathMap: { byKey: {} },
      existingSessionIds: ['parent-1', 'child-1'],
      policy: { session: 'new-id' },
    })
    assert.equal(result.written.length, 2)
    const parent = result.written.find((item) => item.id === 'parent-1')
    const child = result.written.find((item) => item.id === 'child-1')
    assert.ok(parent && child)
    assert.notEqual(parent.targetId, 'parent-1')
    const childData = await readFile(child.path)
    const childFrames = scanFrames(childData)
    const childHeader = JSON.parse(
      zlib
        .zstdDecompressSync(childData.subarray(childFrames[0].start, childFrames[0].end))
        .toString('utf8')
        .slice(0, -1),
    )
    assert.equal(childHeader.parentSession, parent.targetId)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

function makePack(sessionBytes) {
  const manifest = {
    schemaVersion: 2,
    createdAt: '2026-11-10T15:30:00+08:00',
    source: { platform: 'win32', dshVersion: 'test', sessionFormat: 4 },
    mode: 'sessions+workspaces',
    sessions: [
      {
        id: 's1',
        title: '示例',
        workspaceKey: 'w1',
        cwd: 'F:\\proj',
        messageCount: 2,
        sizeBytes: sessionBytes.length,
        path: 'sessions/s1/session.v4.jsonl.zstd',
      },
    ],
    attachments: [],
    workspaces: [
      {
        key: 'w1',
        title: 'proj',
        sourcePath: 'F:\\proj',
        sourcePlatform: 'win32',
        fileCount: 0,
        sizeBytes: 0,
        root: 'workspaces/w1/files',
      },
    ],
  }
  return createZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
    { name: 'sessions/s1/session.v4.jsonl.zstd', data: sessionBytes },
  ])
}

test('导入会话到目标磁盘并改写 cwd', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const result = await importSessionsToDisk({
      buffer: makePack(makeSessionBytes()),
      sessionRoot,
      pathMap: { byKey: { w1: '/target/proj' } },
    })
    assert.equal(result.written.length, 1)
    assert.deepEqual(result.skipped, [])
    const expected = join(sessionDir(sessionRoot, '/target/proj', 's1'), 'session.v4.jsonl.zstd')
    assert.equal(result.written[0].path, expected)

    const data = await readFile(expected)
    const frames = scanFrames(data)
    const header = JSON.parse(
      zlib.zstdDecompressSync(data.subarray(frames[0].start, frames[0].end))
        .toString('utf8')
        .slice(0, -1),
    )
    assert.equal(header.cwd, '/target/proj')
    assert.equal(frames.length, 3)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

function makePackNoWorkspace(sessionBytes) {
  const manifest = {
    schemaVersion: 2,
    createdAt: '2026-11-10T15:30:00+08:00',
    source: { platform: 'win32', dshVersion: 'test', sessionFormat: 4 },
    mode: 'sessions',
    sessions: [
      {
        id: 's1',
        title: '示例',
        cwd: 'F:\\proj',
        messageCount: 2,
        sizeBytes: sessionBytes.length,
        path: 'sessions/s1/session.v4.jsonl.zstd',
      },
    ],
    attachments: [],
    workspaces: [],
  }
  return createZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
    { name: 'sessions/s1/session.v4.jsonl.zstd', data: sessionBytes },
  ])
}

test('未指定目标 cwd 时按源 cwd 计算目录（避免 _no-cwd 身份不一致）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    const result = await importSessionsToDisk({
      buffer: makePackNoWorkspace(makeSessionBytes()),
      sessionRoot,
      pathMap: { byKey: {} },
    })
    const written = result.written[0]
    assert.ok(written.path.includes('--F-proj--'), written.path)
    assert.ok(!written.path.includes('_no-cwd'), written.path)
    assert.equal(written.cwd, 'F:\\proj')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('已存在会话按默认策略跳过', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    const result = await importSessionsToDisk({
      buffer: makePack(makeSessionBytes()),
      sessionRoot,
      pathMap: { byKey: { w1: '/target/proj' } },
      existingSessionIds: ['s1'],
    })
    assert.equal(result.written.length, 0)
    assert.deepEqual(result.skipped, ['s1'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('overwrite 策略先备份旧文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    const backupRoot = join(dir, 'backups')
    const target = join(sessionDir(sessionRoot, '/target/proj', 's1'), 'session.v4.jsonl.zstd')
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, Buffer.from('old-content'))

    const result = await importSessionsToDisk({
      buffer: makePack(makeSessionBytes()),
      sessionRoot,
      pathMap: { byKey: { w1: '/target/proj' } },
      existingSessionIds: ['s1'],
      policy: { session: 'overwrite' },
      backupRoot,
      now: new Date('2026-11-10T00:00:00Z'),
    })
    assert.equal(result.written[0].action, 'overwrite')
    assert.ok(result.written[0].backupPath)
    const backup = await readFile(result.written[0].backupPath)
    assert.equal(backup.toString(), 'old-content')
    const fresh = await readFile(target)
    assert.notEqual(fresh.toString(), 'old-content')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('overwrite 覆盖写入并保持原 id（cwd 对齐目标）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    const result = await importSessionsToDisk({
      buffer: makePack(makeSessionBytes()),
      sessionRoot,
      pathMap: { byKey: { w1: '/target/proj' } },
      existingSessionIds: ['s1'],
      existingCwdById: new Map([['s1', '/target/proj']]),
      policy: { session: 'overwrite' },
    })
    assert.equal(result.written.length, 1)
    const written = result.written[0]
    assert.equal(written.targetId, 's1')
    assert.equal(written.action, 'overwrite')

    const data = await readFile(written.path)
    const frames = scanFrames(data)
    const header = JSON.parse(
      zlib
        .zstdDecompressSync(data.subarray(frames[0].start, frames[0].end))
        .toString('utf8')
        .slice(0, -1),
    )
    assert.equal(header.id, 's1')
    assert.equal(header.cwd, '/target/proj')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('缺少 manifest 或会话文件时报错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    const emptyZip = createZip([{ name: 'README.txt', data: Buffer.from('x') }])
    await assert.rejects(
      () => importSessionsToDisk({ buffer: emptyZip, sessionRoot, pathMap: { byKey: {} } }),
      (error) => error instanceof MoverError && error.code === ERROR_CODES.PACK_INVALID,
    )

    const noSession = createZip([
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({
            schemaVersion: 2,
            createdAt: '2026-11-10T15:30:00+08:00',
            source: { platform: 'win32', dshVersion: 'test', sessionFormat: 4 },
            mode: 'sessions',
            sessions: [
              {
                id: 's1',
                messageCount: 0,
                sizeBytes: 0,
                path: 'sessions/s1/session.v4.jsonl.zstd',
              },
            ],
            attachments: [],
            workspaces: [],
          }),
        ),
      },
    ])
    await assert.rejects(
      () => importSessionsToDisk({ buffer: noSession, sessionRoot, pathMap: { byKey: {} } }),
      (error) => error instanceof MoverError && error.code === ERROR_CODES.PACK_INVALID,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---- 跨平台导入改写 working-directory/change（ADR-0017） ----

function makeEventSessionBytes({ cwd = 'F:\\proj', events = [] } = {}) {
  const header = {
    type: 'session',
    version: 4,
    id: 's1',
    createdAt: 1700000000000,
    isSeeded: false,
    delegationDepth: 0,
    cwd,
  }
  return Buffer.concat([
    zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`)),
    ...events.map((event) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`))),
  ])
}

function decodeEvents(buffer) {
  return Buffer.concat(
    scanFrames(buffer).map((frame) => zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end))),
  )
    .toString('utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line))
}

test('跨平台导入改写 working-directory/change 事件 cwd（ADR-0017）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const bytes = makeEventSessionBytes({
      events: [
        { type: 'working-directory/change', seq: 2, data: { cwd: 'F:\\proj\\src' } },
        { type: 'turn/end', seq: 3 },
      ],
    })
    const result = await importSessionsToDisk({
      buffer: makePack(bytes),
      sessionRoot,
      pathMap: { byKey: { w1: '/target/proj' } },
      targetPlatform: 'linux',
    })
    const written = result.written[0]
    assert.equal(written.cwdEventsRewritten, 1)

    const events = decodeEvents(await readFile(written.path))
    const header = events[0]
    assert.equal(header.cwd, '/target/proj')
    const change = events.find((event) => event.type === 'working-directory/change')
    assert.equal(change.data.cwd, '/target/proj/src')
    assert.deepEqual(events.find((event) => event.type === 'turn/end'), { type: 'turn/end', seq: 3 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('跨平台导入改写 deliverables/presented 路径与 tool meta.cwd（ADR-0017 补充）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const bytes = makeEventSessionBytes({
      events: [
        {
          type: 'deliverables/presented',
          seq: 2,
          data: {
            files: [{ path: 'F:\\proj\\docs\\a.md' }, { path: 'F:\\proj\\AGENTS.md' }],
          },
        },
        { type: 'tool/result', seq: 3, data: { meta: { cwd: 'F:\\proj' } } },
        { type: 'turn/end', seq: 4 },
      ],
    })
    const result = await importSessionsToDisk({
      buffer: makePack(bytes),
      sessionRoot,
      pathMap: { byKey: { w1: '/target/proj' } },
      targetPlatform: 'linux',
    })
    const written = result.written[0]
    assert.equal(written.fileRefsRewritten, 2)

    const events = decodeEvents(await readFile(written.path))
    assert.equal(events[0].cwd, '/target/proj')
    const presented = events.find((event) => event.type === 'deliverables/presented')
    assert.deepEqual(
      presented.data.files.map((file) => file.path),
      ['docs/a.md', 'AGENTS.md'],
    )
    assert.equal(events.find((event) => event.type === 'tool/result').data.meta.cwd, '/target/proj')
    assert.deepEqual(events.find((event) => event.type === 'turn/end'), { type: 'turn/end', seq: 4 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('跨平台导入归一化 auto 权限预设（ADR-0017 补充二）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const bytes = makeEventSessionBytes({
      events: [
        { type: 'permission/preset', seq: 2, data: { preset: 'auto' } },
        { type: 'sandbox/mode', seq: 3, data: { mode: 'danger-full-access' } },
        { type: 'approval/policy', seq: 4, data: { policy: 'never' } },
        { type: 'turn/end', seq: 5 },
      ],
    })
    const result = await importSessionsToDisk({
      buffer: makePack(bytes),
      sessionRoot,
      pathMap: { byKey: { w1: '/target/proj' } },
      targetPlatform: 'linux',
    })
    const written = result.written[0]
    assert.equal(written.agentStateRewritten, 3)
    const events = decodeEvents(await readFile(written.path))
    assert.equal(events.find((event) => event.type === 'permission/preset').data.preset, 'workspace-write')
    assert.equal(events.find((event) => event.type === 'sandbox/mode').data.mode, 'workspace-write')
    assert.equal(events.find((event) => event.type === 'approval/policy').data.policy, 'ask')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('同平台导入不改写事件字节（ADR-0007 保真）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const bytes = makeEventSessionBytes({
      events: [{ type: 'working-directory/change', seq: 2, data: { cwd: 'F:\\proj\\src' } }],
    })
    const result = await importSessionsToDisk({
      buffer: makePack(bytes),
      sessionRoot,
      pathMap: { byKey: { w1: 'F:\\proj' } },
      targetPlatform: 'win32',
    })
    const written = result.written[0]
    assert.equal(written.cwdEventsRewritten, undefined)

    const events = decodeEvents(await readFile(written.path))
    assert.equal(events[0].cwd, 'F:\\proj')
    assert.equal(
      events.find((event) => event.type === 'working-directory/change').data.cwd,
      'F:\\proj\\src',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('同平台换目录重定位导入触发 workspace-root/change 改写并剥离 host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const bytes = makeEventSessionBytes({
      events: [
        {
          type: 'workspace-root/change',
          seq: 1,
          data: { cwd: 'F:\\proj\\src', host: { id: 'ssh-prod', cwd: '/srv/app' } },
        },
        { type: 'turn/end', seq: 2 },
      ],
    })
    const result = await importSessionsToDisk({
      buffer: makePack(bytes),
      sessionRoot,
      pathMap: { byKey: { w1: 'C:\\target\\proj' } },
      targetPlatform: 'win32',
    })
    const written = result.written[0]
    assert.equal(written.cwdEventsRewritten, 1)

    const events = decodeEvents(await readFile(written.path))
    assert.equal(events[0].cwd, 'C:\\target\\proj')
    const change = events.find((event) => event.type === 'workspace-root/change')
    assert.equal(change.data.cwd, 'C:\\target\\proj\\src')
    assert.equal(Object.hasOwn(change.data, 'host'), false)
    assert.deepEqual(events.find((event) => event.type === 'turn/end'), { type: 'turn/end', seq: 2 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('跨平台导入 workspace-root/change 映射本机 cwd 且剥离远端 host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const bytes = makeEventSessionBytes({
      events: [
        {
          type: 'workspace-root/change',
          seq: 1,
          data: { cwd: 'F:\\proj', host: { id: 'ssh-prod', cwd: '/srv/app' } },
        },
      ],
    })
    const result = await importSessionsToDisk({
      buffer: makePack(bytes),
      sessionRoot,
      pathMap: { byKey: { w1: '/target/proj' } },
      targetPlatform: 'linux',
    })
    const written = result.written[0]
    assert.equal(written.cwdEventsRewritten, 1)
    const events = decodeEvents(await readFile(written.path))
    assert.equal(events[0].cwd, '/target/proj')
    const change = events.find((event) => event.type === 'workspace-root/change')
    assert.equal(change.data.cwd, '/target/proj')
    assert.equal(Object.hasOwn(change.data, 'host'), false)
    assert.equal(JSON.stringify(change).includes('/srv/app'), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('无 targetCwd 的会话不改写事件（保持旧行为）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    const bytes = makeEventSessionBytes({
      events: [{ type: 'working-directory/change', seq: 2, data: { cwd: 'F:\\proj\\src' } }],
    })
    const result = await importSessionsToDisk({
      buffer: makePackNoWorkspace(bytes),
      sessionRoot,
      pathMap: { byKey: {} },
      targetPlatform: 'linux',
    })
    const written = result.written[0]
    assert.equal(written.cwdEventsRewritten, undefined)
    assert.equal(written.cwd, 'F:\\proj')
    const events = decodeEvents(await readFile(written.path))
    assert.equal(
      events.find((event) => event.type === 'working-directory/change').data.cwd,
      'F:\\proj\\src',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// applyImport：host / CLI 共用的导入流水线（ADR-0019）
// ---------------------------------------------------------------------------

function makeApplyImportPack({ workspaceTitles = [], sessionId = 's1' } = {}) {
  const bytes = makeSessionBytes({ id: sessionId, cwd: 'F:/proj' })
  const workspaces = workspaceTitles.map((title, index) => ({
    key: `ws-${index + 1}`,
    title,
    sourcePath: `F:/src/${title}`,
    sourcePlatform: 'win32',
    fileCount: 0,
    sizeBytes: 0,
    root: `workspaces/ws-${index + 1}/files`,
  }))
  const manifest = {
    schemaVersion: 2,
    createdAt: '2026-11-10T15:30:00+08:00',
    source: { platform: 'win32', dshVersion: 'test', sessionFormat: 4 },
    mode: workspaces.length > 0 ? 'workspaces' : 'sessions',
    sessions: [
      {
        id: sessionId,
        title: '会话',
        cwd: 'F:/proj',
        messageCount: 1,
        sizeBytes: bytes.length,
        path: `sessions/${sessionId}/session.v4.jsonl.zstd`,
        ...(workspaces.length > 0 ? { workspaceKey: workspaces[0].key } : {}),
      },
    ],
    attachments: [],
    workspaces,
  }
  return createZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
    { name: `sessions/${sessionId}/session.v4.jsonl.zstd`, data: bytes },
  ])
}

test('applyImport：两个同名工作区规划为两个目录，不静默合并（P1-2）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-apply-'))
  try {
    const sessionRoot = join(dir, 'home', 'sessions')
    const targetRoot = join(dir, 'target')
    const buffer = makeApplyImportPack({ workspaceTitles: ['Report', 'Report'] })
    const result = await applyImport({ buffer, sessionRoot, targetRoot, platform: 'win32' })
    const names = result.targets.map((target) => basename(target.path))
    assert.deepEqual(names, ['Report', 'Report (1)'])
    assert.equal(existsSync(join(targetRoot, 'Report')), true)
    assert.equal(existsSync(join(targetRoot, 'Report (1)')), true)
    assert.equal(result.conflicts.length, 1)
    assert.equal(result.conflicts[0].kind, 'renamed')
    assert.equal(result.conflicts[0].reason, 'already-allocated-in-this-import')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyImport：覆盖策略下未知会话在写盘前失败，不留半成品（P1-1）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-apply-'))
  try {
    const sessionRoot = join(dir, 'home', 'sessions')
    const targetRoot = join(dir, 'target')
    const buffer = makeApplyImportPack()
    await assert.rejects(
      () =>
        applyImport({
          buffer,
          sessionRoot,
          targetRoot,
          platform: 'win32',
          policy: { session: 'overwrite' },
          // 已登记但查不到现有位置（sessionQuery 缺 cwd）= 无法安全覆盖。
          existingSessionIds: ['s1'],
          existingCwdById: new Map(),
        }),
      (error) => error instanceof MoverError && error.code === ERROR_CODES.PACK_INVALID,
    )
    // 预检失败发生在写盘前：会话目录与暂存目录都不能出现。
    assert.equal(existsSync(sessionRoot), false)
    assert.equal(existsSync(targetRoot), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyImport：nonJsonlSessionIds 默认跳过且不写盘', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-apply-'))
  try {
    const sessionRoot = join(dir, 'home', 'sessions')
    const targetRoot = join(dir, 'target')
    const result = await applyImport({
      buffer: makeApplyImportPack(),
      sessionRoot,
      targetRoot,
      platform: 'win32',
      nonJsonlSessionIds: ['s1'],
    })
    assert.equal(result.written.length, 0)
    assert.deepEqual(result.skipped, ['s1'])
    assert.equal(existsSync(sessionRoot), false)
    assert.equal(existsSync(targetRoot), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyImport：nonJsonlSessionIds 覆盖在写盘前以 PACK_INVALID 精确拒绝', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-apply-'))
  try {
    const sessionRoot = join(dir, 'home', 'sessions')
    const targetRoot = join(dir, 'target')
    await assert.rejects(
      () =>
        applyImport({
          buffer: makeApplyImportPack(),
          sessionRoot,
          targetRoot,
          platform: 'win32',
          policy: { session: 'overwrite' },
          existingSessionIds: ['s1'],
          nonJsonlSessionIds: ['s1'],
        }),
      (error) =>
        error instanceof MoverError &&
        error.code === ERROR_CODES.PACK_INVALID &&
        error.message ===
          '对话 s1 当前由 SQLite 存储托管，不支持文件级覆盖；请改用「跳过」策略。',
    )
    assert.equal(existsSync(sessionRoot), false)
    assert.equal(existsSync(targetRoot), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyImport：目标存在 SQLite 会话时全新会话仍写入 JSONL', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-apply-'))
  try {
    const sessionRoot = join(dir, 'home', 'sessions')
    const targetRoot = join(dir, 'target')
    const result = await applyImport({
      buffer: makeApplyImportPack({ sessionId: 's2' }),
      sessionRoot,
      targetRoot,
      platform: 'win32',
      existingSessionIds: ['s1'],
      nonJsonlSessionIds: ['s1'],
    })
    assert.equal(result.written.length, 1)
    assert.equal(result.written[0].id, 's2')
    assert.ok(existsSync(result.written[0].path))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---- Commit 1（G-1）：I-25 / P-09 / P-10 导入级单趟重绑定 ----

function makePlatformEventPack(sessionBytes, { sourcePlatform = 'win32', cwd = 'F:\\proj' } = {}) {
  const manifest = {
    schemaVersion: 2,
    createdAt: '2026-11-10T15:30:00+08:00',
    source: { platform: sourcePlatform, dshVersion: 'test', sessionFormat: 4 },
    mode: 'sessions+workspaces',
    sessions: [
      {
        id: 's1',
        title: '示例',
        workspaceKey: 'w1',
        cwd,
        messageCount: 2,
        sizeBytes: sessionBytes.length,
        path: 'sessions/s1/session.v4.jsonl.zstd',
      },
    ],
    attachments: [],
    workspaces: [
      {
        key: 'w1',
        title: 'proj',
        sourcePath: cwd,
        sourcePlatform,
        fileCount: 0,
        sizeBytes: 0,
        root: 'workspaces/w1/files',
      },
    ],
  }
  return createZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
    { name: 'sessions/s1/session.v4.jsonl.zstd', data: sessionBytes },
  ])
}

test('I-25：同 OS 换目录与跨 OS 导入统一 LOCALIZE_ENV，非 auto 对照原样保留', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const autoEvents = [
      { type: 'user/message', seq: 1, data: { text: '历史正文 F:\\proj\\src 与 auto 不得改写' } },
      { type: 'permission/preset', seq: 2, data: { preset: 'auto' } },
      { type: 'sandbox/mode', seq: 3, data: { mode: 'danger-full-access' } },
      { type: 'approval/policy', seq: 4, data: { policy: 'never' } },
      {
        type: 'workspace-root/change',
        seq: 5,
        data: { cwd: 'F:\\proj\\src', host: { id: 'ssh-ci', cwd: '/srv/remote' } },
      },
    ]
    const winBytes = makeEventSessionBytes({ cwd: 'F:\\proj', events: autoEvents })
    const winSnapshot = Buffer.from(winBytes)
    const sameOs = await importSessionsToDisk({
      buffer: makePlatformEventPack(winBytes, { sourcePlatform: 'win32', cwd: 'F:\\proj' }),
      sessionRoot,
      pathMap: { byKey: { w1: 'D:\\target\\proj' } },
      targetPlatform: 'win32',
    })
    const sameWritten = sameOs.written[0]
    assert.equal(sameWritten.agentStateRewritten, 3)
    assert.equal(sameWritten.cwdEventsRewritten, 1)
    const sameEvents = decodeEvents(await readFile(sameWritten.path))
    assert.equal(sameEvents[0].cwd, 'D:\\target\\proj')
    const sameRoot = sameEvents.find((e) => e.type === 'workspace-root/change')
    assert.equal(sameRoot.data.cwd, 'D:\\target\\proj\\src')
    assert.equal(Object.hasOwn(sameRoot.data, 'host'), false)
    assert.equal(sameEvents.find((e) => e.type === 'permission/preset').data.preset, 'workspace-write')
    assert.equal(sameEvents.find((e) => e.type === 'sandbox/mode').data.mode, 'workspace-write')
    assert.equal(sameEvents.find((e) => e.type === 'approval/policy').data.policy, 'ask')
    assert.equal(
      sameEvents.find((e) => e.type === 'user/message').data.text,
      '历史正文 F:\\proj\\src 与 auto 不得改写',
    )
    assert.equal(Buffer.compare(winBytes, winSnapshot), 0, '源 Buffer 不变')

    // 跨 OS：Win → POSIX
    const targetRoot = join(dir, 'target')
    await mkdir(sessionRoot, { recursive: true })
    const cross = await importSessionsToDisk({
      buffer: makePlatformEventPack(makeEventSessionBytes({ cwd: 'F:\\proj', events: autoEvents }), {
        sourcePlatform: 'win32',
        cwd: 'F:\\proj',
      }),
      sessionRoot,
      pathMap: { byKey: { w1: '/home/u/proj' } },
      targetPlatform: 'linux',
    })
    const crossWritten = cross.written[0]
    assert.equal(crossWritten.agentStateRewritten, 3)
    assert.equal(crossWritten.cwdEventsRewritten, 1)
    const crossEvents = decodeEvents(await readFile(crossWritten.path))
    assert.equal(crossEvents.find((e) => e.type === 'workspace-root/change').data.cwd, '/home/u/proj/src')
    assert.equal(
      Object.hasOwn(crossEvents.find((e) => e.type === 'workspace-root/change').data, 'host'),
      false,
    )
    assert.equal(crossEvents.find((e) => e.type === 'permission/preset').data.preset, 'workspace-write')
    assert.equal(crossEvents.find((e) => e.type === 'sandbox/mode').data.mode, 'workspace-write')
    assert.equal(crossEvents.find((e) => e.type === 'approval/policy').data.policy, 'ask')

    // 对照：read-only + never（从未出现 auto）→ 原样保留
    const controlBytes = makeEventSessionBytes({
      cwd: 'F:\\proj',
      events: [
        { type: 'permission/preset', seq: 2, data: { preset: 'read-only' } },
        { type: 'approval/policy', seq: 3, data: { policy: 'never' } },
        { type: 'sandbox/mode', seq: 4, data: { mode: 'read-only' } },
      ],
    })
    const control = await importSessionsToDisk({
      buffer: makePlatformEventPack(controlBytes, { sourcePlatform: 'win32', cwd: 'F:\\proj' }),
      sessionRoot,
      pathMap: { byKey: { w1: join(targetRoot, 'proj') } },
      targetPlatform: 'linux',
    })
    const controlWritten = control.written[0]
    assert.equal(controlWritten.agentStateRewritten, undefined)
    const controlEvents = decodeEvents(await readFile(controlWritten.path))
    assert.equal(controlEvents.find((e) => e.type === 'permission/preset').data.preset, 'read-only')
    assert.equal(controlEvents.find((e) => e.type === 'approval/policy').data.policy, 'never')
    assert.equal(controlEvents.find((e) => e.type === 'sandbox/mode').data.mode, 'read-only')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('P-09：同 OS 换目录导入映射源根内外 cwd，原生同目录零改写', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const events = [
      { type: 'working-directory/change', seq: 1, data: { cwd: 'F:\\proj\\src\\lib' } },
      { type: 'working-directory/change', seq: 2, data: { cwd: 'D:\\outside\\other' } },
      { type: 'user/message', seq: 3, data: { text: '正文保留 F:\\proj\\src\\lib' } },
    ]
    const bytes = makeEventSessionBytes({ cwd: 'F:\\proj', events })
    const snapshot = Buffer.from(bytes)
    const result = await importSessionsToDisk({
      buffer: makePlatformEventPack(bytes, { sourcePlatform: 'win32', cwd: 'F:\\proj' }),
      sessionRoot,
      pathMap: { byKey: { w1: 'D:\\target\\proj' } },
      targetPlatform: 'win32',
    })
    const written = result.written[0]
    assert.equal(written.cwdEventsRewritten, 2)
    assert.equal(existsSync(written.path), true)
    const eventsOut = decodeEvents(await readFile(written.path))
    assert.equal(eventsOut[0].cwd, 'D:\\target\\proj')
    const cwdChanges = eventsOut.filter((e) => e.type === 'working-directory/change')
    assert.deepEqual(
      cwdChanges.map((e) => e.data.cwd),
      ['D:\\target\\proj\\src\\lib', 'D:\\target\\proj'],
    )
    assert.equal(eventsOut.find((e) => e.type === 'user/message').data.text, '正文保留 F:\\proj\\src\\lib')
    assert.equal(Buffer.compare(bytes, snapshot), 0, '源 Buffer 不变')

    // 原生同目录：linux → linux，cwd 与 targetCwd 相等、无 host、无 auto → 逐字节全等零改写
    const nativeBytes = makeEventSessionBytes({
      cwd: '/native/proj',
      events: [
        { type: 'working-directory/change', seq: 1, data: { cwd: '/native/proj/src' } },
        { type: 'user/message', seq: 2, data: { text: 'native' } },
      ],
    })
    const nativeSnapshot = Buffer.from(nativeBytes)
    const native = await importSessionsToDisk({
      buffer: makePlatformEventPack(nativeBytes, { sourcePlatform: 'linux', cwd: '/native/proj' }),
      sessionRoot,
      pathMap: { byKey: { w1: '/native/proj' } },
      targetPlatform: 'linux',
    })
    const nativeWritten = native.written[0]
    assert.equal(nativeWritten.cwdEventsRewritten, undefined)
    assert.equal(nativeWritten.fileRefsRewritten, undefined)
    assert.equal(nativeWritten.agentStateRewritten, undefined)
    const nativeOut = await readFile(nativeWritten.path)
    assert.equal(Buffer.compare(nativeOut, nativeSnapshot), 0, '原生同目录事件 Buffer 逐字节全等')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('P-10：workspace-root/change 跨平台与同平台换目录剥离 host，原生同目录零重压', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-import-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    await mkdir(sessionRoot, { recursive: true })
    const events = [
      {
        type: 'workspace-root/change',
        seq: 1,
        data: { cwd: 'F:\\proj\\src', host: { id: 'ssh-ci-remote', cwd: '/srv/app' } },
      },
      { type: 'user/message', seq: 2, data: { text: '正文 workspace-root/change 不动' } },
    ]
    const bytes = makeEventSessionBytes({ cwd: 'F:\\proj', events })
    // ① 跨平台 win32 → linux
    const cross = await importSessionsToDisk({
      buffer: makePlatformEventPack(bytes, { sourcePlatform: 'win32', cwd: 'F:\\proj' }),
      sessionRoot,
      pathMap: { byKey: { w1: '/home/u/proj' } },
      targetPlatform: 'linux',
    })
    const crossEvents = decodeEvents(await readFile(cross.written[0].path))
    const crossRoot = crossEvents.find((e) => e.type === 'workspace-root/change')
    assert.equal(crossRoot.data.cwd, '/home/u/proj/src')
    assert.equal(Object.hasOwn(crossRoot.data, 'host'), false)
    assert.equal(cross.written[0].cwdEventsRewritten, 1)
    assert.equal(JSON.stringify(crossEvents).includes('ssh-ci-remote'), false)
    assert.equal(crossEvents.find((e) => e.type === 'user/message').data.text, '正文 workspace-root/change 不动')

    // ② 同平台换目录 win32 → win32（不得因同平台跳过 LOCALIZE_ENV）
    const same = await importSessionsToDisk({
      buffer: makePlatformEventPack(bytes, { sourcePlatform: 'win32', cwd: 'F:\\proj' }),
      sessionRoot,
      pathMap: { byKey: { w1: 'D:\\target\\proj' } },
      targetPlatform: 'win32',
    })
    const sameEvents = decodeEvents(await readFile(same.written[0].path))
    const sameRoot = sameEvents.find((e) => e.type === 'workspace-root/change')
    assert.equal(sameRoot.data.cwd, 'D:\\target\\proj\\src')
    assert.equal(Object.hasOwn(sameRoot.data, 'host'), false)
    assert.equal(same.written[0].cwdEventsRewritten, 1)
    assert.equal(JSON.stringify(sameEvents).includes('ssh-ci-remote'), false)

    // ③ 原生同目录：事件 cwd 已等于 targetCwd、无 host、无 auto → 逐字节全等
    const nativeBytes = makeEventSessionBytes({
      cwd: '/native/proj',
      events: [{ type: 'workspace-root/change', seq: 1, data: { cwd: '/native/proj/src' } }],
    })
    const native = await importSessionsToDisk({
      buffer: makePlatformEventPack(nativeBytes, { sourcePlatform: 'linux', cwd: '/native/proj' }),
      sessionRoot,
      pathMap: { byKey: { w1: '/native/proj' } },
      targetPlatform: 'linux',
    })
    assert.equal(native.written[0].cwdEventsRewritten, undefined)
    assert.equal(Buffer.compare(await readFile(native.written[0].path), nativeBytes), 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---- Commit 3（G-2 / G-5）：I-13 / I-34 / I-35 ----

function readHeaderOf(buffer) {
  const frames = scanFrames(buffer)
  return JSON.parse(
    zlib
      .zstdDecompressSync(buffer.subarray(frames[0].start, frames[0].end))
      .toString('utf8')
      .slice(0, -1),
  )
}

test('I-13：未分组会话落到 <targetRoot>/_ungrouped（绝对 cwd），不进入任何工作区目录', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-i13-'))
  try {
    const sessionRoot = join(dir, 'home', 'sessions')
    const targetRoot = resolve(dir, 'target')
    // 包只含无 workspaceKey 的会话，源 cwd 是源平台绝对路径。
    const result = await applyImport({
      buffer: makePackNoWorkspace(makeSessionBytes({ cwd: 'F:\\src\\loose' })),
      sessionRoot,
      targetRoot: dir + '/target',
      platform: 'win32',
    })
    assert.equal(result.written.length, 1)
    const written = result.written[0]
    assert.equal(written.cwd, resolve(targetRoot, '_ungrouped'))
    assert.equal(isAbsolute(written.cwd), true)
    assert.ok(
      written.path.startsWith(join(sessionDir(sessionRoot, resolve(targetRoot, '_ungrouped'), 's1'))),
      written.path,
    )
    const dirStat = await stat(resolve(targetRoot, '_ungrouped'))
    assert.equal(dirStat.isDirectory(), true)
    const header = readHeaderOf(await readFile(written.path))
    assert.equal(header.cwd, resolve(targetRoot, '_ungrouped'))
    // 未归组不产生任何工作区目标。
    assert.deepEqual(result.targets, [])
    // 后续登记其它工作区不会被旧兜底吞并：未分组会话目录与其它工作区目录完全隔离。
    const manifest = result.manifest
    assert.equal(manifest.sessions[0].workspaceKey, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('I-13：有工作区时未分组会话仍落在 _ungrouped 而非工作区目录', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-i13-'))
  try {
    const sessionRoot = join(dir, 'home', 'sessions')
    const targetRoot = join(dir, 'target')
    const bytes = makeSessionBytes({ id: 's_loose', cwd: 'F:\\proj' })
    const manifest = {
      schemaVersion: 2,
      createdAt: '2026-11-10T15:30:00+08:00',
      source: { platform: 'win32', dshVersion: 'test', sessionFormat: 4 },
      mode: 'sessions+workspaces',
      sessions: [
        {
          id: 's_loose',
          title: '未归组',
          cwd: 'F:\\proj',
          messageCount: 1,
          sizeBytes: bytes.length,
          path: 'sessions/s_loose/session.v4.jsonl.zstd',
        },
      ],
      attachments: [],
      workspaces: [
        {
          key: 'w1',
          title: 'OtherWs',
          sourcePath: 'F:\\proj',
          sourcePlatform: 'win32',
          fileCount: 0,
          sizeBytes: 0,
          root: 'workspaces/w1/files',
        },
      ],
    }
    const buffer = createZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
      { name: 'sessions/s_loose/session.v4.jsonl.zstd', data: bytes },
    ])
    const result = await applyImport({ buffer, sessionRoot, targetRoot, platform: 'win32' })
    assert.equal(result.targets[0].path, join(targetRoot, 'OtherWs'))
    assert.equal(result.written[0].cwd, join(targetRoot, '_ungrouped'))
    assert.ok(
      result.written[0].path.startsWith(
        sessionDir(sessionRoot, join(targetRoot, '_ungrouped'), 's_loose'),
      ),
      result.written[0].path,
    )
    assert.equal(
      result.written[0].path.includes(join('OtherWs', 's_loose')),
      false,
      '未分组会话不得落入工作区 OtherWs',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('I-14：missing-parent 的子会话不写盘（磁盘无文件、无目录），父不被复活', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-i14-'))
  try {
    const sessionRoot = join(dir, 'home', 'sessions')
    const targetRoot = join(dir, 'target')
    const childBytes = makeSessionBytes({ id: 'c_orphan', cwd: '/src', parentSession: 'p_missing' })
    const manifest = {
      schemaVersion: 2,
      createdAt: '2026-11-10T15:30:00+08:00',
      source: { platform: 'win32', dshVersion: 'test', sessionFormat: 4 },
      mode: 'sessions',
      sessions: [
        {
          id: 'c_orphan',
          title: '孤儿',
          parentSessionId: 'p_missing',
          origin: 'subagent',
          cwd: '/src',
          messageCount: 1,
          sizeBytes: childBytes.length,
          path: 'sessions/c_orphan/session.v4.jsonl.zstd',
        },
      ],
      attachments: [],
      workspaces: [],
    }
    const buffer = createZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
      { name: 'sessions/c_orphan/session.v4.jsonl.zstd', data: childBytes },
    ])
    const result = await applyImport({ buffer, sessionRoot, targetRoot, platform: 'win32' })
    assert.equal(result.written.length, 0)
    assert.deepEqual(result.skipped, ['c_orphan'])
    assert.equal(existsSync(sessionRoot), false)
    assert.equal(existsSync(join(targetRoot, '_ungrouped')), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('I-34：标题恰为 "_ungrouped" 的用户工作区顺延，与未分组会话物理隔离', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-i34-'))
  try {
    const sessionRoot = join(dir, 'home', 'sessions')
    const targetRoot = join(dir, 'target')
    const wsBytes = makeSessionBytes({ id: 's_ws', cwd: 'F:\\src\\ungrouped-named' })
    const looseBytes = makeSessionBytes({ id: 's_loose', cwd: 'F:\\src\\loose' })
    const manifest = {
      schemaVersion: 2,
      createdAt: '2026-11-10T15:30:00+08:00',
      source: { platform: 'win32', dshVersion: 'test', sessionFormat: 4 },
      mode: 'sessions+workspaces',
      sessions: [
        {
          id: 's_ws',
          title: '用户工作区会话',
          workspaceKey: 'ws-1',
          cwd: 'F:\\src\\ungrouped-named',
          messageCount: 1,
          sizeBytes: wsBytes.length,
          path: 'sessions/s_ws/session.v4.jsonl.zstd',
        },
        {
          id: 's_loose',
          title: '未分组',
          cwd: 'F:\\src\\loose',
          messageCount: 1,
          sizeBytes: looseBytes.length,
          path: 'sessions/s_loose/session.v4.jsonl.zstd',
        },
      ],
      attachments: [],
      workspaces: [
        {
          key: 'ws-1',
          title: '_ungrouped',
          sourcePath: 'F:\\src\\ungrouped-named',
          sourcePlatform: 'win32',
          fileCount: 1,
          sizeBytes: 5,
          root: 'workspaces/ws-1/files',
        },
      ],
    }
    const buffer = createZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
      { name: 'sessions/s_ws/session.v4.jsonl.zstd', data: wsBytes },
      { name: 'sessions/s_loose/session.v4.jsonl.zstd', data: looseBytes },
      { name: 'workspaces/ws-1/files/a.txt', data: Buffer.from('hello') },
    ])
    const result = await applyImport({ buffer, sessionRoot, targetRoot, platform: 'win32' })
    assert.equal(result.targets.length, 1)
    assert.equal(result.targets[0].action, 'rename')
    assert.equal(result.targets[0].path, join(targetRoot, '_ungrouped (1)'))
    const wsWritten = result.written.find((w) => w.id === 's_ws')
    const looseWritten = result.written.find((w) => w.id === 's_loose')
    assert.equal(wsWritten.cwd, join(targetRoot, '_ungrouped (1)'))
    assert.equal(looseWritten.cwd, join(targetRoot, '_ungrouped'))
    assert.ok(wsWritten.path.startsWith(sessionDir(sessionRoot, join(targetRoot, '_ungrouped (1)'), 's_ws')))
    assert.ok(looseWritten.path.startsWith(sessionDir(sessionRoot, join(targetRoot, '_ungrouped'), 's_loose')))
    assert.equal(existsSync(join(targetRoot, '_ungrouped (1)', 'a.txt')), true)
    assert.equal(existsSync(join(targetRoot, '_ungrouped', 'a.txt')), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('I-35：fileCount:0 的仅归组工作区复用已登记目标目录，不清空/覆盖/备份已有文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-i35-'))
  try {
    const sessionRoot = join(dir, 'home', 'sessions')
    const targetRoot = join(dir, 'target')
    const myApp = join(targetRoot, 'My App')
    await mkdir(myApp, { recursive: true })
    await writeFile(join(myApp, 'README.md'), 'local-edit')
    const bytes = makeSessionBytes({ id: 's1', cwd: '/src/My App' })
    const manifest = {
      schemaVersion: 2,
      createdAt: '2026-11-10T15:30:00+08:00',
      source: { platform: 'linux', dshVersion: 'test', sessionFormat: 4 },
      mode: 'sessions',
      sessions: [
        {
          id: 's1',
          title: '会话',
          workspaceKey: 'w1',
          cwd: '/src/My App',
          messageCount: 1,
          sizeBytes: bytes.length,
          path: 'sessions/s1/session.v4.jsonl.zstd',
        },
      ],
      attachments: [],
      workspaces: [
        {
          key: 'w1',
          title: 'My App',
          sourcePath: '/src/My App',
          sourcePlatform: 'linux',
          fileCount: 0,
          sizeBytes: 0,
          root: 'workspaces/w1/files',
        },
      ],
    }
    const buffer = createZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
      { name: 'sessions/s1/session.v4.jsonl.zstd', data: bytes },
    ])
    const backupRoot = join(dir, 'backup')
    const result = await applyImport({
      buffer,
      sessionRoot,
      targetRoot,
      platform: process.platform,
      registeredPathKeys: [myApp],
      backupRoot,
    })
    assert.equal(result.targets[0].action, 'reuse')
    assert.equal(result.targets[0].path, myApp)
    assert.equal(result.written[0].cwd, myApp)
    assert.equal(await readFile(join(myApp, 'README.md'), 'utf8'), 'local-edit')
    assert.deepEqual(result.workspaces.written, [])
    assert.deepEqual(result.workspaces.overwritten, [])
    assert.deepEqual(result.workspaces.backups, [])
    assert.equal(existsSync(join(backupRoot, 'workspaces')), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('I-13：直接调用 importSessionsToDisk 传入 targetRoot 时，未分组会话同样映射到 <targetRoot>/_ungrouped', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-i13-direct-'))
  try {
    const sessionRoot = join(dir, 'sessions')
    const targetRoot = join(dir, 'target-root')
    const result = await importSessionsToDisk({
      buffer: makePackNoWorkspace(makeSessionBytes({ id: 's1', cwd: 'F:\\proj' })),
      sessionRoot,
      pathMap: { byKey: {} },
      targetRoot,
    })
    assert.equal(result.written.length, 1)
    assert.equal(result.written[0].cwd, join(targetRoot, '_ungrouped'))
    assert.equal(
      result.written[0].path,
      join(sessionDir(sessionRoot, join(targetRoot, '_ungrouped'), 's1'), 'session.v4.jsonl.zstd'),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
