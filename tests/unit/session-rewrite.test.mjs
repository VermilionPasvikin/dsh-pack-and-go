import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  mapSessionCwd,
  rewriteSessionCwd,
  rewriteSessionCwdFile,
  rewriteSessionHeader,
  rewriteSessionWorkingDirectories,
  rewriteSessionFileReferences,
  repairSessionFileReferences,
  normalizeSessionAgentState,
  rebindSessionBuffer,
  readSessionHeaderFromBuffer,
} from '../../src/core/session-rewrite.js'
import { scanFrames } from '../../src/core/zstd-frames.js'
import { ERROR_CODES, MoverError } from '../../src/core/errors.js'

function zstd(text, options) {
  return zlib.zstdCompressSync(Buffer.from(text, 'utf8'), options)
}

function makeSession({ cwd = 'C:\\old\\project', version = 4, checksum = false } = {}) {
  const header = {
    type: 'session',
    version,
    id: 'session-1',
    createdAt: 1700000000000,
    isSeeded: false,
    delegationDepth: 0,
  }
  if (cwd !== undefined) header.cwd = cwd
  const options = checksum
    ? { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } }
    : undefined
  const parts = [
    zstd(`${JSON.stringify(header)}\n`, options),
    zstd('{"type":"turn/start","seq":0}\n'),
    zstd('{"type":"assistant/message","seq":1}\n'),
    zstd('{"type":"turn/end","seq":2}\n'),
  ]
  return { header, buffer: Buffer.concat(parts), parts }
}

function decodeLines(buffer) {
  return Buffer.concat(
    scanFrames(buffer).map((frame) => zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end))),
  )
    .toString('utf8')
    .split('\n')
    .filter((line) => line.length > 0)
}

test('改写后帧数不变', () => {
  const { buffer } = makeSession()
  const out = rewriteSessionCwd(buffer, '/home/me/project')
  assert.equal(scanFrames(out).length, scanFrames(buffer).length)
})

test('header 的 cwd 被改写且其余字段保留', () => {
  const { buffer, header } = makeSession()
  const out = rewriteSessionCwd(buffer, '/home/me/project')
  const first = scanFrames(out)[0]
  const decoded = zlib.zstdDecompressSync(out.subarray(first.start, first.end)).toString('utf8')
  const rewritten = JSON.parse(decoded.slice(0, -1))
  assert.equal(rewritten.cwd, '/home/me/project')
  assert.equal(rewritten.id, header.id)
  assert.equal(rewritten.version, 4)
  assert.equal(rewritten.createdAt, header.createdAt)
})

test('其余帧字节完全一致', () => {
  const { buffer } = makeSession()
  const beforeFirstEnd = scanFrames(buffer)[0].end
  const out = rewriteSessionCwd(buffer, '/home/me/project')
  const afterFirstEnd = scanFrames(out)[0].end
  const before = buffer.subarray(beforeFirstEnd)
  const after = out.subarray(afterFirstEnd)
  assert.equal(Buffer.compare(before, after), 0)
})

test('事件行数不变', () => {
  const { buffer } = makeSession()
  const out = rewriteSessionCwd(buffer, '/home/me/project')
  assert.equal(decodeLines(out).length, decodeLines(buffer).length)
})

test('无 cwd 的会话可以补上 cwd', () => {
  const { buffer } = makeSession({ cwd: undefined })
  const out = rewriteSessionCwd(buffer, '/home/me/project')
  const first = scanFrames(out)[0]
  const decoded = JSON.parse(
    zlib.zstdDecompressSync(out.subarray(first.start, first.end)).toString('utf8').slice(0, -1),
  )
  assert.equal(decoded.cwd, '/home/me/project')
})

test('rewriteSessionHeader 改写 cwd 时保留 origin side/rewind 等谱系字段', () => {
  for (const origin of ['side', 'rewind', 'subagent']) {
    const header = {
      type: 'session',
      version: 4,
      id: 'session-lineage',
      createdAt: 1,
      isSeeded: true,
      delegationDepth: 2,
      cwd: 'F:\\old\\project',
      origin,
      agentPreset: 'plan',
      parentSession: 'session-parent',
    }
    const buffer = Buffer.concat([
      zstd(`${JSON.stringify(header)}\n`),
      zstd('{"type":"turn/start","seq":0}\n'),
    ])
    const out = rewriteSessionHeader(buffer, { cwd: '/new/proj' })
    const first = scanFrames(out)[0]
    const rewritten = JSON.parse(
      zlib.zstdDecompressSync(out.subarray(first.start, first.end)).toString('utf8').slice(0, -1),
    )
    assert.equal(rewritten.cwd, '/new/proj')
    assert.equal(rewritten.origin, origin)
    assert.equal(rewritten.isSeeded, true)
    assert.equal(rewritten.delegationDepth, 2)
    assert.equal(rewritten.agentPreset, 'plan')
    assert.equal(rewritten.parentSession, 'session-parent')
  }
})

test('跨版本会话拒绝改写（应走方案 C）', () => {
  const { buffer } = makeSession({ version: 3 })
  assert.throws(
    () => rewriteSessionCwd(buffer, '/home/me/project'),
    (error) =>
      error instanceof MoverError && error.code === ERROR_CODES.SESSION_VERSION_UNSUPPORTED,
  )
})

test('非 session 首行报 E_SESSION_HEADER_INVALID', () => {
  const buffer = zstd('{"type":"turn/start","seq":0}\n')
  assert.throws(
    () => rewriteSessionCwd(buffer, '/x'),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.SESSION_HEADER_INVALID,
  )
})

test('空输入与非法 cwd 报错', () => {
  assert.throws(
    () => rewriteSessionCwd(Buffer.alloc(0), '/x'),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.SESSION_HEADER_INVALID,
  )
  const { buffer } = makeSession()
  assert.throws(
    () => rewriteSessionCwd(buffer, ''),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.SESSION_HEADER_INVALID,
  )
})

test('带 checksum 的首帧改写后仍保留 checksum', () => {
  const { buffer } = makeSession({ checksum: true })
  const before = scanFrames(buffer)[0]
  assert.equal(before.checksum, true)
  const out = rewriteSessionCwd(buffer, '/home/me/project')
  assert.equal(scanFrames(out)[0].checksum, true)
})

test('文件版：读取、改写、写入并可再扫描', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-session-'))
  try {
    const src = join(dir, 'session.v4.jsonl.zstd')
    const dst = join(dir, 'session.out.v4.jsonl.zstd')
    const { buffer } = makeSession()
    await writeFile(src, buffer)
    const result = await rewriteSessionCwdFile(src, dst, '/home/me/project')
    assert.ok(result.bytesWritten > 0)
    assert.equal(result.frames, scanFrames(buffer).length)
    const out = await readFile(dst)
    const first = scanFrames(out)[0]
    const decoded = JSON.parse(
      zlib.zstdDecompressSync(out.subarray(first.start, first.end)).toString('utf8').slice(0, -1),
    )
    assert.equal(decoded.cwd, '/home/me/project')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---- working-directory/change 跨平台改写（ADR-0017） ----

function zstdEvent(event, checksum = false) {
  const options = checksum ? { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } } : undefined
  return zstd(`${JSON.stringify(event)}\n`, options)
}

function makeEventSession({ cwd = 'F:\\old\\project', events = [], checksum = false } = {}) {
  const parts = [makeSession({ cwd, checksum }).parts[0]]
  for (const event of events) parts.push(zstdEvent(event, checksum))
  return Buffer.concat(parts)
}

function decodeEventLines(buffer) {
  return decodeLines(buffer).slice(1).map((line) => JSON.parse(line))
}

const WIN_TO_POSIX = Object.freeze({
  fromCwd: 'F:\\old\\project',
  toCwd: '/home/me/project',
  sourcePlatform: 'win32',
  targetPlatform: 'linux',
})

test('mapSessionCwd：Windows 根与子路径映射到 POSIX 目标', () => {
  assert.equal(mapSessionCwd('F:\\old\\project', WIN_TO_POSIX), '/home/me/project')
  assert.equal(
    mapSessionCwd('F:\\old\\project\\src\\a.js', WIN_TO_POSIX),
    '/home/me/project/src/a.js',
  )
  assert.equal(mapSessionCwd('f:\\OLD\\PROJECT\\Sub', WIN_TO_POSIX), '/home/me/project/Sub')
  assert.equal(mapSessionCwd('F:\\old\\project\\\\', WIN_TO_POSIX), '/home/me/project')
  assert.equal(mapSessionCwd('D:\\other', WIN_TO_POSIX), '/home/me/project')
})

test('mapSessionCwd：POSIX → Windows 转换分隔符', () => {
  const input = {
    fromCwd: '/home/me/project',
    toCwd: 'C:\\work\\proj',
    sourcePlatform: 'linux',
    targetPlatform: 'win32',
  }
  assert.equal(mapSessionCwd('/home/me/project/src/a.js', input), 'C:\\work\\proj\\src\\a.js')
  assert.equal(mapSessionCwd('/home/me/project', input), 'C:\\work\\proj')
  assert.equal(mapSessionCwd('/elsewhere', input), 'C:\\work\\proj')
})

test('mapSessionCwd：已迁移到目标根的路径保持不变（幂等）', () => {
  assert.equal(
    mapSessionCwd('/home/me/project/src/a.js', WIN_TO_POSIX),
    '/home/me/project/src/a.js',
  )
})

test('rewriteSessionWorkingDirectories 只改写 working-directory/change', () => {
  const buffer = makeEventSession({
    events: [
      { type: 'turn/start', seq: 0 },
      { type: 'working-directory/change', seq: 1, data: { cwd: 'F:\\old\\project\\src' } },
      { type: 'command/run', seq: 2, data: { cwd: 'F:\\old\\project' } },
      { type: 'working-directory/change', seq: 3, data: { cwd: 'D:\\elsewhere' } },
      { type: 'turn/end', seq: 4 },
    ],
  })
  const result = rewriteSessionWorkingDirectories(buffer, WIN_TO_POSIX)
  assert.equal(result.rewritten, 2)

  const events = decodeEventLines(result.buffer)
  assert.equal(events.length, 5)
  assert.deepEqual(events[0], { type: 'turn/start', seq: 0 })
  assert.equal(events[1].data.cwd, '/home/me/project/src')
  assert.deepEqual(events[2], {
    type: 'command/run',
    seq: 2,
    data: { cwd: 'F:\\old\\project' },
  })
  assert.equal(events[3].data.cwd, '/home/me/project')
  assert.deepEqual(events[4], { type: 'turn/end', seq: 4 })

  // header 帧字节完全不变
  const before = scanFrames(buffer)[0]
  const after = scanFrames(result.buffer)[0]
  assert.equal(
    Buffer.compare(
      buffer.subarray(before.start, before.end),
      result.buffer.subarray(after.start, after.end),
    ),
    0,
  )
})

test('workspace-root/change 跨平台映射 cwd 并剥离远端 host（ADR-0024 方案 3A）', () => {
  const buffer = makeEventSession({
    events: [
      { type: 'turn/start', seq: 0 },
      {
        type: 'workspace-root/change',
        seq: 1,
        data: {
          cwd: 'F:\\old\\project\\src',
          host: { id: 'ssh-prod', cwd: '/srv/app' },
        },
      },
      { type: 'workspace-root/change', seq: 2, data: { cwd: 'D:\\elsewhere' } },
      { type: 'turn/end', seq: 3 },
    ],
  })
  const result = rewriteSessionWorkingDirectories(buffer, WIN_TO_POSIX)
  assert.equal(result.rewritten, 2)

  const events = decodeEventLines(result.buffer)
  assert.equal(events.length, 4)
  assert.equal(events[1].data.cwd, '/home/me/project/src')
  assert.equal(Object.hasOwn(events[1].data, 'host'), false)
  assert.equal(events[2].data.cwd, '/home/me/project')
  assert.equal(events[0].type, 'turn/start')
  assert.equal(events[3].type, 'turn/end')
})

test('workspace-root/change 的 cwd 已等于目标路径但含 host 仍剥离并计数', () => {
  const buffer = makeEventSession({
    events: [
      {
        type: 'workspace-root/change',
        seq: 1,
        data: {
          cwd: '/home/me/project',
          host: { id: 'ssh-prod', cwd: '/srv/app' },
        },
      },
    ],
  })
  const result = rewriteSessionWorkingDirectories(buffer, WIN_TO_POSIX)
  assert.equal(result.rewritten, 1)
  assert.notEqual(result.buffer, buffer)
  const [event] = decodeEventLines(result.buffer)
  assert.equal(event.data.cwd, '/home/me/project')
  assert.equal(Object.hasOwn(event.data, 'host'), false)
  // host.cwd 是远端路径，绝不能映射 / 改写
  assert.equal(JSON.stringify(event).includes('/srv/app'), false)
})

test('workspace-root/change 与旧 working-directory/change 混合日志均被改写', () => {
  const buffer = makeEventSession({
    events: [
      { type: 'working-directory/change', seq: 1, data: { cwd: 'F:\\old\\project' } },
      { type: 'workspace-root/change', seq: 2, data: { cwd: 'F:\\old\\project\\lib' } },
    ],
  })
  const result = rewriteSessionWorkingDirectories(buffer, WIN_TO_POSIX)
  assert.equal(result.rewritten, 2)
  const events = decodeEventLines(result.buffer)
  assert.equal(events[0].data.cwd, '/home/me/project')
  assert.equal(events[1].data.cwd, '/home/me/project/lib')
})

test('没有目标事件或值未变化时返回原 Buffer', () => {
  const plain = makeEventSession({ events: [{ type: 'turn/start', seq: 0 }] })
  const first = rewriteSessionWorkingDirectories(plain, WIN_TO_POSIX)
  assert.equal(first.rewritten, 0)
  assert.equal(first.buffer, plain)

  const already = makeEventSession({
    events: [{ type: 'working-directory/change', seq: 1, data: { cwd: '/home/me/project/sub' } }],
  })
  const second = rewriteSessionWorkingDirectories(already, WIN_TO_POSIX)
  assert.equal(second.rewritten, 0)
  assert.equal(second.buffer, already)
})

test('只有 header 帧的会话原样返回', () => {
  const headerOnly = makeSession().parts[0]
  const result = rewriteSessionWorkingDirectories(headerOnly, WIN_TO_POSIX)
  assert.equal(result.rewritten, 0)
  assert.equal(result.buffer, headerOnly)
})

test('事件帧 checksum 标志在重压后保留', () => {
  const buffer = makeEventSession({
    checksum: true,
    events: [{ type: 'working-directory/change', seq: 1, data: { cwd: 'F:\\old\\project\\x' } }],
  })
  const result = rewriteSessionWorkingDirectories(buffer, WIN_TO_POSIX)
  assert.equal(result.rewritten, 1)
  for (const frame of scanFrames(result.buffer)) assert.equal(frame.checksum, true)
})

test('chunkBytes 控制事件帧分块且按行边界', () => {
  const long = 'x'.repeat(400)
  const buffer = makeEventSession({
    events: [
      { type: 'working-directory/change', seq: 1, data: { cwd: `F:\\old\\project\\${long}` } },
      { type: 'turn/start', seq: 2 },
    ],
  })
  const result = rewriteSessionWorkingDirectories(buffer, { ...WIN_TO_POSIX, chunkBytes: 200 })
  assert.ok(scanFrames(result.buffer).length > 2)
  const events = decodeEventLines(result.buffer)
  assert.equal(events.length, 2)
  assert.equal(events[0].data.cwd, `/home/me/project/${long}`)
})

test('rewriteSessionWorkingDirectories 参数与版本校验', () => {
  const buffer = makeEventSession({ events: [{ type: 'turn/start', seq: 0 }] })
  assert.throws(
    () => rewriteSessionWorkingDirectories(buffer, { ...WIN_TO_POSIX, toCwd: '' }),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.SESSION_HEADER_INVALID,
  )
  assert.throws(
    () => rewriteSessionWorkingDirectories(buffer, { ...WIN_TO_POSIX, targetPlatform: 'plan9' }),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.SESSION_HEADER_INVALID,
  )
  assert.throws(
    () => rewriteSessionWorkingDirectories(buffer, { ...WIN_TO_POSIX, chunkBytes: 0 }),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.SESSION_HEADER_INVALID,
  )
  const v3 = makeSession({ version: 3 }).parts[0]
  assert.throws(
    () => rewriteSessionWorkingDirectories(v3, WIN_TO_POSIX),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.SESSION_VERSION_UNSUPPORTED,
  )
  assert.throws(
    () => rewriteSessionWorkingDirectories('not a buffer', WIN_TO_POSIX),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.SESSION_HEADER_INVALID,
  )
})

function makeEventsSession(events, { cwd = 'F:\\proj', checksum = false } = {}) {
  const header = {
    type: 'session',
    version: 4,
    id: 'session-1',
    createdAt: 1700000000000,
    isSeeded: false,
    delegationDepth: 0,
    cwd,
  }
  const options = checksum
    ? { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } }
    : undefined
  return Buffer.concat([
    zstd(`${JSON.stringify(header)}\n`, options),
    ...events.map((event) => zstd(`${JSON.stringify(event)}\n`, options)),
  ])
}

test('改写 deliverables/presented 路径与 tool meta.cwd（ADR-0017 补充）', () => {
  const buffer = makeEventsSession([
    {
      type: 'deliverables/presented',
      seq: 2,
      data: {
        files: [
          { path: 'F:\\proj\\docs\\a.md' },
          { path: 'F:\\proj\\AGENTS.md' },
          { path: 'docs/relative.md' },
        ],
      },
    },
    { type: 'tool/result', seq: 3, data: { meta: { cwd: 'F:\\proj' } } },
    { type: 'user/message', seq: 4, data: { text: 'F:\\proj\\docs\\a.md' } },
  ])
  const result = rewriteSessionFileReferences(buffer, {
    fromCwd: 'F:\\proj',
    toCwd: '/home/u/proj',
    sourcePlatform: 'win32',
    targetPlatform: 'linux',
  })
  assert.equal(result.rewritten, 2)
  const events = decodeLines(result.buffer).map((line) => JSON.parse(line))
  const presented = events.find((event) => event.type === 'deliverables/presented')
  assert.deepEqual(
    presented.data.files.map((file) => file.path),
    ['docs/a.md', 'AGENTS.md', 'docs/relative.md'],
  )
  assert.equal(events.find((event) => event.type === 'tool/result').data.meta.cwd, '/home/u/proj')
  assert.equal(
    events.find((event) => event.type === 'user/message').data.text,
    'F:\\proj\\docs\\a.md',
  )
  const headerBefore = scanFrames(buffer)[0]
  const headerAfter = scanFrames(result.buffer)[0]
  assert.deepEqual(
    buffer.subarray(headerBefore.start, headerBefore.end),
    result.buffer.subarray(headerAfter.start, headerAfter.end),
  )
  const again = rewriteSessionFileReferences(result.buffer, {
    fromCwd: 'F:\\proj',
    toCwd: '/home/u/proj',
    sourcePlatform: 'win32',
    targetPlatform: 'linux',
  })
  assert.equal(again.rewritten, 0)
})

test('repairSessionFileReferences 按最长后缀修复绝对路径', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-repair-'))
  try {
    await mkdir(join(dir, 'docs'), { recursive: true })
    await writeFile(join(dir, 'docs', 'a.md'), 'x')
    await writeFile(join(dir, 'AGENTS.md'), 'y')
    const buffer = makeEventsSession([
      {
        type: 'deliverables/presented',
        seq: 2,
        data: {
          files: [
            { path: 'F:\\PersonalProjects\\proj\\docs\\a.md' },
            { path: 'F:\\PersonalProjects\\proj\\AGENTS.md' },
          ],
        },
      },
      { type: 'tool/result', seq: 3, data: { meta: { cwd: 'F:\\PersonalProjects\\proj' } } },
    ])
    const exists = (relative) => existsSync(join(dir, relative))
    const result = repairSessionFileReferences(buffer, { sessionCwd: dir, exists })
    assert.equal(result.rewritten, 2)
    const events = decodeLines(result.buffer).map((line) => JSON.parse(line))
    const presented = events.find((event) => event.type === 'deliverables/presented')
    assert.deepEqual(
      presented.data.files.map((file) => file.path),
      ['docs/a.md', 'AGENTS.md'],
    )
    assert.equal(events.find((event) => event.type === 'tool/result').data.meta.cwd, dir)
    assert.equal(readSessionHeaderFromBuffer(result.buffer).cwd, 'F:\\proj')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('repairSessionFileReferences 修复 workspace-root/change cwd 且保留 host', () => {
  const buffer = makeEventsSession([
    {
      type: 'workspace-root/change',
      seq: 1,
      data: {
        cwd: '/old/linux/project/src',
        host: { id: 'ssh-prod', cwd: '/srv/app' },
      },
    },
    {
      type: 'workspace-root/change',
      seq: 2,
      data: { cwd: 'C:\\new\\target' },
    },
  ])
  const result = repairSessionFileReferences(buffer, { sessionCwd: 'C:\\new\\target' })
  assert.equal(result.rewritten, 1)
  const events = decodeLines(result.buffer).slice(1).map((line) => JSON.parse(line))
  assert.equal(events[0].data.cwd, 'C:\\new\\target')
  assert.deepEqual(events[0].data.host, { id: 'ssh-prod', cwd: '/srv/app' })
  assert.equal(events[1].data.cwd, 'C:\\new\\target')
})

test('normalizeSessionAgentState 归一化 auto 权限预设', () => {
  const buffer = makeEventsSession([
    { type: 'permission/preset', seq: 2, data: { preset: 'workspace-write' } },
    { type: 'sandbox/mode', seq: 3, data: { mode: 'workspace-write' } },
    { type: 'permission/preset', seq: 4, data: { preset: 'auto' } },
    { type: 'sandbox/mode', seq: 5, data: { mode: 'danger-full-access' } },
    { type: 'approval/policy', seq: 6, data: { policy: 'never' } },
    { type: 'turn/end', seq: 7 },
  ])
  const result = normalizeSessionAgentState(buffer)
  assert.equal(result.rewritten, 3)
  const events = decodeLines(result.buffer).map((line) => JSON.parse(line))
  assert.deepEqual(
    events.filter((event) => event.type === 'permission/preset').map((event) => event.data.preset),
    ['workspace-write', 'workspace-write'],
  )
  assert.deepEqual(
    events.filter((event) => event.type === 'sandbox/mode').map((event) => event.data.mode),
    ['workspace-write', 'workspace-write'],
  )
  assert.equal(events.find((event) => event.type === 'approval/policy').data.policy, 'ask')
  assert.equal(events.find((event) => event.type === 'turn/end').seq, 7)

  const plain = makeEventsSession([{ type: 'turn/end', seq: 2 }])
  const plainResult = normalizeSessionAgentState(plain)
  assert.equal(plainResult.rewritten, 0)
  assert.deepEqual(plainResult.buffer, plain)
})

// ---- G-4：单趟会话重绑定管道（I-40 / P-09 / P-10） ----

test('I-40：rebindSessionBuffer 单趟扫描完成全部目标改写且 VERBATIM 行逐字节无漂移', () => {
  const header = {
    type: 'session',
    version: 4,
    id: 'session-old',
    cwd: 'F:\\old\\project',
    createdAt: 1700000000000,
    isSeeded: true,
    delegationDepth: 2,
    origin: 'subagent',
    agentPreset: 'plan',
  }
  const verbatimLines = [
    '{"type":"user/message","seq":20,"data":{"text":"F:\\\\old\\\\project\\\\src\\\\a.js 是源路径文本"}}',
    '{ "seq" : 21 , "data" : { "text" : "working-directory/change permission/preset auto" } , "type" : "assistant/message" }',
    '{"type":"tool/result","seq":22,"data":{"output":"workspace-root/change host cwd F:\\\\old\\\\project"}}',
    '{"type":"reasoning/summary","seq":23,"data":{"text":"tool/call tool/result deliverables/presented"}}',
    '{ "type": "plugin:my-ext/custom", "seq": 24, "data": { "cwd": "F:\\\\old\\\\project\\\\src", "host": { "id": "keep" } } }',
  ]
  const rewriteEvents = [
    { type: 'working-directory/change', seq: 1, data: { cwd: 'F:\\old\\project\\src' } },
    {
      type: 'workspace-root/change',
      seq: 2,
      data: { cwd: 'F:\\old\\project\\src', host: { id: 'ssh-prod', cwd: '/srv/app' } },
    },
    {
      type: 'deliverables/presented',
      seq: 3,
      data: {
        files: [
          { path: 'F:\\old\\project\\docs\\a.md' },
          { path: 'F:\\old\\project\\AGENTS.md' },
          { path: 'docs/rel.md' },
        ],
      },
    },
    { type: 'tool/call', seq: 4, data: { meta: { cwd: 'F:\\old\\project\\src' } } },
    { type: 'tool/result', seq: 5, data: { meta: { cwd: 'F:\\old\\project' } } },
    { type: 'tool/ptc-dispatch', seq: 6, data: { meta: { cwd: 'F:\\old\\project\\lib' } } },
    { type: 'tool/ptc-dispatch/run', seq: 7, data: { meta: { cwd: 'F:\\old\\project\\bin' } } },
    { type: 'permission/preset', seq: 8, data: { preset: 'auto' } },
    { type: 'sandbox/mode', seq: 9, data: { mode: 'danger-full-access' } },
    { type: 'approval/policy', seq: 10, data: { policy: 'never' } },
  ]
  const rawLineStrings = [
    JSON.stringify(header),
    ...rewriteEvents.map((event) => JSON.stringify(event)),
    ...verbatimLines,
  ]
  const buffer = Buffer.concat(
    rawLineStrings.map((line) =>
      zstd(`${line}\n`, { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } }),
    ),
  )
  const originalRawLines = decodeLines(buffer)
  let scans = 0
  const result = rebindSessionBuffer(buffer, {
    headerPatch: { cwd: '/home/me/project', id: 'session-new', parentSession: 'session-parent' },
    fromCwd: 'F:\\old\\project',
    toCwd: '/home/me/project',
    sourcePlatform: 'win32',
    targetPlatform: 'linux',
    rewriteWorkingDirs: true,
    rewriteFileRefs: true,
    localizeEnv: true,
    scanFramesFn: (input) => {
      scans += 1
      return scanFrames(input)
    },
  })
  assert.equal(scans, 1, '整次调用只允许 1 次 scanFrames')
  assert.notEqual(result.buffer, buffer)
  assert.equal(result.headerChanged, true)
  assert.equal(result.cwdEventsRewritten, 2)
  assert.equal(result.fileRefsRewritten, 5)
  assert.equal(result.agentStateNormalized, 3)
  assert.equal(result.totalRewritten, 10)

  const outFrames = scanFrames(result.buffer)
  for (const frame of outFrames) assert.equal(frame.checksum, true, '输出帧继承 checksum 标志')
  const outLines = decodeLines(result.buffer)
  assert.equal(outLines.length, originalRawLines.length, '事件行数不变')
  assert.ok(outFrames.length >= 2, '输出仍为 header 帧 + 事件帧')

  const rewrittenHeader = JSON.parse(outLines[0])
  assert.equal(rewrittenHeader.cwd, '/home/me/project')
  assert.equal(rewrittenHeader.id, 'session-new')
  assert.equal(rewrittenHeader.parentSession, 'session-parent')
  assert.equal(rewrittenHeader.origin, 'subagent')
  assert.equal(rewrittenHeader.agentPreset, 'plan')
  assert.equal(rewrittenHeader.isSeeded, true)
  assert.equal(rewrittenHeader.delegationDepth, 2)
  assert.equal(rewrittenHeader.createdAt, 1700000000000)

  const bySeq = new Map(outLines.slice(1).map((line) => {
    const event = JSON.parse(line)
    return [event.seq, event]
  }))
  assert.equal(bySeq.get(1).data.cwd, '/home/me/project/src')
  assert.equal(bySeq.get(2).data.cwd, '/home/me/project/src')
  assert.equal(Object.hasOwn(bySeq.get(2).data, 'host'), false)
  assert.deepEqual(
    bySeq.get(3).data.files.map((file) => file.path),
    ['docs/a.md', 'AGENTS.md', 'docs/rel.md'],
  )
  assert.equal(bySeq.get(4).data.meta.cwd, '/home/me/project/src')
  assert.equal(bySeq.get(5).data.meta.cwd, '/home/me/project')
  assert.equal(bySeq.get(6).data.meta.cwd, '/home/me/project/lib')
  assert.equal(bySeq.get(7).data.meta.cwd, '/home/me/project/bin')
  assert.equal(bySeq.get(8).data.preset, 'workspace-write')
  assert.equal(bySeq.get(9).data.mode, 'workspace-write')
  assert.equal(bySeq.get(10).data.policy, 'ask')

  // V-1~V-4 与未知 plugin:* 行逐字节无漂移
  verbatimLines.forEach((original, index) => {
    assert.equal(outLines[1 + rewriteEvents.length + index], original)
  })
  assert.equal(Buffer.compare(Buffer.from(outLines.join('\n')), Buffer.from(originalRawLines.join('\n'))) !== 0, true)
})

test('I-40：无需改写时返回同一 Buffer 引用且只扫描一次', () => {
  const buffer = makeEventsSession([
    { type: 'turn/start', seq: 1 },
    { type: 'assistant/message', seq: 2, data: { text: 'keep' } },
    { type: 'plugin:unknown', seq: 3, data: { cwd: 'F:\\old\\proj' } },
  ])
  let scans = 0
  const result = rebindSessionBuffer(buffer, {
    fromCwd: 'F:\\old\\proj',
    toCwd: '/home/u/proj',
    sourcePlatform: 'win32',
    targetPlatform: 'linux',
    rewriteWorkingDirs: true,
    rewriteFileRefs: true,
    localizeEnv: true,
    scanFramesFn: (input) => {
      scans += 1
      return scanFrames(input)
    },
  })
  assert.equal(scans, 1)
  assert.equal(result.buffer, buffer)
  assert.equal(result.headerChanged, false)
  assert.equal(result.totalRewritten, 0)
  assert.equal(scanFrames(buffer).length, scanFrames(result.buffer).length)
})

test('I-40：既有五个导出函数以原签名调用保持语义不变', () => {
  const buffer = makeEventsSession(
    [
      { type: 'working-directory/change', seq: 1, data: { cwd: 'F:\\proj\\src' } },
      {
        type: 'workspace-root/change',
        seq: 2,
        data: { cwd: 'F:\\proj\\src', host: { id: 'ssh-prod', cwd: '/srv/app' } },
      },
      {
        type: 'deliverables/presented',
        seq: 3,
        data: { files: [{ path: 'F:\\proj\\docs\\a.md' }] },
      },
      { type: 'tool/call', seq: 4, data: { meta: { cwd: 'F:\\proj' } } },
      { type: 'permission/preset', seq: 5, data: { preset: 'auto' } },
      { type: 'sandbox/mode', seq: 6, data: { mode: 'danger-full-access' } },
      { type: 'approval/policy', seq: 7, data: { policy: 'never' } },
    ],
    { cwd: 'F:\\proj' },
  )
  const input = {
    fromCwd: 'F:\\proj',
    toCwd: '/home/u/proj',
    sourcePlatform: 'win32',
    targetPlatform: 'linux',
  }
  const headerBuf = rewriteSessionHeader(buffer, { cwd: '/home/u/proj' })
  assert.equal(readSessionHeaderFromBuffer(headerBuf).cwd, '/home/u/proj')
  const cwdBuf = rewriteSessionCwd(buffer, '/home/u/proj')
  assert.equal(readSessionHeaderFromBuffer(cwdBuf).cwd, '/home/u/proj')

  const dirs = rewriteSessionWorkingDirectories(buffer, input)
  assert.equal(dirs.rewritten, 2)
  assert.deepEqual(Object.keys(dirs).sort(), ['buffer', 'rewritten'])
  const refs = rewriteSessionFileReferences(buffer, input)
  assert.equal(refs.rewritten, 2)
  assert.deepEqual(Object.keys(refs).sort(), ['buffer', 'rewritten'])
  const agent = normalizeSessionAgentState(buffer)
  assert.equal(agent.rewritten, 3)
  assert.deepEqual(Object.keys(agent).sort(), ['buffer', 'rewritten'])
  // 旧导出语义不变：rewriteSessionWorkingDirectories 仅处理 cwd 事件（strip host 沿既有行为）
  assert.equal(Object.hasOwn(decodeEventLines(dirs.buffer).find((e) => e.type === 'workspace-root/change').data, 'host'), false)
})

test('P-09：同 OS 换目录导入时 working-directory/change 源根内外 cwd 均映射（rebind）', () => {
  const buffer = makeEventSession({
    cwd: 'C:\\Users\\dev\\proj',
    events: [
      { type: 'turn/start', seq: 0 },
      { type: 'working-directory/change', seq: 1, data: { cwd: 'C:\\Users\\dev\\proj\\src\\lib' } },
      { type: 'working-directory/change', seq: 2, data: { cwd: 'D:\\outside\\other' } },
      { type: 'user/message', seq: 3, data: { text: '路径 C:\\Users\\dev\\proj\\src\\lib 只在正文' } },
      { type: 'turn/end', seq: 4 },
    ],
  })
  const result = rebindSessionBuffer(buffer, {
    headerPatch: { cwd: 'D:\\target\\proj' },
    fromCwd: 'C:\\Users\\dev\\proj',
    toCwd: 'D:\\target\\proj',
    sourcePlatform: 'win32',
    targetPlatform: 'win32',
    rewriteWorkingDirs: true,
    rewriteFileRefs: true,
    localizeEnv: true,
  })
  assert.equal(result.headerChanged, true)
  assert.equal(result.cwdEventsRewritten, 2)
  const lines = decodeLines(result.buffer)
  assert.equal(readSessionHeaderFromBuffer(result.buffer).cwd, 'D:\\target\\proj')
  const events = lines.slice(1).map((line) => JSON.parse(line))
  assert.equal(events[1].data.cwd, 'D:\\target\\proj\\src\\lib')
  assert.equal(events[2].data.cwd, 'D:\\target\\proj')
  assert.equal(lines[4], JSON.stringify(events[3]))
  assert.equal(events[3].data.text, '路径 C:\\Users\\dev\\proj\\src\\lib 只在正文')
  // 源 Buffer 不可变
  assert.equal(decodeEventLines(buffer)[1].data.cwd, 'C:\\Users\\dev\\proj\\src\\lib')
})

test('P-10：workspace-root/change 跨 OS / 同 OS 换目录剥离 host，原生同目录无改写', () => {
  const events = [
    {
      type: 'workspace-root/change',
      seq: 1,
      data: { cwd: 'F:\\old\\project\\src', host: { id: 'ssh-prod', cwd: '/srv/app' } },
    },
  ]
  const cross = makeEventSession({ cwd: 'F:\\old\\project', events })
  const crossResult = rebindSessionBuffer(cross, {
    headerPatch: { cwd: '/home/me/project' },
    ...WIN_TO_POSIX,
    rewriteWorkingDirs: true,
    localizeEnv: true,
  })
  const crossEvent = decodeEventLines(crossResult.buffer)[0]
  assert.equal(crossEvent.data.cwd, '/home/me/project/src')
  assert.equal(Object.hasOwn(crossEvent.data, 'host'), false)

  // 同 OS 换目录同样剥离 host（统一 LOCALIZE_ENV）
  const sameOs = makeEventSession({ cwd: 'F:\\old\\project', events })
  const sameOsResult = rebindSessionBuffer(sameOs, {
    headerPatch: { cwd: 'D:\\target\\project' },
    fromCwd: 'F:\\old\\project',
    toCwd: 'D:\\target\\project',
    sourcePlatform: 'win32',
    targetPlatform: 'win32',
    rewriteWorkingDirs: true,
    localizeEnv: true,
  })
  const sameOsEvent = decodeEventLines(sameOsResult.buffer)[0]
  assert.equal(sameOsEvent.data.cwd, 'D:\\target\\project\\src')
  assert.equal(Object.hasOwn(sameOsEvent.data, 'host'), false)
  assert.equal(sameOsResult.cwdEventsRewritten, 1)

  // 原生同目录且无 host / 无 auto：零改写、零重压、返回同一引用
  const native = makeEventSession({
    cwd: '/home/me/project',
    events: [{ type: 'workspace-root/change', seq: 1, data: { cwd: '/home/me/project/src' } }],
  })
  const nativeResult = rebindSessionBuffer(native, {
    headerPatch: { cwd: '/home/me/project' },
    fromCwd: '/home/me/project',
    toCwd: '/home/me/project',
    sourcePlatform: 'linux',
    targetPlatform: 'linux',
    rewriteWorkingDirs: true,
    rewriteFileRefs: true,
    localizeEnv: true,
  })
  assert.equal(nativeResult.buffer, native)
  assert.equal(nativeResult.totalRewritten, 0)
})

test('L-2~L-4：read-only + never（无 auto 预设）不得改动 approval policy', () => {
  const buffer = makeEventsSession([
    { type: 'permission/preset', seq: 1, data: { preset: 'read-only' } },
    { type: 'approval/policy', seq: 2, data: { policy: 'never' } },
    { type: 'sandbox/mode', seq: 3, data: { mode: 'read-only' } },
  ])
  const result = rebindSessionBuffer(buffer, { localizeEnv: true })
  assert.equal(result.agentStateNormalized, 0)
  assert.equal(result.buffer, buffer)
  assert.equal(decodeEventLines(result.buffer)[1].data.policy, 'never')
})

test('L-5 / ADR-0027：environment/change 重绑目标 defaultEnvironmentId、未分组新 UUID 与 repair 保留', () => {
  const buffer = makeEventsSession(
    [
      { type: 'environment/change', seq: 1, data: { id: 'env-source-123' } },
      { type: 'workspace-root/change', seq: 2, data: { cwd: 'F:\\extra-lib' } },
      { type: 'tool/call', seq: 3, data: { meta: { cwd: 'F:\\extra-lib\\src' } } },
    ],
    { cwd: 'F:\\proj' },
  )

  // 有工作区目标环境 ID + 附加目录映射
  const rebound = rebindSessionBuffer(buffer, {
    headerPatch: { cwd: '/target/proj' },
    fromCwd: 'F:\\proj',
    toCwd: '/target/proj',
    sourcePlatform: 'win32',
    targetPlatform: 'darwin',
    rewriteWorkingDirs: true,
    rewriteFileRefs: true,
    localizeEnv: true,
    targetEnvironmentId: 'env-target-999',
    extraPathMappings: [{ fromCwd: 'F:\\extra-lib', toCwd: '/target/extra-lib' }],
  })
  assert.equal(rebound.hasEnvironmentEvent, true)
  assert.equal(rebound.appliedEnvironmentId, 'env-target-999')
  const reboundEvents = decodeEventLines(rebound.buffer)
  assert.equal(reboundEvents[0].data.id, 'env-target-999')
  assert.equal(reboundEvents[1].data.cwd, '/target/extra-lib')
  assert.equal(reboundEvents[2].data.meta.cwd, '/target/extra-lib/src')

  // 无归属会话：不传 targetEnvironmentId 时生成新 UUID
  const ungrouped = rebindSessionBuffer(buffer, { localizeEnv: true })
  assert.equal(ungrouped.hasEnvironmentEvent, true)
  assert.ok(typeof ungrouped.appliedEnvironmentId === 'string' && ungrouped.appliedEnvironmentId.length > 0)
  assert.notEqual(ungrouped.appliedEnvironmentId, 'env-source-123')
  assert.equal(decodeEventLines(ungrouped.buffer)[0].data.id, ungrouped.appliedEnvironmentId)

  // 原地 repair：保持 environment/change.data.id 不改写
  const repaired = repairSessionFileReferences(buffer, { sessionCwd: 'F:\\proj' })
  assert.equal(decodeEventLines(repaired.buffer)[0].data.id, 'env-source-123')
})
