import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// 开发模式下自己注册推送 SW：vite-plugin-pwa 的 dev SW 注册要等 HMR websocket
// 握手，手机上经常握不上，SW 永远没注册，Web Push 订阅会无声卡死。
// push-sw.js 不依赖 workbox，开发/构建里都是同一个地址；构建产物 SW（/sw.js）
// 已 importScripts 引入它负责 push，生产模式仍走 vite-plugin-pwa 的注册。
async function registerPushSW() {
  if (!('serviceWorker' in navigator)) return
  try {
    // 清掉之前 vite-plugin-pwa 注册的 dev SW，避免同 scope 冲突
    const reg = await navigator.serviceWorker.getRegistration('/')
    if (reg && !reg.active?.scriptURL.endsWith('/push-sw.js')) {
      await reg.unregister()
    }
    try {
      await navigator.serviceWorker.register('/push-sw.js', { scope: '/' })
    } catch {
      // 刚注销的旧 SW 可能还在卸载，稍等重试一次
      await new Promise((r) => setTimeout(r, 500))
      await navigator.serviceWorker.register('/push-sw.js', { scope: '/' })
    }
  } catch {
    // 注册失败时设置页的推送开关会给出具体报错
  }
}

if (import.meta.env.DEV) registerPushSW()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
