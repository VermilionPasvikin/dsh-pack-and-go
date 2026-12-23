import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  parseAttachmentId,
  imageObjectPath,
  fileObjectPath,
  fileReferencePath,
  packAttachmentPath,
  extractAttachmentRefs,
  collectPackAttachments,
  restoreAttachments,
  PACK_ATTACHMENTS_ROOT,
} from '../../src/core/attachments.js'
import { ERROR_CODES, MoverError } from '../../src/core/errors.js'

const IMAGE_ID = `sha256:${'a'.repeat(64)}`
const FILE_ID = `sha256:${'b'.repeat(64)}`

function makeSessionWithAttachments() {
  const events = [
    {
      type: 'session',
      version: 4,
      id: 's1',
      createdAt: 1700000000000,
      isSeeded: false,
      delegationDepth: 0,
      cwd: '/p',
    },
    {
      type: 'user/message',
      seq: 0,
      time: 1,
      data: {
        message: {
          role: 'user',
          content: [
            { type: 'text', text: '看这个' },
            {
              type: 'image',
              attachment: {
                attachmentId: IMAGE_ID,
                mediaType: 'image/png',
                bytes: 3,
                width: 1,
                height: 1,
              },
            },
            {
              type: 'file',
              attachment: { attachmentId: FILE_ID, name: 'a.txt', bytes: 5 },
            },
            // 重复引用应去重
            {
              type: 'image',
              attachment: {
                attachmentId: IMAGE_ID,
                mediaType: 'image/png',
                bytes: 3,
                width: 1,
                height: 1,
              },
            },
          ],
        },
      },
    },
  ]
  return Buffer.concat(
    events.map((event) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`))),
  )
}

test('parseAttachmentId 校验 sha256 形式', () => {
  assert.deepEqual(parseAttachmentId(IMAGE_ID), { digest: 'a'.repeat(64) })
  assert.throws(
    () => parseAttachmentId('not-a-sha256'),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.PACK_INVALID,
  )
})

test('附件路径按 digest 前缀分桶', () => {
  const root = '/attachments/v1'
  assert.equal(imageObjectPath(root, IMAGE_ID), join(root, 'objects', 'aa', 'a'.repeat(64)))
  assert.equal(fileObjectPath(root, FILE_ID), join(root, 'file-objects', 'bb', 'b'.repeat(64)))
  assert.equal(
    fileReferencePath(root, FILE_ID, 'a.txt'),
    join(root, 'files', 'bb', 'b'.repeat(64), 'a.txt'),
  )
  assert.equal(
    packAttachmentPath('image', IMAGE_ID),
    `${PACK_ATTACHMENTS_ROOT}/objects/aa/${'a'.repeat(64)}`,
  )
  assert.equal(
    packAttachmentPath('file-reference', FILE_ID, 'a.txt'),
    `${PACK_ATTACHMENTS_ROOT}/files/bb/${'b'.repeat(64)}/a.txt`,
  )
})

test('从会话事件提取附件引用并去重', () => {
  const refs = extractAttachmentRefs(makeSessionWithAttachments())
  assert.equal(refs.length, 2)
  const image = refs.find((ref) => ref.attachmentId === IMAGE_ID)
  const file = refs.find((ref) => ref.attachmentId === FILE_ID)
  assert.equal(image.kind, 'image')
  assert.equal(file.kind, 'file')
  assert.equal(file.name, 'a.txt')
})

test('restore 附件往返（按包内路径写回）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-attach-'))
  try {
    const sourceRoot = join(dir, 'src-attachments')
    const targetRoot = join(dir, 'dst-attachments')

    const imagePath = imageObjectPath(sourceRoot, IMAGE_ID)
    await mkdir(dirname(imagePath), { recursive: true })
    await writeFile(imagePath, Buffer.from('img-bytes'))

    const objectPath = fileObjectPath(sourceRoot, FILE_ID)
    await mkdir(dirname(objectPath), { recursive: true })
    await writeFile(objectPath, Buffer.from('file-bytes'))

    const referencePath = fileReferencePath(sourceRoot, FILE_ID, 'a.txt')
    await mkdir(dirname(referencePath), { recursive: true })
    await writeFile(referencePath, Buffer.from('file-bytes'))

    const entries = [
      {
        packPath: packAttachmentPath('image', IMAGE_ID),
        data: await readFile(imagePath),
      },
      {
        packPath: packAttachmentPath('file-object', FILE_ID),
        data: await readFile(objectPath),
      },
      {
        packPath: packAttachmentPath('file-reference', FILE_ID, 'a.txt'),
        data: await readFile(referencePath),
      },
    ]
    const restored = await restoreAttachments({ entries, attachmentsRoot: targetRoot })
    assert.equal(restored.restored, entries.length)
    assert.equal(restored.warnings.length, 0)

    assert.equal((await readFile(imageObjectPath(targetRoot, IMAGE_ID))).toString(), 'img-bytes')
    assert.equal((await readFile(fileObjectPath(targetRoot, FILE_ID))).toString(), 'file-bytes')
    assert.equal(
      (await readFile(fileReferencePath(targetRoot, FILE_ID, 'a.txt'))).toString(),
      'file-bytes',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

const hexId = (hex) => `sha256:${hex.repeat(64)}`

async function putAttachment(path, text) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

test('extractAttachmentRefs 递归覆盖全部事件并支持直接 attachmentId', () => {
  const events = [
    {
      type: 'user/message',
      data: {
        message: {
          content: [
            {
              type: 'image',
              attachment: { attachmentId: IMAGE_ID, mediaType: 'image/png', bytes: 3 },
            },
          ],
        },
      },
    },
    {
      type: 'assistant/message',
      data: {
        message: {
          content: [
            { type: 'file', attachment: { attachmentId: FILE_ID, name: 'a.txt', bytes: 5 } },
          ],
        },
      },
    },
    {
      type: 'tool/call',
      data: {
        name: 'read',
        arguments: {
          attachment: {
            attachmentId: hexId('c'),
            mediaType: 'image/jpeg',
            name: 'shot.jpg',
            bytes: 11,
          },
        },
      },
    },
    {
      type: 'tool/result',
      data: {
        result: {
          content: [
            { type: 'file', attachment: { attachmentId: hexId('7'), name: 'out.bin' } },
          ],
        },
      },
    },
    {
      type: 'tool/ptc-dispatch',
      data: {
        call: {
          arguments: {
            nested: { attachment: { attachmentId: hexId('e'), mediaType: 'image/png' } },
          },
        },
      },
    },
    {
      type: 'tool/ptc-dispatch-result',
      data: {
        result: [{ content: { attachment: { attachmentId: hexId('f'), name: 'ptc.txt' } } }],
      },
    },
    {
      type: 'compaction/summary',
      data: {
        summary: '压缩摘要',
        image: { attachment: { attachmentId: hexId('1'), mediaType: 'image/webp' } },
        attachmentId: hexId('2'),
        name: 'compressed.bin',
        bytes: 9,
      },
    },
    {
      type: 'image/offload',
      data: { image: { attachmentId: hexId('3'), mediaType: 'image/png', bytes: 12 } },
    },
    // 非法 id 必须忽略（大小写不匹配、长度不足）
    {
      type: 'tool/result',
      data: {
        attachment: { attachmentId: 'not-a-sha256' },
        attachmentId: `sha256:${'g'.repeat(64)}`,
      },
    },
    // 大写十六进制应被接受并归一化为小写
    {
      type: 'tool/result',
      data: {
        attachment: { attachmentId: `sha256:${'D'.repeat(64)}`, mediaType: 'image/png' },
      },
    },
  ]
  const buffer = Buffer.concat(
    events.map((event) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`))),
  )

  const refs = extractAttachmentRefs(buffer)
  const byId = new Map(refs.map((ref) => [ref.attachmentId, ref]))
  assert.equal(refs.length, 10)
  assert.deepEqual(byId.get(IMAGE_ID), { attachmentId: IMAGE_ID, kind: 'image', bytes: 3 })
  assert.deepEqual(byId.get(FILE_ID), {
    attachmentId: FILE_ID,
    kind: 'file',
    name: 'a.txt',
    bytes: 5,
  })
  assert.deepEqual(byId.get(hexId('c')), {
    attachmentId: hexId('c'),
    kind: 'image',
    name: 'shot.jpg',
    bytes: 11,
  })
  assert.equal(byId.get(hexId('7')).kind, 'file')
  assert.equal(byId.get(hexId('7')).name, 'out.bin')
  assert.equal(byId.get(hexId('e')).kind, 'image')
  assert.equal(byId.get(hexId('f')).kind, 'file')
  assert.equal(byId.get(hexId('f')).name, 'ptc.txt')
  assert.equal(byId.get(hexId('1')).kind, 'image')
  assert.deepEqual(byId.get(hexId('2')), {
    attachmentId: hexId('2'),
    kind: 'file',
    name: 'compressed.bin',
    bytes: 9,
  })
  assert.deepEqual(byId.get(hexId('3')), {
    attachmentId: hexId('3'),
    kind: 'image',
    bytes: 12,
  })
  assert.deepEqual(byId.get(hexId('d')), { attachmentId: hexId('d'), kind: 'image' })
  assert.ok(!refs.some((ref) => ref.attachmentId === 'not-a-sha256'))
  assert.ok(!refs.some((ref) => ref.attachmentId === `sha256:${'g'.repeat(64)}`))
})

test('extractAttachmentRefs 合并同 id 引用时保留非空 name/bytes 与更具体的 kind', () => {
  const A_ID = hexId('a')
  const B_ID = hexId('b')
  const C_ID = hexId('c')
  const events = [
    // A：早期引用缺 name/bytes 且没有 mediaType；后期引用带 image 信息
    { type: 'user/message', data: { attachment: { attachmentId: A_ID } } },
    {
      type: 'tool/result',
      data: {
        attachment: { attachmentId: A_ID, mediaType: 'image/png', name: 'later.png', bytes: 42 },
      },
    },
    // B：早期引用带 name/bytes；后期重复引用缺少这些字段，不得覆盖丢失
    {
      type: 'assistant/message',
      data: { attachment: { attachmentId: B_ID, name: 'earlier.txt', bytes: 5 } },
    },
    { type: 'tool/call', data: { attachment: { attachmentId: B_ID } } },
    // C：非图片 mediaType 不应被当成 image
    {
      type: 'tool/result',
      data: {
        attachment: { attachmentId: C_ID, mediaType: 'application/pdf', name: 'doc.pdf', bytes: 8 },
      },
    },
    { type: 'tool/call', data: { attachment: { attachmentId: C_ID } } },
  ]
  const buffer = Buffer.concat(
    events.map((event) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`))),
  )
  const refs = extractAttachmentRefs(buffer)
  const byId = new Map(refs.map((ref) => [ref.attachmentId, ref]))
  assert.equal(refs.length, 3)
  assert.deepEqual(byId.get(A_ID), {
    attachmentId: A_ID,
    kind: 'image',
    name: 'later.png',
    bytes: 42,
  })
  assert.deepEqual(byId.get(B_ID), {
    attachmentId: B_ID,
    kind: 'file',
    name: 'earlier.txt',
    bytes: 5,
  })
  assert.deepEqual(byId.get(C_ID), {
    attachmentId: C_ID,
    kind: 'file',
    name: 'doc.pdf',
    bytes: 8,
  })
})

test('collectPackAttachments 按引用收集图片与文件并忽略未引用对象', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-attach-collect-'))
  try {
    const root = join(dir, 'attachments', 'v1')
    await putAttachment(imageObjectPath(root, IMAGE_ID), 'img')
    await putAttachment(fileObjectPath(root, FILE_ID), 'file-bytes')
    await putAttachment(fileReferencePath(root, FILE_ID, 'a.txt'), 'file-bytes')
    // 未被任何事件引用的对象不得入包
    await putAttachment(imageObjectPath(root, hexId('f')), 'unreferenced')

    const collected = await collectPackAttachments({
      refs: [
        { attachmentId: IMAGE_ID, kind: 'image' },
        { attachmentId: FILE_ID, kind: 'file', name: 'a.txt' },
      ],
      attachmentsRoot: root,
    })

    assert.deepEqual(collected.missingAttachments, [])
    assert.equal(collected.attachments.length, 2)
    const image = collected.attachments.find((item) => item.id === IMAGE_ID)
    const file = collected.attachments.find((item) => item.id === FILE_ID)
    assert.deepEqual(image, {
      id: IMAGE_ID,
      kind: 'image',
      path: packAttachmentPath('image', IMAGE_ID),
      sizeBytes: 3,
    })
    assert.deepEqual(file, {
      id: FILE_ID,
      kind: 'file',
      path: packAttachmentPath('file-object', FILE_ID),
      sizeBytes: 10,
    })
    assert.equal(
      collected.sourcePaths[packAttachmentPath('image', IMAGE_ID)],
      imageObjectPath(root, IMAGE_ID),
    )
    assert.equal(
      collected.sourcePaths[packAttachmentPath('file-object', FILE_ID)],
      fileObjectPath(root, FILE_ID),
    )
    assert.equal(
      collected.sourcePaths[packAttachmentPath('file-reference', FILE_ID, 'a.txt')],
      fileReferencePath(root, FILE_ID, 'a.txt'),
    )
    assert.equal(Object.keys(collected.sourcePaths).length, 3)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('collectPackAttachments 首选分桶缺失时探测另一分桶，两桶皆缺只记警告不抛错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-attach-fallback-'))
  try {
    const root = join(dir, 'attachments', 'v1')
    const onlyImageId = hexId('c')
    const onlyFileId = hexId('d')
    const missingId = hexId('e')
    await putAttachment(imageObjectPath(root, onlyImageId), 'imagery')
    await putAttachment(fileObjectPath(root, onlyFileId), 'filedata')
    await putAttachment(fileReferencePath(root, onlyFileId, 'pic.bin'), 'filedata')

    const collected = await collectPackAttachments({
      refs: [
        // 引用标成 file，但磁盘上只有 objects 分桶
        { attachmentId: onlyImageId, kind: 'file' },
        // 引用标成 image，但磁盘上只有 file-objects 分桶
        { attachmentId: onlyFileId, kind: 'image', name: 'pic.bin' },
        { attachmentId: missingId, kind: 'file', name: 'ghost.txt', bytes: 1 },
      ],
      attachmentsRoot: root,
    })

    assert.equal(collected.attachments.length, 2)
    const fallbackImage = collected.attachments.find((item) => item.id === onlyImageId)
    assert.equal(fallbackImage.kind, 'image')
    assert.equal(fallbackImage.path, packAttachmentPath('image', onlyImageId))
    const fallbackFile = collected.attachments.find((item) => item.id === onlyFileId)
    assert.equal(fallbackFile.kind, 'file')
    assert.equal(fallbackFile.path, packAttachmentPath('file-object', onlyFileId))
    assert.equal(
      collected.sourcePaths[packAttachmentPath('file-reference', onlyFileId, 'pic.bin')],
      fileReferencePath(root, onlyFileId, 'pic.bin'),
    )

    assert.equal(collected.missingAttachments.length, 1)
    assert.equal(collected.missingAttachments[0].attachmentId, missingId)
    assert.equal(collected.missingAttachments[0].kind, 'file')
    assert.equal(collected.missingAttachments[0].name, 'ghost.txt')
    assert.equal(collected.missingAttachments[0].reason, 'object-missing')
    assert.equal(typeof collected.missingAttachments[0].message, 'string')
    assert.equal(collected.attachments.some((item) => item.id === missingId), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('collectPackAttachments 合并重复引用、优先按 kind 分桶，并报告缺失文件引用', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-attach-dedupe-'))
  try {
    const root = join(dir, 'attachments', 'v1')

    // 两个分桶都存在时，按合并后的 kind 选首选分桶
    const fileId = hexId('a')
    await putAttachment(imageObjectPath(root, fileId), 'image-copy')
    await putAttachment(fileObjectPath(root, fileId), 'file-copy')
    await putAttachment(fileReferencePath(root, fileId, 'note.txt'), 'file-copy')
    const fileCollected = await collectPackAttachments({
      refs: [
        { attachmentId: fileId, kind: 'file' },
        { attachmentId: fileId, kind: 'file', name: 'note.txt' },
      ],
      attachmentsRoot: root,
    })
    assert.equal(fileCollected.attachments.length, 1)
    assert.deepEqual(fileCollected.attachments[0], {
      id: fileId,
      kind: 'file',
      path: packAttachmentPath('file-object', fileId),
      sizeBytes: 9,
    })
    assert.deepEqual(fileCollected.missingAttachments, [])
    assert.ok(
      fileCollected.sourcePaths[packAttachmentPath('file-reference', fileId, 'note.txt')],
    )

    // 同一 id 的引用 kind 冲突时优先 image
    const conflictId = hexId('b')
    await putAttachment(imageObjectPath(root, conflictId), 'image-copy')
    await putAttachment(fileObjectPath(root, conflictId), 'file-copy')
    const conflictCollected = await collectPackAttachments({
      refs: [
        { attachmentId: conflictId, kind: 'file' },
        { attachmentId: conflictId, kind: 'image' },
      ],
      attachmentsRoot: root,
    })
    assert.equal(conflictCollected.attachments.length, 1)
    assert.equal(conflictCollected.attachments[0].kind, 'image')
    assert.equal(conflictCollected.attachments[0].path, packAttachmentPath('image', conflictId))

    // 文件对象存在但 files/<xx>/<digest>/<name> 引用缺失：仍打出文件对象并记录警告
    const refMissingId = hexId('c')
    await putAttachment(fileObjectPath(root, refMissingId), 'only-object')
    const refMissing = await collectPackAttachments({
      refs: [{ attachmentId: refMissingId, kind: 'file', name: 'ghost.txt' }],
      attachmentsRoot: root,
    })
    assert.equal(refMissing.attachments.length, 1)
    assert.equal(refMissing.attachments[0].kind, 'file')
    assert.equal(refMissing.missingAttachments.length, 1)
    assert.equal(refMissing.missingAttachments[0].attachmentId, refMissingId)
    assert.equal(refMissing.missingAttachments[0].name, 'ghost.txt')
    assert.equal(refMissing.missingAttachments[0].reason, 'file-reference-missing')
    assert.equal(Object.keys(refMissing.sourcePaths).length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
