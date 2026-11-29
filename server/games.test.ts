import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeGames, isGameId, isGameResult } from './games.ts'
import type { EventRecord } from './events.ts'

// 只测纯汇总逻辑；写事件（appendEvent）留给端到端验证，单测不碰 data/。

function ev(kind: string, payload: Record<string, unknown>, at = 1000): EventRecord {
  return { at, kind, payload }
}

test('空事件流：每款游戏都是零状态', () => {
  const sum = summarizeGames([])
  assert.equal(sum.length, 5)
  for (const s of sum) {
    assert.deepEqual(
      { plays: s.plays, wins: s.wins, losses: s.losses, draws: s.draws, quits: s.quits, playing: s.playing, lastPlayedAt: s.lastPlayedAt },
      { plays: 0, wins: 0, losses: 0, draws: 0, quits: 0, playing: false, lastPlayedAt: null },
    )
  }
})

test('胜负场次与在局状态', () => {
  const sum = summarizeGames([
    ev('game.start', { game: 'gomoku' }, 1),
    ev('game.end', { game: 'gomoku', result: 'win' }, 2),
    ev('game.start', { game: 'gomoku' }, 3),
    ev('game.end', { game: 'gomoku', result: 'lose' }, 4),
    ev('game.start', { game: 'gomoku' }, 5),
    ev('game.end', { game: 'gomoku', result: 'draw' }, 6),
    ev('game.start', { game: 'gomoku' }, 7),
    ev('game.end', { game: 'gomoku', result: 'quit' }, 8),
  ])
  const g = sum.find((s) => s.game === 'gomoku')!
  assert.deepEqual(
    { plays: g.plays, wins: g.wins, losses: g.losses, draws: g.draws, quits: g.quits, playing: g.playing, lastPlayedAt: g.lastPlayedAt },
    { plays: 4, wins: 1, losses: 1, draws: 1, quits: 1, playing: false, lastPlayedAt: 8 },
  )
})

test('开了局没打完 → playing=true，不计场次', () => {
  const sum = summarizeGames([
    ev('game.start', { game: 'ludo' }, 10),
    ev('game.end', { game: 'ludo', result: 'win' }, 20),
    ev('game.start', { game: 'ludo', questionCount: 5 }, 30),
  ])
  const l = sum.find((s) => s.game === 'ludo')!
  assert.equal(l.plays, 1)
  assert.equal(l.wins, 1)
  assert.equal(l.playing, true)
  assert.equal(l.lastPlayedAt, 30)
})

test('脏数据不炸：未知游戏、未知结果、非游戏事件都跳过', () => {
  const sum = summarizeGames([
    ev('chat.turn', { role: 'user' }),
    ev('game.start', { game: 'chess' }),
    ev('game.end', { game: 'quiz', result: '逃跑' }),
    ev('game.end', { game: 'quiz' }),
    ev('game.start', { nope: 1 }),
  ])
  const q = sum.find((s) => s.game === 'quiz')!
  assert.equal(q.plays, 0)
  assert.equal(q.playing, false)
})

test('end 没有先 start 也认账（事件流被截断时不误伤）', () => {
  const sum = summarizeGames([ev('game.end', { game: 'quiz', result: 'win' }, 5)])
  const q = sum.find((s) => s.game === 'quiz')!
  assert.equal(q.plays, 1)
  assert.equal(q.wins, 1)
  assert.equal(q.playing, false)
})

test('类型守卫', () => {
  assert.ok(isGameId('gomoku'))
  assert.ok(!isGameId('gomoku2'))
  assert.ok(!isGameId(42))
  assert.ok(isGameResult('draw'))
  assert.ok(!isGameResult('win '))
})
