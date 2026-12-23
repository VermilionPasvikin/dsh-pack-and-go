/**
 * 附件解析与复制（T2.8）。
 *
 * 存储规则（已核实，@deepseek-ai/dsh-attachment-local）：
 * - 图片对象：`<attachmentsRoot>/objects/<digest前2>/<digest>`
 * - 文件对象：`<attachmentsRoot>/file-objects/<digest前2>/<digest>`
 * - 文件引用：`<attachmentsRoot>/files/<digest前2>/<digest>/<name>`（只读硬链接）
 * - id 形如 `sha256:<64 位小写十六进制>`
 *
 * 迁移包内保留同样的相对路径（`attachments/v1/...`），导入时按相对路径写回。
 */

import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import zlib from 'node:zlib'

import { ERROR_CODES, MoverError } from './errors.js'
import { scanFrames } from './zstd-frames.js'

/** 包内附件根（相对路径）。 */
export const PACK_ATTACHMENTS_ROOT = 'attachments/v1'

const SHA256_ID = /^sha256:([0-9a-f]{64})$/i

/**
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 * @returns {MoverError}
 */
function attachmentError(message, details = {}) {
  return new MoverError(ERROR_CODES.PACK_INVALID, message, details)
}

/**
 * 解析 `sha256:<digest>` 形式的附件 id。
 * @param {string} id
 * @returns {{ digest: string }}
 */
export function parseAttachmentId(id) {
  if (typeof id !== 'string') {
    throw attachmentError('附件 id 必须是字符串', { id })
  }
  const match = SHA256_ID.exec(id)
  if (!match) {
    throw attachmentError(`不支持的附件 id: ${id}`, { id })
  }
  return { digest: match[1].toLowerCase() }
}

/**
 * 图片对象路径。
 * @param {string} attachmentsRoot `<DSH_HOME>/attachments/v1`
 * @param {string} id
 * @returns {string}
 */
export function imageObjectPath(attachmentsRoot, id) {
  const { digest } = parseAttachmentId(id)
  return join(attachmentsRoot, 'objects', digest.slice(0, 2), digest)
}

/**
 * 文件对象路径。
 * @param {string} attachmentsRoot
 * @param {string} id
 * @returns {string}
 */
export function fileObjectPath(attachmentsRoot, id) {
  const { digest } = parseAttachmentId(id)
  return join(attachmentsRoot, 'file-objects', digest.slice(0, 2), digest)
}

/**
 * 文件引用路径。
 * @param {string} attachmentsRoot
 * @param {string} id
 * @param {string} name
 * @returns {string}
 */
export function fileReferencePath(attachmentsRoot, id, name) {
  const { digest } = parseAttachmentId(id)
  return join(attachmentsRoot, 'files', digest.slice(0, 2), digest, name)
}

/**
 * 包内相对路径（用于 zip 条目）。
 * @param {'image'|'file-object'|'file-reference'} kind
 * @param {string} id
 * @param {string} [name]
 * @returns {string}
 */
export function packAttachmentPath(kind, id, name) {
  const { digest } = parseAttachmentId(id)
  if (kind === 'image') return `${PACK_ATTACHMENTS_ROOT}/objects/${digest.slice(0, 2)}/${digest}`
  if (kind === 'file-object') {
    return `${PACK_ATTACHMENTS_ROOT}/file-objects/${digest.slice(0, 2)}/${digest}`
  }
  if (kind === 'file-reference') {
    if (typeof name !== 'string' || name.length === 0) {
      throw attachmentError('文件引用缺少 name', { id })
    }
    return `${PACK_ATTACHMENTS_ROOT}/files/${digest.slice(0, 2)}/${digest}/${name}`
  }
  throw attachmentError(`未知附件类型: ${String(kind)}`)
}

/**
 * 解码会话日志的全部事件（多帧拼接后按行解析）。
 * @param {Buffer} buffer
 * @returns {object[]}
 */
export function decodeSessionEvents(buffer) {
  const frames = scanFrames(buffer)
  const parts = frames.map((frame) =>
    zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end)),
  )
  const text = Buffer.concat(parts).toString('utf8')
  return text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line))
}

/**
 * @typedef {{ attachmentId: string, kind: 'image'|'file', name?: string, bytes?: number }} AttachmentRef
 */

/**
 * 归一化附件 id（小写 `sha256:<64 位十六进制>`）；非法值返回 null。
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeAttachmentId(value) {
  if (typeof value !== 'string') return null
  const match = SHA256_ID.exec(value)
  return match ? `sha256:${match[1].toLowerCase()}` : null
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * @param {unknown} value
 * @returns {number | undefined}
 */
function finiteBytes(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 推断附件类型：显式 kind/type 优先，其次 mediaType（仅 `image/*` 视为图片），
 * 再次外层内容块的类型提示，最后回退 file。
 * @param {Record<string, unknown>} source
 * @param {'image'|'file'|undefined} hint
 * @returns {'image'|'file'}
 */
function inferAttachmentKind(source, hint) {
  if (source.kind === 'image' || source.kind === 'file') return source.kind
  if (source.type === 'image' || source.type === 'file') return source.type
  if (typeof source.mediaType === 'string') {
    return /^image\//i.test(source.mediaType) ? 'image' : 'file'
  }
  if (hint === 'image' || hint === 'file') return hint
  return 'file'
}

/**
 * 合并同一 attachmentId 的引用：保留非空 name 与有效 bytes，类型冲突时优先 image。
 * @param {Map<string, AttachmentRef>} refs
 * @param {AttachmentRef} incoming
 */
function mergeAttachmentRef(refs, incoming) {
  const existing = refs.get(incoming.attachmentId)
  if (!existing) {
    refs.set(incoming.attachmentId, { ...incoming })
    return
  }
  const name = nonEmptyString(existing.name) ?? nonEmptyString(incoming.name)
  const bytes = finiteBytes(existing.bytes) ?? finiteBytes(incoming.bytes)
  /** @type {AttachmentRef} */
  const merged = {
    attachmentId: existing.attachmentId,
    kind: existing.kind === 'image' || incoming.kind === 'image' ? 'image' : 'file',
  }
  if (name !== undefined) merged.name = name
  if (bytes !== undefined) merged.bytes = bytes
  refs.set(incoming.attachmentId, merged)
}

/**
 * 从一个对象（attachment 本体或直接携带 attachmentId 的 record）记录引用。
 * @param {Map<string, AttachmentRef>} refs
 * @param {string} attachmentId
 * @param {Record<string, unknown>} source
 * @param {'image'|'file'|undefined} hint
 */
function addAttachmentRef(refs, attachmentId, source, hint) {
  /** @type {AttachmentRef} */
  const incoming = { attachmentId, kind: inferAttachmentKind(source, hint) }
  const name = nonEmptyString(source.name)
  if (name !== undefined) incoming.name = name
  const bytes = finiteBytes(source.bytes)
  if (bytes !== undefined) incoming.bytes = bytes
  mergeAttachmentRef(refs, incoming)
}

/**
 * 从一个会话日志中提取附件引用（递归遍历全部事件，按 attachmentId 去重）。
 * @param {Buffer} buffer
 * @returns {Array<{ attachmentId: string, kind: 'image'|'file', name?: string, bytes?: number }>}
 */
export function extractAttachmentRefs(buffer) {
  /** @type {Map<string, AttachmentRef>} */
  const refs = new Map()
  const seen = new WeakSet()

  /**
   * @param {unknown} value
   * @param {'image'|'file'|undefined} [hint]
   */
  const visit = (value, hint) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, hint)
      return
    }
    if (value === null || typeof value !== 'object') return
    if (seen.has(value)) return
    seen.add(value)

    const record = /** @type {Record<string, unknown>} */ (value)
    const ownType = record.type === 'image' || record.type === 'file' ? record.type : undefined
    const recordHint = ownType ?? hint

    const attachment = record.attachment
    if (attachment !== null && typeof attachment === 'object' && !Array.isArray(attachment)) {
      const nested = /** @type {Record<string, unknown>} */ (attachment)
      const nestedId = normalizeAttachmentId(nested.attachmentId)
      if (nestedId) addAttachmentRef(refs, nestedId, nested, ownType ?? hint)
    }
    const directId = normalizeAttachmentId(record.attachmentId)
    if (directId) addAttachmentRef(refs, directId, record, hint)

    for (const child of Object.values(record)) visit(child, recordHint)
  }

  for (const event of decodeSessionEvents(buffer)) visit(event, undefined)
  return [...refs.values()]
}

/**
 * @typedef {{
 *   attachments: Array<{ id: string, kind: 'image'|'file', path: string, sizeBytes: number }>,
 *   sourcePaths: Record<string, string>,
 *   missingAttachments: Array<{
 *     attachmentId: string,
 *     kind: 'image'|'file',
 *     name?: string,
 *     reason: 'object-missing' | 'file-reference-missing',
 *     message: string
 *   }>
 * }} CollectedPackAttachments
 */

/**
 * 按会话事件引用的附件 id 从本机附件存储收集要入包的文件（E-10）。
 *
 * - 只收集 refs 中出现的附件，不打包未被引用的对象；
 * - 引用声明的 kind 仅作为首选分桶提示：首选分桶不存在时自动探测另一分桶，
 *   并按实际找到的分桶修正 kind；
 * - 文件类型带 name 时，同时收集 `files/<xx>/<digest>/<name>` 引用；
 * - 对象缺失或文件引用缺失只记入 `missingAttachments` 警告，不抛错、不阻断导出。
 *
 * 返回值可直接供导出流程使用：`attachments` 写入 manifest；`sourcePaths` 并入
 * `buildPackToFile({ sourcePaths })`；`missingAttachments` 进入导出结果警告列表。
 *
 * @param {{
 *   refs: Iterable<{
 *     attachmentId: string,
 *     kind?: 'image'|'file',
 *     name?: string,
 *     bytes?: number,
 *     mediaType?: string,
 *     type?: string
 *   }>,
 *   attachmentsRoot: string
 * }} input
 * @returns {Promise<CollectedPackAttachments>}
 */
export async function collectPackAttachments(input) {
  const { refs, attachmentsRoot } = input ?? {}
  if (typeof attachmentsRoot !== 'string' || attachmentsRoot.length === 0) {
    throw attachmentError('collectPackAttachments 需要 attachmentsRoot')
  }
  if (refs === null || typeof refs !== 'object' || typeof refs[Symbol.iterator] !== 'function') {
    throw attachmentError('collectPackAttachments 需要 refs 列表')
  }

  /** @type {Map<string, AttachmentRef>} */
  const merged = new Map()
  for (const ref of refs) {
    if (ref === null || typeof ref !== 'object') continue
    const attachmentId = normalizeAttachmentId(ref.attachmentId)
    if (!attachmentId) continue
    /** @type {AttachmentRef} */
    const incoming = { attachmentId, kind: inferAttachmentKind(ref, undefined) }
    const name = nonEmptyString(ref.name)
    if (name !== undefined) incoming.name = name
    const bytes = finiteBytes(ref.bytes)
    if (bytes !== undefined) incoming.bytes = bytes
    mergeAttachmentRef(merged, incoming)
  }

  /** @type {CollectedPackAttachments['attachments']} */
  const attachments = []
  /** @type {Record<string, string>} */
  const sourcePaths = {}
  /** @type {CollectedPackAttachments['missingAttachments']} */
  const missingAttachments = []

  /**
   * @param {string} path
   * @returns {Promise<import('node:fs').Stats | null>}
   */
  const probeFile = async (path) => {
    try {
      const info = await stat(path)
      return info.isFile() ? info : null
    } catch {
      return null
    }
  }

  for (const ref of merged.values()) {
    const { attachmentId } = ref
    const preferred = ref.kind === 'image' ? ['image', 'file'] : ['file', 'image']
    let resolved = null
    for (const bucket of preferred) {
      const sourcePath =
        bucket === 'image'
          ? imageObjectPath(attachmentsRoot, attachmentId)
          : fileObjectPath(attachmentsRoot, attachmentId)
      const info = await probeFile(sourcePath)
      if (info) {
        resolved = { bucket, sourcePath, info }
        break
      }
    }
    if (!resolved) {
      missingAttachments.push({
        attachmentId,
        kind: ref.kind,
        ...(ref.name !== undefined ? { name: ref.name } : {}),
        reason: 'object-missing',
        message: `缺失附件对象：${attachmentId}（objects 与 file-objects 分桶均不存在）`,
      })
      continue
    }

    const sizeBytes = finiteBytes(resolved.info.size) ?? 0
    if (resolved.bucket === 'image') {
      const packPath = packAttachmentPath('image', attachmentId)
      sourcePaths[packPath] = resolved.sourcePath
      attachments.push({ id: attachmentId, kind: 'image', path: packPath, sizeBytes })
      continue
    }

    const objectPackPath = packAttachmentPath('file-object', attachmentId)
    sourcePaths[objectPackPath] = resolved.sourcePath
    attachments.push({ id: attachmentId, kind: 'file', path: objectPackPath, sizeBytes })
    if (ref.name === undefined) continue

    const referencePackPath = packAttachmentPath('file-reference', attachmentId, ref.name)
    const referenceSourcePath = fileReferencePath(attachmentsRoot, attachmentId, ref.name)
    if (await probeFile(referenceSourcePath)) {
      sourcePaths[referencePackPath] = referenceSourcePath
    } else {
      missingAttachments.push({
        attachmentId,
        kind: 'file',
        name: ref.name,
        reason: 'file-reference-missing',
        message: `缺失附件文件引用：${attachmentId}/${ref.name}（文件对象存在，files 引用不存在）`,
      })
    }
  }

  return { attachments, sourcePaths, missingAttachments }
}

/**
 * 把包内附件写回本机存储。
 * @param {{
 *   entries: Array<{ packPath: string, data: Buffer }>,
 *   attachmentsRoot: string
 * }} input
 * @returns {Promise<{ restored: number, warnings: string[] }>}
 */
export async function restoreAttachments(input) {
  const { entries, attachmentsRoot } = input
  let restored = 0
  const warnings = []

  for (const entry of entries) {
    if (!entry.packPath.startsWith(`${PACK_ATTACHMENTS_ROOT}/`)) {
      warnings.push(`跳过非附件条目: ${entry.packPath}`)
      continue
    }
    const relative = entry.packPath.slice(`${PACK_ATTACHMENTS_ROOT}/`.length)
    const target = join(attachmentsRoot, relative)
    try {
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, entry.data)
      restored += 1
    } catch (error) {
      warnings.push(
        `附件写入失败: ${entry.packPath}（${
          error instanceof Error ? error.message : String(error)
        }）`,
      )
    }
  }

  return { restored, warnings }
}
