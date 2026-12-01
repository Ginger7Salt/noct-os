import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

/** 极简 .env 解析，避免为后端引入 dotenv 依赖 */
function loadDotEnv(file: string) {
  if (!existsSync(file)) return
  const text = readFileSync(file, 'utf8')
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    if (!(key in process.env)) process.env[key] = value
  }
}

loadDotEnv(resolve(process.cwd(), '.env'))

export const config = {
  port: Number(process.env.PORT ?? 8787),
  /**
   * 监听地址。默认只绑回环，同一 Wi-Fi 下的别人连不上。
   * 想让手机访问就设 HOST=0.0.0.0（或 LAN=1），此时应用没有任何认证，
   * 等于把「以你的身份聊天、读你的记忆、花你的 key」的权限开放给整个局域网。
   */
  host: readHost(process.env.HOST, process.env.LAN),
  baseUrl: (process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, ''),
  apiKey: process.env.LLM_API_KEY ?? '',
  defaultModel: process.env.LLM_MODEL ?? 'gpt-4o-mini',
  /** 接口协议：openai = /chat/completions（含 DeepSeek 等兼容站）；anthropic = /messages */
  apiFormat: readApiFormat(process.env.LLM_API_FORMAT),
  /** 记忆抽取用的便宜模型；留空则用主模型 */
  extractModel: process.env.EXTRACT_MODEL ?? '',
  /** embedding 模型（HybridRetriever 预留）；留空表示不启用 */
  embedModel: process.env.EMBED_MODEL ?? '',
  /** 允许跨域的前端地址，逗号分隔；* 表示全部 */
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
  /** 拖书进来的目录：把 .epub / .txt 丢这里，书房里点「扫描导入」 */
  bookInbox: resolve(process.cwd(), process.env.BOOK_INBOX ?? 'data/inbox'),
  /**
   * 前端兜底轮询间隔（毫秒）。正常靠 /api/events 的 SSE 推送刷新，
   * 这只是「事件漏了 / 连接一直连不上」时的保险丝。0 = 完全关掉轮询。
   */
  fallbackPollMs: readPollMs(process.env.FALLBACK_POLL_MS, 60 * 60 * 1000),
  /**
   * 生产模式下由后端自己托管 dist/ 里的前端静态文件，一个进程就能跑完整应用。
   * 默认开：npm run build && npm start 直接可用，不用另配 Nginx。
   * 想前后端分开部署（Nginx / CDN 托管前端）就设 SERVE_STATIC=0。
   */
  serveStatic: readFlag(process.env.SERVE_STATIC, true),
  /** 前端构建产物目录，相对后端启动目录 */
  staticDir: resolve(process.cwd(), process.env.STATIC_DIR ?? 'dist'),
}

export type ApiFormat = 'openai' | 'anthropic'

/** 接口协议：只认 anthropic，其余（含空）一律按 openai 兼容处理 */
export function readApiFormat(raw: string | undefined): ApiFormat {
  return raw?.trim().toLowerCase() === 'anthropic' ? 'anthropic' : 'openai'
}

/** 布尔开关：空 → 默认值；0/false/off/no → 关；其余 → 开 */
function readFlag(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback
  return !['0', 'false', 'off', 'no'].includes(raw.trim().toLowerCase())
}

/** 监听地址：HOST 优先；没写 HOST 时 LAN=1 等价于 0.0.0.0；都没有就只绑本机 */
function readHost(host: string | undefined, lan: string | undefined): string {
  const explicit = host?.trim()
  if (explicit) return explicit
  return readFlag(lan, false) ? '0.0.0.0' : '127.0.0.1'
}

/** 兜底轮询间隔：空 → 默认值；0 → 关闭；负数/非数字 → 默认值 */
function readPollMs(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return fallback
  return Math.floor(n)
}

/**
 * 这里看的是「最终生效」的配置，不是环境变量：设置页存过 data/settings.json 就够了，
 * .env 只是兜底。传进来的应该是 currentConfig() 的结果。
 */
export function assertConfigured(runtime?: { apiKey: string }) {
  if (runtime?.apiKey ?? config.apiKey) return
  console.warn(
    [
      '',
      '  ┌──────────────────────────────────────────────────────────────┐',
      '  │  还没有配置 LLM_API_KEY                                      │',
      '  └──────────────────────────────────────────────────────────────┘',
      '',
      '  服务已经起来了，页面能打开，但聊天、主动消息、记忆抽取都会失败。',
      '',
      '  两种填法，任选一种：',
      '',
      '  1) 写进 .env（推荐，重启后还在）',
      '       cp .env.example .env',
      '       然后编辑 .env，填 LLM_BASE_URL 和 LLM_API_KEY',
      '',
      '  2) 在网页里填（不用改文件，存到 data/settings.json）',
      `       打开 http://localhost:${config.port} → 设置 → 填中转站地址和 key`,
      '',
      '  填完刷新页面即可，不用重启服务。',
      '',
    ].join('\n'),
  )
}
