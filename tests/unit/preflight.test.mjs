import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, writeFile, readdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  classifyEntry,
  detectCaseCollisions,
  sanitizeWindowsName,
  preflightWorkspace,
  preflightFromScanEntries,
} from '../../src/core/preflight.js'
import { scanWorkspace } from '../../src/core/scan.js'
import { ERROR_CODES, MoverError } from '../../src/core/errors.js'

const win32 = { targetPlatform: 'win32', rootPath: 'C:\\work\\proj' }
const linux = { targetPlatform: 'linux', rootPath: '/home/me/proj' }

test('非法文件名字符（Windows）', () => {
  const risks = classifyEntry({ name: 'a?b.txt', relPath: 'a?b.txt', isDirectory: false }, win32)
  assert.equal(risks.length, 1)
  assert.equal(risks[0].kind, 'invalid-name')
  assert.equal(risks[0].suggestion, 'a_b.txt')
})

test('Windows 保留名', () => {
  const risks = classifyEntry({ name: 'CON.txt', relPath: 'CON.txt', isDirectory: false }, win32)
  assert.equal(risks[0].kind, 'reserved-name')
  assert.equal(risks[0].suggestion, '_CON.txt')
})

test('结尾点或空格（Windows）', () => {
  const risks = classifyEntry({ name: 'name. ', relPath: 'name. ', isDirectory: false }, win32)
  assert.equal(risks[0].kind, 'trailing-dot-space')
})

test('路径长度（Windows）', () => {
  const risks = classifyEntry(
    { name: 'f.txt', relPath: 'a'.repeat(260), isDirectory: false },
    win32,
  )
  assert.ok(risks.some((risk) => risk.kind === 'path-length'))
})

test('符号链接风险（任意目标）', () => {
  const risks = classifyEntry(
    { name: 'link', relPath: 'link', isSymlink: true, isDirectory: false },
    linux,
  )
  assert.equal(risks.length, 1)
  assert.equal(risks[0].kind, 'symlink')
})

test('可执行位（Windows 目标）', () => {
  const risks = classifyEntry(
    { name: 'run.sh', relPath: 'run.sh', isDirectory: false, mode: 0o755 },
    win32,
  )
  assert.ok(risks.some((risk) => risk.kind === 'permission'))
})

test('非 Windows 目标不报 Windows 专属风险', () => {
  const risks = classifyEntry(
    { name: 'a?b.txt', relPath: 'a?b.txt', isDirectory: false, mode: 0o755 },
    linux,
  )
  assert.deepEqual(risks, [])
})

test('sanitizeWindowsName 生成安全建议', () => {
  assert.equal(sanitizeWindowsName('a?b.txt'), 'a_b.txt')
  assert.equal(sanitizeWindowsName('CON.txt'), '_CON.txt')
  assert.equal(sanitizeWindowsName('name. '), 'name')
  assert.equal(sanitizeWindowsName('   '), '_')
})

test('大小写冲突检测', () => {
  const collisions = detectCaseCollisions([
    { dir: '', name: 'a.txt' },
    { dir: '', name: 'A.txt' },
    { dir: 'sub', name: 'b.txt' },
    { dir: 'sub', name: 'B.txt' },
    { dir: '', name: 'c.txt' },
  ])
  assert.equal(collisions.length, 2)
  const keys = collisions.map((c) => c.names.join(',')).sort()
  assert.deepEqual(keys, ['A.txt,a.txt', 'B.txt,b.txt'])
})

test('preflightWorkspace 返回可序列化报告', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-preflight-'))
  try {
    await writeFile(join(dir, 'a.txt'), 'hello')
    await mkdir(join(dir, 'sub'))
    await writeFile(join(dir, 'sub', 'b.bin'), 'abc')
    const report = await preflightWorkspace(dir, 'linux')
    assert.equal(report.scannedFiles, 2)
    assert.equal(report.scannedDirs, 1)
    assert.equal(report.totalBytes, 8)
    assert.deepEqual(report.risks, [])
    assert.equal(report.summary.invalidName, 0)
    assert.doesNotThrow(() => JSON.stringify(report))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('preflightWorkspace 拒绝非法平台与不存在的目录', async () => {
  await assert.rejects(
    () => preflightWorkspace('/tmp', 'plan9'),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.PREFLIGHT_INVALID,
  )
  await assert.rejects(
    () => preflightWorkspace('Z:\\no-such-dsh-pack-and-go-dir', 'linux'),
    (error) => error instanceof MoverError && error.code === ERROR_CODES.PREFLIGHT_INVALID,
  )
})

test('preflightFromScanEntries 纯内存分类且不访问磁盘', () => {
  const scanResult = {
    // 该 root 并不存在：若实现访问磁盘就会失败
    root: 'C:\\work\\proj',
    entries: [
      { relPath: 'a?b.txt', name: 'a?b.txt', isDir: false, isSymlink: false, mode: 0o100644, size: 1 },
      { relPath: 'CON.txt', name: 'CON.txt', isDir: false, isSymlink: false, mode: 0o100644, size: 1 },
      { relPath: 'trail. ', name: 'trail. ', isDir: false, isSymlink: false, mode: 0o100644, size: 1 },
      { relPath: 'sub', name: 'sub', isDir: true, isSymlink: false, mode: 0o040755, size: 0 },
      { relPath: 'sub/run.sh', name: 'run.sh', isDir: false, isSymlink: false, mode: 0o100755, size: 2 },
      { relPath: 'sub/A.txt', name: 'A.txt', isDir: false, isSymlink: false, mode: 0o100644, size: 1 },
      { relPath: 'sub/a.txt', name: 'a.txt', isDir: false, isSymlink: false, mode: 0o100644, size: 1 },
      { relPath: 'link', name: 'link', isDir: false, isSymlink: true, mode: 0o120666, size: 3 },
      {
        relPath: 'a'.repeat(260),
        name: 'a'.repeat(260),
        isDir: false,
        isSymlink: false,
        mode: 0o100644,
        size: 1,
      },
    ],
  }

  const report = preflightFromScanEntries(scanResult, 'win32')
  assert.equal(report.root, scanResult.root)
  assert.equal(report.targetPlatform, 'win32')
  assert.equal(report.scannedFiles, 8)
  assert.equal(report.scannedDirs, 1)
  assert.equal(report.totalBytes, 11)
  assert.deepEqual(report.summary, {
    invalidName: 1,
    reservedName: 1,
    trailingDotSpace: 1,
    caseCollision: 1,
    pathLength: 1,
    symlink: 1,
    permission: 1,
  })
  assert.ok(
    report.risks.some((risk) => risk.kind === 'case-collision' && risk.path === 'sub/A.txt | a.txt'),
  )
  assert.ok(report.risks.some((risk) => risk.kind === 'path-length'))
  assert.doesNotThrow(() => JSON.stringify(report))

  const linuxReport = preflightFromScanEntries(scanResult, 'linux')
  assert.equal(linuxReport.summary.invalidName, 0)
  assert.equal(linuxReport.summary.reservedName, 0)
  assert.equal(linuxReport.summary.trailingDotSpace, 0)
  assert.equal(linuxReport.summary.caseCollision, 0)
  assert.equal(linuxReport.summary.permission, 0)
  assert.equal(linuxReport.summary.symlink, 1)
})

test('preflightFromScanEntries 拒绝非法平台与缺失 entries', () => {
  const isInvalid = (error) =>
    error instanceof MoverError && error.code === ERROR_CODES.PREFLIGHT_INVALID
  assert.throws(() => preflightFromScanEntries({ entries: [] }, 'plan9'), isInvalid)
  assert.throws(() => preflightFromScanEntries(null, 'linux'), isInvalid)
  assert.throws(() => preflightFromScanEntries({}, 'linux'), isInvalid)
})

test('preflightFromScanEntries 与 preflightWorkspace 在普通/风险名夹具上深度一致', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-preflight-parity-'))
  try {
    await writeFile(join(dir, 'ok.txt'), 'hi')
    await mkdir(join(dir, 'sub'))
    await writeFile(join(dir, 'sub', 'b.bin'), 'abc')
    // 仅在当前平台允许时创建这些名字（Windows 不允许 ?、尾点空格、保留名）
    for (const name of ['a?b.txt', 'CON.txt', 'trail. ', 'A.txt', 'a.txt']) {
      try {
        await writeFile(join(dir, name), 'x')
      } catch {
        // 平台拒绝该文件名时跳过
      }
    }
    const names = await readdir(dir)
    const scan = await scanWorkspace(dir)
    for (const platform of ['win32', 'darwin', 'linux']) {
      const inMemory = preflightFromScanEntries(scan, platform)
      const onDisk = await preflightWorkspace(dir, platform)
      assert.deepEqual(inMemory, onDisk, `platform ${platform}`)
    }
    if (names.includes('a?b.txt')) {
      assert.ok(preflightFromScanEntries(scan, 'win32').risks.some((r) => r.kind === 'invalid-name'))
    }
    if (names.includes('A.txt') && names.includes('a.txt')) {
      assert.ok(preflightFromScanEntries(scan, 'win32').risks.some((r) => r.kind === 'case-collision'))
      assert.equal(preflightFromScanEntries(scan, 'linux').summary.caseCollision, 0)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('preflightFromScanEntries 与 preflightWorkspace 在符号链接夹具上深度一致', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-preflight-link-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-preflight-outside-'))
  try {
    await writeFile(join(dir, 'target.txt'), 'x')
    await mkdir(join(dir, 'real'))
    await writeFile(join(dir, 'real', 'inner.txt'), 'y')
    await writeFile(join(outside, 'secret.txt'), 'z')
    let created = 0
    let fileLinked = false
    try {
      await symlink(join(dir, 'real'), join(dir, 'linkdir'), 'dir')
      created += 1
    } catch {}
    try {
      await symlink(join(dir, 'target.txt'), join(dir, 'linkfile'), 'file')
      created += 1
      fileLinked = true
    } catch {}
    try {
      await symlink(join(outside, 'secret.txt'), join(dir, 'escape.txt'), 'file')
      created += 1
    } catch {}
    try {
      await symlink(join(dir, 'missing.txt'), join(dir, 'broken.txt'), 'file')
      created += 1
    } catch {}
    if (created === 0) return // 平台无法创建符号链接时跳过

    const scan = await scanWorkspace(dir)
    for (const platform of ['win32', 'darwin', 'linux']) {
      const inMemory = preflightFromScanEntries(scan, platform)
      const onDisk = await preflightWorkspace(dir, platform)
      assert.deepEqual(inMemory, onDisk, `platform ${platform}`)
    }
    if (fileLinked) {
      assert.ok(
        preflightFromScanEntries(scan, 'linux').risks.some(
          (risk) => risk.kind === 'symlink' && risk.path === 'linkfile',
        ),
      )
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('preflightFromScanEntries 只基于扫描条目（被排除目录不进入报告）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pack-and-go-preflight-excluded-'))
  try {
    await writeFile(join(dir, 'keep.txt'), 'k')
    await mkdir(join(dir, 'node_modules'))
    await writeFile(join(dir, 'node_modules', 'dep.txt'), 'd')
    const scan = await scanWorkspace(dir)

    const report = preflightFromScanEntries(scan, 'win32')
    assert.equal(report.scannedFiles, 1)
    assert.ok(report.risks.every((risk) => !risk.path.startsWith('node_modules')))

    // 磁盘遍历（full）保持完整覆盖；Host 接入后改用内存预检，不重复扫描磁盘
    const diskReport = await preflightWorkspace(dir, 'win32')
    assert.equal(diskReport.scannedFiles, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
