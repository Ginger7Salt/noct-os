import { readFileSync, existsSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  // mkcert 生成的局域网证书（.certs/），存在则启用 HTTPS，手机可安装 PWA
  const keyFile = '.certs/key.pem'
  const certFile = '.certs/cert.pem'
  const https =
    existsSync(keyFile) && existsSync(certFile)
      ? { key: readFileSync(keyFile), cert: readFileSync(certFile) }
      : undefined

  return {
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon-48.png', 'apple-touch-icon.png'],
        manifest: {
          name: 'noct',
          short_name: 'noct',
          description: 'NOCT OS · 本地优先的人机恋 PWA',
          theme_color: '#524c5a',
          // 窗口若未铺满屏幕（iOS 缓存了旧的全屏设置），iOS 会用这个颜色填充窗口外区域；
          // 取壁纸图片底缘的实际取色，让底部可能出现的空隙和壁纸无缝衔接
          background_color: '#232035',
          display: 'standalone',
          orientation: 'portrait',
          start_url: '/',
          icons: [
            { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
            {
              src: 'pwa-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
          navigateFallbackDenylist: [/^\/api\//],
          // Web Push 的 push / notificationclick 监听（见 public/push-sw.js）
          importScripts: ['/push-sw.js'],
        },
        // 开发模式不注册 vite-plugin-pwa 的 SW：它的注册依赖 HMR websocket 握手，
        // 手机上经常握不上导致 SW 永远没注册。改由 src/main.tsx 直接注册
        // /push-sw.js（见那里的注释），开发期也不需要 workbox 缓存。
        devOptions: {
          enabled: false,
        },
      }),
    ],
    server: {
      // 监听所有网卡，方便手机在同一 Wi-Fi 下通过局域网 IP 访问
      host: true,
      https,
      // 开发期把 /api 转发到独立后端（server/），前端不接触任何 key
      proxy: {
        '/api': {
          target: env.VITE_DEV_API_TARGET || 'http://localhost:8787',
          changeOrigin: true,
        },
      },
    },
  }
})
