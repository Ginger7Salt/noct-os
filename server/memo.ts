import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { resolve } from 'node:path'
import { complete } from './llm.ts'
import { currentConfig } from './settings.ts'
import { getCharacter } from './mail.ts'
import { characterContext } from './prompt.ts'
import { appendEvent, readEvents } from './events.ts'
import { commitmentGuard, dayPlanText, ensureDayPlan, getState as agentState, recentChat, todayPlan } from './agent.ts'
import type { DayPlan, OpenLoop } from './agent.ts'

/** 他今天留给你的一句话 */
export interface Memo {
  title: string
  body: string
  createdAt: number
  /** 本地日期 YYYY-M-D，用于判断「今天是否已经生成过」 */
  day: string
}

interface MemoState {
  memo: Memo | null
}

const FILE = resolve(process.cwd(), 'data', 'memo.json')

let state: MemoState | null = null
let generating: Promise<Memo> | null = null

function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

function load(): MemoState {
  try {
    if (existsSync(FILE)) {
      const raw = JSON.parse(readFileSync(FILE, 'utf8')) as Partial<MemoState>
      if (raw.memo && typeof raw.memo.body === 'string') return { memo: raw.memo as Memo }
    }
  } catch {
    /* 文件损坏时重新开始 */
  }
  return { memo: null }
}

function getState(): MemoState {
  if (!state) state = load()
  return state
}

function persist() {
  writePrivate(FILE, JSON.stringify(getState(), null, 2))
}

function greeting(): string {
  const h = new Date().getHours()
  if (h < 5) return '深夜'
  if (h < 11) return '早上'
  if (h < 14) return '中午'
  if (h < 18) return '下午'
  return '晚上'
}

const THEMES = [
  '开启今天的一句鼓励',
  '提醒她喝水、吃饭或休息',
  '说一句今天很想她的瞬间',
  '分享你今天想到的一个小画面',
  '夸夸她',
  '约一件今天或晚上要一起做的小事',
  '聊聊天气、季节或此刻的心情',
]

/** 「约一件今天要做的小事」这种主题，只有他真有日程时才拿得出手 */
const PLAN_DEPENDENT = /约一件|今天或晚上/

/** 主题轮换的回看窗口：最近这么多天用过的主题先不碰 */
const THEME_COOLDOWN_DAYS = 5

/** 最近几条留言要端进提示词当「别再说一遍」的反面教材 */
const RECENT_MEMO_COUNT = 6

/** 最近 THEME_COOLDOWN_DAYS 天用过的主题（从事件流里读，不额外落盘） */
export function recentThemes(now = Date.now()): string[] {
  const since = now - THEME_COOLDOWN_DAYS * 86_400_000
  return readEvents({ kinds: ['memo.created'], since, limit: 50 })
    .map((e) => (e.payload as { theme?: unknown } | undefined)?.theme)
    .filter((t): t is string => typeof t === 'string' && t.length > 0)
}

/**
 * 挑主题：先排除最近用过的，再随机。
 * 以前是纯均匀随机，7 个主题里「很想她的瞬间」「小画面」这类宽泛的
 * 反复命中，模型每次都收敛到被子/发顶/黑咖啡那几个画面，留言就看着一样了。
 */
export function pickTheme(hasRealPlan: boolean, rand = Math.random, used: string[] = []): string {
  const all = hasRealPlan ? THEMES : THEMES.filter((t) => !PLAN_DEPENDENT.test(t))
  const fresh = all.filter((t) => !used.includes(t))
  const list = fresh.length ? fresh : all
  return list[Math.floor(rand() * list.length)]
}

/** 最近写过的留言正文，最新的在前 */
export function recentMemoBodies(limit = RECENT_MEMO_COUNT): string[] {
  return readEvents({ kinds: ['memo.created'], limit: limit + 5 })
    .map((e) => (e.payload as { body?: unknown } | undefined)?.body)
    .filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
    .slice(-limit)
    .reverse()
}

/**
 * 「这些是你最近写过的」：只给正文，不给日期。
 * 留言是每天一句的便签，模型很容易滑回同一个画面（被子、发顶、黑咖啡、练到力竭），
 * 所以把最近几条摆出来，明确要求换一个由头。
 */
export function recentMemoBlock(limit = RECENT_MEMO_COUNT): string {
  const bodies = recentMemoBodies(limit)
  if (!bodies.length) return ''
  return (
    `你最近几天给她留过的话（别再说一遍，别再用同一个画面、同一个由头）：\n` +
    bodies.map((b) => `- ${b}`).join('\n') +
    `\n这次换一件具体的事、一个她没听过的细节。重复的关心不如一句新的。\n`
  )
}

/**
 * 今天要不要留言。
 *
 * 以前是「每天必有一句」：首页小组件天天刷新，19 天里 19 条，主题池只有 7 个，
 * 于是必然滑回被子、发顶、黑咖啡、下棋那几个画面——重复不是模型偷懒，是排班太密。
 * 便签本来就该是偶尔写的，天天写就成了打卡。
 *
 * 现在按「昨天留没留」决定今天留不留：
 * - 昨天留过 → 今天歇一天（保证不会连着两天都有）
 * - 昨天没留 → 今天大概率留，但留一点空档，免得变成隔天打卡
 * 随机源可注入，测试里钉死。
 */
export const MEMO_CHANCE_AFTER_GAP = 0.7

export function shouldWriteMemo(now = Date.now(), rand = Math.random): boolean {
  const d = new Date(now)
  const yesterdayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1).getTime()
  const todayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const wroteYesterday = readEvents({ kinds: ['memo.created'], since: yesterdayStart, limit: 50 }).some(
    (e) => e.at >= yesterdayStart && e.at < todayStart,
  )
  if (wroteYesterday) return false
  return rand() < MEMO_CHANCE_AFTER_GAP
}

/**
 * 今天有没有值得写一句的新东西。
 *
 * 排班降下来只解决「写得太勤」，解决不了「没话找话」：如果今天日程是空的、
 * 最近也没聊过什么，模型只能回去翻旧画面（被子、发顶、黑咖啡、下棋），
 * 那几条就又被写一遍。所以先看素材，没素材就干脆不写。
 *
 * 三类素材，任一成立就算有：
 * - 今天的日程里有具体安排（兜底日程不算，那是编的）
 * - 最近两轮聊天里有她说的、够长的一句（不是「嗯」「在」这种）
 * - 还有没过期的心结（openLoops）
 */
const MIN_USER_LINE = 6

/** 判断素材只看这三样，抽成参数是为了能脱离模块缓存单独测 */
export interface MemoMaterial {
  plan: DayPlan | null
  openLoops: OpenLoop[]
  recent: { role: 'user' | 'assistant'; content: string }[]
}

export function hasFreshMaterialIn(m: MemoMaterial, now = Date.now()): boolean {
  if (m.plan && !m.plan.fallback && m.plan.slots.length) return true
  // 心结按 now 判，不用 activeLoops()：那个读的是真实时钟，测试里钉不住
  if (m.openLoops.some((l) => l.expiresAt > now)) return true
  return m.recent.some(
    (x) => x.role === 'user' && x.content.trim().length >= MIN_USER_LINE,
  )
}

export function hasFreshMaterial(now = Date.now()): boolean {
  return hasFreshMaterialIn(
    {
      plan: todayPlan(new Date(now)),
      openLoops: agentState().openLoops,
      recent: recentChat(),
    },
    now,
  )
}

async function generate(): Promise<Memo> {
  const character = getCharacter()
  if (!character) throw new Error('还没有注册角色，等前端打开一次 App 即可')
  if (!currentConfig().apiKey) throw new Error('服务端未配置 API key')

  // 留言是他「知道自己今天要干嘛」的产物：先把今天的日程要出来，
  // 否则模型只能凭空编一个安排（「晚上去馆子」事故）。失败也不阻塞，兜底日程照样能用。
  await ensureDayPlan()
  const guard = commitmentGuard()
  const plan = guard ? '' : dayPlanText()
  const theme = pickTheme(!guard, Math.random, recentThemes())
  const recent = recentMemoBlock()
  const raw = await complete({
    temperature: 1.0,
    priority: 'now',
    label: '今日备忘',
    messages: [
      {
        role: 'system',
        content:
          `${characterContext(character)}\n\n` +
          `现在是${greeting()}。你不是在聊天，而是给她留一句今天的话，会显示在她手机首页的备忘录小组件上。\n` +
          (plan ? `${plan}\n可以顺着今天的安排说一句，但别整段复述。\n` : '') +
          guard +
          recent +
          `要求：\n` +
          `- 正文 20-60 字，口语、温柔，像随手写给你的一张便签；\n` +
          `- 只输出正文，不要标题、不要署名、不要日期、不要引号；\n` +
          `- 不要说「作为」「小组件」这类出戏的词。`,
      },
      { role: 'user' as const, content: `今天这句话的主题：${theme}` },
    ],
  })
  const body = raw.content
    .trim()
    .replace(/^["「『]+|["」』]+$/g, '')
    .slice(0, 120)
  if (!body) throw new Error('生成内容为空')
  const memo: Memo = {
    title: `${greeting()}留言`,
    body,
    createdAt: Date.now(),
    day: today(),
  }
  state = { memo }
  persist()
  // 记进事件流：留言是他说过的一句话，日记、成就册、以后的上下文检索都要能看见它
  appendEvent('memo.created', { day: memo.day, title: memo.title, body: body.slice(0, 120), theme })
  console.log(`[memo] 今日留言：${body}`)
  return memo
}

/**
 * 今日留言：当天第一次请求时生成，当天之后固定不变。
 * 不是每天都写（见 shouldWriteMemo），没素材也不写（见 hasFreshMaterial）；
 * 今天不写时返回 memo: null，
 * 前端退回本地备忘录。生成失败不抛错，同样返回 null。
 */
export async function getTodayMemo(): Promise<{ memo: Memo | null }> {
  const s = getState()
  if (s.memo && s.memo.day === today()) return { memo: s.memo }
  // 今天不排班 / 今天没素材：返回 null，前端退回本地备忘录，不生成也不落盘
  if (!shouldWriteMemo() || !hasFreshMaterial()) return { memo: null }
  if (!generating) {
    generating = generate().finally(() => {
      generating = null
    })
  }
  try {
    return { memo: await generating }
  } catch (e) {
    console.error('[memo] 生成失败：', e instanceof Error ? e.message : e)
    return { memo: s.memo && s.memo.day === today() ? s.memo : null }
  }
}
