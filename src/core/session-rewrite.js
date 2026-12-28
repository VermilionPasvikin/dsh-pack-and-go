/**
 * 会话日志改写：header cwd（ADR-0007 方案 A）、状态事件 cwd / 文件引用
 * （ADR-0017）与跨客户端统一的环境归一化（SPEC v2.1 G-1/G-4）。
 *
 * 唯一核心入口是 `rebindSessionBuffer`：一次 `scanFrames`、一趟事件行遍历，
 * 同时完成 header 补丁、cwd / host / 文件引用 / auto 权限归一化。任何未发生
 * 语义改写的事件行都保留原始字符串切片（VERBATIM 零漂移）；整份会话无需
 * 改写时直接返回原 Buffer 引用（零重压、零拷贝）。
 */

import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import zlib from 'node:zlib'

import { SESSION_FORMAT_VERSION } from './constants.js'
import { ERROR_CODES, MoverError } from './errors.js'
import { PLATFORMS } from './manifest.js'
import { scanFrames } from './zstd-frames.js'

/** 事件帧重压分块大小：与 DSH 会话写入器的 1 MB 分块一致。 */
const EVENT_FRAME_BYTES = 1024 * 1024

const PLATFORM_SEPARATOR = Object.freeze({ win32: '\\', darwin: '/', linux: '/' })

/**
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 * @returns {MoverError}
 */
function headerError(message, details = {}) {
  return new MoverError(ERROR_CODES.SESSION_HEADER_INVALID, message, details)
}

/**
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 * @returns {MoverError}
 */
function frameError(message, details = {}) {
  return new MoverError(ERROR_CODES.SESSION_FRAME_INVALID, message, details)
}

/**
 * @param {string} platform
 * @returns {string}
 */
function separatorFor(platform) {
  if (!PLATFORMS.includes(platform)) {
    throw headerError(`不支持的平台: ${String(platform)}`, { reason: 'invalid-platform', platform })
  }
  return PLATFORM_SEPARATOR[platform]
}

/**
 * 归一化 cwd：统一分隔符、去掉尾部多余分隔符，保留根路径。
 * @param {string} value
 * @param {string} platform
 * @returns {string}
 */
function normalizeCwd(value, platform) {
  if (typeof value !== 'string' || value.length === 0) return ''
  if (platform === 'win32') {
    let path = value.replace(/\//g, '\\')
    if (/^[A-Za-z]:\\$/.test(path)) return path
    path = path.replace(/\\+$/, '')
    return path.length === 0 ? '\\' : path
  }
  const path = value.replace(/\/+$/, '')
  return path.length === 0 ? '/' : path
}

/**
 * Windows 路径比较忽略大小写；POSIX 保持大小写敏感。
 * @param {string} value
 * @param {string} platform
 * @returns {string}
 */
function foldCwd(value, platform) {
  return platform === 'win32' ? value.toLowerCase() : value
}

/**
 * 把会话事件中的 cwd 映射到目标平台。
 *
 * - 等于源根或在源根之下：替换为 `toCwd` + 相对路径（分隔符转为目标平台）；
 * - 源根之外（例如用户中途切到别的目录）：回落到 `toCwd`，保证目标平台合法；
 * - 源根缺失：直接回落到 `toCwd`。
 *
 * @param {string} cwd 事件中的 cwd
 * @param {{
 *   fromCwd?: string,
 *   toCwd: string,
 *   sourcePlatform: string,
 *   targetPlatform: string
 * }} input
 * @returns {string}
 */
export function mapSessionCwd(cwd, input) {
  const { fromCwd, toCwd, sourcePlatform, targetPlatform } = input
  const sourceSeparator = separatorFor(sourcePlatform)
  const targetSeparator = separatorFor(targetPlatform)
  const target = normalizeCwd(toCwd, targetPlatform)
  if (target.length === 0) {
    throw headerError('toCwd 必须是非空字符串', { reason: 'invalid-cwd' })
  }

  const from = normalizeCwd(fromCwd ?? '', sourcePlatform)
  if (typeof cwd !== 'string' || cwd.length === 0 || from.length === 0) return target

  // 已经落在目标根下（重复执行/目标路径恰好相同）：保持不变，保证幂等。
  const alreadyTarget = normalizeCwd(cwd, targetPlatform)
  const foldedTarget = foldCwd(alreadyTarget, targetPlatform)
  const foldedRoot = foldCwd(target, targetPlatform)
  const targetPrefix = foldedRoot.endsWith(targetSeparator)
    ? foldedRoot
    : foldedRoot + targetSeparator
  if (foldedTarget === foldedRoot || foldedTarget.startsWith(targetPrefix)) return cwd

  const event = normalizeCwd(cwd, sourcePlatform)
  const foldedEvent = foldCwd(event, sourcePlatform)
  const foldedFrom = foldCwd(from, sourcePlatform)
  if (foldedEvent === foldedFrom) return target

  const prefix = foldedFrom.endsWith(sourceSeparator) ? foldedFrom : foldedFrom + sourceSeparator
  if (foldedEvent.startsWith(prefix)) {
    const rest = event.slice(from.length + (from.endsWith(sourceSeparator) ? 0 : 1))
    const restTarget =
      sourceSeparator === targetSeparator ? rest : rest.split(sourceSeparator).join(targetSeparator)
    if (restTarget.length === 0) return target
    return target.endsWith(targetSeparator)
      ? `${target}${restTarget}`
      : `${target}${targetSeparator}${restTarget}`
  }
  return target
}

/**
 * 解压并校验第 0 帧 header（不再触发额外扫描）。
 * @param {Buffer} buffer
 * @param {{ start: number, end: number, length: number, checksum: boolean }} first
 * @returns {Record<string, any>}
 */
function decodeFirstFrame(buffer, first) {
  let decoded
  try {
    decoded = zlib.zstdDecompressSync(buffer.subarray(first.start, first.end))
  } catch (error) {
    throw headerError('header 帧解压失败', {
      reason: 'decompress-failed',
      cause: error instanceof Error ? error.message : String(error),
    })
  }

  const text = decoded.toString('utf8')
  if (!text.endsWith('\n')) {
    throw headerError('header 帧不是换行结尾的单行记录', { reason: 'no-trailing-newline' })
  }

  let header
  try {
    header = JSON.parse(text.slice(0, -1))
  } catch (error) {
    throw headerError('header 不是合法 JSON', {
      reason: 'json-parse',
      cause: error instanceof Error ? error.message : String(error),
    })
  }

  if (header === null || typeof header !== 'object' || Array.isArray(header)) {
    throw headerError('header 必须是 JSON 对象', { reason: 'not-object' })
  }
  if (header.type !== 'session') {
    throw headerError(`首行不是会话 header（type=${String(header.type)}）`, {
      reason: 'not-session',
    })
  }
  return header
}

/**
 * 校验会话格式版本是否为当前版本。
 * @param {Record<string, any>} header
 */
function assertCurrentVersion(header) {
  if (header.version !== SESSION_FORMAT_VERSION) {
    throw new MoverError(
      ERROR_CODES.SESSION_VERSION_UNSUPPORTED,
      `会话格式版本 ${String(header.version)} 不是当前版本 ${SESSION_FORMAT_VERSION}；跨版本导入应走服务重建（ADR-0007 方案 C）`,
      { version: header.version, expected: SESSION_FORMAT_VERSION },
    )
  }
}

/**
 * 解析并校验首帧 header，返回帧列表与 header。
 * @param {Buffer} buffer
 * @returns {{ frames: ReadonlyArray<{ start: number, end: number, length: number, checksum: boolean }>, first: any, header: Record<string, any> }}
 */
function decodeSessionHeader(buffer) {
  const frames = scanFrames(buffer)
  if (frames.length === 0) {
    throw headerError('会话日志为空，缺少 header 帧', { reason: 'empty' })
  }
  return { frames, first: frames[0], header: decodeFirstFrame(buffer, frames[0]) }
}

/**
 * 校验 headerPatch 字段类型（保持 rewriteSessionHeader 的既有报错语义）。
 * @param {{ cwd?: any, id?: any, parentSession?: any }} patch
 */
function validateHeaderPatch(patch) {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw headerError('headerPatch 必须是对象', { reason: 'invalid-patch' })
  }
  if (patch.cwd !== undefined && (typeof patch.cwd !== 'string' || patch.cwd.length === 0)) {
    throw headerError('cwd 必须是非空字符串', { reason: 'invalid-cwd' })
  }
  if (patch.id !== undefined && (typeof patch.id !== 'string' || patch.id.length === 0)) {
    throw headerError('id 必须是非空字符串', { reason: 'invalid-id' })
  }
  if (
    patch.parentSession !== undefined &&
    (typeof patch.parentSession !== 'string' || patch.parentSession.length === 0)
  ) {
    throw headerError('parentSession 必须是非空字符串', { reason: 'invalid-parent' })
  }
}

/**
 * 把事件行按目标字节数、以完整行为边界切分并压缩为多帧。
 * @param {string[]} lines 事件行（不含换行符）
 * @param {boolean} trailingNewline 原文是否以换行结尾
 * @param {number} targetBytes 单帧目标字节数
 * @param {boolean} checksum
 * @returns {Buffer[]}
 */
function packEventFrames(lines, trailingNewline, targetBytes, checksum) {
  const options = checksum ? { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } } : undefined
  const chunks = []
  let current = ''
  let currentBytes = 0

  for (let i = 0; i < lines.length; i += 1) {
    const isLast = i === lines.length - 1
    const piece = `${lines[i]}${isLast && !trailingNewline ? '' : '\n'}`
    const size = Buffer.byteLength(piece, 'utf8')
    if (currentBytes > 0 && currentBytes + size > targetBytes) {
      chunks.push(current)
      current = ''
      currentBytes = 0
    }
    current += piece
    currentBytes += size
  }
  if (currentBytes > 0) chunks.push(current)

  return chunks.map((chunk) => zlib.zstdCompressSync(Buffer.from(chunk, 'utf8'), options))
}

/**
 * 压缩 header 帧。
 * @param {Record<string, any>} header
 * @param {boolean} checksum
 * @returns {Buffer}
 */
function packHeaderFrame(header, checksum) {
  const options = checksum ? { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } } : undefined
  return zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`, 'utf8'), options)
}

/**
 * 判断值是否为该平台的绝对路径。
 * @param {string} value
 * @param {string} platform
 * @returns {boolean}
 */
function isAbsolutePath(value, platform) {
  if (typeof value !== 'string' || value.length === 0) return false
  if (platform === 'win32') {
    return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]/.test(value)
  }
  return value.startsWith('/')
}

/**
 * 返回绝对路径相对 root 的 POSIX 相对路径；不在 root 下返回 undefined。
 * @param {string} value
 * @param {string} root
 * @param {string} platform
 * @returns {string|undefined}
 */
function relativeUnderRoot(value, root, platform) {
  const separator = separatorFor(platform)
  const normalizedRoot = normalizeCwd(root, platform)
  const normalizedValue = normalizeCwd(value, platform)
  if (normalizedRoot.length === 0) return undefined
  const foldedRoot = foldCwd(normalizedRoot, platform)
  const foldedValue = foldCwd(normalizedValue, platform)
  if (foldedValue === foldedRoot) return ''
  const prefix = foldedRoot.endsWith(separator) ? foldedRoot : foldedRoot + separator
  if (!foldedValue.startsWith(prefix)) return undefined
  const start = normalizedRoot.length + (normalizedRoot.endsWith(separator) ? 0 : 1)
  return normalizedValue.slice(start).split(separator).join('/')
}

/**
 * 判断事件类型是否为携带 `data.meta.cwd` 的工具事件（含 PTC 派发事件族）。
 * @param {unknown} type
 * @returns {boolean}
 */
function isToolCwdEvent(type) {
  return (
    type === 'tool/call' ||
    type === 'tool/result' ||
    type === 'tool/ptc-dispatch' ||
    String(type).startsWith('tool/ptc-dispatch/') ||
    String(type).startsWith('tool/ptc-dispatch:')
  )
}

/**
 * 单趟会话重绑定管道（SPEC v2.1 §5 / DESIGN.md §5）。
 *
 * @param {Buffer} buffer 完整会话日志（zstd 帧序列）
 * @param {{
 *   headerPatch?: { cwd?: string, id?: string, parentSession?: string },
 *   fromCwd?: string,
 *   toCwd?: string,
 *   sourcePlatform?: string,
 *   targetPlatform?: string,
 *   rewriteWorkingDirs?: boolean,
 *   rewriteFileRefs?: boolean,
 *   localizeEnv?: boolean,
 *   stripRemoteHost?: boolean,
 *   normalizeAutoPermissions?: boolean,
 *   chunkBytes?: number,
 *   scanFramesFn?: typeof scanFrames,
 *   repair?: { sessionCwd?: string, exists?: (relativePosix: string) => boolean }
 * }} [options]
 * @returns {{
 *   buffer: Buffer,
 *   headerChanged: boolean,
 *   cwdEventsRewritten: number,
 *   fileRefsRewritten: number,
 *   agentStateNormalized: number,
 *   totalRewritten: number
 * }}
 */
export function rebindSessionBuffer(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer)) {
    throw headerError('会话改写需要 Buffer 输入', { reason: 'not-buffer' })
  }
  if (typeof options !== 'object' || options === null) {
    throw headerError('options 必须是对象', { reason: 'invalid-options' })
  }
  const scanFramesFn = typeof options.scanFramesFn === 'function' ? options.scanFramesFn : scanFrames
  const chunkBytes = options.chunkBytes ?? EVENT_FRAME_BYTES
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0) {
    throw headerError('chunkBytes 必须是正整数', { reason: 'invalid-chunk-size' })
  }

  const repair =
    options.repair !== undefined && options.repair !== null && typeof options.repair === 'object'
      ? options.repair
      : undefined
  const repairCwd = repair !== undefined && typeof repair.sessionCwd === 'string' ? repair.sessionCwd : ''
  if (repair !== undefined && repairCwd.length === 0) {
    throw headerError('sessionCwd 必须是非空字符串', { reason: 'invalid-cwd' })
  }
  const repairExists = repair !== undefined && typeof repair.exists === 'function' ? repair.exists : undefined

  const rewriteWorkingDirs = options.rewriteWorkingDirs === true
  const rewriteFileRefs = options.rewriteFileRefs === true
  const localizeEnv = options.localizeEnv === true
  const stripRemoteHost =
    options.stripRemoteHost === undefined ? localizeEnv : options.stripRemoteHost === true
  const normalizeAutoPermissions =
    options.normalizeAutoPermissions === undefined
      ? localizeEnv || repair !== undefined
      : options.normalizeAutoPermissions === true
  const rewriteEnvironment =
    options.rewriteEnvironment === undefined
      ? localizeEnv && repair === undefined
      : options.rewriteEnvironment === true
  const extraPathMappings = Array.isArray(options.extraPathMappings)
    ? options.extraPathMappings.filter(
        (m) =>
          m &&
          typeof m.fromCwd === 'string' &&
          m.fromCwd.length > 0 &&
          typeof m.toCwd === 'string' &&
          m.toCwd.length > 0,
      )
    : []

  const usesCwdMapping = rewriteWorkingDirs || rewriteFileRefs
  if (usesCwdMapping) {
    if (typeof options.toCwd !== 'string' || options.toCwd.length === 0) {
      throw headerError('toCwd 必须是非空字符串', { reason: 'invalid-cwd' })
    }
    separatorFor(options.sourcePlatform)
    separatorFor(options.targetPlatform)
  }

  const headerPatch = options.headerPatch ?? {}
  validateHeaderPatch(headerPatch)

  const anyEventRule =
    rewriteWorkingDirs ||
    rewriteFileRefs ||
    stripRemoteHost ||
    normalizeAutoPermissions ||
    rewriteEnvironment ||
    repair !== undefined

  // 单次帧扫描：整次调用仅对输入 buffer 执行这一次 scanFrames。
  const frames = scanFramesFn(buffer)
  if (frames.length === 0) {
    throw headerError('会话日志为空，缺少 header 帧', { reason: 'empty' })
  }
  const header = decodeFirstFrame(buffer, frames[0])
  assertCurrentVersion(header)

  let headerChanged = false
  for (const key of ['cwd', 'id', 'parentSession']) {
    if (headerPatch[key] !== undefined && header[key] !== headerPatch[key]) {
      header[key] = headerPatch[key]
      headerChanged = true
    }
  }

  const zero = {
    cwdEventsRewritten: 0,
    fileRefsRewritten: 0,
    agentStateNormalized: 0,
    totalRewritten: 0,
    hasEnvironmentEvent: false,
    appliedEnvironmentId: null,
  }

  // 纯 header 快速路径：不触碰事件帧字节。
  if (!anyEventRule || frames.length === 1) {
    if (!headerChanged) return { buffer, headerChanged: false, ...zero }
    const firstFrame = packHeaderFrame(header, frames[0].checksum)
    const out = Buffer.concat([firstFrame, buffer.subarray(frames[0].end)])
    return { buffer: out, headerChanged: true, ...zero }
  }

  const eventFrames = frames.slice(1)
  const decoded = []
  for (const frame of eventFrames) {
    try {
      decoded.push(zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end)))
    } catch (error) {
      throw frameError('事件帧解压失败', {
        reason: 'decompress-failed',
        offset: frame.start,
        cause: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const text = Buffer.concat(decoded).toString('utf8')
  const trailingNewline = text.endsWith('\n')
  let rawLines
  if (text.length === 0) {
    rawLines = []
  } else {
    rawLines = text.split('\n')
    if (trailingNewline) rawLines.pop()
  }

  // auto 权限预扫（仅在需要权限归一化时）：仅当会话出现 permission/preset=auto 才动三件套。
  let hasAutoPreset = false
  if (normalizeAutoPermissions) {
    for (const line of rawLines) {
      if (line.length === 0 || !line.includes('permission/preset')) continue
      let event
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      if (event?.type === 'permission/preset' && event.data?.preset === 'auto') {
        hasAutoPreset = true
        break
      }
    }
  }

  const sourcePlatform = options.sourcePlatform
  const targetPlatform = options.targetPlatform
  const fromCwd = options.fromCwd
  const toCwd = options.toCwd
  const targetNormalized = usesCwdMapping ? normalizeCwd(toCwd, targetPlatform) : ''
  const mapCwd = (value) => {
    for (const mapping of extraPathMappings) {
      if (relativeUnderRoot(value, mapping.fromCwd, sourcePlatform) !== undefined) {
        return mapSessionCwd(value, {
          fromCwd: mapping.fromCwd,
          toCwd: mapping.toCwd,
          sourcePlatform,
          targetPlatform,
        })
      }
    }
    return mapSessionCwd(value, { fromCwd, toCwd, sourcePlatform, targetPlatform })
  }

  let sessionEnvironmentId =
    typeof options.targetEnvironmentId === 'string' && options.targetEnvironmentId.length > 0
      ? options.targetEnvironmentId
      : undefined
  let hasEnvironmentEvent = false
  let appliedEnvironmentId = null

  let cwdEventsRewritten = 0
  let fileRefsRewritten = 0
  let agentStateNormalized = 0
  let totalRewritten = 0

  const nextLines = rawLines.map((line) => {
    if (line.length === 0) return line

    // 轻量预筛：仅当行内出现相关事件类型子串时才 JSON.parse。
    let candidate = false
    if (rewriteWorkingDirs || stripRemoteHost) {
      if (line.includes('working-directory/change') || line.includes('workspace-root/change')) {
        candidate = true
      }
    }
    if (!candidate && line.includes('environment/change')) {
      candidate = true
    }
    if (!candidate && rewriteFileRefs) {
      if (line.includes('deliverables/presented') || line.includes('tool/')) candidate = true
    }
    if (!candidate && repair !== undefined) {
      if (
        line.includes('deliverables/presented') ||
        line.includes('working-directory/change') ||
        line.includes('workspace-root/change') ||
        line.includes('tool/')
      ) {
        candidate = true
      }
    }
    if (!candidate && normalizeAutoPermissions && hasAutoPreset) {
      if (
        line.includes('permission/preset') ||
        line.includes('sandbox/mode') ||
        line.includes('approval/policy')
      ) {
        candidate = true
      }
    }
    if (!candidate) return line

    let event
    try {
      event = JSON.parse(line)
    } catch {
      return line
    }
    if (event === null || typeof event !== 'object' || Array.isArray(event)) return line

    const type = event.type
    const data = event.data
    let changed = false
    let cwdTouched = false
    let fileTouched = false
    let agentTouched = false

    if (rewriteWorkingDirs && (type === 'working-directory/change' || type === 'workspace-root/change')) {
      if (data && typeof data === 'object' && typeof data.cwd === 'string' && data.cwd.length > 0) {
        const mapped = mapCwd(data.cwd)
        if (mapped !== data.cwd) {
          data.cwd = mapped
          changed = true
          cwdTouched = true
        }
      }
    }

    if (stripRemoteHost && type === 'workspace-root/change' && data && typeof data === 'object') {
      if (Object.hasOwn(data, 'host')) {
        delete data.host
        changed = true
        cwdTouched = true
      }
    }

    if (repair !== undefined && (type === 'working-directory/change' || type === 'workspace-root/change')) {
      const cwd = data?.cwd
      if (
        typeof cwd === 'string' &&
        cwd.length > 0 &&
        cwd !== repairCwd &&
        (isAbsolutePath(cwd, 'win32') || isAbsolutePath(cwd, 'linux'))
      ) {
        data.cwd = repairCwd
        changed = true
        cwdTouched = true
      }
    }

    if (rewriteFileRefs && type === 'deliverables/presented') {
      const files = data?.files
      if (Array.isArray(files)) {
        for (const file of files) {
          if (!file || typeof file.path !== 'string' || file.path.length === 0) continue
          const path = file.path
          let relative
          if (isAbsolutePath(path, sourcePlatform)) {
            relative = relativeUnderRoot(path, fromCwd ?? '', sourcePlatform)
          }
          if (
            (relative === undefined || relative.length === 0) &&
            isAbsolutePath(path, targetPlatform)
          ) {
            relative = relativeUnderRoot(path, targetNormalized, targetPlatform)
          }
          if (relative !== undefined && relative.length > 0 && relative !== path) {
            file.path = relative
            changed = true
            fileTouched = true
          } else if (
            relative === undefined &&
            extraPathMappings.length > 0 &&
            isAbsolutePath(path, sourcePlatform)
          ) {
            for (const mapping of extraPathMappings) {
              if (relativeUnderRoot(path, mapping.fromCwd, sourcePlatform) !== undefined) {
                const mapped = mapSessionCwd(path, {
                  fromCwd: mapping.fromCwd,
                  toCwd: mapping.toCwd,
                  sourcePlatform,
                  targetPlatform,
                })
                if (mapped !== path) {
                  file.path = mapped
                  changed = true
                  fileTouched = true
                }
                break
              }
            }
          }
        }
      }
    }

    if (rewriteFileRefs && isToolCwdEvent(type)) {
      const meta = data?.meta
      if (meta && typeof meta === 'object' && typeof meta.cwd === 'string' && meta.cwd.length > 0) {
        const mapped = mapCwd(meta.cwd)
        if (mapped !== meta.cwd) {
          meta.cwd = mapped
          changed = true
          fileTouched = true
        }
      }
    }

    if (repair !== undefined && type === 'deliverables/presented' && repairExists !== undefined) {
      const files = data?.files
      if (Array.isArray(files)) {
        for (const file of files) {
          if (!file || typeof file.path !== 'string' || file.path.length === 0) continue
          const path = file.path
          if (!isAbsolutePath(path, 'win32') && !isAbsolutePath(path, 'linux')) continue
          const segments = path
            .replace(/\\/g, '/')
            .split('/')
            .filter((segment) => segment.length > 0)
          let start = 0
          if (segments.length > 0 && /^[A-Za-z]:$/.test(segments[0])) start = 1
          let relative
          for (let index = start; index < segments.length; index += 1) {
            const candidate = segments.slice(index).join('/')
            if (repairExists(candidate)) {
              relative = candidate
              break
            }
          }
          if (relative !== undefined && relative !== path) {
            file.path = relative
            changed = true
            fileTouched = true
          }
        }
      }
    }

    if (repair !== undefined && isToolCwdEvent(type)) {
      const meta = data?.meta
      if (
        meta &&
        typeof meta === 'object' &&
        typeof meta.cwd === 'string' &&
        meta.cwd.length > 0 &&
        meta.cwd !== repairCwd &&
        (isAbsolutePath(meta.cwd, 'win32') || isAbsolutePath(meta.cwd, 'linux'))
      ) {
        meta.cwd = repairCwd
        changed = true
        fileTouched = true
      }
    }

    if (type === 'environment/change' && data && typeof data === 'object') {
      hasEnvironmentEvent = true
      if (rewriteEnvironment) {
        if (!sessionEnvironmentId) sessionEnvironmentId = randomUUID()
        appliedEnvironmentId = sessionEnvironmentId
        if (data.id !== sessionEnvironmentId) {
          data.id = sessionEnvironmentId
          changed = true
          agentTouched = true
        }
      } else if (typeof data.id === 'string' && data.id.length > 0) {
        appliedEnvironmentId = data.id
      }
    }

    if (normalizeAutoPermissions && hasAutoPreset && data && typeof data === 'object') {
      if (type === 'permission/preset' && data.preset === 'auto') {
        data.preset = 'workspace-write'
        changed = true
        agentTouched = true
      }
      if (type === 'sandbox/mode' && data.mode === 'danger-full-access') {
        data.mode = 'workspace-write'
        changed = true
        agentTouched = true
      }
      if (type === 'approval/policy' && data.policy === 'never') {
        data.policy = 'ask'
        changed = true
        agentTouched = true
      }
    }

    if (!changed) return line
    totalRewritten += 1
    if (cwdTouched) cwdEventsRewritten += 1
    if (fileTouched) fileRefsRewritten += 1
    if (agentTouched) agentStateNormalized += 1
    return JSON.stringify(event)
  })

  const result = {
    headerChanged,
    cwdEventsRewritten,
    fileRefsRewritten,
    agentStateNormalized,
    totalRewritten,
    hasEnvironmentEvent,
    appliedEnvironmentId,
  }

  if (!headerChanged && totalRewritten === 0) {
    return { buffer, ...result }
  }

  const firstFrame = headerChanged
    ? packHeaderFrame(header, frames[0].checksum)
    : buffer.subarray(frames[0].start, frames[0].end)

  let outBuffer
  if (totalRewritten === 0) {
    outBuffer = Buffer.concat([firstFrame, buffer.subarray(frames[0].end)])
  } else {
    const eventFramesOut = packEventFrames(nextLines, trailingNewline, chunkBytes, eventFrames[0].checksum)
    outBuffer = Buffer.concat([firstFrame, ...eventFramesOut])

    // 写后自检：输出必须仍可正常扫描/解压，且总行数 === header + 原始事件行数。
    let verifyFrames
    try {
      verifyFrames = scanFrames(outBuffer)
    } catch (error) {
      throw frameError('重压后的会话帧不可扫描', {
        reason: 'post-verify-scan-failed',
        cause: error instanceof Error ? error.message : String(error),
      })
    }
    const verifyDecoded = []
    for (const frame of verifyFrames) {
      try {
        verifyDecoded.push(zlib.zstdDecompressSync(outBuffer.subarray(frame.start, frame.end)))
      } catch (error) {
        throw frameError('重压后的会话帧解压失败', {
          reason: 'post-verify-decompress-failed',
          cause: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const verifyText = Buffer.concat(verifyDecoded).toString('utf8')
    let verifyLines = verifyText.length === 0 ? [] : verifyText.split('\n')
    if (verifyLines.length > 0 && verifyLines[verifyLines.length - 1] === '') verifyLines.pop()
    if (verifyLines.length !== 1 + rawLines.length) {
      throw frameError('重压后的会话行数不一致', {
        reason: 'post-verify-line-count',
        expected: 1 + rawLines.length,
        actual: verifyLines.length,
      })
    }
  }

  return { buffer: outBuffer, ...result }
}

/**
 * 改写会话首帧 header 的字段（cwd / id / parentSession），不触碰其余帧。
 * 兼容包装：委托 `rebindSessionBuffer`。
 * @param {Buffer} buffer 完整会话日志文件内容
 * @param {{ cwd?: string, id?: string, parentSession?: string }} patch 要覆盖的字段
 * @returns {Buffer} 新的会话日志内容
 * @throws {MoverError} 结构损坏或版本不是当前版本（跨版本应走 ADR-0007 方案 C）
 */
export function rewriteSessionHeader(buffer, patch = {}) {
  if (!Buffer.isBuffer(buffer)) {
    throw headerError('rewriteSessionHeader 需要 Buffer 输入', { reason: 'not-buffer' })
  }
  const result = rebindSessionBuffer(buffer, { headerPatch: patch })
  return result.buffer
}

/**
 * 改写会话日志首帧 header 的 `cwd`，不触碰其余帧。
 * @param {Buffer} buffer 完整会话日志文件内容
 * @param {string} newCwd 目标平台绝对路径
 * @returns {Buffer} 新的会话日志内容
 */
export function rewriteSessionCwd(buffer, newCwd) {
  return rewriteSessionHeader(buffer, { cwd: newCwd })
}

/**
 * 跨平台导入时改写 `working-directory/change` / `workspace-root/change` 的
 * `data.cwd` 并剥离远端 `data.host`（ADR-0017 / ADR-0024）。兼容包装。
 *
 * @param {Buffer} buffer 完整会话日志文件内容
 * @param {{
 *   fromCwd?: string,
 *   toCwd: string,
 *   sourcePlatform: 'win32'|'darwin'|'linux',
 *   targetPlatform: 'win32'|'darwin'|'linux',
 *   chunkBytes?: number
 * }} input
 * @returns {{ buffer: Buffer, rewritten: number }}
 */
export function rewriteSessionWorkingDirectories(buffer, input = {}) {
  if (!Buffer.isBuffer(buffer)) {
    throw headerError('rewriteSessionWorkingDirectories 需要 Buffer 输入', {
      reason: 'not-buffer',
    })
  }
  const result = rebindSessionBuffer(buffer, {
    rewriteWorkingDirs: true,
    stripRemoteHost: true,
    normalizeAutoPermissions: false,
    fromCwd: input.fromCwd,
    toCwd: input.toCwd,
    sourcePlatform: input.sourcePlatform,
    targetPlatform: input.targetPlatform,
    chunkBytes: input.chunkBytes,
  })
  return { buffer: result.buffer, rewritten: result.cwdEventsRewritten }
}

/**
 * 跨平台/重定位导入时改写结构化文件引用路径（ADR-0017 补充）。兼容包装：
 *
 * - `deliverables/presented` 的 `data.files[].path`：源根下绝对路径 → 工作区相对 POSIX 路径；
 * - `tool/result`/`tool/call`/`tool/ptc-dispatch*` 的 `data.meta.cwd`：源根 cwd → 目标 cwd；
 * - 历史消息正文里的路径文本不改（沿用 ADR-0001 Q4）。
 *
 * @param {Buffer} buffer
 * @param {{
 *   fromCwd?: string,
 *   toCwd: string,
 *   sourcePlatform: 'win32'|'darwin'|'linux',
 *   targetPlatform: 'win32'|'darwin'|'linux',
 *   chunkBytes?: number
 * }} input
 * @returns {{ buffer: Buffer, rewritten: number }}
 */
export function rewriteSessionFileReferences(buffer, input = {}) {
  const result = rebindSessionBuffer(buffer, {
    rewriteFileRefs: true,
    normalizeAutoPermissions: false,
    fromCwd: input.fromCwd,
    toCwd: input.toCwd,
    sourcePlatform: input.sourcePlatform,
    targetPlatform: input.targetPlatform,
    chunkBytes: input.chunkBytes,
  })
  return { buffer: result.buffer, rewritten: result.fileRefsRewritten }
}

/**
 * 跨平台导入时归一化会话的权限状态（ADR-0017 补充二）。兼容包装：
 *
 * 仅当会话里出现 `permission/preset = auto` 时：
 * - `permission/preset` 的 auto → `workspace-write`；
 * - `sandbox/mode` 的 danger-full-access → `workspace-write`；
 * - `approval/policy` 的 never → `ask`。
 *
 * @param {Buffer} buffer
 * @param {{ preset?: string, sandbox?: string, chunkBytes?: number }} [input]
 * @returns {{ buffer: Buffer, rewritten: number }}
 */
export function normalizeSessionAgentState(buffer, input = {}) {
  const result = rebindSessionBuffer(buffer, {
    normalizeAutoPermissions: true,
    stripRemoteHost: false,
    chunkBytes: input.chunkBytes,
  })
  return { buffer: result.buffer, rewritten: result.agentStateNormalized }
}

/**
 * 修复已导入会话中的失效绝对路径（ADR-0017 补充，repair 命令使用）：
 *
 * - `deliverables/presented`：绝对且目标端不存在的路径，按最长后缀在 `sessionCwd`
 *   下查找真实文件，命中后写成工作区相对 POSIX 路径；
 * - `tool/result`/`tool/call`/`tool/ptc-dispatch*` 的 `meta.cwd` 与
 *   `working-directory/change` / `workspace-root/change` 的 `cwd`：
 *   绝对且不等于 `sessionCwd` 时改为 `sessionCwd`；
 * - 同时归一化 auto 权限三件套，但 **原样保留** 本机 `workspace-root/change.data.host`。
 *
 * @param {Buffer} buffer
 * @param {{
 *   sessionCwd: string,
 *   exists?: (relativePosix: string) => boolean,
 *   chunkBytes?: number
 * }} input
 * @returns {{ buffer: Buffer, rewritten: number }}
 */
export function repairSessionFileReferences(buffer, input = {}) {
  const sessionCwd = typeof input.sessionCwd === 'string' ? input.sessionCwd : ''
  if (sessionCwd.length === 0) {
    throw headerError('sessionCwd 必须是非空字符串', { reason: 'invalid-cwd' })
  }
  const result = rebindSessionBuffer(buffer, {
    repair: { sessionCwd, exists: input.exists },
    normalizeAutoPermissions: true,
    stripRemoteHost: false,
    chunkBytes: input.chunkBytes,
  })
  return { buffer: result.buffer, rewritten: result.totalRewritten }
}

/**
 * 读取会话首帧 header（repair 等诊断用途）。
 * @param {Buffer} buffer
 * @returns {Record<string, any>}
 */
export function readSessionHeaderFromBuffer(buffer) {
  return decodeSessionHeader(buffer).header
}

/**
 * 读取会话文件、改写 cwd、写入目标文件。
 * @param {string} sourcePath
 * @param {string} targetPath
 * @param {string} newCwd
 * @returns {Promise<{ bytesWritten: number, frames: number }>}
 */
export async function rewriteSessionCwdFile(sourcePath, targetPath, newCwd) {
  const buffer = await readFile(sourcePath)
  const rewritten = rewriteSessionCwd(buffer, newCwd)
  await writeFile(targetPath, rewritten)
  return { bytesWritten: rewritten.length, frames: scanFrames(rewritten).length }
}
