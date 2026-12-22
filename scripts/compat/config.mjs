/**
 * 跨版本维护的共享配置。
 *
 * WATCH_PACKAGES：基线冻结与检出比对的对象。
 * 选取原则：本插件直接/间接依赖的 DSH 契约所在包（见 docs/UPSTREAM-COMPAT.md §2）：
 *   - dsh 聚合包（版本图 + CLI）
 *   - Cordis 内核与 loader/include（插件加载与 cordis.patch.yml 方言）
 *   - 会话格式、JSONL 持久化（sessions 目录、v4 header、zstd 帧）
 *   - workspace 存储（workspaceRegistry / storages/workspace.json）
 *   - 附件存储布局（attachments/v1）
 *   - DSH_HOME 路径布局
 *   - 会话查询（标题快照）
 *   - Client UI 运行时（slots / remote / ModuleLoader）
 *
 * 新增/减少依赖时，同时更新本清单、docs/UPSTREAM-COMPAT.md §2 与基线快照。
 */

import os from 'node:os'
import path from 'node:path'

/** @type {string[]} 基线冻结与检出比对的目标包 */
export const WATCH_PACKAGES = [
  '@deepseek-ai/dsh',
  '@deepseek-ai/cordis',
  '@deepseek-ai/cordis-plugin-loader',
  '@deepseek-ai/cordis-plugin-include',
  '@deepseek-ai/dsh-session-format',
  '@deepseek-ai/dsh-session-format-catalog',
  '@deepseek-ai/dsh-session-format-v3-to-v4',
  '@deepseek-ai/dsh-session-persistence-jsonl',
  '@deepseek-ai/dsh-workspace',
  '@deepseek-ai/dsh-attachment-local',
  '@deepseek-ai/dsh-home-paths',
  '@deepseek-ai/dsh-session-query-sqlite',
  '@deepseek-ai/dsh-client-ui-cordis',
  '@deepseek-ai/dsh-client-ui-chat',
  // DSH 0.3.0 核心上下文契约源包（SPEC §1.2 总表的定义方）
  '@deepseek-ai/dsh-session', // KNOWN_SESSION_EVENT_TYPES / SessionHeader / validateSessionHeader / SESSION_FORMAT_VERSION
  '@deepseek-ai/dsh-working-directory', // workspace-root/change、working-directory/change 投影与 workingDirectoryHost
  '@deepseek-ai/dsh-session-persistence-sqlite', // SQLite snapshot() 无 location.path 形态与 sessions/.segments/*.json 路由
]

/** 基线快照目录（相对仓库根）。 */
export const BASELINE_DIR = 'docs/compat/baseline'

/** tarball 下载缓存目录（每次运行自动创建；跨次运行复用）。 */
export const DEFAULT_CACHE_DIR = path.join(os.tmpdir(), 'dsh-compat-cache')

/** 上游 DSH 的开源仓库（语义对照与源码追溯用）。 */
export const DSH_REPO = 'deepseek-ai/deepseek-harness'

/** registry dist-tag：默认检出目标（latest 正式 / next 最新候选）。 */
export const DEFAULT_DIST_TAG = 'next'

/**
 * 契约文件过滤：只记录「契约相关」文件的签名，不镜像整个包。
 * - 记录：package.json、lib/ 与 src/ 下的 .js/.mjs/.cjs/.ts/.d.ts
 * - 排除：构建产物（dist/、*.map、*.min.js）、说明文件（README/LICENSE 等）
 * 依据：本插件依赖的是这些包暴露的服务/类型/格式实现（见 docs/UPSTREAM-COMPAT.md §2）。
 * @param {string} name tar 内条目路径（如 package/lib/foo.js）
 * @returns {boolean}
 */
export function isContractFile(name) {
  // tar 条目形如 package/lib/foo.js；先归一化去掉 package/ 前缀
  const rel = name.startsWith('package/') ? name.slice('package/'.length) : name
  const base = rel.split('/').at(-1) ?? rel
  const dir = rel.slice(0, rel.length - base.length)
  if (dir.startsWith('dist/')) return false
  if (name.endsWith('.map')) return false
  if (/\.min\.(js|css)$/.test(name)) return false
  if (base === 'package.json') return true
  const inLibOrSrc = dir === 'lib/' || dir.startsWith('lib/') || dir === 'src/' || dir.startsWith('src/')
  if (!inLibOrSrc) return false
  return /\.(js|mjs|cjs|ts|d\.ts)$/.test(base)
}

/**
 * 遍历 @deepseek-ai/dsh@<dshVersion> 可达的 @deepseek-ai/* 包依赖图。
 *
 * - 统一深度上限 `maxDepth`（默认 6，`depth <= maxDepth` 均展开）；
 * - 仅沿 `@deepseek-ai/*` 作用域递归（第三方包不参与）；
 * - 零依赖有界并发池（默认 concurrency = 10，约 367 个包串行 ~80s → 并发 ~6–10s）；
 * - `includePeerDeps: true` 时同时沿 `peerDependencies` 展开：DSH 插件包常把
 *   `@deepseek-ai/dsh-storage-domain` / `@deepseek-ai/dsh-storage` 声明为 peer，
 *   内部包若未发布到 npm 或范围无法命中，非关注包容错跳过并记入 `unresolvedPeers`，
 *   不阻断全树（关注包解析失败仍快速失败）；
 * - `extraSeeds`：额外的 @deepseek-ai/* 起始包（如从 dsh-official-bundles 的
 *   bundles.ts / catalog.generated.ts 提取的种子），版本优先取与 dshVersion 相同者，
 *   否则取 next/latest dist-tag，最后取 semver 最高版本。
 *
 * @param {object} options
 * @param {Record<string, object>} options.dshVersions @deepseek-ai/dsh 的 packument.versions
 * @param {string} options.dshVersion
 * @param {boolean} [options.includePeerDeps=false]
 * @param {Array<string | { name: string, version?: string }>} [options.extraSeeds=[]]
 * @param {number} [options.maxDepth=6]
 * @param {number} [options.concurrency=10]
 * @returns {Promise<{ dshVersion: string, resolved: Record<string, string>, walked: string[], unresolvedPeers: Array<{ from: string, name: string, range: string, reason: string }>, maxDepth: number }>}
 */
export async function walkDshPackageGraph({
  dshVersions,
  dshVersion,
  includePeerDeps = false,
  extraSeeds = [],
  maxDepth = 6,
  concurrency = 10,
}) {
  const { fetchPackument, resolveRange, compareSemver } = await import('./lib/registry.mjs')
  if (!dshVersions?.[dshVersion]) throw new Error(`@deepseek-ai/dsh@${dshVersion} 在 registry 中不存在`)

  const resolved = { '@deepseek-ai/dsh': dshVersion }
  const packumentCache = new Map()
  packumentCache.set('@deepseek-ai/dsh', Promise.resolve({ versions: dshVersions }))
  const unresolvedPeers = []
  const workerCount = Math.max(1, Math.min(Math.floor(concurrency) || 1, 64))

  function getPackument(name) {
    if (!packumentCache.has(name)) {
      const pending = Promise.resolve()
        .then(() => fetchPackument(name))
        .catch((error) => {
          packumentCache.delete(name)
          throw error
        })
      packumentCache.set(name, pending)
    }
    return packumentCache.get(name)
  }

  function pickVersion(packument, name) {
    const versions = packument.versions ?? {}
    if (versions[dshVersion]) return dshVersion
    const tags = packument['dist-tags'] ?? {}
    if (tags.next && versions[tags.next]) return tags.next
    if (tags.latest && versions[tags.latest]) return tags.latest
    const keys = Object.keys(versions).sort(compareSemver)
    if (keys.length > 0) return keys.at(-1)
    throw new Error(`${name}: registry 无任何可用版本`)
  }

  async function runPool(items, fn) {
    let cursor = 0
    const workers = Array.from({ length: Math.min(workerCount, items.length) }, async () => {
      for (;;) {
        const index = cursor++
        if (index >= items.length) return
        await fn(items[index])
      }
    })
    await Promise.all(workers)
  }

  // 层级 BFS：dsh 根 -> extraSeeds（depth 0）-> 每层只收集「上一层的权威边」。
  // 同一目标包可能同时被 dependencies 与 peerDependencies 指向：始终先尝试
  // dependencies 边（范围更权威），全部依赖边失败才轮到 peer 边；因此旧 peer 范围
  // 不会把 dsh 直接依赖的 rc 版本覆盖为历史版本。frontier 按包名排序保证确定性。
  let frontier = [{ name: '@deepseek-ai/dsh', version: dshVersion }]
  const seedNames = []
  // dsh 聚合包直接声明的依赖（含 peer/optional）以 dsh 自身的 range 为权威版本，
  // 不能被 extraSeeds 的 next/latest 启发式版本抢先覆盖（例如 cordis-plugin-loader）。
  const rootManifest = dshVersions[dshVersion]
  const rootDeclared = new Set([
    ...Object.keys(rootManifest.dependencies ?? {}),
    ...Object.keys(rootManifest.peerDependencies ?? {}),
    ...Object.keys(rootManifest.optionalDependencies ?? {}),
  ])
  for (const seed of extraSeeds) {
    const name = typeof seed === 'string' ? seed : seed?.name
    if (!name || !name.startsWith('@deepseek-ai/') || resolved[name] || seedNames.includes(name) || rootDeclared.has(name)) continue
    seedNames.push(name)
  }
  seedNames.sort()
  await runPool(seedNames, async (name) => {
    let packument
    try {
      packument = await getPackument(name)
    } catch {
      return
    }
    let version
    try {
      const seed = extraSeeds.find((s) => (typeof s === 'string' ? s : s?.name) === name)
      version = typeof seed === 'object' && seed.version ? resolveRange(packument.versions ?? {}, seed.version) : pickVersion(packument, name)
    } catch {
      return
    }
    resolved[name] = version
    frontier.push({ name, version })
  })
  frontier = frontier.filter((node) => node.name === '@deepseek-ai/dsh').concat(frontier.filter((node) => node.name !== '@deepseek-ai/dsh').sort((a, b) => (a.name < b.name ? -1 : 1)))

  for (let depth = 0; depth <= maxDepth && frontier.length > 0; depth++) {
    if (depth === maxDepth) break
    const edges = []
    for (const node of frontier) {
      const packument = await getPackument(node.name)
      const manifest = packument.versions?.[node.version]
      if (!manifest) {
        if (WATCH_PACKAGES.includes(node.name)) throw new Error(`${node.name}@${node.version} 在 packument 中不存在`)
        continue
      }
      const kinds = [['dependencies', manifest.dependencies ?? {}]]
      if (includePeerDeps) kinds.push(['peerDependencies', manifest.peerDependencies ?? {}])
      for (const [edgeKind, deps] of kinds) {
        for (const [depName, range] of Object.entries(deps)) {
          if (!depName.startsWith('@deepseek-ai/')) continue
          if (resolved[depName]) continue
          edges.push({ name: depName, range, kind: edgeKind, from: `${node.name}@${node.version}` })
        }
      }
    }
    const candidates = new Map()
    for (const edge of edges) {
      if (!candidates.has(edge.name)) candidates.set(edge.name, [])
      candidates.get(edge.name).push(edge)
    }
    const names = [...candidates.keys()].sort()
    const nextFrontier = []
    await runPool(names, async (name) => {
      const isWatched = WATCH_PACKAGES.includes(name)
      const list = candidates
        .get(name)
        .map((edge, order) => ({ edge, order }))
        .sort((a, b) => (a.edge.kind === 'dependencies' ? 0 : 1) - (b.edge.kind === 'dependencies' ? 0 : 1) || a.order - b.order)
        .map(({ edge }) => edge)
      let packument
      try {
        packument = await getPackument(name)
      } catch (error) {
        if (isWatched) throw error
        for (const edge of list) {
          if (edge.kind === 'peerDependencies') {
            unresolvedPeers.push({ from: edge.from, name, range: edge.range, reason: `packument 不可达：${error?.message ?? error}` })
          }
        }
        return
      }
      const failures = []
      for (const edge of list) {
        let version
        try {
          version = resolveRange(packument.versions ?? {}, edge.range)
        } catch (error) {
          failures.push({ edge, error })
          continue
        }
        resolved[name] = version
        nextFrontier.push({ name, version })
        return
      }
      if (isWatched) throw failures[0].error
      for (const { edge, error } of failures) {
        if (edge.kind === 'peerDependencies') {
          unresolvedPeers.push({ from: edge.from, name, range: edge.range, reason: `范围无法解析：${error?.message ?? error}` })
        }
      }
    })
    frontier = nextFrontier.sort((a, b) => (a.name < b.name ? -1 : 1))
  }

  return {
    dshVersion,
    resolved,
    walked: Object.keys(resolved),
    unresolvedPeers,
    maxDepth,
  }
}

/**
 * 由 dsh 聚合包的依赖树解析出 WATCH_PACKAGES 的版本表。
 *
 * 方法：从 @deepseek-ai/dsh@<version> 出发，经 walkDshPackageGraph 沿
 * dependencies 有界并发遍历（深度 ≤ 6，按包名去重防环）；对每个 WATCH_PACKAGES
 * 取「依赖树中最近一层声明的 range」解析为具体版本。dsh 依赖用精确版本或 ~/^；
 * resolveRange 在 registry 里定位具体版本。
 * @param {Record<string, object>} dshVersions packument.versions of @deepseek-ai/dsh
 * @param {string} dshVersion
 * @returns {Promise<Record<string, string>>} 包名 → 具体版本
 */
export async function resolveWatchVersions(dshVersions, dshVersion) {
  const graph = await walkDshPackageGraph({ dshVersions, dshVersion })
  const resolved = {}
  for (const name of WATCH_PACKAGES) {
    if (name in graph.resolved) resolved[name] = graph.resolved[name]
  }
  const missing = WATCH_PACKAGES.filter((name) => !(name in resolved))
  if (missing.length > 0) {
    throw new Error(
      `以下包不在 @deepseek-ai/dsh@${dshVersion} 的 @deepseek-ai 依赖树中（深度 ≤ ${graph.maxDepth}）：${missing.join(', ')}；请检查 WATCH_PACKAGES 或提高遍历深度`,
    )
  }
  return resolved
}
