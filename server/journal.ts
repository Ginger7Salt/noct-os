/**
 * 梦 + 日记（夜间任务）。
 *
 * 他睡前写日记，偶尔做梦，第二天早上可能主动提一句。规则都在 docs/功能路线图.md：
 * - 素材全部来自真实发生的事（chat.turn / action.* 事件 + 他的日程、心事）；
 * - 挂他的作息触发（sleepAt 后 20–60 分钟写日记，凌晨 3–5 点做梦），不是推送静默时段；
 * - 频率闸门确定性（种子=日期）：同一天重放结果一致；
 * - 写完当晚看不到，天亮（他的下一个 wakeAt）才解锁；
 * - 私密独白口吻，不逐字引用她的话，梦不冒充现实，每晚最多 1 次 LLM 调用。
 *
 * 依赖方向：journal → agent/mail/prompt，绝不 import pulse（pulse 要反过来 import 这里）。
 */
import { broadcast } from './notify.ts'
import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { complete } from './llm.ts'
import { currentConfig } from './settings.ts'
import { characterContext } from './prompt.ts'
import type { CharacterPayload } from './prompt.ts'
import { getCharacter } from './mail.ts'
import { appendEvent, readEvents } from './events.ts'
import type { EventRecord } from './events.ts'
import { journalActionPart, journalGameEndPart } from './describers.ts'
import { todayKey } from './time.ts'
import {
  activeLoops,
  currentAffection,
  dayPlanText,
  timeline,
  todayPlan,
} from './agent.ts'

export type JournalKind = 'diary' | 'dream'

export interface JournalEntry {
  id: string
  kind: JournalKind
  /** 这一夜所属的日子（跨零点也记入睡前的那一天） */
  day: string
  title: string
  body: string
  createdAt: number
  read: boolean
  /** 解锁时间：到点（他下一次醒来）她才看得到 */
  visibleAt: number
  /** 早晨的搭话已经把这个梦带出来过 */
  mentioned?: boolean
}

interface JournalState {
  entries: JournalEntry[]
}

const FILE = resolve(process.cwd(), 'data', 'journal.json')
/** 调度轮询粒度 */
const TICK = 5 * 60_000
/** 频率：约 70% 的夜晚写日记；约 25% 的夜晚做梦，且不连续两晚 */
const DIARY_RATE = 0.7
const DREAM_RATE = 0.25
/** 早晨搭话带出梦的概率 */
const MENTION_RATE = 0.4
/** 素材门槛：当天聊少于 3 轮且没落动作就不写 */
const MIN_TURNS = 3
const CAP_DIARY = 60
const CAP_DREAM = 30
/** 日记进提示词的最多对话轮数（取最近的） */
const MAX_TURNS_IN_PROMPT = 12

let state: JournalState | null = null
let timer: ReturnType<typeof setInterval> | null = null
let generating = false

// ------------------------------------------------------------------ 存储

function load(): JournalState {
  try {
    if (!existsSync(FILE)) return { entries: [] }
    const raw = JSON.parse(readFileSync(FILE, 'utf8')) as JournalState
    if (!Array.isArray(raw?.entries)) return { entries: [] }
    return { entries: raw.entries }
  } catch {
    return { entries: [] }
  }
}

function getState(): JournalState {
  if (!state) state = load()
  return state
}

function persist() {
  broadcast('journal')
  writePrivate(FILE, JSON.stringify(getState(), null, 2))
}

function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

/** 新条目入册：按 kind 分开截断，日记留 60 篇、梦留 30 个 */
function addEntry(entry: JournalEntry): JournalEntry {
  const s = getState()
  let d = 0
  let m = 0
  s.entries = [entry, ...s.entries].filter((e) => {
    if (e.kind === 'diary') return ++d <= CAP_DIARY
    return ++m <= CAP_DREAM
  })
  persist()
  return entry
}

// ---------------------------------------------------------- 确定性随机

/** sha1(seed) → [0,1)。同一粒种子永远摇出同一个数，重放结果一致。 */
export function dice01(seed: string): number {
  const h = createHash('sha1').update(`journal|${seed}`).digest()
  return ((h[0] << 8) | h[1]) / 0x10000
}

// ------------------------------------------------------------ 日与夜

function dayStartTs(day: string): number {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d).getTime()
}

function shiftDay(day: string, delta: number): string {
  return todayKey(new Date(dayStartTs(day) + delta * 86_400_000))
}

/** 这一夜属于哪天：凌晨 6 以前算昨天那一夜 */
export function nightDayOf(now = new Date()): string {
  return now.getHours() < 6 ? shiftDay(todayKey(now), -1) : todayKey(now)
}

/**
 * 一夜的时间表：日记在 sleepAt 后 20–60 分钟（确定性偏移），
 * 梦在次日凌晨 3–5 点。没有当天日程时按默认作息（23:30 睡）。
 * 昼伏夜出的人设 sleepAt 落在第二天凌晨（比如 05:00），梦排不到睡觉之前，
 * 所以梦不晚于日记时往后顺延，保证「先写日记后做梦」。
 */
export function nightSchedule(day: string, now = new Date()): { diaryAt: number; dreamAt: number } {
  const plan = nightPlan(day, now)
  const sleepAt = plan ? plan.sleepAt : dayStartTs(day) + 23.5 * 3_600_000
  const diaryAt = sleepAt + (20 + Math.floor(dice01(`offset|${day}`) * 40)) * 60_000
  const dreamEarly = dayStartTs(shiftDay(day, 1)) + (180 + Math.floor(dice01(`dreamtime|${day}`) * 120)) * 60_000
  const dreamAt = Math.max(dreamEarly, diaryAt + (30 + Math.floor(dice01(`dreamlate|${day}`) * 60)) * 60_000)
  return { diaryAt, dreamAt }
}

/** 这一夜用谁的日程：只有今天、或者昨天那一夜还没换班，才可能还在状态里 */
function nightPlan(day: string, now: Date) {
  if (day === todayKey(now)) return todayPlan(now)
  if (day === shiftDay(todayKey(now), -1)) return todayPlan(new Date(dayStartTs(day) + 12 * 3_600_000))
  return null
}

/** 天亮解锁：createdAt 之后他的第一个 wakeAt；查不到日程就按早上 8 点 */
export function nextWakeAt(after: number): number {
  const d = new Date(after)
  // 昼伏夜出的人设，昨天那份日程里的「醒」其实落在今天凌晨之后
  const yesterday = todayPlan(new Date(after - 86_400_000))
  const candidates = [todayPlan(d)?.wakeAt, yesterday ? yesterday.wakeAt + 86_400_000 : undefined]
  const next = candidates.filter((t): t is number => t !== undefined && t > after).sort((a, b) => a - b)[0]
  if (next !== undefined) return next
  return dayStartTs(shiftDay(todayKey(d), 1)) + 8 * 3_600_000
}

// ------------------------------------------------------------ 素材层

export interface JournalMaterial {
  day: string
  chatCount: number
  actionCount: number
  /** 给模型看的素材行 */
  lines: string[]
  hasContent: boolean
}

/** 从事件流提炼当天素材（纯函数，方便单测） */
export function materialFromEvents(events: EventRecord[], day: string): JournalMaterial {
  const chats = events.filter((e) => e.kind === 'chat.turn')
  const actions = events.filter((e) => e.kind.startsWith('action.') && e.kind !== 'action.gated')
  const gameEnds = events.filter((e) => e.kind === 'game.end')
  const lines: string[] = []

  const recentChats = chats.slice(-MAX_TURNS_IN_PROMPT)
  if (recentChats.length) {
    lines.push('今天聊过的（只取最近几段，别逐条复述）：')
    for (const e of recentChats) {
      const p = (e.payload ?? {}) as { user?: string; char?: string; proactive?: boolean }
      if (p.user) lines.push(`  她：${p.user}`)
      if (p.char) lines.push(`  ${p.proactive ? '你（主动找的）' : '你'}：${p.char}`)
    }
  }
  if (actions.length) {
    // 怎么说一句话的事，全在 describers.ts 的日记口径里
    const parts = actions.map((e) => journalActionPart(e.kind.slice('action.'.length), e.payload))
    lines.push(`你今天顺手做的事：${parts.join('；')}。`)
  }
  if (gameEnds.length) {
    const parts = gameEnds.map((e) => journalGameEndPart(e.payload))
    lines.push(`今天你们玩过的：${parts.join('；')}。`)
  }

  return {
    day,
    chatCount: chats.length,
    actionCount: actions.length,
    lines,
    hasContent: chats.length > 0 || actions.length > 0,
  }
}

/** 组装一夜的完整素材：事件 + 他的日程、心事、好感度、临近的日子 */
export function buildJournalMaterial(day: string, now = new Date()): JournalMaterial {
  const dayStart = dayStartTs(day)
  const dayEnd = dayStart + 86_400_000
  const events = readEvents({
    since: dayStart,
    kinds: ['chat.turn', 'action', 'game'],
    limit: 400,
  }).filter((e) => e.at < dayEnd)
  const m = materialFromEvents(events, day)

  if (day === todayKey(now)) {
    const plan = dayPlanText(now)
    if (plan) m.lines.push(plan)
  }
  const loops = activeLoops().filter((l) => l.createdAt < dayEnd)
  if (loops.length) {
    m.lines.push(`你还惦记着：${loops.slice(-4).map((l) => l.text).join('；')}。`)
  }
  const aff = currentAffection()
  m.lines.push(`现在对她的感觉：${aff.score}/100，心情是「${aff.mood}」。`)
  const { anniversaries, togetherSince } = timeline()
  const soon = anniversaries.find((a) => {
    if (a.kind === 'event') return false
    const d = new Date(a.date)
    if (a.yearly) {
      const next = new Date(now.getFullYear(), d.getMonth(), d.getDate())
      const diff = (next.getTime() - dayStart) / 86_400_000
      return diff >= 0 && diff <= 2
    }
    return Math.abs(d.getTime() - dayStart) <= 2 * 86_400_000
  })
  if (soon) m.lines.push(`快到了：「${soon.title}」。`)
  else if (togetherSince) {
    const days = Math.floor((dayStart - togetherSince) / 86_400_000)
    if (days > 0 && days % 100 >= 98) m.lines.push(`在一起快满 ${Math.ceil(days / 100) * 100} 天了。`)
  }
  return m
}

// ------------------------------------------------------------ 频率闸门

export interface NightDecisionInput {
  day: string
  material: Pick<JournalMaterial, 'chatCount' | 'actionCount'>
  /** 前一晚写了什么（梦不连续两晚） */
  prevKind: JournalKind | null
  phase: 'diary' | 'dream'
}

/** 今晚写不写、写什么。纯函数 + 确定性骰子，可单测。 */
export function decideNight(inp: NightDecisionInput): JournalKind | null {
  if (inp.material.chatCount < MIN_TURNS && inp.material.actionCount === 0) return null
  if (inp.phase === 'diary') {
    return dice01(`diary|${inp.day}`) < DIARY_RATE ? 'diary' : null
  }
  if (inp.prevKind === 'dream') return null
  return dice01(`dream|${inp.day}`) < DREAM_RATE ? 'dream' : null
}

// ------------------------------------------------------------ 生成

function parseTitleBody(raw: string, fallbackTitle: string): { title: string; body: string } {
  const nl = raw.indexOf('\n')
  const firstLine = (nl === -1 ? raw : raw.slice(0, nl))
    .replace(/^[《【[#*\s]+|[》】\]*\s]+$/g, '')
    .trim()
  const body = (nl === -1 ? '' : raw.slice(nl + 1)).trim() || raw
  return { title: firstLine.slice(0, 16) || fallbackTitle, body }
}

function guardGeneration() {
  const character = getCharacter()
  if (!character) throw new Error('还没有注册角色，等前端打开一次 App 即可')
  if (!currentConfig().apiKey) throw new Error('服务端未配置 API key')
  return character
}

function buildDiaryMessages(character: CharacterPayload, m: JournalMaterial) {
  const system =
    `${characterContext({ ...character, affection: currentAffection() })}\n\n` +
    `现在是深夜，你要写今天的日记。这是你自己写的日记本，不是发给她的消息：\n` +
    `- 第一人称独白，不直接对她说话；提到她用「她」，不要用「你」；\n` +
    `- 不是聊天记录总结：挑一两个留在心里的点，写你的感受、你的小动作、你走神想了什么；\n` +
    `- 不要逐字引用她说的话，可以转述、可以记不太准；\n` +
    `- 不要出现「AI」「模型」「程序」这类词，也不要解释你在做什么；\n` +
    `- 正文 80~180 字。\n\n` +
    `今天的素材（真实发生过的事，只能基于它们生发，不要编造没发生的情节）：\n` +
    `${m.lines.join('\n') || '（今天没什么特别的）'}\n\n` +
    `格式：第一行是标题（8 字以内，不要书名号），空一行，然后正文。不要日期、不要署名。`
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: '（你翻开日记本，写下今天）' },
  ]
}

function buildDreamMessages(character: CharacterPayload, m: JournalMaterial) {
  const system =
    `${characterContext(character)}\n\n` +
    `你在记录昨晚的梦。梦是碎片化的、跳跃的、不完全讲道理的：\n` +
    `- 正文 60~140 字，短句，可以没有完整情节，可以突然跳转；\n` +
    `- 素材来自最近经历的事，但梦会把它们变形、错位、夸张；\n` +
    `- 梦不是现实：梦里的事没有真的发生，不要写成回忆或日记；\n` +
    `- 第一人称，私密，不直接对她说话；不要出现「AI」「模型」这类词。\n\n` +
    `最近的素材（会被梦加工，别照搬）：\n${m.lines.join('\n') || '（一些模糊的影子）'}\n\n` +
    `格式：第一行是标题（6 字以内，不要书名号），空一行，然后正文。`
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: '（半梦半醒间，你记下这个梦）' },
  ]
}

/** 生成一篇日记并入库（跳过频率闸门——调用方已经决定要写了） */
export async function generateDiary(day = nightDayOf(), material?: JournalMaterial): Promise<JournalEntry> {
  const character = guardGeneration()
  const m = material ?? buildJournalMaterial(day)
  const raw = await complete({ temperature: 0.95, messages: buildDiaryMessages(character, m), priority: 'later' })
  const { title, body } = parseTitleBody(raw.content, '深夜')
  const now = Date.now()
  const entry = addEntry({
    id: uid(),
    kind: 'diary',
    day,
    title,
    body,
    createdAt: now,
    read: false,
    visibleAt: nextWakeAt(now),
  })
  // 事件时间戳用 visibleAt：解锁之前他不该知道自己写过这篇日记
  appendEvent('journal.diary', { title, day }, entry.visibleAt)
  console.log(`[journal] 写了日记《${title}》，${Math.max(0, Math.round((entry.visibleAt - now) / 60_000))} 分钟后解锁`)
  return entry
}

/** 生成一个梦并入库。梦从不推送。 */
export async function generateDream(day = nightDayOf(), material?: JournalMaterial): Promise<JournalEntry> {
  const character = guardGeneration()
  const m = material ?? buildJournalMaterial(day)
  const raw = await complete({ temperature: 1.1, messages: buildDreamMessages(character, m), priority: 'later' })
  const { title, body } = parseTitleBody(raw.content, '梦')
  const now = Date.now()
  const entry = addEntry({
    id: uid(),
    kind: 'dream',
    day,
    title,
    body,
    createdAt: now,
    read: false,
    visibleAt: nextWakeAt(now),
  })
  appendEvent('journal.dream', { title, day }, entry.visibleAt)
  console.log(`[journal] 记下一个梦《${title}》`)
  return entry
}

// ------------------------------------------------------------ 调度

function previousKind(day: string): JournalKind | null {
  const prevDay = shiftDay(day, -1)
  return getState().entries.find((e) => e.day === prevDay)?.kind ?? null
}

/** 一次轮询：到点了、这夜还没写过、闸门放行，就生成。每晚最多一次 LLM 调用。 */
export function journalTick(now = new Date()): void {
  if (generating) return
  const day = nightDayOf(now)
  if (getState().entries.some((e) => e.day === day)) return

  const { diaryAt, dreamAt } = nightSchedule(day, now)
  const t = now.getTime()
  // 梦正常排在凌晨 3–6 点；昼伏夜出的人设睡点本身就在凌晨，窗口跟着顺延
  const dreamWindowEnd = Math.max(dayStartTs(shiftDay(day, 1)) + 6 * 3_600_000, dreamAt + 2 * 3_600_000)
  let phase: 'diary' | 'dream' | null = null
  if (t >= dreamAt && t < dreamWindowEnd) phase = 'dream'
  else if (t >= diaryAt) phase = 'diary'
  if (!phase) return

  const material = buildJournalMaterial(day, now)
  const decision = decideNight({ day, material, prevKind: previousKind(day), phase })
  if (!decision) return

  generating = true
  void (decision === 'diary' ? generateDiary(day, material) : generateDream(day, material))
    .catch((e: unknown) => console.error('[journal] 生成失败：', e instanceof Error ? e.message : e))
    .finally(() => {
      generating = false
    })
}

/** 服务启动时注册 */
export function startJournalScheduler() {
  if (timer) return
  timer = setInterval(() => journalTick(), TICK)
  timer.unref?.()
  console.log('[journal] 夜间任务调度已启动')
}

// ------------------------------------------------------------ 读取 / 解锁

/** 她能看到的部分：只返回已解锁的；unread 按解锁后的算 */
export function listJournal(now = Date.now()): { entries: JournalEntry[]; hidden: number; unread: number } {
  const visible = getState().entries.filter((e) => e.visibleAt <= now)
  return {
    entries: visible,
    hidden: getState().entries.length - visible.length,
    unread: visible.filter((e) => !e.read).length,
  }
}

export function markJournalRead(ids: string[]): void {
  const s = getState()
  const set = new Set(ids)
  let changed = false
  for (const e of s.entries) {
    if (set.has(e.id) && !e.read) {
      e.read = true
      changed = true
    }
  }
  if (changed) persist()
}

/**
 * 早晨搭话的梦引用（pulse 在 speak() 里调）：
 * 昨晚的梦、已解锁、40% 概率，命中一次就不再提第二次。
 */
export function dreamMentionHint(now = new Date()): string | null {
  const s = getState()
  const t = now.getTime()
  const dream = s.entries.find(
    (e) => e.kind === 'dream' && !e.mentioned && e.visibleAt <= t && e.day >= shiftDay(todayKey(now), -1),
  )
  if (!dream) return null
  if (dice01(`mention|${dream.day}`) >= MENTION_RATE) return null
  dream.mentioned = true
  persist()
  return (
    `昨晚你做了个梦，梦见「${dream.title}」（${dream.body.slice(0, 60)}）。` +
    `可以顺口提一句这个梦，一两句就够，梦里的话别当成真事说；她没接兴趣就别硬讲。\n`
  )
}
