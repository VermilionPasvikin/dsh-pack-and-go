/**
 * Host 侧插件入口（Cordis bundle）。
 *
 * T2.1 建立可加载骨架；T2.4 目录读取；T2.5 导出；T2.9 导入（会话+工作区+登记）。
 * 自检逻辑仅在 `DSH_PACK_AND_GO_SELFTEST=1` 时运行，用于一次性 DSH_HOME 集成验证。
 */

import { appendFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadCatalog, readHostWorkspaceDirectories } from './catalog.js'
import { createMoverCommand, exportAllSessions, importPack } from './commands.js'
import { createExecHandler } from './exec-route.js'
import { createTaskRegistry } from './task-registry.js'
import { rebuildSessionViaService } from './rebuild.js'

/** @type {string} */
export const name = 'dsh-pack-and-go'

/** 这些服务缺失时不激活插件（保持 DSH 可正常启动）。 */
export const inject = ['workspaceRegistry', 'sessionPersistence', 'commands']

/**
 * 归一化工作区路径用于归组匹配：统一斜杠、去尾斜杠；仅 Windows 按小写折叠，
 * POSIX 保留真实大小写（与 CLI canonicalWorkspaceKey / session-rewrite foldCwd 对齐）。
 * @param {unknown} value
 * @param {string} [platform]
 * @returns {string}
 */
export function normalizeWorkspacePathKey(value, platform = process.platform) {
  const raw = String(value ?? '').replace(/\\/g, '/')
  if (raw.length === 0) return ''
  const trimmed = raw.replace(/\/+$/, '') || '/'
  return platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

/**
 * 启动归组修复：
 * 1. 先解除双记账（同一会话只保留一个归属，cwd 匹配者优先）；
 * 2. 再按会话 header.cwd 匹配已登记工作区补 attach（只加不减）。
 * @param {{
 *   workspaceRegistry?: object,
 *   sessionPersistence?: object,
 *   platform?: string,
 *   debug?: boolean,
 * }} input
 * @returns {Promise<boolean>}
 */
export async function repairWorkspaceGrouping(input = {}) {
  const registry = input.workspaceRegistry
  const persistence = input.sessionPersistence
  const platform = input.platform ?? process.platform
  const debug = input.debug === true
  if (!registry || !persistence || typeof registry.list !== 'function') return false
  let workspaces
  try {
    workspaces = registry.list()
  } catch {
    return false
  }
  if (!Array.isArray(workspaces) || workspaces.length === 0) return false
  const normalize = (value) => normalizeWorkspacePathKey(value, platform)
  const byPath = new Map()
  for (const workspace of workspaces) {
    const dirs = readHostWorkspaceDirectories(workspace, registry)
    const key = normalize(dirs.path)
    if (key.length > 0 && !byPath.has(key)) byPath.set(key, workspace)
  }
  let snapshots
  try {
    snapshots = await persistence.list()
  } catch {
    return false
  }

  const ownersBySession = new Map()
  for (const workspace of workspaces) {
    for (const sessionId of workspace.sessionIds ?? []) {
      if (!ownersBySession.has(sessionId)) ownersBySession.set(sessionId, [])
      ownersBySession.get(sessionId).push(workspace)
    }
  }
  let detached = 0
  for (const snapshot of snapshots) {
    const sessionId = snapshot.header.id
    const owners = ownersBySession.get(sessionId) ?? []
    if (owners.length <= 1) continue
    const currentWorkspace = byPath.get(normalize(snapshot.header.cwd))
    const keep =
      currentWorkspace && owners.includes(currentWorkspace) ? currentWorkspace : owners[0]
    for (const workspace of owners) {
      if (workspace === keep) continue
      try {
        await workspace.detachSession(sessionId)
        detached += 1
      } catch (detachError) {
        console.error('[dsh-pack-and-go] grouping detach failed', sessionId, detachError)
      }
    }
  }
  if (detached > 0 && debug) {
    console.log('[dsh-pack-and-go] grouping detached', detached, 'stale ownerships')
  }

  let repaired = 0
  for (const snapshot of snapshots) {
    const sessionId = snapshot.header.id
    const key = normalize(snapshot.header.cwd)
    const workspace = key.length > 0 ? byPath.get(key) : undefined
    if (!workspace || typeof workspace.attachSession !== 'function') continue
    if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId)) continue
    // DSH 0.4.0 中 attachSession 对已归属其他工作区的会话会抛 WorkspaceSessionOwnedError；
    // 启动修复只补挂孤儿会话（owners === 0），不跨工作区抢占。
    const owners = ownersBySession.get(sessionId) ?? []
    if (owners.length > 0) continue
    try {
      await workspace.attachSession(sessionId)
      ownersBySession.set(sessionId, [workspace])
      repaired += 1
    } catch (attachError) {
      console.error('[dsh-pack-and-go] grouping repair failed', sessionId, attachError)
    }
  }
  if (repaired > 0 && debug) {
    console.log('[dsh-pack-and-go] grouping repaired', repaired, 'sessions')
  }
  return true
}

/**
 * Cordis 插件挂载入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} config
 */
export function apply(ctx, config) {
  void config
  const logger = ctx.logger
  const selftestMode = process.env.DSH_PACK_AND_GO_SELFTEST === '1'
  const emitBootLine = (message) => {
    if (selftestMode) logLine(message)
    else console.log(message)
  }
  logger?.info?.('[dsh-pack-and-go] host plugin loaded')

  const command = createMoverCommand({
    workspaceRegistry: ctx.workspaceRegistry,
    sessionPersistence: ctx.sessionPersistence,
    sessionQuery: typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined,
    workspaceController: typeof ctx.get === 'function' ? ctx.get('workspaceController') : undefined,
    dshHome: process.env.DSH_HOME ?? join(homedir(), '.dsh'),
    platform: process.platform,
    dshVersion: process.env.DSH_VERSION ?? 'unknown',
    logger,
  })
  ctx.effect(() => ctx.commands.register(command))
  emitBootLine('[dsh-pack-and-go] command registered: mover')

  // ADR-0011：exact Fetch 操作入口（不依赖会话上下文、不写会话日志）。
  // connection 服务可能在 apply 时尚未就绪，因此延迟重试注册。
  const execDeps = {
    workspaceRegistry: ctx.workspaceRegistry,
    sessionPersistence: ctx.sessionPersistence,
    get sessionQuery() {
      return typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
    },
    // 服务延迟解析：apply 时可能尚未就绪，请求时再取。
    get workspaceController() {
      return typeof ctx.get === 'function' ? ctx.get('workspaceController') : undefined
    },
    get sessionController() {
      return typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined
    },
    get sessions() {
      return typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
    },
    dshHome: process.env.DSH_HOME ?? join(homedir(), '.dsh'),
    platform: process.platform,
    dshVersion: process.env.DSH_VERSION ?? 'unknown',
    logger,
  }
  // 长任务注册表（ADR-0021）：exec 路由的 task.start/poll/cancel 共用一份，
  // 插件卸载时统一 dispose（清理 TTL 定时器与帧缓冲）。
  const taskRegistry = createTaskRegistry()
  ctx.effect(() => () => taskRegistry.dispose())
  const registerExecRoute = () => {
    const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
    if (!connection || !connection.fetch || typeof connection.fetch.register !== 'function') {
      return false
    }
    try {
      const handleExec = createExecHandler(execDeps, logger, { registry: taskRegistry })
      ctx.effect(() =>
        connection.fetch.register({
          path: '/api/mover/exec',
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: handleExec,
        }),
      )
      emitBootLine('[dsh-pack-and-go] exec route registered: /api/mover/exec')
      return true
    } catch (error) {
      console.error('[dsh-pack-and-go] exec route registration failed', error)
      return false
    }
  }
  if (!registerExecRoute()) {
    console.warn('[dsh-pack-and-go] connection.fetch not ready; retrying exec route registration')
    let attempts = 0
    const timer = setInterval(() => {
      attempts += 1
      if (registerExecRoute() || attempts >= 120) {
        clearInterval(timer)
        if (attempts >= 120) {
          console.warn('[dsh-pack-and-go] exec route unavailable; UI falls back to command channel')
        }
      }
    }, 500)
    ctx.effect(() => () => clearInterval(timer))
  }

  // 启动修复：迁移覆盖后的会话可能因旧归属残留而落入「未分组」。
  // DSH 启动索引已建好，此时按会话 cwd 匹配已登记工作区补 attach（只加不减）。
  const debugEnabled = () => process.env.DSH_PACK_AND_GO_DEBUG === '1'
  {
    // P2-11：启动修复改为低频退避（5s × 最多 6 次 ≈ 30s），避免 1s 轮询打满 60 次。
    let attempts = 0
    const timer = setInterval(() => {
      attempts += 1
      void repairWorkspaceGrouping({
        workspaceRegistry: typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry,
        sessionPersistence: ctx.sessionPersistence,
        platform: process.platform,
        debug: debugEnabled(),
      })
        .then((done) => {
          if (done || attempts >= 6) clearInterval(timer)
        })
        .catch(() => {})
    }, 5000)
    ctx.effect(() => () => clearInterval(timer))
  }

  if (selftestMode) {
    logLine('[dsh-pack-and-go] apply() reached')
    void runSelftestProbes(ctx, execDeps)
  }
}

/**
 * 自检日志：同时写终端与临时文件（终端管道在宿主被终止时可能未刷盘）。
 * 默认写 `os.tmpdir()/mover-selftest.log`（绝不写当前工作目录 `.`），也支持通过
 * `DSH_PACK_AND_GO_SELFTEST_LOG` 指定每次运行独立的日志文件。
 * @param {string} message
 * @param {NodeJS.ProcessEnv} [env]
 */
function logLine(message, env = process.env) {
  console.log(message)
  try {
    const target =
      typeof env.DSH_PACK_AND_GO_SELFTEST_LOG === 'string' &&
      env.DSH_PACK_AND_GO_SELFTEST_LOG.trim().length > 0
        ? env.DSH_PACK_AND_GO_SELFTEST_LOG.trim()
        : join(tmpdir(), 'mover-selftest.log')
    appendFileSync(target, `${new Date().toISOString()} ${message}\n`)
  } catch {
    // 日志落盘失败不影响自检
  }
}

/**
 * 等待非强注入的可选宿主服务就绪（避免插件加载顺序导致探针早于 controller 执行）。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string[]} serviceNames
 * @param {number} timeoutMs
 */
async function waitForOptionalServices(ctx, serviceNames, timeoutMs) {
  if (typeof ctx.get !== 'function' || serviceNames.length === 0 || timeoutMs <= 0) return
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (serviceNames.every((serviceName) => Boolean(ctx.get(serviceName)))) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/**
 * 按因果顺序串联执行所有已开启的 `DSH_PACK_AND_GO_SELFTEST_*` 探针：
 * IMPORT → EXPORT → REBUILD → LIST → FOLLOW → CMD → DONE。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} execDeps
 * @param {{ env?: NodeJS.ProcessEnv, waitMs?: number }} [options]
 */
export async function runSelftestProbes(ctx, execDeps, options = {}) {
  const env = options.env ?? process.env
  const emit = (message) => logLine(message, env)
  const readCatalog = () =>
    loadCatalog({
      workspaceRegistry: ctx.workspaceRegistry,
      sessionPersistence: ctx.sessionPersistence,
      sessionQuery: typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined,
      platform: execDeps.platform ?? process.platform,
      logger: ctx.logger,
    })

  try {
    const wantedServices = []
    if (
      env.DSH_PACK_AND_GO_SELFTEST_LIST === '1' ||
      env.DSH_PACK_AND_GO_SELFTEST_CMD === '1' ||
      env.DSH_PACK_AND_GO_SELFTEST_IMPORT === '1'
    ) {
      wantedServices.push('sessionController')
    }
    if (
      env.DSH_PACK_AND_GO_SELFTEST_FOLLOW === '1' ||
      env.DSH_PACK_AND_GO_SELFTEST_IMPORT === '1'
    ) {
      wantedServices.push('workspaceController')
    }
    const defaultWait = Number(env.DSH_PACK_AND_GO_SELFTEST_WAIT_MS ?? 3000)
    const waitMs = options.waitMs ?? (Number.isFinite(defaultWait) ? defaultWait : 3000)
    await waitForOptionalServices(ctx, wantedServices, waitMs)

    let catalog = await readCatalog()
    emit(
      `DSH-PACK-AND-GO-SELFTEST ${JSON.stringify({
        workspaces: catalog.workspaces.length,
        ungrouped: catalog.ungrouped.length,
        totals: catalog.totals,
        firstWorkspace: catalog.workspaces[0]?.title ?? null,
        firstSession: catalog.workspaces[0]?.sessions[0]?.title ?? null,
      })}`,
    )

    if (env.DSH_PACK_AND_GO_SELFTEST_IMPORT === '1') {
      await runImportSelfTest(execDeps, readCatalog, env, emit)
      catalog = await readCatalog()
    }
    if (env.DSH_PACK_AND_GO_SELFTEST_EXPORT === '1') {
      await runExportSelfTest(execDeps, catalog, env, emit)
    }
    if (env.DSH_PACK_AND_GO_SELFTEST_REBUILD === '1') {
      await runRebuildSelfTest(ctx, readCatalog, catalog, emit)
      catalog = await readCatalog()
    }
    if (env.DSH_PACK_AND_GO_SELFTEST_LIST === '1') {
      await runSessionListSelfTest(ctx, emit)
    }
    if (env.DSH_PACK_AND_GO_SELFTEST_FOLLOW === '1') {
      await runFollowSelfTest(ctx, emit)
    }
    if (env.DSH_PACK_AND_GO_SELFTEST_CMD === '1') {
      await runCommandSelfTest(ctx, catalog, emit)
    }
    emit('DSH-PACK-AND-GO-SELFTEST-DONE')
  } catch (error) {
    emit(
      `DSH-PACK-AND-GO-SELFTEST-FAILED ${error instanceof Error ? error.stack : String(error)}`,
    )
  }
}

/**
 * 重建自检：读取第一个会话，用服务 API 重建为新会话（ADR-0007 方案 C）。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {() => Promise<object>} readCatalog
 * @param {object} catalog
 * @param {(line: string) => void} emit
 */
async function runRebuildSelfTest(ctx, readCatalog, catalog, emit) {
  try {
    const source = [
      ...catalog.workspaces.flatMap((workspace) => workspace.sessions),
      ...catalog.ungrouped,
    ][0]
    if (!source) {
      emit('DSH-PACK-AND-GO-REBUILD none')
      return
    }
    const rebuilt = await rebuildSessionViaService({
      sessionPersistence: ctx.sessionPersistence,
      sourceId: source.id,
      newCwd: source.cwd,
      createdAt: Date.now(),
    })
    emit(`DSH-PACK-AND-GO-REBUILD ${JSON.stringify(rebuilt)}`)

    const after = await readCatalog()
    emit(`DSH-PACK-AND-GO-REBUILD-AFTER ${JSON.stringify(after.totals)}`)
  } catch (error) {
    emit(
      `DSH-PACK-AND-GO-REBUILD-FAILED ${error instanceof Error ? error.stack : String(error)}`,
    )
  }
}

/**
 * 会话列表自检：打印 DSH session.list 的 visible rows 与工作区 sessionIds，
 * 用于验证导入/挂载后的会话投影（formatStatus / hasProjections）与归组。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {(line: string) => void} emit
 */
async function runSessionListSelfTest(ctx, emit) {
  try {
    const controller = typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined
    if (!controller || typeof controller.list !== 'function') {
      emit('DSH-PACK-AND-GO-LIST no-session-controller')
      return
    }
    const result = await controller.list({}, new AbortController().signal)
    const items = result?.items ?? []
    emit(`DSH-PACK-AND-GO-LIST count=${items.length}`)
    for (const item of items.slice(0, 30)) {
      emit(
        `DSH-PACK-AND-GO-SESSION-ROW ${JSON.stringify({
          id: item.sessionId,
          cwd: item.cwd,
          blank: item.blank,
          agentAvailable: item.agentAvailable,
          formatStatus: item.formatStatus,
          hasProjections: Boolean(item.projections),
          title: item.projections?.values?.title,
        })}`,
      )
    }
    const registry = ctx.workspaceRegistry
    if (registry && typeof registry.list === 'function') {
      for (const workspace of registry.list()) {
        const dirs = readHostWorkspaceDirectories(workspace, registry)
        emit(
          `DSH-PACK-AND-GO-WS ${JSON.stringify({
            id: workspace.id,
            path: dirs.path,
            extraPaths: dirs.extraPaths,
            defaultEnvironmentId: dirs.defaultEnvironmentId,
            title: workspace.title,
            sessionIds: workspace.sessionIds,
          })}`,
        )
      }
    }
  } catch (error) {
    emit(
      `DSH-PACK-AND-GO-LIST-FAILED ${error instanceof Error ? error.stack : String(error)}`,
    )
  }
}

/**
 * follow 自检：调用 workspaceController.follow 第一帧，捕获 DSH 内部错误堆栈。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {(line: string) => void} emit
 */
async function runFollowSelfTest(ctx, emit) {
  try {
    const controller = typeof ctx.get === 'function' ? ctx.get('workspaceController') : undefined
    emit(`DSH-PACK-AND-GO-FOLLOW-CTRL ${typeof controller} follow=${typeof controller?.follow}`)
    if (!controller || typeof controller.follow !== 'function') return
    const stream = await controller.follow(new AbortController().signal)
    let frames = 0
    for await (const frame of stream) {
      frames += 1
      emit(
        `DSH-PACK-AND-GO-FOLLOW-FRAME ${frame.type} ${JSON.stringify(frame.value).slice(0, 400)}`,
      )
      break
    }
    emit(`DSH-PACK-AND-GO-FOLLOW-OK frames=${frames}`)
    if (typeof stream.dispose === 'function') stream.dispose()
  } catch (error) {
    emit(
      `DSH-PACK-AND-GO-FOLLOW-FAILED ${error instanceof Error ? error.stack : String(error)}`,
    )
  }
}

/**
 * 命令自检：解析 agent 后直接调用 commands.execute，验证真实命令链路。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} catalog
 * @param {(line: string) => void} emit
 */
async function runCommandSelfTest(ctx, catalog, emit) {
  try {
    const sessionController =
      typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined
    emit(`DSH-PACK-AND-GO-CMD-CTRL ${typeof sessionController}`)
    if (!sessionController || typeof sessionController.resolveAgent !== 'function') {
      emit('DSH-PACK-AND-GO-CMD-FAILED no-session-controller')
      return
    }
    const first = [
      ...catalog.workspaces.flatMap((workspace) => workspace.sessions),
      ...catalog.ungrouped,
    ][0]
    if (!first) {
      emit('DSH-PACK-AND-GO-CMD none')
      return
    }
    const resolved = await sessionController.resolveAgent(first.id)
    emit(`DSH-PACK-AND-GO-CMD-RESOLVE ${JSON.stringify(resolved && Object.keys(resolved))}`)
    if (!resolved || resolved.error) {
      emit(
        `DSH-PACK-AND-GO-CMD-FAILED resolveAgent=${resolved?.error?.message ?? JSON.stringify(resolved?.error ?? null)}`,
      )
      return
    }
    const agent = resolved.agent ?? resolved
    const definition = ctx.commands.find(agent, 'mover')
    emit(`DSH-PACK-AND-GO-CMD-FIND ${Boolean(definition)}`)
    const execution = await ctx.commands.execute(
      agent,
      '/mover list',
      [],
      new AbortController().signal,
    )
    const commandResult = execution?.result ?? execution
    if (commandResult?.kind !== 'success') {
      emit(`DSH-PACK-AND-GO-CMD-FAILED ${JSON.stringify(commandResult).slice(0, 300)}`)
      return
    }
    emit(`DSH-PACK-AND-GO-CMD-EXEC ${JSON.stringify(commandResult).slice(0, 300)}`)
  } catch (error) {
    emit(`DSH-PACK-AND-GO-CMD-FAILED ${error instanceof Error ? error.stack : String(error)}`)
  }
}

/**
 * 导出自检：调用生产入口 `exportAllSessions` 导出当前目录中的会话与工作区。
 * @param {object} execDeps
 * @param {object} catalog
 * @param {NodeJS.ProcessEnv} env
 * @param {(line: string) => void} emit
 */
async function runExportSelfTest(execDeps, catalog, env, emit) {
  try {
    const exportable = [
      ...catalog.workspaces.flatMap((workspace) => workspace.sessions),
      ...catalog.ungrouped,
    ].filter((session) => typeof session.locationPath === 'string')
    if (exportable.length === 0) {
      emit('DSH-PACK-AND-GO-EXPORT none')
      return
    }
    const output =
      typeof env.DSH_PACK_AND_GO_SELFTEST_OUT === 'string' &&
      env.DSH_PACK_AND_GO_SELFTEST_OUT.trim().length > 0
        ? env.DSH_PACK_AND_GO_SELFTEST_OUT.trim()
        : join(tmpdir(), 'dsh-pack-and-go-selftest.dshpack')
    const result = await exportAllSessions(execDeps, output, [], true)
    if (result.kind !== 'success') {
      emit(`DSH-PACK-AND-GO-EXPORT-FAILED ${result.text}`)
      return
    }
    const info = await stat(output)
    emit(`DSH-PACK-AND-GO-EXPORT ${output} ${info.size}`)
  } catch (error) {
    emit(
      `DSH-PACK-AND-GO-EXPORT-FAILED ${error instanceof Error ? error.stack : String(error)}`,
    )
  }
}

/**
 * 导入自检：调用生产入口 `importPack` 将 `DSH_PACK_AND_GO_SELFTEST_PACK`
 * 导入到 `DSH_PACK_AND_GO_SELFTEST_TARGET`（覆盖四步判据、事件改写、工作区登记与会话激活）。
 * @param {object} execDeps
 * @param {() => Promise<object>} readCatalog
 * @param {NodeJS.ProcessEnv} env
 * @param {(line: string) => void} emit
 */
async function runImportSelfTest(execDeps, readCatalog, env, emit) {
  try {
    const packPath = env.DSH_PACK_AND_GO_SELFTEST_PACK
    const targetRoot = env.DSH_PACK_AND_GO_SELFTEST_TARGET
    if (!packPath || !targetRoot) {
      emit(
        'DSH-PACK-AND-GO-IMPORT-FAILED missing DSH_PACK_AND_GO_SELFTEST_PACK or DSH_PACK_AND_GO_SELFTEST_TARGET',
      )
      return
    }
    const result = await importPack(execDeps, packPath, targetRoot)
    if (result.kind !== 'success') {
      emit(`DSH-PACK-AND-GO-IMPORT-FAILED ${result.text}`)
      return
    }
    emit(`DSH-PACK-AND-GO-IMPORT ${JSON.stringify({ kind: result.kind, text: result.text })}`)

    const after = await readCatalog()
    emit(
      `DSH-PACK-AND-GO-AFTER ${JSON.stringify({
        workspaces: after.workspaces.map((workspace) => ({
          title: workspace.title,
          path: workspace.path,
          sessions: workspace.sessions.length,
        })),
        ungrouped: after.ungrouped.length,
        totals: after.totals,
      })}`,
    )
  } catch (error) {
    emit(
      `DSH-PACK-AND-GO-IMPORT-FAILED ${error instanceof Error ? error.stack : String(error)}`,
    )
  }
}
