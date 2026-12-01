import { currentConfig } from './settings.ts'
import type { ApiFormat } from './config.ts'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/**
 * now = 有人在屏幕前等回复；later = 后台自己找时间做。
 * 默认 later：没显式声明的调用一律排队，宁可漏标也不能让后台任务挤掉聊天。
 */
export type LlmPriority = 'now' | 'later'

export interface CompletionOptions {
  model?: string
  temperature?: number
  messages: ChatMessage[]
  signal?: AbortSignal
  /** 覆盖服务端默认配置（仅连接测试使用） */
  baseUrl?: string
  apiKey?: string
  apiFormat?: ApiFormat
  priority?: LlmPriority
  /**
   * 同钥匙的任务只留最新一个：还在排队就被后来的顶掉，旧的作废。
   * 只用在「重跑一次就能覆盖上一次」的活儿上（记忆抽取）。
   */
  coalesceKey?: string
  /** 单次尝试的超时（毫秒），默认 now 45s / later 90s；传 0 关掉 */
  timeoutMs?: number
  /** 调试日志里显示的名字（「聊天回复」「记忆抽取」…）；不传就是「未命名请求」 */
  label?: string
  /** 测试注入用 */
  fetchImpl?: typeof fetch
}

/** 一次生成的结果：正文 + 模型自带的思考过程（有才给，没有就是 undefined） */
export interface LlmResult {
  content: string
  thinking?: string
}

export class LlmError extends Error {
  status: number
  /** 上游 Retry-After 换算的毫秒数，网关重试时优先听它的 */
  retryAfterMs: number | null
  /** 上游原始状态码（status 可能被映射过，重试判断用这个） */
  upstreamStatus: number | null = null
  constructor(message: string, status = 502, retryAfterMs: number | null = null) {
    super(message)
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

/** 排队时被取消：调用方中止，或被同钥匙的新任务顶掉 */
export class LlmCancelledError extends Error {}

interface Task {
  id: number
  priority: LlmPriority
  /** 一次真正的 HTTP 尝试，重试由网关重新排期后再调 */
  work: () => Promise<LlmResult>
  retriesLeft: number
  attempt: number
  /** 最早可以发起下一次尝试的时间（退避靠它，不靠 sleep） */
  notBefore: number
  queuedAt: number
  coalesceKey?: string
  settled: boolean
  resolve: (value: LlmResult) => void
  reject: (err: unknown) => void
  detach: () => void
  /** 闸门自己取消的（页面关了 / 超时），不是调用方主动取消 */
  gateCancelled?: boolean
  /** 调试日志用：谁发起的这次请求 */
  label?: string
  /** 调试日志用：最近一次失败的原因（重试成功也留着，能看出「试过几次」） */
  lastError?: string
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529])

/** 浏览器里才有 document，服务端跑测试时是 undefined；只声明用到的部分，免得依赖 DOM 类型库 */
interface HideWatcher {
  visibilityState: string
  addEventListener(type: 'visibilitychange', fn: () => void): void
  removeEventListener(type: 'visibilitychange', fn: () => void): void
}

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v >= 0 ? v : fallback
}

const GATEWAY = {
  /** 两次请求发起之间的最小间隔，别把上游瞬间打爆 */
  minIntervalMs: num('LLM_MIN_INTERVAL_MS', 1500),
  /** 前台在等，两次快速重试封顶：再多就是让人干等 */
  nowRetries: num('LLM_NOW_RETRIES', 2),
  laterRetries: num('LLM_LATER_RETRIES', 3),
  nowTimeoutMs: num('LLM_NOW_TIMEOUT_MS', 45_000),
  laterTimeoutMs: num('LLM_LATER_TIMEOUT_MS', 90_000),
  baseDelayMs: num('LLM_RETRY_BASE_MS', 1500),
  laterBaseDelayMs: num('LLM_LATER_RETRY_BASE_MS', 5000),
  maxDelayMs: num('LLM_RETRY_MAX_MS', 90_000),
  /** 排队等太久就放弃，别让一堆过期任务堵着通道 */
  maxQueueWaitMs: num('LLM_MAX_QUEUE_WAIT_MS', 600_000),
  maxLaterQueue: num('LLM_MAX_LATER_QUEUE', 20),
}

const queue: Task[] = []
const coalesced = new Map<string, Task>()
let running: Task | null = null
let lastStartAt = 0
let seq = 0
let pumpTimer: ReturnType<typeof setTimeout> | null = null
let pumpTimerAt = 0
const stats = { started: 0, retried: 0, dropped: 0 }

/** 闸门现在在忙什么，给前端显示「她正在想事情」用 */
export function llmQueueStats() {
  return {
    running: running ? { priority: running.priority, attempt: running.attempt } : null,
    nowWaiting: queue.filter((t) => t.priority === 'now').length,
    laterWaiting: queue.filter((t) => t.priority === 'later').length,
    started: stats.started,
    retried: stats.retried,
    dropped: stats.dropped,
  }
}

// ------------------------------------------------------------------ 调试日志

/**
 * 闸门最近在干什么。只给设置页的调试日志看，不进 prompt、不落盘。
 *
 * 刻意只留「谁、什么时候、成没成、为什么」：请求正文里有她的人设和你的聊天记录，
 * 调试日志是拿来判断「为什么这条没发出去」的，不是拿来偷看内容的。
 */
export interface LlmDebugEntry {
  id: number
  label: string
  priority: LlmPriority
  /** queued 排队中 / running 在飞 / ok 成功 / failed 失败 / dropped 被丢弃 */
  state: 'queued' | 'running' | 'ok' | 'failed' | 'dropped'
  attempt: number
  queuedAt: number
  startedAt?: number
  endedAt?: number
  /** 排队了多久才轮到（毫秒） */
  waitedMs?: number
  /** 从发起到结束（毫秒） */
  tookMs?: number
  error?: string
  /** 重试成功时也留着上一次的失败原因 */
  lastError?: string
}

const DEBUG_LIMIT = 40
const debugLog: LlmDebugEntry[] = []

function debugEntry(task: Task): LlmDebugEntry {
  let entry = debugLog.find((e) => e.id === task.id)
  if (!entry) {
    entry = {
      id: task.id,
      label: task.label ?? '未命名请求',
      priority: task.priority,
      state: 'queued',
      attempt: 0,
      queuedAt: task.queuedAt,
    }
    debugLog.push(entry)
    if (debugLog.length > DEBUG_LIMIT) debugLog.splice(0, debugLog.length - DEBUG_LIMIT)
  }
  return entry
}

/** 最近 N 次请求，新的在前 */
export function llmDebugLog(limit = DEBUG_LIMIT): LlmDebugEntry[] {
  return debugLog.slice(-limit).reverse().map((e) => ({ ...e }))
}

/** 测试注入用：临时改网关旋钮，返回还原函数 */
export function setGatewayForTest(patch: Partial<typeof GATEWAY>): () => void {
  const before = { ...GATEWAY }
  Object.assign(GATEWAY, patch)
  return () => Object.assign(GATEWAY, before)
}

/** 只认秒数的 Retry-After；没有或非法返回 null，交给指数退避 */
export function parseRetryAfterMs(res: {
  headers: { get(name: string): string | null }
}): number | null {
  const raw = res.headers.get('retry-after')
  if (!raw) return null
  const secs = Number(raw)
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, GATEWAY.maxDelayMs)
  const date = Date.parse(raw)
  if (!Number.isNaN(date)) return Math.min(Math.max(date - Date.now(), 0), GATEWAY.maxDelayMs)
  return null
}

/** 指数退避 + 抖动，压在上限内 */
function backoffMs(priority: LlmPriority, attempt: number): number {
  const base = priority === 'now' ? GATEWAY.baseDelayMs : GATEWAY.laterBaseDelayMs
  const capped = Math.min(base * 2 ** Math.max(0, attempt - 1), GATEWAY.maxDelayMs)
  return Math.round(capped * (0.75 + Math.random() * 0.5))
}

function classifyError(err: unknown): { retryable: boolean; status: number; message: string } {
  // 页面切走时闸门自己掐的：不是上游的错，重试也没意义
  if (err instanceof LlmCancelledError) return { retryable: false, status: 499, message: err.message }
  if (err instanceof LlmError) {
    // 401/403 会被映射成 502 给前端，但重试判断要看上游原始状态码，
    // 否则鉴权失败会被当成「网关错误」白白重试三轮
    const code = err.upstreamStatus ?? err.status
    return { retryable: RETRYABLE_STATUS.has(code), status: err.status, message: err.message }
  }
  const name = (err as { name?: string } | null)?.name
  // 调用方主动取消：别重试
  if (name === 'AbortError') return { retryable: false, status: 499, message: '请求已取消' }
  const message = err instanceof Error ? err.message : String(err)
  // fetch 抛的 TypeError 之类基本都是连不上 / 超时，值得再试
  return { retryable: true, status: 502, message }
}

function settle(task: Task, p: Promise<LlmResult>) {
  if (task.settled) return
  task.settled = true
  task.detach()
  if (task.coalesceKey && coalesced.get(task.coalesceKey) === task) coalesced.delete(task.coalesceKey)
  p.then(task.resolve, task.reject)
}

function remove(task: Task) {
  const i = queue.indexOf(task)
  if (i !== -1) queue.splice(i, 1)
}

function drop(task: Task, why: string) {
  if (task.settled) return
  stats.dropped += 1
  remove(task)
  const entry = debugEntry(task)
  entry.state = 'dropped'
  entry.endedAt = Date.now()
  entry.error = why
  console.warn(`[llm] 丢弃一次${task.priority === 'now' ? '前台' : '后台'}请求：${why}`)
  settle(task, Promise.reject(new LlmCancelledError(why)))
  pump()
}

function schedulePump(at: number) {
  const delay = Math.max(0, at - Date.now())
  if (pumpTimer) {
    // 已有更早的唤醒计划，不用改
    if (at >= pumpTimerAt) return
    clearTimeout(pumpTimer)
  }
  pumpTimerAt = at
  pumpTimer = setTimeout(() => {
    pumpTimer = null
    pump()
  }, delay)
}

/** 挑下一个能跑的：前台永远优先；有前台在等时后台一律不动 */
function pick(now: number): { task?: Task; readyAt: number } {
  let readyAt = Infinity
  const scan = (pred: (t: Task) => boolean): Task | undefined => {
    for (const t of queue) {
      if (!pred(t)) continue
      const at = Math.max(t.notBefore, lastStartAt + GATEWAY.minIntervalMs)
      if (at <= now) return t
      if (at < readyAt) readyAt = at
    }
    return undefined
  }
  const task = scan((t) => t.priority === 'now') ?? scan((t) => t.priority === 'later')
  return { task, readyAt }
}

function pump() {
  if (running) return
  const now = Date.now()
  const { task, readyAt } = pick(now)
  if (!task) {
    if (Number.isFinite(readyAt)) schedulePump(readyAt)
    return
  }
  if (now - task.queuedAt > GATEWAY.maxQueueWaitMs) {
    drop(task, '排队太久')
    return
  }
  remove(task)
  start(task)
}

function start(task: Task) {
  running = task
  lastStartAt = Date.now()
  stats.started += 1
  task.attempt += 1
  const entry = debugEntry(task)
  entry.state = 'running'
  entry.attempt = task.attempt
  entry.startedAt = lastStartAt
  entry.waitedMs = lastStartAt - task.queuedAt
  task.work().then(
    (result) => {
      running = null
      entry.state = 'ok'
      entry.endedAt = Date.now()
      entry.tookMs = entry.endedAt - lastStartAt
      settle(task, Promise.resolve(result))
      pump()
    },
    (err: unknown) => {
      const info = classifyError(err)
      if (!info.retryable || task.retriesLeft <= 0 || task.settled) {
        running = null
        if (!task.settled) {
          const suffix = task.attempt > 1 ? `（试过 ${task.attempt} 次）` : ''
          entry.state = 'failed'
          entry.endedAt = Date.now()
          entry.tookMs = entry.endedAt - lastStartAt
          entry.error = info.message
          settle(task, Promise.reject(new LlmError(`${info.message}${suffix}`, info.status)))
        }
        pump()
        return
      }
      // 退避期间把闸门让出来：429 要等 60 秒的话，不该把后面全堵死
      task.retriesLeft -= 1
      stats.retried += 1
      entry.lastError = info.message
      entry.state = 'queued'
      const ra = err instanceof LlmError ? err.retryAfterMs : null
      task.notBefore = Date.now() + (ra ?? backoffMs(task.priority, task.attempt))
      running = null
      queue.unshift(task)
      pump()
    },
  )
}

/** 一次真正的 HTTP 尝试；超时由网关负责，重试排期在 start 里 */
async function attemptOnce(options: CompletionOptions, fetchImpl: typeof fetch): Promise<LlmResult> {
  const config = currentConfig()
  const baseUrl = (options.baseUrl ?? config.baseUrl).replace(/\/+$/, '')
  const apiKey = options.apiKey ?? config.apiKey
  const timeoutMs =
    options.timeoutMs ?? (options.priority === 'now' ? GATEWAY.nowTimeoutMs : GATEWAY.laterTimeoutMs)

  const ctrl = new AbortController()
  let timedOut = false
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true
          ctrl.abort(new Error(`上游 ${timeoutMs}ms 没响应`))
        }, timeoutMs)
      : null
  const onAbort = () => ctrl.abort(options.signal?.reason)
  options.signal?.addEventListener('abort', onAbort, { once: true })

  // 页面被切走 / 关掉时，后台任务不该继续占着闸门和上游额度。
  // 只对后台任务生效：前台请求是用户正盯着的那条，切走再切回来还得有结果。
  const doc = (globalThis as { document?: HideWatcher }).document
  const onHide = () => {
    if (doc?.visibilityState === 'visible') return
    ctrl.abort(new LlmCancelledError('页面已隐藏'))
  }
  const watchHide = !!doc && options.priority !== 'now'
  if (watchHide) doc.addEventListener('visibilitychange', onHide)

  const apiFormat = options.apiFormat ?? config.apiFormat
  const model = options.model || config.model
  const temperature = options.temperature ?? 0.9
  const request =
    apiFormat === 'anthropic'
      ? anthropicRequest(baseUrl, apiKey, model, temperature, options.messages)
      : openaiRequest(baseUrl, apiKey, model, temperature, options.messages)

  let res: Response
  try {
    res = await fetchImpl(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: ctrl.signal,
    })
  } catch (err) {
    if (timedOut) throw new LlmError(`上游 ${timeoutMs}ms 没响应`, 504)
    if ((err as { name?: string })?.name === 'AbortError') throw err
    throw new LlmError(`连不上上游：${err instanceof Error ? err.message : String(err)}`, 502)
  } finally {
    if (timer) clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
    if (watchHide) doc.removeEventListener('visibilitychange', onHide)
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    const err = new LlmError(
      `上游返回 ${res.status}${text ? `: ${text.slice(0, 300)}` : ''}`,
      res.status === 401 || res.status === 403 ? 502 : res.status,
      parseRetryAfterMs(res),
    )
    err.upstreamStatus = res.status
    throw err
  }

  const data = (await res.json()) as unknown
  const result = apiFormat === 'anthropic' ? readAnthropicText(data) : readOpenAiText(data)
  const content = result.content.trim()
  if (!content) throw new LlmError('模型返回为空')
  const thinking = result.thinking?.trim()
  return thinking ? { content, thinking } : { content }
}

function openaiRequest(
  baseUrl: string,
  apiKey: string,
  model: string,
  temperature: number,
  messages: ChatMessage[],
) {
  return {
    url: `${baseUrl}/chat/completions`,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: { model, temperature, messages },
  }
}

/** Anthropic 的 system 是顶层字段，messages 里只放 user / assistant */
function anthropicRequest(
  baseUrl: string,
  apiKey: string,
  model: string,
  temperature: number,
  messages: ChatMessage[],
) {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
  const turns = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role, content: m.content }))
  return {
    url: `${baseUrl}/messages`,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: {
      model,
      // Anthropic 必填；不开放给调用方，给个够长的默认值
      max_tokens: 4096,
      temperature,
      ...(system ? { system } : {}),
      messages: turns,
    },
  }
}

/**
 * OpenAI 兼容格式。DeepSeek 的推理模型把思考过程放在 message.reasoning_content，
 * 正文仍在 content —— 两者分开取，思考过程永远不会混进正文。
 */
function readOpenAiText(data: unknown): LlmResult {
  const d = data as {
    choices?: { message?: { content?: string; reasoning_content?: string } }[]
  }
  const message = d.choices?.[0]?.message
  const content = message?.content ?? ''
  const thinking = typeof message?.reasoning_content === 'string' ? message.reasoning_content : ''
  return thinking ? { content, thinking } : { content }
}

/** Anthropic 格式：正文是 text 块，扩展思考是 thinking 块 */
function readAnthropicText(data: unknown): LlmResult {
  const d = data as { content?: { type?: string; text?: string; thinking?: string }[] }
  const blocks = d.content ?? []
  const content = blocks
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
  const thinking = blocks
    .filter((b) => b.type === 'thinking' && typeof b.thinking === 'string')
    .map((b) => b.thinking)
    .join('\n\n')
  return thinking ? { content, thinking } : { content }
}

/**
 * 调用上游对话接口，返回纯文本。默认 OpenAI 兼容的 /chat/completions
 * （DeepSeek 等兼容站同样适用）；apiFormat = 'anthropic' 时走 /messages。
 * 所有调用都从这道闸门过：同一时刻最多一个请求在飞，前台插队、后台让路，
 * 429 / 5xx / 网络抖动在这里做短重试，耗尽后再抛给调用方按自己的节奏兜底。
 */
export function complete(options: CompletionOptions): Promise<LlmResult> {
  const priority: LlmPriority = options.priority ?? 'later'
  const fetchImpl = options.fetchImpl ?? fetch

  // 没配 key 直接报错，别占着闸门
  const cfg = currentConfig()
  if (!(options.apiKey ?? cfg.apiKey)) {
    return Promise.reject(new LlmError('服务端未配置 API key（设置页或 .env）', 500))
  }
  if (options.signal?.aborted) {
    return Promise.reject(new LlmCancelledError('已取消'))
  }

  return new Promise<LlmResult>((resolve, reject) => {
    // 合并：同钥匙的活儿还在排队，就让新的顶掉旧的，并把退避节奏带过来，
    // 免得高频触发把闸门冲成筛子
    let carriedDelay = 0
    if (options.coalesceKey) {
      const prev = coalesced.get(options.coalesceKey)
      if (prev && !prev.settled && running !== prev) {
        carriedDelay = Math.max(0, prev.notBefore - Date.now())
        drop(prev, '被更新的任务顶掉')
      }
    }

    const task: Task = {
      id: ++seq,
      priority,
      work: () => attemptOnce(options, fetchImpl),
      retriesLeft: priority === 'now' ? GATEWAY.nowRetries : GATEWAY.laterRetries,
      attempt: 0,
      notBefore: Date.now() + carriedDelay,
      queuedAt: Date.now(),
      coalesceKey: options.coalesceKey,
      label: options.label,
      settled: false,
      resolve,
      reject,
      detach: () => options.signal?.removeEventListener('abort', onAbort),
    }

    const onAbort = () => drop(task, '调用方取消')
    options.signal?.addEventListener('abort', onAbort, { once: true })

    if (priority === 'later' && queue.filter((t) => t.priority === 'later').length >= GATEWAY.maxLaterQueue) {
      drop(task, '后台队列已满')
      return
    }
    if (options.coalesceKey) coalesced.set(options.coalesceKey, task)
    queue.push(task)
    pump()
  })
}

/** 连接测试：走同一道闸门，但按前台待遇，15 秒超时；失败照旧抛错 */
export function testConnection(input: {
  baseUrl: string
  apiKey: string
  model: string
  apiFormat?: ApiFormat
}): Promise<string> {
  if (!input.apiKey) return Promise.reject(new LlmError('还没有填写 API key', 400))
  return complete({
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    model: input.model,
    apiFormat: input.apiFormat,
    priority: 'now',
    timeoutMs: 15_000,
    temperature: 0,
    label: '连接测试',
    messages: [{ role: 'user', content: '回复"连接成功"四个字' }],
  }).then((result) => result.content)
}
