import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 「他自己的事」的日历配额：偶尔一条才像真人，天天记就是刷屏。
// 规矩是两次至少隔 3 天、滚动一周最多 2 条。
// agent.ts 把状态写在 cwd/data/agent.json，所以先切到临时目录再动态 import。
process.chdir(mkdtempSync(join(tmpdir(), 'noct-os-cal-quota-')))

const { canCalendarAdd, noteCalendarAddLanded, syncTimeline, timeline, upcomingCharEvents } = await import('./agent.ts')

const DAY = 86_400_000
const T0 = new Date('2026-03-10T12:00:00').getTime()

test('空白配额下可以记；记一条之后立刻再记被拦', () => {
  assert.equal(canCalendarAdd(T0), true)
  noteCalendarAddLanded(T0)
  assert.equal(canCalendarAdd(T0 + 1000), false)
  // 隔满 3 天放行
  assert.equal(canCalendarAdd(T0 + 3 * DAY + 1000), true)
})

test('一周内记满 2 条后，就算隔够了 3 天也不放行', () => {
  const t = T0 + 20 * DAY
  noteCalendarAddLanded(t)
  noteCalendarAddLanded(t + 3 * DAY) // 两条都在 7 天窗口内
  // 距上一条隔满 3 天，但一周配额已用完
  assert.equal(canCalendarAdd(t + 6 * DAY + 1000), false)
  // 两条都滑出 7 天窗口后恢复
  assert.equal(canCalendarAdd(t + 11 * DAY), true)
})

test('syncTimeline 保留 kind；老客户端不带 kind 一律算纪念日', () => {
  syncTimeline({
    anniversaries: [
      { id: 'a1', title: '在一起', date: T0, yearly: true },
      { id: 'e1', title: '体检', date: T0 + DAY, yearly: false, kind: 'event' },
      { id: 'x1', title: '乱七八糟', date: T0, yearly: false, kind: 'nonsense' as 'event' },
    ],
  })
  const { anniversaries } = timeline()
  assert.equal(anniversaries.find((a) => a.id === 'a1')?.kind, 'anniversary')
  assert.equal(anniversaries.find((a) => a.id === 'e1')?.kind, 'event')
  assert.equal(anniversaries.find((a) => a.id === 'x1')?.kind, 'anniversary')
})

test('upcomingCharEvents 只挑未来两天内的他的事，纪念日不算', () => {
  const now = T0 + DAY
  syncTimeline({
    anniversaries: [
      { id: 'a1', title: '在一起', date: now + DAY, yearly: true, kind: 'anniversary' },
      { id: 'e1', title: '面试', date: now + 2 * DAY, yearly: false, kind: 'event' },
      { id: 'e2', title: '体检', date: now + 10 * DAY, yearly: false, kind: 'event' },
      { id: 'e3', title: '昨天的局', date: now - 2 * DAY, yearly: false, kind: 'event' },
    ],
  })
  assert.deepEqual(
    upcomingCharEvents(now, 2).map((e) => e.id),
    ['e1'],
  )
})
