import type { Theme } from './types'

/** 心动小手机 · NOCT OS：烟紫夜色、雾面壁纸与浅灰紫窗口 */
export const noctOs: Theme = {
  id: 'noct-os',
  name: '心动小手机',
  vars: {
    '--bg': '#5a5466',
    '--bg-deep': '#484351',
    '--screen-bg': '#5a5466',
    /* 取色自壁纸实际边缘（顶 #524c5a / 底 #665d72），万一图片未覆盖到也能无缝衔接 */
    '--wallpaper':
      'linear-gradient(180deg, #524c5a 0%, #625b6c 54%, #665d72 100%)',
    /* 壁纸图片底边的实际取色：iOS「画布」只认纯色，安全区兜底要用它 */
    '--wallpaper-bottom': '#4d4655',

    /* 毛玻璃：壁纸是全局背景，所有面板都是半透明浮在它之上 */
    '--glass': 'rgba(214,209,221,0.58)',
    '--glass-blur': '22px',
    /* 玻璃边缘：只用来"勾一下轮廓"，不能亮成一条白线。
       soft = 内部分隔线/小控件，edge = 卡片窗口，strong = 聚焦/选中 */
    '--glass-edge': 'rgba(255,255,255,0.16)',
    '--glass-edge-soft': 'rgba(255,255,255,0.1)',
    '--glass-edge-strong': 'rgba(255,255,255,0.3)',

    '--panel': 'rgba(240,236,247,0.60)',
    '--panel-alt': 'rgba(255,255,255,0.28)',
    '--panel-sunken': 'rgba(110,98,132,0.30)',
    /* 桌面小组件：比应用内面板更透，让壁纸透出来 */
    '--panel-widget': 'rgba(58,51,74,0.54)',
    '--glass-bar': 'rgba(106,98,116,0.4)',
    '--glass-bar-light': 'rgba(255,255,255,0.34)',
    '--glass-icon': 'rgba(255,255,255,0.16)',
    '--glass-dark': 'rgba(78,72,91,0.38)',
    '--titlebar': 'rgba(106,98,116,0.62)',
    '--titlebar-text': '#f2eef3',

    '--text': '#2a2534',
    '--text-dim': '#423b4d',
    '--text-invert': '#f2eef3',

    '--bubble-theirs': 'rgba(246,243,251,0.80)',
    '--bubble-theirs-text': '#393344',
    '--bubble-mine': 'rgba(200,188,222,0.74)',
    '--bubble-mine-text': '#393344',

    '--border': '#4b4554',
    '--border-soft': 'rgba(66,59,75,0.34)',
    '--accent': '#6a6274',
    '--accent-soft': '#b8afc2',
    '--online': '#7bc47f',
    '--danger': '#8b8195',

    '--tabbar': 'rgba(214,208,221,0.72)',
    '--tabbar-active': 'rgba(112,101,127,0.24)',
    '--tabbar-active-text': '#494253',

    '--home-text': '#f2eef3',
    '--home-text-dim': '#e8e2ee',

    '--player-bg': 'rgba(117,109,127,0.42)',
    '--player-panel': 'rgba(255,255,255,0.17)',
    '--player-text': '#f2eef3',
    '--player-dim': '#d4cddc',
    '--player-bar': 'rgba(228,223,235,0.44)',
    '--player-bar-fill': '#ddd6e4',
    '--player-send': '#8478a0',

    /* ===== 玻璃层（配合 src/glass.css）：面板越透，靠边缘高光和阴影托出层次 ===== */
    '--g-blur': '30px',
    '--g-blur-widget': '18px',
    '--g-sat': '1.65',
    '--g-hi': 'rgba(255,250,255,0.3)',
    '--g-lo': 'rgba(255,255,255,0.05)',
    '--g-rim': 'rgba(255,255,255,0.15)',
    '--g-rim-strong': 'rgba(255,255,255,0.26)',
    '--g-focus': 'rgba(255,255,255,0.42)',
    '--g-drop': '0 10px 28px rgba(28,22,40,0.30)',
    '--g-smoke': 'rgba(58,51,74,0.46)',
    '--g-smoke-deep': 'rgba(48,42,62,0.55)',
    '--g-pane': 'rgba(232,227,243,0.44)',
    '--g-pane-night': 'rgba(52,46,68,0.36)',
    '--g-ink': '#2c2736',
  },
  shape: {
    radius: '16px',
    radiusSm: '10px',
    borderWidth: '1px',
    mono: false,
    shadow: 'none',
  },
}
