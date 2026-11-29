import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePlanJson } from './agent.ts'
import { dayStartMs, todayKey } from './time.ts'

// 只测纯解析：把模型吐出来的 JSON 变成 DayPlan 的规则。
// 关键回归：昼伏夜出的人设（凌晨睡、上午醒）以前会被整份丢掉，只能退回兜底日程。

const NOW = new Date(2026, 9, 29, 11, 0, 0) // 2026-10-29
const DAY = todayKey(NOW)
const START = dayStartMs(DAY, NOW)
const H = 3_600_000

const nocturnal = JSON.stringify({
  wake: '10:30',
  sleep: '05:00',
  mood: '醒得晚，脑子慢',
  slots: [
    { start: '11:00', end: '13:00', title: '躺着刷手机' },
    { start: '22:00', end: '03:00', title: '赶稿', busy: true },
    { start: '03:30', end: '04:30', title: '睡前吃碗面' },
  ],
})

test('夜行动物的日程不再被丢掉：凌晨睡点算成次日', () => {
  const p = parsePlanJson(nocturnal, NOW)
  assert.ok(p)
  assert.equal(p.day, DAY)
  assert.equal(p.dayStart, START)
  assert.equal(p.fallback, undefined)
  assert.equal(p.wakeAt, START + 10.5 * H)
  // 05:00 → 次日凌晨，留一分钟余量给「睡觉」判定
  assert.ok(p.sleepAt > START + 28 * H && p.sleepAt < START + 29 * H)
  assert.ok(p.slots.every((s) => s.start >= p.wakeAt && s.end <= p.sleepAt + 60_000))
})

test('跨午夜的时间段接得住，且按开始时间排好序', () => {
  const p = parsePlanJson(nocturnal, NOW)
  assert.ok(p)
  assert.deepEqual(
    p.slots.map((s) => s.title),
    ['躺着刷手机', '赶稿', '睡前吃碗面'],
  )
  assert.equal(p.slots[1].start, START + 22 * H)
  assert.equal(p.slots[1].end, START + 27 * H) // 次日 03:00
  assert.equal(p.slots[1].busy, true)
})

test('普通作息照旧，跨午夜的尾巴也接得住', () => {
  const p = parsePlanJson(
    JSON.stringify({
      wake: '08:00',
      sleep: '23:30',
      mood: '平常',
      slots: [
        { start: '09:00', end: '11:00', title: '泡咖啡干活' },
        { start: '22:00', end: '00:30', title: '收尾' },
      ],
    }),
    NOW,
  )
  assert.ok(p)
  assert.equal(p.wakeAt, START + 8 * H)
  assert.equal(p.slots.length, 2)
  assert.equal(p.slots[1].end, START + 24.5 * H)
})

test('坏数据拦得下来：醒点离谱、非 JSON、段数太少', () => {
  assert.equal(
    parsePlanJson(
      JSON.stringify({
        wake: '15:00',
        sleep: '02:00',
        slots: [
          { start: '16:00', end: '18:00', title: '下午才起' },
          { start: '19:00', end: '20:00', title: '发呆' },
        ],
      }),
      NOW,
    ),
    null,
  )
  assert.equal(parsePlanJson('今天不想动', NOW), null)
  assert.equal(parsePlanJson('{"wake":"08:00","sleep":"23:00","slots":[]}', NOW), null)
})

test('超长时段丢掉，剩下的还能用', () => {
  const p = parsePlanJson(
    JSON.stringify({
      wake: '08:00',
      sleep: '23:00',
      mood: '还行',
      slots: [
        { start: '09:00', end: '22:00', title: '一口气十三小时' },
        { start: '10:00', end: '11:00', title: '喝水' },
        { start: '14:00', end: '16:00', title: '看书' },
      ],
    }),
    NOW,
  )
  assert.ok(p)
  assert.deepEqual(
    p.slots.map((s) => s.title),
    ['喝水', '看书'],
  )
})

test('坏条目跳过而不是整份作废', () => {
  const p = parsePlanJson(
    JSON.stringify({
      wake: '10:00',
      sleep: '04:00',
      mood: '还行',
      slots: [
        { start: '10:30', end: '11:30', title: '醒神' },
        { start: 'x', end: 'y', title: '时间乱码' },
        { start: '13:00', end: '15:00', title: 'a' },
        { start: '15:00', end: '17:00', title: '打游戏', busy: true },
      ],
    }),
    NOW,
  )
  assert.ok(p)
  assert.deepEqual(
    p.slots.map((s) => s.title),
    ['醒神', '打游戏'],
  )
})
