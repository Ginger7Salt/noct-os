import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

interface Props {
  onClose: () => void
  children: ReactNode
}

/** 只有从左边缘这么宽的区域起手，横滑才算「返回」，不会抢走正文里的横向滚动 */
const EDGE_ZONE = 28
/** 横向位移要压过纵向这么多，才认定是横滑而不是上下滚动 */
const MIN_RATIO = 1.2
/** 先走这么远再确认手势，手指稍微斜一点也不打断 */
const COMMIT = 12
/** 划出这个距离（或屏宽的三分之一）就关闭 */
const CLOSE_DISTANCE = 72

/**
 * 应用外壳：关闭方式是点左上角返回箭头（各 App 顶栏自带），或者从左往右划。
 * 下拉关闭去掉了 —— 滚消息、滚列表时太容易误触。
 */
export function AppShell({ onClose, children }: Props) {
  const shellRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)

  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const el = shellRef.current
    if (!el) return

    let startX = 0
    let startY = 0
    let candidate = false // 起手在左边缘，还不确定是不是横滑
    let dragging = false // 已确认横滑，这次手势归我们
    let offset = 0

    // 直接改样式，避免每次 touchmove 都重渲染整棵应用树
    const paint = (x: number) => {
      offset = x
      el.style.transform = x > 0 ? `translate3d(${x}px, 0, 0)` : ''
      el.style.opacity = x > 0 ? String(Math.max(0.6, 1 - x / 700)) : ''
    }

    // 起手点落在能横向滚的元素上（比如邮箱的文件夹标签），就把横滑留给它
    const inHorizontalScroller = (target: EventTarget | null) => {
      for (let node = target as HTMLElement | null; node && node !== el; node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth + 1) {
          const ox = getComputedStyle(node).overflowX
          if (ox === 'auto' || ox === 'scroll') return true
        }
      }
      return false
    }

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        candidate = false
        return
      }
      const t = e.touches[0]
      startX = t.clientX
      startY = t.clientY
      // 相对外壳算，桌面预览里手机壳是居中的，屏幕左边缘不算
      candidate = t.clientX - el.getBoundingClientRect().left <= EDGE_ZONE && !inHorizontalScroller(e.target)
      dragging = false
      el.style.transition = 'none'
    }

    const onMove = (e: TouchEvent) => {
      if (!candidate) return
      const t = e.touches[0]
      const dx = t.clientX - startX
      const dy = t.clientY - startY
      if (!dragging) {
        // 明显在竖着滚 → 放手，别抢滚动
        if (dy > COMMIT && dy > dx * MIN_RATIO) {
          candidate = false
          return
        }
        if (dx < COMMIT || dx < Math.abs(dy) * MIN_RATIO) return
        dragging = true
      }
      // 单指横滑期间接管，防止浏览器自己的横向手势或横向滚动条插进来
      if (e.cancelable) e.preventDefault()
      paint(Math.max(0, dx))
    }

    const onEnd = (e: TouchEvent) => {
      if (!candidate && !dragging) return
      if (e.type === 'touchend' && e.touches.length > 0) return
      const width = el.clientWidth || window.innerWidth
      const shouldClose = dragging && offset > Math.min(CLOSE_DISTANCE, width * 0.32)
      candidate = false
      dragging = false

      el.style.transition = 'transform 0.2s ease-out, opacity 0.2s ease-out'
      if (shouldClose) {
        // 顺着手指方向划出去，动画走完再卸载
        el.style.transform = `translate3d(${width}px, 0, 0)`
        el.style.opacity = '0'
        window.setTimeout(() => closeRef.current(), 160)
      } else {
        paint(0)
      }
    }

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', onEnd)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
    }
  }, [])

  return (
    <div ref={shellRef} className="app-shell">
      <div className="app-content">{children}</div>
    </div>
  )
}
