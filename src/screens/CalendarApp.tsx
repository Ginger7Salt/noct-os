import { useMemo, useState } from 'react'
import type { Anniversary, OsState } from '../lib/types'
import { daysBetween, daysUntil, formatWeekday, useClock } from '../lib/useClock'
import { anniversaryDayInMonth, nextUpcomingAnniversary } from '../lib/calendar'
import { AppBackButton } from '../components/AppBackButton'

interface Props {
  os: OsState
  onChange: (next: OsState) => void
  onBack: () => void
}

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六']

function uid() {
  return Math.random().toString(36).slice(2, 10)
}

function toInputDate(ts: number) {
  const d = new Date(ts)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/** 小组件同款小圆点日期：2025.08.30 */
function formatDot(ts: number) {
  const d = new Date(ts)
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}

function formatChinese(d: Date) {
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

function repeatsYearly(a: Anniversary) {
  return a.yearly || a.id === 'together'
}

/** 下一次（或今年/明年）发生的日期 */
function nextOccurrence(a: Anniversary, now: Date): Date {
  const d = new Date(a.date)
  if (!repeatsYearly(a)) return startOfDay(d)
  let next = new Date(now.getFullYear(), d.getMonth(), d.getDate())
  if (next < startOfDay(now)) next = new Date(now.getFullYear() + 1, d.getMonth(), d.getDate())
  return next
}

/** 上一次发生的日期（用于算进度条总长） */
function lastOccurrence(a: Anniversary, now: Date): Date {
  const next = nextOccurrence(a, now)
  if (!repeatsYearly(a)) return startOfDay(new Date(a.date))
  return new Date(next.getFullYear() - 1, next.getMonth(), next.getDate())
}

/** 「1 年 2 个月 5 天」 */
function elapsedLabel(from: Date, to: Date) {
  let years = to.getFullYear() - from.getFullYear()
  let months = to.getMonth() - from.getMonth()
  let days = to.getDate() - from.getDate()
  if (days < 0) {
    months -= 1
    const prevMonthEnd = new Date(to.getFullYear(), to.getMonth(), 0).getDate()
    days += prevMonthEnd
  }
  if (months < 0) {
    years -= 1
    months += 12
  }
  const parts: string[] = []
  if (years > 0) parts.push(`${years} 年`)
  if (months > 0) parts.push(`${months} 个月`)
  if (days > 0 || parts.length === 0) parts.push(`${days} 天`)
  return parts.join(' ')
}

function leftLabel(left: number) {
  if (left === 0) return '就是今天'
  if (left > 0) return `${left} 天后`
  return `${-left} 天前`
}

export function CalendarApp({ os, onChange, onBack }: Props) {
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(() => toInputDate(Date.now()))
  const [yearly, setYearly] = useState(true)
  const now = useClock()
  const today = useMemo(() => startOfDay(now), [now])
  const [cursor, setCursor] = useState(() => ({ y: new Date().getFullYear(), m: new Date().getMonth() }))
  const [selected, setSelected] = useState<number | null>(null)

  const together = daysBetween(os.togetherSince, now.getTime()) + 1

  /** 倒计时列表只看纪念日；他自己记的事（kind==='event'）单独一组 */
  const sorted = useMemo(
    () =>
      os.anniversaries
        .filter((a) => a.kind !== 'event')
        .sort(
          (a, b) =>
            daysUntil(a.date, repeatsYearly(a), now.getTime()) - daysUntil(b.date, repeatsYearly(b), now.getTime()),
        ),
    [os.anniversaries, now],
  )

  /** 他自己往日历里记的安排，按发生时间排 */
  const events = useMemo(
    () => os.anniversaries.filter((a) => a.kind === 'event').sort((a, b) => a.date - b.date),
    [os.anniversaries],
  )

  /** 月历格子：每天带上落在当天的纪念日 */
  const cells = useMemo(() => {
    const first = new Date(cursor.y, cursor.m, 1)
    const daysInMonth = new Date(cursor.y, cursor.m + 1, 0).getDate()
    const lead = first.getDay()
    const marksByDay = new Map<number, Anniversary[]>()
    for (const a of os.anniversaries) {
      const day = anniversaryDayInMonth(a, cursor.y, cursor.m)
      if (day != null) {
        const list = marksByDay.get(day)
        if (list) list.push(a)
        else marksByDay.set(day, [a])
      }
    }
    const list: Array<{ day: number | null; marks: Anniversary[] }> = []
    for (let i = 0; i < lead; i += 1) list.push({ day: null, marks: [] })
    for (let d = 1; d <= daysInMonth; d += 1) list.push({ day: d, marks: marksByDay.get(d) ?? [] })
    while (list.length % 7 !== 0) list.push({ day: null, marks: [] })
    return list
  }, [cursor, os.anniversaries])

  const next = nextUpcomingAnniversary(sorted, now.getTime())
  const nextLeft = next ? daysUntil(next.date, repeatsYearly(next), now.getTime()) : 0
  const nextTotal = next
    ? Math.max(1, daysBetween(lastOccurrence(next, now).getTime(), nextOccurrence(next, now).getTime()))
    : 1
  const nextDone = next ? Math.min(1, Math.max(0, (nextTotal - Math.abs(nextLeft)) / nextTotal)) : 0

  const isCurrentMonth = cursor.y === today.getFullYear() && cursor.m === today.getMonth()
  const selectedMarks = selected == null ? [] : (cells.find((c) => c.day === selected)?.marks ?? [])

  const shiftMonth = (delta: number) => {
    setSelected(null)
    setCursor((c) => {
      const d = new Date(c.y, c.m + delta, 1)
      return { y: d.getFullYear(), m: d.getMonth() }
    })
  }

  const backToToday = () => {
    setCursor({ y: today.getFullYear(), m: today.getMonth() })
    setSelected(today.getDate())
  }

  const openAdd = () => {
    if (!adding && selected != null && isCurrentMonth) {
      const m = String(cursor.m + 1).padStart(2, '0')
      const d = String(selected).padStart(2, '0')
      setDate(`${cursor.y}-${m}-${d}`)
    }
    setAdding(!adding)
  }

  const add = () => {
    const t = title.trim()
    if (!t || !date) return
    const ts = new Date(`${date}T00:00:00`).getTime()
    onChange({
      ...os,
      anniversaries: [...os.anniversaries, { id: uid(), title: t, date: ts, yearly }],
    })
    const d = new Date(ts)
    setCursor({ y: d.getFullYear(), m: d.getMonth() })
    setSelected(d.getDate())
    setTitle('')
    setYearly(true)
    setAdding(false)
  }

  const remove = (id: string) => {
    onChange({ ...os, anniversaries: os.anniversaries.filter((a) => a.id !== id) })
  }

  const jumpTo = (a: Anniversary) => {
    const d = nextOccurrence(a, now)
    setCursor({ y: d.getFullYear(), m: d.getMonth() })
    setSelected(d.getDate())
  }

  return (
    <div className="app-body calendar-app">
      <div className="app-toolbar">
        <AppBackButton onBack={onBack} />
        <span className="app-toolbar-title">纪念日</span>
        <button type="button" className="app-toolbar-btn" onClick={openAdd}>
          {adding ? '收起' : '添加'}
        </button>
      </div>

      <section className="cal-hero">
        <div className="cal-hero-head">
          <span className="cal-hero-label">在一起</span>
          <span className="cal-hero-since">{formatDot(os.togetherSince)}</span>
        </div>
        <div className="cal-hero-count">
          <span className="cal-hero-num">{together}</span>
          <span className="cal-hero-unit">天</span>
          <svg className="cal-hero-heart" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 21s-7.5-4.9-10-9.3C.4 8.9 2.3 5 6 5c2 0 3.4 1.1 4.2 2.4h.6C11.6 6.1 13 5 15 5c3.7 0 5.6 3.9 4 6.7C16.5 16.1 12 21 12 21z" />
          </svg>
        </div>
        <div className="cal-hero-sub">已经 {elapsedLabel(new Date(os.togetherSince), today)}</div>
        {next && (
          <div className="cal-hero-next">
            <div className="cal-hero-next-row">
              <span className="cal-hero-next-name">{next.title}</span>
              <span className="cal-hero-next-left">{nextLeft === 0 ? '今天' : `还有 ${nextLeft} 天`}</span>
            </div>
            <div className="cal-bar">
              <div className="cal-bar-fill" style={{ width: `${Math.round(nextDone * 100)}%` }} />
            </div>
          </div>
        )}
      </section>

      <section className="cal-card cal-month">
        <div className="cal-month-bar">
          <div className="cal-nav">
            <button type="button" aria-label="上个月" onClick={() => shiftMonth(-1)}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </button>
            <button type="button" aria-label="下个月" onClick={() => shiftMonth(1)}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </div>
          <button type="button" className="cal-month-title" onClick={backToToday}>
            {cursor.y} 年 {cursor.m + 1} 月
            {!isCurrentMonth && <span className="cal-month-today">回到今天</span>}
          </button>
        </div>

        <div className="cal-weekdays">
          {WEEKDAY_LABELS.map((w, i) => (
            <span key={w} className={i === 0 || i === 6 ? 'is-weekend' : undefined}>
              {w}
            </span>
          ))}
        </div>

        <div className="cal-grid">
          {cells.map((cell, i) => {
            if (cell.day == null) {
              return <span key={`b${i}`} className="cal-cell is-blank" />
            }
            const d = new Date(cursor.y, cursor.m, cell.day)
            const isToday = isCurrentMonth && cell.day === today.getDate()
            const weekend = d.getDay() === 0 || d.getDay() === 6
            return (
              <button
                key={cell.day}
                type="button"
                className={[
                  'cal-cell',
                  isToday ? 'is-today' : '',
                  selected === cell.day ? 'is-selected' : '',
                  weekend ? 'is-weekend' : '',
                  cell.marks.length > 0 ? 'is-marked' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => setSelected(selected === cell.day ? null : cell.day)}
              >
                <span className="cal-cell-num">{cell.day}</span>
                <span className="cal-cell-dots">
                  {cell.marks.slice(0, 3).map((a) => (
                    <i key={a.id} />
                  ))}
                </span>
              </button>
            )
          })}
        </div>

        {selectedMarks.length > 0 && (
          <div className="cal-day-note">
            {selectedMarks.map((a) => (
              <span key={a.id} className="cal-day-note-item">
                {a.title}
              </span>
            ))}
          </div>
        )}
      </section>

      {adding && (
        <section className="cal-card cal-form">
          <label className="field">
            <span>名称</span>
            <input
              value={title}
              placeholder="比如：第一次看电影"
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && add()}
            />
          </label>
          <label className="field">
            <span>日期</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <div className="field row">
            <span>每年重复</span>
            <button
              type="button"
              role="switch"
              aria-checked={yearly}
              className={yearly ? 'cal-switch is-on' : 'cal-switch'}
              onClick={() => setYearly(!yearly)}
            >
              <span className="cal-switch-knob" />
            </button>
          </div>
          <button type="button" className="primary-btn cal-form-save" onClick={add}>
            记下这一天
          </button>
        </section>
      )}

      <section className="cal-list">
        <div className="cal-list-head">
          <span>倒计时</span>
          <span className="cal-list-count">{sorted.length} 个</span>
        </div>
        {sorted.length === 0 && <div className="cal-empty">还没有纪念日，点右上角「添加」记一个吧</div>}
        {sorted.map((a) => {
          const d = nextOccurrence(a, now)
          const yearly = repeatsYearly(a)
          const left = daysUntil(a.date, yearly, now.getTime())
          return (
            <div key={a.id} className={left === 0 ? 'cal-row is-today' : 'cal-row'} onClick={() => jumpTo(a)}>
              <div className="cal-row-when">
                <span className="cal-row-day">{d.getDate()}</span>
                <span className="cal-row-mon">{d.getMonth() + 1}月</span>
              </div>
              <div className="cal-row-main">
                <div className="cal-row-title">{a.title}</div>
                <div className="cal-row-date">
                  {formatChinese(d)} {formatWeekday(d)}
                  {yearly && ' · 每年'}
                </div>
              </div>
              <div className={left < 0 ? 'cal-row-left is-past' : 'cal-row-left'}>{leftLabel(left)}</div>
              <button
                type="button"
                className="cal-row-del"
                aria-label={`删除 ${a.title}`}
                onClick={(e) => {
                  e.stopPropagation()
                  remove(a.id)
                }}
              >
                <svg viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M2 2l8 8M10 2l-8 8" />
                </svg>
              </button>
            </div>
          )
        })}
      </section>

      {events.length > 0 && (
        <section className="cal-list">
          <div className="cal-list-head">
            <span>他的安排</span>
            <span className="cal-list-count">{events.length} 条</span>
          </div>
          {events.map((a) => {
            const d = new Date(a.date)
            const left = daysUntil(a.date, false, now.getTime())
            return (
              <div key={a.id} className={left === 0 ? 'cal-row is-today' : 'cal-row'} onClick={() => jumpTo(a)}>
                <div className="cal-row-when">
                  <span className="cal-row-day">{d.getDate()}</span>
                  <span className="cal-row-mon">{d.getMonth() + 1}月</span>
                </div>
                <div className="cal-row-main">
                  <div className="cal-row-title">
                    {a.title}
                    <span className="cal-row-tag">他</span>
                  </div>
                  <div className="cal-row-date">
                    {formatChinese(d)} {formatWeekday(d)}
                    {d.getHours() !== 0 || d.getMinutes() !== 0
                      ? ` · ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
                      : ''}
                  </div>
                </div>
                <div className={left < 0 ? 'cal-row-left is-past' : 'cal-row-left'}>{leftLabel(left)}</div>
                <button
                  type="button"
                  className="cal-row-del"
                  aria-label={`删除 ${a.title}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    remove(a.id)
                  }}
                >
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M2 2l8 8M10 2l-8 8" />
                  </svg>
                </button>
              </div>
            )
          })}
        </section>
      )}
    </div>
  )
}
