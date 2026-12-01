import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { config, readApiFormat, type ApiFormat } from './config.ts'
import { writePrivate } from './persist.ts'

/**
 * 运行时接口配置：优先读 data/settings.json（设置页保存的），
 * 没有的字段回落到 .env / 环境变量。key 永远只留在服务端。
 */
export interface RuntimeConfig {
  baseUrl: string
  apiKey: string
  model: string
  /** 接口协议：openai 兼容（含 DeepSeek）/ anthropic */
  apiFormat: ApiFormat
}

const FILE = resolve(process.cwd(), 'data', 'settings.json')

let cached: RuntimeConfig | null = null

function read(): Partial<RuntimeConfig> {
  try {
    if (!existsSync(FILE)) return {}
    return JSON.parse(readFileSync(FILE, 'utf8')) as Partial<RuntimeConfig>
  } catch {
    return {}
  }
}

export function currentConfig(): RuntimeConfig {
  if (!cached) {
    const saved = read()
    cached = {
      baseUrl: saved.baseUrl || config.baseUrl,
      apiKey: saved.apiKey || config.apiKey,
      model: saved.model || config.defaultModel,
      apiFormat: saved.apiFormat ? readApiFormat(saved.apiFormat) : config.apiFormat,
    }
  }
  return cached
}


/**
 * 只更新传入的字段；apiKey 传空字符串或省略表示保持不变。
 * 注意：不能写成 `patch.apiKey?.trim() || cur.apiKey`——当 .env 不存在时
 * cur.apiKey 本身可能为空，那样「留空保存」会把已存的 key 覆盖成空。
 */
export function saveRuntime(patch: Partial<RuntimeConfig>): RuntimeConfig {
  const cur = currentConfig()
  const next: RuntimeConfig = {
    baseUrl: patch.baseUrl?.trim() || cur.baseUrl,
    apiKey: patch.apiKey?.trim() || cur.apiKey,
    model: patch.model?.trim() || cur.model,
    apiFormat: patch.apiFormat ? readApiFormat(patch.apiFormat) : cur.apiFormat,
  }
  // 兜底：patch 里显式给了空 key 时，保留磁盘上已有的 key（cached 可能已被清空）
  if (!patch.apiKey?.trim()) {
    const saved = read()
    if (saved.apiKey) next.apiKey = saved.apiKey
  }
  writePrivate(FILE, JSON.stringify(next, null, 2))
  cached = next
  return next
}

/** 对外展示用的脱敏结果，绝不返回完整 key */
export function publicConfig() {
  const c = currentConfig()
  const key = c.apiKey
  const masked = key
    ? `${key.slice(0, 3)}…${key.slice(-4)}（${key.length} 位）`
    : ''
  return {
    baseUrl: c.baseUrl,
    model: c.model,
    apiFormat: c.apiFormat,
    hasKey: Boolean(key),
    apiKeyMasked: masked,
    /** 前端兜底轮询间隔（毫秒），0 = 不轮询，只靠 SSE */
    fallbackPollMs: config.fallbackPollMs,
  }
}
