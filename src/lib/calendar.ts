import { daysUntil } from './useClock.ts'

export interface CalendarAnniversary {
  id: string
  title: string
  date: number
  yearly: boolean
  kind?: 'anniversary' | 'event'
}

export function anniversaryDayInMonth(anniversary: CalendarAnniversary, year: number, month: number): number | null {
  const source = new Date(anniversary.date)
  if (!anniversary.yearly && anniversary.id !== 'together') {
    return source.getFullYear() === year && source.getMonth() === month
      ? source.getDate()
      : null
  }

  const occurrence = new Date(year, source.getMonth(), source.getDate())
  return occurrence.getMonth() === month ? occurrence.getDate() : null
}

export function nextUpcomingAnniversary(
  anniversaries: CalendarAnniversary[],
  now: number,
): CalendarAnniversary | undefined {
  return anniversaries
    .filter((anniversary) => anniversary.kind !== 'event')
    .map((anniversary) => ({
      anniversary,
      daysLeft: daysUntil(
        anniversary.date,
        anniversary.yearly || anniversary.id === 'together',
        now,
      ),
    }))
    .filter(({ daysLeft }) => daysLeft >= 0)
    .sort((a, b) => a.daysLeft - b.daysLeft)[0]?.anniversary
}
