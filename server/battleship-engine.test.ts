import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CELLS,
  FLEET,
  SIZE,
  aiChooseShots,
  aliveShips,
  allSunk,
  cellOf,
  coordLabel,
  parseCoord,
  placeFleet,
  resolveSalvo,
  rowOf,
  colOf,
} from './battleship-engine.ts'

test('坐标换算：A1..H8 双向可逆', () => {
  assert.equal(coordLabel(0), 'A1')
  assert.equal(coordLabel(CELLS - 1), 'H8')
  for (let c = 0; c < CELLS; c++) {
    assert.equal(parseCoord(coordLabel(c)), c, `${c} 往返一致`)
  }
  assert.equal(parseCoord('a3'), parseCoord('A3'), '大小写无所谓')
  assert.equal(parseCoord('I1'), null, '越界行不合法')
  assert.equal(parseCoord('A9'), null, '越界列不合法')
  assert.equal(parseCoord(''), null)
})

test('铺舰队：同种子同排布，不越界不重叠，船长远照清单', () => {
  const a = placeFleet('bs|seed-1')
  const b = placeFleet('bs|seed-1')
  assert.deepEqual(a, b, '同一粒种子铺出同一支舰队')
  assert.notDeepEqual(a, placeFleet('bs|seed-2'), '不同种子铺出不同舰队')

  assert.deepEqual(
    a.map((s) => s.len),
    FLEET,
  )
  const seen = new Set<number>()
  for (const ship of a) {
    assert.equal(ship.hits.length, 0)
    assert.equal(ship.cells.length, ship.len)
    const rows = new Set(ship.cells.map(rowOf))
    const cols = new Set(ship.cells.map(colOf))
    // 要么整条横着（一行），要么整条竖着（一列）
    assert.ok(rows.size === 1 || cols.size === 1, '船必须是直线')
    for (const c of ship.cells) {
      assert.ok(c >= 0 && c < CELLS, '不越界')
      assert.ok(!seen.has(c), '船之间不重叠')
      seen.add(c)
    }
  }
  // 换一批种子多跑几遍，确认没有铺不满的情况
  for (let i = 0; i < 200; i++) {
    const board = placeFleet(`bs|bulk|${i}`)
    assert.equal(board.length, FLEET.length)
    assert.equal(new Set(board.flatMap((s) => s.cells)).size, FLEET.reduce((x, y) => x + y, 0))
  }
})

test('齐射结算：命中、落空、沉船，且不改动原棋盘', () => {
  const board = [
    { len: 2, cells: [cellOf(0, 0), cellOf(0, 1)], hits: [] },
    { len: 3, cells: [cellOf(3, 3), cellOf(4, 3), cellOf(5, 3)], hits: [] },
  ]
  const frozen = JSON.stringify(board)
  const r = resolveSalvo(board, [cellOf(0, 0), cellOf(0, 1), cellOf(3, 3), cellOf(7, 7)])
  assert.equal(JSON.stringify(board), frozen, '入参棋盘没被动过')
  assert.deepEqual(r.hits.sort((x, y) => x - y), [cellOf(0, 0), cellOf(0, 1), cellOf(3, 3)].sort((x, y) => x - y))
  assert.deepEqual(r.misses, [cellOf(7, 7)])
  assert.deepEqual(r.sunk, [0], '只有两格那条沉了')
  assert.equal(aliveShips(r.board), 1)
  assert.equal(allSunk(r.board), false)

  const r2 = resolveSalvo(r.board, [cellOf(4, 3), cellOf(5, 3)])
  assert.deepEqual(r2.sunk, [1])
  assert.equal(allSunk(r2.board), true)
})

test('齐射结算：重复坐标只算一发', () => {
  const board = [{ len: 2, cells: [cellOf(2, 2), cellOf(2, 3)], hits: [] }]
  const r = resolveSalvo(board, [cellOf(2, 2), cellOf(2, 2), cellOf(2, 2)])
  assert.deepEqual(r.hits, [cellOf(2, 2)])
  assert.equal(r.board[0].hits.length, 1, '同一格不会被记两次')
})

test('他的瞄准：确定、不重复、不重复开火、数量够', () => {
  const fired = new Set<number>([0, 1, 2, 3])
  const a = aiChooseShots(fired, [], 4, 'bs|aim|1')
  assert.equal(a.length, 4)
  assert.equal(new Set(a).size, 4, '本轮内部不重复')
  assert.ok(a.every((x) => !fired.has(x)), '不打打过的格')
  assert.deepEqual(a, aiChooseShots(fired, [], 4, 'bs|aim|1'), '同种子同选择')
  assert.notDeepEqual(a, aiChooseShots(fired, [], 4, 'bs|aim|2'))

  // 没格子可打时，最多只能给出剩下的
  const almostAll = new Set<number>(Array.from({ length: CELLS - 2 }, (_, i) => i))
  const rest = aiChooseShots(almostAll, [], 4, 'bs|aim|3')
  assert.equal(rest.length, 2)
})

test('他的瞄准：先补刀未沉的船，不会跑去乱猜', () => {
  // 已知 (4,4) 命中且船未沉，四邻里必须优先出现
  const fired = new Set<number>([cellOf(4, 4)])
  const shots = aiChooseShots(fired, [cellOf(4, 4)], 4, 'bs|aim|3')
  const neighbors = new Set([cellOf(3, 4), cellOf(5, 4), cellOf(4, 3), cellOf(4, 5)])
  assert.ok(
    shots.slice(0, 4).every((x) => neighbors.has(x)),
    `应该只打四邻，实际 ${shots.map(coordLabel).join(' ')}`,
  )
})

test('他的瞄准：两个未沉命中连成线时，先堵线的两端', () => {
  const hits = [cellOf(2, 3), cellOf(2, 4)]
  const fired = new Set<number>(hits)
  const shots = aiChooseShots(fired, hits, 2, 'bs|aim|5')
  assert.deepEqual(new Set(shots), new Set([cellOf(2, 2), cellOf(2, 5)]))
})

test('自我对局：一定能打完，轮数落在预期区间', () => {
  const rounds: number[] = []
  for (let i = 0; i < 60; i++) {
    const seed = `bs|selfplay|${i}`
    let hers = placeFleet(`${seed}|she`)
    let his = placeFleet(`${seed}|he`)
    const herFired = new Set<number>()
    const hisFired = new Set<number>()
    let unresolvedHer: number[] = []
    let unresolvedHis: number[] = []
    let n = 0
    while (aliveShips(hers) > 0 && aliveShips(his) > 0 && n < 200) {
      n++
      const herShots = aiChooseShots(hisFired, unresolvedHis, 4, `${seed}|r${n}|she`)
      const hisShots = aiChooseShots(herFired, unresolvedHer, 4, `${seed}|r${n}|he`)
      herShots.forEach((x) => hisFired.add(x))
      hisShots.forEach((x) => herFired.add(x))
      const onHis = resolveSalvo(his, herShots)
      const onHers = resolveSalvo(hers, hisShots)
      his = onHis.board
      hers = onHers.board
      unresolvedHis = his.flatMap((s) => (s.hits.length > 0 && s.hits.length < s.len ? s.hits : []))
      unresolvedHer = hers.flatMap((s) => (s.hits.length > 0 && s.hits.length < s.len ? s.hits : []))
    }
    assert.ok(aliveShips(hers) === 0 || aliveShips(his) === 0, `第 ${i} 局没打完`)
    rounds.push(n)
  }
  rounds.sort((a, b) => a - b)
  const median = rounds[Math.floor(rounds.length / 2)]
  assert.ok(median >= 8 && median <= 25, `中位轮数异常：${median}`)
  assert.ok(rounds[rounds.length - 1] < 40, `最长一局过长：${rounds[rounds.length - 1]}`)
})

test('棋盘尺寸：8×8，舰队 4 艘 12 格', () => {
  assert.equal(SIZE, 8)
  assert.equal(CELLS, 64)
  assert.equal(FLEET.reduce((a, b) => a + b, 0), 12)
})
