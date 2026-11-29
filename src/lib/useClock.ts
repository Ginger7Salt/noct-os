import { useEffect, useState } from 'react'

export function useClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000)
    return () => clearInterval(id)
  }, [])
  return now
}

export function formatTime(d: Date) {
  return `${d.getHours().toString().padStart(2, '0')}:${d
    .getMinutes()
    .toString()
    .padStart(2, '0')}`
}

export function formatBubbleTime(ts: number) {
  return formatTime(new Date(ts))
}

export function formatDate(d: Date) {
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

export function formatWeekday(d: Date) {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]
}

/** 两个时间点相差的整天数 */
export function daysBetween(from: number, to: number) {
  const a = new Date(from)
  const b = new Date(to)
  a.setHours(0, 0, 0, 0)
  b.setHours(0, 0, 0, 0)
  return Math.round((b.getTime() - a.getTime()) / 86_400_000)
}

/** 距离下一次纪念日还有多少天（yearly 会滚到今年/明年） */
export function daysUntil(date: number, yearly: boolean, now = Date.now()) {
  const target = new Date(date)
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const next = new Date(target)
  next.setHours(0, 0, 0, 0)
  if (yearly) {
    next.setFullYear(today.getFullYear())
    if (next.getTime() < today.getTime()) next.setFullYear(today.getFullYear() + 1)
  }
  return Math.round((next.getTime() - today.getTime()) / 86_400_000)
}
