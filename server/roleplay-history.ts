/**
 * AU 短篇历史记录：每局结束（自然结局或提前收尾）时归档一份公开视图快照。
 * 与进行中对局分文件存储，互不影响；用户可随时删除任意一条记录。
 */
import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { resolve } from 'node:path'
import type { RoleplayGameView } from './roleplay.ts'

const FILE = resolve(process.cwd(), 'data', 'roleplay-history.json')
export const ROLEPLAY_HISTORY_LIMIT = 50

export interface RoleplayHistoryState {
  games: RoleplayGameView[]
}

/** 纯逻辑：新记录置顶、同 id 去重、超出上限丢弃最旧的，方便单测 */
export function applyArchive(
  state: RoleplayHistoryState,
  view: RoleplayGameView,
  limit = ROLEPLAY_HISTORY_LIMIT,
): RoleplayHistoryState {
  const rest = state.games.filter((game) => game.id !== view.id)
  return { games: [{ ...view }, ...rest].slice(0, limit) }
}

/** 纯逻辑：按 id 删除，返回是否删掉了东西 */
export function applyDelete(state: RoleplayHistoryState, id: string): { state: RoleplayHistoryState; removed: boolean } {
  const games = state.games.filter((game) => game.id !== id)
  return { state: { games }, removed: games.length !== state.games.length }
}

function load(): RoleplayHistoryState {
  try {
    if (!existsSync(FILE)) return { games: [] }
    const raw = JSON.parse(readFileSync(FILE, 'utf8')) as RoleplayHistoryState
    return { games: Array.isArray(raw?.games) ? raw.games : [] }
  } catch {
    return { games: [] }
  }
}

let state: RoleplayHistoryState | null = null

function getState(): RoleplayHistoryState {
  if (!state) state = load()
  return state
}

function persist(): void {
  writePrivate(FILE, JSON.stringify(getState(), null, 2))
}

export function archiveRoleplayGame(view: RoleplayGameView): void {
  state = applyArchive(getState(), view)
  persist()
}

export function listRoleplayHistory(): RoleplayGameView[] {
  return getState().games
}

export function deleteRoleplayHistory(id: string): boolean {
  const result = applyDelete(getState(), id)
  if (!result.removed) return false
  state = result.state
  persist()
  return true
}
