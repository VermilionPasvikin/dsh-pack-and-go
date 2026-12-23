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
 * 把本次导入的工作区与会话挂接合并进已解析的 `workspace.json` 数据（与 CLI/Host 共用）。
 * 仅操作 `data.tables.workspaces` 与 `data.global.workspaceIds` / `sessionIds`；
 * 绝不登记 `_ungrouped`（它不在 manifest.workspaces 中）。
 * @param {object} data
 * @param {{
 *   manifest: object,
 *   targets: Array<{ workspaceKey: string, path: string }>,
 *   written: Array<{ id: string, targetId: string, action?: string }>,
 *   platform?: string
 * }} input
 * @returns {Promise<object>}
 */
export async function mergeImportedWorkspacesIntoStorage(data, input) {
  if (!data || typeof data !== 'object' || !data.tables || typeof data.tables.workspaces !== 'object') {
    return data
  }
  const { manifest, targets = [], written = [] } = input
  const platform = input.platform ?? process.platform
  const canonicalWorkspaceKey = async (rawPath) => {
    if (typeof rawPath !== 'string' || rawPath.length === 0) return null
    let canonical
    try {
      canonical = await realpath(rawPath)
    } catch {
      canonical = resolve(rawPath)
    }
    const trimmed = canonical.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
    return platform === 'win32' ? trimmed.toLowerCase() : trimmed
  }
  const tables = data.tables.workspaces
  const global = data.global ?? (data.global = {})
  const ids = Array.isArray(global.workspaceIds)
    ? global.workspaceIds
    : (global.workspaceIds = [])

  const idByPathKey = new Map()
  for (const key of Object.keys(tables)) {
    const existingKey = await canonicalWorkspaceKey(tables[key]?.path)
    if (existingKey !== null && !idByPathKey.has(existingKey)) idByPathKey.set(existingKey, key)
  }
  const targetByKey = new Map(targets.map((target) => [target.workspaceKey, target]))
  const tableIdByWorkspaceKey = new Map()
  for (const workspace of manifest.workspaces ?? []) {
    const target = targetByKey.get(workspace.key)
    if (!target || typeof target.path !== 'string') continue
    const targetPath = target.path
    const targetPathKey = await canonicalWorkspaceKey(targetPath)
    let id = targetPathKey === null ? undefined : idByPathKey.get(targetPathKey)
    if (!id) {
      const resolved = resolveWorkspaceTitle({
        title: workspace.title,
        targetPath,
        existingPathKeys: Object.values(tables).map((entry) => entry.path),
        existingTitles: Object.values(tables).map((entry) => entry.title),
      })
      id = randomUUID()
      const now = new Date().toISOString()
      tables[id] = {
        path: targetPath,
        title: resolved.title,
        sessionIds: [],
        createdAt: now,
        updatedAt: now,
      }
      ids.push(id)
      if (targetPathKey !== null) idByPathKey.set(targetPathKey, id)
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
