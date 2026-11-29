/**
 * 动作协议的前端一侧。
 *
 * 落地是分两半的：他记得住的事（fact_write / loop_close）存在服务端，
 * 服务端当场落并把 applied 回传；这台手机上的东西（备忘录、日历）存在
 * 浏览器的 OsState 里，服务端碰不到，所以由这里落地 —— 「谁存谁落」。
 *
 * 注册表按 kind 查，查不到 / available:false 且服务端也没落的一律退化成
 * 一条灰色留痕，这样 photo 这类还没实现的动作可以先占位，不必等特殊卡片。
 */

export type ActionKind =
  | 'memo_write'
  | 'calendar_add'
  | 'fact_write'
  | 'loop_close'
  | 'photo'
  | 'recall'

export interface MemoWritePayload {
  kind: 'memo_write'
  body: string
}
export interface CalendarAddPayload {
  kind: 'calendar_add'
  title: string
  at: number
  yearly: boolean
}
export interface FactWritePayload {
  kind: 'fact_write'
  text: string
  category: string
}
export interface LoopClosePayload {
  kind: 'loop_close'
  match: string
}
export interface PhotoPayload {
  kind: 'photo'
  caption: string
  scene?: string
}
export interface RecallPayload {
  kind: 'recall'
  /** 服务端命中后回填的消息 id；模型给的通常只有 match */
  id?: string
  match?: string
}

export type ActionPayload =
  | MemoWritePayload
  | CalendarAddPayload
  | FactWritePayload
  | LoopClosePayload
  | PhotoPayload
  | RecallPayload

export interface CharAction {
  id: string
  v: 1
  kind: ActionKind
  at: number
  payload: ActionPayload
  /** 服务端给的留痕文案；缺失时前端用本地表兜底 */
  trace?: string
  /**
   * 真的改到这台手机了吗。
   * 服务端侧的动作（fact_write / loop_close）由服务端填；
   * 客户端侧的（memo_write / calendar_add）由 resolveActions 落地后补上。
   * 没这个字段 = 没落地（photo 这类占位动作、或者落败了）。
   */
  applied?: boolean
}

export const ACTIONS_MARKER = '<<<ACTIONS>>>'

/**
 * 兜底剥离。正常流程里服务端已经剥干净了，这里防的是：
 * 旧版服务端 / 模型把标记写进正文 / 补发队列里的历史消息。
 * 气泡里出现 <<<ACTIONS>>> 是最刺眼的穿帮，宁可多这一道。
 */
export function stripActions(raw: string): string {
  const idx = raw.indexOf(ACTIONS_MARKER)
  if (idx === -1) return raw
  return raw.slice(0, idx).trimEnd()
}

const TRACES: Record<ActionKind, string> = {
  memo_write: '📝 记在备忘录了',
  calendar_add: '📅 加了个日程',
  fact_write: '🧠 记下来了',
  loop_close: '✅ 那件事结了',
  photo: '📷 发了张照片',
  recall: '🗑 收回了一条消息',
}

export function traceOf(action: CharAction): string {
  return action.trace ?? TRACES[action.kind] ?? '🔧 动了点东西'
}

/** 落地结果：applied 表示真的改了这台手机，pending 表示只留了痕 */
export type ApplyResult = 'applied' | 'duplicate' | 'pending' | 'failed'

export interface ActionContext {
  /** 往备忘录里加一条；已存在同样内容时返回 false（他不能把同一句话记两遍） */
  addNote: (body: string) => boolean
  /** 往日历/纪念日里加一条；同名同时间的重复条目返回 false */
  addAnniversary: (title: string, at: number, yearly: boolean) => boolean
}

export interface ActionHandler {
  available: boolean
  apply: (action: CharAction, ctx: ActionContext) => ApplyResult
}

function textOf(action: CharAction, key: string): string {
  const value = (action.payload as unknown as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : ''
}

// memo_write / calendar_add 改的是浏览器里的 OsState，服务端碰不到，所以在这里落地。
// fact_write / loop_close 由服务端当场落（server/apply.ts），photo 仍是占位。
export const ACTION_REGISTRY: Record<ActionKind, ActionHandler> = {
  memo_write: {
    available: true,
    apply: (action, ctx) => {
      const body = textOf(action, 'body').trim()
      if (body.length < 2) return 'failed'
      return ctx.addNote(body) ? 'applied' : 'duplicate'
    },
  },
  calendar_add: {
    available: true,
    apply: (action, ctx) => {
      const p = action.payload as Partial<CalendarAddPayload>
      const title = typeof p.title === 'string' ? p.title.trim() : ''
      const at = typeof p.at === 'number' && Number.isFinite(p.at) ? p.at : NaN
      if (!title || Number.isNaN(at)) return 'failed'
      return ctx.addAnniversary(title, at, Boolean(p.yearly)) ? 'applied' : 'duplicate'
    },
  },
  // 服务端已经落完了，前端不再动手，只把服务端回传的 applied 转成留痕状态
  fact_write: { available: false, apply: () => 'pending' },
  loop_close: { available: false, apply: () => 'pending' },
  // recall 的账本在服务端；气泡删除由 ChatScreen 按 payload.id 处理，不走这里
  recall: { available: false, apply: () => 'pending' },
  photo: { available: false, apply: () => 'pending' },
}

export const APPLIED_KEY = 'phone.appliedActions.v1'
const APPLIED_CAP = 500

/**
 * 幂等：补发队列是「读取即删除」，但网络重试、页面刷新、多标签页
 * 都可能让同一条动作送达两次。他记了两次备忘录，比不记还假。
 */
export function hasApplied(id: string): boolean {
  try {
    const raw = localStorage.getItem(APPLIED_KEY)
    if (!raw) return false
    return (JSON.parse(raw) as string[]).includes(id)
  } catch {
    return false
  }
}

export function markApplied(id: string) {
  try {
    const raw = localStorage.getItem(APPLIED_KEY)
    const list = raw ? (JSON.parse(raw) as string[]) : []
    if (!list.includes(id)) list.push(id)
    localStorage.setItem(APPLIED_KEY, JSON.stringify(list.slice(-APPLIED_CAP)))
  } catch {
    // 记不上就算了，最坏是重复落一次
  }
}

/** 服务端镜像用：本机从没写过就返回 undefined */
export function readAppliedActions(): string[] | undefined {
  try {
    const raw = localStorage.getItem(APPLIED_KEY)
    if (!raw) return undefined
    const list = JSON.parse(raw) as string[]
    return Array.isArray(list) ? list : undefined
  } catch {
    return undefined
  }
}

/** 服务端副本写回本机：取两边并集，避免重装后把同一条动作再落一次 */
export function mergeAppliedActions(ids: unknown) {
  if (!Array.isArray(ids)) return
  try {
    const raw = localStorage.getItem(APPLIED_KEY)
    const local = raw ? (JSON.parse(raw) as string[]) : []
    const merged = [...new Set([...local, ...(ids as string[])])]
    localStorage.setItem(APPLIED_KEY, JSON.stringify(merged.slice(-APPLIED_CAP)))
  } catch {
    /* 忽略 */
  }
}

export function clearAppliedActions() {
  localStorage.removeItem(APPLIED_KEY)
}

/** 应用一条动作；未实现的动作只留痕，不报错 */
export function applyAction(action: CharAction, ctx: ActionContext): ApplyResult {
  const handler = ACTION_REGISTRY[action.kind]
  if (!handler || !handler.available) return 'pending'
  if (hasApplied(action.id)) return 'duplicate'
  const result = handler.apply(action, ctx)
  if (result === 'applied') markApplied(action.id)
  return result
}

/**
 * 一批动作过一遍落地，返回带 applied 标记的副本（气泡里的留痕用它渲染）。
 * 服务端已经落过的（applied 是布尔）原样保留，前端不重复动手；
 * duplicate 也算落了 —— 内容早就在手机上，只是这条是重复送达。
 */
export function resolveActions(actions: CharAction[], ctx: ActionContext): CharAction[] {
  return actions.map((action) => {
    if (typeof action.applied === 'boolean') return action
    try {
      const result = applyAction(action, ctx)
      return { ...action, applied: result === 'applied' || result === 'duplicate' }
    } catch {
      // 落地炸了不能把整条聊天带崩，退化成一条留痕
      return { ...action, applied: false }
    }
  })
}
