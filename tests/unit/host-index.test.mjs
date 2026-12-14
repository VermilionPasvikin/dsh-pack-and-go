import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildManifest, buildPackToFile } from '../../src/core/export-pack.js'
import { planExport } from '../../src/core/plan-export.js'
import {
  normalizeWorkspacePathKey,
  repairWorkspaceGrouping,
  runSelftestProbes,
} from '../../src/host/index.js'

function makeSessionBytes(id, cwd) {
  const header = {
    type: 'session',
    version: 4,
    id,
    createdAt: 1700000000000,
    isSeeded: false,
    delegationDepth: 0,
    cwd,
  }
  const event = {
    type: 'workspace-root/change',
    seq: 0,
    time: 1700000000100,
    data: { cwd, host: { id: 'ssh-box', cwd: '/remote/work' } },
  }
  return Buffer.concat([
    zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`)),
    zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`)),
  ])
}

test('normalizeWorkspacePathKey：Windows 忽略大小写，Linux 保留大小写', () => {
  assert.equal(normalizeWorkspacePathKey('F:\\Work\\Proj\\', 'win32'), 'f:/work/proj')
  assert.equal(normalizeWorkspacePathKey('f:/work/proj', 'win32'), 'f:/work/proj')
  assert.equal(normalizeWorkspacePathKey('/work/App/', 'linux'), '/work/App')
  assert.equal(normalizeWorkspacePathKey('/work/app/', 'linux'), '/work/app')
  assert.notEqual(
    normalizeWorkspacePathKey('/work/App', 'linux'),
    normalizeWorkspacePathKey('/work/app', 'linux'),
  )
  assert.equal(normalizeWorkspacePathKey('', 'linux'), '')
})

test('repairWorkspaceGrouping：Linux 区分大小写工作区，Windows 按小写归组', async () => {
  const makeWorkspace = (id, path, initial = []) => {
    const sessionIds = [...initial]
    return {
      id,
      path,
      title: id,
      sessionIds,
      attachSession: async (sid) => {
        if (!sessionIds.includes(sid)) sessionIds.push(sid)
      },
      detachSession: async (sid) => {
        const idx = sessionIds.indexOf(sid)
        if (idx >= 0) sessionIds.splice(idx, 1)
      },
    }
  }

  const wsUpper = makeWorkspace('ws-upper', '/work/App')
  const wsLower = makeWorkspace('ws-lower', '/work/app')
  await repairWorkspaceGrouping({
    platform: 'linux',
    workspaceRegistry: { list: () => [wsUpper, wsLower] },
    sessionPersistence: {
      list: async () => [
        { header: { id: 's-upper', cwd: '/work/App' } },
        { header: { id: 's-lower', cwd: '/work/app' } },
      ],
    },
  })
  assert.deepEqual(wsUpper.sessionIds, ['s-upper'])
  assert.deepEqual(wsLower.sessionIds, ['s-lower'])

  const wsWin = makeWorkspace('ws-win', 'C:\\Work\\Proj')
  await repairWorkspaceGrouping({
    platform: 'win32',
    workspaceRegistry: { list: () => [wsWin] },
    sessionPersistence: {
      list: async () => [{ header: { id: 's-win', cwd: 'c:/work/proj/' } }],
    },
  })
  assert.deepEqual(wsWin.sessionIds, ['s-win'])
})

test('runSelftestProbes：串联执行 IMPORT → EXPORT → LIST → FOLLOW → CMD（无 else-if 短路）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-selftest-'))
  try {
    const dshHome = join(dir, 'home')
    const targetRoot = join(dir, 'target')
    const packPath = join(dir, 'in.dshpack')
    const exportOut = join(dir, 'out.dshpack')
    const logFile = join(dir, 'selftest.log')

    const srcFile = join(dir, 'src-s1.zstd')
    const bytes = makeSessionBytes('s-selftest-1', 'F:\\SrcProj')
    await writeFile(srcFile, bytes)
    const plan = planExport({
      sessions: [{ packPath: 'sessions/s-selftest-1/session.v4.jsonl.zstd', sizeBytes: bytes.length }],
      workspaces: [],
      includeFiles: false,
    })
    const manifest = buildManifest({
      platform: 'win32',
      dshVersion: '0.3.0-rc.1',
      mode: 'sessions+workspaces',
      sessions: [
        {
          id: 's-selftest-1',
          title: 'Selftest Session',
          workspaceKey: 'ws-1',
          cwd: 'F:\\SrcProj',
          messageCount: 1,
          sizeBytes: bytes.length,
          path: 'sessions/s-selftest-1/session.v4.jsonl.zstd',
        },
      ],
      workspaces: [
        {
          key: 'ws-1',
          title: 'SrcProj',
          sourcePath: 'F:\\SrcProj',
          sourcePlatform: 'win32',
          fileCount: 0,
          sizeBytes: 0,
          root: 'workspaces/ws-1/files',
        },
      ],
    })
    await buildPackToFile({
      plan,
      sourcePaths: { 'sessions/s-selftest-1/session.v4.jsonl.zstd': srcFile },
      manifest,
      outputPath: packPath,
    })

    const workspaces = []
    const workspaceRegistry = {
      list: () => workspaces,
      create: async (path, title) => {
        const entity = {
          id: `ws-${workspaces.length + 1}`,
          path,
          title,
          sessionIds: [],
          attachSession: async (sid) => {
            if (!entity.sessionIds.includes(sid)) entity.sessionIds.push(sid)
          },
        }
        workspaces.push(entity)
        return entity
      },
    }

    const sessionRoot = join(dshHome, 'sessions')
    const sessionPersistence = {
      list: async () => {
        const { scanExistingSessionIds } = await import('../../src/host/commands.js')
        const { sessionDir } = await import('../../src/core/paths.js')
        const scanned = await scanExistingSessionIds(sessionRoot)
        const rows = []
        for (const [id, cwd] of scanned) {
          const file = join(sessionDir(sessionRoot, cwd, id), 'session.v4.jsonl.zstd')
          const raw = await readFile(file)
          rows.push({
            header: { id, cwd, createdAt: 1, version: 4, isSeeded: false, delegationDepth: 0 },
            sizeBytes: raw.length,
            location: { kind: 'jsonl', path: file },
          })
        }
        return rows
      },
    }

    const services = {
      sessionController: {
        list: async () => ({
          items: workspaces.flatMap((ws) =>
            ws.sessionIds.map((id) => ({
              sessionId: id,
              cwd: ws.path,
              blank: false,
              agentAvailable: true,
              formatStatus: 'current',
              projections: { values: { title: 'Selftest Session' } },
            })),
          ),
        }),
        resolveAgent: async (id) => ({ agent: { sessionId: id } }),
      },
      workspaceController: {
        follow: async () => ({
          async *[Symbol.asyncIterator]() {
            yield { type: 'baseline', value: { items: workspaces } }
          },
          dispose() {},
        }),
        insertSessionBefore: async () => {},
      },
    }

    const ctx = {
      workspaceRegistry,
      sessionPersistence,
      commands: {
        find: () => ({ name: 'mover' }),
        execute: async () => ({ result: { kind: 'success', text: '{"ok":true}' } }),
      },
      get: (key) => services[key],
    }
    const execDeps = {
      workspaceRegistry,
      sessionPersistence,
      sessionController: services.sessionController,
      workspaceController: services.workspaceController,
      dshHome,
      platform: 'linux',
      dshVersion: '0.3.0-rc.1',
    }

    await runSelftestProbes(ctx, execDeps, {
      waitMs: 0,
      env: {
        DSH_PACK_AND_GO_SELFTEST: '1',
        DSH_PACK_AND_GO_SELFTEST_LOG: logFile,
        DSH_PACK_AND_GO_SELFTEST_IMPORT: '1',
        DSH_PACK_AND_GO_SELFTEST_PACK: packPath,
        DSH_PACK_AND_GO_SELFTEST_TARGET: targetRoot,
        DSH_PACK_AND_GO_SELFTEST_EXPORT: '1',
        DSH_PACK_AND_GO_SELFTEST_OUT: exportOut,
        DSH_PACK_AND_GO_SELFTEST_LIST: '1',
        DSH_PACK_AND_GO_SELFTEST_FOLLOW: '1',
        DSH_PACK_AND_GO_SELFTEST_CMD: '1',
      },
    })

    const logText = await readFile(logFile, 'utf8')
    assert.match(logText, /DSH-PACK-AND-GO-SELFTEST /)
    assert.match(logText, /DSH-PACK-AND-GO-IMPORT \{"kind":"success"/)
    assert.match(logText, /DSH-PACK-AND-GO-EXPORT /)
    assert.match(logText, /DSH-PACK-AND-GO-LIST count=1/)
    assert.match(logText, /DSH-PACK-AND-GO-SESSION-ROW .*"formatStatus":"current"/)
    assert.match(logText, /DSH-PACK-AND-GO-FOLLOW-OK frames=1/)
    assert.match(logText, /DSH-PACK-AND-GO-CMD-EXEC \{"kind":"success"/)
    assert.match(logText, /DSH-PACK-AND-GO-SELFTEST-DONE/)
    assert.doesNotMatch(logText, /FAILED/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
