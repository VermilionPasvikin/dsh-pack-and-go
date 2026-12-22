#!/usr/bin/env node
/**
 * 仓库语法检查与文档/CI 防漂移门禁（零外部依赖，npm run check 入口）。
 *
 * 校验内容：
 * 1. 自动扫描 src/、scripts/、tests/ 下全部 .js/.mjs 文件，执行 `node --check`；
 * 2. 插件版本号一致：package.json ↔ README.md / docs/RELEASE.md / docs/INDEX.md；
 * 3. SPEC 版本号一致：docs/SPEC.md 标题 ↔ README.md / docs/INDEX.md；
 * 4. DSH 基线版本一致：docs/compat/baseline/*.json 最新基线 ↔ cross-platform.yml / README / RELEASE / INDEX；
 * 5. 核心入口文档（AGENTS.md / README.md / docs/INDEX.md / docs/UPSTREAM-COMPAT.md）本地相对链接无死链。
 * 6. SPEC v2.0 §1.2 上下文总表离线自检（防线 ① 离线部分）：三张表非空、策略合法、载体名唯一、事件分类计数与声明一致。
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { compareSemver } from './compat/lib/registry.mjs'
import { validateSpecContextTables } from './compat/audit-context.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** @type {string[]} */
const errors = []

function fail(message) {
  errors.push(message)
}

/**
 * 递归收集目录下所有 .js / .mjs 文件（有序）。
 * @param {string} relDir
 * @returns {string[]}
 */
function collectJsFiles(relDir) {
  const start = join(ROOT, relDir)
  if (!existsSync(start)) return []
  const result = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && /\.(js|mjs)$/.test(entry.name)) {
        result.push(full)
      }
    }
  }
  walk(start)
  return result.sort()
}

/**
 * 去掉 Markdown 围栏代码块，避免把示例中的假链接当成真实链接。
 * @param {string} markdown
 * @returns {string}
 */
function stripFencedCode(markdown) {
  return markdown.replace(/^```[\s\S]*?^```$/gm, '')
}

/**
 * 检查单个 Markdown 文件内所有本地相对链接是否指向存在的文件/目录。
 * @param {string} relPath
 * @returns {number} 已检查的本地链接数
 */
function checkMarkdownLinks(relPath) {
  const absPath = join(ROOT, relPath)
  const text = stripFencedCode(readFileSync(absPath, 'utf8'))
  const baseDir = dirname(absPath)
  const regex = /!?\[[^\]]*\]\(([^)]+)\)/g
  let checked = 0
  let match
  while ((match = regex.exec(text)) !== null) {
    const rawTarget = match[1].trim().split(/\s+/)[0]
    if (
      !rawTarget ||
      rawTarget.startsWith('#') ||
      /^[a-z][a-z0-9+.-]*:/i.test(rawTarget)
    ) {
      continue
    }
    const pathOnly = rawTarget.split('#')[0].split('?')[0]
    if (!pathOnly) continue
    checked += 1
    const resolved = resolve(baseDir, decodeURIComponent(pathOnly))
    if (!existsSync(resolved)) {
      fail(`死链 [${relPath}]: "${rawTarget}" → ${relative(ROOT, resolved)} 不存在`)
    }
  }
  return checked
}

function readUtf8(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8')
}

function main() {
  // 1. 全量 JS/MJS 语法检查
  const jsFiles = [
    ...collectJsFiles('src'),
    ...collectJsFiles('scripts'),
    ...collectJsFiles('tests'),
  ]
  for (const file of jsFiles) {
    try {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
    } catch (error) {
      const stderr = error.stderr ? String(error.stderr).trim() : String(error)
      fail(`语法错误 [${relative(ROOT, file)}]: ${stderr}`)
    }
  }

  // 2. 插件版本一致性
  const pkg = JSON.parse(readUtf8('package.json'))
  const version = pkg.version
  const readme = readUtf8('README.md')
  const releaseDoc = readUtf8('docs/RELEASE.md')
  const indexDoc = readUtf8('docs/INDEX.md')
  const specDoc = readUtf8('docs/SPEC.md')
  const ciWorkflow = readUtf8('.github/workflows/cross-platform.yml')

  if (!readme.includes(`npm（已发布 ${version}）`)) {
    fail(`版本漂移 [README.md]: 未找到 "npm（已发布 ${version}）"（package.json=${version}）`)
  }
  if (!readme.includes(`版本 \`${version}\``)) {
    fail(`版本漂移 [README.md]: 状态区未找到 "版本 \`${version}\`"`)
  }
  if (!releaseDoc.startsWith(`# 发布手册（${version}）`)) {
    fail(`版本漂移 [docs/RELEASE.md]: 标题未对齐 "# 发布手册（${version}）"`)
  }
  if (!indexDoc.includes(`dsh-pack-and-go@${version}`)) {
    fail(`版本漂移 [docs/INDEX.md]: 未找到 "dsh-pack-and-go@${version}"`)
  }

  // 3. SPEC 版本一致性
  const specMatch = /^# .*\b(v\d+\.\d+)\b/m.exec(specDoc)
  if (!specMatch) {
    fail('规格版本解析失败 [docs/SPEC.md]: 首行未匹配 vX.Y')
  } else {
    const specVersion = specMatch[1]
    if (!readme.includes(`spec-${specVersion}-`)) {
      fail(`SPEC 漂移 [README.md]: 顶部徽章未匹配 spec-${specVersion}`)
    }
    if (!readme.includes(`需求规格 ${specVersion}`)) {
      fail(`SPEC 漂移 [README.md]: 文档表未匹配 "需求规格 ${specVersion}"`)
    }
    if (!indexDoc.includes(`SPEC ${specVersion}`)) {
      fail(`SPEC 漂移 [docs/INDEX.md]: 状态区未匹配 "SPEC ${specVersion}"`)
    }
  }

  // 4. DSH 基线版本 ↔ CI / 文档一致性
  const baselineDir = join(ROOT, 'docs', 'compat', 'baseline')
  const baselineVersions = readdirSync(baselineDir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .sort(compareSemver)
  if (baselineVersions.length === 0) {
    fail('基线缺失 [docs/compat/baseline]: 目录中无基线快照 JSON')
  } else {
    const latestBaseline = baselineVersions[baselineVersions.length - 1]
    const ciPin = `@deepseek-ai/dsh@${latestBaseline}`
    if (!ciWorkflow.includes(ciPin)) {
      fail(`基线漂移 [.github/workflows/cross-platform.yml]: 未对齐最新基线 ${ciPin}`)
    }
    if (!readme.includes(latestBaseline)) {
      fail(`基线漂移 [README.md]: 未包含最新已验证 DSH 基线版本 ${latestBaseline}`)
    }
    if (!releaseDoc.includes(latestBaseline)) {
      fail(`基线漂移 [docs/RELEASE.md]: 未包含最新已验证 DSH 基线版本 ${latestBaseline}`)
    }
    if (!indexDoc.includes(latestBaseline)) {
      fail(`基线漂移 [docs/INDEX.md]: 未包含最新已验证 DSH 基线版本 ${latestBaseline}`)
    }
  }

  // 5. 核心入口文档本地相对链接校验
  const linkDocs = ['AGENTS.md', 'README.md', 'docs/INDEX.md', 'docs/UPSTREAM-COMPAT.md']
  let totalLinks = 0
  for (const doc of linkDocs) {
    totalLinks += checkMarkdownLinks(doc)
  }

  // 6. SPEC §1.2 上下文总表离线自检（validateSpecContextTables 纯离线、无网络）
  const specCheck = validateSpecContextTables(specDoc)
  if (!specCheck.ok) {
    for (const message of specCheck.errors) fail(`SPEC 上下文总表自检失败 [docs/SPEC.md]: ${message}`)
  }

  if (errors.length > 0) {
    console.error(`[check] 发现 ${errors.length} 项问题：`)
    for (const item of errors) console.error(`  - ${item}`)
    process.exit(1)
  }

  const latestBaseline = baselineVersions[baselineVersions.length - 1]
  console.log(
    `[check] OK: ${jsFiles.length} 个 JS/MJS 语法通过 | 版本 ${version} | SPEC ${specMatch?.[1]} (${specCheck.counts.storageDomains}域/${specCheck.counts.headerFields}头/${specCheck.counts.eventTypes}事件) | DSH 基线 ${latestBaseline} | ${totalLinks} 个文档链接有效`,
  )
}

main()
