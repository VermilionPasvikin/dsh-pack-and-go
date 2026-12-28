/**
 * 双入口统一导出闭包（E-09 / E-23 / E-24 / C-02 / C-03 / G-3 / G-4 / G-5）。
 *
 * 把 Host（`src/host/commands.js`）与独立 CLI（`src/cli/index.js`）原先各自实现的
 * 「会话/工作区/谱系/组织状态/附件闭包 + 单次扫描预检」收敛到同一份纯 Node 核心。
 * 调用方只做 I/O 适配与结果文案，不再各自实现闭包规则。
 *
 * 闭包顺序固定：scan → preflight →（调用方）pack-sessions → pack-workspaces → verify → done。
 */

import { realpathSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { collectPackAttachments, extractAttachmentRefs } from './attachments.js'
import { buildManifest } from './export-pack.js'
import { planExport } from './plan-export.js'
import { preflightFromScanEntries } from './preflight.js'
import { scanWorkspace } from './scan.js'
import { normalizeSessionOrganizationFlags } from './workspace-state.js'

/**
 * 业务性导出中止（由调用方转换为各自的错误文本，不当作未知异常）。
 * @param {string} message
 * @returns {Error}
 */
function closureFailure(message) {
  const error = new Error(message)
  error.exportClosure = true
  return error
}

/**
 * 平台相关的路径比较键（Windows 不区分大小写，POSIX 保留大小写）。
 * @param {unknown} value
 * @param {string} platform
 * @returns {string}
 */
export function exportPathKey(value, platform) {
  let raw = String(value ?? '')
  // macOS `/tmp` -> `/private/tmp` 等符号链接归一：目录存在时按 realpath 比较，避免同一工作区被重复导出为 ws-2。
  if (raw.length > 0 && platform !== 'win32') {
    try {
      raw = realpathSync(raw)
    } catch {
      // 路径不存在（如跨平台模拟或 P1-4 缺失工作区）时回退原字符串。
    }
  }
  let key = raw.replace(/\\/g, '/').replace(/\/+$/, '')
  if (key.length === 0) key = '/'
  return platform === 'win32' ? key.toLowerCase() : key
}

/**
 * @param {Array<{ path: string, reason: string }>} skipped
 * @returns {string}
 */
export function describeSkippedWorkspaces(skipped) {
  return skipped
    .map((item) => {
      const reason = String(item.reason ?? '').replace(/^无法读取工作区:\s*/, '').trim()
      return reason === item.path ? item.path : `${item.path}（${reason}）`
    })
    .join('；')
}

/**
 * 收集一次导出的完整闭包（不写 ZIP，不发送 done）。
 *
 * @param {{
 *   platform?: string,
 *   targetPlatform?: string,
 *   dshVersion?: string,
 *   machineName?: string,
 *   dshHome?: string,
 *   attachmentsRoot?: string,
 *   mode?: 'sessions'|'workspaces',
 *   sessions?: Array<object>,
 *   wantedIds?: string[],
 *   workspaces?: Array<{ path: string, title: string, id?: string }>,
 *   pinnedSessionIds?: string[],
 *   archivedSessionIds?: string[],
 *   includeFiles?: boolean,
 *   includeFork?: boolean,
 *   includeAttachments?: boolean,
 *   preflight?: boolean,
 *   strict?: boolean,
 *   scanOptions?: { full?: boolean, excludedDirs?: string[] },
 *   scanWorkspaceFn?: typeof scanWorkspace,
 *   emit?: (event: object) => void,
 *   ensureActive?: () => void,
 *   workspacePaths?: string[],
 *   extraWarnings?: string[],
 *   nonJsonlMessage?: (count: number) => string,
 *   emptyMessage?: string
 * }} input
 */
export async function collectExportClosure(input = {}) {
  const platform = input.platform ?? process.platform
  const targetPlatform = input.targetPlatform ?? platform
  const emit = typeof input.emit === 'function' ? input.emit : () => {}
  const ensureActive = typeof input.ensureActive === 'function' ? input.ensureActive : () => {}
  const scanWorkspaceFn = typeof input.scanWorkspaceFn === 'function'
    ? input.scanWorkspaceFn
    : scanWorkspace
  const scanOptions = input.scanOptions ?? {}
  const includeExtraDirs = input.includeExtraDirs !== false
  const preflightEnabled = input.preflight !== false
  const strict = input.strict === true
  const warnings = [...(input.extraWarnings ?? [])]
  const skippedWorkspaces = []
  const preflightReports = []
  let dereferencedLinks = 0
  let skippedLinks = 0
  let preflightRiskCount = 0

  const noteScan = (scan) => {
    dereferencedLinks += scan.entries.filter((entry) => entry.dereferenced === true).length
    skippedLinks += scan.excluded.filter(
      (entry) => entry.reason === 'symlink-file' || entry.reason === 'symlink-dir',
    ).length
  }

  /** 单次扫描 + 内存预检（E-09）：每个工作区只调用一次 scanWorkspaceFn。 */
  const scanAndPreflight = async (root) => {
    ensureActive()
    let scan
    try {
      scan = await scanWorkspaceFn(root, scanOptions)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      skippedWorkspaces.push({ path: root, reason })
      if (input.debug === true) console.log('[dsh-pack-and-go] workspace scan skipped', root, reason)
      return null
    }
    noteScan(scan)
    if (preflightEnabled) {
      const report = preflightFromScanEntries(scan, targetPlatform)
      preflightReports.push(report)
      preflightRiskCount += Array.isArray(report.risks) ? report.risks.length : 0
    }
    return scan
  }

  const emitPreflight = async (scannedCount) => {
    if (!preflightEnabled || scannedCount === 0) return
    ensureActive()
    emit({ stage: 'preflight', status: 'running', done: 0, total: scannedCount, message: '预检扫描结果' })
    for (let index = 0; index < scannedCount; index += 1) {
      ensureActive()
      emit({
        stage: 'preflight',
        status: 'running',
        done: index + 1,
        total: scannedCount,
        message: `预检 ${index + 1}/${scannedCount}`,
      })
    }
  }

  // ------------------------------------------------------------------------
  // 仅工作区模式（mode: 'workspaces'）
  // ------------------------------------------------------------------------
  if (input.mode === 'workspaces') {
    const rawPaths = Array.isArray(input.workspacePaths)
      ? input.workspacePaths.filter((item) => typeof item === 'string' && item.trim().length > 0)
      : []
    const workspaces = []
    const extraEntries = []
    let scannedCount = 0
    for (const [index, rawPath] of rawPaths.entries()) {
      ensureActive()
      emit({
        stage: 'scan',
        status: 'running',
        done: index,
        total: rawPaths.length,
        message: `扫描工作区 ${rawPath.trim()}`,
      })
      const sourcePath = rawPath.trim()
      let info
      try {
        info = await stat(sourcePath)
      } catch {
        throw closureFailure(`工作区目录不存在：${sourcePath}`)
      }
      if (!info.isDirectory()) throw closureFailure(`不是目录：${sourcePath}`)
      let canonical = sourcePath
      try {
        canonical = await realpath(sourcePath)
      } catch {
        // 无法 realpath 时保留原路径
      }
      const scan = await scanAndPreflight(canonical)
      if (!scan) continue
      scannedCount += 1
      const key = `ws-${workspaces.length + 1}`
      const files = scan.entries.filter((entry) => entry.isDir !== true)
      for (const entry of files) {
        // 仅用于计划统计；真实 sourcePaths 由调用方按 files 映射。
      }
      for (const entry of scan.entries.filter((item) => item.isDir === true)) {
        extraEntries.push({
          name: `workspaces/${key}/files/${entry.relPath}/`,
          isDir: true,
          mode: entry.mode,
        })
      }
      const extraList =
        includeExtraDirs && input.workspaceExtraPathsByPath
          ? (input.workspaceExtraPathsByPath instanceof Map
              ? input.workspaceExtraPathsByPath.get(sourcePath) ??
                input.workspaceExtraPathsByPath.get(canonical)
              : input.workspaceExtraPathsByPath[sourcePath] ??
                input.workspaceExtraPathsByPath[canonical]) ?? []
          : []
      const seenExtraKeys = new Set([exportPathKey(canonical, platform)])
      const extraDirectories = []
      let extraIndex = 0
      for (const rawExtra of Array.isArray(extraList) ? extraList : []) {
        if (typeof rawExtra !== 'string' || rawExtra.trim().length === 0) continue
        let extraInfo
        try {
          extraInfo = await stat(rawExtra.trim())
        } catch {
          warnings.push(`附加目录不存在已跳过：${rawExtra.trim()}`)
          continue
        }
        if (!extraInfo.isDirectory()) continue
        let canonicalExtra = rawExtra.trim()
        try {
          canonicalExtra = await realpath(canonicalExtra)
        } catch {
          // 保留原路径
        }
        const extraKey = exportPathKey(canonicalExtra, platform)
        if (seenExtraKeys.has(extraKey)) continue
        seenExtraKeys.add(extraKey)
        const extraScan = await scanAndPreflight(canonicalExtra)
        if (!extraScan) continue
        scannedCount += 1
        const extraFiles = extraScan.entries.filter((entry) => entry.isDir !== true)
        for (const entry of extraScan.entries.filter((item) => item.isDir === true)) {
          extraEntries.push({
            name: `workspaces/${key}/extra/${extraIndex}/files/${entry.relPath}/`,
            isDir: true,
            mode: entry.mode,
          })
        }
        extraDirectories.push({
          index: extraIndex,
          title: basename(canonicalExtra) || `extra-${extraIndex}`,
          sourcePath: canonicalExtra,
          fileCount: extraFiles.length,
          sizeBytes:
            typeof extraScan.totalBytes === 'number'
              ? extraScan.totalBytes
              : extraFiles.reduce((sum, entry) => sum + (entry.size ?? 0), 0),
          root: `workspaces/${key}/extra/${extraIndex}/files`,
          files: extraFiles,
          scanRoot: canonicalExtra,
        })
        extraIndex += 1
      }
      workspaces.push({
        key,
        title: basename(canonical) || canonical,
        sourcePath: canonical,
        sourcePlatform: platform,
        fileCount: files.length,
        sizeBytes:
          typeof scan.totalBytes === 'number'
            ? scan.totalBytes
            : files.reduce((sum, entry) => sum + (entry.size ?? 0), 0),
        root: `workspaces/${key}/files`,
        ...(extraDirectories.length > 0 ? { extraDirectories } : {}),
        files,
        scanRoot: canonical,
      })
    }
    emit({
      stage: 'scan',
      status: 'running',
      done: rawPaths.length,
      total: rawPaths.length,
      message: '扫描完成',
    })
    await emitPreflight(scannedCount)
    if (skippedWorkspaces.length > 0 && strict) {
      throw closureFailure(
        `导出中止（--strict）：${skippedWorkspaces.length} 个工作区无法读取：${describeSkippedWorkspaces(skippedWorkspaces)}`,
      )
    }
    if (workspaces.length === 0) {
      throw closureFailure(
        `没有可导出的工作区（全部无法读取）：${describeSkippedWorkspaces(skippedWorkspaces)}`,
      )
    }
    const manifestWorkspaces = workspaces.map(({ files, scanRoot, extraDirectories, ...rest }) => ({
      ...rest,
      ...(Array.isArray(extraDirectories) && extraDirectories.length > 0
        ? {
            extraDirectories: extraDirectories.map(
              ({ files: _f, scanRoot: _sr, ...extraRest }) => extraRest,
            ),
          }
        : {}),
    }))
    const sourcePaths = {}
    const planWorkspaces = workspaces.map((workspace) => ({
      key: workspace.key,
      files: workspace.files,
      ...(Array.isArray(workspace.extraDirectories) && workspace.extraDirectories.length > 0
        ? {
            extraDirectories: workspace.extraDirectories.map((extra) => ({
              index: extra.index,
              files: extra.files,
            })),
          }
        : {}),
    }))
    // 计划在返回后由调用方映射 sourcePaths（scanRoot + files）——此处返回 files 与 scanRoot。
    return {
      mode: 'workspaces',
      platform,
      targetPlatform,
      sessions: [],
      workspaces,
      manifestWorkspaces,
      manifest: buildManifest({
        platform,
        dshVersion: input.dshVersion ?? 'unknown',
        machineName: input.machineName,
        mode: 'workspaces',
        sessions: [],
        workspaces: manifestWorkspaces,
        attachments: [],
      }),
      planWorkspaces,
      sourcePaths,
      extraEntries,
      attachments: [],
      attachmentSourcePaths: {},
      missingAttachments: [],
      skippedWorkspaces,
      dereferencedLinks,
      skippedLinks,
      scannedCount,
      preflightRan: preflightEnabled && scannedCount > 0,
      preflightRiskCount,
      preflightReports,
      warnings,
      nonJsonlSkipped: [],
    }
  }

  // ------------------------------------------------------------------------
  // 会话导出模式（可携带工作区文件）
  // ------------------------------------------------------------------------
  const includeFiles = input.includeFiles === true
  const includeFork = input.includeFork !== false
  const includeAttachments = input.includeAttachments !== false
  const nonJsonlMessage = typeof input.nonJsonlMessage === 'function'
    ? input.nonJsonlMessage
    : (count) =>
        `所选 ${count} 个对话采用非 JSONL 存储（如 SQLite），当前版本仅支持导出默认 JSONL 存储的对话。`
  const allSessions = Array.isArray(input.sessions) ? input.sessions : []
  const wanted = new Set(Array.isArray(input.wantedIds) ? input.wantedIds : [])
  const sessions = []
  const nonJsonlSkipped = new Set()
  for (const session of allSessions) {
    if (!session || typeof session.id !== 'string') continue
    if (wanted.size > 0 && !wanted.has(session.id)) continue
    if (typeof session.locationPath === 'string' && session.locationPath.length > 0) {
      sessions.push(session)
    } else {
      nonJsonlSkipped.add(session.id)
    }
  }
  if (sessions.length === 0) {
    if (nonJsonlSkipped.size > 0) throw closureFailure(nonJsonlMessage(nonJsonlSkipped.size))
    throw closureFailure(input.emptyMessage ?? '没有可导出的对话。')
  }
  if (nonJsonlSkipped.size > 0 && strict) {
    throw closureFailure(nonJsonlMessage(nonJsonlSkipped.size))
  }

  // 谱系自动连带（FR-14）：向上连带非 rewind 祖先；向下连带非 rewind 子会话
  //（subagent / side / fork）。rewind 的旧父绝不自动拉取。
  if (includeFork) {
    const byId = new Map(allSessions.map((session) => [session.id, session]))
    const selected = new Set(sessions.map((session) => session.id))
    const queue = [...sessions]
    let added = 0
    while (queue.length > 0) {
      const current = queue.pop()
      const parentId = current.parentSessionId
      if (
        current.origin !== 'rewind' &&
        typeof parentId === 'string' &&
        !selected.has(parentId)
      ) {
        const parent = byId.get(parentId)
        if (parent && !selected.has(parentId)) {
          if (typeof parent.locationPath === 'string' && parent.locationPath.length > 0) {
            selected.add(parentId)
            sessions.push(parent)
            queue.push(parent)
            added += 1
          } else {
            nonJsonlSkipped.add(parentId)
          }
        }
      }
      for (const candidate of allSessions) {
        if (
          candidate.parentSessionId === current.id &&
          candidate.origin !== 'rewind' &&
          !selected.has(candidate.id)
        ) {
          if (typeof candidate.locationPath === 'string' && candidate.locationPath.length > 0) {
            selected.add(candidate.id)
            sessions.push(candidate)
            queue.push(candidate)
            added += 1
          } else {
            nonJsonlSkipped.add(candidate.id)
          }
        }
      }
    }
    if (added > 0 && input.debug === true) {
      console.log('[dsh-pack-and-go] fork chain added', added, 'sessions')
    }
  }
  if (nonJsonlSkipped.size > 0 && strict) {
    throw closureFailure(nonJsonlMessage(nonJsonlSkipped.size))
  }

  emit({
    stage: 'scan',
    status: 'running',
    done: 0,
    total: Math.max(1, sessions.length),
    message: `已选中 ${sessions.length} 个对话`,
  })

  // 组织状态（E-24）：pinned/archived 来自源端 workspace.json 集合，归档优先互斥。
  const pinnedSet = new Set(Array.isArray(input.pinnedSessionIds) ? input.pinnedSessionIds : [])
  const archivedSet = new Set(Array.isArray(input.archivedSessionIds) ? input.archivedSessionIds : [])
  const organizationById = new Map()
  for (const session of sessions) {
    organizationById.set(
      session.id,
      normalizeSessionOrganizationFlags({
        pinned: pinnedSet.has(session.id),
        archived: archivedSet.has(session.id),
      }),
    )
  }

  // 已登记工作区（按源端出现顺序编号 ws-1, ws-2, ...）。
  const registered = (Array.isArray(input.workspaces) ? input.workspaces : [])
    .filter((workspace) => workspace && typeof workspace.path === 'string' && workspace.path.length > 0)
    .map((workspace, index) => {
      const mainNorm = exportPathKey(workspace.path, platform)
      const seenExtras = new Set([mainNorm])
      const extraPaths = []
      for (const rawExtra of Array.isArray(workspace.extraPaths) ? workspace.extraPaths : []) {
        if (typeof rawExtra !== 'string' || rawExtra.length === 0) continue
        const norm = exportPathKey(rawExtra, platform)
        if (seenExtras.has(norm)) continue
        seenExtras.add(norm)
        extraPaths.push(rawExtra)
      }
      return {
        path: workspace.path,
        extraPaths,
        extraNormPaths: extraPaths.map((p) => exportPathKey(p, platform)),
        sessionIds: new Set(Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []),
        title: typeof workspace.title === 'string' && workspace.title.length > 0
          ? workspace.title
          : (basename(workspace.path) || workspace.path),
        key: `ws-${index + 1}`,
        index,
        normPath: mainNorm,
      }
    })
  const matchRegisteredBySessionId = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return null
    for (const workspace of registered) {
      if (workspace.sessionIds.has(sessionId)) return workspace
    }
    return null
  }
  const matchRegistered = (cwd, sessionId) => {
    if (typeof cwd !== 'string' || cwd.length === 0) {
      return matchRegisteredBySessionId(sessionId)
    }
    const key = exportPathKey(cwd, platform)
    let best = null
    let bestOwned = false
    let bestLen = -1
    for (const workspace of registered) {
      const owned = typeof sessionId === 'string' && workspace.sessionIds.has(sessionId)
      for (const base of [workspace.normPath, ...workspace.extraNormPaths]) {
        const matches = key === base || key.startsWith(base === '/' ? '/' : `${base}/`)
        if (!matches) continue
        if (
          !best ||
          (owned && !bestOwned) ||
          (owned === bestOwned && base.length > bestLen)
        ) {
          best = workspace
          bestOwned = owned
          bestLen = base.length
        }
      }
    }
    return best
  }

  const sessionWorkspaceKey = new Map()
  const workspaceKeyByCwd = new Map()
  const workspaces = []
  const extraEntries = []
  let nextWorkspaceNumber = registered.length
  const scannedRegisteredKeys = new Set()
  let scannedCount = 0

  // 归组元数据与 includeFiles 解耦（E-23）：cwd 命中主目录/附加目录时优先按 cwd
  // 归组（同命中时以 sessionIds 归属与最长前缀择优）；无 cwd 时才回退 sessionIds。
  for (const session of sessions) {
    const matched = matchRegistered(session.cwd, session.id)
    if (matched) sessionWorkspaceKey.set(session.id, matched.key)
  }
  if (!includeFiles) {
    for (const workspace of registered) {
      const used = sessions.some((session) => sessionWorkspaceKey.get(session.id) === workspace.key)
      if (!used) continue
      const extraDirectories = includeExtraDirs
        ? workspace.extraPaths.map((extraPath, extraIndex) => ({
            index: extraIndex,
            title: basename(extraPath) || `extra-${extraIndex}`,
            sourcePath: extraPath,
            fileCount: 0,
            sizeBytes: 0,
            root: `workspaces/${workspace.key}/extra/${extraIndex}/files`,
          }))
        : []
      workspaces.push({
        key: workspace.key,
        title: workspace.title,
        sourcePath: workspace.path,
        sourcePlatform: platform,
        fileCount: 0,
        sizeBytes: 0,
        root: `workspaces/${workspace.key}/files`,
        ...(extraDirectories.length > 0 ? { extraDirectories } : {}),
      })
    }
  } else {
    const matchedKeysInOrder = registered.filter((workspace) =>
      sessions.some((session) => sessionWorkspaceKey.get(session.id) === workspace.key),
    )
    for (const workspace of matchedKeysInOrder) {
      const scan = await scanAndPreflight(workspace.path)
      if (!scan) continue
      scannedCount += 1
      scannedRegisteredKeys.add(workspace.key)
      workspaceKeyByCwd.set(workspace.path, workspace.key)
      for (const session of sessions) {
        if (sessionWorkspaceKey.get(session.id) === workspace.key) {
          sessionWorkspaceKey.set(session.id, workspace.key)
        }
      }
      const extraDirectories = []
      if (includeExtraDirs && workspace.extraPaths.length > 0) {
        let extraIndex = 0
        for (const extraPath of workspace.extraPaths) {
          let extraInfo
          try {
            extraInfo = await stat(extraPath)
          } catch {
            warnings.push(`附加目录不存在已跳过：${extraPath}`)
            continue
          }
          if (!extraInfo.isDirectory()) continue
          const extraScan = await scanAndPreflight(extraPath)
          if (!extraScan) continue
          scannedCount += 1
          const extraFiles = extraScan.entries
            .filter((entry) => entry.isDir !== true)
            .map((entry) => ({ relPath: entry.relPath, size: entry.size }))
          for (const directory of extraScan.entries.filter((entry) => entry.isDir === true)) {
            extraEntries.push({
              name: `workspaces/${workspace.key}/extra/${extraIndex}/files/${directory.relPath}/`,
              isDir: true,
              mode: directory.mode,
            })
          }
          extraDirectories.push({
            index: extraIndex,
            title: basename(extraPath) || `extra-${extraIndex}`,
            sourcePath: extraPath,
            fileCount: extraFiles.length,
            sizeBytes:
              typeof extraScan.totalBytes === 'number'
                ? extraScan.totalBytes
                : extraFiles.reduce((sum, entry) => sum + (entry.size ?? 0), 0),
            root: `workspaces/${workspace.key}/extra/${extraIndex}/files`,
            files: extraFiles,
            scanRoot: extraPath,
          })
          extraIndex += 1
        }
      }
      workspaces.push({
        key: workspace.key,
        title: workspace.title,
        sourcePath: workspace.path,
        sourcePlatform: platform,
        fileCount: scan.entries.filter((entry) => entry.isDir !== true).length,
        sizeBytes:
          typeof scan.totalBytes === 'number'
            ? scan.totalBytes
            : scan.entries
                .filter((entry) => entry.isDir !== true)
                .reduce((sum, entry) => sum + (entry.size ?? 0), 0),
        root: `workspaces/${workspace.key}/files`,
        ...(extraDirectories.length > 0 ? { extraDirectories } : {}),
        files: scan.entries
          .filter((entry) => entry.isDir !== true)
          .map((entry) => ({ relPath: entry.relPath, size: entry.size })),
        scanRoot: workspace.path,
      })
      for (const directory of scan.entries.filter((entry) => entry.isDir === true)) {
        extraEntries.push({
          name: `workspaces/${workspace.key}/files/${directory.relPath}/`,
          isDir: true,
          mode: directory.mode,
        })
      }
    }
    // 未命中已登记工作区的会话：保持既有兜底能力——按 cwd 去重扫描；不可读记入 skipped。
    const fallbackRoots = []
    const seenFallback = new Set()
    for (const session of sessions) {
      const cwd = session.cwd
      if (typeof cwd !== 'string' || cwd.length === 0) continue
      if (sessionWorkspaceKey.has(session.id) || matchRegistered(cwd)) continue
      const key = exportPathKey(cwd, platform)
      if (seenFallback.has(key)) continue
      seenFallback.add(key)
      fallbackRoots.push(cwd)
    }
    for (const cwd of fallbackRoots) {
      const scan = await scanAndPreflight(cwd)
      if (!scan) continue
      scannedCount += 1
      const key = `ws-${nextWorkspaceNumber + 1}`
      nextWorkspaceNumber += 1
      workspaceKeyByCwd.set(cwd, key)
      for (const session of sessions) {
        if (session.cwd === cwd && !matchRegistered(session.cwd)) {
          sessionWorkspaceKey.set(session.id, key)
        }
      }
      workspaces.push({
        key,
        title: basename(cwd) || cwd,
        sourcePath: cwd,
        sourcePlatform: platform,
        fileCount: scan.entries.filter((entry) => entry.isDir !== true).length,
        sizeBytes:
          typeof scan.totalBytes === 'number'
            ? scan.totalBytes
            : scan.entries
                .filter((entry) => entry.isDir !== true)
                .reduce((sum, entry) => sum + (entry.size ?? 0), 0),
        root: `workspaces/${key}/files`,
        files: scan.entries
          .filter((entry) => entry.isDir !== true)
          .map((entry) => ({ relPath: entry.relPath, size: entry.size })),
        scanRoot: cwd,
      })
      for (const directory of scan.entries.filter((entry) => entry.isDir === true)) {
        extraEntries.push({
          name: `workspaces/${key}/files/${directory.relPath}/`,
          isDir: true,
          mode: directory.mode,
        })
      }
    }
    // includeFiles=true 且已登记工作区不可读（记入 skippedWorkspaces）时，
    // 会话不再带指向缺失工作区的 workspaceKey（避免 manifest 悬空引用）。
    const builtKeys = new Set(workspaces.map((workspace) => workspace.key))
    for (const [sessionId, key] of [...sessionWorkspaceKey.entries()]) {
      if (!builtKeys.has(key)) sessionWorkspaceKey.delete(sessionId)
    }
  }
  emit({
    stage: 'scan',
    status: 'running',
    done: Math.max(1, sessions.length),
    total: Math.max(1, sessions.length),
    message: `扫描完成（${scannedCount} 个工作区）`,
  })
  await emitPreflight(scannedCount)
  if (strict && skippedWorkspaces.length > 0) {
    throw closureFailure(
      `导出中止（--strict）：${skippedWorkspaces.length} 个工作区无法读取：${describeSkippedWorkspaces(skippedWorkspaces)}`,
    )
  }

  // 附件默认开启（E-10）；缺失对象只记警告，不阻断导出。
  let attachments = []
  let attachmentSourcePaths = {}
  let missingAttachments = []
  if (includeAttachments) {
    const attachmentsRoot = input.attachmentsRoot ??
      (typeof input.dshHome === 'string' && input.dshHome.length > 0
        ? join(input.dshHome, 'attachments', 'v1')
        : undefined)
    if (typeof attachmentsRoot === 'string') {
      const refs = []
      for (const session of sessions) {
        ensureActive()
        try {
          const data = await readFile(session.locationPath)
          refs.push(...extractAttachmentRefs(data))
        } catch {
          // 会话不可读时跳过附件引用
        }
      }
      if (refs.length > 0) {
        const collected = await collectPackAttachments({ refs, attachmentsRoot })
        attachments = collected.attachments
        attachmentSourcePaths = collected.sourcePaths
        missingAttachments = collected.missingAttachments
        for (const missing of missingAttachments) {
          if (input.debug === true) console.log('[dsh-pack-and-go] attachment missing', missing.attachmentId)
        }
      }
    }
  }

  const sourcePaths = {}
  for (const session of sessions) {
    sourcePaths[`sessions/${session.id}/session.v4.jsonl.zstd`] = session.locationPath
  }
  for (const workspace of workspaces) {
    for (const file of workspace.files ?? []) {
      sourcePaths[`workspaces/${workspace.key}/files/${file.relPath}`] = join(
        workspace.scanRoot,
        file.relPath,
      )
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
  for (const [packPath, source] of Object.entries(attachmentSourcePaths)) {
    sourcePaths[packPath] = source
  }

  const manifestWorkspaces = workspaces.map(({ files, scanRoot, extraDirectories, ...rest }) => ({
    ...rest,
    ...(Array.isArray(extraDirectories) && extraDirectories.length > 0
      ? {
          extraDirectories: extraDirectories.map(
            ({ files: _f, scanRoot: _sr, ...extraRest }) => extraRest,
          ),
        }
      : {}),
  }))
  const includeFilesEffective = includeFiles && workspaces.length > 0
  const manifestSessions = sessions.map((session) => {
    const flags = organizationById.get(session.id) ?? { pinned: false, archived: false }
    const workspaceKey = sessionWorkspaceKey.get(session.id)
    return {
      id: session.id,
      ...(typeof session.title === 'string' && session.title.length > 0
        ? { title: session.title }
        : {}),
      cwd: session.cwd,
      messageCount: session.messageCount ?? session.eventCount ?? 0,
      sizeBytes: session.sizeBytes,
      path: `sessions/${session.id}/session.v4.jsonl.zstd`,
      ...(typeof session.parentSessionId === 'string'
        ? { parentSessionId: session.parentSessionId }
        : {}),
      ...(typeof session.origin === 'string' ? { origin: session.origin } : {}),
      ...(typeof session.delegationDepth === 'number'
        ? { delegationDepth: session.delegationDepth }
        : {}),
      ...(workspaceKey !== undefined ? { workspaceKey } : {}),
      pinned: flags.pinned === true,
      archived: flags.archived === true,
    }
  })
  // 文件附件引用（files/<xx>/<digest>/<name>）不在 plan 的附件项内，作为额外条目直接打包。
  const plannedAttachmentPaths = new Set(attachments.map((item) => item.path))
  for (const [packPath, sourcePath] of Object.entries(attachmentSourcePaths)) {
    if (plannedAttachmentPaths.has(packPath)) continue
    if (!packPath.startsWith('attachments/')) continue
    ensureActive()
    extraEntries.push({ name: packPath, data: await readFile(sourcePath) })
  }

  const manifest = buildManifest({
    platform,
    dshVersion: input.dshVersion ?? 'unknown',
    machineName: input.machineName,
    mode: includeFilesEffective ? 'sessions+workspaces' : 'sessions',
    sessions: manifestSessions,
    workspaces: manifestWorkspaces,
    attachments: attachments.map((item) => ({
      id: item.id,
      kind: item.kind,
      sizeBytes: item.sizeBytes ?? 0,
      path: item.path,
    })),
  })
  const plan = planExport({
    sessions: sessions.map((session) => ({
      packPath: `sessions/${session.id}/session.v4.jsonl.zstd`,
      sizeBytes: session.sizeBytes,
    })),
    workspaces: includeFiles
      ? workspaces.map((workspace) => ({
          key: workspace.key,
          files: workspace.files ?? [],
          ...(Array.isArray(workspace.extraDirectories) && workspace.extraDirectories.length > 0
            ? {
                extraDirectories: workspace.extraDirectories.map((extra) => ({
                  index: extra.index,
                  files: extra.files ?? [],
                })),
              }
            : {}),
        }))
      : [],
    attachments: attachments.map((item) => ({ packPath: item.path, sizeBytes: item.sizeBytes ?? 0 })),
    includeFiles,
  })

  return {
    mode: manifest.mode,
    platform,
    targetPlatform,
    sessions: sessions.map((session) => {
      const flags = organizationById.get(session.id) ?? { pinned: false, archived: false }
      return {
        ...session,
        workspaceKey: sessionWorkspaceKey.get(session.id),
        pinned: flags.pinned === true,
        archived: flags.archived === true,
      }
    }),
    workspaces,
    manifestWorkspaces,
    manifest,
    plan,
    sourcePaths,
    extraEntries,
    attachments,
    attachmentSourcePaths,
    missingAttachments,
    skippedWorkspaces,
    dereferencedLinks,
    skippedLinks,
    scannedCount,
    preflightRan: preflightEnabled && scannedCount > 0,
    preflightRiskCount,
    preflightReports,
    warnings,
    nonJsonlSkipped: [...nonJsonlSkipped],
    nonJsonlNote:
      nonJsonlSkipped.size > 0
        ? input.nonJsonlNote?.(nonJsonlSkipped.size) ??
          `；已跳过 ${nonJsonlSkipped.size} 个非 JSONL（SQLite）存储的对话`
        : '',
  }
}
