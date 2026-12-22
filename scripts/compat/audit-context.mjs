#!/usr/bin/env node
/**
 * 防线 ①：静态上下文载体全集差集检查（零依赖）。
 *
 * 目标：验证「DSH 宿主持久化上下文全集」⊆「docs/SPEC.md §1.2 总表」。
 *   - 从 SPEC.md 确定性解析 §1.2.2 storageDomain / §1.2.3 SessionHeader / §1.2.4 事件表；
 *   - 从真实 npm tarball 解析 @deepseek-ai/dsh-session 的契约（事件全集 / Header / origin / v4）；
 *   - 用 walkDshPackageGraph（含 peerDependencies + official-bundles 种子）枚举完整依赖图，
 *     逐个 tarball 提取 defineDomain 静态 / 动态（归一为前缀）域名，计算双向差集。
 *
 * 退出码：
 *   0 完备性差集为空；
 *   1 检出未归类或漂移上下文载体（触发 SPEC 轨道 β）；
 *   2 错误（网络 / 解析 / 参数失败）。
 * stdout 最后一行输出紧凑 JSON 报告；过程日志一律走 stderr。
 *
 * 用法：
 *   node scripts/compat/audit-context.mjs --spec-only
 *   node scripts/compat/audit-context.mjs [--target <dshVersion|dist-tag|auto>] [--spec <path>] [--cache-dir <dir>]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseTarGzArchive } from './lib/tar.mjs'
import { WATCH_PACKAGES, walkDshPackageGraph, DEFAULT_CACHE_DIR } from './config.mjs'
import { fetchPackument, fetchTarball, resolveRange, compareSemver } from './lib/registry.mjs'

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DEFAULT_SPEC = path.join(ROOT, 'docs', 'SPEC.md')
const SESSION_PACKAGE = '@deepseek-ai/dsh-session'
const BUNDLES_PACKAGE = '@deepseek-ai/dsh-official-bundles'
const DSH_PACKAGE = '@deepseek-ai/dsh'

/** §1.2 总表允许的五类策略。 */
export const CONTEXT_POLICIES = Object.freeze(['REMAP_PATH', 'LOCALIZE_ENV', 'BUNDLE_CLOSURE', 'VERBATIM', 'BOUNDARY_EXCLUDE'])
const POLICY_SET = new Set(CONTEXT_POLICIES)

const log = (message) => process.stderr.write(`[audit-context] ${message}\n`)

// ---------------------------------------------------------------------------
// Markdown 表格解析
// ---------------------------------------------------------------------------

function extractSection(markdown, number) {
  const escaped = number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const heading = new RegExp(`^#{2,4}[ \\t]+${escaped}(?![0-9.])[^\\n]*$`, 'm')
  const match = heading.exec(markdown)
  if (!match) return null
  const start = match.index
  const rest = markdown.slice(start + match[0].length)
  const next = /^#{2,4}[ \t]+\S/m.exec(rest)
  return markdown.slice(start, next ? start + match[0].length + next.index : markdown.length)
}

function splitTableRow(line) {
  const cells = []
  let current = ''
  let inCode = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '`') inCode = !inCode
    if (ch === '|' && !inCode) {
      cells.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current.trim())
  // 去掉首尾管线产生的空单元
  if (cells.length > 0 && cells[0] === '') cells.shift()
  if (cells.length > 0 && cells[cells.length - 1] === '') cells.pop()
  return cells
}

function stripCode(cell) {
  let value = String(cell ?? '').trim()
  const ticks = /^(`+)([\s\S]*?)\1$/.exec(value)
  if (ticks) value = ticks[2].trim()
  return value
}

/**
 * 解析 section 中的第一张 Markdown 表：返回 { columns, rows }。
 * 行数据保留原始单元格；表头列名去掉 ** 与反引号。
 */
function parseFirstTable(sectionText, label) {
  const lines = sectionText.split(/\r?\n/)
  let headerIndex = -1
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!lines[i].trim().startsWith('|')) continue
    if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) continue
    if (!lines[i + 1].includes('-')) continue
    headerIndex = i
    break
  }
  if (headerIndex < 0) throw new Error(`${label}: 未找到 Markdown 表格`)
  const columns = splitTableRow(lines[headerIndex]).map((cell) => stripCode(cell).replace(/\*\*/g, ''))
  const rows = []
  for (let i = headerIndex + 2; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line.startsWith('|')) break
    rows.push(splitTableRow(line))
  }
  return { columns, rows }
}

function policyColumn(columns, label) {
  const index = columns.indexOf('策略')
  if (index < 0) throw new Error(`${label}: 表头缺少「策略」列（实际：${columns.join(' / ')}）`)
  return index
}

function parseStorageDomains(sectionText) {
  const { columns, rows } = parseFirstTable(sectionText, '§1.2.2 storageDomain')
  const nameIndex = columns.indexOf('存储域（0.3.0）') >= 0 ? columns.indexOf('存储域（0.3.0）') : 0
  const policyIndex = policyColumn(columns, '§1.2.2 storageDomain')
  return rows.map((cells) => {
    const rawName = stripCode(cells[nameIndex])
    const policy = stripCode(cells[policyIndex])
    let name = rawName
    let dynamic = false
    let placeholder = null
    const angle = /^([A-Za-z0-9_]+)<(.+)>$/.exec(rawName)
    if (angle) {
      dynamic = true
      // 带尖括号占位符的动态域名：归一为「前缀模式」参与差集（如 cua_permissions_<sha256(...)> → cua_permissions_）
      name = angle[1]
      placeholder = angle[2]
    } else {
      const template = /^([A-Za-z0-9_]+)\$\{.*\}$/.exec(rawName)
      if (template) {
        dynamic = true
        name = template[1]
        placeholder = '${...}'
      }
    }
    return { name, rawName, dynamic, placeholder, policy }
  })
}

function parseHeaderFields(sectionText) {
  const { columns, rows } = parseFirstTable(sectionText, '§1.2.3 SessionHeader')
  const nameIndex = columns.indexOf('Header 字段') >= 0 ? columns.indexOf('Header 字段') : 0
  const policyIndex = policyColumn(columns, '§1.2.3 SessionHeader')
  return rows.map((cells) => ({
    name: stripCode(cells[nameIndex]),
    policy: stripCode(cells[policyIndex]),
    rule: cells[policyIndex + 1] ?? '',
  }))
}

function parseHeaderOrigins(headerFields) {
  const origins = []
  const originRow = headerFields.find((row) => row.name === 'origin')
  if (!originRow) return origins
  const rule = originRow.rule
  const declared = /原值保留（([^）]*)）/.exec(rule)
  if (!declared) return origins
  for (const match of declared[1].matchAll(/`([^`]+)`/g)) {
    const value = match[1].trim()
    if (value && !origins.includes(value)) origins.push(value)
  }
  return origins
}

function parseEventSummary(sectionText) {
  const lines = sectionText.split(/\r?\n/)
  const candidate = lines.find((line) => line.includes('主要策略') && line.includes('=')) ?? lines.find((line) => /=/.test(line) && /`(?:VERBATIM|REMAP_PATH)`/.test(line))
  if (!candidate) return null
  const eq = candidate.lastIndexOf('=')
  if (eq < 0) return null
  const lhs = candidate.slice(0, eq)
  const totalMatch = /(\d+)/.exec(candidate.slice(eq + 1))
  if (!totalMatch) return null
  const byPolicy = {}
  for (const match of lhs.matchAll(/`?([A-Z][A-Z_]+)`?\s*(\d+)/g)) byPolicy[match[1]] = Number(match[2])
  return { total: Number(totalMatch[1]), byPolicy, expression: candidate.replace(/^[>\s]+/, '').trim() }
}

function parseSpecFormatVersion(markdown) {
  const patterns = [
    /当前写入器版本[^\n]*?v(\d+)/,
    /写入器版本[^\n]*?v(\d+)/,
    /SESSION_FORMAT_VERSION[^\n`]*?`?v(\d+)`?/,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(markdown)
    if (match) return Number(match[1])
  }
  return null
}

/**
 * 确定性解析 SPEC.md §1.2 的三张上下文总表。
 * @param {string} specMarkdown
 * @returns {{ storageDomains: Array<{name:string,rawName:string,dynamic:boolean,placeholder:string|null,policy:string}>,
 *   headerFields: Array<{name:string,policy:string,rule:string}>, headerOrigins: string[],
 *   events: Array<{name:string,policy:string,rule:string}>, eventTypes: Array<{name:string,policy:string,rule:string}>,
 *   eventSummary: {total:number,byPolicy:Record<string,number>,expression:string}|null,
 *   sessionFormatVersion: number|null, sections: {storage:boolean,header:boolean,events:boolean} }}
 */
export function parseSpecContextTables(specMarkdown) {
  if (typeof specMarkdown !== 'string') throw new TypeError('parseSpecContextTables: 需要 SPEC.md 文本')
  const storageSection = extractSection(specMarkdown, '1.2.2')
  const headerSection = extractSection(specMarkdown, '1.2.3')
  const eventsSection = extractSection(specMarkdown, '1.2.4')
  const storageDomains = storageSection ? parseStorageDomains(storageSection) : []
  const headerFields = headerSection ? parseHeaderFields(headerSection) : []
  const headerOrigins = parseHeaderOrigins(headerFields)
  const events = []
  if (eventsSection) {
    const { columns, rows } = parseFirstTable(eventsSection, '§1.2.4 KNOWN_SESSION_EVENT_TYPES')
    const nameIndex = columns.indexOf('事件类型') >= 0 ? columns.indexOf('事件类型') : 1
    const policyIndex = policyColumn(columns, '§1.2.4 KNOWN_SESSION_EVENT_TYPES')
    for (const cells of rows) {
      events.push({
        name: stripCode(cells[nameIndex]),
        policy: stripCode(cells[policyIndex]),
        rule: cells[policyIndex + 1] ?? '',
      })
    }
  }
  return {
    storageDomains,
    headerFields,
    headerOrigins,
    events,
    eventTypes: events,
    eventSummary: eventsSection ? parseEventSummary(eventsSection) : null,
    sessionFormatVersion: parseSpecFormatVersion(specMarkdown),
    sections: { storage: Boolean(storageSection), header: Boolean(headerSection), events: Boolean(eventsSection) },
  }
}

/**
 * 纯离线自检（`--spec-only`、`scripts/check.mjs` 与单测共用）。
 * 校验三张表均解析非空、策略均属五类、表内无重复载体名、§1.2.4 事件总数与分类计数与引导段声明一致。
 * @param {string} specMarkdown
 * @returns {{ ok: boolean, errors: string[], counts: {storageDomains:number,headerFields:number,eventTypes:number,headerOrigins:number}, summary: object|null, sessionFormatVersion: number|null }}
 */
export function validateSpecContextTables(specMarkdown) {
  const errors = []
  const spec = parseSpecContextTables(specMarkdown)
  const { storageDomains, headerFields, events, headerOrigins, eventSummary } = spec

  if (!spec.sections.storage) errors.push('缺少 §1.2.2 storageDomain 小节')
  if (!spec.sections.header) errors.push('缺少 §1.2.3 SessionHeader 小节')
  if (!spec.sections.events) errors.push('缺少 §1.2.4 KNOWN_SESSION_EVENT_TYPES 小节')
  if (storageDomains.length === 0) errors.push('§1.2.2 storageDomain 表为空或未解析出任何行')
  if (headerFields.length === 0) errors.push('§1.2.3 SessionHeader 表为空或未解析出任何行')
  if (events.length === 0) errors.push('§1.2.4 KNOWN_SESSION_EVENT_TYPES 表为空或未解析出任何行')

  const checkTable = (label, rows) => {
    const seen = new Set()
    for (const row of rows) {
      if (!row.name) errors.push(`${label}: 存在空载体名行`)
      if (!POLICY_SET.has(row.policy)) errors.push(`${label}: 载体 ${row.name || '(空)'} 的策略非法：「${row.policy}」`)
      if (row.name) {
        if (seen.has(row.name)) errors.push(`${label}: 载体名重复：${row.name}`)
        seen.add(row.name)
      }
    }
  }
  checkTable('§1.2.2 storageDomain', storageDomains)
  checkTable('§1.2.3 SessionHeader', headerFields)
  checkTable('§1.2.4 KNOWN_SESSION_EVENT_TYPES', events)

  if (headerFields.length > 0 && headerOrigins.length === 0) {
    errors.push('§1.2.3 SessionHeader 的 origin 行未解析出已登记枚举值')
  }

  if (!eventSummary) {
    errors.push('§1.2.4 引导段缺少「分类计数 = 总数」声明')
  } else {
    const actualByPolicy = {}
    for (const policy of CONTEXT_POLICIES) actualByPolicy[policy] = 0
    for (const row of events) {
      if (POLICY_SET.has(row.policy)) actualByPolicy[row.policy] += 1
    }
    const declaredPolicies = Object.keys(eventSummary.byPolicy)
    for (const policy of declaredPolicies) {
      if (!POLICY_SET.has(policy)) errors.push(`§1.2.4 引导段声明了未知策略：${policy}`)
    }
    for (const policy of CONTEXT_POLICIES) {
      const declared = eventSummary.byPolicy[policy] ?? 0
      if (declared !== actualByPolicy[policy]) {
        errors.push(`§1.2.4 策略 ${policy} 计数漂移：引导段声明 ${declared}，表内实际 ${actualByPolicy[policy]}`)
      }
    }
    if (eventSummary.total !== events.length) {
      errors.push(`§1.2.4 事件总数漂移：引导段声明 ${eventSummary.total}，表内实际 ${events.length}`)
    }
    const sumDeclared = Object.values(eventSummary.byPolicy).reduce((a, b) => a + b, 0)
    if (sumDeclared !== eventSummary.total) {
      errors.push(`§1.2.4 引导段分类计数之和 ${sumDeclared} ≠ 声明总数 ${eventSummary.total}`)
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    counts: {
      storageDomains: storageDomains.length,
      headerFields: headerFields.length,
      eventTypes: events.length,
      headerOrigins: headerOrigins.length,
    },
    summary: eventSummary,
    sessionFormatVersion: spec.sessionFormatVersion,
  }
}

// ---------------------------------------------------------------------------
// tarball 契约提取
// ---------------------------------------------------------------------------

function asArchive(input) {
  if (Buffer.isBuffer(input)) return parseTarGzArchive(input)
  if (input && Buffer.isBuffer(input.buffer) && Array.isArray(input.entries)) return input
  throw new TypeError('需要 parseTarGzArchive 的返回值 { buffer, entries } 或 .tgz Buffer')
}

function archiveText(archive, entry) {
  return archive.buffer.subarray(entry.start, entry.end).toString('utf8')
}

function findArchiveFile(archive, name) {
  return archive.entries.find((entry) => entry.typeflag !== '5' && entry.name === name) ?? null
}

function skipQuoted(text, index) {
  const quote = text[index]
  let i = index + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === quote) return i
    i += 1
  }
  return text.length - 1
}

function skipComment(text, index) {
  if (text[index + 1] === '/') {
    const newline = text.indexOf('\n', index)
    return newline < 0 ? text.length - 1 : newline
  }
  const end = text.indexOf('*/', index + 2)
  return end < 0 ? text.length - 1 : end + 1
}

/** 返回与 startIndex 处开定界符配对的闭定界符下标；失败返回 -1。 */
function matchDelimiter(text, startIndex, open, close) {
  let depth = 0
  for (let i = startIndex; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipQuoted(text, i)
      continue
    }
    if (ch === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      i = skipComment(text, i)
      continue
    }
    if (ch === open) depth += 1
    else if (ch === close) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function extractStringLiterals(text) {
  const values = []
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      i = skipComment(text, i)
      continue
    }
    if (ch !== "'" && ch !== '"' && ch !== '`') continue
    const end = skipQuoted(text, i)
    const body = text.slice(i + 1, end)
    i = end
    if (ch === '`' && body.includes('${')) continue
    values.push(body.replace(/\\(['"`\\])/g, '$1'))
  }
  return values
}

/**
 * 从 @deepseek-ai/dsh-session tarball 提取宿主会话契约。
 * @param {Buffer|{buffer:Buffer,entries:Array}} archive .tgz Buffer 或 parseTarGzArchive 返回值
 * @returns {{ eventTypes: string[], headerFields: string[], headerOrigins: string[], sessionFormatVersion: number|null }}
 */
export function extractDshSessionContract(archiveInput) {
  const archive = asArchive(archiveInput)
  const knownEntry = findArchiveFile(archive, 'package/src/known-event-types.ts')
  if (!knownEntry) throw new Error('dsh-session tarball 缺少 package/src/known-event-types.ts')
  const knownText = archiveText(archive, knownEntry)
  const declIndex = knownText.indexOf('KNOWN_SESSION_EVENT_TYPES')
  if (declIndex < 0) throw new Error('known-event-types.ts 中未找到 KNOWN_SESSION_EVENT_TYPES')
  const arrayStart = knownText.indexOf('[', declIndex)
  if (arrayStart < 0) throw new Error('KNOWN_SESSION_EVENT_TYPES 缺少数组字面量')
  const arrayEnd = matchDelimiter(knownText, arrayStart, '[', ']')
  if (arrayEnd < 0) throw new Error('KNOWN_SESSION_EVENT_TYPES 数组未闭合')
  const eventTypes = extractStringLiterals(knownText.slice(arrayStart + 1, arrayEnd))

  const typesEntry = findArchiveFile(archive, 'package/src/types.ts')
  if (!typesEntry) throw new Error('dsh-session tarball 缺少 package/src/types.ts')
  const typesText = archiveText(archive, typesEntry)
  const validationEntry = findArchiveFile(archive, 'package/src/validation.ts')
  const validationText = validationEntry ? archiveText(archive, validationEntry) : ''

  let sessionFormatVersion = null
  for (const source of [typesText, validationText]) {
    const match = /export\s+const\s+SESSION_FORMAT_VERSION\s*=\s*(\d+)/.exec(source)
    if (match) {
      sessionFormatVersion = Number(match[1])
      break
    }
  }

  const interfaceMatch = /export\s+interface\s+SessionHeader\s*\{/.exec(typesText)
  if (!interfaceMatch) throw new Error('types.ts 中未找到 interface SessionHeader')
  const openBrace = typesText.indexOf('{', interfaceMatch.index)
  const closeBrace = matchDelimiter(typesText, openBrace, '{', '}')
  if (closeBrace < 0) throw new Error('SessionHeader 接口体未闭合')
  const headerFields = []
  for (const match of typesText.slice(openBrace + 1, closeBrace).matchAll(/readonly\s+([A-Za-z_$][\w$]*)\??\s*:/g)) {
    if (!headerFields.includes(match[1])) headerFields.push(match[1])
  }

  const headerOrigins = []
  const originAlias = /export\s+type\s+SessionOrigin\s*=\s*([^\n]+)/.exec(typesText)
  if (originAlias) {
    for (const match of originAlias[1].matchAll(/['"]([^'"]+)['"]/g)) {
      if (!headerOrigins.includes(match[1])) headerOrigins.push(match[1])
    }
  }
  for (const match of validationText.matchAll(/record\.origin\s*!==\s*['"]([^'"]+)['"]/g)) {
    if (!headerOrigins.includes(match[1])) headerOrigins.push(match[1])
  }

  if (eventTypes.length === 0) throw new Error('dsh-session: KNOWN_SESSION_EVENT_TYPES 为空')
  if (headerFields.length === 0) throw new Error('dsh-session: SessionHeader 字段为空')
  if (sessionFormatVersion === null) throw new Error('dsh-session: 未找到 SESSION_FORMAT_VERSION')

  return { eventTypes, headerFields, headerOrigins, sessionFormatVersion }
}

// ---------------------------------------------------------------------------
// 存储域提取（defineDomain）
// ---------------------------------------------------------------------------

function splitTopLevelProperties(body) {
  const props = []
  let start = 0
  let depth = 0
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipQuoted(body, i)
      continue
    }
    if (ch === '/' && (body[i + 1] === '/' || body[i + 1] === '*')) {
      i = skipComment(body, i)
      continue
    }
    if (ch === '{' || ch === '[' || ch === '(') depth += 1
    else if (ch === '}' || ch === ']' || ch === ')') depth -= 1
    else if (ch === ',' && depth === 0) {
      props.push(body.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = body.slice(start).trim()
  if (tail) props.push(tail)
  return props
}

function classifyDomainNameExpression(expression, assignments, depth = 0) {
  if (depth > 4) return null
  let expr = String(expression ?? '').trim()
  const wrapped = /^\(([\s\S]*)\)$/.exec(expr)
  if (wrapped) expr = wrapped[1].trim()
  const literal = /^(['"])([^'"]*)\1$/.exec(expr)
  if (literal) {
    const name = literal[2]
    return name ? { kind: 'static', name, rawName: name } : null
  }
  const template = /^`([\s\S]*)`$/.exec(expr)
  if (template) {
    const body = template[1]
    const interpolation = body.indexOf('${')
    if (interpolation >= 0) {
      const prefix = body.slice(0, interpolation)
      // 动态模板归一为前缀模式：`cua_permissions_${...}` → cua_permissions_
      return prefix ? { kind: 'dynamic', name: prefix, rawName: expr } : null
    }
    return body ? { kind: 'static', name: body, rawName: expr } : null
  }
  if (/^[A-Za-z_$][\w$]*$/.test(expr) && assignments.has(expr)) {
    return classifyDomainNameExpression(assignments.get(expr), assignments, depth + 1)
  }
  return null
}

function collectAssignments(text) {
  const map = new Map()
  const pattern = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/g
  for (const match of text.matchAll(pattern)) {
    if (!map.has(match[1])) map.set(match[1], match[2])
  }
  return map
}

/**
 * 从单个包的 tarball 中提取 storageDomain 域名（静态 / 动态模板 / 明确写入 storages/ 的域）。
 * 扫描 package/src/**\/*.ts（不含 .d.ts）；包内没有 src 文件时回退扫描 package/lib。
 * @param {Buffer|{buffer:Buffer,entries:Array}} archiveInput
 * @param {string} pkgName
 * @returns {Array<{name:string,rawName:string,kind:'static'|'dynamic'|'storages-path',pkg:string,file:string}>}
 */
export function extractStorageDomainsFromArchive(archiveInput, pkgName) {
  const archive = asArchive(archiveInput)
  const isSource = (entry) => entry.typeflag !== '5' && /^package\/src\/.*\.(ts|tsx|js|mjs)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)
  let files = archive.entries.filter(isSource)
  if (files.length === 0) {
    files = archive.entries.filter((entry) => entry.typeflag !== '5' && /^package\/lib\/.*\.(js|mjs)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name))
  }
  const found = new Map()
  const unresolved = []
  const add = (name, rawName, kind, file) => {
    const key = `${name}\u0000${kind}`
    if (!found.has(key)) found.set(key, { name, rawName, kind, pkg: pkgName, file })
  }
  for (const entry of files) {
    const text = archiveText(archive, entry)
    if (!text.includes('defineDomain') && !text.includes('storages')) continue
    const assignments = collectAssignments(text)
    let from = 0
    for (;;) {
      const callIndex = text.indexOf('defineDomain', from)
      if (callIndex < 0) break
      from = callIndex + 12
      const before = text[callIndex - 1]
      if (before && /[\w$]/.test(before)) continue
      let openParen = callIndex + 'defineDomain'.length
      while (openParen < text.length && /\s/.test(text[openParen])) openParen += 1
      if (text[openParen] !== '(') continue
      const closeParen = matchDelimiter(text, openParen, '(', ')')
      if (closeParen < 0) continue
      const callArgs = text.slice(openParen + 1, closeParen)
      const openBrace = callArgs.indexOf('{')
      if (openBrace < 0) continue
      const closeBrace = matchDelimiter(callArgs, openBrace, '{', '}')
      if (closeBrace < 0) continue
      const body = callArgs.slice(openBrace + 1, closeBrace)
      const props = splitTopLevelProperties(body)
      let nameExpr = null
      for (const prop of props) {
        const named = /^name\s*:\s*([\s\S]+)$/.exec(prop)
        if (named) {
          nameExpr = named[1]
          break
        }
        if (prop === 'name') {
          nameExpr = 'name'
          break
        }
      }
      if (!nameExpr) {
        unresolved.push({ pkg: pkgName, file: entry.name })
        continue
      }
      const classified = classifyDomainNameExpression(nameExpr, assignments)
      if (!classified) {
        unresolved.push({ pkg: pkgName, file: entry.name, expression: nameExpr.trim().slice(0, 120) })
        continue
      }
      add(classified.name, classified.rawName, classified.kind, entry.name)
    }
    // 明确写入 storages/<domain> 的域（直接文件/目录写入，不经 defineDomain）
    for (const match of text.matchAll(/storages\/[`'"]?([a-z][a-z0-9_]*)\.(?:json|\/)/g)) {
      add(match[1], match[1], 'storages-path', entry.name)
    }
    for (const match of text.matchAll(/['"]storages['"]\s*,\s*['"]([a-z][a-z0-9_]+)['"]/g)) {
      add(match[1], match[1], 'storages-path', entry.name)
    }
  }
  const domains = [...found.values()]
  Object.defineProperty(domains, 'unresolved', { value: unresolved, enumerable: false })
  return domains
}

// ---------------------------------------------------------------------------
// 双向差集
// ---------------------------------------------------------------------------

function normalizeRows(rows, nameKeys) {
  const list = Array.isArray(rows) ? rows : []
  return list.map((row) => {
    if (typeof row === 'string') return { name: row }
    const name = nameKeys.map((key) => row?.[key]).find((value) => typeof value === 'string')
    return { ...row, name: name ?? '' }
  })
}

/**
 * 计算 SPEC §1.2 总表与上游真实契约的双向差集。
 * @param {{ spec: object, upstream: object }} input
 * @returns {object}
 */
export function diffContextInventories({ spec, upstream }) {
  const specEvents = normalizeRows(spec.events ?? spec.eventTypes, ['name', 'event', 'eventType'])
  const specHeaders = normalizeRows(spec.headerFields, ['name', 'field'])
  const specDomains = normalizeRows(spec.storageDomains, ['name', 'domain'])
  const specOrigins = Array.isArray(spec.headerOrigins) ? [...new Set(spec.headerOrigins)] : []

  const upEvents = normalizeRows(upstream.eventTypes ?? upstream.events, ['name', 'event', 'eventType'])
  const upHeaders = normalizeRows(upstream.headerFields, ['name', 'field'])
  const upDomains = normalizeRows(upstream.storageDomains, ['name', 'domain'])
  const upOrigins = Array.isArray(upstream.headerOrigins) ? [...new Set(upstream.headerOrigins)] : []

  const setDiff = (left, right) => left.filter((item) => !right.includes(item))
  const specEventNames = specEvents.map((row) => row.name)
  const upEventNames = upEvents.map((row) => row.name)
  const specHeaderNames = specHeaders.map((row) => row.name)
  const upHeaderNames = upHeaders.map((row) => row.name)
  const specDomainNames = specDomains.map((row) => row.name)
  const upDomainNames = [...new Set(upDomains.map((row) => row.name))]

  const unclassifiedEvents = setDiff(upEventNames, specEventNames)
  const staleEvents = setDiff(specEventNames, upEventNames)
  const unclassifiedHeaders = setDiff(upHeaderNames, specHeaderNames)
  const staleHeaders = setDiff(specHeaderNames, upHeaderNames)
  const unclassifiedOrigins = setDiff(upOrigins, specOrigins)
  const staleOrigins = setDiff(specOrigins, upOrigins)

  const unclassifiedDomains = setDiff(upDomainNames, specDomainNames)
  const missingDomains = specDomains.filter((row) => !upDomainNames.includes(row.name))
  const specOnlyExcluded = missingDomains.filter((row) => row.policy === 'BOUNDARY_EXCLUDE').map((row) => row.name)
  const specOnlyActive = missingDomains.filter((row) => row.policy !== 'BOUNDARY_EXCLUDE').map((row) => row.name)

  const upDomainDetail = upDomains
    .filter((row) => unclassifiedDomains.includes(row.name))
    .map((row) => ({ name: row.name, rawName: row.rawName ?? row.name, kind: row.kind ?? null, pkg: row.pkg ?? null, file: row.file ?? null }))

  const upVersion = upstream.sessionFormatVersion ?? null
  const specVersion = spec.sessionFormatVersion ?? null
  const versionMatch = upVersion !== null && specVersion !== null && upVersion === specVersion

  const ok =
    unclassifiedEvents.length === 0 &&
    staleEvents.length === 0 &&
    unclassifiedHeaders.length === 0 &&
    staleHeaders.length === 0 &&
    unclassifiedOrigins.length === 0 &&
    staleOrigins.length === 0 &&
    unclassifiedDomains.length === 0 &&
    specOnlyActive.length === 0 &&
    versionMatch

  return {
    ok,
    eventTypes: {
      upstreamCount: upEventNames.length,
      specCount: specEventNames.length,
      unclassified: unclassifiedEvents,
      staleInSpec: staleEvents,
    },
    headerFields: {
      upstreamCount: upHeaderNames.length,
      specCount: specHeaderNames.length,
      unclassified: unclassifiedHeaders,
      staleInSpec: staleHeaders,
    },
    headerOrigins: {
      upstream: upOrigins,
      spec: specOrigins,
      unclassified: unclassifiedOrigins,
      staleInSpec: staleOrigins,
    },
    sessionFormatVersion: {
      upstream: upVersion,
      spec: specVersion,
      match: versionMatch,
    },
    storageDomains: {
      upstreamCount: upDomainNames.length,
      specCount: specDomainNames.length,
      unclassified: unclassifiedDomains,
      unclassifiedDetail: upDomainDetail,
      specOnlyExcluded,
      specOnlyActive,
      upstream: upDomainNames.sort(),
    },
  }
}

// ---------------------------------------------------------------------------
// 上游图枚举（official-bundles 种子 + 全量 tarball 存储域扫描）
// ---------------------------------------------------------------------------

function pickPackageVersion(packument, preferred) {
  const versions = packument.versions ?? {}
  if (preferred && versions[preferred]) return preferred
  const tags = packument['dist-tags'] ?? {}
  for (const tag of ['next', 'latest']) {
    if (tags[tag] && versions[tags[tag]]) return tags[tag]
  }
  const keys = Object.keys(versions).sort(compareSemver)
  if (keys.length === 0) throw new Error('registry 无任何可用版本')
  return keys.at(-1)
}

export function extractOfficialBundleSeeds(archiveInput) {
  const archive = asArchive(archiveInput)
  const seeds = new Set()
  const retired = new Set()
  let bundlesText = ''
  const wanted = /^package\/(?:src|lib)\/(bundles|plugin-manager|catalog\.generated)\.(?:ts|js|mjs)$/
  for (const entry of archive.entries) {
    if (entry.typeflag === '5' || !wanted.test(entry.name)) continue
    const text = archiveText(archive, entry)
    if (entry.name.endsWith('/bundles.ts') || entry.name.endsWith('/bundles.js') || entry.name.endsWith('/bundles.mjs')) bundlesText = text
    for (const match of text.matchAll(/['"](@deepseek-ai\/[a-z0-9][a-z0-9._-]*)['"]/g)) seeds.add(match[1])
  }
  const retiredIndex = bundlesText.indexOf('RETIRED_BUNDLES')
  if (retiredIndex >= 0) {
    const end = bundlesText.indexOf('])', retiredIndex)
    if (end > retiredIndex) {
      const block = bundlesText.slice(retiredIndex, end + 2)
      for (const match of block.matchAll(/['"](@deepseek-ai\/[a-z0-9][a-z0-9._-]*)['"]/g)) retired.add(match[1])
    }
  }
  seeds.delete(BUNDLES_PACKAGE)
  for (const name of retired) seeds.delete(name)
  return { seeds: [...seeds].sort(), retired: [...retired].sort(), sourcesFound: seeds.size > 0 }
}

async function runPool(items, concurrency, fn) {
  const size = Math.max(1, Math.min(Math.floor(concurrency) || 1, 64))
  let cursor = 0
  let firstError = null
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    for (;;) {
      const index = cursor++
      if (index >= items.length) return
      if (firstError) return
      try {
        await fn(items[index], index)
      } catch (error) {
        firstError ??= error
        return
      }
    }
  })
  await Promise.all(workers)
  if (firstError) throw firstError
}

async function resolveTargetVersion(dshVersions, distTags, target) {
  if (target === 'auto') {
    for (const tag of ['next', 'latest']) {
      if (distTags?.[tag] && dshVersions[distTags[tag]]) return distTags[tag]
    }
    throw new Error(`@deepseek-ai/dsh 没有可用的 next/latest dist-tag`)
  }
  if (dshVersions[target]) return target
  if (distTags && distTags[target] && dshVersions[distTags[target]]) return distTags[target]
  try {
    return resolveRange(dshVersions, target)
  } catch (error) {
    throw new Error(`无法解析 --target ${target}: ${error?.message ?? error}`)
  }
}

/**
 * 执行完整审计（供 CLI 调用；返回报告对象）。
 * @param {{ target?: string, cacheDir?: string, specPath?: string, concurrency?: number, log?: (msg:string)=>void }} options
 */
export async function runContextAudit({ target = 'auto', cacheDir = DEFAULT_CACHE_DIR, specPath = DEFAULT_SPEC, concurrency = 10, log: logger = log } = {}) {
  const specMarkdown = fs.readFileSync(specPath, 'utf8')
  const specValidation = validateSpecContextTables(specMarkdown)
  const spec = parseSpecContextTables(specMarkdown)
  if (!specValidation.ok) {
    return {
      ok: false,
      stage: 'spec-tables',
      target: null,
      specErrors: specValidation.errors,
      counts: specValidation.counts,
    }
  }

  const startedAt = Date.now()
  const dshPackument = await fetchPackument(DSH_PACKAGE)
  const dshVersions = dshPackument.versions ?? {}
  const version = await resolveTargetVersion(dshVersions, dshPackument['dist-tags'] ?? {}, target)
  logger(`target=${version}，开始解析 ${WATCH_PACKAGES.length} 个监控包版本`)

  // 监控包版本（dependencies-only，权威版本用于基线对照）
  const { resolveWatchVersions } = await import('./config.mjs')
  const watchVersions = await resolveWatchVersions(dshVersions, version)

  // official-bundles 种子（全量 @deepseek-ai/* 字面量，剔除 RETIRED_BUNDLES）
  let seeds = []
  let retired = []
  try {
    const bundlesPackument = await fetchPackument(BUNDLES_PACKAGE)
    const bundlesVersion = pickPackageVersion(bundlesPackument, version)
    const manifest = bundlesPackument.versions?.[bundlesVersion]
    const integrity = manifest?.dist?.integrity
    const fetched = await fetchTarball(BUNDLES_PACKAGE, bundlesVersion, cacheDir, integrity)
    const extracted = extractOfficialBundleSeeds(parseTarGzArchive(fs.readFileSync(fetched.path)))
    seeds = extracted.seeds
    retired = extracted.retired
    logger(`official-bundles@${bundlesVersion} 提取 ${seeds.length} 个活跃种子（退役 ${retired.length} 个）`)
  } catch (error) {
    logger(`WARN 无法从 ${BUNDLES_PACKAGE} 提取种子，仅按 dsh 依赖树扫描：${error?.message ?? error}`)
  }

  const graph = await walkDshPackageGraph({
    dshVersions,
    dshVersion: version,
    includePeerDeps: true,
    extraSeeds: seeds,
    maxDepth: 6,
    concurrency,
  })
  const resolvedNames = Object.keys(graph.resolved).sort()
  logger(`依赖图 resolved=${resolvedNames.length}，unresolvedPeers=${graph.unresolvedPeers.length}，开始扫描 tarball 存储域`)

  const domains = []
  const unresolvedDomains = []
  let scanned = 0
  await runPool(resolvedNames, concurrency, async (name) => {
    const pkgVersion = graph.resolved[name]
    const fetched = await fetchTarball(name, pkgVersion, cacheDir)
    const archive = parseTarGzArchive(fs.readFileSync(fetched.path))
    const extracted = extractStorageDomainsFromArchive(archive, name)
    for (const domain of extracted) {
      domains.push({ ...domain, pkg: domain.pkg ?? name, version: pkgVersion })
    }
    for (const item of extracted.unresolved ?? []) unresolvedDomains.push(item)
    scanned += 1
    if (scanned % 80 === 0) logger(`  已扫描 ${scanned}/${resolvedNames.length}`)
  })

  const sessionVersion = graph.resolved[SESSION_PACKAGE]
  if (!sessionVersion) throw new Error(`依赖图中未解析到 ${SESSION_PACKAGE}`)
  const sessionTgz = await fetchTarball(SESSION_PACKAGE, sessionVersion, cacheDir)
  const upstreamContract = extractDshSessionContract(parseTarGzArchive(fs.readFileSync(sessionTgz.path)))
  const upstream = { ...upstreamContract, storageDomains: domains }

  const diff = diffContextInventories({ spec, upstream })
  const report = {
    ok: diff.ok,
    target: version,
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt,
    cacheDir,
    watchPackages: watchVersions,
    packagesScanned: scanned,
    graphResolved: resolvedNames.length,
    unresolvedPeers: graph.unresolvedPeers.length,
    officialBundleSeeds: seeds.length,
    retiredBundlesExcluded: retired,
    spec: {
      counts: specValidation.counts,
      eventSummary: spec.eventSummary,
    },
    ...diff,
    domainsScanned: domains.map((d) => ({ name: d.name, kind: d.kind, pkg: d.pkg, file: d.file })),
    unresolvedDomains,
  }
  return report
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const options = { specOnly: false, target: 'auto', spec: DEFAULT_SPEC, cacheDir: DEFAULT_CACHE_DIR }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--spec-only') options.specOnly = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--target' || arg === '--spec' || arg === '--cache-dir') {
      const value = argv[i + 1]
      if (!value || value.startsWith('--')) throw new Error(`参数 ${arg} 缺少值`)
      i += 1
      if (arg === '--target') options.target = value
      else if (arg === '--spec') options.spec = path.resolve(value)
      else options.cacheDir = path.resolve(value)
    } else if (arg.startsWith('--target=')) options.target = arg.slice('--target='.length)
    else if (arg.startsWith('--spec=')) options.spec = path.resolve(arg.slice('--spec='.length))
    else if (arg.startsWith('--cache-dir=')) options.cacheDir = path.resolve(arg.slice('--cache-dir='.length))
    else throw new Error(`未知参数：${arg}`)
  }
  return options
}

/**
 * 进程内 CLI 入口（供 main() 与不依赖子进程的测试调用）。
 * 返回 0 / 1 / 2 退出码，并把报告写到 io.stdout 的最后一行。
 * @param {string[]} argv
 * @param {{ stdout?: (text: string) => void, stderr?: (text: string) => void }} [io]
 * @returns {Promise<number>}
 */
export async function runAuditContextCli(argv, io = {}) {
  const stdout = io.stdout ?? ((text) => process.stdout.write(text))
  const stderr = io.stderr ?? ((text) => process.stderr.write(text))
  const printLastJson = (value) => stdout(`${JSON.stringify(value)}\n`)
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    stderr(`[audit-context] ${error.message}\n`)
    printLastJson({ ok: false, error: error.message })
    return 2
  }
  if (options.help) {
    stdout('用法：node scripts/compat/audit-context.mjs [--spec-only] [--target <dshVersion|dist-tag|auto>] [--spec <path>] [--cache-dir <dir>]\n')
    return 0
  }
  try {
    if (options.specOnly) {
      const markdown = fs.readFileSync(options.spec, 'utf8')
      const validation = validateSpecContextTables(markdown)
      const spec = parseSpecContextTables(markdown)
      const report = {
        ok: validation.ok,
        specOnly: true,
        spec: options.spec,
        counts: validation.counts,
        eventSummary: validation.summary,
        sessionFormatVersion: validation.sessionFormatVersion,
        headerOrigins: spec.headerOrigins,
        errors: validation.errors,
      }
      printLastJson(report)
      return validation.ok ? 0 : 1
    }
    const report = await runContextAudit({
      target: options.target,
      specPath: options.spec,
      cacheDir: options.cacheDir,
    })
    printLastJson(report)
    return report.ok ? 0 : 1
  } catch (error) {
    stderr(`[audit-context] ERROR ${error?.stack ?? error}\n`)
    printLastJson({ ok: false, error: String(error?.message ?? error) })
    return 2
  }
}

async function main() {
  process.exitCode = await runAuditContextCli(process.argv.slice(2))
}

const isDirectRun = (() => {
  try {
    return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isDirectRun) await main()
