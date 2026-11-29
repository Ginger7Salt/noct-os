/**
 * 一套皮肤 = 一组 CSS 变量 + 少量结构参数。
 * 新增皮肤只需要在 themes/ 下加一个文件并在 index.ts 注册。
 */
export interface Theme {
  id: string
  name: string
  /** 复用已有的组件样式族；省略时使用主题自身的 id */
  styleId?: string
  /** 变量名 -> 值，会写到 :root 上 */
  vars: Record<string, string>
  /** 结构参数，影响圆角/边框/阴影等"形状"层面的观感 */
  shape: {
    /** 卡片圆角 */
    radius: string
    /** 小圆角（按钮、输入框） */
    radiusSm: string
    /** 边框宽度 */
    borderWidth: string
    /** 是否使用像素/等宽字体 */
    mono: boolean
    /** 卡片阴影 */
    shadow: string
  }
}
