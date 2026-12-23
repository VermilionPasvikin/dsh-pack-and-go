import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, readFile, stat, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  hasValidShebang,
  restoreWorkspaceFiles,
  sanitizeRelativePath,
} from '../../src/core/workspaces.js'
import { ERROR_CODES, MoverError } from '../../src/core/errors.js'

function entry(packPath, data = '') {
  return { packPath, data: Buffer.from(data) }
}

test('恢复工作区文件到目标路径', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1'), w2: join(dir, 'p2') } }
    const result = await restoreWorkspaceFiles({
      entries: [
        entry('workspaces/w1/files/a.txt', 'hello'),
        entry('workspaces/w1/files/sub/b.bin', 'xyz'),
        entry('workspaces/w2/files/c.txt', 'c'),
        entry('workspaces/w1/files/emptydir/', ''),
      ],
      pathMap,
      targetPlatform: 'linux',
    })
    assert.equal(result.written.length, 3)
    assert.equal(result.dirs.length, 1)
    assert.deepEqual(result.conversions, [])
    assert.equal(await readFile(join(dir, 'p1', 'a.txt'), 'utf8'), 'hello')
    assert.equal(await readFile(join(dir, 'p1', 'sub', 'b.bin'), 'utf8'), 'xyz')
    assert.equal(await readFile(join(dir, 'p2', 'c.txt'), 'utf8'), 'c')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('POSIX 目标恢复可执行位（P-05a）', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    await restoreWorkspaceFiles({
      entries: [
        {
          packPath: 'workspaces/w1/files/run.sh',
          data: Buffer.from('#!/bin/sh\necho hi\n'),
          mode: 0o100755,
        },
        { packPath: 'workspaces/w1/files/plain.txt', data: Buffer.from('x'), mode: 0o100644 },
      ],
      pathMap,
      targetPlatform: 'linux',
    })
    const exec = await stat(join(dir, 'p1', 'run.sh'))
    assert.equal(exec.mode & 0o777, 0o755, '包内 0755 的文件导入后应恢复可执行位')
    const plain = await stat(join(dir, 'p1', 'plain.txt'))
    assert.equal(plain.mode & 0o111, 0, '普通文件不应被加上可执行位')
    assert.equal(await readFile(join(dir, 'p1', 'run.sh'), 'utf8'), '#!/bin/sh\necho hi\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Windows 目标对非法文件名做安全重命名并记录', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const result = await restoreWorkspaceFiles({
      entries: [entry('workspaces/w1/files/a?b.txt', 'data')],
      pathMap,
      targetPlatform: 'win32',
    })
    assert.equal(result.written.length, 1)
    assert.equal(result.conversions.length, 1)
    assert.equal(result.conversions[0].to, 'a_b.txt')
    assert.equal(await readFile(join(dir, 'p1', 'a_b.txt'), 'utf8'), 'data')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('缺少工作区映射时报错', async () => {
  await assert.rejects(
    () =>
      restoreWorkspaceFiles({
        entries: [entry('workspaces/w1/files/a.txt', 'x')],
        pathMap: { byKey: {} },
        targetPlatform: 'linux',
      }),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.PACK_INVALID,
  )
})

test('忽略非工作区条目', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const result = await restoreWorkspaceFiles({
      entries: [entry('manifest.json', '{}'), entry('sessions/s1/x', '')],
      pathMap: { byKey: {} },
      targetPlatform: 'linux',
    })
    assert.equal(result.written.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('POSIX 源包按包内 mode 恢复文件权限（ADR-0016 B1）', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const result = await restoreWorkspaceFiles({
      entries: [
        { packPath: 'workspaces/w1/files/private.txt', data: Buffer.from('s'), mode: 0o100600 },
        { packPath: 'workspaces/w1/files/plain.txt', data: Buffer.from('p'), mode: 0o100644 },
        { packPath: 'workspaces/w1/files/run.sh', data: Buffer.from('r'), mode: 0o100755 },
      ],
      pathMap,
      targetPlatform: 'linux',
      sourcePlatform: 'linux',
    })
    assert.equal(result.modes.applied, 3)
    assert.equal(result.modes.failed, 0)
    const perms = async (name) => (await stat(join(dir, 'p1', name))).mode & 0o777
    assert.equal(await perms('private.txt'), 0o600, '0600 必须保持')
    assert.equal(await perms('plain.txt'), 0o644, '0644 必须保持')
    assert.equal(await perms('run.sh'), 0o755, '0755 必须保持')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('setuid/setgid 位不会被恢复到目标', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    await restoreWorkspaceFiles({
      entries: [
        { packPath: 'workspaces/w1/files/suid', data: Buffer.from('a'), mode: 0o104755 },
        { packPath: 'workspaces/w1/files/sgid', data: Buffer.from('b'), mode: 0o102755 },
      ],
      pathMap,
      targetPlatform: 'linux',
      sourcePlatform: 'linux',
    })
    for (const name of ['suid', 'sgid']) {
      const mode = (await stat(join(dir, 'p1', name))).mode
      assert.equal(mode & 0o777, 0o755, name + ' 只保留低 9 位')
      assert.equal(mode & 0o4000, 0, name + ' 不得带 setuid')
      assert.equal(mode & 0o2000, 0, name + ' 不得带 setgid')
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('win32 源包不按合成 mode 恢复，仅恢复 exec 位', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const result = await restoreWorkspaceFiles({
      entries: [
        { packPath: 'workspaces/w1/files/a.txt', data: Buffer.from('a'), mode: 0o100666 },
        { packPath: 'workspaces/w1/files/b.sh', data: Buffer.from('b'), mode: 0o100755 },
      ],
      pathMap,
      targetPlatform: 'linux',
      sourcePlatform: 'win32',
    })
    const defaultFileMode = 0o666 & ~process.umask()
    assert.equal((await stat(join(dir, 'p1', 'a.txt'))).mode & 0o777, defaultFileMode, '合成 0666 不得落到目标')
    assert.equal((await stat(join(dir, 'p1', 'b.sh'))).mode & 0o777, 0o755, 'exec 位规则仍然生效')
    assert.equal(result.modes.applied, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Windows 目标忽略权限位（ADR-0003）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const result = await restoreWorkspaceFiles({
      entries: [{ packPath: 'workspaces/w1/files/a.txt', data: Buffer.from('a'), mode: 0o100600 }],
      pathMap,
      targetPlatform: 'win32',
      sourcePlatform: 'linux',
    })
    assert.equal(result.modes.applied, 0)
    assert.equal((await stat(join(dir, 'p1', 'a.txt'))).mode & 0o777, 0o666 & ~process.umask())
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('目录权限两阶段恢复（ADR-0016 B2）', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const result = await restoreWorkspaceFiles({
      entries: [
        { packPath: 'workspaces/w1/files/private/', data: Buffer.alloc(0), mode: 0o40700 },
        {
          packPath: 'workspaces/w1/files/private/secret.txt',
          data: Buffer.from('s'),
          mode: 0o100600,
        },
        { packPath: 'workspaces/w1/files/shared/', data: Buffer.alloc(0), mode: 0o40755 },
        { packPath: 'workspaces/w1/files/shared/a.txt', data: Buffer.from('a'), mode: 0o100644 },
        { packPath: 'workspaces/w1/files/readonly/', data: Buffer.alloc(0), mode: 0o40500 },
        { packPath: 'workspaces/w1/files/readonly/b.txt', data: Buffer.from('b'), mode: 0o100644 },
      ],
      pathMap,
      targetPlatform: 'linux',
      sourcePlatform: 'linux',
    })
    const perms = async (name) => (await stat(join(dir, 'p1', name))).mode & 0o777
    assert.equal(await perms('private'), 0o700)
    assert.equal(await perms('shared'), 0o755)
    // 两阶段：0500 目录仍能先写入文件，最后才收紧。
    assert.equal(await perms('readonly'), 0o500)
    assert.equal(await readFile(join(dir, 'p1', 'readonly', 'b.txt'), 'utf8'), 'b')
    assert.equal(result.modes.dirsApplied, 3)
    assert.equal(result.modes.dirsFailed, 0)
  } finally {
    // POSIX 下 0500 目录内的文件无法直接 unlink，清理前先恢复写权限（macOS/Linux 通用）。
    await chmod(join(dir, 'p1', 'readonly'), 0o700).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  }
})

test('目录 setuid/setgid 位被剥离（ADR-0016 B2）', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    await restoreWorkspaceFiles({
      entries: [
        { packPath: 'workspaces/w1/files/suid-dir/', data: Buffer.alloc(0), mode: 0o104755 },
        { packPath: 'workspaces/w1/files/sgid-dir/', data: Buffer.alloc(0), mode: 0o102700 },
      ],
      pathMap,
      targetPlatform: 'linux',
      sourcePlatform: 'linux',
    })
    for (const name of ['suid-dir', 'sgid-dir']) {
      const mode = (await stat(join(dir, 'p1', name))).mode
      assert.equal(mode & 0o4000, 0, name + ' 不得带 setuid')
      assert.equal(mode & 0o2000, 0, name + ' 不得带 setgid')
    }
    assert.equal((await stat(join(dir, 'p1', 'suid-dir'))).mode & 0o777, 0o755)
    assert.equal((await stat(join(dir, 'p1', 'sgid-dir'))).mode & 0o777, 0o700)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('win32 源包跳过目录权限恢复（ADR-0016 B2）', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const result = await restoreWorkspaceFiles({
      entries: [{ packPath: 'workspaces/w1/files/d/', data: Buffer.alloc(0), mode: 0o40766 }],
      pathMap,
      targetPlatform: 'linux',
      sourcePlatform: 'win32',
    })
    assert.equal(result.modes.dirsApplied, 0)
    // 目录仍按 mkdir + umask 落盘，不套用 win32 合成 mode。
    assert.equal((await stat(join(dir, 'p1', 'd'))).mode & 0o777, 0o777 & ~process.umask())
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Windows 目标忽略目录权限（ADR-0003）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const result = await restoreWorkspaceFiles({
      entries: [{ packPath: 'workspaces/w1/files/d/', data: Buffer.alloc(0), mode: 0o40700 }],
      pathMap,
      targetPlatform: 'win32',
      sourcePlatform: 'linux',
    })
    assert.equal(result.modes.dirsApplied, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---- ADR-0020 路径安全闭环 ----

test('sanitizeRelativePath 逐段净化（ADR-0020 §1）', () => {
  // linux 不做任何改名。
  const linux = sanitizeRelativePath('dir/a?b.txt', 'linux')
  assert.equal(linux.path, 'dir/a?b.txt')
  assert.deepEqual(linux.conversions, [])

  // win32 段内非法字符替换为 `_`，且目录段同样处理。
  const win = sanitizeRelativePath('dir?x/a?b.txt', 'win32')
  assert.equal(win.path, 'dir_x/a_b.txt')
  assert.deepEqual(
    win.conversions.map((item) => item.to),
    ['dir_x', 'a_b.txt'],
  )

  // 保留名加前缀（含扩展名形式）。
  assert.equal(sanitizeRelativePath('CON.txt', 'win32').path, '_CON.txt')
  assert.equal(sanitizeRelativePath('sub/NUL', 'win32').path, 'sub/_NUL')

  // 段尾空格/点去掉。
  assert.equal(sanitizeRelativePath('a. /b ', 'win32').path, 'a/b')

  // 空段与 `..` 被丢弃（防越界）。
  assert.equal(sanitizeRelativePath('a//../b', 'linux').path, 'a/b')

  // 单段超过 255 字节截断，且不切坏多字节字符。
  const long = `${'x'.repeat(300)}.txt`
  const truncated = sanitizeRelativePath(long, 'linux')
  assert.ok(Buffer.byteLength(truncated.path, 'utf8') <= 255)
  assert.equal(truncated.conversions.length, 1)
  const cjk = sanitizeRelativePath(`${'中'.repeat(100)}.txt`, 'linux')
  assert.ok(Buffer.byteLength(cjk.path, 'utf8') <= 255)
  assert.ok(!cjk.path.includes('\uFFFD'), '截断不得切坏 UTF-8 序列')
})

test('Windows 目标对目录段做净化并保持层级（ADR-0020 §1）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const result = await restoreWorkspaceFiles({
      entries: [
        entry('workspaces/w1/files/dir?x/', ''),
        entry('workspaces/w1/files/dir?x/a?b.txt', 'data'),
      ],
      pathMap,
      targetPlatform: 'win32',
    })
    assert.equal(result.dirs.length, 1)
    assert.equal(await readFile(join(dir, 'p1', 'dir_x', 'a_b.txt'), 'utf8'), 'data')
    assert.equal(result.conversions.length, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('大小写不敏感目标上同名文件不再互相覆盖（ADR-0020 §2）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const result = await restoreWorkspaceFiles({
      entries: [
        entry('workspaces/w1/files/Report.txt', 'first'),
        entry('workspaces/w1/files/report.txt', 'second'),
      ],
      pathMap,
      targetPlatform: 'win32',
    })
    assert.equal(result.written.length, 2)
    assert.equal(await readFile(join(dir, 'p1', 'Report.txt'), 'utf8'), 'first')
    assert.equal(await readFile(join(dir, 'p1', 'report (1).txt'), 'utf8'), 'second')
    assert.equal(result.conversions.length, 1)
    assert.equal(result.conversions[0].kind, 'case-collision')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('darwin 目标同样处理大小写冲突（ADR-0020 §2）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const result = await restoreWorkspaceFiles({
      entries: [
        entry('workspaces/w1/files/A/a.txt', 'a'),
        entry('workspaces/w1/files/a/a.txt', 'b'),
      ],
      pathMap,
      targetPlatform: 'darwin',
    })
    // 第二个文件写入小写目录下的同名文件时同样追加序号，避免覆盖。
    assert.equal(result.written.length, 2)
    assert.equal(result.conversions.length, 1)
    assert.equal(result.conversions[0].kind, 'case-collision')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Windows 目标路径过长时跳过并记录（ADR-0020 §3）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const pathMap = { byKey: { w1: join(dir, 'p1') } }
    const longName = `${'x'.repeat(230)}.txt`
    const result = await restoreWorkspaceFiles({
      entries: [entry(`workspaces/w1/files/${longName}`, 'data')],
      pathMap,
      targetPlatform: 'win32',
    })
    assert.equal(result.written.length, 0)
    assert.equal(result.conversions.length, 1)
    assert.equal(result.conversions[0].kind, 'path-too-long')
    assert.equal(result.warnings.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---- G-6 3×3 跨平台权限矩阵（P-05b / P-05c / P-11 ~ P-16）----

test('hasValidShebang 纯内存 O(1) 判定（P-13）', () => {
  const valid = [
    '#!/bin/sh',
    '#!/usr/bin/env bash',
    '#!/usr/bin/env python3',
    '#! /usr/bin/node',
    '#!\t/bin/sh\n',
    '#!/bin/sh\r\necho hi\r\n',
    '#!/bin/sh\necho hi\n',
    '#!/bin/sh\n\0binary-after-first-line',
    `#!/usr/bin/${'a'.repeat(300)}`,
  ]
  for (const text of valid) {
    assert.equal(
      hasValidShebang(Buffer.from(text, 'utf8')),
      true,
      `应判定为合法 Shebang：${JSON.stringify(text.slice(0, 40))}`,
    )
  }
  const invalid = [
    '',
    '#!',
    '#!a', // 长度 < 4
    '#!/', // 长度 < 4
    '#!/bin/sh\0', // 首行含 NUL
    '#!/bin\0/sh', // 首行含 NUL
    '#!sh', // `#!` 后不是 `/`
    '#! /', // `/` 后缺解释器路径
    '#! /   \n', // `/` 后只有空白
    '#! /   \r\n',
    ' #!/bin/sh', // 前导空格
    '\uFEFF#!/bin/sh', // UTF-8 BOM
    'abc\n',
    `#!/${' '.repeat(200)}x`, // 解释器落在前 128 字节窗口之外
  ]
  for (const text of invalid) {
    assert.equal(
      hasValidShebang(Buffer.from(text, 'utf8')),
      false,
      `应判定为非法 Shebang：${JSON.stringify(text.slice(0, 40))}`,
    )
  }
  assert.equal(hasValidShebang(null), false)
  assert.equal(hasValidShebang(undefined), false)
  assert.equal(hasValidShebang('#!/bin/sh'), false, '只接受 Uint8Array/Buffer')
  assert.equal(hasValidShebang(new Uint8Array([0x23, 0x21, 0x2f, 0x62])), true, '普通 Uint8Array 同样支持')
})

test('任意 POSIX 源 → win32：不调用 chmod，ignoredOnWin32 聚合且仅一行汇总告警（P-05b）', async () => {
  for (const sourcePlatform of ['linux', 'darwin', undefined]) {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
    try {
      const calls = []
      const root = join(dir, 'p1')
      const result = await restoreWorkspaceFiles({
        entries: [
          { packPath: 'workspaces/w1/files/exec.sh', data: Buffer.from('#!/bin/sh\n'), mode: 0o100755 },
          { packPath: 'workspaces/w1/files/private.txt', data: Buffer.from('p'), mode: 0o100600 },
          { packPath: 'workspaces/w1/files/readonly.txt', data: Buffer.from('r'), mode: 0o100444 },
          { packPath: 'workspaces/w1/files/special', data: Buffer.from('s'), mode: 0o104755 },
          { packPath: 'workspaces/w1/files/plain.txt', data: Buffer.from('plain'), mode: 0o100644 },
          { packPath: 'workspaces/w1/files/inferred.sh', data: Buffer.from('#!/bin/sh\n'), mode: 0o100666 },
          { packPath: 'workspaces/w1/files/dir/', data: Buffer.alloc(0), mode: 0o40755 },
          { packPath: 'workspaces/w1/files/locked/', data: Buffer.alloc(0), mode: 0o40700 },
        ],
        pathMap: { byKey: { w1: root } },
        targetPlatform: 'win32',
        ...(sourcePlatform === undefined ? {} : { sourcePlatform }),
        fsOps: {
          chmod: async (path, mode) => {
            calls.push({ path, mode })
          },
        },
      })
      assert.equal(calls.length, 0, 'win32 目标不得调用 POSIX chmod')
      assert.equal(result.modes.applied, 0)
      assert.equal(result.modes.failed, 0)
      assert.equal(result.modes.strippedSpecialBits, 0, '特权位计入 ignoredOnWin32，不重复计入剥离计数')
      assert.equal(result.modes.dirsApplied, 0)
      assert.equal(result.modes.dirsFailed, 0)
      assert.equal(result.modes.inferredExec, 0, 'win32 目标不做 Shebang 推断')
      // exec.sh（exec）、private.txt（0600）、readonly.txt（0444）、special（特权位）、locked/（目录 0700）= 5 项
      assert.equal(result.modes.ignoredOnWin32, 5)
      assert.equal(result.warnings.length, 1, '只输出一行汇总，不逐文件刷屏')
      assert.equal(result.warnings[0], 'Windows 目标忽略 5 项 POSIX 权限（已记录）')
      assert.equal(await readFile(join(root, 'plain.txt'), 'utf8'), 'plain')
      assert.equal(await readFile(join(root, 'inferred.sh'), 'utf8'), '#!/bin/sh\n')
      assert.equal((await stat(join(root, 'dir'))).isDirectory(), true)
      assert.equal((await stat(join(root, 'locked'))).isDirectory(), true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

test('win32 源 → win32 目标不计入 ignoredOnWin32（合成 mode 不是 POSIX 权限事实，P-05b）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
  try {
    const calls = []
    const result = await restoreWorkspaceFiles({
      entries: [
        { packPath: 'workspaces/w1/files/a.txt', data: Buffer.from('a'), mode: 0o100666 },
        { packPath: 'workspaces/w1/files/b.sh', data: Buffer.from('#!/bin/sh\n'), mode: 0o100755 },
        { packPath: 'workspaces/w1/files/d/', data: Buffer.alloc(0), mode: 0o40766 },
      ],
      pathMap: { byKey: { w1: join(dir, 'p1') } },
      targetPlatform: 'win32',
      sourcePlatform: 'win32',
      fsOps: {
        chmod: async (path, mode) => {
          calls.push({ path, mode })
        },
      },
    })
    assert.equal(calls.length, 0)
    assert.equal(result.modes.ignoredOnWin32, 0)
    assert.equal(result.modes.strippedSpecialBits, 0)
    assert.equal(result.warnings.length, 0, '无 POSIX 权限语义时不输出汇总行')
    await stat(join(dir, 'p1', 'd'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test(
  'POSIX → POSIX：严格按源 mode 恢复，不做 Shebang 推断，特权位剥离并追溯（P-05c）',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
    try {
      const root = join(dir, 'p1')
      const contents = {
        f600: 'six',
        f644: 'six-four',
        f755: 'script',
        script644: '#!/bin/sh\necho keep-644\n',
        suid: 'suid',
        sgid: 'sgid',
        sticky: 'sticky',
      }
      const result = await restoreWorkspaceFiles({
        entries: [
          { packPath: 'workspaces/w1/files/f600', data: Buffer.from(contents.f600), mode: 0o100600 },
          { packPath: 'workspaces/w1/files/f644', data: Buffer.from(contents.f644), mode: 0o100644 },
          { packPath: 'workspaces/w1/files/f755', data: Buffer.from(contents.f755), mode: 0o100755 },
          {
            packPath: 'workspaces/w1/files/script644',
            data: Buffer.from(contents.script644),
            mode: 0o100644,
          },
          { packPath: 'workspaces/w1/files/suid', data: Buffer.from(contents.suid), mode: 0o104755 },
          { packPath: 'workspaces/w1/files/sgid', data: Buffer.from(contents.sgid), mode: 0o102755 },
          { packPath: 'workspaces/w1/files/sticky', data: Buffer.from(contents.sticky), mode: 0o101755 },
        ],
        pathMap: { byKey: { w1: root } },
        targetPlatform: 'linux',
        sourcePlatform: 'linux',
      })
      const modeOf = async (name) => (await stat(join(root, name))).mode & 0o7777
      assert.equal(await modeOf('f600'), 0o600)
      assert.equal(await modeOf('f644'), 0o644)
      assert.equal(await modeOf('f755'), 0o755)
      assert.equal(await modeOf('script644'), 0o644, 'POSIX → POSIX 绝不做 Shebang 推断')
      assert.equal(result.modes.inferredExec, 0)
      assert.equal(result.modes.failed, 0)
      assert.equal(result.modes.applied, 7)
      assert.equal(result.modes.strippedSpecialBits, 3)
      for (const name of ['suid', 'sgid', 'sticky']) {
        assert.equal(await modeOf(name), 0o755, name + ' 基础 9 位保留且特权位被剥离')
      }
      const stripped = result.conversions.filter((item) => item.kind === 'stripped-special-bits')
      assert.equal(stripped.length, 3)
      assert.deepEqual(stripped.map((item) => item.from).sort(), ['sgid', 'sticky', 'suid'])
      for (const item of stripped) {
        assert.equal(item.key, 'w1')
        assert.equal(item.to, item.from)
        assert.equal(item.mode, '0755')
      }
      for (const [name, text] of Object.entries(contents)) {
        assert.equal(await readFile(join(root, name), 'utf8'), text, name + ' 内容不变')
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test(
  'win32 / 未知源 → POSIX：普通文件不 chmod，带 exec 强制 0755，特权位剥离（P-11）',
  { skip: process.platform === 'win32' },
  async () => {
    for (const sourcePlatform of ['win32', undefined]) {
      const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
      try {
        const root = join(dir, 'p1')
        const calls = []
        const entries = [
          { packPath: 'workspaces/w1/files/plain.txt', data: Buffer.from('plain'), mode: 0o100666 },
          {
            packPath: 'workspaces/w1/files/exec.sh',
            data: Buffer.from('#!/bin/sh\necho exec\n'),
            mode: 0o100777,
          },
          { packPath: 'workspaces/w1/files/suid', data: Buffer.from('suid'), mode: 0o104755 },
        ]
        const result = await restoreWorkspaceFiles({
          entries,
          pathMap: { byKey: { w1: root } },
          targetPlatform: 'linux',
          ...(sourcePlatform === undefined ? {} : { sourcePlatform }),
          fsOps: {
            chmod: async (path, mode) => {
              calls.push({ path, mode })
              return chmod(path, mode)
            },
          },
        })
        const modeOf = async (name) => (await stat(join(root, name))).mode & 0o7777
        assert.equal(await modeOf('exec.sh'), 0o755, '源 0777 必须归一化为 0755')
        assert.equal((await stat(join(root, 'exec.sh'))).mode & 0o022, 0, '绝不能落成 0777')
        assert.equal(await modeOf('suid'), 0o755)
        assert.equal(result.modes.strippedSpecialBits, 1)
        assert.equal(await modeOf('plain.txt'), 0o666 & ~process.umask())
        assert.equal(result.modes.inferredExec, 0, 'exec 位来自包内源权限，不是 Shebang 推断')
        assert.equal(result.modes.applied, 2)
        assert.equal(result.modes.failed, 0)
        assert.equal(
          calls.some((call) => call.path === join(root, 'plain.txt')),
          false,
          '普通无 exec 文件不得调用 chmod',
        )
        assert.equal(calls.length, 2)
        assert.ok(
          calls.every((call) => call.mode === 0o755),
          '只施加归一化的 0755，绝不透传 0777',
        )
        for (const item of entries) {
          const name = item.packPath.slice('workspaces/w1/files/'.length)
          assert.equal(await readFile(join(root, name), 'utf8'), item.data.toString('utf8'))
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  },
)

test(
  'win32 / 未知源 → POSIX：无 exec 位的合法 Shebang 脚本推断 0755 并记录转换（P-12）',
  { skip: process.platform === 'win32' },
  async () => {
    for (const sourcePlatform of ['win32', undefined]) {
      const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
      try {
        const root = join(dir, 'p1')
        const scripts = {
          'a.sh': '#!/bin/sh\necho a\n',
          'b.sh': '#!/usr/bin/env bash\necho b\n',
          'c.py': '#! /usr/bin/python3\nprint("c")\n',
        }
        const plain = 'plain text, no shebang\n'
        const entries = [
          ...Object.entries(scripts).map(([name, text]) => ({
            packPath: `workspaces/w1/files/${name}`,
            data: Buffer.from(text),
            mode: 0o100666,
          })),
          { packPath: 'workspaces/w1/files/plain.txt', data: Buffer.from(plain), mode: 0o100666 },
        ]
        const result = await restoreWorkspaceFiles({
          entries,
          pathMap: { byKey: { w1: root } },
          targetPlatform: 'linux',
          ...(sourcePlatform === undefined ? {} : { sourcePlatform }),
        })
        for (const [name, text] of Object.entries(scripts)) {
          assert.equal((await stat(join(root, name))).mode & 0o7777, 0o755, name + ' 应推断为 0755')
          assert.equal(await readFile(join(root, name), 'utf8'), text, name + ' 字节不变（不落临时文件改写）')
        }
        assert.equal(
          (await stat(join(root, 'plain.txt'))).mode & 0o7777,
          0o666 & ~process.umask(),
        )
        assert.equal(await readFile(join(root, 'plain.txt'), 'utf8'), plain)
        assert.equal(result.modes.inferredExec, 3)
        assert.equal(result.modes.applied, 3)
        assert.equal(result.modes.failed, 0)
        const inferred = result.conversions.filter((item) => item.kind === 'inferred-shebang-exec')
        assert.equal(inferred.length, 3)
        assert.deepEqual(inferred.map((item) => item.from).sort(), ['a.sh', 'b.sh', 'c.py'])
        for (const item of inferred) {
          assert.equal(item.key, 'w1')
          assert.equal(item.to, item.from)
          assert.equal(item.mode, '0755')
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  },
)

test(
  'win32 源 → POSIX：五类非法 Shebang 样本均不赋可执行位（P-13）',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
    try {
      const root = join(dir, 'p1')
      const samples = {
        'neg-short.sh': '#!a',
        'neg-nul.sh': '#!/bin/sh\x00',
        'neg-noslash.sh': '#!sh',
        'neg-nointerp.sh': '#! /   \n',
        'neg-leading-space.sh': ' #!/bin/sh\n',
      }
      const entries = Object.entries(samples).map(([name, text]) => ({
        packPath: `workspaces/w1/files/${name}`,
        data: Buffer.from(text, 'utf8'),
        mode: 0o100666,
      }))
      const result = await restoreWorkspaceFiles({
        entries,
        pathMap: { byKey: { w1: root } },
        targetPlatform: 'linux',
        sourcePlatform: 'win32',
      })
      for (const [name, text] of Object.entries(samples)) {
        assert.equal(
          (await stat(join(root, name))).mode & 0o7777,
          0o666 & ~process.umask(),
          name + ' 不得被赋 0755',
        )
        assert.equal(await readFile(join(root, name), 'utf8'), text, name + ' 内容不变')
      }
      assert.equal(result.modes.inferredExec, 0)
      assert.equal(result.modes.applied, 0)
      assert.equal(result.modes.failed, 0)
      assert.equal(
        result.conversions.filter((item) => item.kind === 'inferred-shebang-exec').length,
        0,
      )

      // 阳性对照单独断言 inferredExec === 1。
      const positive = await restoreWorkspaceFiles({
        entries: [
          {
            packPath: 'workspaces/w1/files/pos.sh',
            data: Buffer.from('#!/bin/sh\necho pos\n'),
            mode: 0o100666,
          },
        ],
        pathMap: { byKey: { w1: join(dir, 'p2') } },
        targetPlatform: 'linux',
        sourcePlatform: 'win32',
      })
      assert.equal((await stat(join(dir, 'p2', 'pos.sh'))).mode & 0o7777, 0o755)
      assert.equal(positive.modes.inferredExec, 1)
      assert.equal(
        positive.conversions.filter((item) => item.kind === 'inferred-shebang-exec').length,
        1,
      )
      assert.equal(await readFile(join(dir, 'p2', 'pos.sh'), 'utf8'), '#!/bin/sh\necho pos\n')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test(
  'P-14：POSIX 目标覆盖只读文件——先备份，解锁 0600 写入，最终恢复 0444',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
    const root = join(dir, 'p1')
    const relative = '.git/objects/aa/obj'
    const target = join(root, '.git', 'objects', 'aa', 'obj')
    const backupRoot = join(dir, 'dsh-pack-and-go-backup')
    const backupStamp = '2026-01-02T03-04-05'
    const backupPath = join(backupRoot, backupStamp, 'workspaces', 'w1', ...relative.split('/'))
    try {
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, 'OLD')
      await chmod(target, 0o444)
      const unrelated = join(root, 'unrelated.txt')
      await writeFile(unrelated, 'KEEP')
      await chmod(unrelated, 0o640)
      const calls = []
      let backupSeenBeforeUnlock = null
      const result = await restoreWorkspaceFiles({
        entries: [
          {
            packPath: `workspaces/w1/files/${relative}`,
            data: Buffer.from('NEW'),
            mode: 0o100444,
          },
        ],
        pathMap: { byKey: { w1: root } },
        targetPlatform: 'linux',
        sourcePlatform: 'linux',
        backupRoot,
        backupStamp,
        fsOps: {
          chmod: async (path, mode) => {
            calls.push({ path, mode })
            if (path === target && backupSeenBeforeUnlock === null) {
              backupSeenBeforeUnlock = await readFile(backupPath, 'utf8').catch(() => null)
            }
            return chmod(path, mode)
          },
        },
      })
      assert.equal(backupSeenBeforeUnlock, 'OLD', '必须先 copyFile 备份旧文件，再解锁/写入')
      assert.equal(await readFile(target, 'utf8'), 'NEW', '覆盖后内容为 NEW')
      assert.equal((await stat(target)).mode & 0o7777, 0o444, 'POSIX→POSIX 最终恢复 0444')
      assert.deepEqual(
        calls.filter((call) => call.path === target).map((call) => call.mode),
        [0o600, 0o444],
      )
      assert.equal(result.backups.length, 1)
      assert.equal(result.backups[0].backupPath, backupPath)
      assert.equal(await readFile(backupPath, 'utf8'), 'OLD')
      assert.deepEqual(result.overwritten.map((item) => item.path), [target])
      assert.equal(result.modes.failed, 0)
      assert.equal((await stat(unrelated)).mode & 0o777, 0o640)
      assert.equal(await readFile(unrelated, 'utf8'), 'KEEP')
    } finally {
      await chmod(target, 0o600).catch(() => {})
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test(
  'P-14：win32 / 未知源 → POSIX 覆盖只读文件——解锁 0600 后按矩阵恢复最终 mode',
  { skip: process.platform === 'win32' },
  async () => {
    const defaultFileMode = 0o666 & ~process.umask()
    const scenarios = [
      { sourcePlatform: undefined, mode: 0o100666, expected: defaultFileMode },
      { sourcePlatform: 'win32', mode: 0o100666, expected: defaultFileMode },
      { sourcePlatform: 'linux', mode: 0o100755, expected: 0o755 },
      { sourcePlatform: 'win32', mode: 0o100755, expected: 0o755 },
    ]
    for (const scenario of scenarios) {
      const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
      const root = join(dir, 'p1')
      const target = join(root, 'ro.txt')
      try {
        await mkdir(root, { recursive: true })
        await writeFile(target, 'OLD')
        await chmod(target, 0o444)
        const backupRoot = join(dir, 'backup')
        const calls = []
        const result = await restoreWorkspaceFiles({
          entries: [
            { packPath: 'workspaces/w1/files/ro.txt', data: Buffer.from('NEW'), mode: scenario.mode },
          ],
          pathMap: { byKey: { w1: root } },
          targetPlatform: 'linux',
          ...(scenario.sourcePlatform === undefined
            ? {}
            : { sourcePlatform: scenario.sourcePlatform }),
          backupRoot,
          backupStamp: 'stamp',
          fsOps: {
            chmod: async (path, mode) => {
              calls.push({ path, mode })
              return chmod(path, mode)
            },
          },
        })
        assert.equal(await readFile(target, 'utf8'), 'NEW')
        assert.equal(await readFile(join(backupRoot, 'stamp', 'workspaces', 'w1', 'ro.txt'), 'utf8'), 'OLD')
        assert.equal((await stat(target)).mode & 0o7777, scenario.expected)
        const targetCalls = calls.filter((call) => call.path === target).map((call) => call.mode)
        assert.equal(targetCalls[0], 0o600, '写前解锁为 0600')
        assert.equal(targetCalls[targetCalls.length - 1], scenario.expected, '写后按矩阵恢复最终 mode')
        assert.equal(result.modes.failed, 0)
      } finally {
        await chmod(target, 0o600).catch(() => {})
        await rm(dir, { recursive: true, force: true })
      }
    }
  },
)

test(
  'P-14：Win32 目标覆盖 FILE_ATTRIBUTE_READONLY 文件——备份后 chmod 0666 清只读，写后保持可写',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
    const root = join(dir, 'p1')
    const target = join(root, '.git', 'objects', 'aa', 'obj')
    const backupRoot = join(dir, 'dsh-pack-and-go-backup')
    const backupStamp = '2026-01-02T03-04-05'
    try {
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, 'OLD')
      await chmod(target, 0o444) // Windows → FILE_ATTRIBUTE_READONLY；POSIX → 0444
      const result = await restoreWorkspaceFiles({
        entries: [
          {
            packPath: 'workspaces/w1/files/.git/objects/aa/obj',
            data: Buffer.from('NEW'),
            mode: 0o100444,
          },
        ],
        pathMap: { byKey: { w1: root } },
        targetPlatform: 'win32',
        sourcePlatform: 'linux',
        backupRoot,
        backupStamp,
      })
      const backupPath = join(backupRoot, backupStamp, 'workspaces', 'w1', '.git', 'objects', 'aa', 'obj')
      assert.equal(await readFile(backupPath, 'utf8'), 'OLD')
      assert.equal(await readFile(target, 'utf8'), 'NEW')
      const after = await stat(target)
      assert.notEqual(after.mode & 0o200, 0, '清除只读后的文件必须可写')
      assert.equal(result.modes.failed, 0)
      assert.equal(result.modes.strippedSpecialBits, 0)
      assert.equal(result.modes.ignoredOnWin32, 1, '源 0444 受限权限在 win32 目标聚合计入 ignoredOnWin32')
      assert.equal(result.warnings.length, 1)
      assert.equal(result.warnings[0], 'Windows 目标忽略 1 项 POSIX 权限（已记录）')
    } finally {
      await chmod(target, 0o666).catch(() => {})
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test(
  'P-15：POSIX→POSIX 合并进收紧目录——写前解锁祖先目录，写后按包内目录 mode 精确恢复',
  { skip: process.platform === 'win32' },
  async () => {
    for (const lockedMode of [0o500, 0o555]) {
      const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
      const root = join(dir, 'p1')
      const locked = join(root, 'proj', 'locked')
      const fresh = join(root, 'fresh')
      try {
        await mkdir(locked, { recursive: true })
        await writeFile(join(locked, 'old.txt'), 'OLD')
        await chmod(locked, lockedMode)
        const calls = []
        const result = await restoreWorkspaceFiles({
          entries: [
            { packPath: 'workspaces/w1/files/proj/locked/', data: Buffer.alloc(0), mode: 0o40555 },
            {
              packPath: 'workspaces/w1/files/proj/locked/new.txt',
              data: Buffer.from('NEW'),
              mode: 0o100644,
            },
            { packPath: 'workspaces/w1/files/fresh/', data: Buffer.alloc(0), mode: 0o40750 },
            { packPath: 'workspaces/w1/files/fresh/f.txt', data: Buffer.from('F'), mode: 0o100644 },
          ],
          pathMap: { byKey: { w1: root } },
          targetPlatform: 'linux',
          sourcePlatform: 'linux',
          fsOps: {
            chmod: async (path, mode) => {
              calls.push({ path, mode })
              return chmod(path, mode)
            },
          },
        })
        assert.equal(await readFile(join(locked, 'old.txt'), 'utf8'), 'OLD')
        assert.equal(await readFile(join(locked, 'new.txt'), 'utf8'), 'NEW', '收紧目录内子文件必须写入成功')
        assert.equal((await stat(locked)).mode & 0o7777, 0o555, '按包内目录 entry mode 精确恢复')
        assert.equal((await stat(fresh)).mode & 0o7777, 0o750)
        assert.equal(result.modes.dirsFailed, 0)
        assert.equal(result.modes.failed, 0)
        const lockedCalls = calls.filter((call) => call.path === locked).map((call) => call.mode)
        assert.equal(lockedCalls[0], lockedMode | 0o700, '写前先补 owner rwx')
        assert.equal(lockedCalls[lockedCalls.length - 1], 0o555, '写后按包内 mode 恢复')
        assert.ok(calls.some((call) => call.path === fresh && call.mode === 0o750))
      } finally {
        await chmod(root, 0o700).catch(() => {})
        await chmod(join(root, 'proj'), 0o700).catch(() => {})
        await chmod(locked, 0o700).catch(() => {})
        await chmod(fresh, 0o700).catch(() => {})
        await rm(dir, { recursive: true, force: true })
      }
    }
  },
)

test(
  'P-15：win32 / 未知源 → POSIX 合并进收紧目录——仅恢复目标原目录 mode，不采信合成 0766',
  { skip: process.platform === 'win32' },
  async () => {
    for (const sourcePlatform of ['win32', undefined]) {
      for (const lockedMode of [0o500, 0o555]) {
        const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
        const root = join(dir, 'p1')
        const locked = join(root, 'locked')
        const fresh = join(root, 'fresh')
        try {
          await mkdir(locked, { recursive: true })
          await writeFile(join(locked, 'old.txt'), 'OLD')
          await chmod(locked, lockedMode)
          const calls = []
          const result = await restoreWorkspaceFiles({
            entries: [
              { packPath: 'workspaces/w1/files/locked/', data: Buffer.alloc(0), mode: 0o40766 },
              {
                packPath: 'workspaces/w1/files/locked/new.txt',
                data: Buffer.from('NEW'),
                mode: 0o100666,
              },
              { packPath: 'workspaces/w1/files/fresh/', data: Buffer.alloc(0), mode: 0o40766 },
              { packPath: 'workspaces/w1/files/fresh/f.txt', data: Buffer.from('F'), mode: 0o100666 },
            ],
            pathMap: { byKey: { w1: root } },
            targetPlatform: 'linux',
            ...(sourcePlatform === undefined ? {} : { sourcePlatform }),
            fsOps: {
              chmod: async (path, mode) => {
                calls.push({ path, mode })
                return chmod(path, mode)
              },
            },
          })
          assert.equal(await readFile(join(locked, 'old.txt'), 'utf8'), 'OLD')
          assert.equal(await readFile(join(locked, 'new.txt'), 'utf8'), 'NEW', '收紧目录内子文件必须写入成功')
          assert.equal((await stat(locked)).mode & 0o7777, lockedMode, '仅恢复目标原目录 mode')
          assert.notEqual((await stat(locked)).mode & 0o7777, 0o766, '绝不施加包内合成 0766')
          assert.equal(
            (await stat(fresh)).mode & 0o777,
            0o777 & ~process.umask(),
            '新建目录保持默认 mode，不 chmod',
          )
          assert.equal((await stat(join(fresh, 'f.txt'))).mode & 0o777, 0o666 & ~process.umask())
          assert.equal(result.modes.dirsFailed, 0)
          assert.equal(result.modes.failed, 0)
          assert.ok(result.modes.dirsApplied >= 1, '解锁过的已存在目录必须被恢复')
          const lockedCalls = calls.filter((call) => call.path === locked).map((call) => call.mode)
          assert.equal(lockedCalls[0], lockedMode | 0o700, '写前先补 owner rwx')
          assert.equal(lockedCalls[lockedCalls.length - 1], lockedMode, '写后仅恢复原 mode')
          assert.ok(calls.every((call) => call.mode !== 0o766), '绝不施加合成 0766')
          assert.ok(!calls.some((call) => call.path === fresh), '新建目录不得 chmod')
        } finally {
          await chmod(root, 0o700).catch(() => {})
          await chmod(locked, 0o700).catch(() => {})
          await chmod(fresh, 0o700).catch(() => {})
          await rm(dir, { recursive: true, force: true })
        }
      }
    }
  },
)

test(
  'P-15：targetRoot 自身收紧时同样写前解锁、写后恢复原 mode',
  { skip: process.platform === 'win32' },
  async () => {
    for (const sourcePlatform of ['linux', 'win32']) {
      const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
      const root = join(dir, 'p1')
      try {
        await mkdir(root, { recursive: true })
        await chmod(root, 0o500)
        const calls = []
        const result = await restoreWorkspaceFiles({
          entries: [
            {
              packPath: 'workspaces/w1/files/a.txt',
              data: Buffer.from('A'),
              mode: sourcePlatform === 'linux' ? 0o100644 : 0o100666,
            },
          ],
          pathMap: { byKey: { w1: root } },
          targetPlatform: 'linux',
          sourcePlatform,
          fsOps: {
            chmod: async (path, mode) => {
              calls.push({ path, mode })
              return chmod(path, mode)
            },
          },
        })
        assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'A')
        assert.equal((await stat(root)).mode & 0o7777, 0o500, '收紧的 targetRoot 最终恢复原 mode')
        assert.deepEqual(
          calls.filter((call) => call.path === root).map((call) => call.mode),
          [0o700, 0o500],
        )
        assert.equal(result.modes.dirsFailed, 0)
      } finally {
        await chmod(root, 0o700).catch(() => {})
        await rm(dir, { recursive: true, force: true })
      }
    }
  },
)

test(
  'P-16：POSIX 源——chmod EPERM 定向失败不中止，failed/dirsFailed 精确计数且告警含相对路径',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
    const root = join(dir, 'p1')
    const alpha = join(root, 'alpha')
    const beta = join(root, 'beta')
    const failFile = join(alpha, 'one.txt')
    try {
      const entries = [
        { packPath: 'workspaces/w1/files/alpha/', data: Buffer.alloc(0), mode: 0o40700 },
        { packPath: 'workspaces/w1/files/alpha/one.txt', data: Buffer.from('ONE'), mode: 0o100755 },
        { packPath: 'workspaces/w1/files/beta/', data: Buffer.alloc(0), mode: 0o40750 },
        { packPath: 'workspaces/w1/files/beta/two.txt', data: Buffer.from('TWO'), mode: 0o100600 },
      ]
      let fileThrew = false
      let dirThrew = false
      const result = await restoreWorkspaceFiles({
        entries,
        pathMap: { byKey: { w1: root } },
        targetPlatform: 'linux',
        sourcePlatform: 'linux',
        fsOps: {
          chmod: async (path, mode) => {
            if (path === failFile && !fileThrew) {
              fileThrew = true
              const error = new Error('injected EPERM')
              error.code = 'EPERM'
              throw error
            }
            if (path === alpha && !dirThrew) {
              dirThrew = true
              const error = new Error('injected EPERM')
              error.code = 'EPERM'
              throw error
            }
            return chmod(path, mode)
          },
        },
      })
      assert.equal(fileThrew, true)
      assert.equal(dirThrew, true)
      // 导入不中止：受影响文件仍按最终字节落盘，目录可访问。
      assert.equal(await readFile(failFile, 'utf8'), 'ONE')
      assert.equal(await readFile(join(beta, 'two.txt'), 'utf8'), 'TWO')
      assert.equal((await stat(join(beta, 'two.txt'))).mode & 0o7777, 0o600)
      assert.equal((await stat(beta)).mode & 0o7777, 0o750)
      assert.equal((await stat(alpha)).isDirectory(), true)
      assert.ok((await stat(alpha)).mode & 0o400, '失败目录仍可访问')
      // 成功条目计数不含失败项。
      assert.equal(result.modes.failed, 1)
      assert.equal(result.modes.applied, 1)
      assert.equal(result.modes.dirsFailed, 1)
      assert.equal(result.modes.dirsApplied, 1)
      assert.equal(result.written.length, 2)
      assert.ok(
        result.warnings.some((line) => line === '权限位恢复失败：alpha/one.txt'),
        '告警必须包含失败文件的相对路径',
      )
      assert.ok(
        result.warnings.some((line) => line === '目录权限恢复失败：alpha'),
        '告警必须包含失败目录的相对路径',
      )
      assert.equal(result.warnings.filter((line) => line.startsWith('权限位恢复失败')).length, 1)
      assert.equal(result.warnings.filter((line) => line.startsWith('目录权限恢复失败')).length, 1)

      // 重试：修复后再次导入，内容不重复不追加，权限恢复到位。
      const retry = await restoreWorkspaceFiles({
        entries,
        pathMap: { byKey: { w1: root } },
        targetPlatform: 'linux',
        sourcePlatform: 'linux',
      })
      assert.equal(retry.modes.failed, 0)
      assert.equal(retry.modes.dirsFailed, 0)
      assert.equal(await readFile(failFile, 'utf8'), 'ONE')
      assert.equal((await stat(failFile)).mode & 0o7777, 0o755)
      assert.equal((await stat(alpha)).mode & 0o7777, 0o700)
      assert.equal(await readFile(join(beta, 'two.txt'), 'utf8'), 'TWO')
    } finally {
      await chmod(root, 0o700).catch(() => {})
      await chmod(alpha, 0o700).catch(() => {})
      await chmod(beta, 0o700).catch(() => {})
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test(
  'P-16：win32 源——Shebang/exec 权限施加与收紧目录恢复的 EPERM 定向失败降级为告警',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-ws-'))
    const root = join(dir, 'p1')
    const lock1 = join(root, 'lock1')
    const lock2 = join(root, 'lock2')
    const failFile = join(lock1, 'a.sh')
    try {
      await mkdir(lock1, { recursive: true })
      await mkdir(lock2, { recursive: true })
      await writeFile(join(lock1, 'old.txt'), 'OLD1')
      await writeFile(join(lock2, 'old.txt'), 'OLD2')
      await chmod(lock1, 0o500)
      await chmod(lock2, 0o555)
      let fileThrew = false
      let dirThrew = false
      const calls = []
      const result = await restoreWorkspaceFiles({
        entries: [
          { packPath: 'workspaces/w1/files/lock1/', data: Buffer.alloc(0), mode: 0o40766 },
          {
            packPath: 'workspaces/w1/files/lock1/a.sh',
            data: Buffer.from('#!/bin/sh\necho a\n'),
            mode: 0o100666,
          },
          { packPath: 'workspaces/w1/files/lock2/', data: Buffer.alloc(0), mode: 0o40766 },
          {
            packPath: 'workspaces/w1/files/lock2/b.sh',
            data: Buffer.from('#!/bin/sh\necho b\n'),
            mode: 0o100755,
          },
        ],
        pathMap: { byKey: { w1: root } },
        targetPlatform: 'linux',
        sourcePlatform: 'win32',
        fsOps: {
          chmod: async (path, mode) => {
            calls.push({ path, mode })
            if (path === failFile && !fileThrew) {
              fileThrew = true
              const error = new Error('injected EPERM')
              error.code = 'EPERM'
              throw error
            }
            if (path === lock1 && mode === 0o500 && !dirThrew) {
              dirThrew = true
              const error = new Error('injected EPERM')
              error.code = 'EPERM'
              throw error
            }
            return chmod(path, mode)
          },
        },
      })
      assert.equal(fileThrew, true, 'Shebang 赋权同样被注入 EPERM')
      assert.equal(dirThrew, true, '目录恢复阶段第一次 chmod 被注入 EPERM')
      assert.equal(await readFile(failFile, 'utf8'), '#!/bin/sh\necho a\n', 'chmod 失败不影响最终字节落盘')
      assert.equal(await readFile(join(lock1, 'old.txt'), 'utf8'), 'OLD1')
      assert.equal(await readFile(join(lock2, 'b.sh'), 'utf8'), '#!/bin/sh\necho b\n')
      assert.equal(
        (await stat(failFile)).mode & 0o7777,
        0o666 & ~process.umask(),
        'Shebang 赋权失败时保持默认 mode，不赋 0755',
      )
      assert.equal((await stat(join(lock2, 'b.sh'))).mode & 0o7777, 0o755, 'exec 位文件仍按矩阵施加 0755')
      assert.equal(result.modes.failed, 1)
      assert.equal(result.modes.inferredExec, 0)
      assert.equal(result.modes.applied, 1)
      assert.equal(result.modes.strippedSpecialBits, 0, 'win32 源不剥离特权位')
      assert.equal(result.modes.dirsFailed, 1)
      assert.equal(result.modes.dirsApplied, 1)
      assert.equal(result.modes.ignoredOnWin32, 0)
      assert.equal(result.warnings.filter((line) => line.startsWith('权限位恢复失败')).length, 1)
      assert.ok(result.warnings.includes('权限位恢复失败：lock1/a.sh'))
      assert.ok(result.warnings.includes('目录权限恢复失败：lock1'))
      // lock1 恢复失败仍可访问（保持解锁后的 0700）；lock2 精确恢复原 0555。
      assert.equal((await stat(lock1)).isDirectory(), true)
      assert.ok((await stat(lock1)).mode & 0o700, 'lock1 仍可访问')
      assert.equal((await stat(lock2)).mode & 0o7777, 0o555)
      // 写前解锁成功：lock1 0500→0700，lock2 0555→0755；写后仅恢复目标原 mode，绝不施加合成 0766。
      assert.deepEqual(calls.filter((call) => call.path === lock1).map((call) => call.mode), [0o700, 0o500])
      assert.deepEqual(calls.filter((call) => call.path === lock2).map((call) => call.mode), [0o755, 0o555])
      assert.ok(calls.every((call) => call.mode !== 0o766))
    } finally {
      await chmod(root, 0o700).catch(() => {})
      await chmod(lock1, 0o700).catch(() => {})
      await chmod(lock2, 0o700).catch(() => {})
      await rm(dir, { recursive: true, force: true })
    }
  },
)
