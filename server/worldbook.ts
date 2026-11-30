import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { resolve } from 'node:path'

/**
 * 极简世界书（SillyTavern lorebook 的子集）：
 * 用户手写的设定条目，带关键词；命中关键词（或标记为常驻）时注入提示词。
 * 和「事实库」的区别：事实是他从聊天里自己记的，世界书是她明确告诉他「这是设定」。
 */
export interface WorldEntry {
  id: string
  /** 条目标记/名字，可空 */
  comment: string
  /** 触发关键词，命中任意一个就注入；空数组 = 不常驻则永不触发 */
  keys: string[]
  content: string
  /** 常驻条目：不管说没说关键词都注入 */
  constant: boolean
  enabled: boolean
  /** 小的排前面 */
  order: number
  createdAt: number
  updatedAt: number
}

export interface WorldEntryInput {
  comment?: string
  keys?: string[]
  content?: string
  constant?: boolean
  enabled?: boolean
  order?: number
}

const FILE = resolve(process.cwd(), 'data', 'worldbook.json')
/** 单次注入的字符预算，防止世界书把上下文挤爆 */
const MAX_INJECT_CHARS = 1200

let entries: WorldEntry[] | null = null

function normalize(input: WorldEntryInput, base?: WorldEntry): WorldEntry {
  const now = Date.now()
  return {
    id: base?.id ?? Math.random().toString(36).slice(2) + now.toString(36),
    comment: typeof input.comment === 'string' ? input.comment.trim().slice(0, 60) : (base?.comment ?? ''),
    keys: Array.isArray(input.keys)
      ? input.keys.map((k) => String(k).trim().slice(0, 40)).filter(Boolean).slice(0, 12)
      : (base?.keys ?? []),
    content: typeof input.content === 'string' ? input.content.trim().slice(0, 4000) : (base?.content ?? ''),
    constant: typeof input.constant === 'boolean' ? input.constant : (base?.constant ?? false),
    enabled: typeof input.enabled === 'boolean' ? input.enabled : (base?.enabled ?? true),
    order: Number.isFinite(input.order) ? Math.trunc(input.order as number) : (base?.order ?? 100),
    createdAt: base?.createdAt ?? now,
    updatedAt: now,
  }
}

function load(): WorldEntry[] {
  try {
    if (existsSync(FILE)) {
      const raw = JSON.parse(readFileSync(FILE, 'utf8')) as { entries?: unknown }
      if (Array.isArray(raw.entries)) {
        return raw.entries
          .filter((e): e is WorldEntry => !!e && typeof (e as WorldEntry).content === 'string')
          .map((e) => normalize(e))
      }
    }
  } catch {
    /* 文件损坏时从空书开始 */
  }
  return []
}

function getState(): WorldEntry[] {
  if (!entries) entries = load()
  return entries
}

function persist() {
  writePrivate(FILE, JSON.stringify({ entries: getState() }, null, 2))
}

export function listEntries(): WorldEntry[] {
  return [...getState()].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
}

/**
 * 去重键：标记 + 关键词 + 内容。
 * 只比 content 的话，同一张卡改了一个字再导入就会多出一条重复条目；
 * 反过来只比 comment 又会把「同名但内容不同」的两条误判成重复。
 */
function entryKey(e: Pick<WorldEntry, 'comment' | 'keys' | 'content'>): string {
  return `${e.comment}\u0000${[...e.keys].sort().join('\u0001')}\u0000${e.content}`
}

export function addEntries(inputs: WorldEntryInput[]): number {
  const list = getState()
  const seen = new Set(list.map(entryKey))
  let added = 0
  for (const input of inputs) {
    const e = normalize(input)
    if (!e.content) continue
    const key = entryKey(e)
    // 导入 ST 内嵌书时可能重复导入同一张卡
    if (seen.has(key)) continue
    seen.add(key)
    list.push(e)
    added++
  }
  if (added) persist()
  return added
}

export function updateEntry(id: string, patch: WorldEntryInput): WorldEntry | null {
  const list = getState()
  const idx = list.findIndex((e) => e.id === id)
  if (idx === -1) return null
  const next = normalize(patch, list[idx])
  list[idx] = next
  persist()
  return next
}

export function deleteEntry(id: string): boolean {
  const list = getState()
  const idx = list.findIndex((e) => e.id === id)
  if (idx === -1) return false
  list.splice(idx, 1)
  persist()
  return true
}

/**
 * 给事实抽取用的纯文本摘要：常驻 + 命中 query 的条目，逐行「comment：content」，
 * 不带聊天注入的标题和列表符号。没有可给的内容返回空串。
 */
export function worldbookDigest(query: string, budget = 800): string {
  const q = (query ?? '').toLowerCase()
  const hits = listEntries().filter((e) => {
    if (!e.enabled) return false
    if (e.constant) return true
    return e.keys.some((k) => q.includes(k.toLowerCase()))
  })
  const lines: string[] = []
  let total = 0
  for (const e of hits) {
    const line = e.comment ? `${e.comment}：${e.content}` : e.content
    if (total + line.length > budget) break
    lines.push(line)
    total += line.length
  }
  return lines.join('\n')
}

/**
 * 按最近对话挑要注入的条目：常驻的必进，其余看关键词是否出现在文本里。
 * 返回渲染好的注入块；没有命中返回空串。
 */
export function worldbookContext(query: string): string {
  const q = (query ?? '').toLowerCase()
  const hits = listEntries().filter((e) => {
    if (!e.enabled) return false
    if (e.constant) return true
    return e.keys.some((k) => q.includes(k.toLowerCase()))
  })
  if (!hits.length) return ''
  const lines: string[] = []
  let total = 0
  for (const e of hits) {
    const line = e.comment ? `【${e.comment}】${e.content}` : e.content
    if (total + line.length > MAX_INJECT_CHARS) break
    lines.push(`- ${line}`)
    total += line.length
  }
  if (!lines.length) return ''
  return `世界观设定（你们之间公认的事实，自然地遵守，不要复述条目本身）：\n${lines.join('\n')}`
}
