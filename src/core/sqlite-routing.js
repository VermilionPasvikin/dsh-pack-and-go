/**
 * 可选 SQLite 会话存储路由标记扫描（DSH 0.3.0）。
 *
 * SQLite 与 JSONL 共用 <DSH_HOME>/sessions 根目录，SQLite 接管的会话在
 * <sessionRoot>/.segments/<sha256(sessionId)>.json 留下纯 JSON 路由标记：
 *   { "id": "session-...", "database": ".../.segments/sessions.sqlite" }
 * 本模块只读这些标记，不读取 .sqlite 二进制，零第三方依赖。
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * 扫描由 SQLite 会话存储接管的会话 ID 集合。
 * 目录不存在、不可读或个别标记损坏时安全忽略。
 * @param {string} sessionRoot <DSH_HOME>/sessions
 * @returns {Promise<Set<string>>}
 */
export async function scanSqliteRoutedSessionIds(sessionRoot) {
  const ids = new Set()
  if (typeof sessionRoot !== 'string' || sessionRoot.length === 0) return ids
  const segmentsDir = join(sessionRoot, '.segments')
  let entries
  try {
    entries = await readdir(segmentsDir, { withFileTypes: true })
  } catch {
    return ids
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    try {
      const text = await readFile(join(segmentsDir, entry.name), 'utf8')
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed.id === 'string' && parsed.id.length > 0) {
        ids.add(parsed.id)
      }
    } catch {
      // 损坏或不可读的标记文件不影响其它会话
    }
  }
  return ids
}
