#!/usr/bin/env node
/**
 * 防线 ② 源绑定金丝雀残留扫描 + 防线 ③ DSH_HOME 落盘文件差集（零依赖）。
 *
 * 输入是一个带 `.dsh-e2e-marker` 的一次性隔离 DSH_HOME；绝不读取用户真实 ~/.dsh。
 *   - 防线 ②（scanSourceResidue）：解码 sessions/**\/session.v*.jsonl(.zstd) 与 .jsonl，
 *     做结构化硬规则校验（header.cwd / 项目目录键 / workspace-root data.host /
 *     deliverables 相对路径 / 结构化 cwd / 最终 permission preset / storages/workspace.json），
 *     再对每条会话事件（含未知新事件类型）的全部结构化字段递归搜索 canary / canaryHost，
 *     仅跳过显式 VERBATIM 历史文本载荷白名单；可选正向断言历史正文仍保留金丝雀。
 *   - 防线 ③（scanDshHomeFootprint）：递归枚举 <home> 下所有文件并按 SPEC §1.2.2 / §1.2.5 归类为
 *     packedSurface / boundaryExcluded / ignored（--ignore-rel 测试暂存）/ unclassifiedFiles。
 *
 * 退出码：0 全通过；1 检出源残留或未归类落盘文件；2 参数 / 安全门禁 / 执行错误。
 * stdout 最后一行输出紧凑 JSON 报告；过程日志走 stderr。
 *
 * 用法：
 *   node scripts/compat/audit-runtime-home.mjs --home <dir> [--target-root <dir>]
 *     [--canary <str>] [--canary-host <str>] [--expect-verbatim-canary] [--same-platform]
 *     [--ignore-rel <comma-list>] [--allow-open-gaps <comma-list>]
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { scanFrames } from '../../src/core/zstd-frames.js'
import { projectKey } from '../../src/core/paths.js'
import { parseSpecContextTables } from './audit-context.mjs'

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DEFAULT_SPEC = path.join(ROOT, 'docs', 'SPEC.md')
const ALLOWED_GAPS = Object.freeze(['G-1', 'G-2', 'G-3', 'G-4'])
const G1_NOTE = 'G-1 过渡期豁免：same-platform 导入暂保留源机 permission preset=auto，非静默忽略'

/** 整个事件正文属于 VERBATIM 历史文本、不做结构化金丝雀搜索的事件类型。 */
const VERBATIM_EVENT_TYPES = new Set([
  'user/message',
  'assistant/message',
  'system/message',
  'developer/message',
  'assistant/attempt',
  'agent/inbox/spliced',
  'compaction/summary',
  'session/title',
])

const isWin = process.platform === 'win32'
const normForCompare = (value) => (isWin ? value.toLowerCase() : value)

/**
 * 硬安全门禁：目录必须存在、必须含 `.dsh-e2e-marker` 文件、解析后的路径不得是用户默认 `~/.dsh`。
 * 不满足则抛错（CLI 映射为退出码 2），在任何内容读取之前执行。
 * @param {string} home
 * @returns {{ home: string, marker: string }}
 */
export function assertIsolatedDshHome(home) {
  if (typeof home !== 'string' || home.trim() === '') throw new Error('缺少 --home（一次性隔离 DSH_HOME 目录）')
  const resolved = path.resolve(home)
  const defaultHome = path.resolve(os.homedir(), '.dsh')
  if (normForCompare(resolved) === normForCompare(defaultHome)) {
    throw new Error(`安全门禁拒绝：${resolved} 是用户默认 ~/.dsh，绝不允许读取`)
  }
  let stat
  try {
    stat = fs.statSync(resolved)
  } catch {
    throw new Error(`安全门禁拒绝：目录不存在 ${resolved}`)
  }
  if (!stat.isDirectory()) throw new Error(`安全门禁拒绝：不是目录 ${resolved}`)
  // 若真实 ~/.dsh 存在，再用 realpath 阻止通过符号链接/junction 别名指向它
  try {
    const realDefault = fs.realpathSync(defaultHome)
    const realResolved = fs.realpathSync(resolved)
    if (normForCompare(realResolved) === normForCompare(realDefault)) {
      throw new Error(`安全门禁拒绝：${resolved} 解析后指向用户默认 ~/.dsh（${realResolved}）`)
    }
  } catch (error) {
    if (String(error?.message ?? '').includes('安全门禁拒绝')) throw error
    // 默认 ~/.dsh 不存在时无需 realpath 比较
  }
  const marker = path.join(resolved, '.dsh-e2e-marker')
  let markerStat = null
  try {
    markerStat = fs.lstatSync(marker)
  } catch {
    markerStat = null
  }
  if (!markerStat || !markerStat.isFile()) {
    throw new Error(`安全门禁拒绝：${resolved} 缺少 .dsh-e2e-marker 文件，拒绝读取任何内容`)
  }
  return { home: resolved, marker }
}

function toPosix(rel) {
  return rel.split(path.sep).join('/')
}

function listFilesRecursive(root) {
  const result = []
  const walk = (dir) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else result.push(full)
    }
  }
  walk(root)
  return result
}

// ---------------------------------------------------------------------------
// 防线 ②：源绑定金丝雀残留扫描
// ---------------------------------------------------------------------------

function decodeSessionFile(filePath) {
  const raw = fs.readFileSync(filePath)
  let text
  if (filePath.endsWith('.zstd')) {
    const frames = scanFrames(raw)
    let joined = ''
    for (const frame of frames) {
      joined += zlib.zstdDecompressSync(raw.subarray(frame.start, frame.end)).toString('utf8')
    }
    text = joined
  } else {
    text = raw.toString('utf8')
  }
  const records = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length > 0) records.push(JSON.parse(trimmed))
  }
  return records
}

function isVerbatimEvent(eventType) {
  return VERBATIM_EVENT_TYPES.has(eventType) || String(eventType).startsWith('command/')
}

/** 事件内被白名单跳过的结构化载荷根（相对事件根的点路径）。返回该路径的父级深度判断。 */
function verbatimPayloadPrefix(eventType, fieldPath) {
  if (eventType === 'tool/call' && (fieldPath === 'data.arguments' || fieldPath.startsWith('data.arguments.'))) return 'data.arguments'
  if (eventType === 'tool/result' && (fieldPath === 'data.message' || fieldPath.startsWith('data.message.'))) return 'data.message'
  if (String(eventType).startsWith('tool/ptc-dispatch')) {
    for (const prefix of ['data.arguments', 'data.content']) {
      if (fieldPath === prefix || fieldPath.startsWith(`${prefix}.`)) return prefix
    }
  }
  return null
}

function childPath(parent, key) {
  return parent ? `${parent}.${key}` : key
}

function arrayPath(parent, index) {
  return `${parent}[${index}]`
}

/**
 * 递归搜索单个 JSON 值中的金丝雀字符串（仅字符串叶子）。
 * @param {unknown} value
 * @param {string} fieldPath
 * @param {(value:string, fieldPath:string)=>void} visit
 */
function walkStrings(value, fieldPath, visit) {
  if (typeof value === 'string') {
    visit(value, fieldPath)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkStrings(item, arrayPath(fieldPath, index), visit))
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) walkStrings(child, childPath(fieldPath, key), visit)
  }
}

function stringifyForVerbatim(value) {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

/**
 * 防线 ②：扫描一次性 DSH_HOME 的会话与 storages/workspace.json。
 * @param {{ home?: string, dshHome?: string, canary?: string, canaryHost?: string, expectVerbatimCanary?: boolean,
 *   samePlatform?: boolean, allowOpenGaps?: string[] }} options
 */
export function scanSourceResidue(options = {}) {
  const { home } = assertIsolatedDshHome(options.home ?? options.dshHome)
  const canary = typeof options.canary === 'string' && options.canary.length > 0 ? options.canary : null
  const canaryHost = typeof options.canaryHost === 'string' && options.canaryHost.length > 0 ? options.canaryHost : null
  const expectVerbatimCanary = options.expectVerbatimCanary === true
  const samePlatform = options.samePlatform === true
  const allowOpenGaps = [...(options.allowOpenGaps ?? [])]
  if (expectVerbatimCanary && !canary) throw new Error('--expect-verbatim-canary 需要同时提供 --canary')

  const residues = []
  const violations = []
  const exemptedGaps = []
  const sessions = []
  const verbatimHits = []
  const needleList = [canary, canaryHost].filter((v, i, a) => typeof v === 'string' && v.length > 0 && a.indexOf(v) === i)

  const addViolation = (sessionId, seq, eventType, code, detail) => {
    violations.push({ sessionId, seq, eventType, code, detail })
  }

  const sessionsRoot = path.join(home, 'sessions')
  const sessionFiles = fs.existsSync(sessionsRoot)
    ? listFilesRecursive(sessionsRoot).filter((file) => /^session\.v\d+\.jsonl(?:\.zstd)?$/.test(path.basename(file)))
    : []

  const scanEventForCanary = (sessionId, seq, eventType, event, fieldPrefix) => {
    if (isVerbatimEvent(eventType)) {
      const text = stringifyForVerbatim(event)
      if (canary && text.includes(canary)) verbatimHits.push({ sessionId, seq, eventType, fieldPath: '(verbatim)' })
      return
    }
    const visit = (value, fieldPath) => {
      for (const needle of needleList) {
        if (value.includes(needle)) {
          residues.push({
            sessionId,
            seq: seq ?? null,
            eventType,
            fieldPath: fieldPrefix ? `${fieldPrefix}.${fieldPath}` : fieldPath,
            value: value.length > 400 ? `${value.slice(0, 400)}…` : value,
          })
        }
      }
    }
    const walk = (value, localPath) => {
      if (typeof value === 'string') {
        const prefix = verbatimPayloadPrefix(eventType, localPath)
        if (prefix) {
          if (canary && value.includes(canary)) verbatimHits.push({ sessionId, seq, eventType, fieldPath: localPath })
          return
        }
        visit(value, localPath)
        return
      }
      if (Array.isArray(value)) {
        value.forEach((item, index) => walk(item, arrayPath(localPath, index)))
        return
      }
      if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) walk(child, childPath(localPath, key))
      }
    }
    walk(event, '')
  }

  for (const file of sessionFiles) {
    const rel = toPosix(path.relative(sessionsRoot, file))
    let records
    try {
      records = decodeSessionFile(file)
    } catch (error) {
      addViolation(null, null, null, 'session-decode-error', { file: `sessions/${rel}`, message: String(error?.message ?? error) })
      continue
    }
    const header = records[0] && records[0].type === 'session' ? records[0] : records[0]
    if (!header || typeof header !== 'object') {
      addViolation(null, null, null, 'session-header-missing', { file: `sessions/${rel}` })
      continue
    }
    const sessionId = typeof header.id === 'string' && header.id ? header.id : path.basename(path.dirname(file))
    const events = records.slice(1)
    sessions.push(sessionId)

    // --- 结构化硬规则：header.cwd ---
    const cwd = header.cwd
    if (typeof cwd !== 'string' || cwd.length === 0) {
      addViolation(sessionId, null, 'session', 'header-cwd-missing', { cwd: cwd ?? null, file: `sessions/${rel}` })
    } else {
      if (!path.isAbsolute(cwd)) {
        addViolation(sessionId, null, 'session', 'header-cwd-not-absolute', { cwd })
      } else {
        let isDir = false
        try {
          isDir = fs.statSync(cwd).isDirectory()
        } catch {
          isDir = false
        }
        if (!isDir) addViolation(sessionId, null, 'session', 'header-cwd-nonexistent', { cwd })
      }
      // --- 结构化硬规则：磁盘项目目录键 = projectKey(header.cwd) ---
      const segments = rel.split('/')
      if (segments.length < 3) {
        addViolation(sessionId, null, 'session', 'session-path-layout', { rel: `sessions/${rel}` })
      } else {
        let expectedKey = null
        try {
          expectedKey = projectKey(cwd)
        } catch (error) {
          addViolation(sessionId, null, 'session', 'project-key-compute-failed', { message: String(error?.message ?? error) })
        }
        if (expectedKey !== null && segments[0] !== expectedKey) {
          addViolation(sessionId, null, 'session', 'project-key-mismatch', { diskKey: segments[0], expectedKey, cwd })
        }
      }
    }

    // --- 头部结构化字段的金丝雀深扫（header 不属事件，但同样不得残留源路径）---
    if (needleList.length > 0 && !isVerbatimEvent('session')) {
      walkStrings(header, 'header', (value, fieldPath) => {
        for (const needle of needleList) {
          if (value.includes(needle)) {
            residues.push({
              sessionId,
              seq: null,
              eventType: 'session',
              fieldPath,
              value: value.length > 400 ? `${value.slice(0, 400)}…` : value,
            })
          }
        }
      })
    }

    let lastPreset = null
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]
      if (!event || typeof event !== 'object') continue
      const eventType = String(event.type ?? '')
      const seq = Number.isInteger(event.seq) ? event.seq : index
      const data = event.data && typeof event.data === 'object' ? event.data : {}

      if (eventType === 'workspace-root/change' && Object.hasOwn(data, 'host')) {
        addViolation(sessionId, seq, eventType, 'workspace-root-host-residue', { hostPresent: true })
      }

      if (eventType === 'deliverables/presented') {
        const files = Array.isArray(data.files) ? data.files : []
        for (const item of files) {
          const p = item?.path
          const bad =
            typeof p !== 'string' ||
            p.length === 0 ||
            p.includes('\\') ||
            /^[A-Za-z]:/.test(p) ||
            path.isAbsolute(p) ||
            path.posix.isAbsolute(p)
          if (bad) addViolation(sessionId, seq, eventType, 'deliverable-path-not-relative-posix', { path: p ?? null })
        }
      }

      const cwdChecks = []
      if (eventType === 'working-directory/change' || eventType === 'workspace-root/change') cwdChecks.push(data.cwd)
      const isToolEvent = eventType === 'tool/call' || eventType === 'tool/result' || eventType === 'tool/ptc-dispatch' || eventType.startsWith('tool/ptc-dispatch/') || eventType.startsWith('tool/ptc-dispatch:')
      if (isToolEvent && data.meta && typeof data.meta === 'object') cwdChecks.push(data.meta.cwd)
      for (const value of cwdChecks) {
        if (value === undefined) continue
        if (typeof value !== 'string' || !path.isAbsolute(value)) {
          addViolation(sessionId, seq, eventType, 'structured-cwd-not-absolute', { cwd: value ?? null })
        }
        if (typeof value === 'string' && canary && value.includes(canary)) {
          addViolation(sessionId, seq, eventType, 'structured-cwd-canary', { cwd: value })
        }
      }

      if (eventType === 'permission/preset') {
        const preset = data.preset
        if (typeof preset === 'string') lastPreset = { seq, preset }
      }

      // 未知事件 / 字段金丝雀深扫（含未来未知新事件类型）
      scanEventForCanary(sessionId, seq, eventType, event, '')
    }

    if (lastPreset && lastPreset.preset === 'auto') {
      const exempt = samePlatform && allowOpenGaps.includes('G-1')
      if (exempt) {
        exemptedGaps.push({
          gap: 'G-1',
          sessionId,
          seq: lastPreset.seq,
          eventType: 'permission/preset',
          preset: 'auto',
          note: G1_NOTE,
        })
      } else {
        addViolation(sessionId, lastPreset.seq, 'permission/preset', 'permission-preset-auto', {
          preset: 'auto',
          hint: '跨平台导入应归一化为 workspace-write；same-platform 下的过渡期缺口需显式 --allow-open-gaps G-1',
        })
      }
    }
  }

  // --- storages/workspace.json：每个工作区 path 必须是当前平台绝对路径且不含 canary ---
  const workspaceFile = path.join(home, 'storages', 'workspace.json')
  const workspacePaths = []
  if (fs.existsSync(workspaceFile)) {
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(workspaceFile, 'utf8'))
    } catch (error) {
      addViolation(null, null, 'storage', 'workspace-json-parse-error', { message: String(error?.message ?? error) })
      parsed = undefined
    }
    const collect = (value) => {
      if (Array.isArray(value)) {
        value.forEach(collect)
        return
      }
      if (!value || typeof value !== 'object') return
      if (typeof value.path === 'string' && (Array.isArray(value.sessionIds) || typeof value.title === 'string')) {
        workspacePaths.push({ path: value.path, title: value.title ?? null })
        if (!path.isAbsolute(value.path)) {
          addViolation(null, null, 'storage', 'workspace-storage-path-not-absolute', { path: value.path })
        }
        if (canary && value.path.includes(canary)) {
          addViolation(null, null, 'storage', 'workspace-storage-path-canary', { path: value.path })
        }
      }
      for (const child of Object.values(value)) collect(child)
    }
    if (parsed !== undefined) {
      collect(parsed)
      // DSH 0.4.0 v3 workspace.json：额外检查 tables.environments[*].resources[*].path
      const environments = parsed?.tables?.environments
      if (environments && typeof environments === 'object') {
        for (const [envId, env] of Object.entries(environments)) {
          const resources = Array.isArray(env?.resources) ? env.resources : []
          for (const res of resources) {
            if (!res || typeof res !== 'object') continue
            if ((res.kind === 'dir' || res.kind === undefined) && typeof res.path === 'string') {
              workspacePaths.push({ path: res.path, title: null, environmentId: envId, kind: res.kind ?? 'dir' })
              if (!path.isAbsolute(res.path)) {
                addViolation(null, null, 'storage', 'workspace-environment-path-not-absolute', { envId, path: res.path })
              }
              if (canary && res.path.includes(canary)) {
                addViolation(null, null, 'storage', 'workspace-environment-path-canary', { envId, path: res.path })
              }
              if (canaryHost && res.path.includes(canaryHost)) {
                addViolation(null, null, 'storage', 'workspace-environment-host-canary', { envId, path: res.path })
              }
            }
          }
        }
      }
    }
  }

  const verbatimCanary = {
    expected: expectVerbatimCanary,
    canary: canary ?? null,
    found: verbatimHits.length > 0,
    hits: verbatimHits.length,
    locations: verbatimHits.slice(0, 10),
  }
  if (expectVerbatimCanary && verbatimHits.length === 0) {
    addViolation(null, null, 'verbatim', 'verbatim-canary-missing', {
      message: '未在任何 VERBATIM 历史正文中发现金丝雀字符串（历史文本疑似被误改写）',
    })
  }

  const ok = residues.length === 0 && violations.length === 0
  return {
    ok,
    residueCount: residues.length,
    residues,
    violations,
    exemptedGaps,
    verbatimCanary,
    sessionsScanned: sessions.length,
    sessionIds: sessions,
    workspacePaths,
  }
}

// ---------------------------------------------------------------------------
// 防线 ③：DSH_HOME 落盘文件差集
// ---------------------------------------------------------------------------

/**
 * 从 SPEC §1.2.2 读取全部 BOUNDARY_EXCLUDE 存储域（不硬编码域名列表）。
 * @param {string} specPath
 */
function loadSpecExcludedDomains(specPath) {
  const markdown = fs.readFileSync(specPath, 'utf8')
  const spec = parseSpecContextTables(markdown)
  return spec.storageDomains
    .filter((row) => row.policy === 'BOUNDARY_EXCLUDE')
    .map((row) => ({ name: row.name, rawName: row.rawName, dynamic: row.dynamic === true }))
}

/**
 * @param {{ home?: string, dshHome?: string, ignoreRel?: string[], specPath?: string }} options
 */
export function scanDshHomeFootprint(options = {}) {
  const { home } = assertIsolatedDshHome(options.home ?? options.dshHome)
  const specPath = options.specPath ?? DEFAULT_SPEC
  const excludedDomains = loadSpecExcludedDomains(specPath)
  const ignoreRel = (options.ignoreRel ?? [])
    .map((entry) => String(entry).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0)

  const packedSurfaceRules = [
    { rule: 'SPEC §1.2.5 会话日志 sessions/<dir>/<id>/session.v*.jsonl(.zstd)', test: (rel) => /^sessions\/[^/]+\/[^/]+\/session\.v\d+\.jsonl(?:\.zstd)?$/.test(rel) },
    { rule: 'SPEC §1.2.2 workspace 域（BUNDLE_CLOSURE）', test: (rel) => rel === 'storages/workspace.json' },
    { rule: 'SPEC §1.2 附件对象 attachments/v1/{objects,file-objects,files}/**', test: (rel) => /^attachments\/v1\/(?:objects|file-objects|files)\/.+/.test(rel) },
  ]
  const boundaryRules = [
    { rule: 'E2E 标记文件（一次性隔离目录）', test: (rel) => rel === '.dsh-e2e-marker' },
    { rule: 'SPEC E-2 插件本体/配置 profiles/**', test: (rel) => rel.startsWith('profiles/') },
    { rule: 'SPEC E-2 缓存 cache/**', test: (rel) => rel.startsWith('cache/') },
    { rule: 'SPEC E-2 llm-deepseek/**', test: (rel) => rel.startsWith('llm-deepseek/') },
    { rule: 'SPEC E-2 dsh-runtimes/**', test: (rel) => rel.startsWith('dsh-runtimes/') },
    { rule: 'SPEC E-2 electron/**', test: (rel) => rel.startsWith('electron/') },
    { rule: 'SPEC E-2 凭据 .credentials.yaml', test: (rel) => rel === '.credentials.yaml' },
    { rule: '宿主匿名标识 .anonymous-user-id', test: (rel) => rel === '.anonymous-user-id' },
    { rule: 'dsh-pack-and-go-backup/**', test: (rel) => rel.startsWith('dsh-pack-and-go-backup/') },
    { rule: 'SPEC E-3 sessions/.segments/*.json 路由标记', test: (rel) => /^sessions\/\.segments\/[^/]+\.json$/.test(rel) },
    { rule: '会话写锁 session.lock（dsh-session-persistence-jsonl lease.ts LEASE_FILENAME）', test: (rel) => /^sessions\/[^/]+\/[^/]+\/session\.lock$/.test(rel) },
    ...excludedDomains.map((domain) => ({
      rule: `SPEC §1.2.2 BOUNDARY_EXCLUDE 存储域 ${domain.rawName ?? domain.name}`,
      test: domain.dynamic
        ? (rel) => rel.startsWith(`storages/${domain.name}`) && rel.length > `storages/${domain.name}`.length
        : (rel) => rel.startsWith(`storages/${domain.name}.`) || rel.startsWith(`storages/${domain.name}/`),
    })),
  ]

  const allFiles = listFilesRecursive(home).map((full) => toPosix(path.relative(home, full)))
  const files = []
  const ignoredRelFiles = []
  for (const rel of allFiles) {
    if (ignoreRel.some((entry) => rel === entry || rel.startsWith(`${entry}/`))) {
      ignoredRelFiles.push(rel)
      continue
    }
    const packed = packedSurfaceRules.find((rule) => rule.test(rel))
    if (packed) {
      files.push({ rel, category: 'packedSurface', rule: packed.rule })
      continue
    }
    const boundary = boundaryRules.find((rule) => rule.test(rel))
    if (boundary) {
      files.push({ rel, category: 'boundaryExcluded', rule: boundary.rule })
      continue
    }
    files.push({ rel, category: 'unclassified', rule: null })
  }
  const unclassifiedFiles = files.filter((f) => f.category === 'unclassified').map((f) => f.rel)
  return {
    ok: unclassifiedFiles.length === 0,
    home,
    specPath,
    files,
    packedSurface: files.filter((f) => f.category === 'packedSurface').map((f) => f.rel),
    boundaryExcluded: files.filter((f) => f.category === 'boundaryExcluded').map((f) => f.rel),
    ignoredRelFiles,
    unclassifiedFiles,
    counts: {
      total: allFiles.length,
      packedSurface: files.filter((f) => f.category === 'packedSurface').length,
      boundaryExcluded: files.filter((f) => f.category === 'boundaryExcluded').length,
      ignored: ignoredRelFiles.length,
      unclassified: unclassifiedFiles.length,
    },
  }
}

/**
 * 防线 ② + ③ 总入口（供 CLI 与 scripts/ci/run-host-boot.mjs 调用）。
 * @param {{ home?: string, dshHome?: string, targetRoot?: string, canary?: string, canaryHost?: string,
 *   expectVerbatimCanary?: boolean, samePlatform?: boolean, ignoreRel?: string[], allowOpenGaps?: string[],
 *   specPath?: string }} options
 */
export function auditRuntimeHome(options = {}) {
  const allowOpenGaps = [...(options.allowOpenGaps ?? [])]
  for (const gap of allowOpenGaps) {
    if (!ALLOWED_GAPS.includes(gap)) throw new Error(`--allow-open-gaps 含非法缺口编号：${gap}（仅允许 ${ALLOWED_GAPS.join(',')}）`)
  }
  const { home } = assertIsolatedDshHome(options.home ?? options.dshHome)
  const residue = scanSourceResidue({ ...options, home })
  const footprint = scanDshHomeFootprint({
    home,
    ignoreRel: options.ignoreRel ?? [],
    specPath: options.specPath ?? DEFAULT_SPEC,
  })
  const ok = residue.ok && footprint.ok
  return {
    ok,
    home,
    targetRoot: options.targetRoot ? path.resolve(options.targetRoot) : null,
    canary: options.canary ?? null,
    canaryHost: options.canaryHost ?? null,
    residueCount: residue.residueCount,
    residues: residue.residues,
    violations: residue.violations,
    exemptedGaps: residue.exemptedGaps,
    verbatimCanary: residue.verbatimCanary,
    sessionsScanned: residue.sessionsScanned,
    sessionIds: residue.sessionIds,
    workspacePaths: residue.workspacePaths,
    unclassifiedFiles: footprint.unclassifiedFiles,
    footprint: {
      counts: footprint.counts,
      files: footprint.files,
      ignoredRelFiles: footprint.ignoredRelFiles,
    },
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgv(argv) {
  const options = { ignoreRel: [], allowOpenGaps: [], expectVerbatimCanary: false, samePlatform: false }
  const needValue = (arg, next) => {
    if (next === undefined || next.startsWith('--')) throw new Error(`参数 ${arg} 缺少值`)
    return next
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--home') options.home = needValue(arg, argv[++i])
    else if (arg.startsWith('--home=')) options.home = arg.slice(7)
    else if (arg === '--target-root') options.targetRoot = needValue(arg, argv[++i])
    else if (arg.startsWith('--target-root=')) options.targetRoot = arg.slice(14)
    else if (arg === '--canary') options.canary = needValue(arg, argv[++i])
    else if (arg.startsWith('--canary=')) options.canary = arg.slice(9)
    else if (arg === '--canary-host') options.canaryHost = needValue(arg, argv[++i])
    else if (arg.startsWith('--canary-host=')) options.canaryHost = arg.slice(14)
    else if (arg === '--expect-verbatim-canary') options.expectVerbatimCanary = true
    else if (arg === '--same-platform') options.samePlatform = true
    else if (arg === '--ignore-rel') options.ignoreRel = needValue(arg, argv[++i]).split(',').map((s) => s.trim()).filter(Boolean)
    else if (arg.startsWith('--ignore-rel=')) options.ignoreRel = arg.slice(13).split(',').map((s) => s.trim()).filter(Boolean)
    else if (arg === '--allow-open-gaps') options.allowOpenGaps = needValue(arg, argv[++i]).split(',').map((s) => s.trim()).filter(Boolean)
    else if (arg.startsWith('--allow-open-gaps=')) options.allowOpenGaps = arg.slice(19).split(',').map((s) => s.trim()).filter(Boolean)
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`未知参数：${arg}`)
  }
  return options
}

/**
 * 进程内 CLI 入口（供 main() 与不依赖子进程的测试调用）。
 * 返回 0 / 1 / 2 退出码，并把紧凑 JSON 报告写到 io.stdout 的最后一行。
 * @param {string[]} argv
 * @param {{ stdout?: (text: string) => void, stderr?: (text: string) => void }} [io]
 * @returns {number}
 */
export function runAuditRuntimeHomeCli(argv, io = {}) {
  const stdout = io.stdout ?? ((text) => process.stdout.write(text))
  const stderr = io.stderr ?? ((text) => process.stderr.write(text))
  let options
  try {
    options = parseArgv(argv)
  } catch (error) {
    stderr(`[audit-runtime-home] ${error.message}\n`)
    stdout(`${JSON.stringify({ ok: false, error: error.message })}\n`)
    return 2
  }
  if (options.help) {
    stdout('用法：node scripts/compat/audit-runtime-home.mjs --home <隔离DSH_HOME> [--canary <str>] [--canary-host <str>] [--expect-verbatim-canary] [--same-platform] [--ignore-rel a,b] [--allow-open-gaps G-1,...]\n')
    return 0
  }
  try {
    if (!options.home) throw new Error('缺少必填参数 --home <一次性隔离 DSH_HOME>')
    if (options.expectVerbatimCanary && !options.canary) throw new Error('--expect-verbatim-canary 必须同时提供 --canary')
    const report = auditRuntimeHome(options)
    if (report.residueCount > 0) stderr(`[audit-runtime-home] 检出 ${report.residueCount} 条结构化金丝雀残留\n`)
    for (const violation of report.violations) stderr(`[audit-runtime-home] 违规 ${violation.code}: ${JSON.stringify(violation.detail ?? {})}\n`)
    for (const rel of report.unclassifiedFiles) stderr(`[audit-runtime-home] 未归类落盘文件: ${rel}\n`)
    stdout(`${JSON.stringify(report)}\n`)
    return report.ok ? 0 : 1
  } catch (error) {
    stderr(`[audit-runtime-home] ERROR ${error?.message ?? error}\n`)
    stdout(`${JSON.stringify({ ok: false, error: String(error?.message ?? error) })}\n`)
    return 2
  }
}

async function main() {
  process.exitCode = runAuditRuntimeHomeCli(process.argv.slice(2))
}

const isDirectRun = (() => {
  try {
    return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isDirectRun) await main()
