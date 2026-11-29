/**
 * 事件流：一台手机上发生的事，按时间顺序追加记录。
 *
 *   { at: 1764..., kind: 'action.memo_write', payload: {...} }
 *
 * 单独一个 jsonl 而不是塞进 agent.json，理由有两个：
 * 1. agent.json 每次状态变更都整体重写，事件只追加，两者写放大差好几个量级；
 * 2. 事件是「只增不改」的历史，后面的功能（成就册、共同养的东西、他的遗忘曲线、
 *    设置页的动作日志）都只是订阅这份流，不需要各自再造一份存储。
 *
 * 文件会一直长，所以读取一律带 limit，超量时 compact() 保留最近若干条。
 */

import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync, statSync, renameSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export interface EventRecord {
  /** 毫秒时间戳 */
  at: number
  /** 点分命名：action.memo_write / chat.turn / pulse.sent / badge.granted */
  kind: string
  payload?: unknown
}

const FILE = resolve(process.cwd(), 'data', 'events.jsonl')
/** 超过这个体积就在追加前截断，保留最近的事件 */
const MAX_BYTES = 1_500_000
/** 截断时保留的条数 */
const KEEP_ON_COMPACT = 800

export function appendEvent(kind: string, payload?: unknown, at = Date.now()): void {
  try {
    const line = JSON.stringify({ at, kind, ...(payload === undefined ? {} : { payload }) })
    appendFileSync(FILE, line + '\n')
    if (existsSync(FILE) && statSync(FILE).size > MAX_BYTES) compact()
  } catch {
    // 事件流是旁路，写失败绝不能影响聊天
  }
}

export interface ReadOptions {
  /** 只要这个时间之后的 */
  since?: number
  /** 只要这些 kind（支持点分前缀，'action' 匹配 'action.memo_write'） */
  kinds?: string[]
  limit?: number
}

export function readEvents(opts: ReadOptions = {}): EventRecord[] {
  const limit = opts.limit ?? 200
  try {
    if (!existsSync(FILE)) return []
    const out: EventRecord[] = []
    const lines = readFileSync(FILE, 'utf8').split('\n')
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      const line = lines[i].trim()
      if (!line) continue
      let rec: EventRecord
      try {
        rec = JSON.parse(line) as EventRecord
      } catch {
        continue // 半行（进程被杀时可能留下）直接跳过
      }
      if (typeof rec?.at !== 'number') continue
      if (opts.since !== undefined && rec.at < opts.since) continue
      if (opts.kinds?.length && !opts.kinds.some((k) => rec.kind === k || rec.kind.startsWith(k + '.')))
        continue
      out.push(rec)
    }
    return out.reverse()
  } catch {
    return []
  }
}

/** 保留最近 KEEP_ON_COMPACT 条，原地重写。先写临时文件再换名，避免中途被杀丢历史。 */
export function compact(keep = KEEP_ON_COMPACT): void {
  try {
    const lines = readFileSync(FILE, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
    if (lines.length <= keep) return
    const tmp = FILE + '.tmp'
    writeFileSync(tmp, lines.slice(-keep).join('\n') + '\n')
    renameSync(tmp, FILE)
  } catch {
    // 忽略
  }
}

function ensureDir() {
  const dir = dirname(FILE)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

ensureDir()
