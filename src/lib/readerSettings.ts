/** 阅读器外观：配色 / 字号 / 行距 / 字体，全部存本机 localStorage */
import { useMemo, useSyncExternalStore } from 'react'

export interface ReaderTheme {
  id: string
  name: string
  vars: Record<string, string>
}

/** --book-* 一组 CSS 变量挂在阅读器根节点上，整套界面跟着换肤 */
export const READER_THEMES: ReaderTheme[] = [
  {
    id: 'paper',
    name: '纸张',
    vars: {
      '--book-bg': '#f4f3ef',
      '--book-bg-2': '#e8e6e0',
      '--book-text': '#33313a',
      '--book-dim': '#84838b',
      '--book-sep': 'rgba(60,60,67,0.16)',
      '--book-tint': 'rgba(120,120,128,0.12)',
      '--book-panel': '#fbfaf7',
      '--book-accent': '#7d6a9c',
      '--book-char': '#a06f4e',
    },
  },
  {
    id: 'sepia',
    name: '羊皮纸',
    vars: {
      '--book-bg': '#f6f1e5',
      '--book-bg-2': '#ece2cd',
      '--book-text': '#43392b',
      '--book-dim': '#9a8a70',
      '--book-sep': 'rgba(120,98,66,0.22)',
      '--book-tint': 'rgba(150,120,70,0.12)',
      '--book-panel': '#fdfaf1',
      '--book-accent': '#9c7c3f',
      '--book-char': '#a06f4e',
    },
  },
  {
    id: 'mist',
    name: '雾灰',
    vars: {
      '--book-bg': '#e9e9eb',
      '--book-bg-2': '#dbdbdf',
      '--book-text': '#3a3840',
      '--book-dim': '#87868d',
      '--book-sep': 'rgba(60,60,67,0.16)',
      '--book-tint': 'rgba(120,120,128,0.12)',
      '--book-panel': '#f7f7f9',
      '--book-accent': '#6d6386',
      '--book-char': '#8f6a45',
    },
  },
  {
    id: 'sage',
    name: '豆沙绿',
    vars: {
      '--book-bg': '#d7e5d1',
      '--book-bg-2': '#c6d8bf',
      '--book-text': '#263826',
      '--book-dim': '#6d8268',
      '--book-sep': 'rgba(45,80,45,0.2)',
      '--book-tint': 'rgba(70,110,70,0.14)',
      '--book-panel': '#e7f0e3',
      '--book-accent': '#3f7a4e',
      '--book-char': '#7a6248',
    },
  },
  {
    id: 'night',
    name: '灰黑',
    vars: {
      '--book-bg': '#26262b',
      '--book-bg-2': '#1d1d22',
      '--book-text': '#c7c7cd',
      '--book-dim': '#8b8b92',
      '--book-sep': 'rgba(255,255,255,0.14)',
      '--book-tint': 'rgba(255,255,255,0.08)',
      '--book-panel': '#34343a',
      '--book-accent': '#b197e8',
      '--book-char': '#d9a066',
    },
  },
  {
    id: 'midnight',
    name: '曜石',
    vars: {
      '--book-bg': '#0e0e12',
      '--book-bg-2': '#16161b',
      '--book-text': '#bdbdc4',
      '--book-dim': '#7c7c83',
      '--book-sep': 'rgba(255,255,255,0.12)',
      '--book-tint': 'rgba(255,255,255,0.07)',
      '--book-panel': '#232329',
      '--book-accent': '#9d8cd0',
      '--book-char': '#c9995f',
    },
  },
]

/** 自动配色：跟随系统 prefers-color-scheme，浅色用「纸张」、深色用「灰黑」 */
export const AUTO_THEME_ID = 'auto'
const AUTO_LIGHT_ID = 'paper'
const AUTO_DARK_ID = 'night'

/** 旧版本存过 'night' 指深色，迁移到新的 id */
const LEGACY_THEME_IDS: Record<string, string> = { dark: 'night', black: 'midnight' }

export function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches
}

/** 把主题 id（含 'auto'）解析成具体主题 */
export function getReaderTheme(id: string): ReaderTheme {
  const target =
    id === AUTO_THEME_ID ? (systemPrefersDark() ? AUTO_DARK_ID : AUTO_LIGHT_ID) : id
  const legacy = LEGACY_THEME_IDS[target]
  return (
    READER_THEMES.find((t) => t.id === target) ??
    READER_THEMES.find((t) => legacy && t.id === legacy) ??
    READER_THEMES[0]
  )
}

const darkQuery = '(prefers-color-scheme: dark)'

function subscribeDarkMode(onChange: () => void): () => void {
  const mq = window.matchMedia(darkQuery)
  mq.addEventListener('change', onChange)
  return () => mq.removeEventListener('change', onChange)
}

/** 解析主题 id（含 'auto'）；'auto' 时订阅系统深浅色，切换即时换肤 */
export function useReaderTheme(id: string): ReaderTheme {
  const prefersDark = useSyncExternalStore(
    subscribeDarkMode,
    () => (id === AUTO_THEME_ID ? systemPrefersDark() : false),
    () => false,
  )
  return useMemo(() => getReaderTheme(id === AUTO_THEME_ID && prefersDark ? AUTO_DARK_ID : id), [id, prefersDark])
}

export interface ReaderSettings {
  themeId: string
  fontSize: number
  lineHeight: number
  serif: boolean
  showNotes: boolean
}

export const READER_KEY = 'phone.reader.v1'

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  themeId: AUTO_THEME_ID,
  fontSize: 18,
  lineHeight: 2,
  serif: true,
  showNotes: true,
}

export function loadReaderSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(READER_KEY)
    if (!raw) return DEFAULT_READER_SETTINGS
    return { ...DEFAULT_READER_SETTINGS, ...(JSON.parse(raw) as ReaderSettings) }
  } catch {
    return DEFAULT_READER_SETTINGS
  }
}

export function saveReaderSettings(s: ReaderSettings) {
  try {
    localStorage.setItem(READER_KEY, JSON.stringify(s))
  } catch {
    // 隐私模式下写不进去就算了，本次会话里仍然生效
  }
}
