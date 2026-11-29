import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { resolve } from 'node:path'
import { sameMeaning } from './text.ts'

/**
 * 事实库：把长期记忆拆成一条条可增删改的事实（mem0 的思路，零依赖实现）。
 * 抽取寄生在压缩调用里，由模型直接输出 A/U/D 操作行（见 prompt.ts）。
 */

export const FACT_CATEGORIES = [
  'identity',
  'pref',
  'person',
  'work',
  'health',
  'promise',
  'other',
] as const
export type FactCategory = (typeof FACT_CATEGORIES)[number]

export interface Fact {
  id: string
  /** 单条事实，控制在 40 字以内 */
  text: string
  category: FactCategory
  createdAt: number
  updatedAt: number
  /** 最后一次被注入提示词的时间，用于淘汰 */
  lastUsedAt?: number
  /** 预留给 embedding 检索（HybridRetriever），当前版本不填 */
  embedding?: number[]
}

/** 模型输出的操作：A|分类|内容，U|编号|内容，D|编号。编号指向抽取时的目录快照。 */
export interface FactOp {
  op: 'A' | 'U' | 'D'
  ref?: number
  category: FactCategory
  text: string
}

const FILE = resolve(process.cwd(), 'data', 'facts.json')
const MAX_FACTS = 150
const MAX_TEXT = 60

export const CATEGORY_LABEL: Record<FactCategory, string> = {
  identity: '关于她',
  pref: '喜好',
  person: '重要的人',
  work: '工作学习',
  health: '健康作息',
  promise: '约定承诺',
  other: '其他',
}

let facts: Fact[] | null = null

function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

function normalizeCategory(raw: string | undefined): FactCategory {
  const t = (raw ?? '').trim().toLowerCase()
  return (FACT_CATEGORIES as readonly string[]).includes(t)
    ? (t as FactCategory)
    : 'other'
}

function load(): Fact[] {
  try {
    if (!existsSync(FILE)) return []
    const raw = JSON.parse(readFileSync(FILE, 'utf8')) as { facts?: unknown }
    if (!Array.isArray(raw.facts)) return []
    return raw.facts
      .filter((f): f is Fact => !!f && typeof (f as Fact).text === 'string')
      .map((f) => ({
        id: f.id || uid(),
        text: String(f.text).slice(0, MAX_TEXT),
        category: normalizeCategory(f.category),
        createdAt: Number(f.createdAt) || Date.now(),
        updatedAt: Number(f.updatedAt) || Number(f.createdAt) || Date.now(),
        lastUsedAt: Number(f.lastUsedAt) || undefined,
        embedding: Array.isArray(f.embedding) ? f.embedding : undefined,
      }))
  } catch {
    return []
  }
}

function persist() {
  writePrivate(FILE, JSON.stringify({ facts: allFacts() }, null, 2))
}

export function allFacts(): Fact[] {
  if (!facts) facts = load()
  return facts
}

export function factCount(): number {
  return allFacts().length
}

/** 超过上限时按「最久没被用到」淘汰，identity/person 不参与淘汰。 */
function evict() {
  const list = allFacts()
  if (list.length <= MAX_FACTS) return
  const evictable = list
    .filter((f) => f.category !== 'identity' && f.category !== 'person')
    .sort((a, b) => (a.lastUsedAt ?? a.updatedAt) - (b.lastUsedAt ?? b.updatedAt))
  const removeCount = list.length - MAX_FACTS
  const removeIds = new Set(evictable.slice(0, removeCount).map((f) => f.id))
  facts = list.filter((f) => !removeIds.has(f.id))
}

/**
 * 应用一批操作。catalog 是渲染编号目录时用的那份事实快照，
 * U/D 的编号按它解析；实际写入按 id 定位，避免快照后新增导致错位。
 */
export function applyOps(ops: FactOp[], catalog: Fact[]): { added: number; updated: number; deleted: number } {
  const list = allFacts()
  const byId = new Map(list.map((f) => [f.id, f]))
  let added = 0
  let updated = 0
  let deleted = 0
  const now = Date.now()
  for (const o of ops) {
    if (o.op === 'A') {
      const text = o.text.slice(0, MAX_TEXT)
      if (!text) continue
      // 模糊去重：同一件事的两种写法不重复入库，谁更长（信息更多）留谁
      const dup = list.find((f) => sameMeaning(f.text, text))
      if (dup) {
        if (text.length > dup.text.length) {
          dup.text = text
          dup.category = o.category !== 'other' ? o.category : dup.category
          dup.updatedAt = now
          updated++
        }
        continue
      }
      list.push({ id: uid(), text, category: o.category, createdAt: now, updatedAt: now })
      added++
    } else if (o.op === 'U') {
      const target = catalog[o.ref! - 1] && byId.get(catalog[o.ref! - 1].id)
      const text = o.text.slice(0, MAX_TEXT)
      if (!target || !text) continue
      target.text = text
      target.category = o.category !== 'other' ? o.category : target.category
      target.updatedAt = now
      updated++
    } else if (o.op === 'D') {
      const target = catalog[o.ref! - 1] && byId.get(catalog[o.ref! - 1].id)
      if (!target) continue
      const i = list.findIndex((f) => f.id === target.id)
      if (i >= 0) list.splice(i, 1)
      deleted++
    }
  }
  evict()
  persist()
  return { added, updated, deleted }
}

/** 注入提示词后刷新使用时间（淘汰依据）。 */
export function markUsed(selected: Fact[]) {
  const now = Date.now()
  let changed = false
  for (const f of selected) {
    if (!f.lastUsedAt || now - f.lastUsedAt > 60_000) {
      f.lastUsedAt = now
      changed = true
    }
  }
  if (changed) persist()
}

/** 给注入提示词用：按分类分组渲染。 */
export function renderFacts(selected: Fact[]): string {
  if (!selected.length) return ''
  const groups = new Map<FactCategory, Fact[]>()
  for (const f of selected) {
    const arr = groups.get(f.category) ?? []
    arr.push(f)
    groups.set(f.category, arr)
  }
  const blocks = FACT_CATEGORIES.filter((c) => groups.has(c)).map((c) => {
    const lines = groups.get(c)!.map((f) => `- ${f.text}`).join('\n')
    return `【${CATEGORY_LABEL[c]}】\n${lines}`
  })
  return blocks.join('\n')
}

/** 给抽取提示词用：带编号的事实目录，模型用编号做 U/D。可传快照保持编号稳定。 */
export function renderCatalog(list: Fact[] = allFacts()): string {
  if (!list.length) return '（还没有记录）'
  return list
    .map((f, i) => `${i + 1}. [${f.category}] ${f.text}`)
    .join('\n')
}

/** 清空整个事实库（设置页「全部清除」用）。 */
export function clearAllFacts() {
  facts = []
  persist()
}

/** 手动删除一条事实（设置页的记忆管理用）。 */
export function deleteFact(id: string): boolean {
  const list = allFacts()
  const i = list.findIndex((f) => f.id === id)
  if (i < 0) return false
  list.splice(i, 1)
  persist()
  return true
}

/**
 * 手动加一条事实（旧版迁移、动作 DSL 的 fact_write 都走这里）。
 * 返回是否真的写进去了——重复或被吞掉的，调用方要能在留痕上区分出来。
 */
export function addFactManually(text: string, category: FactCategory = 'other'): boolean {
  const list = allFacts()
  const t = text.slice(0, MAX_TEXT)
  if (!t) return false
  if (list.some((f) => sameMeaning(f.text, t))) return false
  const now = Date.now()
  list.push({ id: uid(), text: t, category, createdAt: now, updatedAt: now })
  evict()
  persist()
  return true
}
