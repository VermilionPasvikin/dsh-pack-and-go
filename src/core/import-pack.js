/**
 * 导入编排：读包 → 计划 → 会话写盘（T2.6/T2.7）。
 *
 * 会话动作：
 * - import：写入目标目录；
 * - skip：不写；
 * - overwrite：先备份已有文件，再覆盖；
 * - new-id：生成新 session id，改写 header.id 后写入新目录。
 *
 * 跨平台导入时，除 header.cwd 外还改写 working-directory/change 状态事件的
 * cwd（ADR-0017）；同平台保持字节保真（ADR-0007 方案 A）。
 *
 * 附件（T2.8）与工作区文件/登记（T2.9）在后续任务实现。
 */

import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { access, copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

import { ERROR_CODES, MoverError } from './errors.js'
import { commitStagedDirectory, removeQuietly, stagingPath } from './apply-import.js'
import { parseManifest } from './manifest-io.js'
import { createProgressEvent } from './progress.js'
import { sessionDir } from './paths.js'
import { planImport, planImportTargets } from './plan-import.js'
import { rebindSessionBuffer, readSessionHeaderFromBuffer } from './session-rewrite.js'
import { SESSION_FORMAT_VERSION } from './constants.js'
import { restoreWorkspaceFiles } from './workspaces.js'
import { normalizeSessionOrganizationFlags } from './workspace-state.js'
import { listZip, readZipEntry } from './zip-reader.js'

/**
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 * @returns {MoverError}
 */
function importError(message, details = {}) {
  return new MoverError(ERROR_CODES.PACK_INVALID, message, details)
}

/**
 * 导入侧进度与取消（ADR-0021）：core 层只依赖调用方传入的 onProgress/signal。
 * @param {{ onProgress?: (event: object) => void, taskId?: string }} input
 */
function importProgress(input = {}) {
  const taskId = typeof input.taskId === 'string' && input.taskId.length > 0 ? input.taskId : 'adhoc'
  const emit = (frame) => {
    if (typeof input.onProgress !== 'function') return
    try {
      input.onProgress(createProgressEvent({ taskId, ...frame }))
    } catch {
      // 进度帧失败不影响导入本身
    }
  }
  const ensureActive = () => {
    if (input.signal && input.signal.aborted) {
      throw new MoverError(ERROR_CODES.TASK_CANCELLED, '操作已取消', { reason: 'cancelled' })
    }
  }
  return { emit, ensureActive }
}

/** 会话日志文件名前缀（vN + 压缩后缀）。 */
function sessionLogName(version) {
  return `session.v${version}.jsonl.zstd`
}

/**
 * 备份已存在的目标文件。
 * @param {string} file
 * @param {string} backupDir
 * @returns {Promise<string | undefined>}
 */
async function backupExisting(file, backupDir) {
  try {
    await access(file)
  } catch {
    return undefined
  }
  await mkdir(backupDir, { recursive: true })
  const dest = join(backupDir, `${basename(dirname(file))}-${basename(file)}`)
  await copyFile(file, dest)
  return dest
}

/**
 * 把迁移包中的会话写入目标磁盘。
 * @param {{
 *   buffer: Buffer,
 *   sessionRoot: string,
 *   pathMap: { byKey: Record<string, string> },
 *   targetPlatform?: 'win32' | 'darwin' | 'linux',
 *   existingSessionIds?: readonly string[],
 *   existingWorkspacePaths?: readonly string[],
 *   policy?: { session?: string, workspace?: string },
 *   preflight?: { risks?: Array<object> },
 *   backupRoot?: string,
 *   now?: Date
 * }} input
 * @returns {Promise<{
 *   manifest: object,
 *   plan: object,
 *   written: Array<{
 *     id: string,
 *     targetId: string,
 *     path: string,
 *     cwd?: string,
 *     action: string,
 *     backupPath?: string,
 *     cwdEventsRewritten?: number
 *   }>,
 *   skipped: string[]
 * }>}
 */
export async function importSessionsToDisk(input) {
  const { buffer, sessionRoot, pathMap } = input
  if (!Buffer.isBuffer(buffer)) {
    throw importError('importSessionsToDisk 需要 Buffer 输入')
  }
  if (typeof sessionRoot !== 'string' || sessionRoot.length === 0) {
    throw importError('缺少 sessionRoot')
  }

  // 只读中央目录定位 manifest，会话内容按需解压（NFR-6.5：大包不全量读入内存）。
  if (!listZip(buffer).some((meta) => meta.name === 'manifest.json')) {
    throw importError('迁移包缺少 manifest.json', { reason: 'no-manifest' })
  }
  const manifest = parseManifest(readZipEntry(buffer, 'manifest.json').data.toString('utf8'))
  const targetPlatform = input.targetPlatform ?? process.platform
  const progress = importProgress(input)

  const plan = planImport({
    manifest,
    pathMap,
    ...(typeof input.targetRoot === 'string' && input.targetRoot.trim().length > 0
      ? { targetRoot: input.targetRoot }
      : {}),
    existingSessionIds: input.existingSessionIds ?? [],
    existingWorkspacePaths: input.existingWorkspacePaths ?? [],
    existingCwdById: input.existingCwdById,
    policy: input.policy,
    preflight: input.preflight,
  })

  const stamp = (input.now ?? new Date()).toISOString().replace(/[:.]/g, '-')
  const backupDir = input.backupRoot ? join(input.backupRoot, stamp) : undefined

  const written = []
  const skipped = []

  // 先分配目标 id，供 fork 链（parentSession）映射使用。
  const targetIdById = new Map()
  for (const session of plan.sessions) {
    if (session.action === 'skip') continue
    targetIdById.set(
      session.id,
      session.action === 'new-id' ? `session-${randomUUID()}` : session.id,
    )
  }

  const envIdByWorkspaceKey = input.environmentIdByWorkspaceKey
  const lookupEnvId = (workspaceKey) => {
    if (!envIdByWorkspaceKey || typeof workspaceKey !== 'string') return undefined
    if (envIdByWorkspaceKey instanceof Map) return envIdByWorkspaceKey.get(workspaceKey)
    if (typeof envIdByWorkspaceKey === 'object' && typeof envIdByWorkspaceKey[workspaceKey] === 'string') {
      return envIdByWorkspaceKey[workspaceKey]
    }
    return undefined
  }
  const extraMappingsByWorkspaceKey = input.extraPathMappingsByWorkspaceKey

  const totalSessions = plan.sessions.filter((session) => session.action !== 'skip').length
  let doneSessions = 0
  for (const session of plan.sessions) {
    if (session.action === 'skip') {
      skipped.push(session.id)
      continue
    }
    progress.ensureActive()
    progress.emit({
      stage: 'restore-sessions',
      status: 'running',
      done: doneSessions,
      total: totalSessions,
      message: `恢复对话 ${doneSessions + 1}/${totalSessions}`,
    })

    const source = manifest.sessions.find((item) => item.id === session.id)
    if (!source) {
      throw importError(`manifest 中找不到会话条目: ${session.id}`, { id: session.id })
    }
    const packed = readZipEntry(buffer, source.path).data
    if (!packed) {
      throw importError(`包内缺少会话文件: ${source.path}`, { id: session.id, path: source.path })
    }

    const targetId = targetIdById.get(session.id)

    // DSH 要求会话文件所在目录与 header.cwd 一致（assertStoredIdentity）。
    // 未指定目标 cwd 时保留源 cwd 并按其计算目录；只有源与目标都无 cwd 才用 _no-cwd。
    const effectiveCwd = session.targetCwd ?? source.cwd
    const dir = sessionDir(sessionRoot, effectiveCwd, targetId)
    const declaredVersion = manifest.source.sessionFormat
    let headerVersion
    try {
      headerVersion = readSessionHeaderFromBuffer(packed)?.version
    } catch {
      headerVersion = undefined
    }
    // 旧格式保护（I-20）：v3 及更早格式保持原样直写，由 DSH 打开时自动迁移；
    // 绝不走 v4 事件改写管道，也不抛 E_SESSION_VERSION_UNSUPPORTED。
    const isLegacySession =
      (typeof declaredVersion === 'number' && declaredVersion < SESSION_FORMAT_VERSION) ||
      (typeof headerVersion === 'number' && headerVersion < SESSION_FORMAT_VERSION)
    const version =
      isLegacySession && typeof headerVersion === 'number' ? headerVersion : declaredVersion
    const file = join(dir, sessionLogName(version))

    const patch = {}
    if (session.targetCwd !== undefined) patch.cwd = session.targetCwd
    // fork 链：父会话若也在包内且目标 id 变化，则改写 parentSession 指向目标父 id。
    if (typeof source.parentSessionId === 'string') {
      const mappedParent = targetIdById.get(source.parentSessionId)
      patch.parentSession = mappedParent ?? source.parentSessionId
    }
    let finalData = packed
    let cwdEventsRewritten = 0
    let fileRefsRewritten = 0
    let agentStateRewritten = 0
    let hasEnvironmentEvent = false
    let appliedEnvironmentId = null
    if (!isLegacySession) {
      // 单趟重绑定（G-1/G-4/ADR-0027）：统一 LOCALIZE_ENV，不再按跨/同平台门控。
      // 仅当明确给出目标 cwd 且源 cwd 存在时才启用路径映射规则；其余情况
      // 只做环境归一化（stripRemoteHost + normalizeAutoPermissions + environment/change）。
      const sourcePlatform = manifest.source.platform
      const enablePathMapping =
        session.targetCwd !== undefined &&
        typeof source?.cwd === 'string' &&
        source.cwd.length > 0 &&
        typeof effectiveCwd === 'string' &&
        effectiveCwd.length > 0
      const extraPathMappings =
        source?.workspaceKey !== undefined && extraMappingsByWorkspaceKey
          ? (extraMappingsByWorkspaceKey instanceof Map
              ? extraMappingsByWorkspaceKey.get(source.workspaceKey)
              : extraMappingsByWorkspaceKey[source.workspaceKey]) ?? []
          : []
      const targetEnvironmentId =
        source?.workspaceKey !== undefined ? lookupEnvId(source.workspaceKey) : undefined
      const rebound = rebindSessionBuffer(packed, {
        headerPatch: patch,
        ...(enablePathMapping
          ? {
              fromCwd: source.cwd,
              toCwd: effectiveCwd,
              sourcePlatform,
              targetPlatform,
              rewriteWorkingDirs: true,
              rewriteFileRefs: true,
              ...(extraPathMappings.length > 0 ? { extraPathMappings } : {}),
            }
          : {}),
        localizeEnv: true,
        ...(targetEnvironmentId ? { targetEnvironmentId } : {}),
      })
      finalData = rebound.buffer
      cwdEventsRewritten = rebound.cwdEventsRewritten
      fileRefsRewritten = rebound.fileRefsRewritten
      agentStateRewritten = rebound.agentStateNormalized
      hasEnvironmentEvent = rebound.hasEnvironmentEvent === true
      appliedEnvironmentId = rebound.appliedEnvironmentId ?? null
    }

    let backupPath
    if (session.action === 'overwrite' && backupDir) {
      backupPath = await backupExisting(file, backupDir)
    }

    // ADR-0019 §3：单会话原子提交——先写暂存目录，成功后再目录级 rename；
    // 中途失败或进程被杀不会留下半个会话文件（NFR-6）。
    const staging = stagingPath(dirname(sessionRoot), 'session-import')
    let previousDir
    try {
      await mkdir(staging, { recursive: true })
      await writeFile(join(staging, sessionLogName(version)), finalData)

      // 迁移覆盖：先备份/移除旧位置同 id 目录，避免同一 id 出现两份（DSH 启动会失败）。
      if (typeof session.migrateFrom === 'string' && session.migrateFrom.length > 0) {
        const oldDir = sessionDir(sessionRoot, session.migrateFrom, targetId)
        try {
          await access(oldDir)
          if (backupDir) {
            await mkdir(backupDir, { recursive: true })
            await rename(oldDir, join(backupDir, `${targetId}-migrated`))
          } else {
            await rm(oldDir, { recursive: true, force: true })
          }
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
        }
      }

      previousDir = await commitStagedDirectory({
        staging,
        target: dir,
        backupDir: input.backupRoot,
        name: targetId,
        now: input.now,
      })
    } catch (error) {
      await removeQuietly(staging)
      throw error
    }

    written.push({
      id: session.id,
      targetId,
      path: file,
      cwd: effectiveCwd,
      action: session.action,
      // 供上层合并 workspace.json 组织状态（G-3 / I-36）直接消费。
      ...normalizeSessionOrganizationFlags(source),
      ...(source.workspaceKey !== undefined ? { workspaceKey: source.workspaceKey } : {}),
      ...(session.migrateFrom !== undefined ? { migrateFrom: session.migrateFrom } : {}),
      ...(backupPath !== undefined ? { backupPath } : {}),
      ...(previousDir !== undefined ? { previousDir } : {}),
      ...(cwdEventsRewritten > 0 ? { cwdEventsRewritten } : {}),
      ...(fileRefsRewritten > 0 ? { fileRefsRewritten } : {}),
      ...(agentStateRewritten > 0 ? { agentStateRewritten } : {}),
      ...(hasEnvironmentEvent ? { hasEnvironmentEvent: true, appliedEnvironmentId } : {}),
    })
    doneSessions += 1
    progress.emit({
      stage: 'restore-sessions',
      status: 'running',
      done: doneSessions,
      total: totalSessions,
    })
  }

  return { manifest, plan, written, skipped }
}

/**
 * 导入编排（host / CLI 共用；ADR-0019 §1/§4）。
 *
 * 顺序固定：读清单 → 四步判据规划（planImportTargets）→ 全部 fatal 预检 →
 * 会话原子提交（importSessionsToDisk）→ 工作区文件恢复（restoreWorkspaceFiles）。
 * 预检失败时不写任何文件（P1-1），预览与真实导入消费同一规划结果（FR-7）。
 *
 * @param {{
 *   buffer: Buffer,
 *   sessionRoot: string,
 *   targetRoot: string,
 *   platform?: 'win32' | 'darwin' | 'linux',
 *   registeredPathKeys?: readonly string[],
 *   exists?: (path: string) => boolean | Promise<boolean>,
 *   existsNonEmpty?: (path: string) => boolean | Promise<boolean>,
 *   reserved?: readonly string[],
 *   policy?: { session?: string, workspace?: string },
 *   existingSessionIds?: readonly string[],
 *   nonJsonlSessionIds?: Iterable<string>,
 *   existingCwdById?: Map<string, string>,
 *   backupRoot?: string,
 *   now?: Date
 * }} input
 * @returns {Promise<{
 *   manifest: object,
 *   targets: Array<object>,
 *   conflicts: Array<object>,
 *   written: Array<object>,
 *   skipped: string[],
 *   workspaces: object
 * }>}
 */
export async function applyImport(input) {
  const {
    buffer,
    sessionRoot,
    targetRoot,
    platform = process.platform,
    registeredPathKeys = [],
    existingSessionIds = [],
    nonJsonlSessionIds = [],
    existingCwdById = new Map(),
    reserved = [],
    backupRoot,
    now,
    onProgress,
    signal,
    taskId,
  } = input
  if (!Buffer.isBuffer(buffer)) throw importError('applyImport 需要 Buffer 输入')
  if (typeof sessionRoot !== 'string' || sessionRoot.length === 0) {
    throw importError('缺少会话目录 sessionRoot', { reason: 'missing-session-root' })
  }
  if (typeof targetRoot !== 'string' || targetRoot.trim().length === 0) {
    throw importError('缺少目标目录 targetRoot', { reason: 'missing-target-root' })
  }
  // 统一使用绝对目标根：未归组会话的 header.cwd 必须是绝对路径（I-13）。
  const resolvedTargetRoot = resolve(targetRoot)

  const metas = listZip(buffer)
  if (!metas.some((meta) => meta.name === 'manifest.json')) {
    throw importError('迁移包缺少 manifest.json', { reason: 'no-manifest' })
  }
  const manifest = parseManifest(readZipEntry(buffer, 'manifest.json').data.toString('utf8'))

  // ① 规划：四步判据（ADR-0019 §2）。planImportTargets 是同步纯函数，
  // 默认探测用同步 fs（一次性探测已创建的路径）。
  const exists = typeof input.exists === 'function' ? input.exists : (path) => existsSync(path)
  const existsNonEmpty =
    typeof input.existsNonEmpty === 'function'
      ? input.existsNonEmpty
      : (path) => {
          try {
            return readdirSync(path).length > 0
          } catch {
            // 读不了按非空处理（宁可不复用）。
            return true
          }
        }
  const planned = await planImportTargets({
    manifest,
    targetRoot: resolvedTargetRoot,
    platform,
    registeredPathKeys,
    exists,
    existsNonEmpty,
    reserved,
  })

  const pathMap = { byKey: {}, byRoot: planned.byRoot }
  const extraPathMappingsByWorkspaceKey = new Map()
  for (const target of planned.targets) {
    pathMap.byKey[target.workspaceKey] = target.path
    if (Array.isArray(target.extraTargets) && target.extraTargets.length > 0) {
      extraPathMappingsByWorkspaceKey.set(
        target.workspaceKey,
        target.extraTargets.map((extra) => ({
          fromCwd: extra.sourcePath,
          toCwd: extra.targetPath,
        })),
      )
    }
  }
  if (typeof planned.ungroupedPath === 'string') pathMap.ungroupedPath = planned.ungroupedPath

  const nonJsonlIds = new Set(nonJsonlSessionIds)
  const mergedExistingSessionIds = [...new Set([...existingSessionIds, ...nonJsonlIds])]

  // ② 预检：覆盖策略下「SQLite 托管不能文件级覆盖」与「目标没有该会话登记」
  // 都必须在写盘前失败（P1-1）。SQLite 会话即使磁盘存在旧 JSONL 残影也不可覆盖。
  if ((input.policy?.session ?? 'skip') === 'overwrite') {
    const sessionPlan = planImport({
      manifest,
      pathMap,
      targetRoot: resolvedTargetRoot,
      existingSessionIds: mergedExistingSessionIds,
      existingWorkspacePaths: registeredPathKeys,
      existingCwdById,
      policy: input.policy,
    })
    const sqliteOverwrites = sessionPlan.sessions.filter(
      (session) => session.action === 'overwrite' && nonJsonlIds.has(session.id),
    )
    if (sqliteOverwrites.length > 0) {
      const ids = sqliteOverwrites.map((session) => session.id)
      throw importError(
        `对话 ${ids.join('、')} 当前由 SQLite 存储托管，不支持文件级覆盖；请改用「跳过」策略。`,
        { reason: 'sqlite-overwrite', ids },
      )
    }
    const unknown = sessionPlan.sessions.filter(
      (session) => session.action === 'overwrite' && !existingCwdById.has(session.id),
    )
    if (unknown.length > 0) {
      throw importError(
        `无法覆盖：${unknown.length} 个对话找不到现有位置（请改用「跳过」，或重启 DSH 后重试）。`,
        {
          reason: 'unknown-overwrite',
          ids: unknown.map((session) => session.id),
        },
      )
    }
  }

  // ③ 会话：单会话暂存 + 目录级 rename（ADR-0019 §3）。
  const progress = importProgress({ onProgress, signal, taskId })
  progress.ensureActive()
  const sessions = await importSessionsToDisk({
    buffer,
    sessionRoot,
    pathMap,
    targetRoot: resolvedTargetRoot,
    targetPlatform: platform,
    existingSessionIds: mergedExistingSessionIds,
    existingWorkspacePaths: registeredPathKeys,
    existingCwdById,
    policy: input.policy,
    environmentIdByWorkspaceKey: input.environmentIdByWorkspaceKey,
    extraPathMappingsByWorkspaceKey,
    backupRoot,
    now,
    onProgress,
    signal,
    taskId,
  })

  // ④ 工作区：只解压 workspaces/ 条目，覆盖前备份到 backupRoot（ADR-0020 §4）。
  // 空工作区没有文件条目，也要建目录（DSH 登记与侧边栏依赖目录存在）。
  for (const target of planned.targets) {
    if (target.action === 'skip') continue
    await mkdir(target.path, { recursive: true })
    for (const extraTarget of target.extraTargets ?? []) {
      await mkdir(extraTarget.targetPath, { recursive: true })
    }
  }
  // 未归组会话落到 `<targetRoot>/_ungrouped`（不登记为工作区，G-2 / I-13）。
  const hasUngroupedWritten = sessions.written.some(
    (written) => manifest.sessions.find((item) => item.id === written.id)?.workspaceKey === undefined,
  )
  if (hasUngroupedWritten) {
    await mkdir(join(resolvedTargetRoot, '_ungrouped'), { recursive: true })
  }
  const workspaceEntries = []
  for (const meta of metas) {
    if (!meta.name.startsWith('workspaces/')) continue
    const entry = readZipEntry(buffer, meta.name)
    workspaceEntries.push({ packPath: entry.name, data: entry.data, mode: entry.mode })
  }
  progress.ensureActive()
  progress.emit({
    stage: 'restore-workspaces',
    status: 'running',
    done: 0,
    total: workspaceEntries.filter((entry) => !entry.packPath.endsWith('/')).length,
    message: `恢复 ${planned.targets.filter((target) => target.action !== 'skip').length} 个工作区`,
  })
  const workspaces = await restoreWorkspaceFiles({
    entries: workspaceEntries,
    pathMap,
    targetPlatform: platform,
    sourcePlatform: manifest.source?.platform,
    backupRoot,
    now,
    onProgress,
    signal,
    taskId,
  })

  return {
    manifest,
    targets: planned.targets,
    conflicts: planned.conflicts,
    written: sessions.written,
    skipped: sessions.skipped,
    workspaces,
  }
}
