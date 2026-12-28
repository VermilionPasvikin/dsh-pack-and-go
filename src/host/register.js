/**
 * 工作区登记（T2.9）：调用 Host 的 `workspaceRegistry.create`。
 *
 * `create` 要求目标路径已存在且为目录（内部 realpath 规范化），
 * 相同路径重复创建返回已有实体且不改标题。
 */

import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

import { ERROR_CODES, MoverError } from '../core/errors.js'
import { resolveWorkspaceTitle } from '../core/workspace-title.js'
import { readHostWorkspaceDirectories } from './catalog.js'

/**
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 * @returns {MoverError}
 */
function registerError(message, details = {}) {
  return new MoverError(ERROR_CODES.CATALOG_INVALID, message, details)
}

function normalizeDirKey(raw, platform = process.platform) {
  const trimmed = String(raw ?? '').replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  return platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

/**
 * 登记工作区（兼容 DSH 0.2/0.3 的 `workspace.path` 与 0.4.0 的 `defaultEnvironmentId` + `environments`）。
 * @param {{
 *   workspaceRegistry: { create(path: string, title?: string): Promise<object>, list?: () => Array<object>, environments?: object },
 *   workspaces: Array<{ key: string, title: string, targetPath: string, extraPaths?: string[] }>,
 *   logger?: { warn?: (...args: unknown[]) => void }
 * }} input
 * @returns {Promise<{ registered: Array<{ key: string, id: string, path: string, extraPaths: string[], defaultEnvironmentId: string|null, title: string, entity: object }>, warnings: string[] }>}
 */
export async function registerWorkspaces(input) {
  const { workspaceRegistry, workspaces } = input
  if (!workspaceRegistry || typeof workspaceRegistry.create !== 'function') {
    throw registerError('缺少 workspaceRegistry.create')
  }

  const registered = []
  const warnings = []
  const existing =
    typeof workspaceRegistry.list === 'function' ? workspaceRegistry.list() : []
  const existingByPath = new Set(
    existing
      .map((item) => {
        const dirs = readHostWorkspaceDirectories(item, workspaceRegistry)
        return dirs.path ? dirs.path.toLowerCase() : undefined
      })
      .filter(Boolean),
  )
  const existingTitles = new Set(
    existing.map((item) => item?.title).filter((title) => typeof title === 'string'),
  )

  for (const workspace of workspaces) {
    try {
      // 规则与 CLI 共用（T13.5 / core/workspace-title.js）。
      const resolved = resolveWorkspaceTitle({
        title: workspace.title,
        targetPath: workspace.targetPath,
        existingPathKeys: existingByPath,
        existingTitles,
      })
      const finalTitle = resolved.title
      if (resolved.renamed) existingTitles.add(finalTitle)
      const entity = await workspaceRegistry.create(workspace.targetPath, finalTitle)
      const entityDirs = readHostWorkspaceDirectories(entity, workspaceRegistry)
      const resolvedMainPath = entityDirs.path || workspace.targetPath
      const defaultEnvironmentId = entityDirs.defaultEnvironmentId
      let finalExtras = [...entityDirs.extraPaths]

      const requestedExtras = Array.isArray(workspace.extraPaths) ? workspace.extraPaths : []
      if (
        requestedExtras.length > 0 &&
        defaultEnvironmentId &&
        typeof workspaceRegistry.environments?.setResources === 'function'
      ) {
        const currentEnv =
          typeof workspaceRegistry.environments.get === 'function'
            ? workspaceRegistry.environments.get(defaultEnvironmentId)
            : undefined
        const currentResources = Array.isArray(currentEnv?.resources) && currentEnv.resources.length > 0
          ? [...currentEnv.resources]
          : [{ kind: 'dir', path: resolvedMainPath }]
        const seen = new Set(
          currentResources
            .filter((r) => r?.kind === 'dir' && typeof r.path === 'string')
            .map((r) => normalizeDirKey(r.path)),
        )
        let added = false
        for (const rawExtra of requestedExtras) {
          if (typeof rawExtra !== 'string' || rawExtra.trim().length === 0) continue
          let canonicalExtra
          try {
            canonicalExtra = await realpath(rawExtra)
          } catch {
            canonicalExtra = resolve(rawExtra)
          }
          const key = normalizeDirKey(canonicalExtra)
          if (seen.has(key)) continue
          seen.add(key)
          currentResources.push({ kind: 'dir', path: canonicalExtra })
          added = true
        }
        if (added) {
          try {
            const updatedEnv = await workspaceRegistry.environments.setResources(
              defaultEnvironmentId,
              currentResources,
            )
            const nextRes = Array.isArray(updatedEnv?.resources) ? updatedEnv.resources : currentResources
            finalExtras = nextRes
              .slice(1)
              .filter((r) => r?.kind === 'dir' && typeof r.path === 'string')
              .map((r) => r.path)
          } catch (envError) {
            warnings.push(
              `附加目录登记失败: ${workspace.title}（${defaultEnvironmentId}）：${
                envError instanceof Error ? envError.message : String(envError)
              }`,
            )
          }
        }
      }

      existingByPath.add(String(resolvedMainPath).toLowerCase())
      existingTitles.add(entity.title)
      registered.push({
        key: workspace.key,
        id: entity.id,
        path: resolvedMainPath,
        extraPaths: finalExtras,
        defaultEnvironmentId,
        title: entity.title,
        entity,
      })
    } catch (error) {
      warnings.push(
        `工作区登记失败: ${workspace.title}（${workspace.targetPath}）：${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  return { registered, warnings }
}
