import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dice01, decideNight, materialFromEvents, nightDayOf, nightSchedule } from './journal.ts'
import type { EventRecord } from './events.ts'

// 只测纯逻辑：骰子、频率闸门、素材提炼、夜时间表。
// 生成（LLM 调用）和存储留给端到端验证，单测不碰 data/。

test('骰子确定性：同种子同结果，不同种子分布均匀', () => {
  assert.equal(dice01('diary|2026-10-29'), dice01('diary|2026-10-29'))
  const vals = Array.from({ length: 200 }, (_, i) => dice01(`x|${i}`))
  assert.ok(vals.every((v) => v >= 0 && v < 1))
  const low = vals.filter((v) => v < 0.5).length
  assert.ok(low > 60 && low < 140, `分布异常：${low}/200 落在前半`)
})

const someChat = { chatCount: 5, actionCount: 0 }

test('没实质内容的一夜：不写', () => {
  assert.equal(decideNight({ day: 'd', material: { chatCount: 0, actionCount: 0 }, prevKind: null, phase: 'diary' }), null)
  assert.equal(decideNight({ day: 'd', material: { chatCount: 2, actionCount: 0 }, prevKind: null, phase: 'diary' }), null)
  // 聊得少但落了动作，也算有内容（内容闸门放行后仍要过日记本身的骰子，
  // 所以看一批日期：只要不是全被内容闸门掐死就行）
  const anyDiary = Array.from({ length: 40 }, (_, i) => `day-${i}`).some(
    (day) => decideNight({ day, material: { chatCount: 1, actionCount: 1 }, prevKind: null, phase: 'diary' }) === 'diary',
  )
  assert.ok(anyDiary)
})

test('日记闸门按日期确定：同一天永远同结果', () => {
  const a = decideNight({ day: '2026-10-29', material: someChat, prevKind: null, phase: 'diary' })
  const b = decideNight({ day: '2026-10-29', material: someChat, prevKind: null, phase: 'diary' })
  assert.equal(a, b)
  // 大量日期里日记大约七成，梦大约两成：允许波动但别离谱
  let diary = 0
  let dream = 0
  for (let i = 0; i < 300; i++) {
    const day = `2026-0${(i % 9) + 1}-${String(i % 28 + 1).padStart(2, '0')}`
    if (decideNight({ day, material: someChat, prevKind: null, phase: 'diary' })) diary++
    if (decideNight({ day, material: someChat, prevKind: null, phase: 'dream' })) dream++
  }
  assert.ok(diary > 170 && diary < 250, `日记率异常：${diary}/300`)
  assert.ok(dream > 40 && dream < 110, `梦率异常：${dream}/300`)
})

test('梦不连续两晚', () => {
  for (let i = 0; i < 50; i++) {
    const day = `2026-09-${String(i + 1).padStart(2, '0')}`
    const solo = decideNight({ day, material: someChat, prevKind: null, phase: 'dream' })
    if (solo === 'dream') {
      assert.equal(decideNight({ day, material: someChat, prevKind: 'dream', phase: 'dream' }), null)
    }
  }
})

function ev(kind: string, payload: unknown, at = 1): EventRecord {
  return { at, kind, payload }
}

test('素材提炼：对话、动作、被吞掉的动作', () => {
  const m = materialFromEvents(
    [
      ev('chat.turn', { user: '今天吃了面', char: '什么面' }),
      ev('chat.turn', { user: '', char: '睡了吗', proactive: true }),
      ev('action.memo_write', { text: '买花' }),
      ev('action.gated', { kinds: ['photo'] }),
    ],
    '2026-10-29',
  )
  assert.equal(m.chatCount, 2)
  assert.equal(m.actionCount, 1) // gated 不算他做了的事
  assert.ok(m.hasContent)
  const text = m.lines.join('\n')
  assert.ok(text.includes('她：今天吃了面'))
  assert.ok(text.includes('你（主动找的）：睡了吗'))
  assert.ok(text.includes('记了条备忘「买花」'))
  assert.ok(!text.includes('photo'))
})

test('素材提炼：空的一天', () => {
  const m = materialFromEvents([], '2026-10-29')
  assert.equal(m.hasContent, false)
  assert.equal(m.lines.length, 0)
})

test('素材提炼：一局结束的游戏进素材', () => {
  const m = materialFromEvents(
    [
      ev('game.end', { game: 'gomoku', result: 'win', moves: 12 }),
      ev('game.end', { game: 'ludo', result: 'lose', rolls: 40 }),
      ev('game.end', { game: 'quiz', result: 'quit', answered: 2 }),
    ],
    '2026-10-29',
  )
  const text = m.lines.join('\n')
  assert.ok(text.includes('今天你们玩过的：五子棋（她赢了）；飞行棋（我赢了）；问答（中途停了）'), text)
  // 光玩游戏不算「有内容」，不该单独触发日记
  assert.equal(m.hasContent, false)
})

test('凌晨 6 点前算昨天那一夜', () => {
  assert.equal(nightDayOf(new Date(2026, 9, 30, 3, 30)), '2026-10-29')
  assert.equal(nightDayOf(new Date(2026, 9, 30, 6, 0)), '2026-10-30')
  assert.equal(nightDayOf(new Date(2026, 9, 30, 23, 59)), '2026-10-30')
})

test('一夜时间表：日记在睡前之后，梦在凌晨 3–5 点，梦晚于日记', () => {
  // 用一个不是今天的日期，避开当天日程
  const day = '2020-01-15'
  for (let i = 0; i < 20; i++) {
    const { diaryAt, dreamAt } = nightSchedule(day, new Date(2026, 9, 30, 12, 0))
    const dayStart = new Date(2020, 0, 15).getTime()
    assert.ok(diaryAt >= dayStart + 23.5 * 3_600_000, '日记不早于默认就寝')
    assert.ok(diaryAt <= dayStart + 24.5 * 3_600_000, '日记在就寝后一小时内')
    const nextDay = new Date(2020, 0, 16).getTime()
    assert.ok(dreamAt >= nextDay + 3 * 3_600_000 && dreamAt < nextDay + 5 * 3_600_000)
    assert.ok(dreamAt > diaryAt)
  }
  // 确定性：同一天重放一致
  const now = new Date(2026, 9, 30, 12, 0)
  assert.deepEqual(nightSchedule(day, now), nightSchedule(day, now))
})
