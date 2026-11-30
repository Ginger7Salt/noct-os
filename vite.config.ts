import { readFileSync, existsSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const manifest = {
  name: 'noctOS',
  short_name: 'noctOS',
  description: 'noctOS · 本地优先的人机恋 PWA',
  theme_color: '#524c5a',
  background_color: '#232035',
  display: 'standalone' as const,
  orientation: 'portrait' as const,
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
}

function devManifestPlugin(): Plugin {
  return {
    name: 'noct-dev-manifest',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/manifest.webmanifest', (_req, res) => {
        res.setHeader('Content-Type', 'application/manifest+json')
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify(manifest))
      })
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        if (html.includes('rel="manifest"')) return html
        return html.replace(
          '</head>',
          '<link rel="manifest" href="/manifest.webmanifest"></head>',
        )
      },
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode, command }) => {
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
        includeAssets: [
          'favicon-16.png',
          'favicon-32.png',
          'favicon-48.png',
          'apple-touch-icon.png',
        ],
        manifest,
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
          navigateFallbackDenylist: [/^\/api\//],
          // Web Push 的 push / notificationclick 监听（见 public/push-sw.js）
          importScripts: ['/push-sw.js'],
        },
        devOptions: { enabled: false },
      }),
      ...(command === 'serve' ? [devManifestPlugin()] : []),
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
