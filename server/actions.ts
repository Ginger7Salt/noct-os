/**
 * 动作协议（他能动这台手机吗）
 *
 * 模型在回复正文之后，可以追加一个「动作块」，表示它想对用户手机做点什么：
 *
 *   今天路过一家花店，想起你了
 *   <<<ACTIONS>>>
 *   memo_write|记得周五早点回来
 *   calendar_add|一起吃饭|at=2026-10-30T19:30
 *
 * 为什么是「尾部块」而不是在正文里插标记：
 * 正文里插标记，剥离时要么正则要么切分，一旦模型把标记写歪（少一个尖括号、
 * 换行位置不对），要么漏进正文，要么把正文吃掉一截。尾部块只需要 split 一次，
 * 正文永远完整，解析失败最多是「这条动作没有」，不会毁掉那句人话。
 *
 * 三条铁律：
 * 1. 动作只写「新增」类，永远不允许删除/覆盖用户的东西（见 SPEC 里没有 delete）。
 * 2. 任何一条校验不过就静默丢弃，绝不把模型的格式错误暴露给用户。
 * 3. 解析必须在 cleanReply / observeExchange / 记忆抽取之前完成，
 *    否则 "memo_write|..." 会被当成对话内容喂进人设，越聊越像 JSON。
 */

import { createHash } from 'node:crypto'
import { todayKey } from './time.ts'
import type { FactCategory } from './facts.ts'

export const ACTIONS_MARKER = '<<<ACTIONS>>>'

/** 每轮最多几条动作。再多就不像人说话了，像后台任务。 */
export const MAX_ACTIONS_PER_TURN = 2

export interface MemoWritePayload {
  kind: 'memo_write'
  body: string
}
export interface CalendarAddPayload {
  kind: 'calendar_add'
  title: string
  /** 事件时间（毫秒） */
  at: number
  /** 每年重复（纪念日）还是一次性（日程） */
  yearly: boolean
}
export interface FactWritePayload {
  kind: 'fact_write'
  text: string
  category: FactCategory
}
export interface LoopClosePayload {
  kind: 'loop_close'
  /** 要收尾的悬念关键词，服务端做包含匹配 */
  match: string
}
export interface PhotoPayload {
  kind: 'photo'
  caption: string
  /** 预留给将来的参数化生成（scene 受控词表），当前版本不使用 */
  scene?: string
}

export interface RecallPayload {
  kind: 'recall'
  /** 他发出去的消息 id（聊天回复或主动消息），优先按它精确撤回 */
  id?: string
  /** 没有 id 时按关键词在他发过的消息里找，只撤回最近一条命中的 */
  match?: string
}

export type ActionPayload =
  | MemoWritePayload
  | CalendarAddPayload
  | FactWritePayload
  | LoopClosePayload
  | PhotoPayload
  | RecallPayload

export type ActionKind = ActionPayload['kind']

export interface CharAction {
  /** 由本轮种子 + 类型 + 序号算出来的稳定 id，前端据此去重（补发可能重复送达） */
  id: string
  v: 1
  kind: ActionKind
  /** 服务端生成时间 */
  at: number
  payload: ActionPayload
  /** 服务端侧动作落地结果（主动消息挂在队列上时带上，聊天回复走响应体） */
  applied?: boolean
}

export interface ParseOptions {
  /** 本轮的稳定种子（一般用最后一条用户消息 + 时间），用于生成幂等 id */
  seed: string
  now?: number
  /** 本轮还允许几条动作（主动消息的日预算扣减后传进来） */
  budget?: number
}

export interface ParseResult {
  /** 去掉动作块之后的正文，可以直接进 cleanReply */
  text: string
  actions: CharAction[]
  /** 被丢弃的条目的原因，只写日志，不给用户看 */
  rejected: string[]
}

interface FieldSpec {
  /** 位置参数名（竖线分隔，按顺序） */
  positional: string[]
  /** 具名参数（k=v 形式） */
  named?: string[]
}

interface KindSpec {
  args: FieldSpec
  /** 字段长度上限（字符） */
  limits: Record<string, number>
  trace: string
}

/** 各类型的字段表。新增动作类型只改这张表 + validatePayload。 */
const SPEC: Record<ActionKind, KindSpec> = {
  memo_write: {
    args: { positional: ['body'] },
    limits: { body: 120 },
    trace: '📝 记在备忘录了',
  },
  calendar_add: {
    args: { positional: ['title'], named: ['at', 'yearly'] },
    limits: { title: 30 },
    trace: '📅 加了个日程',
  },
  fact_write: {
    args: { positional: ['text'], named: ['cat'] },
    limits: { text: 40 },
    trace: '🧠 记下来了',
  },
  loop_close: {
    args: { positional: ['match'] },
    limits: { match: 40 },
    trace: '✅ 那件事结了',
  },
  photo: {
    args: { positional: ['caption'], named: ['scene'] },
    limits: { caption: 60, scene: 24 },
    trace: '📷 发了张照片',
  },
  recall: {
    args: { positional: ['match'], named: ['id'] },
    limits: { match: 40, id: 32 },
    trace: '🗑 收回了一条消息',
  },
}

export const ACTION_KINDS = Object.keys(SPEC) as ActionKind[]

/** 给用户看的留痕文案（前端也有一份，两边保持一致） */
export function traceOf(kind: ActionKind): string {
  return SPEC[kind]?.trace ?? '🔧 动了点东西'
}

const CATEGORIES: FactCategory[] = [
  'identity',
  'pref',
  'person',
  'work',
  'health',
  'promise',
  'other',
]

/** 日程允许排到多久以后。超过这个长度的「约定」更像幻想，不像记日程。 */
const MAX_FUTURE_DAYS = 90
/** 允许回溯多久，防止模型把时间写成过去（它很爱这么干） */
const MAX_PAST_MS = 60_000

/**
 * 从模型原始输出里切出正文和动作。
 * 永不抛异常：任何畸形输入都退化成「正文原样、没有动作」。
 */
export function parseActions(raw: string, opts: ParseOptions): ParseResult {
  const now = opts.now ?? Date.now()
  const budget = Math.max(0, Math.min(opts.budget ?? MAX_ACTIONS_PER_TURN, MAX_ACTIONS_PER_TURN))
  const idx = raw.indexOf(ACTIONS_MARKER)
  if (idx === -1) return { text: raw, actions: [], rejected: [] }

  // 标记没有独占一行（"我刚看到 <<<ACTIONS>>> 这个词"）：当成正文里的乱码，
  // 只把标记本身抹掉，不截断后面的话。
  const lineStart = raw.lastIndexOf('\n', idx) + 1
  if (raw.slice(lineStart, idx).trim().length > 0) {
    return { text: raw.replace(ACTIONS_MARKER, ''), actions: [], rejected: ['marker-inline'] }
  }

  const text = raw.slice(0, idx).replace(/\s+$/, '')
  const body = raw.slice(idx + ACTIONS_MARKER.length)
  const actions: CharAction[] = []
  const rejected: string[] = []

  for (const raw0 of body.split('\n')) {
    const line = raw0.trim()
    if (!line) continue
    if (actions.length >= budget) {
      rejected.push('over-per-turn')
      break
    }
    const parts = line.split('|').map((s) => s.trim())
    const kind = parts[0] as ActionKind
    const spec = SPEC[kind]
    if (!spec) {
      rejected.push(`unknown-kind:${kind.slice(0, 20)}`)
      continue
    }
    const fields = takeFields(parts.slice(1), spec.args)
    const payload = validatePayload(kind, fields, spec.limits, now, rejected)
    if (!payload) continue
    actions.push({
      id: makeId(opts.seed, kind, actions.length),
      v: 1,
      kind,
      at: now,
      payload,
    })
  }
  return { text, actions, rejected }
}

/** 位置参数 + k=v 具名参数混着收。模型把顺序写错时，具名参数还能救回来。 */
function takeFields(rest: string[], args: FieldSpec): Record<string, string> {
  const out: Record<string, string> = {}
  let pos = 0
  for (const token of rest) {
    if (!token) continue
    const eq = token.indexOf('=')
    const key = eq > 0 ? token.slice(0, eq).trim() : ''
    const value = eq > 0 ? token.slice(eq + 1).trim() : ''
    if (key && args.named?.includes(key)) {
      out[key] = value
      continue
    }
    if (pos < args.positional.length) {
      // 位置参数本身可能含 '='（"记得带钥匙=3号柜"），整段收下
      out[args.positional[pos]] = token
      pos += 1
    }
  }
  return out
}

function validatePayload(
  kind: ActionKind,
  f: Record<string, string>,
  limits: Record<string, number>,
  now: number,
  rejected: string[],
): ActionPayload | null {
  const fail = (why: string) => {
    rejected.push(`${kind}:${why}`)
    return null
  }

  if (kind === 'memo_write') {
    const body = clip(f.body ?? '', limits.body)
    if (body.length < 2) return fail('empty')
    return { kind, body }
  }

  if (kind === 'calendar_add') {
    const title = clip(f.title ?? '', limits.title)
    if (title.length < 1) return fail('empty')
    const at = parseWhen(f.at ?? '', now)
    if (at === null) return fail('bad-time')
    return { kind, title, at, yearly: /^(1|true|yes|y|每年|是)$/i.test(f.yearly ?? '') }
  }

  if (kind === 'fact_write') {
    const text = clip(f.text ?? '', limits.text)
    if (text.length < 2) return fail('empty')
    // 和 prompt.ts 的 normCat 一致：模型写 "personality" 也算 person
    const cat = (f.cat ?? '').toLowerCase()
    const category = CATEGORIES.find((c) => cat.startsWith(c)) ?? 'other'
    return { kind, text, category }
  }

  if (kind === 'loop_close') {
    const match = clip(f.match ?? '', limits.match)
    if (match.length < 1) return fail('empty')
    return { kind, match }
  }

  if (kind === 'photo') {
    const caption = clip(f.caption ?? '', limits.caption)
    if (caption.length < 1) return fail('empty')
    const scene = f.scene ? clip(f.scene, limits.scene ?? 24) : undefined
    return { kind, caption, ...(scene ? { scene } : {}) }
  }

  if (kind === 'recall') {
    // id 优先（精确），match 兜底（关键词）。两个都没有就没法撤回，丢弃。
    const id = f.id && /^[A-Za-z0-9_-]{4,32}$/.test(f.id) ? f.id : undefined
    const match = clip(f.match ?? '', limits.match)
    if (id) return { kind, id, ...(match ? { match } : {}) }
    if (match.length >= 1) return { kind, match }
    return fail('empty')
  }

  return fail('unhandled')
}

/**
 * 接受 `2026-10-30T19:30`、`2026-10-30 19:30`、`2026-10-30`、`+2h`、`+3d`。
 * 只认这几种，其它一律丢弃——宁可不记，也不能记错时间。
 */
export function parseWhen(input: string, now: number): number | null {
  const s = input.trim().replace(' ', 'T')
  if (!s) return null

  const rel = /^\+(\d{1,4})(h|d|m)$/.exec(s)
  if (rel) {
    const n = Number(rel[1])
    const ms = rel[2] === 'm' ? n * 60_000 : rel[2] === 'h' ? n * 3_600_000 : n * 86_400_000
    return clampFuture(now + ms, now)
  }

  // 只写日期 → 默认晚上 19:30；只写时间 → 今天（过了就明天）
  const dateOnly = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s)
  if (dateOnly) {
    const d = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 19, 30, 0, 0)
    return clampFuture(d.getTime(), now)
  }
  const clock = /^(\d{1,2})[:：](\d{2})$/.exec(s)
  if (clock) {
    const d = new Date(now)
    d.setHours(Number(clock[1]), Number(clock[2]), 0, 0)
    if (d.getTime() <= now) d.setDate(d.getDate() + 1)
    return clampFuture(d.getTime(), now)
  }

  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{2})$/.exec(s)
  if (full) {
    const d = new Date(
      Number(full[1]),
      Number(full[2]) - 1,
      Number(full[3]),
      Number(full[4]),
      Number(full[5]),
      0,
      0,
    )
    return clampFuture(d.getTime(), now)
  }
  return null
}

function clampFuture(ts: number, now: number): number | null {
  if (!Number.isFinite(ts)) return null
  if (ts < now - MAX_PAST_MS) return null
  if (ts > now + MAX_FUTURE_DAYS * 86_400_000) return null
  return ts
}

function clip(s: string, max: number): string {
  return s.replace(/\s+/g, ' ').trim().slice(0, max)
}

/** 稳定 id：同一轮重放（补发、重试）算出同一个 id，前端据此去重。 */
export function makeId(seed: string, kind: string, index: number): string {
  return createHash('sha1')
    .update(`${seed}|${kind}|${index}`)
    .digest('hex')
    .slice(0, 16)
}

/** 供 app.ts / pulse.ts 共用的日预算：今天还能发几条动作 */
export function actionBudget(sentToday: number, capPerDay = 12): number {
  return Math.max(0, capPerDay - sentToday)
}

/** 聊天回合里动作的放行概率：大多数回复就该只是说话 */
export const CHAT_ACTION_RATE = 0.4
/** 主动消息里动作的放行概率：她没在跟你说话，动手的机会更低 */
export const PROACTIVE_ACTION_RATE = 0.1

/**
 * 概率闸门。模型很爱硬凑动作，光靠提示词压不住，再加一道随机。
 * 用本轮种子做确定性抽签（而不是 Math.random）：同一轮重放（重试、补发）
 * 结果一致，不会出现「第一次没落、第二次落了」这种见鬼的事。
 */
export function actionGate(seed: string, rate: number): boolean {
  const h = createHash('sha1').update(`gate|${seed}`).digest()
  return ((h[0] << 8) | h[1]) / 0x10000 < rate
}

/**
 * 反重复：最近连续 N 条都是同一类动作时，把这条也丢掉。
 * 天天「记在备忘录了」比不记还假，所以宁可少一条。
 */
export function dropRepetition(actions: CharAction[], recentKinds: string[], maxStreak = 5): CharAction[] {
  const out: CharAction[] = []
  // 只数最近连续的同一种，前面隔了别的就不算
  let last = recentKinds[recentKinds.length - 1]
  let streak = 0
  for (let i = recentKinds.length - 1; i >= 0 && recentKinds[i] === last; i--) streak += 1
  for (const a of actions) {
    if (a.kind === last) streak += 1
    else {
      last = a.kind
      streak = 1
    }
    if (streak > maxStreak) continue
    out.push(a)
  }
  return out
}

/** 同一天的计数键，和 agent.ts 的 sentDay 用同一套 */
export function actionDayKey(now = new Date()): string {
  return todayKey(now)
}
