import { useEffect, useRef } from 'react'
import { getConfig } from './api'

/**
 * 兜底轮询间隔（毫秒）。0 = 不轮询。
 *
 * 正常刷新全靠 SSE（见 events.ts），这里只是保险丝：连接断了、事件漏了的时候
 * 还能自己补上。默认一小时一次，服务端可用 FALLBACK_POLL_MS 改，设 0 就关闭这路兜底。
 */
const DEFAULT_FALLBACK_POLL_MS = 60 * 60 * 1000

let cached: number | null = null
let pending: Promise<number> | null = null

/** 问一次服务端配置，之后都走缓存（配置只在启动时读，改完要重启） */
export function fallbackPollMs(): Promise<number> {
  if (cached !== null) return Promise.resolve(cached)
  if (!pending) {
    pending = getConfig()
      .then((c) => {
        const n = c.fallbackPollMs
        cached = typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : DEFAULT_FALLBACK_POLL_MS
        return cached
      })
      .catch(() => {
        // 后端没起来：先按默认值，下次再问
        pending = null
        return DEFAULT_FALLBACK_POLL_MS
      })
  }
  return pending
}

/**
 * 挂一个兜底轮询。intervalMs <= 0 表示不挂（用户把轮询关了）。
 * 回调用 ref 兜住，所以传内联箭头函数也不会每次渲染都重置定时器。
 */
export function useFallbackPoll(fn: () => void, intervalMs: number | null | undefined) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    if (!intervalMs || intervalMs <= 0) return
    const timer = setInterval(() => ref.current(), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
}
