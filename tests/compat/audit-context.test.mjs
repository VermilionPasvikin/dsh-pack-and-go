/**
 * 防线 ①（静态上下文载体全集差集）单测：SPEC §1.2 三张表解析/自检、差集检出、CLI 退出码。
 * 离线用例默认运行；联网用例由 DSH_COMPAT_NETWORK=1 门控。
 * 运行：node --test --experimental-test-isolation=none "tests/compat/audit-context.test.mjs"
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CONTEXT_POLICIES,
  diffContextInventories,
  parseSpecContextTables,
  runAuditContextCli,
  validateSpecContextTables,
} from '../../scripts/compat/audit-context.mjs'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const SPEC_PATH = join(ROOT, 'docs', 'SPEC.md')
const SPEC = readFileSync(SPEC_PATH, 'utf8')
const NETWORK = process.env.DSH_COMPAT_NETWORK === '1'

async function runScript(args) {
  // 受限沙箱（--experimental-test-isolation=none）禁止子进程 spawn，这里直接调用脚本导出的
  // 进程内 CLI 入口（返回 0/1/2 退出码与 stdout/stderr）；真实命令行路径另由维护验证命令覆盖。
  let stdout = ''
  let stderr = ''
  const status = await runAuditContextCli(args, {
    stdout: (text) => { stdout += text },
    stderr: (text) => { stderr += text },
  })
  return { status, stdout, stderr }
}

test('parseSpecContextTables：解析真实 SPEC 的三张表与计数（14 域 / 9 Header / 65 事件）', () => {
  const spec = parseSpecContextTables(SPEC)
  assert.equal(spec.storageDomains.length, 14)
  assert.equal(spec.headerFields.length, 9)
  assert.equal(spec.events.length, 65)
  assert.deepEqual(
    [...spec.headerFields.map((row) => row.name)].sort(),
    ['agentPreset', 'createdAt', 'cwd', 'delegationDepth', 'id', 'isSeeded', 'origin', 'parentSession', 'version'],
  )
  // 动态存储域名：同时记录原始名与前缀模式
  const cua = spec.storageDomains.find((row) => row.rawName.startsWith('cua_permissions_<'))
  assert.ok(cua, '未解析出 cua_permissions_<...> 动态域名')
  assert.equal(cua.name, 'cua_permissions_')
  assert.equal(cua.dynamic, true)
  assert.match(cua.rawName, /^cua_permissions_<.+>$/)
  // origin 行登记的枚举值
  assert.deepEqual([...spec.headerOrigins].sort(), ['rewind', 'side', 'subagent'])
  // 引导段汇总计数
  assert.equal(spec.eventSummary?.total, 65)
  assert.equal(spec.eventSummary?.byPolicy.REMAP_PATH, 6)
  assert.equal(spec.eventSummary?.byPolicy.LOCALIZE_ENV, 3)
  assert.equal(spec.eventSummary?.byPolicy.BOUNDARY_EXCLUDE, 2)
  assert.equal(spec.eventSummary?.byPolicy.VERBATIM, 54)
  // 每行策略均属于五类
  for (const row of [...spec.storageDomains, ...spec.headerFields, ...spec.events]) {
    assert.ok(CONTEXT_POLICIES.includes(row.policy), `非法策略 ${row.policy} @ ${row.name}`)
  }
})

test('validateSpecContextTables：真实 SPEC 通过且计数为 14/9/65', () => {
  const result = validateSpecContextTables(SPEC)
  assert.equal(result.ok, true, result.errors.join('\n'))
  assert.deepEqual(result.counts, { storageDomains: 14, headerFields: 9, eventTypes: 65, headerOrigins: 3 })
  assert.equal(result.sessionFormatVersion, 4)
})

test('validateSpecContextTables：表内重复载体名 / 非法策略 / 计数漂移均被离线检出', () => {
  // 重复事件行（复制一个已有事件行）
  const firstEventRow = '| 1 | `action-cards/decision` | `VERBATIM` | 决策卡历史，原文保留 |'
  assert.ok(SPEC.includes(firstEventRow), '未找到用于重复注入的事件行')
  const dup = SPEC.replace(
    firstEventRow,
    `${firstEventRow}\n| 66 | \`action-cards/decision\` | \`VERBATIM\` | 重复注入行 |`,
  )
  assert.notEqual(dup, SPEC, '注入重复事件失败')
  // 66 行 vs 声明 65 应报总数漂移；同时事件名 `action-cards/decision` 重复
  const dupResult = validateSpecContextTables(dup)
  assert.equal(dupResult.ok, false)
  assert.ok(dupResult.errors.some((e) => /事件总数漂移/.test(e)), dupResult.errors.join('\n'))

  // 计数漂移：只改引导段数字不改表
  const drift = SPEC.replace('REMAP_PATH` 6 +', 'REMAP_PATH` 7 +')
  assert.notEqual(drift, SPEC, '注入计数漂移失败')
  const driftResult = validateSpecContextTables(drift)
  assert.equal(driftResult.ok, false)
  assert.ok(driftResult.errors.some((e) => /REMAP_PATH/.test(e)), driftResult.errors.join('\n'))

  // 非法策略
  const badPolicy = SPEC.replace('| `cwd` | `REMAP_PATH` |', '| `cwd` | `MAGIC` |')
  assert.notEqual(badPolicy, SPEC, '注入非法策略失败')
  const badPolicyResult = validateSpecContextTables(badPolicy)
  assert.equal(badPolicyResult.ok, false)
  assert.ok(badPolicyResult.errors.some((e) => /策略非法/.test(e)), badPolicyResult.errors.join('\n'))
})

/** 从真实 SPEC 解析结果构造一个“完全一致”的合成上游，再按用例注入漂移。 */
function buildUpstreamFromSpec(spec, { includeExcluded = true } = {}) {
  return {
    eventTypes: spec.events.map((row) => ({ name: row.name, policy: row.policy })),
    headerFields: spec.headerFields.map((row) => ({ name: row.name, policy: row.policy })),
    headerOrigins: [...spec.headerOrigins],
    storageDomains: spec.storageDomains
      .filter((row) => includeExcluded || row.policy !== 'BOUNDARY_EXCLUDE')
      .map((row) => ({ name: row.name, rawName: row.rawName, policy: row.policy })),
    sessionFormatVersion: spec.sessionFormatVersion,
  }
}

test('diffContextInventories：样本一致时差集为空', () => {
  const spec = parseSpecContextTables(SPEC)
  const upstream = buildUpstreamFromSpec(spec)
  const diff = diffContextInventories({ spec, upstream })
  assert.equal(diff.ok, true)
  assert.deepEqual(diff.eventTypes.unclassified, [])
  assert.deepEqual(diff.eventTypes.staleInSpec, [])
  assert.deepEqual(diff.headerFields.unclassified, [])
  assert.deepEqual(diff.headerFields.staleInSpec, [])
  assert.deepEqual(diff.headerOrigins.unclassified, [])
  assert.deepEqual(diff.headerOrigins.staleInSpec, [])
  assert.deepEqual(diff.storageDomains.unclassified, [])
  assert.deepEqual(diff.storageDomains.specOnlyExcluded, [])
  assert.deepEqual(diff.storageDomains.specOnlyActive, [])
  assert.equal(diff.eventTypes.upstreamCount, 65)
  assert.equal(diff.eventTypes.specCount, 65)
  assert.equal(diff.storageDomains.upstreamCount, 14)
  assert.equal(diff.storageDomains.specCount, 14)
  assert.deepEqual(diff.sessionFormatVersion, { upstream: 4, spec: 4, match: true })
})

test('diffContextInventories：注入第 66 种事件被精准检出 unclassified', () => {
  const spec = parseSpecContextTables(SPEC)
  const upstream = buildUpstreamFromSpec(spec)
  upstream.eventTypes.push({ name: 'experimental/new-event', policy: 'VERBATIM' })
  const diff = diffContextInventories({ spec, upstream })
  assert.equal(diff.ok, false)
  assert.deepEqual(diff.eventTypes.unclassified, ['experimental/new-event'])
  assert.equal(diff.eventTypes.upstreamCount, 66)
  assert.equal(diff.eventTypes.specCount, 65)
  assert.deepEqual(diff.eventTypes.staleInSpec, [])
})

test('diffContextInventories：注入第 15 个存储域、第 10 个 Header 字段、新 origin 均被检出', () => {
  const spec = parseSpecContextTables(SPEC)

  const withDomain = buildUpstreamFromSpec(spec)
  withDomain.storageDomains.push({ name: 'unknown_domain', rawName: 'unknown_domain', policy: 'BOUNDARY_EXCLUDE' })
  const domainDiff = diffContextInventories({ spec, upstream: withDomain })
  assert.equal(domainDiff.ok, false)
  assert.deepEqual(domainDiff.storageDomains.unclassified, ['unknown_domain'])
  assert.equal(domainDiff.storageDomains.unclassifiedDetail[0].name, 'unknown_domain')
  assert.equal(domainDiff.storageDomains.upstreamCount, 15)
  assert.equal(domainDiff.storageDomains.specCount, 14)

  const withHeader = buildUpstreamFromSpec(spec)
  withHeader.headerFields.push({ name: 'futureField', policy: 'VERBATIM' })
  const headerDiff = diffContextInventories({ spec, upstream: withHeader })
  assert.equal(headerDiff.ok, false)
  assert.deepEqual(headerDiff.headerFields.unclassified, ['futureField'])
  assert.equal(headerDiff.headerFields.upstreamCount, 10)

  const withOrigin = buildUpstreamFromSpec(spec)
  withOrigin.headerOrigins.push('future-origin')
  const originDiff = diffContextInventories({ spec, upstream: withOrigin })
  assert.equal(originDiff.ok, false)
  assert.deepEqual(originDiff.headerOrigins.unclassified, ['future-origin'])
})

test('diffContextInventories：上游消失的活跃存储域进 specOnlyActive 判失败；BOUNDARY_EXCLUDE 域进 specOnlyExcluded 不误报', () => {
  const spec = parseSpecContextTables(SPEC)

  // 模拟 npm 公开依赖树未发布任何 BOUNDARY_EXCLUDE 实验包：只保留非 BOUNDARY_EXCLUDE 域
  const withoutExcluded = buildUpstreamFromSpec(spec, { includeExcluded: false })
  const excludedDiff = diffContextInventories({ spec, upstream: withoutExcluded })
  assert.equal(excludedDiff.ok, true)
  assert.equal(excludedDiff.storageDomains.specOnlyExcluded.length, 13)
  assert.ok(excludedDiff.storageDomains.specOnlyExcluded.includes('remote_config'))
  assert.deepEqual(excludedDiff.storageDomains.specOnlyActive, [])

  // 活跃域（workspace）在上游消失 → specOnlyActive 且失败
  const withoutActive = buildUpstreamFromSpec(spec).storageDomains.filter((row) => row.name !== 'workspace')
  const activeDiff = diffContextInventories({ spec, upstream: { ...buildUpstreamFromSpec(spec), storageDomains: withoutActive } })
  assert.equal(activeDiff.ok, false)
  assert.deepEqual(activeDiff.storageDomains.specOnlyActive, ['workspace'])
  assert.ok(!activeDiff.storageDomains.specOnlyExcluded.includes('workspace'))
})

test('diffContextInventories：上游过期事件/Header/origin 进 staleInSpec 并判失败', () => {
  const spec = parseSpecContextTables(SPEC)
  const upstream = buildUpstreamFromSpec(spec)
  upstream.eventTypes = upstream.eventTypes.filter((row) => row.name !== 'turn/start')
  upstream.headerFields = upstream.headerFields.filter((row) => row.name !== 'agentPreset')
  upstream.headerOrigins = upstream.headerOrigins.filter((row) => row !== 'rewind')
  const diff = diffContextInventories({ spec, upstream })
  assert.equal(diff.ok, false)
  assert.deepEqual(diff.eventTypes.staleInSpec, ['turn/start'])
  assert.deepEqual(diff.headerFields.staleInSpec, ['agentPreset'])
  assert.deepEqual(diff.headerOrigins.staleInSpec, ['rewind'])
})

test('audit-context CLI --spec-only：退出码 0，stdout 最后一行是合法 JSON 报告', async () => {
  const result = await runScript(['--spec-only'])
  assert.equal(result.status, 0, result.stderr)
  const line = result.stdout.trim().split(/\r?\n/).at(-1)
  const parsed = JSON.parse(line)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.counts.storageDomains, 14)
  assert.equal(parsed.counts.headerFields, 9)
  assert.equal(parsed.counts.eventTypes, 65)
})

test('audit-context：离线 --spec-only 应快速完成（<50ms 的宽松上限 3000ms，覆盖 node 启动）', async () => {
  const started = performance.now()
  const result = await runScript(['--spec-only'])
  const elapsed = performance.now() - started
  assert.equal(result.status, 0, result.stderr)
  assert.ok(elapsed < 3000, `--spec-only 耗时 ${elapsed.toFixed(0)}ms 过长`)
})

test('audit-context CLI --target 0.3.0-rc.4：0.3.0-rc.4 差集归零且 0 个 unclassified（需网络）', { skip: !NETWORK }, async () => {
  const result = await runScript(['--target', '0.3.0-rc.4'])
  assert.equal(result.status, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`)
  const line = result.stdout.trim().split(/\r?\n/).at(-1)
  const report = JSON.parse(line)
  assert.equal(report.ok, true)
  for (const key of ['eventTypes', 'headerFields', 'headerOrigins', 'storageDomains']) {
    assert.deepEqual(report[key].unclassified, [], `${key}.unclassified 应为空`)
  }
  assert.deepEqual(report.eventTypes.staleInSpec, [])
  assert.deepEqual(report.headerFields.staleInSpec, [])
  assert.deepEqual(report.headerOrigins.staleInSpec, [])
  assert.deepEqual(report.storageDomains.specOnlyActive, [])
  assert.equal(report.eventTypes.upstreamCount, 65)
  assert.equal(report.headerFields.upstreamCount, 9)
  assert.equal(report.sessionFormatVersion.match, true)
})
