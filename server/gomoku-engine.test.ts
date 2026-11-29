import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SIZE,
  emptyBoard,
  place,
  idx,
  findWin,
  isBoardFull,
  aiChooseMove,
  scheduleAiMoveAt,
} from './gomoku-engine.ts'

function put(board: Uint8Array, cells: Array<[number, number]>, p: 1 | 2) {
  for (const [x, y] of cells) assert.equal(place(board, x, y, p), true)
}

test('place：正常落子、重复落子、越界', () => {
  const b = emptyBoard()
  assert.equal(place(b, 3, 4, 1), true)
  assert.equal(b[idx(3, 4)], 1)
  assert.equal(place(b, 3, 4, 2), false)
  assert.equal(place(b, -1, 0, 1), false)
  assert.equal(place(b, SIZE, 0, 1), false)
})

test('findWin：横竖斜四个方向都能判胜', () => {
  const dirs: Array<[number, number]> = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ]
  for (const [dx, dy] of dirs) {
    const b = emptyBoard()
    const cells: Array<[number, number]> = []
    for (let k = 0; k < 5; k++) cells.push([5 + dx * k, 7 + dy * k])
    put(b, cells, 2)
    const w = findWin(b, cells[2][0], cells[2][1])
    assert.notEqual(w, null, `方向 ${dx},${dy} 应判胜`)
    assert.equal(w?.length, 5)
  }
})

test('findWin：四连不成胜、边界外不误判', () => {
  const b = emptyBoard()
  put(b, [[0, 0], [1, 0], [2, 0], [3, 0]], 1)
  assert.equal(findWin(b, 0, 0), null)
  assert.equal(findWin(b, 3, 0), null)
  const c = emptyBoard()
  put(c, [[0, 1], [1, 2], [2, 3], [3, 4]], 1)
  assert.equal(findWin(c, 1, 2), null)
})

test('findWin：六连也算赢（长连不特殊处理）', () => {
  const b = emptyBoard()
  put(b, [[2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5]], 1)
  const w = findWin(b, 4, 5)
  assert.notEqual(w, null)
  assert.equal(w!.length, 6)
})

test('isBoardFull', () => {
  const b = emptyBoard()
  assert.equal(isBoardFull(b), false)
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) place(b, x, y, (x + y) % 2 === 0 ? 1 : 2)
  assert.equal(isBoardFull(b), true)
})

test('AI：自己能成五时直接赢', () => {
  const b = emptyBoard()
  put(b, [[5, 5], [6, 5], [7, 5], [8, 5]], 2)
  put(b, [[5, 8], [6, 8], [7, 8]], 1)
  const m = aiChooseMove(b, 't1', 2)
  assert.ok(m === idx(4, 5) || m === idx(9, 5))
})

test('AI：她能成五时必挡', () => {
  const b = emptyBoard()
  put(b, [[5, 5], [6, 5], [7, 5], [8, 5]], 1)
  put(b, [[5, 9], [6, 9]], 2)
  const m = aiChooseMove(b, 't2', 2)
  assert.ok(m === idx(4, 5) || m === idx(9, 5), '必须堵在活四的一端')
})

test('AI：第一手落在天元附近', () => {
  const b = emptyBoard()
  place(b, 7, 7, 1)
  const m = aiChooseMove(b, 't3', 2)
  assert.notEqual(m, null)
  const x = m! % SIZE
  const y = Math.floor(m! / SIZE)
  assert.ok(Math.abs(x - 7) <= 2 && Math.abs(y - 7) <= 2)
})

test('AI：同种子同局面 → 同结果（确定性）', () => {
  const mk = () => {
    const b = emptyBoard()
    put(b, [[7, 7], [8, 8], [6, 8]], 1)
    put(b, [[8, 7], [9, 7], [7, 8]], 2)
    return b
  }
  assert.equal(aiChooseMove(mk(), 'seed-x', 2), aiChooseMove(mk(), 'seed-x', 2))
})

test('AI：防守优先——她活三时堵在延长线上', () => {
  const b = emptyBoard()
  put(b, [[4, 3], [5, 3], [6, 3]], 1)
  put(b, [[10, 10], [11, 11]], 2)
  const m = aiChooseMove(b, 't5', 2)
  const x = m! % SIZE
  const y = Math.floor(m! / SIZE)
  assert.equal(y, 3)
  assert.ok([2, 3, 7, 8].includes(x), `防守点应在活三延长线上，实际 (${x},${y})`)
})

test('AI：执黑（aiPlayer=1）时自己能成五直接赢', () => {
  const b = emptyBoard()
  put(b, [[2, 2], [3, 2], [4, 2], [5, 2]], 1)
  put(b, [[10, 10], [11, 11]], 2)
  const m = aiChooseMove(b, 't6', 1)!
  const x = m % SIZE
  const y = Math.floor(m / SIZE)
  assert.equal(y, 2)
  assert.ok([1, 6].includes(x), `应该自己成五，实际 (${x},${y})`)
})

test('AI：执黑（aiPlayer=1）时白方要成五必须挡', () => {
  const b = emptyBoard()
  put(b, [[2, 2], [3, 2], [4, 2], [5, 2]], 2)
  put(b, [[10, 10], [11, 11]], 1)
  const m = aiChooseMove(b, 't7', 1)!
  const x = m % SIZE
  const y = Math.floor(m / SIZE)
  assert.equal(y, 2)
  assert.ok([1, 6].includes(x), `应该挡白方成五，实际 (${x},${y})`)
})

test('AI：执黑（aiPlayer=1）时白方活三堵在延长线上', () => {
  const b = emptyBoard()
  put(b, [[4, 3], [5, 3], [6, 3]], 2)
  put(b, [[10, 10], [11, 11]], 1)
  const m = aiChooseMove(b, 't8', 1)!
  const x = m % SIZE
  const y = Math.floor(m / SIZE)
  assert.equal(y, 3)
  assert.ok([2, 3, 7, 8].includes(x), `防守点应在活三延长线上，实际 (${x},${y})`)
})

test('scheduleAiMoveAt：有空 → 1~5 分钟后', () => {
  const now = 1_700_000_000_000
  for (const s of ['a', 'b', 'c', 'd', 'e']) {
    const t = scheduleAiMoveAt(now, 'free', null, s)
    assert.ok(t > now && t <= now + 5 * 60_000 + 1)
  }
})

test('scheduleAiMoveAt：正忙 → 忙完 + 0~2 分钟', () => {
  const now = 1_700_000_000_000
  const until = now + 45 * 60_000
  for (const s of ['a', 'b', 'c']) {
    const t = scheduleAiMoveAt(now, 'busy', until, s)
    assert.ok(t >= until && t <= until + 2.5 * 60_000)
  }
})

test('scheduleAiMoveAt：睡觉 → 醒来 + 0~30 分钟', () => {
  const now = 1_700_000_000_000
  const wake = now + 7 * 3_600_000
  for (const s of ['a', 'b', 'c']) {
    const t = scheduleAiMoveAt(now, 'sleeping', wake, s)
    assert.ok(t >= wake && t <= wake + 30 * 60_000)
  }
})

test('scheduleAiMoveAt：busyUntil 缺失时兜底，不回到过去', () => {
  const now = 1_700_000_000_000
  const t = scheduleAiMoveAt(now, 'sleeping', null, 'z')
  assert.ok(t > now)
  const t2 = scheduleAiMoveAt(now, 'busy', now - 1000, 'z')
  assert.ok(t2 > now)
})

test('scheduleAiMoveAt：同种子同输入 → 同结果', () => {
  const now = 1_700_000_000_000
  assert.equal(
    scheduleAiMoveAt(now, 'sleeping', now + 3_600_000, 'same'),
    scheduleAiMoveAt(now, 'sleeping', now + 3_600_000, 'same'),
  )
})
