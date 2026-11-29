import assert from 'node:assert/strict'
import { test } from 'node:test'
import { anniversaryDayInMonth, nextUpcomingAnniversary } from '../src/lib/calendar.ts'
import type { CalendarAnniversary } from '../src/lib/calendar.ts'

const date = (year: number, month: number, day: number) => new Date(year, month, day).getTime()
const anniversary = (id: string, year: number, month: number, day: number, yearly = false): CalendarAnniversary => ({
  id,
  title: id,
  date: date(year, month, day),
  yearly,
})

test('yearly anniversaries appear in the year being browsed', () => {
  const item = anniversary('annual', 2025, 7, 30, true)
  assert.equal(anniversaryDayInMonth(item, 2028, 7), 30)
  assert.equal(anniversaryDayInMonth(item, 2028, 6), null)
})

test('the next card skips past one-time anniversaries', () => {
  const now = date(2026, 10, 14)
  const past = anniversary('past', 2020, 0, 1)
  const later = anniversary('later', 2026, 11, 1)
  const sooner = anniversary('sooner', 2026, 10, 20)
  assert.equal(nextUpcomingAnniversary([past, later, sooner], now), sooner)
  assert.equal(nextUpcomingAnniversary([past], now), undefined)
})

test('the next card includes anniversaries happening today', () => {
  const today = anniversary('today', 2026, 10, 14)
  assert.equal(nextUpcomingAnniversary([today], date(2026, 10, 14)), today)
})
