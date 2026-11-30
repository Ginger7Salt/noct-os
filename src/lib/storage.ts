import type { Character, ChatState, OsState, Settings, SyncableState } from './types'
import { EMPTY_CHARACTER, moodForScore } from './character'
import { DEFAULT_THEME_ID } from '../themes'
import { LOCAL_MAILBOX_KEY } from './mailbox'
import { APPLIED_KEY } from './actions'
import { READER_KEY } from './readerSettings'

export const CHAT_KEY = 'phone.chat.v1'
export const SETTINGS_KEY = 'phone.settings.v1'
export const OS_KEY = 'phone.os.v1'
export const CHARACTER_KEY = 'phone.character.v1'

export const DEFAULT_SETTINGS: Settings = {
  themeId: DEFAULT_THEME_ID,
  temperature: 0.9,
  ttsEnabled: false,
}

export function createInitialChat(): ChatState {
  return {
    characterId: EMPTY_CHARACTER.id,
    messages: [],
    memory: '',
    affection: { score: 50, mood: moodForScore(50) },
    lastActiveAt: Date.now(),
  }
}

/**
 * 老版本写死的「在一起」日期（2025-08-30）。只用来识别需要迁移的旧数据，
 * 不再作为新用户的初始值 —— 见 loadOs。
 */
const LEGACY_TOGETHER_SINCE = new Date(2025, 7, 30).getTime()

/** 本地零点；天数按「当天算第 1 天」递增 */
export function startOfToday(ts = Date.now()): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * 在一起的那天。新用户从「今天」开始算 —— 之前写死成 2025-08-30，
 * 谁装上都是同一个日子，跟自己的角色毫无关系。老数据由 loadOs 迁移。
 */
export function createInitialOs(): OsState {
  const now = Date.now()
  const togetherSince = startOfToday(now)
  return {
    photos: [],
    notes: [
      {
        id: 'welcome',
        title: '给你的第一句话',
        body: '以后这里就是我们的家了。\n想我的时候，随时点开聊天。',
        createdAt: now,
      },
    ],
    anniversaries: [
      { id: 'together', title: '在一起', date: togetherSince, yearly: true },
    ],
    togetherSince,
  }
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return { ...fallback, ...(JSON.parse(raw) as T) }
  } catch {
    return fallback
  }
}

export function loadChat(): ChatState {
  return read(CHAT_KEY, createInitialChat())
}

export function saveChat(state: ChatState) {
  localStorage.setItem(CHAT_KEY, JSON.stringify(state))
}

export function loadSettings(): Settings {
  const settings = read(SETTINGS_KEY, DEFAULT_SETTINGS)
  // 皮肤已固定为默认主题（设置页不再提供切换），旧值一律迁移过来
  if (settings.themeId !== DEFAULT_THEME_ID) {
    return { ...settings, themeId: DEFAULT_THEME_ID }
  }
  return settings
}

export function saveSettings(settings: Settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
}

export function loadCharacter(): Character {
  return read(CHARACTER_KEY, EMPTY_CHARACTER)
}

export function saveCharacter(character: Character) {
  localStorage.setItem(CHARACTER_KEY, JSON.stringify(character))
}

export function loadOs(): OsState {
  const state = read(OS_KEY, createInitialOs())
  // 老版本把「在一起」写死成 2025-08-30，跟用户自己的角色无关。
  // 那天之前不可能有人设过角色，所以早于它的值一定是写死的那个，换成今天。
  if (state.togetherSince < LEGACY_TOGETHER_SINCE) {
    const togetherSince = startOfToday()
    return {
      ...state,
      togetherSince,
      anniversaries: state.anniversaries.map((a) =>
        a.id === 'together' ? { ...a, date: togetherSince } : a,
      ),
    }
  }
  return state
}

export function saveOs(state: OsState) {
  localStorage.setItem(OS_KEY, JSON.stringify(state))
}

export function clearAll() {
  localStorage.removeItem(CHAT_KEY)
  localStorage.removeItem(SETTINGS_KEY)
  localStorage.removeItem(OS_KEY)
  localStorage.removeItem(CHARACTER_KEY)
}

/** 本机所有数据块的键；导出/导入按这张表走，漏一个就会在换机时丢一块 */
export const LOCAL_KEYS = {
  chat: CHAT_KEY,
  settings: SETTINGS_KEY,
  os: OS_KEY,
  character: CHARACTER_KEY,
  mailbox: LOCAL_MAILBOX_KEY,
  appliedActions: APPLIED_KEY,
  reader: READER_KEY,
} as const

export type LocalKeyName = keyof typeof LOCAL_KEYS

/** 原样读一块，没写过返回 undefined（导入时用它区分「空」和「没这块」） */
export function readLocalBlock(name: LocalKeyName): unknown {
  return readRaw<unknown>(LOCAL_KEYS[name])
}

/** 原样写一块；传 undefined 表示不动它 */
export function writeLocalBlock(name: LocalKeyName, value: unknown) {
  writeRaw(LOCAL_KEYS[name], value)
}

/** 本机是否已经有聊天记录（决定首次同步是「拉」还是「推」） */
export function hasLocalChat(): boolean {
  try {
    const raw = localStorage.getItem(CHAT_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as ChatState
    return Array.isArray(parsed?.messages) && parsed.messages.length > 0
  } catch {
    return false
  }
}

function readRaw<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : undefined
  } catch {
    return undefined
  }
}

function writeRaw(key: string, value: unknown) {
  if (value === undefined) return
  localStorage.setItem(key, JSON.stringify(value))
}

/** 要镜像到服务端的本机数据；直接读 localStorage，拿到的一定是最新落盘的那份 */
export function readSyncableState(): SyncableState {
  return {
    chat: readRaw<ChatState>(CHAT_KEY),
    settings: readRaw<Settings>(SETTINGS_KEY),
    os: readRaw<OsState>(OS_KEY),
    character: readRaw<Character>(CHARACTER_KEY),
  }
}

/** 把服务端的副本写回本机；只写带过来的块，缺的保持本机原样 */
export function applySyncableState(state: SyncableState) {
  writeRaw(CHAT_KEY, state.chat)
  writeRaw(SETTINGS_KEY, state.settings)
  writeRaw(OS_KEY, state.os)
  writeRaw(CHARACTER_KEY, state.character)
}
