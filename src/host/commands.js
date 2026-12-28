/**
 * `mover` 命令（ADR-0008）：导出/导入的 Host 入口。
 *
 * 纯 JS，不使用 Typert `@Remote`；通过 `ctx.commands.register` 暴露，
 * Client 用已有的 `ctx.remote.commands.execute()` 调用。
 *
 * 用法：
 *   mover export <目标文件>
 *   mover import <迁移包> <目标目录>
 */

import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { appendFileSync, existsSync, readdirSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import zlib from 'node:zlib'

import {
  buildManifest,
  buildPackToFile,
  decodeSessionEvents,
  DEFAULT_EXCLUDED_DIRS,
  extractAttachmentRefs,
  fileObjectPath,
  fileReferencePath,
  imageObjectPath,
  applyImport,
  listZip,
  packAttachmentPath,
  parseAttachmentId,
  parseManifest,
  collectExportClosure,
  planExport,
  planImportTargets,
  preflightWorkspace,
  readWorkspaceStorage,
  readZipEntry,
  resolveWorkspaceTitle,
  restoreAttachments,
  safeDirName,
  scanFrames,
  scanSqliteRoutedSessionIds,
  scanWorkspace,
  writeWorkspaceStorageAtomic,
  mergeImportedWorkspacesIntoStorage,
  applyOrganizationStateToStorage,
  rebindSessionBuffer,
} from '../core/index.js'
import { ERROR_CODES, MoverError } from '../core/errors.js'
import { createProgressEvent } from '../core/progress.js'
import { loadCatalog, readHostWorkspaceDirectories } from './catalog.js'
import { registerWorkspaces } from './register.js'

const USAGE =
  '用法：mover export <目标> [--files|--include-files] [--full|--no-full] [--extra-dirs|--no-extra-dirs] [--no-compress] [--no-preflight] [--exclude a,b] [--attachments|--no-attachments] [--name 名称] [--workspace 目录 …] ' +
  '| mover import <迁移包> <目标目录> [--overwrite] | mover list | mover find <目录> | mover size <目录…> | mover inspect <迁移包>'

function timestamp() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/**
 * 生成不冲突的文件名（同秒重复导出时追加 -2、-3…）。
 * @param {string} base
 * @returns {Promise<string>}
 */
async function uniquePath(base) {
  let candidate = base
  let index = 2
  for (;;) {
    try {
      await access(candidate)
    } catch {
      return candidate
    }
    candidate = base.replace(/\.dshpack$/i, `-${index}.dshpack`)
    index += 1
  }
}

/**
 * 归一化路径（斜杠/大小写/尾斜杠），用于 cwd 与工作区 path 比较。
 * @param {string} value
 * @returns {string}
 */
function normalizePathKey(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .toLowerCase()
    .replace(/\/+$/, '')
}

/**
 * 清理包名：去掉路径分隔符与 Windows 非法字符、去 .dshpack 后缀。
 * @param {string} name
 * @returns {string}
 */
function sanitizePackageName(name) {
  const cleaned = String(name ?? '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.dshpack$/i, '')
    .trim()
  return cleaned.length > 0 ? cleaned : `dsh-pack-and-go-${timestamp()}`
}

/**
 * 解析导出目标：目录 → 自动生成文件名（可用包名）；文件 → 原样；父目录不存在 → 报错。
 * @param {string} targetPath
 * @param {string} [name] 可选包名（目录目标时使用）
 * @returns {Promise<string>}
 */
export async function resolveExportTarget(targetPath, name) {
  try {
    const info = await stat(targetPath)
    if (info.isDirectory()) {
      return uniquePath(join(targetPath, `${sanitizePackageName(name)}.dshpack`))
    }
    return targetPath
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const parent = dirname(targetPath)
    try {
      await access(parent)
    } catch {
      throw new Error(`目标目录不存在：${parent}`)
    }
    return targetPath
  }
}

/**
 * 仅导出工作区（不导出对话，ADR-0015）：包内 sessions 为空、mode 为 'workspaces'；
 * 空文件夹工作区也支持（只保留目录结构，fileCount = 0）。
 * @param {object} deps
 * @param {string} targetPath
 * @param {string[]} workspacePaths
 * @param {{ strict?: boolean, machineName?: string|false }} [options] strict=true 时任一工作区无法读取即中止（P1-4）；machineName=false 时不写来源机器名（ADR-0022）
 * @returns {Promise<{ kind: 'success'|'error', text: string }>}
 */
async function readHostOrganization(deps) {
  const registry = deps.workspaceRegistry ?? {}
  let pinned = null
  let archived = null
  try {
    if (Array.isArray(registry.pinnedSessionIds)) pinned = registry.pinnedSessionIds
    else if (typeof registry.getPinnedSessionIds === 'function') pinned = await registry.getPinnedSessionIds()
  } catch { pinned = null }
  try {
    if (Array.isArray(registry.archivedSessionIds)) archived = registry.archivedSessionIds
    else if (typeof registry.getArchivedSessionIds === 'function') archived = await registry.getArchivedSessionIds()
  } catch { archived = null }
  let storageWarning = ''
  if ((pinned === null || archived === null) && typeof deps.dshHome === 'string' && deps.dshHome.length > 0) {
    try {
      const data = await readWorkspaceStorage(deps.dshHome)
      if (data && typeof data === 'object') {
        const global = data.global ?? {}
        if (pinned === null && Array.isArray(global.pinnedSessionIds)) pinned = global.pinnedSessionIds
        if (archived === null && Array.isArray(global.archivedSessionIds)) archived = global.archivedSessionIds
      }
    } catch (error) {
      if (error instanceof SyntaxError || error?.code === 'WORKSPACE_STORAGE_CORRUPT') {
        storageWarning = '工作区元数据 workspace.json 解析失败，已按无已登记工作区继续导出'
      }
    }
  }
  return {
    pinnedSessionIds: Array.isArray(pinned) ? [...pinned] : [],
    archivedSessionIds: Array.isArray(archived) ? [...archived] : [],
    warning: storageWarning,
  }
}

function buildExportScanOptions(options) {
  const scanOptions = {}
  if (options.full === true) scanOptions.full = true
  if (Array.isArray(options.excludedDirs) && options.excludedDirs.length > 0) {
    scanOptions.excludedDirs = [...DEFAULT_EXCLUDED_DIRS, ...options.excludedDirs]
  }
  return scanOptions
}

export async function exportWorkspacesOnly(deps, targetPath, workspacePaths, options = {}) {
  if (typeof targetPath !== 'string' || targetPath.trim().length === 0) {
    return errorResult('请填写保存位置。')
  }
  const paths = Array.isArray(workspacePaths)
    ? workspacePaths.filter((item) => typeof item === 'string' && item.trim().length > 0)
    : []
  if (paths.length === 0) {
    return errorResult('请至少选择一个工作区。')
  }
  const progress = progressContext(options)
  try {
    const platform = deps.platform ?? process.platform
    const workspaceExtraPathsByPath = new Map()
    if (options.includeExtraDirs !== false && typeof deps.workspaceRegistry?.list === 'function') {
      try {
        for (const ws of deps.workspaceRegistry.list()) {
          const dirs = readHostWorkspaceDirectories(ws, deps.workspaceRegistry)
          if (dirs.path && dirs.extraPaths.length > 0) {
            workspaceExtraPathsByPath.set(dirs.path, dirs.extraPaths)
          }
        }
      } catch {
        // 忽略读取异常
      }
    }
    let exported
    try {
      exported = await collectExportClosure({
        mode: 'workspaces',
        platform,
        targetPlatform: deps.targetPlatform ?? platform,
        dshVersion: deps.dshVersion ?? 'unknown',
        machineName: resolveMachineName(options),
        workspacePaths: paths,
        workspaceExtraPathsByPath,
        includeExtraDirs: options.includeExtraDirs !== false,
        preflight: options.preflight !== false,
        strict: options.strict === true,
        scanOptions: buildExportScanOptions(options),
        scanWorkspaceFn: options.scanWorkspaceFn,
        emit: (event) => progress.emit(event),
        ensureActive: () => progress.ensureActive(),
        debug: debugEnabled(),
      })
    } catch (error) {
      if (error && error.exportClosure === true) return errorResult(error.message)
      throw error
    }
    const { workspaces, extraEntries, skippedWorkspaces } = exported
    const planItems = []
    let totalPlanBytes = 0
    for (const workspace of workspaces) {
      for (const file of workspace.files ?? []) {
        planItems.push({
          kind: 'workspace-file',
          path: `workspaces/${workspace.key}/files/${file.relPath}`,
          size: file.size ?? 0,
        })
        totalPlanBytes += file.size ?? 0
      }
      for (const extra of workspace.extraDirectories ?? []) {
        for (const file of extra.files ?? []) {
          planItems.push({
            kind: 'workspace-file',
            path: `workspaces/${workspace.key}/extra/${extra.index}/files/${file.relPath}`,
            size: file.size ?? 0,
          })
          totalPlanBytes += file.size ?? 0
        }
      }
    }
    const plan = {
      mode: 'workspaces',
      items: planItems,
      counts: { sessions: 0, workspaces: workspaces.length, attachments: 0, files: planItems.length },
      totalBytes: totalPlanBytes,
    }
    const sourcePaths = {}
    for (const workspace of workspaces) {
      for (const file of workspace.files ?? []) {
        sourcePaths[`workspaces/${workspace.key}/files/${file.relPath}`] = join(workspace.scanRoot, file.relPath)
      }
      for (const extra of workspace.extraDirectories ?? []) {
        for (const file of extra.files ?? []) {
          sourcePaths[`workspaces/${workspace.key}/extra/${extra.index}/files/${file.relPath}`] = join(
            extra.scanRoot,
            file.relPath,
          )
        }
      }
    }
    progress.ensureActive()
    progress.emit({ stage: 'pack-workspaces', status: 'running', done: 0, total: 1 })
    const resolvedTarget = await resolveExportTarget(targetPath, undefined)
    const written = await buildPackToFile({
      plan,
      sourcePaths,
      manifest: exported.manifest,
      outputPath: resolvedTarget,
      extraEntries,
      readme: 'dsh-pack-and-go 工作区迁移包（不含对话）\n',
      compress: options.compress !== false,
    })
    progress.ensureActive()
    progress.emit({ stage: 'verify', status: 'running', done: 0, total: 1, message: '校验导出包' })
    const verifyBuffer = await readFile(resolvedTarget)
    const verified = parseManifest(readZipEntry(verifyBuffer, 'manifest.json').data.toString('utf8'))
    if (verified.mode !== 'workspaces') throw new Error('导出包校验失败：manifest.mode 不符')
    progress.emit({ stage: 'verify', status: 'running', done: 1, total: 1, message: '校验完成' })
    const skippedNote =
      skippedWorkspaces.length > 0
        ? `；${skippedWorkspaces.length} 个工作区无法读取已跳过：${describeSkips(skippedWorkspaces)}`
        : ''
    progress.emit({ stage: 'done', status: 'success', done: 1, total: 1, message: '导出完成' })
    return {
      kind: 'success',
      text: `已导出 ${workspaces.length} 个工作区（${plan.counts.files} 个文件）到 ${resolvedTarget}（${written.bytes} 字节）${
        exported.dereferencedLinks > 0 ? `；解引用 ${exported.dereferencedLinks} 个符号链接` : ''
      }${exported.skippedLinks > 0 ? `；跳过 ${exported.skippedLinks} 个符号链接` : ''}${skippedNote}。`,
    }
  } catch (error) {
    if (error instanceof MoverError && error.code === ERROR_CODES.TASK_CANCELLED) throw error
    return errorResult(
      `导出失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * 解析 DSH_HOME：桌面进程可能未设置该环境变量，回退到 ~/.dsh。
 * @param {object} deps
 * @returns {string}
 */
function resolveDshHome(deps) {
  if (typeof deps.dshHome === 'string' && deps.dshHome.length > 0) return deps.dshHome
  return join(homedir(), '.dsh')
}

/**
 * @param {string} text
 * @returns {{ kind: 'error', text: string }}
 */
function errorResult(text) {
  return { kind: 'error', text }
}

/**
 * 把无法读取的工作区列表压成一行文案（P1-4）。
 * @param {Array<{ path: string, reason: string }>} skipped
 * @returns {string}
 */
function describeSkips(skipped) {
  return skipped
    .map((item) => {
      const reason = item.reason.replace(/^无法读取工作区:\s*/, '').trim()
      return reason === item.path ? item.path : `${item.path}（${reason}）`
    })
    .join('；')
}

/**
 * 进度与取消上下文（ADR-0021）：命令层只依赖 `options.onProgress` 与 `options.signal`。
 * 进度失败不影响主流程；取消通过抛出 `E_TASK_CANCELLED` 中止。
 * @param {Record<string, any>} options
 */
/**
 * 解析要写入 manifest.source 的来源机器名（ADR-0022）。
 * @param {{ machineName?: string|false }} [options]
 * @returns {string|undefined} false 时不写（保持旧包语义）
 */
/** 诊断日志开关（P2-11）：默认关闭，`DSH_PACK_AND_GO_DEBUG=1` 时打印。 */
function debugEnabled() {
  return process.env.DSH_PACK_AND_GO_DEBUG === '1'
}

function resolveMachineName(options) {
  if (options?.machineName === false) return undefined
  if (typeof options?.machineName === 'string' && options.machineName.trim().length > 0) {
    return options.machineName.trim()
  }
  return hostname()
}

function progressContext(options = {}) {
  const taskId =
    typeof options.taskId === 'string' && options.taskId.length > 0 ? options.taskId : 'adhoc'
  const emit = (input) => {
    if (typeof options.onProgress !== 'function') return
    try {
      options.onProgress(createProgressEvent({ taskId, ...input }))
    } catch {
      // 进度帧异常不应影响导出/导入本身
    }
  }
  const ensureActive = () => {
    if (options.signal && options.signal.aborted) {
      throw new MoverError(ERROR_CODES.TASK_CANCELLED, '操作已取消', { reason: 'cancelled' })
    }
  }
  return { taskId, emit, ensureActive }
}

/**
 * 解析命令行参数（支持双/单引号包裹的路径）。
 * @param {string} rawInput
 * @returns {string[]}
 */
export function tokenizeMoverInput(rawInput) {
  const tokens = []
  let current = ''
  let quote = null
  for (const ch of String(rawInput ?? '')) {
    if (quote !== null) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

/**
 * 解析命令参数（兼容 `/mover export ...` 与 `export ...`）。
 * @param {string} rawInput
 * @returns {string[]}
 */
export function parseMoverArgs(rawInput) {
  const tokens = tokenizeMoverInput(rawInput)
  if (tokens[0] === 'mover' || tokens[0] === '/mover') tokens.shift()
  return tokens
}

/**
 * 导出对话（可选含工作区文件与 fork 链）到一个 `.dshpack`。
 * @param {object} deps
 * @param {string} targetPath
 * @param {string[]} [sessionIds] 为空时导出全部
 * @param {boolean} [includeFiles] 是否把所属工作区文件一并打包
 * @param {{ includeFork?: boolean, strict?: boolean }} [options] 默认连带 fork 祖先与子代理会话
 * @returns {Promise<{ kind: 'success'|'error', text: string }>}
 */
export async function exportAllSessions(
  deps,
  targetPath,
  sessionIds = [],
  includeFiles = false,
  options = {},
) {
  if (!targetPath) return errorResult(`缺少目标文件。${USAGE}`)
  const progress = progressContext(options)
  try {
    const platform = deps.platform ?? process.platform
    const catalog = await loadCatalog({
      workspaceRegistry: deps.workspaceRegistry,
      sessionPersistence: deps.sessionPersistence,
      sessionQuery: deps.sessionQuery,
      platform,
      logger: deps.logger,
    })
    const allSessions = [
      ...catalog.workspaces.flatMap((workspace) => workspace.sessions),
      ...catalog.ungrouped,
    ]
    let registryList = []
    try {
      registryList = await deps.workspaceRegistry.list()
    } catch {
      registryList = []
    }
    const workspacesInput = (Array.isArray(registryList) ? registryList : [])
      .map((item) => {
        const dirs = readHostWorkspaceDirectories(item, deps.workspaceRegistry)
        if (!dirs.path) return null
        return {
          path: dirs.path,
          extraPaths: dirs.extraPaths,
          sessionIds: Array.isArray(item?.sessionIds) ? [...item.sessionIds] : [],
          title: item.title,
        }
      })
      .filter(Boolean)
    const organization = await readHostOrganization(deps)
    let exported
    try {
      exported = await collectExportClosure({
        platform,
        targetPlatform: deps.targetPlatform ?? platform,
        dshVersion: deps.dshVersion ?? 'unknown',
        machineName: resolveMachineName(options),
        dshHome: typeof deps.dshHome === 'string' && deps.dshHome.length > 0 ? deps.dshHome : undefined,
        sessions: allSessions,
        wantedIds: sessionIds,
        workspaces: workspacesInput,
        pinnedSessionIds: organization.pinnedSessionIds,
        archivedSessionIds: organization.archivedSessionIds,
        includeFiles,
        includeExtraDirs: options.includeExtraDirs !== false,
        includeFork: options.includeFork !== false,
        includeAttachments: options.attachments !== false,
        preflight: options.preflight !== false,
        strict: options.strict === true,
        scanOptions: buildExportScanOptions(options),
        scanWorkspaceFn: options.scanWorkspaceFn,
        emit: (event) => progress.emit(event),
        ensureActive: () => progress.ensureActive(),
        debug: debugEnabled(),
        extraWarnings: organization.warning ? [organization.warning] : [],
      })
    } catch (error) {
      if (error && error.exportClosure === true) return errorResult(error.message)
      throw error
    }
    const { sessions, workspaces, manifest, plan, sourcePaths, extraEntries, attachments } = exported
    progress.ensureActive()
    if (exported.mode !== 'workspaces') {
      progress.emit({ stage: 'pack-sessions', status: 'running', done: 0, total: 1 })
    }
    if (exported.mode === 'sessions+workspaces' || exported.mode === 'workspaces') {
      progress.ensureActive()
      progress.emit({
        stage: 'pack-workspaces',
        status: 'running',
        done: 0,
        total: Math.max(1, plan.counts.files),
        message: '打包工作区文件',
      })
    }
    const resolvedTarget = await resolveExportTarget(targetPath, undefined)
    if (debugEnabled()) {
      console.log(
        '[dsh-pack-and-go] export manifest',
        'sessions',
        sessions.length,
        'workspaces',
        workspaces.length,
        'files',
        plan.counts.files,
      )
    }
    const written = await buildPackToFile({
      plan,
      sourcePaths,
      manifest,
      outputPath: resolvedTarget,
      extraEntries,
      compress: options.compress !== false,
    })
    progress.ensureActive()
    progress.emit({ stage: 'verify', status: 'running', done: 0, total: 1, message: '校验导出包' })
    const verifyBuffer = await readFile(resolvedTarget)
    const verified = parseManifest(readZipEntry(verifyBuffer, 'manifest.json').data.toString('utf8'))
    if (verified.sessions?.length !== sessions.length) {
      throw new Error('导出包校验失败：manifest.sessions 数量不符')
    }
    progress.emit({ stage: 'verify', status: 'running', done: 1, total: 1, message: '校验完成' })
    if (debugEnabled()) console.log('[dsh-pack-and-go] export written', written.bytes, 'to', resolvedTarget)
    const fileNote = includeFiles
      ? `，含 ${workspaces.length} 个工作区（${plan.counts.files} 个文件）`
      : ''
    const skippedNote =
      exported.skippedWorkspaces.length > 0
        ? `；${exported.skippedWorkspaces.length} 个工作区无法读取已跳过：${describeSkips(exported.skippedWorkspaces)}`
        : ''
    const preflightNote =
      options.preflight !== false ? `；预检 ${exported.preflightRiskCount} 项` : ''
    const attachmentsNote =
      options.attachments === false
        ? '；已关闭附件导出'
        : attachments.length > 0
          ? `；含 ${attachments.length} 个附件`
          : ''
    const missingNote =
      exported.missingAttachments.length > 0
        ? `；已跳过缺失附件 ${exported.missingAttachments.length} 项`
        : ''
    progress.emit({
      stage: 'done',
      status: 'success',
      done: Math.max(1, sessions.length),
      total: Math.max(1, sessions.length),
      message: '导出完成',
    })
    return {
      kind: 'success',
      text: `已导出 ${sessions.length} 个对话${fileNote}到 ${resolvedTarget}（${written.bytes} 字节）${
        exported.dereferencedLinks > 0 ? `；解引用 ${exported.dereferencedLinks} 个符号链接` : ''
      }${exported.skippedLinks > 0 ? `；跳过 ${exported.skippedLinks} 个符号链接` : ''}${skippedNote}${exported.nonJsonlNote}${preflightNote}${attachmentsNote}${missingNote}`,
    }
  } catch (error) {
    if (error instanceof MoverError && error.code === ERROR_CODES.TASK_CANCELLED) throw error
    return errorResult(
      `导出失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * 测量若干工作区目录的总字节数（供导出页大小估算）。
 * @param {string[]} directories
 * @returns {Promise<{ kind: 'success'|'error', text: string }>}
 */
export async function measureWorkspaces(directories, options = {}) {
  if (!Array.isArray(directories) || directories.length === 0) {
    return errorResult('缺少目录路径。')
  }
  const scanOptions = buildExportScanOptions(options)
  try {
    const items = []
    for (const directory of directories) {
      if (typeof directory !== 'string' || directory.length === 0) continue
      try {
        const scan = await scanWorkspace(directory, scanOptions)
        const fileCount =
          typeof scan.files === 'number'
            ? scan.files
            : scan.entries.filter((entry) => !entry.isDir).length
        items.push({
          path: directory,
          bytes:
            typeof scan.totalBytes === 'number'
              ? scan.totalBytes
              : scan.entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0),
          files: fileCount,
        })
      } catch (error) {
        items.push({
          path: directory,
          bytes: 0,
          files: 0,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return { kind: 'success', text: JSON.stringify({ items }) }
  } catch (error) {
    return errorResult(
      `测量失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * 列出目录下的 `.dshpack` 文件（供导入页“选择文件”）。
 * @param {string} directory
 * @returns {Promise<{ kind: 'success'|'error', text: string }>}
 */
export async function findPacks(directory) {
  if (typeof directory !== 'string' || directory.length === 0) {
    return errorResult('缺少目录路径。')
  }
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    const packs = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.dshpack'))
      .map((entry) => ({ name: entry.name, path: join(directory, entry.name) }))
      .sort((left, right) => left.name.localeCompare(right.name))
    return { kind: 'success', text: JSON.stringify({ directory, packs }) }
  } catch (error) {
    console.error('[dsh-pack-and-go] list failed', error)
    return errorResult(
      `读取目录失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * 预览一个迁移包（来源信息、数量、与目标 home 的冲突）。
 * @param {object} deps
 * @param {string} packPath
 * @returns {Promise<{ kind: 'success'|'error', text: string }>}
 */
export async function inspectPack(deps, packPath, targetRoot) {
  if (typeof packPath !== 'string' || packPath.length === 0) {
    return errorResult('缺少迁移包路径。')
  }
  try {
    const buffer = await readFile(packPath)
    // 预览只解压 manifest.json（NFR-6.5：其余条目只读元数据，不解压）。
    if (!listZip(buffer).some((entry) => entry.name === 'manifest.json')) {
      return errorResult('迁移包缺少 manifest.json')
    }
    const manifest = parseManifest(readZipEntry(buffer, 'manifest.json').data.toString('utf8'))
    const platform = deps.platform ?? process.platform

    const existingCwdById = new Map()
    const nonJsonlSessionIds = new Set()
    try {
      const snapshots = await deps.sessionPersistence.list()
      for (const snapshot of snapshots) {
        if (typeof snapshot.header.cwd === 'string') {
          existingCwdById.set(snapshot.header.id, snapshot.header.cwd)
        }
        if (typeof snapshot.location?.path !== 'string') {
          nonJsonlSessionIds.add(snapshot.header.id)
        }
      }
    } catch {
      // 目标 home 不可读时冲突视为空
    }
    let registryWorkspaces = []
    try {
      registryWorkspaces =
        typeof deps.workspaceRegistry?.list === 'function' ? deps.workspaceRegistry.list() : []
      if (!Array.isArray(registryWorkspaces)) registryWorkspaces = []
    } catch {
      // 同上
    }
    const registeredPathKeys = new Set(
      registryWorkspaces
        .map((workspace) => normalizePathKey(readHostWorkspaceDirectories(workspace, deps.workspaceRegistry).path))
        .filter((k) => k.length > 0),
    )

    const target =
      typeof targetRoot === 'string' && targetRoot.trim().length > 0
        ? targetRoot.trim()
        : undefined
    const resolvedTarget = target !== undefined ? resolve(target) : undefined
    // ADR-0019 / ADR-0022：预览与导入同源——目标路径与冲突都由 planImportTargets 计算。
    const previewPlan = target
      ? planImportTargets({
          manifest,
          targetRoot: resolvedTarget,
          platform,
          registeredPathKeys: [...registeredPathKeys],
          exists: (candidate) => existsSync(candidate),
          existsNonEmpty: (candidate) => {
            try {
              return readdirSync(candidate).length > 0
            } catch {
              return true
            }
          },
        })
      : null
    // 预览同屏展示「侧栏标题 → 物理目录」（I-39）：标题按共享规则 resolveWorkspaceTitle
    // 消歧，并累加本次已分配的标题，避免与既有工作区或前序预览项重名。
    const previewTargets = []
    {
      const existingPathKeys = registryWorkspaces
        .map((workspace) => readHostWorkspaceDirectories(workspace, deps.workspaceRegistry).path)
        .filter((value) => typeof value === 'string' && value.length > 0)
      const existingTitles = new Set(
        registryWorkspaces
          .map((workspace) => workspace?.title)
          .filter((value) => typeof value === 'string'),
      )
      for (const entry of previewPlan?.targets ?? []) {
        const absolutePath = resolvedTarget !== undefined ? resolve(resolvedTarget, entry.path) : entry.path
        let sidebarTitle = entry.title
        if (resolvedTarget !== undefined) {
          const resolved = resolveWorkspaceTitle({
            title: entry.title,
            targetPath: absolutePath,
            existingPathKeys,
            existingTitles,
          })
          sidebarTitle = resolved.title
          existingPathKeys.push(absolutePath)
          existingTitles.add(sidebarTitle)
        }
        previewTargets.push({ ...entry, path: absolutePath, sidebarTitle })
      }
    }
    const ungroupedCount = manifest.sessions.filter(
      (session) => session.workspaceKey === undefined,
    ).length
    const targetsByKey = new Map(
      (previewPlan?.targets ?? []).map((item) => [item.workspaceKey, item]),
    )

    const sessionConflicts = []
    for (const session of manifest.sessions) {
      const currentCwd = existingCwdById.get(session.id)
      const sqliteManaged = nonJsonlSessionIds.has(session.id)
      if (currentCwd === undefined && !sqliteManaged) continue
      const targetEntry =
        session.workspaceKey !== undefined ? targetsByKey.get(session.workspaceKey) : undefined
      const targetCwd =
        session.workspaceKey !== undefined ? targetEntry?.path : previewPlan?.ungroupedPath
      const migrate =
        typeof currentCwd === 'string' &&
        typeof targetCwd === 'string' &&
        normalizePathKey(targetCwd) !== normalizePathKey(currentCwd)
      sessionConflicts.push({
        id: session.id,
        title: typeof session.title === 'string' ? session.title : null,
        currentCwd: currentCwd ?? null,
        targetCwd: targetCwd ?? null,
        kind: sqliteManaged
          ? 'sqlite-storage'
          : migrate
            ? 'migrate-overwrite'
            : 'overwrite-in-place',
        ...(sqliteManaged ? { overwriteSupported: false } : {}),
      })
    }
    // 工作区冲突直接来自 planImportTargets（与导入同源，P2-7）。
    const workspaceConflicts = (previewPlan?.targets ?? [])
      .filter((entry) => entry.action !== 'create')
      .map((entry) => ({
        key: entry.workspaceKey,
        title: entry.title,
        action: entry.action,
        reason: entry.reason,
        targetPath: entry.path,
      }))
    const workspaceConversions = previewPlan?.conflicts ?? []
    // 附件是内容寻址：目标已存在的对象不算覆盖风险，只报告数量（ADR-0022）。
    const attachmentsRoot = join(resolveDshHome(deps), 'attachments', 'v1')
    const attachmentConflicts = []
    for (const attachment of manifest.attachments) {
      try {
        const { digest } = parseAttachmentId(attachment.id)
        const candidates = [
          join(attachmentsRoot, 'objects', digest.slice(0, 2), digest),
          join(attachmentsRoot, 'file-objects', digest.slice(0, 2), digest),
        ]
        if (candidates.some((candidate) => existsSync(candidate))) {
          attachmentConflicts.push({ id: attachment.id, kind: 'existing-object' })
        }
      } catch {
        // 非法附件 id 留给导入阶段报错
      }
    }

    return {
      kind: 'success',
      text: JSON.stringify({
        packBytes: buffer.length,
        createdAt: manifest.createdAt,
        source: manifest.source,
        machineName: manifest.source.machineName ?? null,
        mode: manifest.mode,
        sessions: manifest.sessions.length,
        workspaces: manifest.workspaces.length,
        attachments: manifest.attachments.length,
        targetRoot: target ?? null,
        previewTargets,
        ...(resolvedTarget !== undefined && ungroupedCount > 0
          ? {
              ungroupedTarget: {
                count: ungroupedCount,
                path: resolve(resolvedTarget, '_ungrouped'),
              },
            }
          : {}),
        conflicts: {
          sessions: sessionConflicts.length,
          workspaces: workspaceConflicts.length,
          attachments: attachmentConflicts.length,
        },
        workspaceConversions,
        conflictDetails: {
          sessions: sessionConflicts,
          workspaces: workspaceConflicts,
          attachments: attachmentConflicts,
        },
      }),
    }
  } catch (error) {
    return errorResult(
      `预检失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * 从会话日志 Buffer 读首帧 header。
 * @param {Buffer} buffer
 * @returns {object | undefined}
 */
function readSessionHeaderFromBuffer(buffer) {
  const frames = scanFrames(buffer)
  if (frames.length === 0) return undefined
  const first = frames[0]
  const decoded = zlib.zstdDecompressSync(buffer.subarray(first.start, first.end))
  return JSON.parse(decoded.toString('utf8').slice(0, -1))
}

/**
 * 扫描 sessionRoot 下所有会话文件，返回已存在的会话 id 集合。
 * 用于冲突检测（`sessionPersistence.list()` 在重复 id 时也会抛错）。
 * @param {string} sessionRoot
 * @returns {Promise<Set<string>>}
 */
export async function scanExistingSessionIds(sessionRoot) {
  const ids = new Map()
  let projects
  try {
    projects = await readdir(sessionRoot, { withFileTypes: true })
  } catch {
    return ids
  }
  for (const project of projects.filter((entry) => entry.isDirectory())) {
    const projectPath = join(sessionRoot, project.name)
    let dirs
    try {
      dirs = await readdir(projectPath, { withFileTypes: true })
    } catch {
      continue
    }
    for (const dir of dirs.filter((entry) => entry.isDirectory() && !entry.name.includes('~deleting-'))) {
      const sessionDir = join(projectPath, dir.name)
      let files
      try {
        files = await readdir(sessionDir)
      } catch {
        continue
      }
      const log = files.find((name) => /^session\.v\d+\.jsonl\.zstd$/.test(name))
      if (!log) continue
      try {
        const data = await readFile(join(sessionDir, log))
        const header = readSessionHeaderFromBuffer(data)
        if (header && typeof header.id === 'string') {
          ids.set(header.id, typeof header.cwd === 'string' ? header.cwd : undefined)
        }
      } catch {
        // 损坏会话跳过
      }
    }
  }
  return ids
}

/**
 * 导入一个 `.dshpack`。
 * @param {object} deps
 * @param {string} packPath
 * @param {string} targetRoot 目标目录（必填；不会回退到默认目录）
 * @param {{ sessionPolicy?: 'skip'|'overwrite' }} [options] 同 id 会话冲突策略（默认 skip）
 * @returns {Promise<{ kind: 'success'|'error', text: string }>}
 */
export async function importPack(deps, packPath, targetRoot, options = {}) {
  if (!packPath) return errorResult(`缺少迁移包路径。${USAGE}`)
  if (typeof targetRoot !== 'string' || targetRoot.trim().length === 0) {
    return errorResult('请先选择目标目录：导入必须指定目录，不会自动回退到默认位置。')
  }
  if (options.sessionPolicy === 'new-id') {
    return errorResult('「另存为新对话」已移除；请选择「跳过」或「覆盖」。')
  }
  const sessionPolicy = options.sessionPolicy === 'overwrite' ? 'overwrite' : 'skip'
  const root = targetRoot.trim()
  const progress = progressContext(options)
  try {
    progress.ensureActive()
    const buffer = await readFile(packPath)
    // 只读中央目录拿条目元数据，manifest 按需解压（NFR-6.5）。
    const metas = listZip(buffer)
    const manifest = parseManifest(readZipEntry(buffer, 'manifest.json').data.toString('utf8'))

    const platform = deps.platform ?? process.platform
    // 已登记工作区路径：同路径复用（ADR-0019 四步判据 ①）。
    const registeredPaths = new Set(
      (typeof deps.workspaceRegistry.list === 'function'
        ? deps.workspaceRegistry.list()
        : []
      )
        .map((workspace) => normalizePathKey(readHostWorkspaceDirectories(workspace, deps.workspaceRegistry).path))
        .filter((k) => k.length > 0),
    )

    const sessionRoot = join(resolveDshHome(deps), 'sessions')
    let existingSessionIds = []
    const existingCwdById = new Map()
    const nonJsonlSessionIds = new Set()
    try {
      const snapshots = await deps.sessionPersistence.list()
      for (const snapshot of snapshots) {
        existingSessionIds.push(snapshot.header.id)
        if (typeof snapshot.header.cwd === 'string') {
          existingCwdById.set(snapshot.header.id, snapshot.header.cwd)
        }
        if (typeof snapshot.location?.path !== 'string') {
          nonJsonlSessionIds.add(snapshot.header.id)
        }
      }
    } catch {
      // 重复 id 等异常时退回文件扫描，避免把冲突写进磁盘
      const scanned = await scanExistingSessionIds(sessionRoot)
      existingSessionIds = [...scanned.keys()]
      for (const [id, cwd] of scanned) existingCwdById.set(id, cwd)
      for (const id of await scanSqliteRoutedSessionIds(sessionRoot)) {
        if (!existingSessionIds.includes(id)) existingSessionIds.push(id)
        nonJsonlSessionIds.add(id)
      }
    }
    // 规划 → 预检 → 写盘由 applyImport 统一完成（ADR-0019）；
    // 覆盖目标不存在的会话会在写盘前失败（P1-1）。
    const applied = await applyImport({
      buffer,
      sessionRoot,
      targetRoot: root,
      platform,
      registeredPathKeys: [...registeredPaths],
      existingSessionIds,
      nonJsonlSessionIds,
      existingCwdById,
      policy: { session: sessionPolicy },
      // 覆盖/迁移覆盖前备份旧文件（迁移时旧目录移到该备份根下）。
      backupRoot: join(resolveDshHome(deps), 'dsh-pack-and-go-backup'),
      now: options.now,
      onProgress: progress.emit,
      signal: options.signal,
      taskId: progress.taskId,
    })
    const sessions = { written: applied.written, skipped: applied.skipped }
    const files = applied.workspaces
    const pathMap = { byKey: {} }
    for (const target of applied.targets) pathMap.byKey[target.workspaceKey] = target.path
    const mappings = applied.targets.map((target) => {
      const workspace = manifest.workspaces.find((item) => item.key === target.workspaceKey)
      return `${workspace?.sourcePath ?? ''} → ${target.path}`
    })
    // 附件只恢复「实际写入会话」引用的部分（跳过的会话不写附件）。
    const referencedAttachments = new Set()
    for (const written of sessions.written) {
      const source = manifest.sessions.find((item) => item.id === written.id)
      if (!source) continue
      const packed = readZipEntry(buffer, source.path).data
      for (const ref of extractAttachmentRefs(packed)) referencedAttachments.add(ref.attachmentId)
    }
    const attachmentEntries = []
    for (const meta of metas) {
      if (!meta.name.startsWith('attachments/')) continue
      const objectMatch =
        /attachments\/v1\/(?:file-objects|objects)\/[0-9a-f]{2}\/([0-9a-f]{64})/.exec(meta.name)
      if (objectMatch && !referencedAttachments.has(`sha256:${objectMatch[1]}`)) continue
      const fileMatch = /attachments\/v1\/files\/[0-9a-f]{2}\/([0-9a-f]{64})\//.exec(meta.name)
      if (fileMatch && !referencedAttachments.has(`sha256:${fileMatch[1]}`)) continue
      const entry = readZipEntry(buffer, meta.name)
      attachmentEntries.push({ packPath: entry.name, data: entry.data })
    }
    const attachments =
      attachmentEntries.length > 0
        ? await restoreAttachments({
            entries: attachmentEntries,
            attachmentsRoot: join(resolveDshHome(deps), 'attachments', 'v1'),
          })
        : { restored: 0, warnings: [] }
    // 决策 9（E 版）：空工作区也登记并还原文件（用户可能先建工作区、后建对话）。
    const writtenByKey = new Map()
    for (const written of sessions.written) {
      const source = manifest.sessions.find((item) => item.id === written.id)
      const key = source?.workspaceKey
      if (typeof key === 'string') {
        writtenByKey.set(key, (writtenByKey.get(key) ?? 0) + 1)
      }
    }

    const activeWorkspaces = manifest.workspaces
    const targetByKey = new Map(applied.targets.map((item) => [item.workspaceKey, item]))
    const registered = await registerWorkspaces({
      workspaceRegistry: deps.workspaceRegistry,
      workspaces: activeWorkspaces.map((workspace) => ({
        key: workspace.key,
        title: workspace.title,
        targetPath: pathMap.byKey[workspace.key],
        extraPaths: targetByKey.get(workspace.key)?.extraPaths ?? [],
      })),
    })

    const entityByKey = new Map(
      registered.registered.map((item) => [item.key, item.entity]),
    )
    const envIdByKey = new Map(
      registered.registered
        .filter((item) => typeof item.defaultEnvironmentId === 'string' && item.defaultEnvironmentId.length > 0)
        .map((item) => [item.key, item.defaultEnvironmentId]),
    )
    // DSH 0.4.0：registerWorkspaces 返回宿主真实分配/复用的 defaultEnvironmentId 后，
    // 在唤醒/attach 会话之前原地原子校准已写入会话的 environment/change.data.id。
    for (const written of sessions.written) {
      if (written.hasEnvironmentEvent !== true) continue
      const source = manifest.sessions.find((item) => item.id === written.id)
      const realEnvId =
        source?.workspaceKey !== undefined ? envIdByKey.get(source.workspaceKey) : undefined
      if (!realEnvId || realEnvId === written.appliedEnvironmentId) continue
      try {
        const rawLog = await readFile(written.path)
        const recalibrated = rebindSessionBuffer(rawLog, {
          localizeEnv: false,
          stripRemoteHost: false,
          normalizeAutoPermissions: false,
          rewriteEnvironment: true,
          targetEnvironmentId: realEnvId,
        })
        if (recalibrated.totalRewritten > 0) {
          await writeFile(written.path, recalibrated.buffer)
          written.appliedEnvironmentId = realEnvId
        }
      } catch (envPatchError) {
        console.error('[dsh-pack-and-go] environment/change recalibrate failed', written.targetId, envPatchError)
      }
    }
    // 包内未登记工作区时，按会话 cwd 匹配已有工作区，让 DSH 侧边栏能归组。
    const workspaceByPath = new Map()
    try {
      const allWorkspaces =
        typeof deps.workspaceRegistry.list === 'function' ? deps.workspaceRegistry.list() : []
      for (const workspace of allWorkspaces) {
        const dirs = readHostWorkspaceDirectories(workspace, deps.workspaceRegistry)
        if (dirs.path) workspaceByPath.set(normalizePathKey(dirs.path), workspace)
      }
    } catch {
      // 列表不可用时只依赖包内 workspaceKey
    }
    // 迁移覆盖：先解除旧工作区归属，避免持久化的旧 sessionIds 让会话落入“未分组”。
    for (const written of sessions.written) {
      if (typeof written.migrateFrom !== 'string') continue
      const oldWorkspace = workspaceByPath.get(normalizePathKey(written.migrateFrom))
      if (!oldWorkspace || typeof oldWorkspace.detachSession !== 'function') continue
      try {
        await oldWorkspace.detachSession(written.targetId)
      } catch (detachError) {
        console.error('[dsh-pack-and-go] detach old workspace failed', written.targetId, detachError)
      }
    }
    let attached = 0
    for (const written of sessions.written) {
      const source = manifest.sessions.find((item) => item.id === written.id)
      // 仅按包内 workspaceKey 挂接；未归组会话绝不按 cwd 反查已有工作区（I-13 / I-34）。
      const entity =
        source?.workspaceKey !== undefined
          ? entityByKey.get(source.workspaceKey)
          : undefined
      if (entity && typeof entity.attachSession === 'function') {
        try {
          await entity.attachSession(written.targetId)
          attached += 1
        } catch (attachError) {
          console.error('[dsh-pack-and-go] attach failed', written.targetId, attachError)
        }
      }
    }

    // 组织状态（置顶 / 归档）互斥同步：仅本次实际写入集 W（G-3 / I-36）。
    const organizationWritten = sessions.written.filter(
      (written) => written.action === 'import' || written.action === 'overwrite',
    )
    const registry = deps.workspaceRegistry
    const liveOrganizationReady =
      typeof registry?.archiveSession === 'function' &&
      typeof registry?.unarchiveSession === 'function' &&
      typeof registry?.pinSession === 'function' &&
      typeof registry?.unpinSession === 'function'
    if (liveOrganizationReady && organizationWritten.length > 0) {
      for (const written of organizationWritten) {
        const archived = written.archived === true
        const pinned = archived ? false : written.pinned === true
        try {
          if (archived) await registry.archiveSession(written.targetId)
          else await registry.unarchiveSession(written.targetId)
          if (pinned) await registry.pinSession(written.targetId)
          else await registry.unpinSession(written.targetId)
        } catch (stateError) {
          console.error('[dsh-pack-and-go] organization state sync failed', written.targetId, stateError)
        }
      }
    } else {
      // 轻量测试桩 / 实时服务未接管：直接原子更新目标 workspace.json 的两个集合与成员。
      const dshHome = resolveDshHome(deps)
      try {
        const storageExists = existsSync(join(dshHome, 'storages', 'workspace.json'))
        if (storageExists) {
          await writeWorkspaceStorageAtomic(dshHome, async (data) => {
            await mergeImportedWorkspacesIntoStorage(data, {
              manifest,
              targets: applied.targets,
              written: sessions.written,
              platform,
            })
            applyOrganizationStateToStorage(data, organizationWritten)
            return data
          })
        }
      } catch (stateError) {
        console.error('[dsh-pack-and-go] workspace.json organization sync failed', stateError)
      }
    }

    const overwrittenCount = sessions.written.filter(
      (item) => item.action === 'overwrite',
    ).length

    // 导入前已打开的会话：DSH 内存缓存不会因覆盖而刷新，需要重启 DSH 才能看到回滚结果。
    const sessionsService = deps.sessions
    const preOpenIds = new Set(
      sessionsService && typeof sessionsService.list === 'function'
        ? sessionsService.list().map((session) => session.id)
        : [],
    )
    const preOpenWritten = sessions.written.filter((written) =>
      preOpenIds.has(written.targetId),
    )

    // 激活会话：让 DSH 的 live 索引感知新会话，左侧列表即可热更新（失败不阻断）。
    const sessionController = deps.sessionController
    if (sessionController && typeof sessionController.resolveAgent === 'function') {
      for (const written of sessions.written) {
        try {
          await sessionController.resolveAgent(written.targetId)
        } catch (error) {
          console.error('[dsh-pack-and-go] activate failed', written.targetId, error)
        }
      }
    }

    // 热重载：通过 workspaceController 的公开方法触发 follow 广播。
    // 直接改实体不会广播增量帧，侧边栏不会刷新。
    const workspaceController = deps.workspaceController
    if (
      workspaceController &&
      typeof workspaceController.insertSessionBefore === 'function'
    ) {
      for (const [workspaceKey, entity] of entityByKey) {
        const importedIds = sessions.written
          .filter((written) => {
            const source = manifest.sessions.find((item) => item.id === written.id)
            return source?.workspaceKey === workspaceKey
          })
          .map((written) => written.targetId)
        if (importedIds.length === 0 || !entity || typeof entity.id !== 'string') continue
        try {
          await workspaceController.insertSessionBefore({
            workspaceId: entity.id,
            sessionId: importedIds[0],
          })
        } catch (reindexError) {
          console.error('[dsh-pack-and-go] controller reindex failed', workspaceKey, reindexError)
        }
      }
    }

    const migrated = sessions.written.filter(
      (written) => typeof written.migrateFrom === 'string',
    )
    const emptyWorkspaceCount = manifest.workspaces.filter(
      (workspace) => (writtenByKey.get(workspace.key) ?? 0) === 0,
    ).length
    const restartNotes = []
    if (migrated.length > 0) {
      restartNotes.push('迁移覆盖的新位置需重启 DSH 后才会出现在左侧（新目录不在启动索引中）。')
    }
    if (preOpenWritten.length > 0) {
      restartNotes.push(
        `${preOpenWritten.length} 个对话在导入前已打开，需重启 DSH 后才会显示回滚结果。`,
      )
    }
    if (emptyWorkspaceCount > 0) {
      restartNotes.push(
        `${emptyWorkspaceCount} 个暂无对话的工作区需重启 DSH 后才会出现在左侧。`,
      )
    }
    const restartNote = restartNotes.length > 0 ? `注意：${restartNotes.join(' ')}\n` : ''
    const migratedLines = migrated.map((written) => {
      const source = manifest.sessions.find((item) => item.id === written.id)
      const workspaceTitle = source?.workspaceKey
        ? (registered.registered.find((item) => item.key === source.workspaceKey)?.title ??
          manifest.workspaces.find((item) => item.key === source.workspaceKey)?.title ??
          '未分组')
        : '未分组'
      const sessionTitle = typeof source?.title === 'string' ? source.title : written.id
      return `${workspaceTitle}/${sessionTitle}（原 ${written.migrateFrom} → 新 ${written.cwd}）`
    })
    const ungroupedCount = sessions.written.filter((written) => {
      const source = manifest.sessions.find((item) => item.id === written.id)
      return source?.workspaceKey === undefined
    }).length
    const legacyNote =
      typeof manifest.source.sessionFormat === 'number' && manifest.source.sessionFormat < 4
        ? '（旧格式包，打开时由 DSH 自动迁移）'
        : ''
    // 透传工作区文件权限恢复阶段的告警（含 Windows 目标的单行汇总提示）。
    const fileWarnings = Array.isArray(files.warnings) ? files.warnings : []
    const overwrittenFiles = Array.isArray(files.overwritten) ? files.overwritten.length : 0
    const modeNotes = [
      overwrittenFiles > 0 ? `覆盖 ${overwrittenFiles} 个` : '',
      files.modes.applied > 0 ? `恢复权限 ${files.modes.applied} 个` : '',
      files.modes.dirsApplied > 0 ? `恢复目录权限 ${files.modes.dirsApplied} 个` : '',
      files.modes.failed > 0 ? `权限恢复失败 ${files.modes.failed} 个` : '',
      files.modes.dirsFailed > 0 ? `目录权限恢复失败 ${files.modes.dirsFailed} 个` : '',
    ]
      .filter(Boolean)
      .join('，')
    progress.emit({
      stage: 'register',
      status: 'running',
      done: sessions.written.length,
      total: Math.max(1, sessions.written.length),
      message: `登记 ${registered.registered.length} 个工作区`,
    })
    progress.emit({
      stage: 'done',
      status: 'success',
      done: Math.max(1, sessions.written.length),
      total: Math.max(1, sessions.written.length),
      message: '导入完成',
    })
    return {
      kind: 'success',
      text: `已导入 ${
        sessions.written.filter((item) => item.action === 'import').length
      } 个对话（覆盖 ${overwrittenCount} 个${
        migrated.length > 0 ? `，其中 ${migrated.length} 个迁移覆盖` : ''
      }）、跳过 ${sessions.skipped.length} 个已存在${legacyNote}；工作区文件 ${files.written.length} 个${
        modeNotes.length > 0 ? `（${modeNotes}）` : ''
      }，附件 ${attachments.restored} 个${
        attachments.warnings.length > 0 ? `（警告 ${attachments.warnings.length}）` : ''
      }，登记 ${registered.registered.length} 个工作区${
        emptyWorkspaceCount > 0 ? `（其中 ${emptyWorkspaceCount} 个暂无对话）` : ''
      }，归组 ${attached} 个对话${
        ungroupedCount > 0 ? `（其中 ${ungroupedCount} 个未归组）` : ''
      }。${
        ungroupedCount > 0
          ? `\n未归入工作区 → ${resolve(root, '_ungrouped')}（${ungroupedCount} 个对话，不创建侧栏工作区）`
          : ''
      }${fileWarnings.length > 0 ? `\n${fileWarnings.join('\n')}` : ''}${
        mappings.length > 0 ? `工作区映射：\n${mappings.join('\n')}\n` : ''
      }${
        migratedLines.length > 0
          ? `迁移覆盖：\n${migratedLines.join('\n')}\n`
          : ''
      }${restartNote}若左侧列表未出现，请刷新页面或重启 DSH。`,
    }
  } catch (error) {
    if (error instanceof MoverError && error.code === ERROR_CODES.TASK_CANCELLED) throw error
    console.error('[dsh-pack-and-go] import failed', error)
    return errorResult(
      `导入失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * 返回工作区与会话目录（JSON 文本），供 Client 获取真实标题。
 * @param {object} deps
 * @returns {Promise<{ kind: 'success'|'error', text: string }>}
 */
export async function listCatalog(deps) {
  try {
    const catalog = await loadCatalog({
      workspaceRegistry: deps.workspaceRegistry,
      sessionPersistence: deps.sessionPersistence,
      sessionQuery: deps.sessionQuery,
      platform: deps.platform ?? process.platform,
      logger: deps.logger,
    })
    const payload = {
      meta: {
        platform: deps.platform ?? process.platform,
        dshHome: deps.dshHome,
        dshVersion: deps.dshVersion,
        defaultImportDir: join(homedir(), 'dsh-pack-and-go-import'),
      },
      workspaces: catalog.workspaces.map((workspace) => ({
        path: workspace.path,
        title: workspace.title,
        ...(Array.isArray(workspace.extraPaths) && workspace.extraPaths.length > 0
          ? { extraPaths: workspace.extraPaths }
          : {}),
        ...(workspace.defaultEnvironmentId
          ? { defaultEnvironmentId: workspace.defaultEnvironmentId }
          : {}),
        sessions: workspace.sessions.map((session) => ({
          id: session.id,
          title: session.title,
          cwd: session.cwd,
          sizeBytes: session.sizeBytes,
        })),
      })),
      ungrouped: catalog.ungrouped.map((session) => ({
        id: session.id,
        title: session.title,
        cwd: session.cwd,
        sizeBytes: session.sizeBytes,
      })),
      // 仅增量可选字段：无 JSONL 位置（如 SQLite 托管）的会话不可导出。
      nonExportableIds: [
        ...new Set(
          [...catalog.workspaces.flatMap((workspace) => workspace.sessions), ...catalog.ungrouped]
            .filter((session) => typeof session.locationPath !== 'string')
            .map((session) => session.id),
        ),
      ],
    }
    const count = payload.workspaces.reduce((sum, workspace) => sum + workspace.sessions.length, 0) + payload.ungrouped.length
    if (debugEnabled()) console.log('[dsh-pack-and-go] list', 'workspaces', payload.workspaces.length, 'sessions', count)
    return { kind: 'success', text: JSON.stringify(payload) }
  } catch (error) {
    return errorResult(
      `读取目录失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * 处理一次 `mover` 命令调用。
 * @param {object} deps
 * @param {{ rawInput?: string }} invocation
 * @returns {Promise<{ kind: 'success'|'error', text: string }>}
 */
export async function handleMover(deps, invocation) {
  const args = parseMoverArgs(invocation?.rawInput)
  if (debugEnabled()) {
    console.log('[dsh-pack-and-go] command', JSON.stringify(args))
    try {
      appendFileSync(
        join(process.env.DSH_HOME ?? '.', 'mover-debug.log'),
        `${new Date().toISOString()} args=${JSON.stringify(args)} agent=${invocation?.agent?.id ?? '?'}\n`,
      )
    } catch {
      // 诊断日志失败不影响命令
    }
  }
  const sub = args.shift()
  if (sub === 'export') {
    const includeFiles = args.includes('--files') || args.includes('--include-files')
    const noFork = args.includes('--no-fork')
    const full = args.includes('--full') && !args.includes('--no-full')
    const includeExtraDirs = !args.includes('--no-extra-dirs')
    const noCompress = args.includes('--no-compress')
    // ADR-0012：预检默认执行，只有显式 --no-preflight 才跳过（P2-8 修的是
    // 命令入口此前用 `args.includes('--preflight')` 把默认值翻成了 false）。
    const preflight = !args.includes('--no-preflight')
    // E-10：附件默认开启，只有显式 --no-attachments 才关闭（兼容保留 --attachments）。
    const attachmentMode = !args.includes('--no-attachments')
    const excludeAt = args.indexOf('--exclude')
    const excludedDirs =
      excludeAt >= 0
        ? String(args[excludeAt + 1] ?? '')
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        : []
    const nameAt = args.indexOf('--name')
    const exportName = nameAt >= 0 ? String(args[nameAt + 1] ?? '') : ''
    const workspacePaths = []
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === '--workspace' && typeof args[index + 1] === 'string') {
        workspacePaths.push(args[index + 1])
        index += 1
      }
    }
    const isWorkspaceValue = (index) =>
      index > 0 && args[index - 1] === '--workspace'
    const flags = new Set([
      '--files',
      '--include-files',
      '--no-fork',
      '--full',
      '--no-full',
      '--extra-dirs',
      '--no-extra-dirs',
      '--no-compress',
      '--no-preflight',
      '--exclude',
      '--attachments',
      '--no-attachments',
      '--name',
      '--workspace',
    ])
    const rest = args.filter(
      (arg, index) =>
        !flags.has(arg) &&
        !(excludeAt >= 0 && index === excludeAt + 1) &&
        !(nameAt >= 0 && index === nameAt + 1) &&
        !isWorkspaceValue(index),
    )
    if (workspacePaths.length > 0) {
      return exportWorkspacesOnly(deps, rest[0], workspacePaths, {
        full,
        includeExtraDirs,
        excludedDirs,
        compress: !noCompress,
        preflight,
      })
    }
    return exportAllSessions(deps, rest[0], rest.slice(1), includeFiles, {
      includeFork: !noFork,
      full,
      includeExtraDirs,
      compress: !noCompress,
      preflight,
      excludedDirs,
      attachments: attachmentMode,
      name: exportName,
    })
  }
  if (sub === 'import') {
    const rest = args.filter((arg) => arg !== '--original' && arg !== '--new-id')
    return importPack(deps, rest[0], rest[1], {
      sessionPolicy: args.includes('--overwrite') ? 'overwrite' : 'skip',
    })
  }
  if (sub === 'list') return listCatalog(deps)
  if (sub === 'find') return findPacks(args[0])
  if (sub === 'size') return measureWorkspaces(args)
  if (sub === 'inspect') return inspectPack(deps, args[0])
  console.error('[dsh-pack-and-go] unknown subcommand', sub)
  return errorResult(USAGE)
}

/**
 * 构造 Cordis 命令定义。
 * @param {object} deps
 * @returns {object}
 */
export function createMoverCommand(deps) {
  return {
    name: 'mover',
    description: '导出或导入 DSH 对话与工作区（export/import/list）',
    input: { hint: 'export <目标> | import <迁移包> <目标目录> | list' },
    handler: (invocation) => handleMover(deps, invocation),
  }
}
