import type { ReactNode } from 'react'

interface Props {
  title: string
  icon?: ReactNode
  /** 标题栏右侧的额外内容 */
  extra?: ReactNode
  onCollapse?: () => void
  onClose?: () => void
  /** 自定义关闭按钮图标（如还原方块） */
  closeIcon?: ReactNode
  /** 深色窗口（如正在播放） */
  dark?: boolean
  /** 可折叠：标题栏显示收起按钮，由外部控制 open */
  collapsible?: boolean
  open?: boolean
  onToggle?: () => void
  children: ReactNode
  className?: string
}

/** NOCT OS 的窗口式面板：深紫标题栏 + 方角 + 细边框 */
export function Window({
  title,
  icon,
  extra,
  onCollapse,
  onClose,
  closeIcon,
  dark = false,
  collapsible = false,
  open = true,
  onToggle,
  children,
  className = '',
}: Props) {
  return (
    <section className={`window ${dark ? 'window-dark' : ''} ${className}`}>
      <header className="window-bar">
        <span className="window-icon">{icon}</span>
        <span className="window-title">{title}</span>
        <span className="window-extra">{extra}</span>
        <span className="window-btns">
          {(collapsible || onCollapse) && (
            <button
              className="window-btn"
              onClick={onToggle ?? onCollapse}
              aria-label={open ? '收起' : '展开'}
            >
              <svg width="10" height="10" viewBox="0 0 10 10">
                <rect x="1" y="4.4" width="8" height="1.4" fill="currentColor" />
              </svg>
            </button>
          )}
          {onClose && (
            <button className="window-btn" onClick={onClose} aria-label="关闭">
              {closeIcon ?? (
                <svg width="10" height="10" viewBox="0 0 10 10">
                  <path
                    d="M1.6 1.6 8.4 8.4M8.4 1.6 1.6 8.4"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    fill="none"
                  />
                </svg>
              )}
            </button>
          )}
        </span>
      </header>
      {open && <div className="window-body">{children}</div>}
    </section>
  )
}
