import { complete } from './llm.ts'
import { currentConfig } from './settings.ts'
import { getCharacter } from './mail.ts'
import { buildChatContext } from './reading.ts'
import { characterContext, cleanReply, PROACTIVE_ACTIONS_RULES } from './prompt.ts'
import { actionGate, ACTIONS_MARKER, dropRepetition, parseActions, PROACTIVE_ACTION_RATE } from './actions.ts'
import { landServerActions, isServerSide } from './apply.ts'
import { appendEvent } from './events.ts'
import { dreamMentionHint } from './journal.ts'
import { clampBeforeClock, describeSince, hoursUntilClock, inQuietHours, partOfDay } from './time.ts'
import {
  actionsBudgetLeft,
  activeLoops,
  availability,
  busyUntil,
  canCalendarAdd,
  currentAffection,
  deliverable,
  doneSlots,
  filterCalendarAddsByName,
  getState,
  lastActiveAt,
  markLoopNudged,
  noteActionsLanded,
  noteCalendarAddLanded,
  noteReasonUsed,
  nowDoing,
  pendingRepliesToPush,
  queueMessage,
  recentActionKinds,
  recentChat,
  recordSentMessage,
  timeline,
  updatePulseSettings,
  ensureDayPlan,
  commitmentGuard,
} from './agent.ts'
import type { PulseSettings } from './agent.ts'

/**
 * 主动消息的调度器。跟邮件调度器一个套路：一个 nextThinkAt + 定时轮询。
 * 决策依据不是「隔了几分钟」，而是「现在有没有一件值得说的话」。
 */

const TICK = 60_000
/** 没有理由时的重试抖动范围（分钟） */
const RETRY_MIN = [45, 150] as const
/** 她离线超过这个时间，下次打开时用「昨晚想找你」的口吻 */
const CATCH_UP_HOURS = 5

export type PulseReasonKind = 'loop' | 'anniversary' | 'reading' | 'life' | 'miss' | 'share'

export interface PulseReason {
  kind: PulseReasonKind
  /** 给模型看的说明 */
  text: string
  /** 关联的 loop，说完要标记「已经催过一次」 */
  loopId?: string
  weight: number
}

let timer: ReturnType<typeof setInterval> | null = null
let thinking = false

/** 挑一件值得主动说的事；没有就返回 null，这次不作声。 */
export function pickReason(now = new Date()): PulseReason | null {
  const idle = now.getTime() - lastActiveAt()
  const idleHours = idle / 3_600_000
  const candidates: PulseReason[] = []

  // 1. 还没过去、且值得追问的事：只催一次
  const loop = activeLoops().find((l) => l.nudge && l.nudged === 0)
  if (loop) {
    const due = loop.dueAt && loop.dueAt > now.getTime()
    candidates.push({
      kind: 'loop',
      weight: due ? 10 : 6,
      text: due
        ? `她之前说过 ${loop.text}，今天差不多是该发生的时候，问一句，别催。`
        : `之前提到 ${loop.text}，可以自然地问一下结果；她没接就别再问。`,
      loopId: loop.id,
    })
  }

  // 2. 纪念日 / 在一起的日子
  const anniv = upcomingAnniversary(now)
  if (anniv) {
    candidates.push({
      kind: 'anniversary',
      weight: 9,
      text: `今天是${anniv}，可以提一句。`,
    })
  }

  // 3. 共读：他读到了新内容
  const reading = readingHint()
  if (reading) {
    candidates.push({ kind: 'reading', weight: 5, text: reading })
  }

  // 4. 他自己的日子（他不是在等用户才活着）：只说已经过去的时段，不谎报
  const done = doneSlots(now)
  if (done.length) {
    const item = done[Math.floor(Math.random() * done.length)]
    candidates.push({
      kind: 'life',
      weight: idleHours > 2 ? 7 : 4,
      text: `你今天做了「${item.title}」，想把这件事告诉她。`,
    })
  }

  // 5. 想他了：只在确实隔了一段时间后才成立
  if (idleHours >= 6) {
    candidates.push({
      kind: 'miss',
      weight: idleHours > 30 ? 9 : 5,
      text: `已经有 ${describeSince(lastActiveAt(), now.getTime())} 没联系了，说句想念或者小情绪，短一点，不要指责。`,
    })
  }

  // 6. 单纯分享
  candidates.push({
    kind: 'share',
    weight: idleHours > 1 ? 3 : 1,
    text: '没有一个特别的理由，就是想跟她说句话，说点具体的小事。',
  })

  // 今天已经用过的理由降权，避免连着三条都在报日程
  const used = new Set(getState().reasonsToday)
  const scored = candidates.map((c) => ({ c, w: used.has(c.kind) ? c.weight * 0.35 : c.weight }))
  const total = scored.reduce((a, b) => a + b.w, 0)
  if (total <= 0) return null
  let r = Math.random() * total
  for (const { c, w } of scored) {
    r -= w
    if (r <= 0) return c
  }
  return scored[scored.length - 1].c
}

function upcomingAnniversary(now: Date): string | null {
  const { anniversaries, togetherSince } = timeline()
  // 他自己记的事（kind==='event'）不算纪念日，走日程那条线
  for (const a of anniversaries) {
    if (a.kind === 'event') continue
    const d = new Date(a.date)
    if (a.yearly) {
      if (d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) return `「${a.title}」的日子`
    } else if (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    ) {
      return `「${a.title}」`
    }
  }
  if (togetherSince) {
    const days = Math.floor((now.getTime() - togetherSince) / 86_400_000)
    if (days > 0 && days % 100 === 0) return `在一起第 ${days} 天`
  }
  return null
}

/** 共读进度：他读到了新地方，本身就是个开口的理由 */
function readingHint(): string | null {
  try {
    return buildChatContext()
  } catch {
    return null
  }
}

/** 现在适不适合说话 */
export function canSpeak(now = new Date(), settings = getState().pulse): string | null {
  if (!settings.enabled || settings.maxPerDay === 0) return '主动消息已关闭'
  if (!getCharacter()) return '还没有角色'
  if (!currentConfig().apiKey) return '服务端没有 API key'
  const avail = availability(now)
  if (avail === 'sleeping') return '他睡了'
  if (avail === 'busy') return '他在忙'
  if (inQuietHours(now, settings.quietStartHour, settings.quietEndHour)) return '静默时段'
  if (now.getTime() - lastActiveAt() < settings.idleAfterMinutes * 60_000) {
    return '她刚活跃过'
  }
  if (getState().sentToday >= settings.maxPerDay) return '今天说够了'
  if (now.getTime() - getState().lastCharAt < settings.minGapMinutes * 60_000) return '隔得还不够久'
  if (!getState().lastRead) return '上一条还没读'
  return null
}

/** 生成一条主动消息并入队（必要时压到早上投递），同时推送。 */
export async function speak(reason: PulseReason): Promise<string | null> {
  const character = getCharacter()
  if (!character) return null
  const now = new Date()
  const idleHours = (now.getTime() - lastActiveAt()) / 3_600_000
  const offline = idleHours >= CATCH_UP_HOURS
  const doing = nowDoing(now)

  const history = recentChat()
    .slice(-6)
    .map((m) => `${m.role === 'user' ? '她' : '你'}：${m.content}`)
    .join('\n')

  // 昨晚的梦：早上第一条搭话有四成概率顺口带出来（一次性，提过就不再提）
  const dreamHint = reason.kind === 'miss' || reason.kind === 'share' || reason.kind === 'life'
    ? dreamMentionHint(now)
    : null

  const system =
    `${characterContext({ ...character, affection: currentAffection() })}\n\n` +
    `现在她没有发消息，是你主动开口。你开口的原因：${reason.text}\n` +
    (dreamHint ? `${dreamHint}` : '') +
    `当前时间：${now.getMonth() + 1}月${now.getDate()}日 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}，${partOfDay(now)}。\n` +
    (doing ? `${doing}\n` : '') +
    commitmentGuard(now) +
    (history ? `你们上次聊到：\n${history}\n（其中「你」说的话只是你之前的表达，没被她确认过的不要当成她的事实）\n` : '') +
    (offline
      ? `她已经 ${describeSince(lastActiveAt(), now.getTime())} 没出现了，可以带一句「之前想找你，又怕你睡了」，但不要翻旧账。\n`
      : '') +
    '只写一条消息，1-2 句，像随手发的微信。不要解释、不要引号、不要写时间。\n\n' +
    PROACTIVE_ACTIONS_RULES

  const raw = await complete({
    temperature: 1.0,
    priority: 'later',
    label: '主动消息',
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: '（你主动开口）' },
    ],
  })
  // 主动消息最多一条动作，比聊天里更紧；种子用理由+时间，保证重试幂等
  const gateSeed = `pulse|${reason.kind}|${now.getTime()}`
  const parsed = parseActions(raw.content, {
    seed: gateSeed,
    budget: Math.min(1, actionsBudgetLeft()),
  })
  // 主动搭话时动作更克制（10%）：他偶尔顺手记点东西是真的在过日子，
  // 每条主动消息都带动作就是在表演。反重复也比聊天更严（连击上限 3）。
  let actions = dropRepetition(parsed.actions, recentActionKinds(), 3)
  let gated = false
  if (actions.length && !actionGate(gateSeed, PROACTIVE_ACTION_RATE)) {
    gated = true
    appendEvent('action.gated', { kinds: actions.map((a) => a.kind), rate: PROACTIVE_ACTION_RATE })
    actions = []
  }
  // 观测旁路：吐了动作块却一条没落地（解析拒绝/反重复/预算为 0），闸门另有 action.gated
  if (raw.content.includes(ACTIONS_MARKER) && !actions.length && !gated) {
    appendEvent('action.dropped', { rejected: parsed.rejected })
  }
  // 「他自己的事」限流，和聊天同一条规矩：主动消息也不能把日历刷满
  if (actions.some((a) => a.kind === 'calendar_add') && !canCalendarAdd()) {
    const kept = actions.filter((a) => a.kind !== 'calendar_add')
    if (kept.length !== actions.length) {
      appendEvent('action.dropped', { rejected: ['calendar_add:quota'] })
      actions = kept
    }
  }
  // 日历标题里不许出现人名（提示词已禁止，这里兜底），和聊天同一条规矩
  {
    const { kept, offenders } = filterCalendarAddsByName(actions)
    if (offenders.length) {
      appendEvent('action.dropped', { rejected: offenders.map(() => 'calendar_add:name') })
      actions = kept
    }
  }
  if (parsed.rejected.length) console.log('[pulse][actions] 丢弃：', parsed.rejected.join(', '))
  const content = cleanReply(parsed.text).slice(0, 300)
  if (!content) return null
  // 主动消息也进日记素材：他说的话同样是他的一天，只是她没有接
  appendEvent('chat.turn', { user: '', char: content.slice(0, 120), proactive: true })

  // 和聊天一条路：服务端侧当场落，客户端侧的挂在消息上等她收到再落
  for (const a of actions) appendEvent(`action.${a.kind}`, a.payload)
  const landed = landServerActions(actions)
  for (const a of actions) {
    if (isServerSide(a.kind)) a.applied = landed.get(a.id) ?? false
  }
  if (actions.length) noteActionsLanded(actions.map((a) => a.kind))
  if (actions.some((a) => a.kind === 'calendar_add')) noteCalendarAddLanded()

  // 凌晨生成的东西不要半夜弹出来，压到早上八点后
  const deliverAt = clampBeforeClock(now.getTime(), 8)
  const msg = queueMessage(content, reason.text, deliverAt, actions)
  // 记进 recall 账本。id 用客户端气泡实际用的 `pulse-` 前缀形式，
  // 这样收回动作回传的 id 能直接对上界面上的那条气泡。
  recordSentMessage(`pulse-${msg.id}`, content)
  noteReasonUsed(reason.kind)
  if (reason.loopId) markLoopNudged(reason.loopId)

  if (deliverAt <= Date.now()) {
    const { pushPending } = await import('./push.ts')
    void pushPending(msg)
  }
  console.log(
    `[pulse] ${deliverAt > Date.now() ? '压到明早' : '已发'}：${content.slice(0, 40)}${deliverAt > Date.now() ? `（${Math.round(hoursUntilClock(8, now))}h 后）` : ''}`,
  )
  return content
}

function nextGapMs(): number {
  const [lo, hi] = RETRY_MIN
  return (lo + Math.random() * (hi - lo)) * 60_000
}

/** 一次决策：能说话就找理由说话，不能就往后推。 */
export async function think(now = new Date()): Promise<void> {
  if (thinking) return
  const s = getState()
  if (Date.now() < s.nextThinkAt) return
  thinking = true
  try {
    await ensureDayPlan()
    const { pushPending } = await import('./push.ts')
    // 到点又没人打开页面的消息，直接推送
    for (const m of deliverable()) {
      if (m.pushed) continue
      void pushPending(m)
    }
    // 兜底：她回完消息就关了页面，/api/chat 那条推送可能压根没发出去，
    // 这里补一次（pushPending 成功才会 markPushed，所以只会补一次）
    for (const m of pendingRepliesToPush()) {
      void pushPending(m)
    }
    const blocked = canSpeak(now)
    if (blocked) {
      // 忙/睡的话，直接推到这段时间结束；其它原因按老规则往后抖
      const until = blocked === '他在忙' || blocked === '他睡了' ? busyUntil(now) : null
      s.nextThinkAt = until
        ? until + 60_000
        : now.getTime() + (blocked === '她刚活跃过' ? 10 * 60_000 : nextGapMs())
      return
    }
    const reason = pickReason(now)
    if (!reason) {
      s.nextThinkAt = now.getTime() + nextGapMs()
      return
    }
    await speak(reason)
    // 下一次至少隔 minGap，再加 0-90 分钟抖动
    s.nextThinkAt = now.getTime() + s.pulse.minGapMinutes * 60_000 + Math.random() * 90 * 60_000
  } catch (e) {
    s.nextThinkAt = Date.now() + 20 * 60_000
    console.error('[pulse] 决策失败：', e instanceof Error ? e.message : e)
  } finally {
    thinking = false
  }
}

export function pulseStatus() {
  const s = getState()
  return {
    settings: s.pulse,
    nextThinkAt: s.nextThinkAt,
    sentToday: s.sentToday,
    blocked: canSpeak(),
    pushReady: s.pushSubs.length,
  }
}

/** 前端「现在就说一句」按钮：跳过节流，只检查基本前提，立刻找理由说一句 */
export async function poke(): Promise<{ said: string | null; blocked: string | null }> {
  if (thinking) return { said: null, blocked: '正在想事情' }
  if (!getCharacter()) return { said: null, blocked: '还没有角色' }
  if (!currentConfig().apiKey) return { said: null, blocked: '服务端没有 API key' }
  thinking = true
  try {
    await ensureDayPlan()
    const reason = pickReason(new Date())
    if (!reason) return { said: null, blocked: '想不出该说什么' }
    const said = await speak(reason)
    return { said, blocked: null }
  } finally {
    thinking = false
  }
}

export function setPulseSettings(patch: Partial<PulseSettings>) {
  return updatePulseSettings(patch)
}

export function startPulseScheduler() {
  if (timer) return
  const s = getState()
  if (!s.nextThinkAt || s.nextThinkAt < Date.now()) {
    s.nextThinkAt = Date.now() + 90_000
  }
  timer = setInterval(() => void think(), TICK)
  timer.unref?.()
  console.log('[pulse] 主动消息调度已启动')
}
