// 服务端时间感知：所有「现在几点 / 隔了多久 / 该不该说话」的判断都收在这里。
// 约定：服务器与使用者在同一时区（本机部署），所以直接用服务器本地时间。

export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export type PartOfDay = '凌晨' | '早上' | '上午' | '中午' | '下午' | '傍晚' | '晚上' | '深夜'

export function partOfDay(date: Date = new Date()): PartOfDay {
  const h = date.getHours()
  if (h < 5) return '凌晨'
  if (h < 8) return '早上'
  if (h < 11) return '上午'
  if (h < 13) return '中午'
  if (h < 17) return '下午'
  if (h < 19) return '傍晚'
  if (h < 23) return '晚上'
  return '深夜'
}

/** 给模型看的时段提示，用来约束「该聊什么、该不该催睡」。 */
const PART_HINT: Record<PartOfDay, string> = {
  凌晨: '很晚了，大多数人已经睡下。这个时段发消息要短、要轻，别拉着长聊。',
  早上: '刚起床或准备出门的时段，适合打招呼、问今天有什么安排。',
  上午: '工作或学习的时段，别频繁打扰，说重点。',
  中午: '午饭和午休时段，适合问吃了什么、累不累。',
  下午: '一天里最容易犯困的时段，适合轻松闲聊。',
  傍晚: '下班放学后的放松时段，适合问今天过得怎么样。',
  晚上: '一天里最闲、最适合长聊的时段。',
  深夜: '夜深了，适合说点心里话，也该提醒她早点休息了。',
}

/** 注入系统提示词的时间块。 */
export function timeContext(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const part = partOfDay(date)
  return [
    `当前时间：${date.getFullYear()}-${num(date.getMonth() + 1)}-${num(date.getDate())} ${WEEKDAYS[date.getDay()]} ${hh}:${mm}（${part}）`,
    `时段提示：${PART_HINT[part]}`,
  ].join('\n')
}

/** 静默时段判断：跨零点，所以 start > end 时按「或」处理。 */
export function inQuietHours(date: Date, startHour: number, endHour: number): boolean {
  const t = date.getHours() + date.getMinutes() / 60
  return startHour <= endHour ? t >= startHour && t < endHour : t >= startHour || t < endHour
}

export function describeSince(ts: number, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - ts) / 60_000))
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins} 分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days === 1) return '昨天'
  if (days < 7) return `${days} 天前`
  if (days < 30) return `${Math.floor(days / 7)} 周前`
  return `${Math.floor(days / 30)} 个月前`
}

/** 还剩多久（用于「这件事还有 X 小时就过期了」）。 */
export function describeUntil(ts: number, now = Date.now()): string {
  const mins = Math.max(0, Math.round((ts - now) / 60_000))
  if (mins < 60) return `${Math.max(1, mins)} 分钟`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小时`
  return `${Math.floor(hours / 24)} 天`
}

/** 消息历史用的紧凑时间戳：今天只显示时分，昨天/更早补日期。 */
export function stampOf(ts: number, now = new Date()): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  if (isSameDay(d, now)) return `${hh}:${mm}`
  if (isYesterday(d, now)) return `昨天 ${hh}:${mm}`
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  )
}

export function isYesterday(d: Date, now: Date): boolean {
  const y = new Date(now)
  y.setDate(y.getDate() - 1)
  return isSameDay(d, y)
}

export function todayKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${num(d.getMonth() + 1)}-${num(d.getDate())}`
}

/** "YYYY-MM-DD" → 当天 00:00 的时间戳（本地时区）；格式不对退回今天零点 */
export function dayStartMs(day: string, now = new Date()): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime()
}

/** 把 "H" / "HH:MM" 解析成「当天第几小时」的小数；非法或超出 0–24 返回 null */
export function clockToHours(raw: unknown): number | null {
  if (typeof raw !== 'string') return null
  const m = raw.trim().match(/^(\d{1,2}):?(\d{2})?$/)
  if (!m) return null
  const h = Number(m[1])
  const min = m[2] ? Number(m[2]) : 0
  if (!Number.isFinite(h) || !Number.isFinite(min) || min > 59) return null
  const total = h + min / 60
  return total >= 0 && total <= 24 ? total : null
}

/** 「当天第几小时」→ 时间戳。大于 24 表示次日（夜行动物的凌晨三点是 27） */
export function hoursToTs(dayStart: number, hours: number): number {
  return dayStart + Math.round(hours * 3_600_000)
}

/** 时间戳是日程当天的第几小时，可能大于 24（次日） */
export function tsToHours(dayStart: number, ts: number): number {
  return (ts - dayStart) / 3_600_000
}

/** 小时数 → "HH:MM"，越过零点补「次日」前缀（27.5 → "次日03:30"） */
export function hoursToClock(hours: number): string {
  const cross = hours >= 24
  const total = Math.round(hours * 60)
  const hh = Math.floor((total % 1440) / 60)
  const mm = ((total % 60) + 60) % 60
  const clock = `${num(hh)}:${num(mm)}`
  return cross ? `次日${clock}` : clock
}

/** 距离某个钟点还有多久，用于「压到早上八点再发」这类延迟投递。 */
export function hoursUntilClock(hour: number, now = new Date()): number {
  const target = new Date(now)
  target.setHours(hour, 0, 0, 0)
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1)
  return (target.getTime() - now.getTime()) / 3_600_000
}

/** 把投递时间压到某个钟点之后（凌晨写好的信，早上才送到）。 */
export function clampBeforeClock(ts: number, hour: number): number {
  const d = new Date(ts)
  if (d.getHours() < hour) {
    d.setHours(hour, Math.floor(Math.random() * 40), 0, 0)
    return d.getTime()
  }
  return ts
}

function num(n: number): string {
  return String(n).padStart(2, '0')
}
