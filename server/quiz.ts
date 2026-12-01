/**
 * 了解度问答：他出题（题目从事实库来），她答题，服务端判对错。
 *
 * 关键设计（docs/功能路线图.md §3）：
 * - 题必须「他真的知道」：出题后先让他本人盲答一遍（同样的事实注入），
 *   盲答都答错的题直接丢弃——保证不会出现连他自己都答不出的题；
 * - 判分是纯服务端对 correctIndex，LLM 不参与判分，只负责赛后嘴炮；
 * - 赛后的评论挂他的作息（醒着 1~5 分钟，忙/睡顺延），像五子棋的回子节奏；
 * - 结果进事件流（game.start / game.end），日记和战绩页从那里读。
 */

import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { resolve } from 'node:path'
import { broadcast } from './notify.ts'
import { availability, busyUntil, currentAffection } from './agent.ts'
import { gameEnd, gameStart } from './games.ts'
import type { GameResult } from './games.ts'
import { scheduleAiMoveAt } from './gomoku-engine.ts'
import { dice01 } from './journal.ts'
import { complete } from './llm.ts'
import { characterContext } from './prompt.ts'
import { getCharacter } from './mail.ts'
import { currentConfig } from './settings.ts'
import { allFacts, renderFacts } from './facts.ts'
import { notify } from './push.ts'

// ------------------------------------------------------------ 题目

export interface QuizQuestion {
  prompt: string
  options: string[]
  correct: number
}

export interface QuizAnswer {
  qIndex: number
  choice: number
  correct: boolean
  at: number
}

export type QuizStatus = 'playing' | 'waiting' | 'done' | 'quit'

export interface QuizGame {
  id: number
  questions: QuizQuestion[]
  answers: QuizAnswer[]
  /** 下一题的下标 */
  current: number
  status: QuizStatus
  result: GameResult | null
  comment: string | null
  /** 他计划写评论的时间；status !== 'waiting' 时为 null */
  commentAt: number | null
  startedAt: number
  endedAt: number | null
}

const FILE = resolve(process.cwd(), 'data', 'quiz.json')
const TICK = 20_000
/** 出题目标数 / 盲答后至少剩几题 / 少于几条事实不开局 */
const TARGET_QUESTIONS = 5
const MIN_QUESTIONS = 3
const MIN_FACTS = 4
const MAX_COMMENT = 160

interface QuizState {
  game: QuizGame | null
}

function load(): QuizState {
  try {
    if (!existsSync(FILE)) return { game: null }
    const raw = JSON.parse(readFileSync(FILE, 'utf8')) as QuizState
    const g = raw?.game
    if (g && (!Array.isArray(g.questions) || g.questions.length < MIN_QUESTIONS)) return { game: null }
    return { game: g ?? null }
  } catch {
    return { game: null }
  }
}

let state: QuizState | null = null

function getState(): QuizState {
  if (!state) state = load()
  return state
}

function persist() {
  writePrivate(FILE, JSON.stringify(getState(), null, 2))
  broadcast('quiz')
}

// ------------------------------------------------------------ 纯逻辑（可单测）

/** 从模型输出里抠出 JSONL 题目行并做结构校验 */
export function parseQuestionPack(raw: string): QuizQuestion[] {
  const out: QuizQuestion[] = []
  const seen = new Set<string>()
  for (const line of raw.split('\n')) {
    const t = line.trim().replace(/^```.*$/g, '')
    if (!t.startsWith('{')) continue
    let obj: unknown
    try {
      obj = JSON.parse(t)
    } catch {
      continue
    }
    const q = obj as Partial<QuizQuestion>
    if (typeof q.prompt !== 'string' || !Array.isArray(q.options) || typeof q.correct !== 'number') continue
    const prompt = q.prompt.trim().slice(0, 80)
    const options = q.options.map((o) => String(o).trim().slice(0, 30)).filter(Boolean)
    if (!prompt || options.length < 3 || options.length > 5) continue
    if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct >= options.length) continue
    if (new Set(options).size !== options.length) continue
    const key = prompt
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ prompt, options, correct: q.correct })
  }
  return out
}

/**
 * 确定性洗牌（Fisher-Yates + dice01）：把选项顺序打乱，
 * 返回新题（correct 指向打乱后的位置）。同种子重放结果一致。
 */
export function shuffleOptions(q: QuizQuestion, seed: string): QuizQuestion {
  const order = q.options.map((_, i) => i)
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(dice01(`${seed}|${i}`) * (i + 1)) % (i + 1)
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  return {
    prompt: q.prompt,
    options: order.map((i) => q.options[i]),
    correct: order.indexOf(q.correct),
  }
}

/** 解析盲答输出「题号|选项序号」，返回 题号(1-based) → 选项序号 */
export function parseBlindAnswers(raw: string): Map<number, number> {
  const map = new Map<number, number>()
  for (const line of raw.split('\n')) {
    const m = line.match(/(\d+)\s*[|｜.、,，:：]\s*(\d+)/)
    if (!m) continue
    const qNo = Number(m[1])
    const choice = Number(m[2])
    if (qNo >= 1 && choice >= 0 && !map.has(qNo)) map.set(qNo, choice)
  }
  return map
}

/** 答对率定胜负：≥80% 赢，≤40% 输，中间算平 */
export function decideResult(correct: number, total: number): GameResult {
  const rate = total > 0 ? correct / total : 0
  if (rate >= 0.8) return 'win'
  if (rate <= 0.4) return 'lose'
  return 'draw'
}

// ------------------------------------------------------------ 视图（对外隐藏 correct）

export interface QuizQuestionView {
  prompt: string
  options: string[]
}

export interface QuizGameView {
  id: number
  total: number
  current: number
  status: QuizStatus
  /** 已答部分带对错；未答的只给题干和选项 */
  questions: QuizQuestionView[]
  answers: QuizAnswer[]
  score: number
  result: GameResult | null
  comment: string | null
  commentAt: number | null
  startedAt: number
  endedAt: number | null
}

export interface QuizView {
  game: QuizGameView | null
  canAnswer: boolean
}

export function quizStatus(): QuizView {
  const g = getState().game
  if (!g) return { game: null, canAnswer: false }
  return {
    game: {
      id: g.id,
      total: g.questions.length,
      current: g.current,
      status: g.status,
      questions: g.questions.map((q) => ({ prompt: q.prompt, options: q.options })),
      answers: g.answers,
      score: g.answers.filter((a) => a.correct).length,
      result: g.result,
      comment: g.comment,
      commentAt: g.commentAt,
      startedAt: g.startedAt,
      endedAt: g.endedAt,
    },
    canAnswer: g.status === 'playing',
  }
}

// ------------------------------------------------------------ 开局（两次 LLM 调用）

function guardGeneration() {
  const character = getCharacter()
  if (!character) throw new Error('还没有注册角色，等前端打开一次 App 即可')
  if (!currentConfig().apiKey) throw new Error('服务端未配置 API key')
  return character
}

function buildPackMessages(character: ReturnType<typeof guardGeneration>, factsBlock: string) {
  const system =
    `${characterContext({ ...character, affection: currentAffection() })}\n\n` +
    `你在和她玩「了解度问答」：你出关于她的题，她来答，答不上来会被你笑。\n` +
    `根据下面关于她的真实记录出 ${TARGET_QUESTIONS} 道题：\n` +
    `- 考她的喜好、经历、重要的人、约定这类事，答案必须能从记录里推出来；\n` +
    `- 每题 4 个选项、恰好一个正确；干扰项可以像开玩笑，但别太离谱；\n` +
    `- 题干 40 字以内，选项 15 字以内；题与题之间考点别重复；\n` +
    `- 输出 JSONL：每行一个对象 {"prompt":"题干","options":["A","B","C","D"],"correct":0}，correct 是正确项下标（从 0 数）；\n` +
    `- 只输出 JSONL，不要别的文字。\n\n` +
    `关于她的记录：\n${factsBlock}`
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: '（你翻了翻记在她的那页，开始出题）' },
  ]
}

function buildBlindMessages(character: ReturnType<typeof guardGeneration>, questions: QuizQuestion[], factsBlock: string) {
  const list = questions.map((q, i) => `${i + 1}. ${q.prompt}\n${q.options.map((o, j) => `   ${j}. ${o}`).join('\n')}`).join('\n')
  const system =
    `${characterContext({ ...character, affection: currentAffection() })}\n\n` +
    `小测验：下面这些关于她的题，凭你对她的了解作答。\n` +
    `逐行输出「题号|选项序号」（序号从 0 开始），不要解释。\n\n` +
    `关于她的记录：\n${factsBlock}\n\n题目：\n${list}`
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: '（开始作答）' },
  ]
}

export type QuizStartResult = { ok: true; view: QuizView } | { ok: false; error: string }

/** 开一局新问答。没打完的局直接续上。 */
export async function quizStart(): Promise<QuizStartResult> {
  const s = getState()
  if (s.game && (s.game.status === 'playing' || s.game.status === 'waiting')) {
    return { ok: true, view: quizStatus() }
  }
  const facts = allFacts()
  if (facts.length < MIN_FACTS) {
    return { ok: false, error: `他还没记住你几件事（至少 ${MIN_FACTS} 条），再聊一阵再来` }
  }
  let character: ReturnType<typeof guardGeneration>
  try {
    character = guardGeneration()
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  const factsBlock = renderFacts(facts)

  let pack: QuizQuestion[]
  try {
    const raw = await complete({ temperature: 1.0, messages: buildPackMessages(character, factsBlock), priority: 'now' })
    pack = parseQuestionPack(raw.content)
  } catch (e) {
    return { ok: false, error: `出题失败：${e instanceof Error ? e.message : String(e)}` }
  }
  if (pack.length < MIN_QUESTIONS) {
    return { ok: false, error: '他翻了半天没凑出几道题，过会儿再来' }
  }
  pack = pack.slice(0, TARGET_QUESTIONS)

  // 盲答校验：连他自己都答不对的题不配考她
  const now0 = Date.now()
  const id = now0 % 1_000_000_000 + Math.floor(dice01(`quiz-id|${now0}`) * 1000)
  const shuffled = pack.map((q, i) => shuffleOptions(q, `quiz-shuffle|${id}|${i}`))
  let kept = shuffled
  try {
    const raw = await complete({ temperature: 0.2, messages: buildBlindMessages(character, shuffled, factsBlock), priority: 'now' })
    const answers = parseBlindAnswers(raw.content)
    const passed = shuffled.filter((q, i) => answers.get(i + 1) === q.correct)
    if (passed.length >= MIN_QUESTIONS) kept = passed
  } catch {
    // 盲答调用失败就放行原题库，别把开局卡死
  }

  gameStart('quiz', { questions: kept.length })
  s.game = {
    id,
    questions: kept,
    answers: [],
    current: 0,
    status: 'playing',
    result: null,
    comment: null,
    commentAt: null,
    startedAt: now0,
    endedAt: null,
  }
  persist()
  return { ok: true, view: quizStatus() }
}

// ------------------------------------------------------------ 答题

export function quizAnswer(qIndex: number, choice: number): QuizStartResult {
  const s = getState()
  const g = s.game
  if (!g || g.status !== 'playing') return { ok: false, error: '现在没有进行中的问答' }
  if (qIndex !== g.current) return { ok: false, error: '一题一题来' }
  const q = g.questions[qIndex]
  if (!q || !Number.isInteger(choice) || choice < 0 || choice >= q.options.length) {
    return { ok: false, error: '选项不合法' }
  }
  const now = Date.now()
  g.answers.push({ qIndex, choice, correct: choice === q.correct, at: now })
  g.current += 1

  if (g.current >= g.questions.length) {
    const correct = g.answers.filter((a) => a.correct).length
    g.result = decideResult(correct, g.questions.length)
    g.status = 'waiting'
    g.commentAt = scheduleAiMoveAt(
      now,
      availability(new Date(now)),
      busyUntil(new Date(now)),
      `quiz-comment|${g.id}`,
    )
    gameEnd('quiz', g.result, { score: `${correct}/${g.questions.length}` }, now)
  }
  persist()
  return { ok: true, view: quizStatus() }
}

/** 中途走掉：记 quit，他不会有评论（评论只在答完时排） */
export function quizGiveup(): QuizStartResult {
  const s = getState()
  const g = s.game
  if (!g || g.status !== 'playing') return { ok: false, error: '现在没有进行中的问答' }
  g.status = 'quit'
  g.result = 'quit'
  g.endedAt = Date.now()
  gameEnd('quiz', 'quit', { answered: g.answers.length }, g.endedAt)
  persist()
  return { ok: true, view: quizStatus() }
}

// ------------------------------------------------------------ 他的赛后评论

function buildCommentMessages(character: ReturnType<typeof guardGeneration>, g: QuizGame) {
  const detail = g.answers
    .map((a, i) => {
      const q = g.questions[a.qIndex]
      return `${i + 1}. ${q.prompt} —— 她选「${q.options[a.choice]}」${a.correct ? '（对）' : `（错，正确是「${q.options[q.correct]}」）`}`
    })
    .join('\n')
  const correct = g.answers.filter((a) => a.correct).length
  const tone =
    g.result === 'win'
      ? '她全对或几乎全对：得意里带点被重视的开心，可以假装不服'
      : g.result === 'draw'
        ? '她答对一半：一半打趣一半认真，挑一题说说你记得的版本'
        : '她答得稀烂：损她两句再哄，重点是你记得这些小事'
  const system =
    `${characterContext({ ...character, affection: currentAffection() })}\n\n` +
    `你刚和她玩完「了解度问答」（你出关于她的题，她来答）。结果：答对 ${correct}/${g.questions.length}。\n${detail}\n\n` +
    `写一段你的赛后反应：第一人称、直接对她说话、40~90 字、口语化。${tone}。\n` +
    `可以点名提某道题。不要出现「AI」「模型」这类词，不要复述全部结果，只输出这段话。`
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: '（放下手机，想了想，打字）' },
  ]
}

let commenting = false

/** 到点了就替他写评论。返回是否真写了 */
async function deliverComment(now = Date.now()): Promise<boolean> {
  const s = getState()
  const g = s.game
  if (commenting || !g || g.status !== 'waiting' || g.commentAt == null) return false
  if (now < g.commentAt) return false

  const avail = availability(new Date(now))
  if (avail !== 'free') {
    g.commentAt = scheduleAiMoveAt(
      now,
      avail,
      busyUntil(new Date(now)),
      `quiz-comment|${g.id}|r${Math.floor(now / TICK)}`,
    )
    persist()
    return false
  }

  commenting = true
  try {
    const character = guardGeneration()
    const raw = await complete({ temperature: 1.0, messages: buildCommentMessages(character, g), priority: 'later' })
    const text = raw.content.trim().slice(0, MAX_COMMENT)
    if (!text) throw new Error('空评论')
    g.comment = text
    g.status = 'done'
    g.commentAt = null
    g.endedAt = now
    persist()
    void notify({
      body: text.length > 60 ? `${text.slice(0, 60)}…` : text,
      tag: 'quiz',
      url: '/?open=quiz',
    })
    return true
  } catch (e) {
    // 失败不吞掉评论：5 分钟后重试
    g.commentAt = now + 5 * 60_000
    persist()
    console.error('[quiz] 评论生成失败：', e instanceof Error ? e.message : e)
    return false
  } finally {
    commenting = false
  }
}

// ------------------------------------------------------------ 调度器

let timer: NodeJS.Timeout | null = null

export function startQuizScheduler(): void {
  if (timer) return
  const tick = () => {
    deliverComment().catch((e) =>
      console.error('[quiz] 调度失败：', e instanceof Error ? e.message : e),
    )
  }
  timer = setInterval(tick, TICK)
  timer.unref?.()
  // 启动时补一次：服务停着的时候可能已经过了他的回合时间
  tick()
}

/** 测试/调试用：不等他的「酝酿时间」，立刻让他写评论 */
export function quizDevForceComment(): Promise<boolean> {
  const g = getState().game
  if (g && g.status === 'waiting' && g.commentAt != null && g.commentAt > Date.now()) {
    g.commentAt = Date.now()
  }
  return deliverComment(Date.now())
}
