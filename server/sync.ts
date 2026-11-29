import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { resolve } from 'node:path'

/**
 * 浏览器数据的服务端镜像。聊天快照会按消息 ID 合并，供多台设备共享；
 * 其它区块保留镜像语义，方便重装后恢复。
 */
export const SYNC_SECTIONS = [
  'chat',
  'settings',
  'os',
  'character',
  'mailbox',
  'appliedActions',
  'reader',
] as const

export type SyncSection = (typeof SYNC_SECTIONS)[number]

export interface SyncDoc {
  /** 最后一次写入的时间，客户端用它判断「服务端是不是比本机新」 */
  updatedAt: number
  /** 每写一次加一，方便排查是谁把数据覆盖了 */
  rev: number
  chat?: unknown
  settings?: unknown
  os?: unknown
  character?: unknown
  mailbox?: unknown
  appliedActions?: unknown
  reader?: unknown
}

const FILE = resolve(process.cwd(), 'data', 'sync.json')

let state: SyncDoc | null = null

function load(): SyncDoc {
  try {
    if (existsSync(FILE)) {
      const raw = JSON.parse(readFileSync(FILE, 'utf8')) as Partial<SyncDoc>
      if (raw && typeof raw === 'object') {
        return {
          updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
          rev: typeof raw.rev === 'number' ? raw.rev : 0,
          chat: raw.chat,
          settings: raw.settings,
          os: raw.os,
          character: raw.character,
          mailbox: raw.mailbox,
          appliedActions: raw.appliedActions,
          reader: raw.reader,
        }
      }
    }
  } catch {
    /* 文件损坏时重新开始 */
  }
  return { updatedAt: 0, rev: 0 }
}

function getState(): SyncDoc {
  if (!state) state = load()
  return state
}

function persist() {
  writePrivate(FILE, JSON.stringify(getState()))
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function mergeMessage(left: Record<string, unknown>, right: Record<string, unknown>) {
  const merged = { ...left, ...right }
  const actions = new Map<string, Record<string, unknown>>()
  const unkeyed: unknown[] = []
  for (const action of [
    ...(Array.isArray(left.actions) ? left.actions : []),
    ...(Array.isArray(right.actions) ? right.actions : []),
  ]) {
    const item = object(action)
    if (!item || typeof item.id !== 'string') {
      unkeyed.push(action)
      continue
    }
    const previous = actions.get(item.id)
    const combined = previous ? { ...previous, ...item } : item
    if (previous?.applied === true || item.applied === true) combined.applied = true
    actions.set(item.id, combined)
  }
  if (Array.isArray(left.actions) || Array.isArray(right.actions)) {
    merged.actions = [...actions.values(), ...unkeyed]
  }
  return merged
}

/** Chat snapshots from multiple devices are merged by message ID, not last-writer-wins. */
function mergeChat(leftValue: unknown, rightValue: unknown): unknown {
  const left = object(leftValue)
  const right = object(rightValue)
  if (!left) return rightValue
  if (!right) return leftValue

  const messages = new Map<string, Record<string, unknown>>()
  const unkeyed: unknown[] = []
  for (const message of [
    ...(Array.isArray(left.messages) ? left.messages : []),
    ...(Array.isArray(right.messages) ? right.messages : []),
  ]) {
    const item = object(message)
    if (!item || typeof item.id !== 'string' || !item.id) {
      unkeyed.push(message)
      continue
    }
    const previous = messages.get(item.id)
    messages.set(item.id, previous ? mergeMessage(previous, item) : item)
  }

  const recalled = new Set<string>()
  for (const message of messages.values()) {
    if (!Array.isArray(message.actions)) continue
    for (const action of message.actions) {
      const item = object(action)
      const payload = object(item?.payload)
      if (item?.kind === 'recall' && item.applied === true && typeof payload?.id === 'string') {
        recalled.add(payload.id)
      }
    }
  }

  const mergedMessages = [...messages.values(), ...unkeyed]
    .filter((message) => {
      const id = object(message)?.id
      return typeof id !== 'string' || !recalled.has(id)
    })
    .sort((a, b) => {
      const aAt = Number(object(a)?.createdAt ?? 0)
      const bAt = Number(object(b)?.createdAt ?? 0)
      return aAt - bAt
    })
  const serverActiveAt = Number(left.lastActiveAt ?? 0)
  const incomingActiveAt = Number(right.lastActiveAt ?? 0)
  const latest = incomingActiveAt >= serverActiveAt ? right : left
  return { ...left, ...right, ...latest, messages: mergedMessages }
}

export function getSyncDoc(): SyncDoc {
  return getState()
}

/** 只覆盖请求里带上来的那几块，没带的保持原样 */
export function mergeSyncDoc(patch: Record<string, unknown>): SyncDoc {
  const next = getState()
  for (const key of SYNC_SECTIONS) {
    if (patch[key] === undefined) continue
    if (key === 'chat') next.chat = mergeChat(next.chat, patch.chat)
    else next[key] = patch[key]
  }
  next.updatedAt = Date.now()
  next.rev += 1
  persist()
  return next
}

/** 整包覆盖（导入备份用）：只认白名单里的块，其余一律丢掉 */
export function replaceSyncDoc(patch: Record<string, unknown>): SyncDoc {
  const prev = getState()
  const next: SyncDoc = { updatedAt: Date.now(), rev: prev.rev + 1 }
  for (const key of SYNC_SECTIONS) {
    if (patch[key] !== undefined) next[key] = patch[key]
  }
  state = next
  persist()
  return next
}

export function clearSyncDoc(): SyncDoc {
  const prev = getState()
  state = { updatedAt: Date.now(), rev: prev.rev + 1 }
  persist()
  return state
}
