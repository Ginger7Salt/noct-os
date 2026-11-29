// 飞行棋纯引擎：环形跑道、回家航道、撞子、AI 选路、掷骰子。
// 和五子棋引擎一样：不碰网络、不碰磁盘、不读全局状态，
// 所有随机都来自传入的种子（dice01），所以每一局都可完整回放、谁也没法赖账。
//
// 棋盘形状（双人简化版）：
//   - 公共环线 52 格，她的起飞格在 0 号位，他在对面 26 号位；
//   - 每人在环线上走 51 格（跳过自己起飞格前面那一格），拐进自己的回家航道；
//   - 回家航道 6 格，最后一格是终点，必须精确掷出刚好到终点的点数；
//   - 掷 6 才能从机库起飞；落点压到对方在环线上的子就把对方撞回机库；
//   - 掷 6 可以再掷一次，连掷三个 6 本轮作废（老规矩，防止一直不走）；
//   - 两人的起飞格是安全格，停在上面不会被撞。
import { dice01 } from './journal.ts'

export const LOOP = 52
/** 在环线上实际走过的格数，走完就拐进回家航道 */
export const LOOP_TRAVEL = 51
/** 全程格数：0..GOAL，GOAL 是终点 */
export const GOAL = LOOP_TRAVEL + 5
export const PIECES = 4
export const TAKEOFF = 6
/** 在机库里 */
export const HANGAR = -1

/** 各自起飞格在环线上的绝对位置 */
export const START_OFFSET: [number, number] = [0, 26]
/** 安全格（谁的起飞格谁安全，双人就是这两格） */
export const SAFE_CELLS: number[] = [START_OFFSET[0], START_OFFSET[1]]

export type Player = 1 | 2
/** [她的 4 架, 他的 4 架]；-1 机库，0..50 环线相对位置，51..55 回家航道，56 终点 */
export type Pieces = [number[], number[]]

export function initialPieces(): Pieces {
  return [
    Array.from({ length: PIECES }, () => HANGAR),
    Array.from({ length: PIECES }, () => HANGAR),
  ]
}

export function rollDie(seed: string): number {
  return 1 + Math.floor(dice01(seed) * 6)
}

/** 环线上的绝对格号；在机库/回家航道/终点时没有绝对位置（航道是私人区域） */
export function absCell(player: Player, pos: number): number | null {
  if (pos < 0 || pos >= LOOP_TRAVEL) return null
  return (START_OFFSET[player - 1] + pos) % LOOP
}

export function onLoop(pos: number): boolean {
  return pos >= 0 && pos < LOOP_TRAVEL
}

export function inHomeLane(pos: number): boolean {
  return pos >= LOOP_TRAVEL && pos < GOAL
}

export function atGoal(pieces: number[]): boolean {
  return pieces.every((p) => p === GOAL)
}

export interface Move {
  piece: number
  to: number
}

/** 掷出 dice 后，这一方所有能走的走法（可能为空 = 这轮白掷） */
export function legalMoves(slots: number[], dice: number): Move[] {
  const out: Move[] = []
  for (let i = 0; i < slots.length; i++) {
    const pos = slots[i]
    if (pos === HANGAR) {
      if (dice === TAKEOFF) out.push({ piece: i, to: 0 })
      continue
    }
    if (pos + dice <= GOAL) out.push({ piece: i, to: pos + dice })
  }
  return out
}

export interface Capture {
  player: Player
  piece: number
}

/** 执行走法，返回被撞回机库的对方棋子 */
export function applyMove(pieces: Pieces, player: Player, move: Move): Capture[] {
  const mine = pieces[player - 1]
  if (!mine || move.piece < 0 || move.piece >= mine.length) return []
  mine[move.piece] = move.to

  const cell = absCell(player, move.to)
  if (cell == null || SAFE_CELLS.includes(cell)) return []

  const other: Player = player === 1 ? 2 : 1
  const theirs = pieces[other - 1]
  const captured: Capture[] = []
  for (let i = 0; i < theirs.length; i++) {
    if (onLoop(theirs[i]) && absCell(other, theirs[i]) === cell) {
      theirs[i] = HANGAR
      captured.push({ player: other, piece: i })
    }
  }
  return captured
}

/** 落点危不危险：对方任一子沿环线 1~6 步内能踩到这一格 */
function isDangerCell(pieces: Pieces, player: Player, pos: number): boolean {
  const cell = absCell(player, pos)
  if (cell == null || SAFE_CELLS.includes(cell)) return false
  const other: Player = player === 1 ? 2 : 1
  for (const pos2 of pieces[other - 1]) {
    if (!onLoop(pos2)) continue
    const c2 = absCell(other, pos2)!
    const dist = (cell - c2 + LOOP) % LOOP
    if (dist >= 1 && dist <= TAKEOFF) return true
  }
  return false
}

function capturesHere(pieces: Pieces, player: Player, move: Move): number {
  const cell = absCell(player, move.to)
  if (cell == null || SAFE_CELLS.includes(cell)) return 0
  const other: Player = player === 1 ? 2 : 1
  let n = 0
  for (const pos of pieces[other - 1]) {
    if (onLoop(pos) && absCell(other, pos) === cell) n++
  }
  return n
}

/** AI 打分：赢 > 撞子 > 起飞 > 抢安全格 > 前进，危险格扣分 */
function scoreMove(pieces: Pieces, player: Player, move: Move): number {
  const mine = pieces[player - 1]
  const from = mine[move.piece]
  let score = move.to * 0.5 // 默认偏好推进（越靠近终点越优先）
  if (move.to === GOAL) score += 1000
  const caps = capturesHere(pieces, player, move)
  if (caps > 0) score += 400 + caps * 50
  if (from === HANGAR) score += 200
  const cell = absCell(player, move.to)
  if (cell != null && SAFE_CELLS.includes(cell)) score += 60
  if (inHomeLane(move.to)) score += 40
  if (isDangerCell(pieces, player, move.to)) score -= 120
  return score
}

/** 他选哪一步：同分用骰子挑，保证可重放 */
export function aiChoose(pieces: Pieces, player: Player, dice: number, seed: string): Move | null {
  const moves = legalMoves(pieces[player - 1], dice)
  if (moves.length === 0) return null
  if (moves.length === 1) return moves[0]
  let bestScore = -Infinity
  let best: Move[] = []
  for (const m of moves) {
    const s = scoreMove(pieces, player, m)
    if (s > bestScore) {
      bestScore = s
      best = [m]
    } else if (s === bestScore) {
      best.push(m)
    }
  }
  if (best.length === 1) return best[0]
  return best[Math.floor(dice01(seed) * best.length) % best.length]
}
