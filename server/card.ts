import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { inflateSync } from 'node:zlib'
import { resolve } from 'node:path'
import type { CharacterPayload } from './prompt.ts'
import { addEntries, type WorldEntryInput } from './worldbook.ts'

/**
 * 角色卡：把散在前端 localStorage / mail.json 里的人设收敛成服务端唯一事实源。
 * 字段对齐 SillyTavern V2 角色卡（description/personality/scenario/first_mes/mes_example），
 * 这样 ST 导出的卡可以直接拖进来；同时保留本项目原有的 style/avatar/accent。
 */
export interface CharacterCard {
  name: string
  /** 核心人设（原来前端的「性格」字段），必填 */
  description: string
  /** 性格标签 / 补充描述 */
  personality: string
  /** 场景与关系设定 */
  scenario: string
  /** 开场白 */
  firstMes: string
  /** 对话示例，注入为语气参照 */
  mesExample: string
  /** 额外的系统指令 */
  systemPrompt: string
  /** 说话风格 */
  style: string
  avatar: string
  accent: string
  createdAt: number
  updatedAt: number
}

const FILE = resolve(process.cwd(), 'data', 'character.json')
/** 首次迁移时读一眼旧位置（mail.json 里的角色副本），不 import mail.ts 以免循环引用 */
const LEGACY_FILE = resolve(process.cwd(), 'data', 'mail.json')

let card: CharacterCard | null = null
let loaded = false

function blank(): CharacterCard {
  const now = Date.now()
  return {
    name: '',
    description: '',
    personality: '',
    scenario: '',
    firstMes: '',
    mesExample: '',
    systemPrompt: '',
    style: '',
    avatar: '',
    accent: '',
    createdAt: now,
    updatedAt: now,
  }
}

function trim(s: unknown, max = 20000): string {
  return typeof s === 'string' ? s.trim().slice(0, max) : ''
}

function normalize(input: Partial<CharacterCard>): CharacterCard {
  const base = blank()
  return {
    ...base,
    name: trim(input.name, 24),
    description: trim(input.description),
    personality: trim(input.personality),
    scenario: trim(input.scenario),
    firstMes: trim(input.firstMes, 2000),
    mesExample: trim(input.mesExample),
    systemPrompt: trim(input.systemPrompt),
    style: trim(input.style),
    avatar: typeof input.avatar === 'string' ? input.avatar : '',
    accent: trim(input.accent, 32),
    createdAt: typeof input.createdAt === 'number' ? input.createdAt : base.createdAt,
    updatedAt: typeof input.updatedAt === 'number' ? input.updatedAt : base.updatedAt,
  }
}

/** 从旧的 data/mail.json 里把人设搬过来（只在还没有角色卡时做一次） */
function migrateFromLegacy(): CharacterCard | null {
  try {
    if (!existsSync(LEGACY_FILE)) return null
    const raw = JSON.parse(readFileSync(LEGACY_FILE, 'utf8')) as {
      character?: { name?: string; persona?: string; style?: string; avatar?: string; accent?: string }
    }
    const c = raw.character
    if (!c?.persona) return null
    return normalize({
      name: c.name,
      description: c.persona,
      style: c.style,
      avatar: c.avatar,
      accent: c.accent,
    })
  } catch {
    return null
  }
}

function load(): CharacterCard | null {
  if (existsSync(FILE)) {
    try {
      const raw = JSON.parse(readFileSync(FILE, 'utf8')) as Partial<CharacterCard>
      // 文件存在就以它为准：人设被清空也是用户的明确选择，不能再从 legacy 迁移回来
      if (raw && typeof raw === 'object') return normalize(raw)
    } catch {
      /* 文件损坏时当作没有卡，让前端重新注册 */
    }
  }
  const migrated = migrateFromLegacy()
  if (migrated) {
    persist(migrated)
    return migrated
  }
  return null
}

export function getCard(): CharacterCard | null {
  if (!loaded) {
    card = load()
    loaded = true
  }
  return card
}

function persist(next: CharacterCard) {
  writePrivate(FILE, JSON.stringify(next, null, 2))
  card = next
  loaded = true
}

export function saveCard(input: Partial<CharacterCard>): CharacterCard {
  const prev = getCard()
  const next = normalize({ ...prev, ...input })
  // 导入的卡自带 createdAt/updatedAt 时保留，否则用首次落盘时间
  next.createdAt = prev?.createdAt ?? next.createdAt
  next.updatedAt = Date.now()
  persist(next)
  return next
}

/** 旧接口（前端注册角色）用：没有卡时建一张，有卡时不覆盖，避免两个写入方打架 */
export function seedCard(input: Partial<CharacterCard>): CharacterCard | null {
  if (getCard()) return null
  if (!input.description) return null
  return saveCard(input)
}

/**
 * 卡片 → 提示词里的人设文本。
 * 分块拼，空块丢掉；这是唯一一处「结构化字段 → prompt」的转换。
 */
export function cardPersona(c: CharacterCard): string {
  return [c.description, c.personality, c.scenario, c.systemPrompt].filter(Boolean).join('\n\n')
}

export function cardStyle(c: CharacterCard): string {
  const parts = [c.style]
  if (c.mesExample) parts.push(`对话示例（模仿这种语气和长度，不要照抄内容）：\n${c.mesExample}`)
  return parts.filter(Boolean).join('\n\n')
}

/** 用服务端角色卡覆盖 payload 里的人设，保证聊天/来信/留言用的是同一份 */
export function withCard(p: CharacterPayload): CharacterPayload
export function withCard(p: CharacterPayload | null): CharacterPayload | null
export function withCard(p: CharacterPayload | null): CharacterPayload | null {
  const c = getCard()
  if (!c || !p) return p
  return { ...p, name: c.name || p.name, persona: cardPersona(c) || p.persona, style: cardStyle(c) }
}

export function publicCard(c: CharacterCard) {
  return {
    name: c.name,
    description: c.description,
    personality: c.personality,
    scenario: c.scenario,
    firstMes: c.firstMes,
    mesExample: c.mesExample,
    systemPrompt: c.systemPrompt,
    style: c.style,
    avatar: c.avatar,
    accent: c.accent,
  }
}

// ---------------------------------------------------------------- 导入

interface StCard {
  name?: string
  description?: string
  personality?: string
  scenario?: string
  first_mes?: string
  mes_example?: string
  system_prompt?: string
  post_history_instructions?: string
  alternate_greetings?: string[]
  character_book?: StBook
}

interface StBook {
  entries?: Record<string, StBookEntry> | StBookEntry[]
}

interface StBookEntry {
  name?: string
  comment?: string
  keys?: string[]
  content?: string
  constant?: boolean
  enabled?: boolean
  selective?: boolean
  secondary_keys?: string[]
  insertion_order?: number
}

function cardFromSt(c: StCard): Partial<CharacterCard> {
  const name = trim(c.name, 24)
  // ST 的 {{char}} / {{user}} 宏，这里只处理最常见的两个
  const map = (s?: string) =>
    trim(s ?? '')
      .replace(/\{\{char\}\}/gi, name || '我')
      .replace(/\{\{user\}\}/gi, '她')
  const extra = [map(c.system_prompt), map(c.post_history_instructions)].filter(Boolean).join('\n\n')
  return {
    name,
    description: map(c.description),
    personality: map(c.personality),
    scenario: map(c.scenario),
    firstMes: map(c.first_mes),
    mesExample: map(c.mes_example),
    systemPrompt: extra,
  }
}

function bookFromSt(book: StBook): WorldEntryInput[] {
  const raw = book.entries
  const list: StBookEntry[] = Array.isArray(raw)
    ? raw
    : raw
      ? Object.values(raw)
      : []
  return list
    .filter((e) => e && typeof e.content === 'string' && e.content.trim())
    .map((e) => ({
      comment: trim(e.comment || e.name || '', 60),
      keys: Array.isArray(e.keys) ? e.keys.map((k) => trim(k, 40)).filter(Boolean).slice(0, 12) : [],
      content: trim(e.content),
      constant: Boolean(e.constant),
      enabled: e.enabled !== false,
      order: typeof e.insertion_order === 'number' ? e.insertion_order : 100,
    }))
}

export interface ImportResult {
  card: CharacterCard
  importedEntries: number
}

/** 解析 ST 角色卡 JSON（V2/V3 信封、裸 V1 卡都吃） */
export function parseCardJson(text: string): { card: Partial<CharacterCard>; entries: WorldEntryInput[] } {
  let raw: { spec?: string; data?: StCard } & StCard
  try {
    raw = JSON.parse(text) as { spec?: string; data?: StCard } & StCard
  } catch {
    // 直接把 JSON.parse 的 SyntaxError 抛给路由的话，前端只会看到一句
    // 带位置信息的英文解析错误，用户不知道是文件坏了还是格式不对
    throw new Error('角色卡不是合法的 JSON')
  }
  const body = (raw?.data && typeof raw.data === 'object' ? raw.data : raw) as StCard
  if (!body || typeof body !== 'object') throw new Error('角色卡格式不认识')
  const cardPart = cardFromSt(body)
  if (!cardPart.description) throw new Error('角色卡里没有 description（人设描述）')
  return { card: cardPart, entries: body.character_book ? bookFromSt(body.character_book) : [] }
}

/**
 * 从 PNG 里抠出 ST 塞在 tEXt 块里的角色卡（keyword = chara / ccv3）。
 * 只走 PNG 分块结构，不引任何图片库。
 */
export function parseCardPng(buf: Buffer): { card: Partial<CharacterCard>; entries: WorldEntryInput[] } {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('不是合法的 PNG')
  let offset = 8
  while (offset + 8 <= buf.length) {
    const size = buf.readUInt32BE(offset)
    const type = buf.toString('latin1', offset + 4, offset + 8)
    const start = offset + 8
    if (size > buf.length || start + size > buf.length) break
    if (type === 'tEXt' || type === 'zTXt') {
      const data = buf.subarray(start, start + size)
      const sep = data.indexOf(0)
      if (sep > 0) {
        const keyword = data.toString('latin1', 0, sep)
        if (keyword === 'chara' || keyword === 'ccv3') {
          // tEXt：分隔符后是 base64 文本；zTXt：压缩方法(1字节)+0x00+压缩后的 base64
          const raw =
            type === 'tEXt'
              ? data.subarray(sep + 1).toString('latin1')
              : inflateSync(data.subarray(sep + 2)).toString('latin1')
          const json = Buffer.from(raw.replace(/\s+/g, ''), 'base64').toString('utf8')
          return parseCardJson(json)
        }
      }
    }
    if (type === 'IEND') break
    offset = start + size + 4
  }
  throw new Error('这张图片里没有嵌入角色卡')
}

export function importCard(input: { card: Partial<CharacterCard>; entries: WorldEntryInput[] }): ImportResult {
  const saved = saveCard(input.card)
  let importedEntries = 0
  if (input.entries.length) importedEntries = addEntries(input.entries)
  return { card: saved, importedEntries }
}

export function importCardFromBase64(filename: string, base64: string): ImportResult {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.png')) {
    return importCard(parseCardPng(Buffer.from(base64, 'base64')))
  }
  const text = Buffer.from(base64, 'base64').toString('utf8')
  return importCard(parseCardJson(text))
}
