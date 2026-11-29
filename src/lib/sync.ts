/**
 * 本机数据 ↔ 服务端的同步。
 * 聊天、设置、相册、备忘、人设、邮箱草稿、动作账本原本只存在 localStorage，
 * iOS 上把 PWA 从主屏幕删掉就一起没了；这里把它们镜像到服务端，重装后能读回来。
 *
 * 聊天记录按消息 ID 在服务端合并，并通过 SSE 通知其它设备刷新；
 * 其它数据仍采用本机优先和首次恢复策略。
 */
import { clearSyncState, getSyncState, pushSyncState } from './api'
import type { SyncDoc } from './api'
import { applySyncableState, hasLocalChat, readSyncableState } from './storage'
import { readLocalMailboxRaw, writeLocalMailboxRaw } from './mailbox'
import { mergeAppliedActions, readAppliedActions } from './actions'
import { READER_KEY, loadReaderSettings, saveReaderSettings } from './readerSettings'
import type { SyncableState } from './types'

export const META_KEY = 'phone.sync.meta.v1'

interface SyncMeta {
  /** 本机数据最后一次推上服务端的时间 */
  pushedAt: number
  /** 最后一次从服务端读到的 updatedAt */
  serverUpdatedAt: number
  /** 最后一次从服务端读到的 rev，用来拒绝较晚返回的旧请求 */
  serverRev: number
}

function readMeta(): SyncMeta {
  try {
    const raw = localStorage.getItem(META_KEY)
    if (!raw) return { pushedAt: 0, serverUpdatedAt: 0, serverRev: 0 }
    const saved = JSON.parse(raw) as Partial<SyncMeta>
    return {
      pushedAt: typeof saved.pushedAt === 'number' ? saved.pushedAt : 0,
      serverUpdatedAt: typeof saved.serverUpdatedAt === 'number' ? saved.serverUpdatedAt : 0,
      serverRev: typeof saved.serverRev === 'number' ? saved.serverRev : 0,
    }
  } catch {
    return { pushedAt: 0, serverUpdatedAt: 0, serverRev: 0 }
  }
}

function writeMeta(meta: SyncMeta) {
  try {
    localStorage.setItem(META_KEY, JSON.stringify(meta))
  } catch {
    /* 存不上就算了，最坏是多同步一次 */
  }
}

/** 凑齐要镜像的七块；本机没写过的块留空，免得用默认值盖掉服务端 */
export function collectSyncableState(): SyncableState {
  return {
    ...readSyncableState(),
    mailbox: readLocalMailboxRaw(),
    appliedActions: readAppliedActions(),
    // 阅读器设置没改过就不带，免得用默认值盖掉服务端存的那份
    reader: localStorage.getItem(READER_KEY) ? loadReaderSettings() : undefined,
  }
}

function applyServerState(doc: SyncDoc) {
  applySyncableState({
    chat: doc.chat as SyncableState['chat'],
    settings: doc.settings as SyncableState['settings'],
    os: doc.os as SyncableState['os'],
    character: doc.character as SyncableState['character'],
  })
  if (doc.mailbox) writeLocalMailboxRaw(doc.mailbox as Parameters<typeof writeLocalMailboxRaw>[0])
  mergeAppliedActions(doc.appliedActions)
  if (doc.reader) saveReaderSettings(doc.reader as Parameters<typeof saveReaderSettings>[0])
}

/** 服务端有没有可用的副本 */
function hasServerState(doc: SyncDoc | null | undefined): doc is SyncDoc {
  return Boolean(doc && doc.chat)
}

/**
 * 首次拉取完成前禁止推送：本机可能只是还没读到服务端的副本（刚重装），
 * 这时候把「空」推上去就等于把服务端唯一的备份盖掉。
 */
let ready = false
let deferred = false

export const SYNC_CHAT_UPDATED_EVENT = 'phone:sync-chat-updated'

function applyChatSnapshot(chat: unknown, serverRev?: number): boolean {
  if (serverRev !== undefined && serverRev < readMeta().serverRev) return false
  const local = collectSyncableState()
  if (JSON.stringify(local.chat) === JSON.stringify(chat)) return false
  applySyncableState({ ...local, chat: chat as SyncableState['chat'] })
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SYNC_CHAT_UPDATED_EVENT))
  return true
}

export function markSyncReady() {
  ready = true
  if (deferred) {
    deferred = false
    schedulePush(0)
  }
}

export interface PullResult {
  /** 本机是空的、从服务端整包复原了（调用方需要把状态重新读进 React） */
  restored: boolean
  /** 服务端合并后聊天记录有变化 */
  chatChanged: boolean
  serverUpdatedAt: number
}

/**
 * 从服务端取回聊天快照，并把本机快照并入服务端的按消息 ID 合并结果。
 * 多端同步事件同时到达时串行处理，再补拉一次，避免新事件落在请求中途。
 */
let pulling: Promise<PullResult> | null = null
let pullAgain = false

export function pullSync(): Promise<PullResult> {
  if (pulling) {
    pullAgain = true
    return pulling
  }
  pullAgain = false
  const task = (async () => {
    let result = await pullSyncOnce()
    while (pullAgain) {
      pullAgain = false
      result = await pullSyncOnce()
    }
    return result
  })()
  pulling = task.finally(() => {
    pulling = null
  })
  return pulling
}

async function pullSyncOnce(): Promise<PullResult> {
  const meta = readMeta()
  const res = await getSyncState()
  let doc = res.state
  if (doc && doc.rev < meta.serverRev) {
    doc = (await getSyncState()).state
  }
  let restored = false
  let chatChanged = false
  try {
    if (hasServerState(doc) && !hasLocalChat()) {
      applyServerState(doc)
      restored = true
      chatChanged = true
    } else if (hasLocalChat()) {
      const localChat = collectSyncableState().chat
      doc = (await pushSyncState({ chat: localChat })).state
      if (doc.chat !== undefined) chatChanged = applyChatSnapshot(doc.chat, doc.rev)
    }
    const serverUpdatedAt = doc?.updatedAt ?? 0
    writeMeta({
      ...meta,
      pushedAt: Date.now(),
      serverUpdatedAt: Math.max(meta.serverUpdatedAt, serverUpdatedAt),
      serverRev: Math.max(meta.serverRev, doc?.rev ?? 0),
    })
    return { restored, chatChanged, serverUpdatedAt }
  } finally {
    // 非聊天数据仍按本机优先；聊天用服务端合并后的版本作为同步基线。
    lastPushed = serialize({
      ...collectSyncableState(),
      chat: doc?.chat as SyncableState['chat'],
    })
    markSyncReady()
  }
}

let timer: ReturnType<typeof setTimeout> | null = null
let pending = false
let lastPushed = ''
let suppressedUntil = 0

function serialize(state: SyncableState): string {
  try {
    return JSON.stringify(state)
  } catch {
    return ''
  }
}

async function flush() {
  timer = null
  pending = false
  if (!ready) return
  if (Date.now() < suppressedUntil) return
  const state = collectSyncableState()
  const payload = serialize(state)
  // 和上次推的一模一样就别再发一遍（相册 base64 可不小）
  if (!payload || payload === lastPushed) return
  try {
    const res = await pushSyncState(state)
    if (res.state.chat !== undefined) applyChatSnapshot(res.state.chat, res.state.rev)
    lastPushed = serialize(collectSyncableState())
    const meta = readMeta()
    writeMeta({
      ...meta,
      pushedAt: Date.now(),
      serverUpdatedAt: Math.max(meta.serverUpdatedAt, res.state?.updatedAt ?? Date.now()),
      serverRev: Math.max(meta.serverRev, res.state?.rev ?? 0),
    })
  } catch {
    // 推不上去等下一次变更再试，本机数据始终是先落 localStorage 的
  }
}

/** 本机数据变化后防抖推送 */
export function schedulePush(delayMs = 1500) {
  pending = true
  if (!ready) {
    deferred = true
    return
  }
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void flush(), delayMs)
}

/** 页面收起/切后台时立刻补一次，别让最后几条聊天留在本机 */
export function flushPush() {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  if (pending) void flush()
}

/** 清空服务端副本（设置页「清空所有数据」用） */
export async function clearServerSyncState() {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  pending = false
  lastPushed = ''
  // 清空后本机立刻回到初始状态，那几次「保存」不该把初始值再推回去当成备份
  suppressPush(5000)
  try {
    await clearSyncState()
  } catch {
    /* 清不掉也不该拦住本机清空 */
  }
}

/** 一段时间内不推送（清空数据时用，避免初始值被当成新备份覆盖上去） */
export function suppressPush(ms: number) {
  suppressedUntil = Math.max(suppressedUntil, Date.now() + ms)
}
