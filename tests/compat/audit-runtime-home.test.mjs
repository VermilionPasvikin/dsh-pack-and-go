/**
 * 防线 ②（源绑定金丝雀残留扫描）与防线 ③（DSH_HOME 落盘文件差集）单测。
 * 全部在 %TEMP% 下带 `.dsh-e2e-marker` 的一次性隔离目录执行，绝不触碰用户真实 ~/.dsh。
 * 运行：node --test --experimental-test-isolation=none "tests/compat/audit-runtime-home.test.mjs"
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import zlib from 'node:zlib'

import {
  auditRuntimeHome,
  runAuditRuntimeHomeCli,
  scanSourceResidue,
} from '../../scripts/compat/audit-runtime-home.mjs'
import { projectKey } from '../../src/core/paths.js'

const CANARY = 'ws-canary-source'
const CANARY_HOST = 'ssh-ci-remote'

/** 安全清理：仅允许 %TEMP% 下、本次创建且带 .dsh-e2e-marker 的目录。 */
function removeTempRoot(root) {
  const resolved = resolve(root)
  const tempPrefix = resolve(tmpdir())
  assert.ok(resolved.startsWith(tempPrefix), `refusing to delete outside TEMP: ${resolved}`)
  assert.ok(resolved !== tempPrefix, 'refusing to delete TEMP root')
  const marker = join(resolved, '.dsh-e2e-marker')
  assert.ok(existsSync(marker), `refusing to delete a directory without the E2E marker: ${resolved}`)
  rmSync(resolved, { recursive: true, force: true })
}

/**
 * 创建一次性隔离夹具：tempRoot/{.dsh-e2e-marker, home/{.dsh-e2e-marker,...}, ws/'我的 项目'}。
 * @param {{ preset?: string, extraEvents?: object[], zstd?: boolean, omitMarker?: boolean }} options
 */
function createFixture(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-pack-and-go-e2e-audit-home-'))
  writeFileSync(join(root, '.dsh-e2e-marker'), 'dsh-e2e\n', 'utf8')
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  const wsPath = join(root, 'workspaces', '我的 项目')
  mkdirSync(join(wsPath, 'src'), { recursive: true })
  const sessionId = 'session-ci-main-audit'
  const header = {
    type: 'session',
    version: 4,
    id: sessionId,
    createdAt: '2026-01-01T00:00:00.000Z',
    cwd: wsPath,
    isSeeded: false,
  }
  const events = [
    { type: 'permission/preset', seq: 1, time: 1700000001000, data: { preset: options.preset ?? 'workspace-write' } },
    { type: 'working-directory/change', seq: 2, time: 1700000001100, data: { cwd: wsPath } },
    { type: 'workspace-root/change', seq: 3, time: 1700000001200, data: { cwd: join(wsPath, 'src') } },
    {
      type: 'user/message',
      seq: 4,
      time: 1700000001300,
      data: {
        id: 'msg-1',
        role: 'user',
        content: [{ type: 'text', text: `历史消息原文：源工作区 ${CANARY}（VERBATIM 对照，不得改写）` }],
      },
    },
    {
      type: 'tool/call',
      seq: 5,
      time: 1700000001400,
      data: {
        id: 'call-1',
        name: 'bash',
        arguments: JSON.stringify({ command: `ls ${CANARY}` }),
        meta: { cwd: wsPath },
      },
    },
    ...(options.extraEvents ?? []),
  ]
  if (options.omitMarker === true) {
    // 直接返回空目录，供“缺少标记”用例使用
    return { root, home, wsPath, sessionId }
  }
  writeFileSync(join(home, '.dsh-e2e-marker'), 'dsh-e2e\n', 'utf8')
  const sessionDir = join(home, 'sessions', projectKey(wsPath), sessionId)
  mkdirSync(sessionDir, { recursive: true })
  const lines = [header, ...events].map((record) => JSON.stringify(record))
  if (options.zstd === true) {
    // 两帧拼接：header 一帧 + 事件一帧，验证 scanFrames 多帧解压路径
    const frame1 = zlib.zstdCompressSync(Buffer.from(`${lines[0]}\n`, 'utf8'))
    const frame2 = zlib.zstdCompressSync(Buffer.from(`${lines.slice(1).join('\n')}\n`, 'utf8'))
    writeFileSync(join(sessionDir, 'session.v4.jsonl.zstd'), Buffer.concat([frame1, frame2]))
  } else {
    writeFileSync(join(sessionDir, 'session.v4.jsonl'), `${lines.join('\n')}\n`, 'utf8')
  }
  const storagesDir = join(home, 'storages')
  mkdirSync(storagesDir, { recursive: true })
  writeFileSync(
    join(storagesDir, 'workspace.json'),
    JSON.stringify({
      format: 1,
      domain: 'workspace',
      version: 2,
      tables: {
        workspaces: {
          'ws-1': { id: 'ws-1', path: wsPath, title: '我的 项目', sessionIds: [sessionId], createdAt: '2026-01-01T00:00:00.000Z' },
        },
      },
    }),
    'utf8',
  )
  return { root, home, wsPath, sessionId, sessionDir, events }
}

function runCli(args) {
  let stdout = ''
  let stderr = ''
  // 受限沙箱（--experimental-test-isolation=none）禁止子进程 spawn，这里直接调用脚本导出的
  // 进程内 CLI 入口；真实命令行路径另由维护验证命令覆盖。
  const status = runAuditRuntimeHomeCli(args, {
    stdout: (text) => { stdout += text },
    stderr: (text) => { stderr += text },
  })
  const line = stdout.trim().split(/\r?\n/).at(-1)
  let report = null
  try {
    report = JSON.parse(line)
  } catch {
    report = null
  }
  return { status, stdout, stderr, report }
}

function writeRel(root, rel, content) {
  const full = join(root, ...rel.split('/'))
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}

test('安全门禁：缺少 .dsh-e2e-marker 的目录被拒绝（退出码 2），且不读取其中内容', () => {
  const fixture = createFixture({ omitMarker: true })
  try {
    writeRel(fixture.home, 'sessions/should-not-be-read.jsonl', 'not-json')
    const cli = runCli(['--home', fixture.home])
    assert.equal(cli.status, 2, cli.stderr)
    assert.ok(cli.report, 'stdout 最后一行应为 JSON')
    assert.equal(cli.report.ok, false)
    assert.match(cli.stderr, /\.dsh-e2e-marker/)
    // 直接调用导出函数同样被拒绝
    assert.throws(() => auditRuntimeHome({ home: fixture.home }), /\.dsh-e2e-marker/)
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('安全门禁：拒绝读取用户默认 ~/.dsh，--allow-open-gaps 非法编号退出码 2', () => {
  const realDefault = join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh')
  const cli = runCli(['--home', realDefault])
  assert.equal(cli.status, 2, cli.stderr)
  assert.match(cli.stderr, /安全门禁拒绝/)

  const fixture = createFixture()
  try {
    const badGap = runCli(['--home', fixture.home, '--allow-open-gaps', 'G-9'])
    assert.equal(badGap.status, 2, badGap.stderr)
    assert.match(badGap.stderr, /非法缺口编号/)
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('合法导入：未知新事件为干净结构化字段、历史正文保留金丝雀 → 退出码 0', () => {
  const fixture = createFixture({
    extraEvents: [{ type: 'experimental/new-event', seq: 6, time: 1700000001500, data: { state: 'clean', nested: { count: 1 } } }],
  })
  try {
    const cli = runCli([
      '--home', fixture.home,
      '--canary', CANARY,
      '--canary-host', CANARY_HOST,
      '--expect-verbatim-canary',
      '--same-platform',
      '--ignore-rel', 'artifacts,imported-workspaces,re-exported.dshpack',
      '--allow-open-gaps', 'G-1,G-2,G-3,G-4',
    ])
    assert.equal(cli.status, 0, `${cli.stderr}\n${cli.stdout}`)
    const report = cli.report
    assert.equal(report.ok, true)
    assert.equal(report.residueCount, 0)
    assert.deepEqual(report.residues, [])
    assert.deepEqual(report.violations, [])
    assert.deepEqual(report.unclassifiedFiles, [])
    assert.equal(report.verbatimCanary.expected, true)
    assert.equal(report.verbatimCanary.found, true)
    assert.equal(report.sessionsScanned, 1)
    assert.ok(report.footprint.counts.packedSurface >= 2, 'packedSurface 至少含会话文件与 workspace.json')
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('防线 ②：未知新事件 experimental/new-event 的结构化字段残留 canary/canaryHost 被精准捕获（退出码 1）', () => {
  const fixture = createFixture({
    extraEvents: [
      {
        type: 'experimental/new-event',
        seq: 6,
        time: 1700000001500,
        data: {
          state: 'clean',
          debug: { sourcePath: `D:/legacy/${CANARY}/跨平台 项目`, hostId: CANARY_HOST },
        },
      },
    ],
  })
  try {
    const cli = runCli(['--home', fixture.home, '--canary', CANARY, '--canary-host', CANARY_HOST, '--expect-verbatim-canary'])
    assert.equal(cli.status, 1, `${cli.stderr}\n${cli.stdout}`)
    const report = cli.report
    assert.equal(report.ok, false)
    assert.ok(report.residueCount >= 2, `应捕获得源路径与 hostId 两处残留，实际 ${report.residueCount}`)
    const sourceHit = report.residues.find(
      (item) => item.eventType === 'experimental/new-event' && item.fieldPath === 'data.debug.sourcePath',
    )
    assert.ok(sourceHit, `未在 residues 中找到精准字段路径: ${JSON.stringify(report.residues)}`)
    assert.equal(sourceHit.sessionId, fixture.sessionId)
    assert.equal(sourceHit.seq, 6)
    assert.match(sourceHit.value, /ws-canary-source/)
    const hostHit = report.residues.find(
      (item) => item.eventType === 'experimental/new-event' && item.fieldPath === 'data.debug.hostId',
    )
    assert.ok(hostHit, '未捕获 canaryHost 残留')
    // 历史正文中的金丝雀被白名单跳过，不计入 residues
    assert.ok(!report.residues.some((item) => item.eventType === 'user/message' || item.eventType === 'tool/call'))
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('防线 ②：user/message 正文与 tool/call.data.arguments 中的 canary 不误报；可正向断言历史正文保留', () => {
  const fixture = createFixture()
  try {
    const report = scanSourceResidue({
      home: fixture.home,
      canary: CANARY,
      canaryHost: CANARY_HOST,
      expectVerbatimCanary: true,
    })
    assert.equal(report.ok, true, JSON.stringify(report.violations))
    assert.equal(report.residueCount, 0)
    assert.equal(report.verbatimCanary.found, true)
    assert.ok(report.verbatimCanary.hits >= 2, 'user/message 正文与 tool/call.arguments 均应计入 verbatim 对照')

    // 如果历史正文被误改写（不再含金丝雀），--expect-verbatim-canary 必须失败
    const rewritten = createFixture()
    try {
      writeRel(
        rewritten.home,
        `sessions/${projectKey(rewritten.wsPath)}/${rewritten.sessionId}/session.v4.jsonl`,
        [JSON.stringify({ type: 'session', version: 4, id: rewritten.sessionId, createdAt: '2026-01-01T00:00:00.000Z', cwd: rewritten.wsPath, isSeeded: false }),
          JSON.stringify({ type: 'permission/preset', seq: 1, data: { preset: 'workspace-write' } }),
          JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'm1', role: 'user', content: [{ type: 'text', text: 'rewritten without source path' }] } })].join('\n') + '\n',
      )
      const failed = scanSourceResidue({ home: rewritten.home, canary: CANARY, expectVerbatimCanary: true })
      assert.equal(failed.ok, false)
      assert.ok(failed.violations.some((v) => v.code === 'verbatim-canary-missing'), JSON.stringify(failed.violations))
      assert.equal(failed.residueCount, 0)
    } finally {
      removeTempRoot(rewritten.root)
    }
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('防线 ②：same-platform 下 permission preset=auto —— 带 --allow-open-gaps G-1 时记入 exemptedGaps 并通过，不带时失败', () => {
  const fixture = createFixture({ preset: 'auto' })
  try {
    // 不带 allowOpenGaps：失败（退出码 1），违规码 permission-preset-auto
    const denied = runCli(['--home', fixture.home, '--same-platform'])
    assert.equal(denied.status, 1, `${denied.stderr}\n${denied.stdout}`)
    assert.equal(denied.report.ok, false)
    assert.deepEqual(denied.report.exemptedGaps, [])
    assert.ok(denied.report.violations.some((v) => v.code === 'permission-preset-auto'), JSON.stringify(denied.report.violations))

    // 带 G-1：过渡期豁免显式记录，不退化为静默忽略
    const allowed = runCli(['--home', fixture.home, '--same-platform', '--allow-open-gaps', 'G-1'])
    assert.equal(allowed.status, 0, `${allowed.stderr}\n${allowed.stdout}`)
    assert.equal(allowed.report.ok, true)
    assert.deepEqual(allowed.report.violations, [])
    assert.equal(allowed.report.exemptedGaps.length, 1)
    assert.equal(allowed.report.exemptedGaps[0].gap, 'G-1')
    assert.equal(allowed.report.exemptedGaps[0].preset, 'auto')
    assert.match(allowed.report.exemptedGaps[0].note, /G-1 过渡期豁免/)
    assert.equal(allowed.report.exemptedGaps[0].sessionId, fixture.sessionId)

    // 非 same-platform：即使给了 G-1 也不豁免（跨平台必须已归一化为 workspace-write）
    const crossPlatform = runCli(['--home', fixture.home, '--allow-open-gaps', 'G-1'])
    assert.equal(crossPlatform.status, 1, `${crossPlatform.stderr}\n${crossPlatform.stdout}`)
    assert.equal(crossPlatform.report.ok, false)
    assert.deepEqual(crossPlatform.report.exemptedGaps, [])
    assert.ok(crossPlatform.report.violations.some((v) => v.code === 'permission-preset-auto'))
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('防线 ②：结构化硬规则违规（workspace-root.data.host / 非相对交付物 / 源 canary cwd）均被检出', () => {
  const fixture = createFixture({
    extraEvents: [
      { type: 'workspace-root/change', seq: 7, time: 1700000001600, data: { cwd: join('C:/tmp', CANARY) } },
      { type: 'deliverables/presented', seq: 8, time: 1700000001700, data: { files: [{ path: 'src/app.js' }, { path: `C:\\Users\\x\\${CANARY}\\a.txt` }] } },
      { type: 'working-directory/change', seq: 9, time: 1700000001800, data: { cwd: `./relative/${CANARY}/proj` } },
    ],
  })
  try {
    const report = auditRuntimeHome({ home: fixture.home, canary: CANARY })
    assert.equal(report.ok, false)
    const codes = new Set(report.violations.map((v) => v.code))
    assert.ok(codes.has('deliverable-path-not-relative-posix'), [...codes].join(','))
    assert.ok(codes.has('structured-cwd-not-absolute'), [...codes].join(','))
    assert.ok(codes.has('structured-cwd-canary'), [...codes].join(','))
    assert.ok(report.residues.some((r) => r.eventType === 'workspace-root/change' && r.fieldPath === 'data.cwd'))
    const deliverable = report.violations.find((v) => v.code === 'deliverable-path-not-relative-posix')
    assert.ok(deliverable.detail.path.includes(CANARY))
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('防线 ③：未知落盘文件 unknown_domain/data.json 被精准捕获（退出码 1）', () => {
  const fixture = createFixture()
  try {
    writeRel(fixture.home, 'unknown_domain/data.json', '{"x":1}\n')
    const cli = runCli(['--home', fixture.home, '--canary', CANARY])
    assert.equal(cli.status, 1, `${cli.stderr}\n${cli.stdout}`)
    assert.equal(cli.report.ok, false)
    assert.equal(cli.report.residueCount, 0)
    assert.deepEqual(cli.report.unclassifiedFiles, ['unknown_domain/data.json'])
    assert.ok(cli.stderr.includes('unknown_domain/data.json'))
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('防线 ③：SPEC 声明的 boundaryExcluded / packedSurface 归类正确，--ignore-rel 仅忽略指定测试暂存路径', () => {
  const fixture = createFixture()
  try {
    writeRel(fixture.home, 'sessions/.segments/deadbeef.json', '{"id":"x","database":"..."}\n')
    writeRel(fixture.home, 'sessions/.segments/sessions.sqlite', 'placeholder')
    writeRel(fixture.home, 'sessions/--proj--/session-x/session.lock', '')
    writeRel(fixture.home, 'sessions/--proj--/session-x/events.jsonl', '')
    writeRel(fixture.home, 'storages/session_projcache/sessions/x.json', '{}')
    writeRel(fixture.home, 'storages/schedule.json', '{}')
    writeRel(fixture.home, 'storages/cua_permissions_abc123.json', '{}')
    writeRel(fixture.home, 'profiles/ci-web/package.json', '{}')
    writeRel(fixture.home, 'cache/x.bin', 'x')
    writeRel(fixture.home, 'attachments/v1/objects/ab/cd', 'x')
    writeRel(fixture.home, 'artifacts/foo.tgz', 'x')
    writeRel(fixture.home, 'imported-workspaces/a/b.txt', 'x')
    const report = auditRuntimeHome({
      home: fixture.home,
      ignoreRel: ['artifacts', 'imported-workspaces', 're-exported.dshpack'],
    })
    // sessions/.segments/sessions.sqlite 尚未归类（真实宿主落盘待观测后再决定是否纳入）；events.jsonl 也不是合法会话名
    assert.deepEqual(report.unclassifiedFiles.sort(), ['sessions/--proj--/session-x/events.jsonl', 'sessions/.segments/sessions.sqlite'])
    const categories = Object.fromEntries(report.footprint.files.map((f) => [f.rel, f.category]))
    assert.equal(categories['sessions/--proj--/session-x/session.lock'], 'boundaryExcluded')
    assert.equal(categories['storages/session_projcache/sessions/x.json'], 'boundaryExcluded')
    assert.equal(categories['storages/schedule.json'], 'boundaryExcluded')
    assert.equal(categories['storages/cua_permissions_abc123.json'], 'boundaryExcluded')
    assert.equal(categories['profiles/ci-web/package.json'], 'boundaryExcluded')
    assert.equal(categories['cache/x.bin'], 'boundaryExcluded')
    assert.equal(categories['sessions/.segments/deadbeef.json'], 'boundaryExcluded')
    assert.equal(categories['attachments/v1/objects/ab/cd'], 'packedSurface')
    assert.equal(categories['artifacts/foo.tgz'], undefined)
    assert.equal(categories['imported-workspaces/a/b.txt'], undefined)
    assert.deepEqual(report.footprint.ignoredRelFiles.sort(), ['artifacts/foo.tgz', 'imported-workspaces/a/b.txt'])
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('防线 ②：历史出现过 auto 但最终生效为 workspace-write 时不误报', () => {
  const fixture = createFixture({
    permissionPreset: 'auto',
    extraEvents: [
      { type: 'permission/preset', seq: 7, time: 1700000001600, data: { preset: 'workspace-write' } },
    ],
  })
  try {
    const cli = runCli(['--home', fixture.home, '--canary', CANARY])
    assert.equal(cli.status, 0, `${cli.stderr}\n${cli.stdout}`)
    assert.equal(cli.report.ok, true)
    assert.deepEqual(cli.report.violations, [])
    assert.deepEqual(cli.report.exemptedGaps, [])
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('防线 ②：压缩会话 session.v4.jsonl.zstd（多帧）被正确解码并扫描', () => {
  const fixture = createFixture({ zstd: true })
  try {
    const report = scanSourceResidue({ home: fixture.home, canary: CANARY, expectVerbatimCanary: true })
    assert.equal(report.sessionsScanned, 1)
    assert.equal(report.residueCount, 0, JSON.stringify(report.violations) + JSON.stringify(report.residues))
    assert.equal(report.verbatimCanary.found, true)
  } finally {
    removeTempRoot(fixture.root)
  }
})

test('防线 ②：v3 storages/workspace.json tables.environments 残留金丝雀被检出（退出码 1），干净重绑通过（退出码 0）', () => {
  const dirty = createFixture()
  const clean = createFixture()
  try {
    writeFileSync(
      join(dirty.home, 'storages', 'workspace.json'),
      JSON.stringify({
        unit: { name: 'workspace', version: 3 },
        global: { initialized: true, workspaceIds: ['ws-1'], archivedSessionIds: [], pinnedSessionIds: [] },
        tables: {
          workspaces: { 'ws-1': { title: '我的 项目', defaultEnvironmentId: 'env-1', sessionIds: [dirty.sessionId] } },
          environments: {
            'env-1': {
              resources: [
                { kind: 'dir', path: dirty.wsPath },
                { kind: 'dir', path: join(dirty.root, `${CANARY}-extra`) },
              ],
            },
          },
        },
      }),
      'utf8',
    )
    const badCli = runCli(['--home', dirty.home, '--canary', CANARY])
    assert.equal(badCli.status, 1)
    assert.ok(badCli.report.violations.some((v) => v.code === 'workspace-environment-path-canary'))

    const cleanExtra = join(clean.root, 'clean-extra')
    mkdirSync(cleanExtra, { recursive: true })
    writeFileSync(
      join(clean.home, 'storages', 'workspace.json'),
      JSON.stringify({
        unit: { name: 'workspace', version: 3 },
        global: { initialized: true, workspaceIds: ['ws-1'], archivedSessionIds: [], pinnedSessionIds: [] },
        tables: {
          workspaces: { 'ws-1': { title: '我的 项目', defaultEnvironmentId: 'env-1', sessionIds: [clean.sessionId] } },
          environments: {
            'env-1': {
              resources: [
                { kind: 'dir', path: clean.wsPath },
                { kind: 'dir', path: cleanExtra },
              ],
            },
          },
        },
      }),
      'utf8',
    )
    const okCli = runCli(['--home', clean.home, '--canary', CANARY])
    assert.equal(okCli.status, 0, `${okCli.stderr}\n${okCli.stdout}`)
    assert.equal(okCli.report.ok, true)
    assert.equal(okCli.report.workspacePaths.length, 2)
  } finally {
    removeTempRoot(dirty.root)
    removeTempRoot(clean.root)
  }
})
