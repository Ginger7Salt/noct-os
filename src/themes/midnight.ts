import type { Theme } from './types'

/** 深夜模式：保留原来的深色玻璃感，作为备选皮肤 */
export const midnight: Theme = {
  id: 'midnight',
  name: '深夜',
  vars: {
    '--bg': '#0b0b0f',
    '--bg-deep': '#05050a',
    '--screen-bg': '#17171f',
    '--wallpaper':
      'radial-gradient(circle at 20% 0%, rgba(255,122,168,0.28) 0%, transparent 45%),' +
      'radial-gradient(circle at 85% 15%, rgba(110,130,255,0.26) 0%, transparent 42%),' +
      'radial-gradient(circle at 50% 100%, rgba(120,220,200,0.16) 0%, transparent 50%),' +
      'linear-gradient(180deg, #1b1b2b 0%, #0d0d14 100%)',
    /* 壁纸底边颜色：iOS「画布」只认纯色，安全区兜底要用它 */
    '--wallpaper-bottom': '#0d0d14',

    '--panel': 'rgba(255,255,255,0.09)',
    '--panel-alt': 'rgba(255,255,255,0.06)',
    '--panel-sunken': 'rgba(255,255,255,0.04)',
    /* 桌面小组件：比应用内面板更透，让壁纸透出来 */
    '--panel-widget': 'rgba(255,255,255,0.05)',
    '--titlebar': 'rgba(255,255,255,0.1)',
    '--titlebar-text': '#f2f2f7',

    /* 毛玻璃：壁纸是全局背景，所有面板都是半透明浮在它之上 */
    '--glass': 'rgba(13,13,20,0.5)',
    '--glass-blur': '22px',
    '--glass-edge': 'rgba(255,255,255,0.13)',
    '--glass-edge-soft': 'rgba(255,255,255,0.08)',
    '--glass-edge-strong': 'rgba(255,255,255,0.24)',
    '--glass-bar': 'rgba(255,255,255,0.12)',
    '--glass-bar-light': 'rgba(255,255,255,0.16)',
    '--glass-icon': 'rgba(255,255,255,0.12)',
    '--glass-dark': 'rgba(29,24,48,0.6)',

    '--text': '#f2f2f7',
    '--text-dim': '#8e8e99',
    '--text-invert': '#1a0d13',

    '--bubble-theirs': '#26262f',
    '--bubble-theirs-text': '#f2f2f7',
    '--bubble-mine': '#ff7aa8',
    '--bubble-mine-text': '#1a0d13',

    '--border': 'rgba(255,255,255,0.08)',
    '--border-soft': 'rgba(255,255,255,0.06)',
    '--accent': '#ff7aa8',
    '--accent-soft': 'rgba(255,122,168,0.35)',
    '--online': '#5ee07a',
    '--danger': '#ff8a8a',

    '--tabbar': 'rgba(255,255,255,0.1)',
    '--tabbar-active': 'rgba(255,255,255,0.18)',
    '--tabbar-active-text': '#f2f2f7',

    '--home-text': '#f2f2f7',
    '--home-text-dim': '#b9b3c9',

    '--player-bg': 'rgba(29,24,48,0.42)',
    '--player-panel': 'rgba(42,36,64,0.66)',
    '--player-text': '#f2f2f7',
    '--player-dim': '#8e8e99',
    '--player-bar': 'rgba(255,255,255,0.14)',
    '--player-bar-fill': '#ff7aa8',
    '--player-send': '#8f7cc0',
  },
  shape: {
    radius: '20px',
    radiusSm: '12px',
    borderWidth: '1px',
    mono: false,
    shadow: '0 6px 16px rgba(0,0,0,0.35)',
  },
}
