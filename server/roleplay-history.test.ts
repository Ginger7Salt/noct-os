import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyArchive, applyDelete } from './roleplay-history.ts'
import type { RoleplayGameView } from './roleplay.ts'

function game(id: string): RoleplayGameView {
  return {
    id,
    cards: { backgrounds: 'imperial', relationships: 'rivals', genres: 'intrigue' },
    cardLabels: { backgrounds: '古代宫廷', relationships: '宿敌', genres: '权谋' },
    userRole: '旧臣',
    charRole: '新帝',
    premise: `测试对局 ${id}`,
    round: 4,
    maxRounds: 4,
    status: 'ended',
    current: null,
    turns: [],
    ending: '结局',
    roast: '吐槽',
    startedAt: 1,
    endedAt: 2,
  }
}

test('历史归档：新记录置顶，同 id 重归档不重复', () => {
  let state = { games: [] as RoleplayGameView[] }
  state = applyArchive(state, game('a'))
  state = applyArchive(state, game('b'))
  assert.deepEqual(state.games.map((g) => g.id), ['b', 'a'])
  state = applyArchive(state, game('a'))
  assert.deepEqual(state.games.map((g) => g.id), ['a', 'b'])
})

test('历史归档：超出上限丢弃最旧记录', () => {
  let state = { games: [] as RoleplayGameView[] }
  for (let i = 0; i < 7; i++) state = applyArchive(state, game(`g${i}`), 5)
  assert.deepEqual(state.games.map((g) => g.id), ['g6', 'g5', 'g4', 'g3', 'g2'])
})

test('历史删除：按 id 删除并报告是否命中', () => {
  const state = { games: [game('a'), game('b')] }
  const hit = applyDelete(state, 'a')
  assert.equal(hit.removed, true)
  assert.deepEqual(hit.state.games.map((g) => g.id), ['b'])
  const miss = applyDelete(hit.state, 'zzz')
  assert.equal(miss.removed, false)
  assert.deepEqual(miss.state.games.map((g) => g.id), ['b'])
})
