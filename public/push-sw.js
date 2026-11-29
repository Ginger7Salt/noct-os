/* eslint-env serviceworker */
// 开发模式下由 src/main.tsx 直接注册；生产模式由 vite.config.ts 的
// workbox.importScripts 引入到生成的 SW 里。
// 负责把服务端 Web Push 变成通知栏消息。
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { body: event.data ? event.data.text() : '' }
  }
  const title = data.title || '心动小手机'
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, {
        body: data.body || '',
        tag: data.tag || 'pulse',
        icon: '/pwa-192.png',
        badge: '/pwa-192.png',
        data: { url: data.url || '/' },
      })
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const client = clients.find((candidate) => candidate.focused)
        || clients.find((candidate) => candidate.visibilityState === 'visible')
      client?.postMessage({ type: 'push-received' })
    })(),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/'
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((list) => {
        for (const client of list) {
          if ('focus' in client) {
            client.postMessage({ type: 'notification-click', url })
            return client.focus()
          }
        }
        return self.clients.openWindow(url)
      }),
  )
})
