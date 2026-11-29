/**
 * 小游戏的公共层：游戏本体各自独立（五子棋、问答、飞行棋…），
 * 但它们的「发生过什么」统一写进事件流：
 *
 *   game.start  { game: 'gomoku' }
 *   game.end    { game: 'gomoku', result: 'win' | 'lose' | 'draw' | 'quit' }
 *
 * 这样日记、pulse、以后的成就引擎都只需要订阅事件流，不需要认识任何一款游戏。
 * 游戏逻辑本身必须服务端确定性实现（复用 dice01 那套可回放骰子），
 * LLM 只负责赛后嘴炮 —— 见 docs/功能路线图.md §3。
 */

import { appendEvent, readEvents } from './events.ts'
import type { EventRecord } from './events.ts'
import { rememberGameEnd } from './shared-memory.ts'

export type GameId = 'gomoku' | 'quiz' | 'ludo' | 'battleship' | 'roleplay'

export const GAME_IDS: GameId[] = ['gomoku', 'quiz', 'ludo', 'battleship', 'roleplay']

export function isGameId(v: unknown): v is GameId {
  return typeof v === 'string' && (GAME_IDS as string[]).includes(v)
}

export type GameResult = 'win' | 'lose' | 'draw' | 'quit'

const RESULTS: GameResult[] = ['win', 'lose', 'draw', 'quit']

export function isGameResult(v: unknown): v is GameResult {
  return typeof v === 'string' && RESULTS.includes(v as GameResult)
}

/** 开一局。meta 里可以带这局的附加信息（比如问答的题数），只做记录不参与判定 */
export function gameStart(game: GameId, meta?: Record<string, unknown>, at = Date.now()): void {
  appendEvent('game.start', { game, ...(meta ?? {}) }, at)
}

/** 收一局。result 是「对她而言」的结果 */
export function gameEnd(game: GameId, result: GameResult, meta?: Record<string, unknown>, at = Date.now()): void {
  appendEvent('game.end', { game, result, ...(meta ?? {}) }, at)
  // 顺手写一条共同记忆，让他以后能在聊天里提起来（旁路，失败不影响游戏）
  rememberGameEnd({ game, result, ...(meta ?? {}) }, at)
}

export interface GameSummary {
  game: GameId
  /** 打完的局数（有 end 才算） */
  plays: number
  wins: number
  losses: number
  draws: number
  quits: number
  /** 开过局但没打完 */
  playing: boolean
  lastPlayedAt: number | null
}

function payloadOf(rec: EventRecord): Record<string, unknown> {
  return (rec.payload ?? {}) as Record<string, unknown>
}

/**
 * 从事件流汇总每款游戏的状态。纯函数，方便单测；
 * 输入建议直接给 readEvents({ kinds: ['game'] }) 的结果（旧→新）。
 */
export function summarizeGames(events: EventRecord[]): GameSummary[] {
  const byGame = new Map<GameId, GameSummary>()
  for (const id of GAME_IDS) {
    byGame.set(id, { game: id, plays: 0, wins: 0, losses: 0, draws: 0, quits: 0, playing: false, lastPlayedAt: null })
  }
  // events 是旧→新；逐条累加，start/end 配对决定 playing
  for (const rec of events) {
    const p = payloadOf(rec)
    if (!isGameId(p.game)) continue
    const s = byGame.get(p.game)!
    if (rec.kind === 'game.start') {
      s.playing = true
      s.lastPlayedAt = rec.at
    } else if (rec.kind === 'game.end') {
      s.playing = false
      s.lastPlayedAt = rec.at
      if (!isGameResult(p.result)) continue
      s.plays += 1
      if (p.result === 'win') s.wins += 1
      else if (p.result === 'lose') s.losses += 1
      else if (p.result === 'draw') s.draws += 1
      else s.quits += 1
    }
  }
  return GAME_IDS.map((id) => byGame.get(id)!)
}

/** 路由用：读事件流并汇总 */
export function gameSummaries(): GameSummary[] {
  return summarizeGames(readEvents({ kinds: ['game'], limit: 500 }))
}
