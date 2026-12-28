/**
 * 工作区存储（`<dshHome>/storages/workspace.json`）的组织状态（置顶 / 归档）互斥合并
 * 与原子写入（DESIGN §6 / G-3 / G-5）。
 *
 * 规则：
 * - 归档优先于置顶：`archived === true` 时 `pinned` 强制为 false；
 * - 仅本次实际写入集 `W`（action ∈ {import, overwrite}）的会话被更新；
 *   目标原有的无关会话与本次 skip 的会话在两集合中的成员关系保持 100% 不变；
 * - 写入经同目录临时文件 `<file>.tmp-<pid>-<uuid>` 后 `rename` 原子替换。
 */

import { randomUUID } from 'node:crypto'
import { readFile, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import { resolveWorkspaceTitle } from './workspace-title.js'

/**
 * 归一化单个会话的互斥组织标志（归档优先）。
 * @param {{ pinned?: boolean, archived?: boolean } | undefined | null} session
 * @returns {{ pinned: boolean, archived: boolean }}
 */
export function normalizeSessionOrganizationFlags(session) {
  const archived = session?.archived === true
  const pinned = archived ? false : session?.pinned === true
  return { pinned, archived }
}

/**
 * 把本次写入会话（W）的组织状态合并到目标 `workspace.json` 的 global 快照。
 * 不修改入参 `current`；返回新的两个有序数组。
 * @param {{ pinnedSessionIds?: string[], archivedSessionIds?: string[] }} [current]
 * @param {Array<{ id?: string, targetId?: string, action?: string, pinned?: boolean, archived?: boolean }>} [writtenSessions]
 * @returns {{ pinnedSessionIds: string[], archivedSessionIds: string[] }}
 */
export function mergeSessionOrganizationState(current = {}, writtenSessions = []) {
  const pinnedSessionIds = Array.isArray(current?.pinnedSessionIds)
    ? [...current.pinnedSessionIds]
    : []
  const archivedSessionIds = Array.isArray(current?.archivedSessionIds)
    ? [...current.archivedSessionIds]
    : []
  const remove = (list, id) => {
    const index = list.indexOf(id)
    if (index >= 0) list.splice(index, 1)
  }
  for (const session of Array.isArray(writtenSessions) ? writtenSessions : []) {
    if (!session || typeof session !== 'object') continue
    // 仅 W：本次真正写入（import / overwrite）的会话。
    if (session.action !== undefined && session.action !== 'import' && session.action !== 'overwrite') {
      continue
    }
    const id = typeof session.targetId === 'string' && session.targetId.length > 0
      ? session.targetId
      : session.id
    if (typeof id !== 'string' || id.length === 0) continue
    const { pinned, archived } = normalizeSessionOrganizationFlags(session)
    if (archived) {
      if (!archivedSessionIds.includes(id)) archivedSessionIds.push(id)
      remove(pinnedSessionIds, id)
    } else if (pinned) {
      if (!pinnedSessionIds.includes(id)) pinnedSessionIds.push(id)
      remove(archivedSessionIds, id)
    } else {
      remove(archivedSessionIds, id)
      remove(pinnedSessionIds, id)
    }
  }
  return { pinnedSessionIds, archivedSessionIds }
}

/**
 * 读取 `<dshHome>/storages/workspace.json`。
 * 文件不存在时返回 `undefined`；JSON 损坏时抛出（由调用方决定降级策略）。
 * @param {string} dshHome
 * @returns {Promise<object | undefined>}
 */
export async function readWorkspaceStorage(dshHome) {
  const file = join(dshHome, 'storages', 'workspace.json')
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
  return JSON.parse(raw)
}

/**
 * 原子更新 `<dshHome>/storages/workspace.json`：同目录临时文件写完后 `rename` 覆盖。
 * `mutator(data)` 可原地修改并返回 `undefined`，或返回替换后的对象。
 * 任何异常都会清理临时文件且不改动原文件。
 * @param {string} dshHome
 * @param {(data: object) => object | void | Promise<object | void>} mutator
 * @returns {Promise<object>}
 */
export async function writeWorkspaceStorageAtomic(dshHome, mutator) {
  const file = join(dshHome, 'storages', 'workspace.json')
  const data = await readWorkspaceStorage(dshHome)
  if (data === undefined) {
    throw new Error(`未找到工作区存储：${file}`)
  }
  const next = await mutator(data)
  const finalData = next && typeof next === 'object' ? next : data
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${randomUUID()}`
  try {
    await writeFile(temp, JSON.stringify(finalData, null, 2))
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
  return finalData
}

/**
 * 从已解析的 `storages/workspace.json` 提取工作区清单，兼容 v2（`entry.path`）与
 * v3（`entry.defaultEnvironmentId` → `tables.environments[id].resources`）。
 * @param {object | undefined | null} storage
 * @returns {Array<{
 *   id: string,
 *   title: string,
 *   path: string,
 *   extraPaths: string[],
 *   defaultEnvironmentId: string | null,
 *   sessionIds: string[]
 * }>}
 */
export function extractWorkspacesFromStorage(storage) {
  if (!storage || typeof storage !== 'object') return []
  const tables = storage.tables?.workspaces
  if (!tables || typeof tables !== 'object') return []
  const environments =
    storage.tables?.environments && typeof storage.tables.environments === 'object'
      ? storage.tables.environments
      : {}
  const global = storage.global ?? {}
  const ids = Array.isArray(global.workspaceIds) ? global.workspaceIds : Object.keys(tables)
  const workspaces = []
  for (const id of ids) {
    const entry = tables[id]
    if (!entry || typeof entry !== 'object') continue
    let mainPath = ''
    const extraPaths = []
    let defaultEnvironmentId = null
    if (typeof entry.defaultEnvironmentId === 'string' && entry.defaultEnvironmentId.length > 0) {
      defaultEnvironmentId = entry.defaultEnvironmentId
      const env = environments[defaultEnvironmentId]
      const resources = Array.isArray(env?.resources) ? env.resources : []
      const seen = new Set()
      for (const resource of resources) {
        if (resource?.kind !== 'dir' || typeof resource.path !== 'string' || resource.path.length === 0) {
          continue
        }
        if (mainPath.length === 0) {
          mainPath = resource.path
          seen.add(resource.path)
        } else if (!seen.has(resource.path)) {
          seen.add(resource.path)
          extraPaths.push(resource.path)
        }
      }
    }
    if (mainPath.length === 0 && typeof entry.path === 'string' && entry.path.length > 0) {
      mainPath = entry.path
    }
    if (mainPath.length === 0) continue
    workspaces.push({
      id,
      title: typeof entry.title === 'string' ? entry.title : '',
      path: mainPath,
      extraPaths,
      defaultEnvironmentId,
      sessionIds: Array.isArray(entry.sessionIds) ? [...entry.sessionIds] : [],
    })
  }
  return workspaces
}

function normalizeWorkspaceKeyForMatch(canonical, platform) {
  const trimmed = String(canonical ?? '').replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  return platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

/**
 * 为导入工作区预分配目标 `defaultEnvironmentId`（复用匹配到的已有工作区环境 ID，
 * 新工作区分配新 UUID），供 CLI 单遍写入会话 `environment/change.data.id` 与 v3 `workspace.json`。
 * @param {object | undefined | null} storage
 * @param {object} manifest
 * @param {Array<{ workspaceKey: string, path: string }>} targets
 * @param {string} [platform]
 * @returns {Promise<Map<string, string>>}
 */
export async function allocateWorkspaceEnvironmentIds(
  storage,
  manifest,
  targets = [],
  platform = process.platform,
) {
  const canonicalKey = async (rawPath) => {
    if (typeof rawPath !== 'string' || rawPath.length === 0) return null
    let canonical
    try {
      canonical = await realpath(rawPath)
    } catch {
      canonical = resolve(rawPath)
    }
    return normalizeWorkspaceKeyForMatch(canonical, platform)
  }
  const existingEnvIdByPathKey = new Map()
  for (const ws of extractWorkspacesFromStorage(storage)) {
    const key = await canonicalKey(ws.path)
    if (key !== null && !existingEnvIdByPathKey.has(key)) {
      existingEnvIdByPathKey.set(key, ws.defaultEnvironmentId || randomUUID())
    }
  }
  const targetByKey = new Map((targets ?? []).map((target) => [target.workspaceKey, target]))
  const result = new Map()
  for (const workspace of manifest?.workspaces ?? []) {
    const target = targetByKey.get(workspace.key)
    if (!target || typeof target.path !== 'string') continue
    const key = await canonicalKey(target.path)
    const existing = key !== null ? existingEnvIdByPathKey.get(key) : undefined
    const envId = existing ?? randomUUID()
    if (key !== null && !existingEnvIdByPathKey.has(key)) existingEnvIdByPathKey.set(key, envId)
    result.set(workspace.key, envId)
  }
  return result
}

/**
 * 把本次导入的工作区与会话挂接合并进已解析的 `workspace.json` 数据（与 CLI/Host 共用）。
 * 兼容 v2 与 v3：
 * - 若原存储显式为 v2（`unit.version === 2` 且无 `tables.environments`），保持 v2 写回；
 * - 否则统一按 DSH 0.4.0 原生 v3 写出（`tables.workspaces` 含 `defaultEnvironmentId` 且不写 `path`，
 *   `tables.environments` 存 `resources: [mainDir, ...extraDirs]`）。
 * 绝不登记 `_ungrouped`（它不在 manifest.workspaces 中）。
 * @param {object} data
 * @param {{
 *   manifest: object,
 *   targets: Array<{ workspaceKey: string, path: string, extraPaths?: string[] }>,
 *   written: Array<{ id: string, targetId: string, action?: string }>,
 *   platform?: string,
 *   environmentIdByWorkspaceKey?: Map<string, string> | Record<string, string>,
 *   realpathFn?: (p: string) => Promise<string>
 * }} input
 * @returns {Promise<object>}
 */
export async function mergeImportedWorkspacesIntoStorage(data, input) {
  if (!data || typeof data !== 'object' || !data.tables || typeof data.tables.workspaces !== 'object') {
    return data
  }
  const { manifest, targets = [], written = [] } = input
  const platform = input.platform ?? process.platform
  const realpathOp = typeof input.realpathFn === 'function' ? input.realpathFn : realpath
  const isV2 =
    data.unit?.version === 2 &&
    !(data.tables.environments && typeof data.tables.environments === 'object')
  const canonicalize = async (rawPath) => {
    if (typeof rawPath !== 'string' || rawPath.length === 0) return null
    try {
      return await realpathOp(rawPath)
    } catch {
      return resolve(rawPath)
    }
  }
  const canonicalWorkspaceKey = async (rawPath) => {
    const canonical = await canonicalize(rawPath)
    if (canonical === null) return null
    return normalizeWorkspaceKeyForMatch(canonical, platform)
  }
  const getPreallocatedEnvId = (workspaceKey) => {
    const src = input.environmentIdByWorkspaceKey
    if (!src) return undefined
    if (src instanceof Map) return src.get(workspaceKey)
    if (typeof src === 'object' && typeof src[workspaceKey] === 'string') return src[workspaceKey]
    return undefined
  }
  const tables = data.tables.workspaces
  const environments = isV2
    ? null
    : (data.tables.environments && typeof data.tables.environments === 'object'
        ? data.tables.environments
        : (data.tables.environments = {}))
  if (!isV2 && (!data.unit || data.unit.name === 'workspace')) {
    data.unit = { name: 'workspace', version: 3 }
  }
  const global = data.global ?? (data.global = {})
  const ids = Array.isArray(global.workspaceIds)
    ? global.workspaceIds
    : (global.workspaceIds = [])

  const extracted = extractWorkspacesFromStorage(data)
  const idByPathKey = new Map()
  const existingPathStrings = []
  for (const ws of extracted) {
    existingPathStrings.push(ws.path)
    const existingKey = await canonicalWorkspaceKey(ws.path)
    if (existingKey !== null && !idByPathKey.has(existingKey)) idByPathKey.set(existingKey, ws.id)
  }
  const targetByKey = new Map(targets.map((target) => [target.workspaceKey, target]))
  const tableIdByWorkspaceKey = new Map()
  for (const workspace of manifest.workspaces ?? []) {
    const target = targetByKey.get(workspace.key)
    if (!target || typeof target.path !== 'string') continue
    const targetPath = target.path
    const canonicalMain = (await canonicalize(targetPath)) ?? resolve(targetPath)
    const targetPathKey = normalizeWorkspaceKeyForMatch(canonicalMain, platform)
    const importedExtras = Array.isArray(target.extraPaths) ? target.extraPaths : []
    const now = new Date().toISOString()

    let id = targetPathKey === null ? undefined : idByPathKey.get(targetPathKey)
    if (!id) {
      const resolved = resolveWorkspaceTitle({
        title: workspace.title,
        targetPath,
        existingPathKeys: existingPathStrings,
        existingTitles: Object.values(tables).map((entry) => entry.title),
      })
      id = randomUUID()
      if (isV2) {
        tables[id] = {
          path: targetPath,
          title: resolved.title,
          sessionIds: [],
          createdAt: now,
          updatedAt: now,
        }
      } else {
        const envId = getPreallocatedEnvId(workspace.key) ?? randomUUID()
        const seenRes = new Set([normalizeWorkspaceKeyForMatch(canonicalMain, platform)])
        const resources = [{ kind: 'dir', path: canonicalMain }]
        for (const extraPath of importedExtras) {
          const canonicalExtra = await canonicalize(extraPath)
          if (!canonicalExtra) continue
          const extraKey = normalizeWorkspaceKeyForMatch(canonicalExtra, platform)
          if (seenRes.has(extraKey)) continue
          seenRes.add(extraKey)
          resources.push({ kind: 'dir', path: canonicalExtra })
        }
        environments[envId] = { resources, createdAt: now, updatedAt: now }
        tables[id] = {
          title: resolved.title,
          defaultEnvironmentId: envId,
          sessionIds: [],
          createdAt: now,
          updatedAt: now,
        }
      }
      ids.push(id)
      existingPathStrings.push(canonicalMain)
      if (targetPathKey !== null) idByPathKey.set(targetPathKey, id)
    } else if (!isV2 && importedExtras.length > 0 && tables[id]) {
      const existingEntry = tables[id]
      let envId = existingEntry.defaultEnvironmentId
      if (typeof envId !== 'string' || envId.length === 0) {
        envId = getPreallocatedEnvId(workspace.key) ?? randomUUID()
        existingEntry.defaultEnvironmentId = envId
      }
      const env = environments[envId] ?? {
        resources: [{ kind: 'dir', path: canonicalMain }],
        createdAt: now,
        updatedAt: now,
      }
      const currentResources = Array.isArray(env.resources) && env.resources.length > 0
        ? [...env.resources]
        : [{ kind: 'dir', path: canonicalMain }]
      const seenRes = new Set(
        currentResources
          .filter((r) => r?.kind === 'dir' && typeof r.path === 'string')
          .map((r) => normalizeWorkspaceKeyForMatch(r.path, platform)),
      )
      let changed = false
      for (const extraPath of importedExtras) {
        const canonicalExtra = await canonicalize(extraPath)
        if (!canonicalExtra) continue
        const extraKey = normalizeWorkspaceKeyForMatch(canonicalExtra, platform)
        if (seenRes.has(extraKey)) continue
        seenRes.add(extraKey)
        currentResources.push({ kind: 'dir', path: canonicalExtra })
        changed = true
      }
      if (changed || !environments[envId]) {
        environments[envId] = { ...env, resources: currentResources, updatedAt: now }
      }
    }
    tableIdByWorkspaceKey.set(workspace.key, id)
  }

  // I-17 / DESIGN §6.1：仅对本次实际写入集 W 维护唯一工作区归属。
  // 迁移覆盖到新工作区或变更为未分组（无 workspaceKey）时，先从所有其它工作区解绑，避免双记账。
  const sourceById = new Map((manifest.sessions ?? []).map((item) => [item.id, item]))
  for (const session of written) {
    if (!session || session.action === 'skip') continue
    const sessionId =
      typeof session.targetId === 'string' && session.targetId.length > 0
        ? session.targetId
        : session.id
    if (typeof sessionId !== 'string' || sessionId.length === 0) continue
    const source = sourceById.get(session.id)
    const targetTableId =
      source?.workspaceKey !== undefined
        ? tableIdByWorkspaceKey.get(source.workspaceKey)
        : undefined
    for (const [otherId, entry] of Object.entries(tables)) {
      if (otherId === targetTableId || !Array.isArray(entry?.sessionIds)) continue
      const idx = entry.sessionIds.indexOf(sessionId)
      if (idx >= 0) entry.sessionIds.splice(idx, 1)
    }
    if (targetTableId !== undefined && tables[targetTableId]) {
      if (!Array.isArray(tables[targetTableId].sessionIds)) tables[targetTableId].sessionIds = []
      if (!tables[targetTableId].sessionIds.includes(sessionId)) {
        tables[targetTableId].sessionIds.push(sessionId)
      }
    }
  }
  return data
}

/**
 * 把 mergeSessionOrganizationState 的结果写回已解析的 `workspace.json` 数据。
 * @param {object} data
 * @param {Array<object>} writtenSessions
 * @returns {object}
 */
export function applyOrganizationStateToStorage(data, writtenSessions) {
  if (!data || typeof data !== 'object') return data
  const global = data.global ?? (data.global = {})
  const merged = mergeSessionOrganizationState(global, writtenSessions)
  global.pinnedSessionIds = merged.pinnedSessionIds
  global.archivedSessionIds = merged.archivedSessionIds
  return data
}
