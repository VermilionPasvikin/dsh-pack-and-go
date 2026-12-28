/**
 * 导入计划：把 manifest + 路径映射 + 目标现状转换为逐项动作（SPEC §FR-8 / §FR-10）。
 *
 * 默认策略来自 ADR-0006：会话冲突跳过、工作区同路径合并。
 */

import { basename, join } from 'node:path'

import { ERROR_CODES, MoverError } from './errors.js'
import { safeDirName } from './path-map.js'

/** 会话导入动作。 */
export const SESSION_ACTIONS = Object.freeze(['import', 'skip', 'overwrite', 'new-id'])

/** 工作区导入动作。 */
export const WORKSPACE_ACTIONS = Object.freeze(['create', 'merge', 'skip', 'relocate'])

/** 工作区目标落点动作（ADR-0019）。 */
export const WORKSPACE_TARGET_ACTIONS = Object.freeze(['create', 'reuse', 'rename'])

/** 默认冲突策略（ADR-0006）。 */
export const DEFAULT_IMPORT_POLICY = Object.freeze({
  session: 'skip',
  workspace: 'merge',
})

/**
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 * @returns {MoverError}
 */
function planImportError(message, details = {}) {
  return new MoverError(ERROR_CODES.PLAN_INVALID, message, details)
}

/**
 * 生成导入计划。
 * @param {{
 *   manifest: object,
 *   pathMap: { byKey: Record<string, string> },
 *   existingSessionIds?: readonly string[],
 *   existingWorkspacePaths?: readonly string[],
 *   preflight?: { risks?: Array<object> },
 *   policy?: { session?: string, workspace?: string }
 * }} input
 * @returns {{
 *   sessions: Array<{ id: string, title?: string, workspaceKey?: string, targetCwd?: string, action: string }>,
 *   workspaces: Array<{ key: string, title: string, targetPath: string, action: string }>,
 *   conversions: Array<{ path: string, kind: string, detail: string, suggestion?: string }>,
 *   summary: { sessions: Record<string, number>, workspaces: Record<string, number>, conversions: number }
 * }}
 */
/**
 * 归一化路径用于比较（斜杠统一、小写）。
 * @param {string} value
 * @returns {string}
 */
function normalizePath(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .toLowerCase()
    .replace(/\/+$/, '')
}

export function planImport(input) {
  const { manifest, pathMap } = input
  const existingCwdById = input.existingCwdById ?? new Map()
  // 未归组会话（无 workspaceKey）统一落到 <targetRoot>/_ungrouped（G-2）。
  // 底层旧调用方既不传 targetRoot 也不给 pathMap.ungroupedPath 时保持 undefined 兼容。
  const ungroupedPath =
    input.pathMap?.ungroupedPath ??
    (typeof input.targetRoot === 'string' && input.targetRoot.trim().length > 0
      ? join(input.targetRoot, '_ungrouped')
      : undefined)
  if (manifest === null || typeof manifest !== 'object') {
    throw planImportError('缺少 manifest')
  }
  if (pathMap === null || typeof pathMap !== 'object' || typeof pathMap.byKey !== 'object') {
    throw planImportError('缺少路径映射 pathMap')
  }

  const policy = {
    session: input.policy?.session ?? DEFAULT_IMPORT_POLICY.session,
    workspace: input.policy?.workspace ?? DEFAULT_IMPORT_POLICY.workspace,
  }
  if (!SESSION_ACTIONS.includes(policy.session)) {
    throw planImportError(`非法的会话冲突策略: ${String(policy.session)}`)
  }
  if (!WORKSPACE_ACTIONS.includes(policy.workspace)) {
    throw planImportError(`非法的工作区冲突策略: ${String(policy.workspace)}`)
  }

  const existingIds = new Set(input.existingSessionIds ?? [])
  const existingPaths = new Set(
    (input.existingWorkspacePaths ?? []).map((value) => value.toLowerCase()),
  )

  const workspaces = []
  for (const workspace of manifest.workspaces ?? []) {
    const targetPath = pathMap.byKey[workspace.key]
    if (typeof targetPath !== 'string' || targetPath.length === 0) {
      throw planImportError(`工作区 ${workspace.key} 缺少目标路径映射`, { key: workspace.key })
    }
    const exists = existingPaths.has(targetPath.toLowerCase())
    workspaces.push({
      key: workspace.key,
      title: workspace.title,
      targetPath,
      action: exists ? policy.workspace : 'create',
    })
  }

  const sessions = []
  for (const session of manifest.sessions ?? []) {
    let targetCwd
    let isUngrouped = false
    if (session.workspaceKey !== undefined) {
      targetCwd = pathMap.byKey[session.workspaceKey]
      if (typeof targetCwd !== 'string' || targetCwd.length === 0) {
        throw planImportError(
          `会话 ${session.id} 的工作区 ${session.workspaceKey} 缺少目标路径映射`,
          { id: session.id, workspaceKey: session.workspaceKey },
        )
      }
    } else if (ungroupedPath !== undefined) {
      targetCwd = ungroupedPath
      isUngrouped = true
    }
    let action = existingIds.has(session.id) ? policy.session : 'import'
    let migrateFrom
    if (action === 'overwrite') {
      const currentCwd = existingCwdById.get(session.id)
      if (typeof currentCwd === 'string' && currentCwd.length > 0) {
        if (
          typeof targetCwd === 'string' &&
          normalizePath(currentCwd) !== normalizePath(targetCwd)
        ) {
          // 迁移覆盖：写入目标位置，旧目录由写入层备份并移除
          migrateFrom = currentCwd
        } else {
          // 原地恢复
          targetCwd = currentCwd
        }
      }
    }
    sessions.push({
      id: session.id,
      title: session.title,
      workspaceKey: session.workspaceKey,
      targetCwd,
      ...(isUngrouped ? { isUngrouped: true } : {}),
      ...(migrateFrom !== undefined ? { migrateFrom } : {}),
      action,
    })
  }

  // 谱系收敛（I-14）：只有「非 rewind 子会话且父既不在本次写入集、也不在目标既有会话中」
  // 才降级为 missing-parent；父在包内被 skip 但目标已存在（existingIds）时仍放行，
  // 让子会话挂接到目标既有父会话。
  const actionById = new Map(sessions.map((session) => [session.id, session.action]))
  const sourceById = new Map((manifest.sessions ?? []).map((item) => [item.id, item]))
  const warnings = []
  let changed = true
  while (changed) {
    changed = false
    for (const session of sessions) {
      if (session.action === 'skip') continue
      const source = sourceById.get(session.id)
      const parentId = source?.parentSessionId
      if (typeof parentId !== 'string' || parentId.trim().length === 0) continue
      // ① rewind 子会话：父缺失也放行，绝不复活父。
      if (source?.origin === 'rewind') continue
      const parent = sourceById.get(parentId)
      const parentAction = actionById.get(parentId)
      // ② 父在包内且会被本次写入。
      if (parent && (parentAction === 'import' || parentAction === 'overwrite')) continue
      // ③ 父在目标已存在（含包内父被 skip 或父未打入本次增量包）。
      if (existingIds.has(parentId)) continue
      // ④ 其余：父既不在写入集也不在目标 → 降级。
      session.action = 'skip'
      session.reason = 'missing-parent'
      actionById.set(session.id, 'skip')
      changed = true
      const label = typeof session.title === 'string' && session.title.length > 0
        ? `「${session.title}」(${session.id})`
        : session.id
      warnings.push(`子对话 ${label} 缺少父对话 ${parentId}，已跳过导入（missing-parent）。`)
    }
  }

  const conversions = (input.preflight?.risks ?? []).map((risk) => ({
    path: risk.path,
    kind: risk.kind,
    detail: risk.detail,
    suggestion: risk.suggestion,
  }))

  const summary = {
    sessions: { import: 0, skip: 0, overwrite: 0, 'new-id': 0 },
    workspaces: { create: 0, merge: 0, skip: 0, relocate: 0 },
    conversions: conversions.length,
  }
  for (const session of sessions) {
    if (session.action in summary.sessions) summary.sessions[session.action] += 1
  }
  for (const workspace of workspaces) {
    if (workspace.action in summary.workspaces) summary.workspaces[workspace.action] += 1
  }

  return { sessions, workspaces, conversions, warnings, summary }
}

/**
 * 为冲突路径生成下一个可用名：`<base> (n)`，n 从 1 递增。
 * 同时避开本次已分配路径（`reserved`）与目标端已存在路径（`exists`）。
 * @param {string} basePath
 * @param {{ reserved: Set<string>, exists: (path: string) => boolean, maxAttempts?: number }} input
 * @returns {string}
 */
function nextFreePath(basePath, input) {
  const maxAttempts = input.maxAttempts ?? 999
  for (let n = 1; n <= maxAttempts; n += 1) {
    const candidate = `${basePath} (${n})`
    if (!input.reserved.has(normalizePath(candidate)) && !input.exists(candidate)) return candidate
  }
  throw planImportError(`无法为 ${basePath} 找到可用的目标目录名`, { basePath })
}

/**
 * 规划工作区落点（ADR-0019 四步判据，纯函数）：
 * 1. 已登记 → 复用；2. 本次已分配 → `标题 (n)`；3. 存在 + 空 + 未登记 → 复用（D3 兜底）；
 * 4. 存在 + 非空 + 未登记 → `标题 (n)`。
 *
 * 不触碰文件系统：`exists` / `existsNonEmpty` 由调用方注入，便于完整单测与预览/导入共用。
 * @param {{
 *   manifest: object,
 *   targetRoot: string,
 *   platform?: 'win32'|'darwin'|'linux',
 *   registeredPathKeys?: readonly string[],
 *   reserved?: readonly string[],
 *   exists?: (path: string) => boolean,
 *   existsNonEmpty?: (path: string) => boolean
 * }} input
 * @returns {{
 *   targets: Array<{ workspaceKey: string, title: string, path: string, basePath: string, action: string, reason: string }>,
 *   byKey: Record<string, string>,
 *   conflicts: Array<{ key: string, title: string, kind: string, from: string, to: string, reason?: string }>
 * }}
 */
export function planImportTargets(input) {
  const { manifest } = input
  if (manifest === null || typeof manifest !== 'object') {
    throw planImportError('缺少 manifest')
  }
  if (typeof input.targetRoot !== 'string' || input.targetRoot.length === 0) {
    throw planImportError('缺少目标目录 targetRoot', { reason: 'missing-target-root' })
  }
  const platform = input.platform ?? process.platform
  const registered = new Set((input.registeredPathKeys ?? []).map((value) => normalizePath(value)))
  const reserved = new Set((input.reserved ?? []).map((value) => normalizePath(value)))
  const exists = typeof input.exists === 'function' ? input.exists : () => false
  const existsNonEmpty =
    typeof input.existsNonEmpty === 'function' ? input.existsNonEmpty : (path) => exists(path)

  const targets = []
  const conflicts = []
  const byKey = {}
  const byRoot = new Map()
  const targetBySourcePath = new Map()
  const normalizeSourceKey = (raw) => normalizePath(raw)
  // 未归组会话会落入 `<targetRoot>/_ungrouped`（不登记为工作区）；必须先把该路径
  // 计入 reserved，用户标题恰为 "_ungrouped" 的工作区才会顺延为 "_ungrouped (1)"（I-34）。
  const hasUngrouped = (manifest.sessions ?? []).some(
    (session) => session && session.workspaceKey === undefined,
  )
  const ungroupedPath = hasUngrouped ? join(input.targetRoot, '_ungrouped') : undefined
  if (ungroupedPath !== undefined) reserved.add(normalizePath(ungroupedPath))

  for (const workspace of manifest.workspaces ?? []) {
    const basePath = join(input.targetRoot, safeDirName(workspace.title, platform))
    const baseKey = normalizePath(basePath)
    let path = basePath
    let action = 'create'
    let reason = 'new'

    if (registered.has(baseKey)) {
      action = 'reuse'
      reason = 'registered'
    } else if (reserved.has(baseKey)) {
      path = nextFreePath(basePath, { reserved, exists })
      action = 'rename'
      reason = 'already-allocated-in-this-import'
    } else if (exists(basePath)) {
      if (existsNonEmpty(basePath)) {
        path = nextFreePath(basePath, { reserved, exists })
        action = 'rename'
        reason = 'existing-non-empty'
      } else {
        action = 'reuse'
        reason = 'empty-unregistered'
      }
    }

    reserved.add(normalizePath(path))
    targets.push({
      workspaceKey: workspace.key,
      title: workspace.title,
      path,
      basePath,
      action,
      reason,
    })
    byKey[workspace.key] = path
    if (typeof workspace.sourcePath === 'string' && workspace.sourcePath.length > 0) {
      targetBySourcePath.set(normalizeSourceKey(workspace.sourcePath), path)
    }
    byRoot.set(`workspaces/${workspace.key}/files`, {
      workspaceKey: workspace.key,
      targetPath: path,
      isExtra: false,
      index: -1,
    })

    if (action === 'rename') {
      conflicts.push({
        key: workspace.key,
        title: workspace.title,
        kind: 'renamed',
        from: basePath,
        to: path,
        reason,
      })
    } else if (reason === 'empty-unregistered') {
      conflicts.push({
        key: workspace.key,
        title: workspace.title,
        kind: 'reused-empty-directory',
        from: basePath,
        to: path,
      })
    }
  }

  // DSH 0.4.0 多目录工作区：为可选 extraDirectories 规划冲突安全的目标路径。
  // 同一源路径跨工作区共享时复用同一目标路径；与主目录或 _ungrouped 重名时顺延 (n)。
  const targetByKey = new Map(targets.map((target) => [target.workspaceKey, target]))
  for (const workspace of manifest.workspaces ?? []) {
    const extras = Array.isArray(workspace.extraDirectories) ? workspace.extraDirectories : []
    if (extras.length === 0) continue
    const target = targetByKey.get(workspace.key)
    if (!target) continue
    const extraTargets = []
    const extraPaths = []
    for (const [pos, extra] of extras.entries()) {
      const idx = Number.isSafeInteger(extra.index) ? extra.index : pos
      const extraRoot =
        typeof extra.root === 'string' && extra.root.length > 0
          ? extra.root
          : `workspaces/${workspace.key}/extra/${idx}/files`
      const srcKey = normalizeSourceKey(extra.sourcePath)
      let extraTargetPath = srcKey.length > 0 ? targetBySourcePath.get(srcKey) : undefined
      if (!extraTargetPath) {
        const rawTitle =
          (typeof extra.title === 'string' && extra.title.trim().length > 0
            ? extra.title.trim()
            : basename(String(extra.sourcePath ?? '').replace(/\\/g, '/'))) || `extra-${idx}`
        const basePath = join(input.targetRoot, safeDirName(rawTitle, platform))
        const baseKey = normalizePath(basePath)
        let candidate = basePath
        if (registered.has(baseKey)) {
          candidate = basePath
        } else if (reserved.has(baseKey)) {
          candidate = nextFreePath(basePath, { reserved, exists })
        } else if (exists(basePath) && existsNonEmpty(basePath)) {
          candidate = nextFreePath(basePath, { reserved, exists })
        }
        reserved.add(normalizePath(candidate))
        extraTargetPath = candidate
        if (srcKey.length > 0) targetBySourcePath.set(srcKey, extraTargetPath)
      }
      extraTargets.push({
        index: idx,
        title: extra.title,
        sourcePath: extra.sourcePath,
        root: extraRoot,
        targetPath: extraTargetPath,
        fileCount: extra.fileCount ?? 0,
        sizeBytes: extra.sizeBytes ?? 0,
      })
      if (!extraPaths.includes(extraTargetPath)) extraPaths.push(extraTargetPath)
      byRoot.set(extraRoot, {
        workspaceKey: workspace.key,
        targetPath: extraTargetPath,
        isExtra: true,
        index: idx,
      })
    }
    target.extraTargets = extraTargets
    target.extraPaths = extraPaths
  }

  return {
    targets,
    byKey,
    byRoot,
    conflicts,
    ...(ungroupedPath !== undefined ? { ungroupedPath } : {}),
  }
}
