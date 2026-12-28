/**
 * 工作区文件恢复（T2.9）。
 *
 * 包内布局：`workspaces/<key>/files/<相对路径>`。
 * 目标布局：`pathMap.byKey[key]` + 相对路径。
 *
 * ADR-0020 路径安全闭环：
 * - Windows 目标逐段净化（非法字符 / 保留名 / 段尾空格点），单段超 255 字节截断；
 * - 大小写不敏感目标（win32 / darwin）同目录同名文件追加 ` (n)`，不再互相覆盖；
 * - Windows 全路径超 240 字符的条目跳过并记录（不静默）。
 */

import { chmod, copyFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { ERROR_CODES, MoverError } from './errors.js'
import { timestampOf } from './apply-import.js'
import { createProgressEvent } from './progress.js'
import { sanitizeWindowsName } from './preflight.js'

/** 单段文件名上限（ext4 / NTFS 均为 255 字节）。 */
const MAX_SEGMENT_BYTES = 255
/** Windows 目标整条路径上限（ADR-0020 §3：给 260 的 Win32 限制留余量）。 */
const MAX_WIN32_PATH_LENGTH = 240
/** 大小写不敏感的文件系统平台（ADR-0020 §2）。 */
const CASE_INSENSITIVE_PLATFORMS = new Set(['win32', 'darwin'])
/** Shebang 判定窗口（至多读取前 128 字节，纯内存 O(1)）。 */
const SHEBANG_WINDOW = 128
/** 视为空白的字节（空格 / 制表符 / 回车 / 垂直制表 / 换页）。 */
const SHEBANG_WHITESPACE = new Set([0x20, 0x09, 0x0d, 0x0b, 0x0c])

/**
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 * @returns {MoverError}
 */
function workspaceError(message, details = {}) {
  return new MoverError(ERROR_CODES.PACK_INVALID, message, details)
}

/**
 * 纯内存 O(1) 判定一段脚本内容是否带可识别的 Shebang（DESIGN §7.2）。
 *
 * 规则：
 * - 前两个字节必须精确为 `#!`（0x23 0x21）——前导空白或 UTF-8 BOM 均不命中；
 * - 首行（至多前 128 字节，取首个 `\n` 与窗口边界先到者）内不得含 NUL（0x00）；
 * - `#!` 后可跳过空格/制表符，随后必须是 `/`（0x2f），且 `/` 之后至少还有 1 个非空白字节。
 *
 * @param {Uint8Array} buffer
 * @returns {boolean}
 */
export function hasValidShebang(buffer) {
  if (!(buffer instanceof Uint8Array) || buffer.length < 4) return false
  if (buffer[0] !== 0x23 || buffer[1] !== 0x21) return false
  const windowEnd = Math.min(buffer.length, SHEBANG_WINDOW)
  let lineEnd = windowEnd
  for (let index = 0; index < windowEnd; index += 1) {
    if (buffer[index] === 0x0a) {
      lineEnd = index
      break
    }
  }
  for (let index = 0; index < lineEnd; index += 1) {
    if (buffer[index] === 0x00) return false
  }
  let index = 2
  while (index < lineEnd && (buffer[index] === 0x20 || buffer[index] === 0x09)) index += 1
  if (index >= lineEnd || buffer[index] !== 0x2f) return false
  index += 1
  let end = lineEnd
  while (end > index && buffer[end - 1] === 0x0d) end -= 1
  for (let cursor = index; cursor < end; cursor += 1) {
    if (!SHEBANG_WHITESPACE.has(buffer[cursor])) return true
  }
  return false
}

/**
 * 按 UTF-8 字节数截断，且不切断多字节字符（ADR-0020 §1）。
 * @param {string} text
 * @param {number} maxBytes
 * @returns {string}
 */
function truncateUtf8(text, maxBytes) {
  const buffer = Buffer.from(text, 'utf8')
  if (buffer.length <= maxBytes) return text
  let end = maxBytes
  // 回退到「最后一个字符首字节」之后的位置（丢弃被切断的续字节）。
  while (end > 0 && (buffer[end - 1] & 0xc0) === 0x80) end -= 1
  if (end > 0) {
    const lead = buffer[end - 1]
    const needed = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
    const sequenceEnd = end - 1 + needed
    // 首字节声明的完整序列放得下就保留整段，放不下就丢掉这个字符。
    end = sequenceEnd <= maxBytes ? sequenceEnd : end - 1
  }
  return buffer.subarray(0, end).toString('utf8')
}

/**
 * 逐段净化包内相对路径（ADR-0020 §1）。
 *
 * - win32：非法字符换成 `_`、去掉段尾空格/点、保留名（CON/PRN/NUL/COM1…）加 `_` 前缀；
 * - 任意平台：单段超过 255 字节截断（保留完整 UTF-8 序列）；
 * - 空段、`.`、`..` 丢弃（包内路径越界由 zip 校验兜底）。
 *
 * @param {string} relative
 * @param {'win32'|'darwin'|'linux'} platform
 * @returns {{ path: string, conversions: Array<{ from: string, to: string, kind: string }> }}
 */
export function sanitizeRelativePath(relative, platform) {
  const segments = String(relative ?? '')
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
  const sanitized = []
  const conversions = []
  for (const segment of segments) {
    let next = platform === 'win32' ? sanitizeWindowsName(segment) : segment
    if (Buffer.byteLength(next, 'utf8') > MAX_SEGMENT_BYTES) {
      next = truncateUtf8(next, MAX_SEGMENT_BYTES)
    }
    if (next !== segment) conversions.push({ from: segment, to: next, kind: 'renamed' })
    sanitized.push(next)
  }
  return { path: sanitized.join('/'), conversions }
}

/**
 * 在扩展名前插入大小写冲突序号（`report.txt` → `report (1).txt`）。
 * 无扩展名或点开头的隐藏文件直接在末尾追加。
 * @param {string} name
 * @param {number} attempt
 * @returns {string}
 */
function withCollisionSuffix(name, attempt) {
  const dot = name.lastIndexOf('.')
  const suffix = ` (${attempt})`
  if (dot > 0) return `${name.slice(0, dot)}${suffix}${name.slice(dot)}`
  return `${name}${suffix}`
}

/**
 * 每个导入工作区一份的大小写冲突注册表（ADR-0020 §2）。
 * 目录键取小写，保证 `Sub/` 与 `sub/` 视为同一层。
 * @param {'win32'|'darwin'|'linux'} platform
 * @returns {{ unique: (relative: string) => { path: string, conflict: boolean } }}
 */
function createNameRegistry(platform) {
  const caseInsensitive = CASE_INSENSITIVE_PLATFORMS.has(platform)
  /** @type {Map<string, Set<string>>} 目录（小写）→ 已占用的小写文件名 */
  const directories = new Map()
  return {
    unique(relative) {
      if (!caseInsensitive) return { path: relative, conflict: false }
      const segments = relative.split('/')
      const name = segments.pop() ?? ''
      const dirKey = segments.join('/').toLowerCase()
      let used = directories.get(dirKey)
      if (!used) {
        used = new Set()
        directories.set(dirKey, used)
      }
      let candidate = name
      let attempt = 1
      while (used.has(candidate.toLowerCase())) {
        candidate = withCollisionSuffix(name, attempt)
        attempt += 1
      }
      used.add(candidate.toLowerCase())
      return { path: [...segments, candidate].join('/'), conflict: candidate !== name }
    },
  }
}

/**
 * 从包内条目恢复工作区文件。
 * @param {{
 *   entries: Array<{ packPath: string, data: Buffer, mode?: number }>,
 *   pathMap: { byKey: Record<string, string> },
 *   targetPlatform: 'win32'|'darwin'|'linux',
 *   sourcePlatform?: 'win32'|'darwin'|'linux',
 *   backupRoot?: string,
 *   backupStamp?: string,
 *   now?: Date,
 *   fsOps?: { chmod?: (path: string, mode: number) => Promise<unknown> }
 * }} input
 * @returns {Promise<{
 *   written: Array<{ key: string, path: string }>,
 *   overwritten: Array<{ key: string, path: string }>,
 *   backups: Array<{ key: string, path: string, backupPath: string }>,
 *   dirs: Array<{ key: string, path: string }>,
 *   conversions: Array<{ key: string, from: string, to: string, kind: string, mode?: string }>,
 *   modes: {
 *     applied: number,
 *     failed: number,
 *     dirsApplied: number,
 *     dirsFailed: number,
 *     inferredExec: number,
 *     ignoredOnWin32: number,
 *     strippedSpecialBits: number
 *   },
 *   warnings: string[]
 * }>}
 */
export async function restoreWorkspaceFiles(input) {
  const { entries, pathMap, targetPlatform, sourcePlatform } = input
  // 允许测试注入定向失败/监视；生产默认使用真实 fs chmod。
  const chmodOp = input.fsOps?.chmod ?? chmod
  const onProgress = typeof input.onProgress === 'function' ? input.onProgress : undefined
  const signal = input.signal
  const taskId =
    typeof input.taskId === 'string' && input.taskId.length > 0 ? input.taskId : 'adhoc'
  const totalFiles = entries.filter((entry) => !String(entry.packPath ?? '').endsWith('/')).length
  let doneFiles = 0
  const ensureActive = () => {
    if (signal && signal.aborted) {
      throw new MoverError(ERROR_CODES.TASK_CANCELLED, '操作已取消', { reason: 'cancelled' })
    }
  }
  const emitProgress = (frame) => {
    if (!onProgress) return
    try {
      onProgress(createProgressEvent({ taskId, stage: 'restore-workspaces', ...frame }))
    } catch {
      // 进度帧失败不影响恢复
    }
  }
  if (!Array.isArray(entries)) throw workspaceError('entries 必须是数组')
  if (pathMap === null || typeof pathMap !== 'object' || typeof pathMap.byKey !== 'object') {
    throw workspaceError('缺少路径映射 pathMap')
  }
  const backupRoot = typeof input.backupRoot === 'string' ? input.backupRoot : undefined
  const backupStamp = backupRoot
    ? (input.backupStamp ?? timestampOf(input.now instanceof Date ? input.now : new Date()))
    : undefined

  const byBucket = new Map()
  const rootMeta = new Map()
  for (const entry of entries) {
    const mainMatch = /^workspaces\/([^/]+)\/files\/?(.*)$/.exec(entry.packPath)
    const extraMatch = mainMatch
      ? null
      : /^workspaces\/([^/]+)\/extra\/(\d+)\/files\/?(.*)$/.exec(entry.packPath)
    if (!mainMatch && !extraMatch) continue
    const key = mainMatch ? mainMatch[1] : extraMatch[1]
    const extraIndex = extraMatch ? Number(extraMatch[2]) : null
    const relative = mainMatch ? mainMatch[2] : extraMatch[3]
    const rootKey = extraMatch
      ? `workspaces/${key}/extra/${extraIndex}/files`
      : `workspaces/${key}/files`
    if (!byBucket.has(rootKey)) {
      byBucket.set(rootKey, [])
      rootMeta.set(rootKey, { key, extraIndex })
    }
    byBucket.get(rootKey).push({
      relative,
      isDir: entry.packPath.endsWith('/') || relative.length === 0,
      data: entry.data,
      // 权限位随条目带入，否则下面的 exec 位 chmod 分支永远不执行（P-05a）。
      mode: entry.mode,
    })
  }

  const written = []
  const overwritten = []
  const backups = []
  const dirs = []
  const dirModes = []
  const conversions = []
  const modes = {
    applied: 0,
    failed: 0,
    dirsApplied: 0,
    dirsFailed: 0,
    inferredExec: 0,
    ignoredOnWin32: 0,
    strippedSpecialBits: 0,
  }
  const warnings = []
  // 源平台分类（DESIGN §7.3）：仅 linux/darwin 视为 POSIX 源；win32 与未知源同属
  // 「win32 / 未知源」一列（mode 不是 POSIX 权限事实）。
  const isPosixSource = sourcePlatform === 'linux' || sourcePlatform === 'darwin'
  const isPosixTarget = targetPlatform !== 'win32'
  /** 写前解锁过的已存在目录：绝对路径 → { key, relative, origMode }（P-15）。 */
  const unlockedExistingDirs = new Map()

  /**
   * POSIX 目标写前解锁：自 targetRoot（含）向下到 dirRelative（含）的已存在目录，
   * 缺 owner rwx 时临时补 0o700 并记下原低 9 位，供第二阶段深→浅恢复（P-15）。
   * win32 目标不做任何 POSIX chmod。
   * @param {string} targetRoot
   * @param {string} key
   * @param {string} dirRelative 相对 targetRoot 的 POSIX 风格目录路径（'' 表示根）
   */
  async function unlockExistingDirs(targetRoot, key, dirRelative) {
    if (!isPosixTarget) return
    const segments = dirRelative.length === 0 ? [] : dirRelative.split('/')
    let relative = ''
    for (let index = -1; index < segments.length; index += 1) {
      if (index >= 0) relative = relative.length === 0 ? segments[index] : `${relative}/${segments[index]}`
      const dirPath = relative.length === 0 ? targetRoot : join(targetRoot, relative)
      if (unlockedExistingDirs.has(dirPath)) continue
      let dirStat
      try {
        dirStat = await stat(dirPath)
      } catch {
        continue
      }
      if (!dirStat.isDirectory()) continue
      if ((dirStat.mode & 0o700) === 0o700) continue
      const origMode = dirStat.mode & 0o777
      unlockedExistingDirs.set(dirPath, {
        key,
        relative: relative.length === 0 ? '.' : relative,
        origMode,
      })
      await chmodOp(dirPath, origMode | 0o700)
    }
  }

  /**
   * 统计 win32 目标上被忽略的 POSIX 权限条目（聚合计数，不逐文件告警）。
   * @param {number} mode
   * @param {boolean} isDir
   */
  function countIgnoredOnWin32(mode, isDir) {
    if (targetPlatform !== 'win32' || sourcePlatform === 'win32') return
    const lowMode = mode & 0o777
    const hasSpecial = (mode & 0o7000) !== 0
    // 目录的默认 mode（0755/0775）本就带 x 位，不能拿 exec 位当「非默认」；
    // 文件才以 (mode & 0o111) !== 0 判定带 exec 位（P-05b）。
    const nonDefault = isDir
      ? lowMode !== 0o755 && lowMode !== 0o775
      : lowMode !== 0o644 && lowMode !== 0o666
    const hasExec = !isDir && (mode & 0o111) !== 0
    if (hasExec || hasSpecial || nonDefault) modes.ignoredOnWin32 += 1
  }

  for (const [rootKey, files] of byBucket) {
    const { key, extraIndex } = rootMeta.get(rootKey)
    const fromByRoot =
      pathMap.byRoot instanceof Map
        ? pathMap.byRoot.get(rootKey)?.targetPath
        : pathMap.byRoot && typeof pathMap.byRoot === 'object'
          ? pathMap.byRoot[rootKey]?.targetPath ?? pathMap.byRoot[rootKey]
          : undefined
    const targetRoot =
      typeof fromByRoot === 'string' && fromByRoot.length > 0
        ? fromByRoot
        : extraIndex === null
          ? pathMap.byKey[key]
          : undefined
    if (typeof targetRoot !== 'string' || targetRoot.length === 0) {
      throw workspaceError(
        extraIndex === null
          ? `工作区 ${key} 缺少目标路径映射`
          : `工作区 ${key} 的附加目录 #${extraIndex} 缺少目标路径映射`,
        { key, ...(extraIndex !== null ? { extraIndex } : {}) },
      )
    }
    const backupKey = extraIndex === null ? key : `${key}/extra/${extraIndex}`
    // 即使没有文件条目，也要让目标目录存在（否则 workspaceRegistry.create 的 realpath 会失败）
    await mkdir(targetRoot, { recursive: true })

    const nameRegistry = createNameRegistry(targetPlatform)

    for (const file of files) {
      ensureActive()
      // ADR-0020 §1：目录与文件的每一段都净化（目录名也可能是非法名或保留名）。
      const sanitized = sanitizeRelativePath(file.relative, targetPlatform)
      let relative = sanitized.path
      if (sanitized.conversions.length > 0) {
        conversions.push({ key, from: file.relative, to: relative, kind: 'renamed' })
      }

      if (file.isDir) {
        if (typeof file.mode === 'number') countIgnoredOnWin32(file.mode, true)
        if (relative.length === 0) continue
        const target = join(targetRoot, relative)
        await unlockExistingDirs(targetRoot, key, relative)
        await mkdir(target, { recursive: true })
        dirs.push({ key, path: target })
        // ADR-0016 B2：目录权限两阶段恢复——先以可写创建，写完全部文件后再统一 chmod。
        dirModes.push({ key, relative, path: target, mode: file.mode })
        continue
      }

      // ADR-0020 §2：大小写不敏感目标上同名文件会互相覆盖，冲突方追加 ` (n)`。
      const unique = nameRegistry.unique(relative)
      if (unique.conflict) {
        conversions.push({ key, from: relative, to: unique.path, kind: 'case-collision' })
        relative = unique.path
      }

      const target = join(targetRoot, relative)
      // ADR-0020 §3：Windows 全路径超长写入会失败，跳过并显式记录（不静默）。
      if (targetPlatform === 'win32' && target.length > MAX_WIN32_PATH_LENGTH) {
        conversions.push({ key, from: relative, to: relative, kind: 'path-too-long' })
        warnings.push(`路径过长已跳过：${relative}`)
        continue
      }
      // P-15：写入/创建子目录前先解锁已存在的收紧祖先目录（含 targetRoot）。
      const parentRelative = relative.includes('/')
        ? relative.slice(0, relative.lastIndexOf('/'))
        : ''
      await unlockExistingDirs(targetRoot, key, parentRelative)
      await mkdir(dirname(target), { recursive: true })
      let existed = false
      let existingStat
      try {
        existingStat = await stat(target)
        existed = true
      } catch {
        // 目标不存在
      }
      // ADR-0020 §4：覆盖用户已有文件前先复制到备份根；复制失败则拒绝覆盖（抛出，不静默）。
      if (existed && backupRoot !== undefined) {
        const backupPath = join(backupRoot, backupStamp, 'workspaces', backupKey, relative)
        await mkdir(dirname(backupPath), { recursive: true })
        await copyFile(target, backupPath)
        backups.push({ key, path: target, backupPath })
      }
      // P-14：备份完成后、写入前解锁已有只读文件。POSIX 临时 0o600（写后按矩阵恢复最终
      // mode）；win32 目标用 chmod 0o666 清 FILE_ATTRIBUTE_READONLY（不还原只读）。
      let readOnlyUnlockedPosix = false
      if (existed && (existingStat.mode & 0o200) === 0) {
        if (targetPlatform === 'win32') {
          await chmod(target, 0o666)
        } else {
          await chmodOp(target, 0o600)
          readOnlyUnlockedPosix = true
        }
      }
      await writeFile(target, file.data)
      // 权限矩阵（SPEC FR-9 / ADR-0016 B1 / ADR-0026 / DESIGN §7.3）：
      // POSIX 源 + POSIX 目标 → 按包内 mode & 0o777 恢复，自动剥离 setuid/setgid/sticky，
      //   绝不按 Shebang 推断（源 0644 的脚本保持 0644）；
      // win32/未知源 + POSIX 目标 → 带 exec 位强制 0o755；无 exec 位但 `#!` 合法 → 0o755
      //   并计 inferredExec；普通文件不 chmod（保持目标默认 0o666 & ~umask）；
      // Windows 目标 → 一律忽略 chmod，仅聚合计数 ignoredOnWin32 并输出一行汇总。
      const fileMode = typeof file.mode === 'number' ? file.mode : undefined
      if (targetPlatform === 'win32') {
        if (fileMode !== undefined) countIgnoredOnWin32(fileMode, false)
      } else if (isPosixSource) {
        if (fileMode !== undefined && (fileMode & 0o7777) !== 0) {
          const targetMode = fileMode & 0o777
          try {
            await chmodOp(target, targetMode)
            modes.applied += 1
            if ((fileMode & 0o7000) !== 0) {
              modes.strippedSpecialBits += 1
              conversions.push({
                key,
                from: file.relative,
                to: relative,
                mode: targetMode.toString(8).padStart(4, '0'),
                kind: 'stripped-special-bits',
              })
            }
          } catch {
            // 权限恢复失败不阻断导入，但要让调用方看到（ADR-0016 B1 约束 6）。
            modes.failed += 1
            warnings.push(`权限位恢复失败：${relative}`)
          }
        }
      } else if (fileMode !== undefined && (fileMode & 0o111) !== 0) {
        // 源携带 exec 位：强制归一化 0o755（绝不透传 libuv 合成的 0o777）。
        try {
          await chmodOp(target, 0o755)
          modes.applied += 1
          if ((fileMode & 0o7000) !== 0) {
            modes.strippedSpecialBits += 1
            conversions.push({
              key,
              from: file.relative,
              to: relative,
              mode: '0755',
              kind: 'stripped-special-bits',
            })
          }
        } catch {
          modes.failed += 1
          warnings.push(`权限位恢复失败：${relative}`)
        }
      } else if (hasValidShebang(file.data)) {
        // 源无 exec 位但首行是合法 Shebang 文本脚本：推断可执行并追溯。
        try {
          await chmodOp(target, 0o755)
          modes.applied += 1
          modes.inferredExec += 1
          conversions.push({
            key,
            from: file.relative,
            to: relative,
            mode: '0755',
            kind: 'inferred-shebang-exec',
          })
        } catch {
          modes.failed += 1
          warnings.push(`权限位恢复失败：${relative}`)
        }
      } else if (readOnlyUnlockedPosix) {
        // 普通文件写前被临时解锁过（原只读），写后回到新文件的默认 mode（P-14）。
        try {
          await chmodOp(target, 0o666 & ~process.umask())
          modes.applied += 1
        } catch {
          modes.failed += 1
          warnings.push(`权限位恢复失败：${relative}`)
        }
      }
      written.push({ key, path: target })
      if (existed) overwritten.push({ key, path: target })
      doneFiles += 1
      emitProgress({ status: 'running', done: doneFiles, total: totalFiles })
    }
  }

  // 第二阶段：全量文件写完后统一恢复目录权限（ADR-0016 B2 / DESIGN §7.3）。
  // - 仅 POSIX 目标；按绝对路径去重后先深后浅恢复（避免父目录被收紧后无法进入）；
  // - POSIX 源：包内目录条目 mode & 0o777 优先（剥离 setuid/setgid/sticky），
  //   包内无目录条目但写前解锁过的已存在目录 → 恢复其原 st.mode & 0o777；
  // - win32/未知源：包内目录 mode 是 libuv 合成值（不是权限事实）→ 绝不用它 chmod；
  //   只恢复写前解锁过的已存在目录的 origMode；新建目录不做任何 chmod。
  if (isPosixTarget) {
    /** @type {Map<string, { relative: string, targetMode: number, sourceMode?: number }>} */
    const restores = new Map()
    if (isPosixSource) {
      for (const dir of dirModes) {
        if (typeof dir.mode !== 'number') continue
        restores.set(dir.path, {
          relative: dir.relative,
          targetMode: dir.mode & 0o777,
          sourceMode: dir.mode,
        })
      }
    }
    for (const [dirPath, info] of unlockedExistingDirs) {
      if (restores.has(dirPath)) continue
      restores.set(dirPath, { relative: info.relative, targetMode: info.origMode })
    }
    const ordered = [...restores.entries()].sort((a, b) => b[0].length - a[0].length)
    for (const [dirPath, info] of ordered) {
      if (info.sourceMode !== undefined && (info.sourceMode & 0o7000) !== 0) {
        modes.strippedSpecialBits += 1
      }
      try {
        await chmodOp(dirPath, info.targetMode)
        modes.dirsApplied += 1
      } catch {
        modes.dirsFailed += 1
        warnings.push(`目录权限恢复失败：${info.relative}`)
      }
    }
  }

  // P-05b：win32 目标忽略的 POSIX 权限只输出一行汇总，不逐文件刷屏。
  if (targetPlatform === 'win32' && modes.ignoredOnWin32 > 0) {
    warnings.push(`Windows 目标忽略 ${modes.ignoredOnWin32} 项 POSIX 权限（已记录）`)
  }

  emitProgress({
    status: 'running',
    done: totalFiles,
    total: totalFiles,
    message: '工作区恢复完成',
  })
  return { written, overwritten, backups, dirs, conversions, modes, warnings }
}
