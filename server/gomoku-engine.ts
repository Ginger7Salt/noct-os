// 五子棋纯引擎：棋盘、胜负判定、候选点、启发式 AI、落子时间调度。
// 不碰网络、不碰磁盘、不读全局状态——所有随机都来自传入的种子，方便测试重放。
import { dice01 } from './journal.ts'

export const SIZE = 15
export const CELLS = SIZE * SIZE

/** 0=空，1=她（黑，先手），2=他（白） */
export type Player = 1 | 2
export type Board = Uint8Array

export function emptyBoard(): Board {
  return new Uint8Array(CELLS)
}

export function idx(x: number, y: number): number {
  return y * SIZE + x
}

function inBounds(x: number, y: number): boolean {
  return x >= 0 && x < SIZE && y >= 0 && y < SIZE
}

/** 落子。位置非法或已占用返回 false（不改棋盘） */
export function place(board: Board, x: number, y: number, player: Player): boolean {
  if (!inBounds(x, y)) return false
  const i = idx(x, y)
  if (board[i] !== 0) return false
  board[i] = player
  return true
}

export const DIRS: Array<[number, number]> = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
]

/** 过 (x,y) 的连线（含自身，按方向排序前未排序）。没成五返回 null。 */
export function findWin(board: Board, x: number, y: number): Array<[number, number]> | null {
  const p = board[idx(x, y)]
  if (!p) return null
  for (const [dx, dy] of DIRS) {
    const line: Array<[number, number]> = [[x, y]]
    for (const s of [1, -1]) {
      let nx = x + dx * s
      let ny = y + dy * s
      while (inBounds(nx, ny) && board[idx(nx, ny)] === p) {
        line.push([nx, ny])
        nx += dx * s
        ny += dy * s
      }
    }
    if (line.length >= 5) return line
  }
  return null
}

export function isBoardFull(board: Board): boolean {
  for (let i = 0; i < CELLS; i++) if (board[i] === 0) return false
  return true
}

// ---------------------------------------------------------- 候选点生成

/** 只考虑已有棋子周围两格内的空位；空棋盘返回天元 */
function candidateMoves(board: Board): number[] {
  const out: number[] = []
  let any = false
  const seen = new Uint8Array(CELLS)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (board[idx(x, y)] === 0) continue
      any = true
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (!inBounds(nx, ny)) continue
          const i = idx(nx, ny)
          if (board[i] === 0 && !seen[i]) {
            seen[i] = 1
            out.push(i)
          }
        }
      }
    }
  }
  return any ? out : [idx(7, 7)]
}

// -------------------------------------------------------------- 评估

/**
 * 假设 player 落在 i，沿某个方向取 9 格窗口（自己占中心），
 * 编码成 '1'自己 / '0'空 / '2'对方或墙，再按棋型串打分。
 */
function lineScore(board: Board, i: number, player: Player, dx: number, dy: number): number {
  const x0 = i % SIZE
  const y0 = Math.floor(i / SIZE)
  let s = ''
  for (let k = -4; k <= 4; k++) {
    if (k === 0) {
      s += '1'
      continue
    }
    const x = x0 + dx * k
    const y = y0 + dy * k
    if (!inBounds(x, y)) {
      s += '2'
      continue
    }
    const c = board[idx(x, y)]
    s += c === 0 ? '0' : c === player ? '1' : '2'
  }
  // 成五
  if (s.includes('11111')) return 10_000_000
  // 活四（含跳活四）
  if (s.includes('011110') || s.includes('0110110') || s.includes('0101110')) return 1_000_000
  // 活三（放在冲四前抓，避免被眠三串抢先）
  if (s.includes('01110') || s.includes('010110') || s.includes('011010')) return 10_000
  // 冲四（含跳冲四）
  if (
    s.includes('211110') ||
    s.includes('011112') ||
    s.includes('11011') ||
    s.includes('10111') ||
    s.includes('11101') ||
    s.includes('211101') ||
    s.includes('101112')
  )
    return 100_000
  // 眠三
  if (
    s.includes('11100') ||
    s.includes('00111') ||
    s.includes('10110') ||
    s.includes('01101') ||
    s.includes('11001') ||
    s.includes('10011')
  )
    return 1_000
  // 活二
  if (s.includes('00110') || s.includes('01100') || s.includes('01010') || s.includes('010010'))
    return 100
  return 10
}

/** 单点进攻分：四个方向求和，再给最大方向加权（兼顾做双威胁） */
function evaluatePoint(board: Board, i: number, player: Player): number {
  let total = 0
  let best = 0
  for (const [dx, dy] of DIRS) {
    const v = lineScore(board, i, player, dx, dy)
    total += v
    if (v > best) best = v
  }
  return total + best * 2
}

/** 对手方：1 ↔ 2 */
export function other(player: Player): Player {
  return player === 1 ? 2 : 1
}

/**
 * AI 选点（aiPlayer = 他执哪一方）：
 * 1. 自己能成五 → 直接赢
 * 2. 她能成五 → 必须挡
 * 3. 否则 进攻分 + 0.9×防守分 取最大，同分用种子打散
 */
export function aiChooseMove(board: Board, seed: string, aiPlayer: Player): number | null {
  const her: Player = other(aiPlayer)
  const cands = candidateMoves(board)
  if (!cands.length) return null
  // 1. 自己成五
  for (const i of cands) {
    board[i] = aiPlayer
    const win = findWin(board, i % SIZE, Math.floor(i / SIZE)) !== null
    board[i] = 0
    if (win) return i
  }
  // 2. 挡她成五
  for (const i of cands) {
    board[i] = her
    const win = findWin(board, i % SIZE, Math.floor(i / SIZE)) !== null
    board[i] = 0
    if (win) return i
  }
  // 3. 综合评分
  let bestScore = -1
  let best: number[] = []
  for (const i of cands) {
    const score = evaluatePoint(board, i, aiPlayer) + evaluatePoint(board, i, her) * 0.9
    if (score > bestScore) {
      bestScore = score
      best = [i]
    } else if (score === bestScore) {
      best.push(i)
    }
  }
  if (best.length === 1) return best[0]
  return best[Math.floor(dice01(seed) * best.length) % best.length]
}

// ---------------------------------------------------------- 落子时间

export type Availability = 'free' | 'busy' | 'sleeping'

const MIN = 60_000

/**
 * 他什么时候回这一手（纯函数）：
 * - 有空：1~5 分钟后（像顺手看了一眼手机）
 * - 正忙：忙完 + 0~2 分钟
 * - 睡觉：醒来 + 0~30 分钟（早上醒来才回是特性）
 * busyUntil 缺失或已过期时按最坏情况兜底（10 小时后）。
 */
export function scheduleAiMoveAt(
  now: number,
  availability: Availability,
  busyUntil: number | null,
  seed: string,
): number {
  const r = dice01(seed)
  if (availability === 'free') return now + Math.round((1 + r * 4) * MIN)
  const until = busyUntil != null && busyUntil > now ? busyUntil : now + 10 * 60 * MIN
  if (availability === 'busy') return until + Math.round((0.5 + r * 2) * MIN)
  return until + Math.round(r * 30 * MIN)
}
