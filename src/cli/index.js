#!/usr/bin/env node
/**
 * `dsh-pack-and-go` CLI（ADR-0009）。
 *
 * 不依赖 DSH 进程，直接访问 `DSH_HOME`：
 *   dsh-pack-and-go export --home <DSH_HOME> --out <文件> [--sessions id1,id2]
 *   dsh-pack-and-go import --home <DSH_HOME> --pack <文件> --target <目录>
 *
 * 导入会写会话/附件/工作区文件，并更新 `workspace.json`（写前备份）；
 * 需要重启 DSH 才能看到新会话。
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { access, copyFile, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { hostname } from 'node:os'
import { parseArgs } from 'node:util'
import zlib from 'node:zlib'

import {
  allocateWorkspaceEnvironmentIds,
  collectExportClosure,
  buildPackToFile,
  applyImport,
  extractAttachmentRefs,
  extractWorkspacesFromStorage,
  listZip,
  parseManifest,
  planImportTargets,
  readWorkspaceStorage,
  readSessionHeaderFromBuffer,
  repairSessionFileReferences,
  readZipEntry,
  restoreAttachments,
  safeDirName,
  scanFrames,
  scanSqliteRoutedSessionIds,
  resolveWorkspaceTitle,
  writeWorkspaceStorageAtomic,
  mergeImportedWorkspacesIntoStorage,
  applyOrganizationStateToStorage,
} from '../core/index.js'
import { scanExistingSessionIds } from '../host/commands.js'
import { fallbackTitle, readTitleFromFile } from '../host/catalog.js'

const USAGE = `dsh-pack-and-go <命令> [选项]

命令:
  export   导出对话
  import   导入迁移包
  repair   修复已导入会话中失效的绝对文件路径

选项:
  --home <目录>      DSH_HOME（必填）
  --out <文件>       export 的目标文件（必填）
  --pack <文件>      import 的迁移包（必填）
  --target <目录>    import 的目标目录（必填，不会回退默认目录）
  --overwrite        import 时覆盖已存在的同 id 对话（默认跳过）
  --sessions <ids>   export 只导出指定会话（逗号分隔）
  --workspace <目录> export 只导出工作区（可重复）
  --strict           export 时任一工作区无法读取即中止
  --include-files    export 时连同对话关联工作区的项目文件一起打包（别名 --files）
  --no-attachments   export 时不收集对话附件（默认导出附件）
  --attachments      export 时显式开启对话附件导出（默认已开启）
  --no-fork          export 时不自动连带子代理 / 分支等谱系会话
  --full             export 扫描工作区时包含默认排除项（如 node_modules、.git）
  --no-full          export 显式关闭全量打包（使用默认排除项）
  --extra-dirs       export 导出工作区附加目录（默认开启）
  --no-extra-dirs    export 仅导出工作区主目录，不导出附加目录
  --exclude <目录>   export 扫描工作区时跳过指定相对目录（逗号分隔）
  --no-compress      export 时以不压缩（store）方式写入包
  --no-preflight     export 时关闭导出前预检
  --no-machine-name  export 时不写入来源机器名（manifest.source.machineName）
  --session <id>     repair 只修复指定会话（可选）
  --dry-run          repair 只报告不写入
  -h, --help         显示帮助
`

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
  console.error(`错误：${message}`)
  process.exit(1)
}

/**
 * 读取一个会话日志的 header 行。
 * @param {string} file
 * @returns {Promise<object>}
 */
async function readSessionHeader(file) {
  const buffer = await readFile(file)
  const frames = scanFrames(buffer)
  if (frames.length === 0) throw new Error('empty session log')
  const first = frames[0]
  const decoded = zlib.zstdDecompressSync(buffer.subarray(first.start, first.end))
  return JSON.parse(decoded.toString('utf8').slice(0, -1))
}

/**
 * 扫描 `DSH_HOME/sessions` 下的会话。
 * @param {string} home
 * @returns {Promise<Array<{ id: string, cwd?: string, createdAt: number, sizeBytes: number, locationPath: string }>>}
 */
async function listSessions(home) {
  const sessionsRoot = join(home, 'sessions')
  let projects
  try {
    projects = await readdir(sessionsRoot, { withFileTypes: true })
  } catch {
    return []
  }
  const sessions = []
  for (const project of projects.filter((entry) => entry.isDirectory())) {
    const projectPath = join(sessionsRoot, project.name)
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
      const logs = files
        .filter((name) => /^session\.v(\d+)\.jsonl\.zstd$/.test(name))
        .map((name) => ({ name, version: Number(/^session\.v(\d+)/.exec(name)[1]) }))
        .sort((left, right) => right.version - left.version)
      if (logs.length === 0) continue
      const file = join(sessionDir, logs[0].name)
      try {
        const info = await stat(file)
        const header = await readSessionHeader(file)
        let title
        try {
          title = await readTitleFromFile(file)
        } catch {
          title = undefined
        }
        sessions.push({
          id: header.id,
          title: title ?? fallbackTitle(header),
          cwd: header.cwd,
          createdAt: header.createdAt ?? 0,
          sizeBytes: info.size,
          locationPath: file,
          eventCount: 0,
          ...(typeof header.parentSession === 'string' ? { parentSessionId: header.parentSession } : {}),
          ...(typeof header.origin === 'string' ? { origin: header.origin } : {}),
          ...(typeof header.delegationDepth === 'number' ? { delegationDepth: header.delegationDepth } : {}),
        })
      } catch {
        // 损坏或正在写入的会话跳过
      }
    }
  }
  return sessions
}

async function readCliWorkspaces(home) {
  let storage
  try {
    storage = await readWorkspaceStorage(home)
  } catch {
    console.error('警告：工作区元数据 workspace.json 解析失败，已按无已登记工作区继续导出')
    return { workspaces: [], pinnedSessionIds: [], archivedSessionIds: [] }
  }
  if (!storage || typeof storage !== 'object') {
    return { workspaces: [], pinnedSessionIds: [], archivedSessionIds: [] }
  }
  const extracted = extractWorkspacesFromStorage(storage)
  const workspaces = extracted.map((ws) => ({
    path: ws.path,
    extraPaths: ws.extraPaths,
    defaultEnvironmentId: ws.defaultEnvironmentId,
    sessionIds: ws.sessionIds,
    title: ws.title,
  }))
  const global = storage.global ?? {}
  return {
    workspaces,
    pinnedSessionIds: Array.isArray(global.pinnedSessionIds) ? global.pinnedSessionIds : [],
    archivedSessionIds: Array.isArray(global.archivedSessionIds) ? global.archivedSessionIds : [],
  }
}

/**
 * @param {{ home: string, out: string, sessions?: string }} options
 */
async function cmdExport(options) {
  if (!options.home) fail('缺少 --home')
  if (!options.out) fail('缺少 --out')
  const excludedDirs = typeof options.exclude === 'string'
    ? options.exclude.split(',').map((item) => item.trim()).filter(Boolean)
    : []
  const scanOptions = {}
  const full = options.full === true && options['no-full'] !== true
  const includeExtraDirs = options['no-extra-dirs'] !== true
  if (full) scanOptions.full = true
  if (excludedDirs.length > 0) scanOptions.excludedDirs = excludedDirs
  const preflight = options['no-preflight'] !== true
  const strict = options.strict === true
  const machineName = options['no-machine-name'] === true ? undefined : hostname()
  if (Array.isArray(options.workspace) && options.workspace.length > 0) {
    const { exportWorkspacesOnly } = await import('../host/commands.js')
    const result = await exportWorkspacesOnly(
      { platform: process.platform, dshVersion: 'cli' },
      options.out,
      options.workspace,
      {
        strict,
        machineName,
        full,
        includeExtraDirs,
        excludedDirs,
        compress: options['no-compress'] !== true,
        preflight,
      },
    )
    if (result.kind !== 'success') fail(result.text)
    console.log(result.text)
    return
  }
  const sessions = await listSessions(options.home)
  const wanted = new Set(
    typeof options.sessions === 'string'
      ? options.sessions.split(',').map((id) => id.trim()).filter(Boolean)
      : [],
  )
  // 显式排除已被 SQLite 接管的会话：即便磁盘残留迁移前的旧 JSONL 文件，
  // 导出它也会得到过期残影，目标端 SQLite 记录还会遮蔽同 id 导入。
  const sqliteIds = await scanSqliteRoutedSessionIds(join(options.home, 'sessions'))
  const selectedSqliteIds = [...sqliteIds].filter(
    (id) => wanted.size === 0 || wanted.has(id),
  )
  const picked = sessions.filter(
    (session) =>
      (wanted.size === 0 || wanted.has(session.id)) && !sqliteIds.has(session.id),
  )
  const sqliteMessage = (count) =>
    `检测到 ${count} 个 SQLite 存储会话（sessions/.segments）；当前版本仅支持导出默认 JSONL 存储的对话`
  if (picked.length === 0) {
    if (selectedSqliteIds.length > 0) fail(sqliteMessage(selectedSqliteIds.length))
    fail('没有可导出的对话')
  }
  if (selectedSqliteIds.length > 0 && strict) {
    fail(sqliteMessage(selectedSqliteIds.length))
  }
  const sqliteNote =
    selectedSqliteIds.length > 0
      ? `（已跳过 ${selectedSqliteIds.length} 个 SQLite 存储会话）`
      : ''
  const includeFiles = options['include-files'] === true || options.files === true
  const includeAttachments = options['no-attachments'] !== true
  const org = await readCliWorkspaces(options.home)
  let exported
  try {
    exported = await collectExportClosure({
      platform: process.platform,
      targetPlatform: process.platform,
      dshVersion: 'cli',
      machineName,
      dshHome: options.home,
      // 保留完整会话表供谱系 BFS 解析；SQLite 路由会话清除 locationPath，由闭包按非 JSONL 跳过。
      sessions: sessions.map((session) =>
        sqliteIds.has(session.id) ? { ...session, locationPath: undefined } : session,
      ),
      wantedIds: [...wanted],
      workspaces: org.workspaces,
      pinnedSessionIds: org.pinnedSessionIds,
      archivedSessionIds: org.archivedSessionIds,
      includeFiles,
      includeExtraDirs,
      includeFork: options['no-fork'] !== true,
      includeAttachments,
      preflight,
      strict,
      scanOptions,
      debug: process.env.DSH_PACK_AND_GO_DEBUG === '1',
    })
  } catch (error) {
    if (error && error.exportClosure === true) fail(error.message)
    throw error
  }
  const written = await buildPackToFile({
    plan: exported.plan,
    sourcePaths: exported.sourcePaths,
    manifest: exported.manifest,
    outputPath: options.out,
    extraEntries: exported.extraEntries,
    compress: options['no-compress'] !== true,
  })
  const lines = [
    `已导出 ${exported.sessions.length} 个对话到 ${options.out}（${written.bytes} 字节）${sqliteNote}`,
  ]
  if (includeFiles) {
    lines.push(
      `含 ${exported.workspaces.length} 个工作区（${exported.plan.counts.files} 个文件）；预检 ${exported.preflightRiskCount} 项`,
    )
  } else if (preflight && exported.preflightRan) {
    lines.push(`预检 ${exported.preflightRiskCount} 项`)
  }
  if (exported.workspaces.length > 0) {
    lines.push(
      `工作区归组：${exported.workspaces.map((workspace) => `${workspace.title}（${workspace.fileCount} 个文件）`).join('、')}；未分组对话 ${exported.sessions.filter((session) => session.workspaceKey === undefined).length} 个`,
    )
  }
  if (exported.skippedWorkspaces.length > 0) {
    lines.push(`已跳过无法读取的工作区 ${exported.skippedWorkspaces.length} 个`)
  }
  if (!includeAttachments) lines.push('已关闭附件导出')
  else if (exported.attachments.length > 0) lines.push(`含 ${exported.attachments.length} 个附件`)
  if (exported.missingAttachments.length > 0) {
    lines.push(`已跳过缺失附件 ${exported.missingAttachments.length} 项`)
  }
  if (exported.nonJsonlSkipped.length > 0) {
    lines.push(`已跳过 ${exported.nonJsonlSkipped.length} 个非 JSONL 存储会话`)
  }
  console.log(lines.join('\n'))
}

/**
 * 计算工作区路径的规范比较键（对齐宿主 realpathNormalize）。
 * - 先用 realpath 归一真实路径与符号链接，目录不存在时回落 resolve；
 * - 统一斜杠并去尾斜杠；
 * - 仅 Windows 按小写折叠；POSIX（Linux/macOS）尊重 realpath 返回的真实大小写。
 * @param {unknown} rawPath
 * @param {string} [platform]
 * @returns {Promise<string | null>}
 */
async function canonicalWorkspaceKey(rawPath, platform = process.platform) {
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

/**
 * 更新 `workspace.json`（写前备份）。
 * @param {string} home
 * @param {object} manifest
 * @param {{ byKey: Record<string, string> }} pathMap
 * @param {Array<{ id: string, targetId: string }>} writtenSessions
 * @returns {Promise<boolean>}
 */
async function updateWorkspaceRegistry(
  home,
  manifest,
  targets,
  writtenSessions,
  environmentIdByWorkspaceKey,
) {
  const file = join(home, 'storages', 'workspace.json')
  let data
  try {
    data = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return false
  }
  if (!data || typeof data !== 'object' || !data.tables || !data.tables.workspaces) {
    return false
  }

  await copyFile(file, `${file}.bak-${Date.now()}`)
  const normalizedTargets = Array.isArray(targets)
    ? targets.map((target) => ({
        workspaceKey: target.workspaceKey,
        path: target.path,
        extraPaths: Array.isArray(target.extraPaths) ? target.extraPaths : [],
      }))
    : (manifest.workspaces ?? []).map((workspace) => ({
        workspaceKey: workspace.key,
        path: targets.byKey[workspace.key],
        extraPaths: [],
      }))
  // 一次性原子写入：工作区成员 + 多目录 environments + global 置顶/归档互斥合并（G-3 / I-36 / ADR-0027）。
  await writeWorkspaceStorageAtomic(home, async (current) => {
    await mergeImportedWorkspacesIntoStorage(current, {
      manifest,
      targets: normalizedTargets,
      written: writtenSessions,
      platform: process.platform,
      environmentIdByWorkspaceKey,
    })
    applyOrganizationStateToStorage(current, writtenSessions)
    return current
  })
  return true
}

/**
 * @param {{ home: string, pack: string, target?: string }} options
 */
async function cmdImport(options) {
  if (!options.home) fail('缺少 --home')
  if (!options.pack) fail('缺少 --pack')
  if (!options.target) fail('缺少 --target（导入必须指定目标目录）')

  const buffer = await readFile(options.pack)
  // 只读中央目录拿条目元数据，manifest 按需解压（NFR-6.5）。
  const metas = listZip(buffer)
  if (!metas.some((meta) => meta.name === 'manifest.json')) fail('迁移包缺少 manifest.json')
  const manifest = parseManifest(readZipEntry(buffer, 'manifest.json').data.toString('utf8'))

  const sessionRoot = join(options.home, 'sessions')
  const existingCwdById = await scanExistingSessionIds(sessionRoot)
  const nonJsonlSessionIds = await scanSqliteRoutedSessionIds(sessionRoot)
  let existingStorage
  try {
    existingStorage = await readWorkspaceStorage(options.home)
  } catch {
    existingStorage = undefined
  }
  const resolvedTarget = resolve(options.target)
  const existingRegisteredKeys = extractWorkspacesFromStorage(existingStorage).map((ws) => ws.path)
  const prePlan = planImportTargets({
    manifest,
    targetRoot: resolvedTarget,
    platform: process.platform,
    registeredPathKeys: existingRegisteredKeys,
    exists: (candidate) => existsSync(candidate),
  })
  const environmentIdByWorkspaceKey = await allocateWorkspaceEnvironmentIds(
    existingStorage,
    manifest,
    prePlan.targets,
    process.platform,
  )
  // 与 host 共用同一导入流水线（ADR-0019）：四步判据 → 预检 → 原子写盘。
  const applied = await applyImport({
    buffer,
    sessionRoot,
    targetRoot: options.target,
    platform: process.platform,
    existingSessionIds: [...existingCwdById.keys()],
    nonJsonlSessionIds,
    existingCwdById,
    environmentIdByWorkspaceKey,
    policy: { session: options.overwrite === true ? 'overwrite' : 'skip' },
    backupRoot: join(options.home, 'dsh-pack-and-go-backup'),
  })
  const sessions = { written: applied.written, skipped: applied.skipped }
  const files = applied.workspaces
  const pathMap = { byKey: {} }
  for (const target of applied.targets) pathMap.byKey[target.workspaceKey] = target.path
  // 附件只恢复「实际写入会话」引用的部分（决策 7）；只解压被引用的条目。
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
          attachmentsRoot: join(options.home, 'attachments', 'v1'),
        })
      : { restored: 0, warnings: [] }
  // 只还原有会话写入的工作区文件（决策 9）。
  const writtenByKey = new Map()
  for (const written of sessions.written) {
    const source = manifest.sessions.find((item) => item.id === written.id)
    const key = source?.workspaceKey
    if (typeof key === 'string') {
      writtenByKey.set(key, (writtenByKey.get(key) ?? 0) + 1)
    }
  }
  // 决策 9（E 版）：全部工作区文件都还原（空工作区也保留）。
  const updated = await updateWorkspaceRegistry(
    options.home,
    manifest,
    applied.targets,
    sessions.written,
    environmentIdByWorkspaceKey,
  )

  const migrated = sessions.written.filter(
    (written) => typeof written.migrateFrom === 'string',
  )
  console.log(
    `已导入 ${sessions.written.length} 个对话、跳过 ${sessions.skipped.length} 个已存在${
      migrated.length > 0 ? `（其中 ${migrated.length} 个迁移覆盖）` : ''
    }、${files.written.length} 个工作区文件${
      files.modes.applied > 0 || files.modes.dirsApplied > 0
        ? `（恢复权限 ${files.modes.applied} 个文件${files.modes.dirsApplied > 0 ? ` / ${files.modes.dirsApplied} 个目录` : ''}）`
        : ''
    }、${attachments.restored} 个附件；workspace.json ${
      updated ? '已更新' : '未更新（不存在或不兼容）'
    }。重启 DSH 后可见。${
      Array.isArray(files.warnings) && files.warnings.length > 0
        ? `\n${files.warnings.join('\n')}`
        : ''
    }${
      migrated.length > 0
        ? `\n迁移覆盖：\n${migrated.map((item) => `${item.migrateFrom} → ${item.cwd}`).join('\n')}`
        : ''
    }`,
  )
}

/**
 * 修复已导入会话中失效的绝对路径（ADR-0017 补充）。
 * @param {{ home?: string, session?: string, dryRun?: boolean }} options
 */
async function cmdRepair(options) {
  if (!options.home) fail('缺少 --home')
  const sessionsRoot = join(options.home, 'sessions')
  const projects = await readdir(sessionsRoot, { withFileTypes: true }).catch(() => [])
  const wanted = typeof options.session === 'string' ? options.session.trim() : ''
  const sqliteIds = await scanSqliteRoutedSessionIds(sessionsRoot)
  let scanned = 0
  let changedSessions = 0
  let repaired = 0
  let failed = 0
  let skippedSqlite = 0

  for (const project of projects.filter((entry) => entry.isDirectory())) {
    const projectDir = join(sessionsRoot, project.name)
    const dirs = await readdir(projectDir, { withFileTypes: true }).catch(() => [])
    for (const dir of dirs.filter((entry) => entry.isDirectory() && !entry.name.includes('~deleting-'))) {
      const sessionDir = join(projectDir, dir.name)
      const files = await readdir(sessionDir).catch(() => [])
      const log = files.find((name) => /^session\.v\d+\.jsonl\.zstd$/.test(name))
      if (!log) continue
      const file = join(sessionDir, log)
      let buffer
      try {
        buffer = await readFile(file)
      } catch {
        failed += 1
        continue
      }
      let header
      try {
        header = readSessionHeaderFromBuffer(buffer)
      } catch {
        failed += 1
        continue
      }
      const id = typeof header.id === 'string' ? header.id : dir.name
      if (wanted && !dir.name.includes(wanted) && id !== wanted) continue
      if (sqliteIds.has(id)) {
        skippedSqlite += 1
        continue
      }
      scanned += 1
      const cwd = typeof header.cwd === 'string' ? header.cwd : ''
      if (cwd.length === 0) continue
      const exists = (relative) => existsSync(join(cwd, relative))
      let result
      try {
        result = repairSessionFileReferences(buffer, { sessionCwd: cwd, exists })
      } catch {
        failed += 1
        continue
      }
      const rewritten = result.rewritten
      if (rewritten === 0) continue
      changedSessions += 1
      repaired += rewritten
      if (options['dry-run'] === true) {
        console.log(`[dry-run] ${id}: 将改写 ${result.rewritten} 处（${file}）`)
        continue
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const backup = `${file}.bak-${stamp}`
      await copyFile(file, backup)
      await writeFile(file, result.buffer)
      console.log(`修复 ${id}: 改写 ${result.rewritten} 处，备份 ${backup}`)
    }
  }
  console.log(
    `完成：扫描 ${scanned} 个会话，修复 ${changedSessions} 个（${repaired} 处）${
      failed > 0 ? `，失败 ${failed} 个` : ''
    }${skippedSqlite > 0 ? `，跳过 ${skippedSqlite} 个 SQLite 存储会话（sessions/.segments）` : ''}。`,
  )
}

async function main() {
  let parsed
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        home: { type: 'string' },
        out: { type: 'string' },
        pack: { type: 'string' },
        target: { type: 'string' },
        sessions: { type: 'string' },
        session: { type: 'string' },
        'dry-run': { type: 'boolean' },
        strict: { type: 'boolean' },
        'no-machine-name': { type: 'boolean' },
        'include-files': { type: 'boolean' },
        files: { type: 'boolean' },
        attachments: { type: 'boolean' },
        'no-attachments': { type: 'boolean' },
        'no-fork': { type: 'boolean' },
        full: { type: 'boolean' },
        'no-full': { type: 'boolean' },
        'extra-dirs': { type: 'boolean' },
        'no-extra-dirs': { type: 'boolean' },
        exclude: { type: 'string' },
        'no-compress': { type: 'boolean' },
        'no-preflight': { type: 'boolean' },
        workspace: { type: 'string', multiple: true },
        overwrite: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }

  const command = parsed.positionals[0]
  if (!command || parsed.values.help) {
    console.log(USAGE)
    return
  }
  if (command === 'export') return cmdExport(parsed.values)
  if (command === 'import') return cmdImport(parsed.values)
  if (command === 'repair') return cmdRepair(parsed.values)
  fail(`未知命令：${command}`)
}

main().catch((error) => {
  console.error(`错误：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
