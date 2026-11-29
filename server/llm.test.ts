import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  LlmCancelledError,
  LlmError,
  complete,
  llmQueueStats,
  parseRetryAfterMs,
  setGatewayForTest,
} from './llm.ts'

// 测试不碰真实网络：fetch 一律注入，网关旋钮调小免得等真退避
const FAST = {
  minIntervalMs: 0,
  nowRetries: 0,
  laterRetries: 0,
  nowTimeoutMs: 0,
  laterTimeoutMs: 0,
  baseDelayMs: 5,
  laterBaseDelayMs: 5,
  maxDelayMs: 50,
  maxQueueWaitMs: 60_000,
  maxLaterQueue: 20,
}

function okResponse(text: string): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ choices: [{ message: { content: text } }] }),
    text: async () => text,
  } as unknown as Response
}

function errResponse(status: number, headers: Record<string, string> = {}): Response {
  return {
    ok: false,
    status,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    json: async () => ({}),
    text: async () => `boom ${status}`,
  } as unknown as Response
}

/** 每次调用挂起，直到测试手动放行；记录请求正文里的标记 */
function gateFetch() {
  const calls: string[] = []
  const gates: ((res: Response) => void)[] = []
  const fetchImpl = ((_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
    calls.push(body.messages[body.messages.length - 1]!.content)
    return new Promise<Response>((resolve) => gates.push(resolve))
  }) as unknown as typeof fetch
  return { calls, gates, fetchImpl }
}

const msg = (content: string) => ({ role: 'user' as const, content })
const req = (content: string, extra = {}) => ({
  apiKey: 'test-key',
  baseUrl: 'https://llm.test/v1',
  model: 'test-model',
  messages: [msg(content)],
  ...extra,
})

test('同一时刻最多一个请求在飞', async () => {
  const restore = setGatewayForTest(FAST)
  try {
    const { calls, gates, fetchImpl } = gateFetch()
    let inflight = 0
    let peak = 0
    const counting = (async (url: string | URL | Request, init?: RequestInit) => {
      inflight += 1
      peak = Math.max(peak, inflight)
      const res = await fetchImpl(url, init)
      inflight -= 1
      return res
    }) as unknown as typeof fetch

    const ps = [
      complete(req('a', { fetchImpl: counting })),
      complete(req('b', { fetchImpl: counting })),
      complete(req('c', { fetchImpl: counting })),
    ]
    assert.equal(calls.length, 1, '第二个请求必须排队')
    gates[0]!(okResponse('A'))
    assert.equal(await ps[0], 'A')
    assert.equal(calls.length, 2)
    gates[1]!(okResponse('B'))
    assert.equal(await ps[1], 'B')
    gates[2]!(okResponse('C'))
    assert.equal(await ps[2], 'C')
    assert.equal(peak, 1, '峰值并发必须是 1')
  } finally {
    restore()
  }
})

test('前台插队：now 排在 later 前面', async () => {
  const restore = setGatewayForTest(FAST)
  try {
    const { calls, gates, fetchImpl } = gateFetch()
    const blocker = complete(req('blocker', { priority: 'now', fetchImpl }))
    const bg = complete(req('bg', { priority: 'later', fetchImpl }))
    const fg = complete(req('fg', { priority: 'now', fetchImpl }))

    gates[0]!(okResponse('done'))
    assert.equal(await blocker, 'done')
    assert.deepEqual(calls.slice(1), ['fg'], '后台在飞时排队的后台不能抢在后台前面')

    gates[1]!(okResponse('FG'))
    assert.equal(await fg, 'FG')
    gates[2]!(okResponse('BG'))
    assert.equal(await bg, 'BG')
  } finally {
    restore()
  }
})

test('没标优先级的调用默认走后台', async () => {
  const restore = setGatewayForTest(FAST)
  try {
    const { calls, gates, fetchImpl } = gateFetch()
    const blocker = complete(req('blocker', { priority: 'now', fetchImpl }))
    const plain = complete(req('plain', { fetchImpl }))
    const fg = complete(req('fg', { priority: 'now', fetchImpl }))

    gates[0]!(okResponse('done'))
    await blocker
    assert.deepEqual(calls.slice(1), ['fg'])
    gates[1]!(okResponse('FG'))
    await fg
    gates[2]!(okResponse('PLAIN'))
    assert.equal(await plain, 'PLAIN')
  } finally {
    restore()
  }
})

test('429 自动重试后成功', async () => {
  const restore = setGatewayForTest({ ...FAST, laterRetries: 2 })
  try {
    let n = 0
    const fetchImpl = (async () => {
      n += 1
      return n === 1 ? errResponse(429) : okResponse('补上了')
    }) as unknown as typeof fetch
    const text = await complete(req('重试我', { fetchImpl }))
    assert.equal(text, '补上了')
    assert.equal(n, 2)
    assert.ok(llmQueueStats().retried >= 1)
  } finally {
    restore()
  }
})

test('Retry-After 优先于指数退避', async () => {
  // 退避基数拉到 60s，只有听 Retry-After: 0 才能很快重试
  const restore = setGatewayForTest({ ...FAST, laterRetries: 1, laterBaseDelayMs: 60_000 })
  try {
    let n = 0
    const fetchImpl = (async () => {
      n += 1
      return n === 1 ? errResponse(429, { 'retry-after': '0' }) : okResponse('听劝')
    }) as unknown as typeof fetch
    const started = Date.now()
    const text = await complete(req('听劝', { fetchImpl }))
    assert.equal(text, '听劝')
    assert.ok(Date.now() - started < 5_000, '不该干等 60 秒')
  } finally {
    restore()
  }
})

test('400 / 401 不重试，状态语义不变', async () => {
  const restore = setGatewayForTest({ ...FAST, laterRetries: 3 })
  try {
    let n = 0
    const fetchImpl = (async () => {
      n += 1
      return errResponse(400)
    }) as unknown as typeof fetch
    await assert.rejects(complete(req('坏请求', { fetchImpl })), (err: LlmError) => {
      assert.ok(err instanceof LlmError)
      assert.equal(err.status, 400)
      return true
    })
    assert.equal(n, 1, '400 重试没意义')

    n = 0
    const fetch401 = (async () => {
      n += 1
      return errResponse(401)
    }) as unknown as typeof fetch
    await assert.rejects(complete(req('没权限', { fetchImpl: fetch401 })), (err: LlmError) => {
      assert.equal(err.status, 502, '401 要映射成 502，app.ts 靠这个映射')
      return true
    })
    assert.equal(n, 1)
  } finally {
    restore()
  }
})

test('重试耗尽后抛 LlmError，交给模块自己的兜底', async () => {
  const restore = setGatewayForTest({ ...FAST, laterRetries: 1 })
  try {
    let n = 0
    const fetchImpl = (async () => {
      n += 1
      return errResponse(503)
    }) as unknown as typeof fetch
    await assert.rejects(complete(req('一直挂', { fetchImpl })), (err: LlmError) => {
      assert.ok(err instanceof LlmError)
      assert.equal(err.status, 503)
      assert.match(err.message, /试过 2 次/)
      return true
    })
    assert.equal(n, 2)
  } finally {
    restore()
  }
})

test('同钥匙合并：只留最新，旧的作废', async () => {
  const restore = setGatewayForTest(FAST)
  try {
    const { calls, gates, fetchImpl } = gateFetch()
    const blocker = complete(req('blocker', { priority: 'now', fetchImpl }))
    const old = complete(req('旧抽取', { coalesceKey: 'extract', fetchImpl }))
    const fresh = complete(req('新抽取', { coalesceKey: 'extract', fetchImpl }))

    await assert.rejects(old, (err) => err instanceof LlmCancelledError)
    gates[0]!(okResponse('done'))
    await blocker
    assert.deepEqual(calls, ['blocker', '新抽取'], '旧的不该再发出去')

    gates[1]!(okResponse('OK'))
    assert.equal(await fresh, 'OK')
  } finally {
    restore()
  }
})

test('调用方中止能取消排队中的请求', async () => {
  const restore = setGatewayForTest(FAST)
  try {
    const { calls, gates, fetchImpl } = gateFetch()
    const blocker = complete(req('blocker', { priority: 'now', fetchImpl }))
    const ctrl = new AbortController()
    const queued = complete(req('别等了', { signal: ctrl.signal, fetchImpl }))

    ctrl.abort()
    await assert.rejects(queued, (err) => err instanceof LlmCancelledError)
    gates[0]!(okResponse('done'))
    await blocker
    assert.deepEqual(calls, ['blocker'], '被取消的请求不该发出去')
  } finally {
    restore()
  }
})

test('两次请求之间保持最小间隔', async () => {
  const restore = setGatewayForTest({ ...FAST, minIntervalMs: 120 })
  try {
    const at: number[] = []
    const fetchImpl = (async () => {
      at.push(Date.now())
      return okResponse('好')
    }) as unknown as typeof fetch
    await Promise.all([complete(req('一', { fetchImpl })), complete(req('二', { fetchImpl }))])
    assert.equal(at.length, 2)
    assert.ok(at[1]! - at[0]! >= 100, `间隔只有 ${at[1]! - at[0]!}ms`)
  } finally {
    restore()
  }
})

test('单次尝试超时算可重试的 504', async () => {
  const restore = setGatewayForTest({ ...FAST, laterRetries: 0 })
  try {
    const fetchImpl = ((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      })) as unknown as typeof fetch
    await assert.rejects(
      complete(req('慢上游', { timeoutMs: 30, fetchImpl })),
      (err: LlmError) => {
        assert.ok(err instanceof LlmError)
        assert.equal(err.status, 504)
        return true
      },
    )
  } finally {
    restore()
  }
})

test('调用方信号已中止时直接拒绝，不进队列', async () => {
  const restore = setGatewayForTest(FAST)
  try {
    const ctrl = new AbortController()
    ctrl.abort()
    await assert.rejects(
      complete(req('已经晚了', { signal: ctrl.signal, fetchImpl: gateFetch().fetchImpl })),
      (err) => err instanceof LlmCancelledError,
    )
  } finally {
    restore()
  }
})

test('parseRetryAfterMs 各种写法', () => {
  const hdr = (v: string | null) => ({ headers: { get: (n: string) => (n === 'retry-after' ? v : null) } })
  assert.equal(parseRetryAfterMs(hdr('12')), 12_000)
  assert.equal(parseRetryAfterMs(hdr('0')), 0)
  assert.equal(parseRetryAfterMs({ headers: { get: () => null } }), null)
  assert.equal(parseRetryAfterMs(hdr('不是数字也不是日期')), null)
  const soon = new Date(Date.now() + 5_000).toUTCString()
  const ms = parseRetryAfterMs(hdr(soon))!
  assert.ok(ms >= 3_000 && ms <= 7_000)
})
