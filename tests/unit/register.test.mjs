import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { mkdtemp, rm, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { registerWorkspaces } from '../../src/host/register.js'
import { ERROR_CODES, MoverError } from '../../src/core/errors.js'
import { createZip } from '../../src/core/zip-writer.js'
import { mergeImportedWorkspacesIntoStorage } from '../../src/core/workspace-state.js'
import { importPack } from '../../src/host/commands.js'

test('登记工作区并返回实体', async () => {
  const calls = []
  const workspaceRegistry = {
    create: async (path, title) => {
      calls.push({ path, title })
      return { id: `id-${path}`, path, title }
    },
  }
  const result = await registerWorkspaces({
    workspaceRegistry,
    workspaces: [
      { key: 'w1', title: 'P1', targetPath: '/dest/p1' },
      { key: 'w2', title: 'P2', targetPath: '/dest/p2' },
    ],
  })
  assert.equal(result.registered.length, 2)
  assert.equal(result.warnings.length, 0)
  assert.deepEqual(calls[0], { path: '/dest/p1', title: 'P1' })
  assert.equal(result.registered[0].key, 'w1')
  assert.equal(result.registered[0].path, '/dest/p1')
})

test('单个登记失败只记录 warning', async () => {
  const workspaceRegistry = {
    create: async (path) => {
      if (path.includes('bad')) throw new Error('ENOENT')
      return { id: 'ok', path, title: 'T' }
    },
  }
  const result = await registerWorkspaces({
    workspaceRegistry,
    workspaces: [
      { key: 'bad', title: 'Bad', targetPath: '/dest/bad' },
      { key: 'ok', title: 'Ok', targetPath: '/dest/ok' },
    ],
  })
  assert.equal(result.registered.length, 1)
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /工作区登记失败/)
})

test('缺少 registry 时报错', async () => {
  await assert.rejects(
    () => registerWorkspaces({ workspaceRegistry: {}, workspaces: [] }),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.CATALOG_INVALID,
  )
})

function i36SessionBytes(id, cwd) {
  const header = { type: 'session', version: 4, id, createdAt: 1700000000000, isSeeded: false, delegationDepth: 0, cwd }
  return Buffer.concat([
    zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`)),
    zlib.zstdCompressSync(Buffer.from('{"type":"turn/start","seq":0}\n')),
  ])
}

test('I-36：Host importPack 只更新本次写入集 W 的组织状态，skip/无关会话保持不变且无 .tmp-* 残留', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-register-i36-'))
  try {
    const home = join(dir, 'home')
    const targetRoot = join(dir, 'target')
    const targetCwd = join(targetRoot, 'Team')
    await mkdir(join(home, 'storages'), { recursive: true })
    await writeFile(
      join(home, 'storages', 'workspace.json'),
      JSON.stringify({
        unit: { name: 'workspace', version: 2 },
        global: {
          initialized: true,
          workspaceIds: [],
          archivedSessionIds: ['s_keep_arc'],
          pinnedSessionIds: ['s_keep_pin', 's_skip_pin', 's_ow_clear'],
        },
        tables: { workspaces: {} },
      }),
    )
    const sourceCwd = '/src/Team'
    const definitions = [
      { id: 's_new_pin', pinned: true, archived: false },
      { id: 's_new_arc', pinned: false, archived: true },
      { id: 's_both', pinned: true, archived: true },
      { id: 's_ow_clear', pinned: false, archived: false },
      { id: 's_legacy' },
      { id: 's_skip_pin', pinned: false, archived: false, origin: 'subagent', parentSessionId: 'p_gone' },
    ]
    const entries = []
    const sessions = []
    for (const { pinned, archived, ...rest } of definitions) {
      const bytes = i36SessionBytes(rest.id, sourceCwd)
      sessions.push({
        ...rest,
        title: rest.id,
        workspaceKey: 'w1',
        cwd: sourceCwd,
        messageCount: 1,
        sizeBytes: bytes.length,
        path: `sessions/${rest.id}/session.v4.jsonl.zstd`,
        ...(pinned !== undefined ? { pinned } : {}),
        ...(archived !== undefined ? { archived } : {}),
      })
      entries.push({ name: `sessions/${rest.id}/session.v4.jsonl.zstd`, data: bytes })
    }
    const manifest = {
      schemaVersion: 2,
      createdAt: '2026-11-10T15:30:00+08:00',
      source: { platform: 'linux', dshVersion: 'i36', sessionFormat: 4 },
      mode: 'sessions',
      sessions,
      attachments: [],
      workspaces: [
        { key: 'w1', title: 'Team', sourcePath: sourceCwd, sourcePlatform: 'linux', fileCount: 0, sizeBytes: 0, root: 'workspaces/w1/files' },
      ],
    }
    const packPath = join(dir, 'i36.dshpack')
    await writeFile(
      packPath,
      createZip([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
        ...entries,
      ]),
    )
    const result = await importPack(
      {
        dshHome: home,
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
        // s_ow_clear 目标既有（原地覆盖）；s_skip_pin 通过谱系收敛 skip。
        sessionPersistence: {
          list: async () => [
            { header: { id: 's_ow_clear', cwd: targetCwd }, location: { path: 'file' } },
          ],
        },
      },
      packPath,
      targetRoot,
      { sessionPolicy: 'overwrite' },
    )
    assert.equal(result.kind, 'success', result.text)
    const data = JSON.parse(await readFile(join(home, 'storages', 'workspace.json'), 'utf8'))
    const pinned = data.global.pinnedSessionIds
    const archived = data.global.archivedSessionIds
    assert.ok(pinned.includes('s_new_pin'))
    assert.equal(archived.includes('s_new_pin'), false)
    assert.ok(archived.includes('s_new_arc'))
    assert.ok(archived.includes('s_both'))
    assert.equal(pinned.includes('s_both'), false, '归档优先于置顶')
    assert.equal(pinned.includes('s_ow_clear'), false, '覆盖写入 pinned:false 应清除置顶')
    assert.equal(archived.includes('s_ow_clear'), false)
    assert.equal(pinned.includes('s_legacy'), false)
    assert.equal(archived.includes('s_legacy'), false)
    // 无关会话与 skip 会话的原成员关系逐项不变。
    assert.ok(pinned.includes('s_keep_pin'))
    assert.ok(archived.includes('s_keep_arc'))
    assert.ok(pinned.includes('s_skip_pin'), 'skip 会话不得被清除置顶')
    assert.deepEqual([...pinned].sort(), ['s_keep_pin', 's_new_pin', 's_skip_pin'])
    assert.deepEqual([...archived].sort(), ['s_both', 's_keep_arc', 's_new_arc'])
    // 归档会话仍在所属工作区成员中；skip 会话不在。
    const workspace = data.tables.workspaces[data.global.workspaceIds[0]]
    assert.equal(workspace.title, 'Team')
    assert.ok(workspace.sessionIds.includes('s_both'))
    assert.equal(workspace.sessionIds.includes('s_skip_pin'), false)
    // 原子写入后无 .tmp-* 残留。
    const files = await readdir(join(home, 'storages'))
    assert.equal(files.filter((name) => name.includes('.tmp-')).length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('I-17：mergeImportedWorkspacesIntoStorage 迁移覆盖与覆盖转为未分组时从旧工作区解绑，避免双记账', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-register-i17-'))
  try {
    const oldWsPath = join(dir, 'ws-old')
    const newWsPath = join(dir, 'ws-new')
    await mkdir(oldWsPath, { recursive: true })
    await mkdir(newWsPath, { recursive: true })
    const storage = {
      unit: { name: 'workspace', version: 2 },
      global: {
        initialized: true,
        workspaceIds: ['id-old'],
        archivedSessionIds: [],
        pinnedSessionIds: [],
      },
      tables: {
        workspaces: {
          'id-old': {
            path: oldWsPath,
            title: 'Old',
            sessionIds: ['s_migrated', 's_to_ungrouped', 's_keep', 's_skipped'],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        },
      },
    }
    const manifest = {
      workspaces: [{ key: 'w-new', title: 'New', sourcePath: '/src/New' }],
      sessions: [
        { id: 's_migrated', workspaceKey: 'w-new' },
        { id: 's_to_ungrouped' },
        { id: 's_skipped', workspaceKey: 'w-new' },
      ],
    }
    await mergeImportedWorkspacesIntoStorage(storage, {
      manifest,
      targets: [{ workspaceKey: 'w-new', path: newWsPath }],
      written: [
        { id: 's_migrated', targetId: 's_migrated', action: 'overwrite' },
        { id: 's_to_ungrouped', targetId: 's_to_ungrouped', action: 'overwrite' },
        { id: 's_skipped', targetId: 's_skipped', action: 'skip' },
      ],
      platform: process.platform,
    })

    const newWsId = storage.global.workspaceIds.find((id) => id !== 'id-old')
    assert.ok(newWsId, '应新增目标工作区记录')
    assert.deepEqual(
      storage.tables.workspaces['id-old'].sessionIds,
      ['s_keep', 's_skipped'],
      '迁移覆盖到新工作区或未分组的会话必须从旧工作区移除，skip 与无关会话保持不动',
    )
    assert.deepEqual(storage.tables.workspaces[newWsId].sessionIds, ['s_migrated'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ADR-0027：registerWorkspaces 适配 DSH 0.4.0 无 .path 实体并写入附加目录到 environments', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-register-v3-'))
  try {
    const mainDir = join(dir, 'main')
    const extraDir = join(dir, 'extra')
    await mkdir(mainDir, { recursive: true })
    await mkdir(extraDir, { recursive: true })
    const envs = new Map()
    const entities = []
    const workspaceRegistry = {
      environments: {
        get: (id) => envs.get(id),
        require: (id) => {
          const v = envs.get(id)
          if (!v) throw new Error(`missing env ${id}`)
          return v
        },
        mainDirectory: (id) => envs.get(id)?.resources?.[0]?.path,
        setResources: async (id, resources) => {
          const next = { id, resources: [...resources], createdAt: 't', updatedAt: 't' }
          envs.set(id, next)
          return next
        },
      },
      list: () => entities,
      create: async (p, title) => {
        const envId = `env-${entities.length + 1}`
        envs.set(envId, { id: envId, resources: [{ kind: 'dir', path: p }], createdAt: 't', updatedAt: 't' })
        // 严格模拟 DSH 0.4.0：实体无 .path 属性
        const entity = { id: `ws-${entities.length + 1}`, title, defaultEnvironmentId: envId, sessionIds: [] }
        entities.push(entity)
        return entity
      },
    }

    const result = await registerWorkspaces({
      workspaceRegistry,
      workspaces: [{ key: 'ws-1', title: 'Main', targetPath: mainDir, extraPaths: [extraDir] }],
    })
    assert.equal(result.warnings.length, 0)
    assert.equal(result.registered.length, 1)
    assert.equal(result.registered[0].defaultEnvironmentId, 'env-1')
    assert.equal(result.registered[0].path, mainDir)
    assert.equal(result.registered[0].extraPaths.length, 1)
    assert.equal(envs.get('env-1').resources.length, 2)
    assert.equal(envs.get('env-1').resources[0].kind, 'dir')
    assert.equal(envs.get('env-1').resources[1].kind, 'dir')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
