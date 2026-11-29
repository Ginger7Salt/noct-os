import type { Theme } from './types'
import { noctOs } from './noctOs'

/** 通透玻璃：沿用 NOCT OS 的布局和色系，降低面板遮罩并强化折射高光 */
export const noctGlass: Theme = {
  ...noctOs,
  id: 'noct-glass',
  name: '通透玻璃',
  styleId: noctOs.id,
  vars: {
    ...noctOs.vars,
    '--wallpaper':
      'linear-gradient(180deg, #4d4656 0%, #62596c 54%, #746985 100%)',
    '--glass': 'rgba(221,216,232,0.3)',
    '--glass-blur': '32px',
    '--glass-edge': 'rgba(255,255,255,0.2)',
    '--glass-edge-soft': 'rgba(255,255,255,0.13)',
    '--glass-edge-strong': 'rgba(255,255,255,0.38)',
    '--panel': 'rgba(240,236,247,0.34)',
    '--panel-alt': 'rgba(255,255,255,0.14)',
    '--panel-sunken': 'rgba(110,98,132,0.16)',
    '--panel-widget': 'rgba(58,51,74,0.28)',
    '--glass-bar': 'rgba(106,98,116,0.23)',
    '--glass-bar-light': 'rgba(255,255,255,0.4)',
    '--glass-icon': 'rgba(255,255,255,0.15)',
    '--glass-dark': 'rgba(78,72,91,0.2)',
    '--titlebar': 'rgba(106,98,116,0.38)',
    '--g-blur': '46px',
    '--g-blur-widget': '30px',
    '--g-sat': '1.75',
    '--g-hi': 'rgba(255,250,255,0.42)',
    '--g-lo': 'rgba(255,255,255,0.05)',
    '--g-rim': 'rgba(255,255,255,0.23)',
    '--g-rim-strong': 'rgba(255,255,255,0.38)',
    '--g-focus': 'rgba(255,255,255,0.5)',
    '--g-drop': '0 10px 24px rgba(28,22,40,0.22)',
    '--g-smoke': 'rgba(58,51,74,0.26)',
    '--g-smoke-deep': 'rgba(48,42,62,0.34)',
    '--g-pane': 'rgba(232,227,243,0.26)',
    '--g-pane-night': 'rgba(52,46,68,0.16)',
    /* 应用内不再铺第二层底板：所有内置 App 直接透出首页壁纸，
       玻璃感只由各自的卡片/气泡/输入框提供 */
    '--g-pane-app': 'transparent',
  },
  shape: {
    ...noctOs.shape,
    radius: '18px',
    radiusSm: '11px',
  },
}
