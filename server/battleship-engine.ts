// ============================================================
// 海战棋（Salvo 齐射变体）纯引擎
//
// 和飞行棋引擎一样：这里没有任何网络、磁盘、全局状态，
// 所有随机都来自传进来的种子（dice01），所以每一局都能完整回放、
// 谁也没法赖账。判定纯粹是坐标比对，跟大模型没有半点关系。
//
// 为什么是齐射（Salvo）而不是标准战舰：
//   标准规则一人报一个坐标，一局要 40~50 个来回，异步玩下来得两三周，
//   跟当初否掉 UNO 是同一个毛病。齐射变体让双方每轮同时各发 SALVO 发，
//   服务器一次性结算，一局压到十几个来回，还多出一个"这轮往哪分兵"的真决策。
//
// 棋盘 8×8（A~H × 1~8），舰队 [4,3,3,2] 共 4 艘 12 格，每轮齐射 4 发。
// 这个组合是模拟出来的：中位 ~15 轮、p90 ~16 轮，一个下午能打完。
// ============================================================

import { dice01 } from './journal.ts'

export const SIZE = 8
export const FLEET = [4, 3, 3, 2]
export const SALVO = 4
export const CELLS = SIZE * SIZE

/** 一条船：占的格 + 已中弹的格（hits 是 cells 的子集） */
export interface Ship {
  len: number
  cells: number[]
  hits: number[]
}

/** 一块棋盘就是它的舰队 */
export type Board = Ship[]

export const rowOf = (cell: number) => Math.floor(cell / SIZE)
export const colOf = (cell: number) => cell % SIZE
export const cellOf = (row: number, col: number) => row * SIZE + col

/** 给人类看的坐标，如 A1 / H8 */
export function coordLabel(cell: number): string {
  return `${String.fromCharCode(65 + rowOf(cell))}${colOf(cell) + 1}`
}

export function parseCoord(text: string): number | null {
  const m = /^([a-hA-H])([1-8])$/.exec(text.trim())
  if (!m) return null
  return cellOf(m[1].toUpperCase().charCodeAt(0) - 65, Number(m[2]) - 1)
}

function inBounds(r: number, c: number): boolean {
  return r >= 0 && c >= 0 && r < SIZE && c < SIZE
}

/** 一艘船是否合法：不越界、不与已占格重叠 */
function cellsFree(cells: number[], occ: Set<number>): boolean {
  return cells.every((x) => !occ.has(x))
}

/**
 * 用种子铺出舰队。水平/垂直随机，不越界、不重叠。
 * 同一粒种子永远铺出同一支舰队——他的排布是这么来的，可验证、没法偷看。
 */
export function placeFleet(seed: string): Board {
  let k = 0
  const rnd = () => dice01(`${seed}|place|${k++}`)
  const occ = new Set<number>()
  const board: Board = []
  for (const len of FLEET) {
    let placed = false
    for (let tries = 0; tries < 800 && !placed; tries++) {
      const horizontal = rnd() < 0.5
      const r = Math.floor(rnd() * (horizontal ? SIZE : SIZE - len + 1))
      const c = Math.floor(rnd() * (horizontal ? SIZE - len + 1 : SIZE))
      if (!inBounds(r, c)) continue
      const cells: number[] = []
      for (let i = 0; i < len; i++) cells.push(horizontal ? cellOf(r, c + i) : cellOf(r + i, c))
      if (!cellsFree(cells, occ)) continue
      cells.forEach((x) => occ.add(x))
      board.push({ len, cells, hits: [] })
      placed = true
    }
    if (!placed) return placeFleet(`${seed}#retry`)
  }
  return board
}

/** 格 → 船下标，用于结算命中 */
export function occupancy(board: Board): Map<number, number> {
  const m = new Map<number, number>()
  board.forEach((s, i) => s.cells.forEach((x) => m.set(x, i)))
  return m
}

export function isSunk(ship: Ship): boolean {
  return ship.hits.length >= ship.len
}

export function aliveShips(board: Board): number {
  return board.filter((s) => !isSunk(s)).length
}

export function allSunk(board: Board): boolean {
  return board.every(isSunk)
}

export interface SalvoResult {
  board: Board
  /** 命中的格 */
  hits: number[]
  /** 落空的格 */
  misses: number[]
  /** 本轮被打沉的船下标 */
  sunk: number[]
}

/**
 * 对一块棋盘打一轮齐射，返回结算后的新棋盘（不改动入参）。
 * 重复坐标会被忽略，只算一发。
 */
export function resolveSalvo(board: Board, shots: number[]): SalvoResult {
  const occ = occupancy(board)
  const next: Board = board.map((s) => ({ len: s.len, cells: [...s.cells], hits: [...s.hits] }))
  const hits: number[] = []
  const misses: number[] = []
  const sunkSet = new Set<number>()
  const seen = new Set<number>()
  for (const cell of shots) {
    if (seen.has(cell)) continue
    seen.add(cell)
    const idx = occ.get(cell)
    if (idx === undefined) {
      misses.push(cell)
      continue
    }
    hits.push(cell)
    const ship = next[idx]
    if (!ship.hits.includes(cell)) ship.hits.push(cell)
    if (isSunk(ship)) sunkSet.add(idx)
  }
  return { board: next, hits, misses, sunk: [...sunkSet] }
}

// ---------------------------------------------------------- 他的瞄准

/**
 * 他这一轮要打的坐标。他看不见她的船，只有自己的开火记忆：
 *   - fired：已经打过的格（不再重复）
 *   - unresolved：命中但所属船还没沉的格，值得顺着摸
 * 策略是经典三段：先沿直线延伸已有命中，再补四邻，最后奇偶棋盘猎杀。
 * 顺序里掺了种子的抖动，所以他的偏好会慢慢被她摸出来，但不至于死板。
 */
export function aiChooseShots(
  fired: Set<number>,
  unresolved: number[],
  count: number,
  seed: string,
): number[] {
  let k = 0
  const rnd = () => dice01(`${seed}|aim|${k++}`)
  const picked: number[] = []
  const used = new Set<number>()
  const take = (cell: number): boolean => {
    if (picked.length >= count) return false
    if (used.has(cell) || fired.has(cell) || cell < 0 || cell >= CELLS) return false
    used.add(cell)
    picked.push(cell)
    return true
  }

  // 1) 两个以上未沉中弹格共线时，先把这条线两头堵上
  for (const x of extendLines(unresolved, fired)) if (!take(x)) break

  // 2) 补刀：未沉船只的中弹格四邻
  const neighbors: number[] = []
  for (const c of unresolved) {
    const r = rowOf(c)
    const col = colOf(c)
    for (const [dr, dc] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nr = r + dr
      const nc = col + dc
      if (nr < 0 || nc < 0 || nr >= SIZE || nc >= SIZE) continue
      const x = cellOf(nr, nc)
      if (!fired.has(x) && !used.has(x)) neighbors.push(x)
    }
  }
  shuffle(neighbors, rnd)
  for (const x of neighbors) if (!take(x)) break

  // 3) 猎杀：奇偶棋盘扫描（船至少 2 格，奇偶格必覆盖）
  if (picked.length < count) {
    const parity: number[] = []
    const rest: number[] = []
    for (let x = 0; x < CELLS; x++) {
      if (fired.has(x) || used.has(x)) continue
      ;((rowOf(x) + colOf(x)) % 2 === 0 ? parity : rest).push(x)
    }
    shuffle(parity, rnd)
    shuffle(rest, rnd)
    for (const x of parity) if (!take(x)) break
    for (const x of rest) if (!take(x)) break
  }
  return picked
}

/** 两个及以上未沉中弹格若共线，给出该线两端尚未开火的格 */
function extendLines(unresolved: number[], fired: Set<number>): number[] {
  const set = new Set(unresolved)
  const out: number[] = []
  const sameRowLeft = (x: number) => colOf(x) > 0 // x-1 仍在同一行
  const sameRowRight = (x: number) => colOf(x) < SIZE - 1 // x+1 仍在同一行
  for (const c of unresolved) {
    // 水平：c 的左/右邻居也是未沉中弹格，说明命中在一条横线上
    if ((sameRowLeft(c) && set.has(c - 1)) || (sameRowRight(c) && set.has(c + 1))) {
      let left = c
      while (sameRowLeft(left) && set.has(left - 1)) left--
      let right = c
      while (sameRowRight(right) && set.has(right + 1)) right++
      if (sameRowLeft(left) && !fired.has(left - 1)) out.push(left - 1)
      if (sameRowRight(right) && !fired.has(right + 1)) out.push(right + 1)
    }
    // 垂直
    if (set.has(c - SIZE) || set.has(c + SIZE)) {
      let up = c
      while (up - SIZE >= 0 && set.has(up - SIZE)) up -= SIZE
      let down = c
      while (down + SIZE < CELLS && set.has(down + SIZE)) down += SIZE
      if (up - SIZE >= 0 && !fired.has(up - SIZE)) out.push(up - SIZE)
      if (down + SIZE < CELLS && !fired.has(down + SIZE)) out.push(down + SIZE)
    }
  }
  return out
}

/** 种子洗牌（Fisher-Yates），保证同一种子同一顺序 */
function shuffle<T>(arr: T[], rnd: () => number): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
}
