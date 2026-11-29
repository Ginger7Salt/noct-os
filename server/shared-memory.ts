/**
 * 共同记忆：「我们一起经历过的事」。
 *
 * 和 facts（他单方面记得她的事）分开存，理由有三个：
 * 1. quiz.ts 拿 allFacts() 出题，共同经历混进去他会拿两个人的事考她；
 * 2. retriever 在总量 ≤40 条时是全量注入，共同记忆会把事实的额度吃光；
 * 3. 遗忘逻辑不一样——事实按「多久没用」淘汰，共同经历要按「重要程度」分档，
 *    第一次赢她得留一辈子，普通的一局飞行棋两周就该淡掉。
 *
 * 写入有两条路：
 *   A. 游戏结束时的模板压缩（零 token，见 memoryFromGameEnd）
 *   B. 抽取管线里的 S| 行（AU / 读的东西 / 日记，只准压缩事件证据，不准编）
 * 检索是纯本地的：字面命中必带、三天冷却、没命中时三成概率顺口提一件。
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writePrivate } from './persist.ts'
import { sameMeaning } from './text.ts'
import { tokens } from './tokens.ts'
import { registerHitScanner } from './hits.ts'
import { describeSince, isSameDay } from './time.ts'

export type SharedKind = 'game' | 'story' | 'reading' | 'journal'

export interface SharedMemory {
  id: string
  kind: SharedKind
  /** 事情发生的时间 */
  at: number
  /** 一句话，直接给模型看，不超过 40 字 */
  text: string
  /** 检索键：['五子棋']、['AU']、她赢的时候带 '她赢了'、他赢的时候带 '我赢了' */
  tags: string[]
  /** 重要程度 1-5，决定留多久 */
  weight: 1 | 2 | 3 | 4 | 5
  /** 在聊天里被真正提起过几次，每次翻倍续命 */
  hits: number
  /** 上次注入 prompt 的时间，用来冷却 */
  injectedAt?: number
  /** 到期时间；没有 = 永久 */
  expiresAt?: number
}

// 单测用 SHARED_MEMORY_FILE 指到临时文件，不碰 data/
const file = (): string =>
  process.env.SHARED_MEMORY_FILE ?? resolve(process.cwd(), 'data', 'shared-memories.json')
const DAY = 86_400_000

/** 总量上限，比事实库小——这里每条都是长句，宁少而准 */
export const MAX_SHARED = 60
/** 注入冷却：三天内提过的事不再端上去 */
export const COOLDOWN = 3 * DAY
/** 没命中关键词时，顺口提一件旧事的概率 */
export const RANDOM_SLOT = 0.3
/** 一次最多注入几条 */
export const MAX_INJECT = 3
/** 同类低权重条目攒到几条就并成一句 */
export const MERGE_THRESHOLD = 3
/** 打过汇总标记的条目不再二次汇总 */
export const MERGE_TAG = '汇总'
/** 单条文本长度上限 */
export const MAX_TEXT = 40

let memories: SharedMemory[] | null = null

// ------------------------------------------------------------------ 存取

function uid(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

function isValidKind(v: unknown): v is SharedKind {
  return v === 'game' || v === 'story' || v === 'reading' || v === 'journal'
}

function load(): SharedMemory[] {
  if (memories) return memories
  try {
    const path = file()
    if (!existsSync(path)) {
      memories = []
      return memories
    }
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { memories?: unknown }
    const list = Array.isArray(raw.memories) ? raw.memories : []
    const out: SharedMemory[] = []
    for (const item of list) {
      const m = item as Partial<SharedMemory>
      if (!m || typeof m.id !== 'string' || typeof m.text !== 'string' || !m.text) continue
      if (typeof m.at !== 'number' || !isValidKind(m.kind)) continue
      const weight =
        typeof m.weight === 'number' && m.weight >= 1 && m.weight <= 5
          ? (Math.round(m.weight) as SharedMemory['weight'])
          : 2
      out.push({
        id: m.id,
        kind: m.kind,
        at: m.at,
        text: m.text.slice(0, MAX_TEXT),
        tags: Array.isArray(m.tags) ? m.tags.filter((t): t is string => typeof t === 'string') : [],
        weight,
        hits: typeof m.hits === 'number' && m.hits > 0 ? Math.floor(m.hits) : 0,
        injectedAt: typeof m.injectedAt === 'number' ? m.injectedAt : undefined,
        expiresAt: typeof m.expiresAt === 'number' ? m.expiresAt : undefined,
      })
    }
    memories = out
  } catch {
    memories = []
  }
  return memories
}

function persist() {
  try {
    const path = file()
    writePrivate(path, JSON.stringify({ memories: load() }, null, 2))
  } catch {
    // 记忆库写失败不能影响聊天，和事件流一个态度
  }
}

export function allShared(): SharedMemory[] {
  return load()
}

/** 单测用：换掉内存里的内容，不碰磁盘 */
export function setSharedForTest(list: SharedMemory[] | null) {
  memories = list
}

// ------------------------------------------------------------------ 遗忘

/** 权重决定基础保留期：≥4 永久，3 留一个月，≤2 两周 */
export function tierDays(weight: number): number | null {
  if (weight >= 4) return null
  return weight === 3 ? 30 : 14
}

export function expiryFor(weight: number, at: number): number | undefined {
  const days = tierDays(weight)
  return days === null ? undefined : at + days * DAY
}

/** 被提起过一次就续命，按 2 的幂延长但封顶 90 天 */
export function extendExpiry(m: SharedMemory, now: number): number | undefined {
  const base = tierDays(m.weight)
  if (base === null) return undefined
  const days = Math.min(base * Math.pow(2, m.hits), 90)
  return now + days * DAY
}

export interface PruneResult {
  kept: SharedMemory[]
  dropped: SharedMemory[]
}

/** 纯函数：去掉过期的 */
export function pruneExpired(list: SharedMemory[], now: number): PruneResult {
  const kept: SharedMemory[] = []
  const dropped: SharedMemory[] = []
  for (const m of list) (m.expiresAt !== undefined && m.expiresAt <= now ? dropped : kept).push(m)
  return { kept, dropped }
}

/**
 * 纯函数：同一类低权重条目攒够了并成一句（「最近你们五子棋了 4 次，你都没赢」）。
 * 里程碑（weight≥4）和已经汇总过的不动——否则一句汇总会被越滚越大。
 * 胜负按标签数，不按条目数：一条汇总可能代表好几局。
 */
export function mergeSimilar(
  list: SharedMemory[],
  now = Date.now(),
): { kept: SharedMemory[]; merged: SharedMemory[] } {
  const groups = new Map<string, SharedMemory[]>()
  const kept: SharedMemory[] = []
  const merged: SharedMemory[] = []
  for (const m of list) {
    if (m.weight <= 2 && !m.tags.includes(MERGE_TAG)) {
      const key = `${m.kind}|${m.tags[0] ?? ''}`
      const arr = groups.get(key)
      if (arr) arr.push(m)
      else groups.set(key, [m])
    } else {
      kept.push(m)
    }
  }
  for (const [key, group] of groups) {
    if (group.length < MERGE_THRESHOLD) {
      kept.push(...group)
      continue
    }
    const label = key.split('|')[1] || '那件事'
    const tags = group.flatMap((m) => countWinsInTags(m.tags))
    const wins = tags.filter((t) => t === '她赢了').length
    const losses = tags.filter((t) => t === '我赢了').length
    const newest = group.reduce((a, b) => (a.at >= b.at ? a : b))
    const text = (
      wins > 0
        ? `最近你们${label}了${group.length}局，她赢了${wins}局`
        : losses > 0
          ? `最近你们${label}了${group.length}局，你输了${losses}局`
          : `最近你们${label}了${group.length}局，她都没赢`
    ).slice(0, MAX_TEXT)
    const m: SharedMemory = {
      id: uid(),
      kind: newest.kind,
      at: newest.at,
      text,
      tags: [
        label,
        MERGE_TAG,
        ...(wins > 0 ? [`她赢了${wins}局`] : []),
        ...(losses > 0 ? [`我赢了${losses}局`] : []),
      ],
      weight: 2,
      hits: 0,
      expiresAt: expiryFor(2, now),
    }
    merged.push(m)
    kept.push(m)
  }
  return { kept, merged }
}

/** 纯函数：超量时先扔最不值钱的，里程碑不动 */
export function evict(list: SharedMemory[], max = MAX_SHARED): SharedMemory[] {
  if (list.length <= max) return list
  const order = new Map(list.map((m, i) => [m.id, i]))
  const sorted = [...list].sort((a, b) => {
    const pa = a.weight >= 4 ? 1 : 0
    const pb = b.weight >= 4 ? 1 : 0
    if (pa !== pb) return pa - pb
    if (a.weight !== b.weight) return a.weight - b.weight
    const ea = a.expiresAt ?? Infinity
    const eb = b.expiresAt ?? Infinity
    if (ea !== eb) return ea - eb
    return (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)
  })
  const drop = new Set(sorted.slice(0, list.length - max).map((m) => m.id))
  return list.filter((m) => !drop.has(m.id))
}

/**
 * 纯函数：把「她赢了 / 我赢了」标签换成「她赢了几局 / 我赢了几局」。
 * 汇总句里只有局数，标签却只有一条，检索时会被当成「又赢了一局」，
 * 于是「第一次赢我」的里程碑和汇总句数出来的胜场对不上。
 */
export function countWinsInTags(tags: string[]): string[] {
  const out: string[] = []
  for (const tag of tags) {
    const m = /^(她赢了|我赢了)(\d+)局$/.exec(tag)
    if (!m) {
      out.push(tag)
      continue
    }
    const n = Number(m[2])
    for (let i = 0; i < n; i++) out.push(m[1])
  }
  return out
}

// ------------------------------------------------------------------ 写入

export interface AddInput {
  kind: SharedKind
  text: string
  tags?: string[]
  weight?: 1 | 2 | 3 | 4 | 5
  at?: number
}

/**
 * 加一条共同记忆。同一件事的两种写法（sameMeaning）不重复入库，返回 null；
 * 写成功顺手做一次清理（过期 → 汇总 → 淘汰），不挂定时器。
 */
export function addShared(input: AddInput, now = Date.now()): SharedMemory | null {
  const text = (input.text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
  if (!text || !isValidKind(input.kind)) return null
  const list = load()
  const at = input.at ?? now
  const weight = input.weight ?? 2
  const dup = list.find(
    (m) => m.kind === input.kind && Math.abs(m.at - at) < 7 * DAY && sameMeaning(m.text, text),
  )
  if (dup) return null

  const m: SharedMemory = {
    id: uid(),
    kind: input.kind,
    at,
    text,
    tags: [...new Set((input.tags ?? []).filter(Boolean))],
    weight,
    hits: 0,
    expiresAt: expiryFor(weight, at),
  }
  list.push(m)
  const pruned = pruneExpired(list, now).kept
  const merged = mergeSimilar(pruned, now).kept
  memories = evict(merged)
  persist()
  return m
}

export function markInjected(ids: string[], now = Date.now()) {
  if (!ids.length) return
  const set = new Set(ids)
  let dirty = false
  for (const m of load()) {
    if (set.has(m.id)) {
      m.injectedAt = now
      dirty = true
    }
  }
  if (dirty) persist()
}

/** 聊天里真提到了这件事：hits+1 并续命 */
export function markHit(id: string, now = Date.now()) {
  const m = load().find((x) => x.id === id)
  if (!m) return
  m.hits += 1
  m.expiresAt = extendExpiry(m, now)
  persist()
}

// ------------------------------------------------------------------ 检索

// 切词口径和 retriever 完全一致（英文按词、中文按二元组），阶段 4 起直接复用它的导出

/** 标签命中比正文命中值钱：标签是他自己写的检索键 */
function overlap(query: Set<string>, m: SharedMemory): number {
  let score = 0
  for (const tag of m.tags) {
    for (const t of tokens(tag)) if (query.has(t)) score += 2
  }
  for (const t of tokens(m.text)) if (query.has(t)) score += 1
  return score
}

function eligible(m: SharedMemory, now: number): boolean {
  if (m.expiresAt !== undefined && m.expiresAt <= now) return false
  if (m.injectedAt !== undefined && now - m.injectedAt < COOLDOWN) return false
  return true
}

/**
 * 挑要注入的几条：命中的必带（每类最多一条，免得一次端出四条棋），
 * 一条都没命中时三成概率带一件重要的旧事。rand 可注入，方便单测。
 */
export function selectShared(
  query: string,
  now = Date.now(),
  rand: () => number = Math.random,
): SharedMemory[] {
  const alive = load().filter((m) => eligible(m, now))
  if (!alive.length) return []

  const q = tokens(query || '')
  const best = new Map<SharedKind, { m: SharedMemory; score: number }>()
  if (q.size) {
    for (const m of alive) {
      const score = overlap(q, m)
      if (score <= 0) continue
      const cur = best.get(m.kind)
      if (!cur || score > cur.score) best.set(m.kind, { m, score })
    }
  }
  const picked = [...best.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_INJECT)
    .map((x) => x.m)
  if (picked.length) return picked

  if (rand() >= RANDOM_SLOT) return []
  const pool = alive.filter((m) => m.weight >= 3).sort((a, b) => b.weight - a.weight || b.at - a.at)
  return pool.length ? [pool[0]] : []
}

// ------------------------------------------------------------------ 注入

function whenLabel(at: number, now: number): string {
  if (isSameDay(new Date(at), new Date(now))) return '今天'
  return describeSince(at, now)
}

export function renderShared(list: SharedMemory[], now = Date.now()): string {
  return list.map((m) => `[${whenLabel(m.at, now)}] ${m.text}`).join('\n')
}

/**
 * 给 prompt.ts 用：选 → 记冷却 → 渲染。空字符串表示这轮不带。
 */
export function sharedContext(query: string, now = Date.now(), rand: () => number = Math.random): string {
  const picked = selectShared(query, now, rand)
  if (!picked.length) return ''
  markInjected(picked.map((m) => m.id), now)
  return renderShared(picked, now)
}

/**
 * 纯版本：只选和渲染，不记冷却。装配层用它把 `markInjected` 推迟到
 * 「这段文本真的进了 prompt」之后再执行（被预算砍掉的不算被看过）。
 */
export function sharedContextPick(
  query: string,
  now = Date.now(),
  rand: () => number = Math.random,
): { text: string; commit?: () => void } {
  const picked = selectShared(query, now, rand)
  if (!picked.length) return { text: '' }
  const ids = picked.map((m) => m.id)
  return { text: renderShared(picked, now), commit: () => markInjected(ids, now) }
}

/**
 * 回复落地后回看：他这轮要是真把刚注入的某件事说出口了（原样带出标签，
 * 或者标签切出的词命中 ≥2 个），就给那条记忆 hits+1 续命。
 * 只看最近 COOLDOWN 内注入过的，不会把陈年旧账翻出来加分。
 * 阶段 4 起注册为通用命中扫描器（hits.ts），app.ts 统一走 noteHits；
 * noteSharedHits 保留为薄封装，测试与旧调用点不变。
 */
function scanSharedHits(reply: string, now: number) {
  const text = (reply ?? '').toLowerCase()
  if (!text) return
  for (const m of load()) {
    if (m.injectedAt === undefined || now - m.injectedAt > COOLDOWN) continue
    let hit = false
    for (const tag of m.tags) {
      if (tag === MERGE_TAG) continue
      if (tag && reply.includes(tag)) {
        hit = true
        break
      }
      let c = 0
      for (const t of tokens(tag)) if (text.includes(t)) c++
      if (c >= 2) {
        hit = true
        break
      }
    }
    if (hit) markHit(m.id, now)
  }
}

registerHitScanner('shared-memory', scanSharedHits)

export function noteSharedHits(reply: string, now = Date.now()) {
  scanSharedHits(reply, now)
}

// ------------------------------------------------------------------ 游戏写入

const GAME_LABEL: Record<string, string> = {
  gomoku: '五子棋',
  ludo: '飞行棋',
  battleship: '海战棋',
  quiz: '问答',
  roleplay: 'AU',
}

export interface GameEndInput {
  game: string
  result: string
  [key: string]: unknown
}

function clamp(text: string): string {
  return text.length <= MAX_TEXT ? text : text.slice(0, MAX_TEXT - 1) + '…'
}

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** 她在这款游戏上赢过没有（用来认「第一次赢我」这个里程碑） */
function everBeatHim(existing: SharedMemory[], label: string): boolean {
  return existing.some((m) => m.tags.includes(label) && countWinsInTags(m.tags).includes('她赢了'))
}

/**
 * 纯函数：一局游戏结束 → 一条共同记忆（null 表示不值得记）。
 * existing 是已有记忆，用来判断里程碑。文本里的「她」指用户、「我」指他，
 * 和 GENDER_NOTE 的人称约定一致。
 */
export function memoryFromGameEnd(
  input: GameEndInput,
  existing: SharedMemory[],
  now = Date.now(),
): AddInput | null {
  const label = GAME_LABEL[input.game]
  if (!label) return null
  const result = input.result

  if (input.game === 'roleplay') {
    const premise = String(input.premise ?? '').replace(/\s+/g, ' ').trim()
    const rounds = num(input.rounds)
    if (!premise || rounds <= 0) return null
    const title = premise.length > 18 ? premise.slice(0, 18) + '…' : premise
    return result === 'quit'
      ? { kind: 'story', at: now, weight: 3, tags: ['AU'], text: clamp(`AU《${title}》演到${rounds}轮就停了`) }
      : { kind: 'story', at: now, weight: 4, tags: ['AU'], text: clamp(`AU《${title}》演完了，一共${rounds}轮`) }
  }

  const tags = [label]
  if (result === 'win') tags.push('她赢了')
  else if (result === 'lose') tags.push('我赢了')
  const first = result === 'win' && !everBeatHim(existing, label)

  if (input.game === 'gomoku') {
    const moves = num(input.moves)
    if (result === 'win') {
      return first
        ? { kind: 'game', at: now, weight: 4, tags, text: clamp(`你第一次赢我，五子棋${moves}手拿下`) }
        : { kind: 'game', at: now, weight: 3, tags, text: clamp(`五子棋你赢了我，${moves}手拿下`) }
    }
    if (result === 'lose') return { kind: 'game', at: now, weight: 2, tags, text: clamp(`五子棋我赢了你，${moves}手`) }
    if (result === 'draw') return { kind: 'game', at: now, weight: 2, tags, text: clamp(`五子棋下成平局，走了${moves}手`) }
    return { kind: 'game', at: now, weight: 1, tags, text: clamp(`五子棋下到${moves}手你没下了`) }
  }

  if (input.game === 'ludo') {
    const rolls = num(input.rolls)
    if (result === 'win') {
      return first
        ? { kind: 'game', at: now, weight: 4, tags, text: clamp(`你第一次赢我，飞行棋掷了${rolls}次骰子`) }
        : { kind: 'game', at: now, weight: 3, tags, text: clamp(`飞行棋你赢了，一共掷了${rolls}次骰子`) }
    }
    if (result === 'lose') return { kind: 'game', at: now, weight: 2, tags, text: clamp(`飞行棋我赢了，你掷了${rolls}次骰子`) }
    if (result === 'draw') return { kind: 'game', at: now, weight: 2, tags, text: clamp(`飞行棋下平了，掷了${rolls}次骰子`) }
    return { kind: 'game', at: now, weight: 1, tags, text: clamp(`飞行棋你掷到${rolls}次就不玩了`) }
  }

  if (input.game === 'battleship') {
    const rounds = num(input.rounds)
    const shots = num(input.shots)
    if (result === 'win') {
      return first
        ? { kind: 'game', at: now, weight: 4, tags, text: clamp(`你第一次赢我，海战棋${rounds}轮打沉了我整支舰队`) }
        : { kind: 'game', at: now, weight: 3, tags, text: clamp(`海战棋你赢了我，${rounds}轮${shots}发炮弹`) }
    }
    if (result === 'lose') {
      return { kind: 'game', at: now, weight: 2, tags, text: clamp(`海战棋我赢了，${rounds}轮${shots}发打沉了你整支舰队`) }
    }
    if (result === 'draw') {
      return { kind: 'game', at: now, weight: 2, tags, text: clamp(`海战棋最后一轮同归于尽，打成了平局`) }
    }
    return { kind: 'game', at: now, weight: 1, tags, text: clamp(`海战棋你${rounds}轮就收旗了，还剩${num(input.herAlive)}艘船`) }
  }

  if (input.game === 'quiz') {
    if (result === 'quit') {
      const answered = num(input.answered)
      return { kind: 'game', at: now, weight: 1, tags, text: clamp(`问答你答了${answered}题就跑了`) }
    }
    const score = String(input.score ?? '')
    if (!score) return null
    if (result === 'win') {
      return first
        ? { kind: 'game', at: now, weight: 4, tags, text: clamp(`问答你答对${score}，第一次赢我`) }
        : { kind: 'game', at: now, weight: 3, tags, text: clamp(`问答你答对${score}，赢了我`) }
    }
    if (result === 'lose') return { kind: 'game', at: now, weight: 2, tags, text: clamp(`问答你答对${score}，输给我`) }
    return { kind: 'game', at: now, weight: 2, tags, text: clamp(`问答你答对${score}，跟我打平`) }
  }

  return null
}

/**
 * 纯函数：把一局的结果补进同一天已有的那条记忆里。
 * 同一天连下两盘，模板句几乎一样，sameMeaning 会把第二盘当成重复丢掉，
 * 于是「五子棋我赢了你」只剩一条，汇总时数出来的胜场就少了一局。
 * 返回 null 表示没有可补的（调用方照常新增）。
 */
export function foldGameEnd(
  input: GameEndInput,
  list: SharedMemory[],
  now = Date.now(),
): { id: string; tags: string[] } | null {
  const label = GAME_LABEL[input.game]
  if (!label || input.game === 'roleplay') return null
  const item = memoryFromGameEnd(input, list, now)
  if (!item) return null
  const same = list.find(
    (m) =>
      m.kind === item.kind &&
      m.tags.includes(label) &&
      isSameDay(new Date(m.at), new Date(now)) &&
      sameMeaning(m.text, item.text),
  )
  if (!same) return null
  return { id: same.id, tags: [...new Set([...same.tags, ...(item.tags ?? [])])] }
}

/** 供 games.ts 调用：游戏结束顺手记一条，出错也不影响游戏 */
export function rememberGameEnd(input: GameEndInput, now = Date.now()) {
  try {
    const list = load()
    const folded = foldGameEnd(input, list, now)
    if (folded) {
      const m = list.find((x) => x.id === folded.id)
      if (m) {
        m.tags = folded.tags
        persist()
      }
      return
    }
    const item = memoryFromGameEnd(input, list, now)
    if (item) addShared(item, now)
  } catch {
    // 记忆是旁路
  }
}
