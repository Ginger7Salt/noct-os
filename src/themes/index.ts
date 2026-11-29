import type { Theme } from './types'
import { noctOs } from './noctOs'
import { noctGlass } from './noctGlass'
import { midnight } from './midnight'

export const THEMES: Theme[] = [noctOs, noctGlass, midnight]
export const DEFAULT_THEME_ID = noctGlass.id

export function getTheme(id: string): Theme {
  return THEMES.find((t) => t.id === id) ?? noctGlass
}

/** 把主题写成 CSS 变量挂到 :root，切换时整体重绘 */
export function applyTheme(theme: Theme) {
  const root = document.documentElement
  for (const [key, value] of Object.entries(theme.vars)) {
    root.style.setProperty(key, value)
  }
  root.style.setProperty('--radius', theme.shape.radius)
  root.style.setProperty('--radius-sm', theme.shape.radiusSm)
  root.style.setProperty('--border-width', theme.shape.borderWidth)
  root.style.setProperty('--card-shadow', theme.shape.shadow)
  root.dataset.theme = theme.id
  root.dataset.themeStyle = theme.styleId ?? theme.id
  root.dataset.mono = String(theme.shape.mono)
}

export type { Theme }
