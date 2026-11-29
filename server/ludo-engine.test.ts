import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GOAL,
  HANGAR,
  LOOP,
  LOOP_TRAVEL,
  SAFE_CELLS,
  absCell,
  aiChoose,
  applyMove,
  atGoal,
  initialPieces,
  legalMoves,
  rollDie,
} from './ludo-engine.ts'

test('掷骰子：种子确定、范围 1..6', () => {
  const a = rollDie('ludo|1')
  assert.ok(a >= 1 && a <= 6)
  assert.equal(rollDie('ludo|1'), a, '同种子同结果')
  const many = new Set(Array.from({ length: 24 }, (_, i) => rollDie(`ludo|s${i}`)))
  assert.ok(many.size >= 3, '不同种子应覆盖多个点数')
})

test('位置换算：起飞格、环线、航道、终点', () => {
  assert.equal(absCell(1, 0), 0)
  assert.equal(absCell(2, 0), 26)
  assert.equal(absCell(1, 25), 25)
  assert.equal(absCell(2, 25), (26 + 25) % LOOP)
  assert.equal(absCell(1, LOOP_TRAVEL), null, '航道是私人区域')
  assert.equal(absCell(1, GOAL), null)
})

test('合法走法：机库只有 6 能动，终点要精确', () => {
  const slots = [HANGAR, 0, 49, GOAL]
  assert.deepEqual(legalMoves(slots, 6), [
    { piece: 0, to: 0 },
    { piece: 1, to: 6 },
    { piece: 2, to: 55 },
  ])
  assert.deepEqual(legalMoves(slots, 5), [
    { piece: 1, to: 5 },
    { piece: 2, to: 54 },
  ])
  assert.deepEqual(legalMoves([HANGAR], 3), [], '机库里掷 3 只能干看着')
  assert.deepEqual(legalMoves([GOAL], 1), [], '到终点的子不再动')
})

test('起飞与撞子：落点压到对方就撞回机库', () => {
  const pieces = initialPieces()
  pieces[0][0] = 0 // 她在自己的起飞格（绝对 0）
  pieces[1][3] = 46 // 他在绝对 (26+46)%52=20
  // 她从相对 0 走到相对 20（绝对 20），正好撞他
  const caps = applyMove(pieces, 1, { piece: 0, to: 20 })
  assert.deepEqual(caps, [{ player: 2, piece: 3 }])
  assert.equal(pieces[1][3], HANGAR)
  assert.equal(pieces[0][0], 20)
})

test('安全格：停在各自起飞格撞不掉', () => {
  const pieces = initialPieces()
  pieces[0][0] = 0 // 她的起飞格（绝对 0）
  // 他从相对 20 走 6 步 → 相对 26，绝对 (26+26)%52 = 0，正好是她起飞格
  pieces[1][1] = 20
  const caps = applyMove(pieces, 2, { piece: 1, to: 26 })
  assert.deepEqual(caps, [], '起飞格安全')
  assert.equal(pieces[0][0], 0)
  assert.ok(SAFE_CELLS.includes(0) && SAFE_CELLS.includes(26))
})

test('回家航道与终点：撞不到航道里的子', () => {
  const pieces = initialPieces()
  pieces[0][2] = LOOP_TRAVEL + 2 // 她在航道里
  // 她在环线上的子走到绝对格和他在航道无关
  pieces[1][0] = 10
  const caps = applyMove(pieces, 2, { piece: 0, to: 10 })
  assert.deepEqual(caps, [])
  assert.equal(pieces[0][2], LOOP_TRAVEL + 2)
})

test('AI：能赢局就赢局，能撞子就撞子', () => {
  const pieces = initialPieces()
  pieces[1][0] = GOAL - 4
  pieces[0][1] = 30
  // 掷 4：0 号子直接到终点，应该优先于撞她（她不在落点上，这里只测到终点）
  const pick = aiChoose(pieces, 2, 4, 't')
  assert.deepEqual(pick, { piece: 0, to: GOAL })

  const pieces2 = initialPieces()
  pieces2[1][1] = 40 // 绝对 (26+40)%52=14
  pieces2[0][2] = 20 // 绝对 20；他从相对 40 走 6 步到相对 46，绝对 (26+46)%52=20，撞掉
  pieces2[1][2] = 0 // 另一架也能走 6 到相对 6（绝对 32），但没得撞
  const pick2 = aiChoose(pieces2, 2, 6, 't')
  assert.deepEqual(pick2, { piece: 1, to: 46 }, '优先撞子')
})

test('AI：没得走返回 null；同分选择可重放', () => {
  const pieces = initialPieces()
  assert.equal(aiChoose(pieces, 1, 3, 't'), null, '全在机库掷 3 没得走')

  const pieces2 = initialPieces()
  pieces2[0][0] = 5
  pieces2[0][1] = 5 // 两架同分
  const a = aiChoose(pieces2, 1, 2, 'ludo|seed')
  const b = aiChoose(pieces2, 1, 2, 'ludo|seed')
  assert.deepEqual(a, b, '同种子同选择')
})

test('到终点判定：四架全到才算', () => {
  assert.equal(atGoal([GOAL, GOAL, GOAL, GOAL]), true)
  assert.equal(atGoal([GOAL, GOAL, GOAL, GOAL - 1]), false)
  assert.equal(atGoal(initialPieces()[0]), false)
})

test('整局模拟：AI 对 AI 能在有限回合内打完（不会死循环）', () => {
  const pieces = initialPieces()
  let turn: 1 | 2 = 1
  let sixStreak = 0
  let rolls = 0
  let winner: 1 | 2 | null = null
  const MAX_ROLLS = 20_000
  while (rolls < MAX_ROLLS) {
    rolls++
    const dice = rollDie(`sim|${rolls}`)
    if (dice === 6) {
      sixStreak++
      if (sixStreak >= 3) {
        sixStreak = 0
        turn = turn === 1 ? 2 : 1
        continue
      }
    } else {
      sixStreak = 0
    }
    const move = aiChoose(pieces, turn, dice, `sim-move|${rolls}`)
    if (move) {
      applyMove(pieces, turn, move)
      if (atGoal(pieces[turn - 1])) {
        winner = turn
        break
      }
    }
    if (dice !== 6) {
      turn = turn === 1 ? 2 : 1
      sixStreak = 0
    }
  }
  assert.ok(winner, `应在 ${MAX_ROLLS} 掷内打完，实际只掷了 ${rolls} 次`)
})
