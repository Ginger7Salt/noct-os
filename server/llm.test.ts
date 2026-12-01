import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  LlmCancelledError,
  LlmError,
  complete,
  llmDebugLog,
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
    assert.equal((await ps[0]).content, 'A')
    assert.equal(calls.length, 2)
    gates[1]!(okResponse('B'))
    assert.equal((await ps[1]).content, 'B')
    gates[2]!(okResponse('C'))
    assert.equal((await ps[2]).content, 'C')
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
    assert.equal((await blocker).content, 'done')
    assert.deepEqual(calls.slice(1), ['fg'], '后台在飞时排队的后台不能抢在后台前面')

    gates[1]!(okResponse('FG'))
    assert.equal((await fg).content, 'FG')
    gates[2]!(okResponse('BG'))
    assert.equal((await bg).content, 'BG')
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
    assert.equal((await plain).content, 'PLAIN')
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
    const result = await complete(req('重试我', { fetchImpl }))
    assert.equal(result.content, '补上了')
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
    const result = await complete(req('听劝', { fetchImpl }))
    assert.equal(result.content, '听劝')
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
    assert.equal((await fresh).content, 'OK')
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

test('anthropic 格式：/messages、x-api-key、system 提到顶层、解析 content 块', async () => {
  const restore = setGatewayForTest(FAST)
  try {
    let seenUrl = ''
    let seenHeaders: Record<string, string> = {}
    let seenBody: Record<string, unknown> = {}
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seenUrl = url
      seenHeaders = init?.headers as Record<string, string>
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          content: [
            { type: 'text', text: '你好' },
            { type: 'text', text: '，世界' },
          ],
        }),
      } as unknown as Response
    }) as unknown as typeof fetch

    const result = await complete(
      req('随便', {
        apiFormat: 'anthropic',
        fetchImpl,
        messages: [
          { role: 'system', content: '你是她' },
          { role: 'user', content: '在吗' },
        ],
      }),
    )
    assert.equal(result.content, '你好，世界')
    assert.equal(seenUrl, 'https://llm.test/v1/messages')
    assert.equal(seenHeaders['x-api-key'], 'test-key')
    assert.equal(seenHeaders['anthropic-version'], '2023-06-01')
    assert.equal(seenHeaders.Authorization, undefined)
    assert.equal(seenBody.system, '你是她')
    assert.equal(typeof seenBody.max_tokens, 'number')
    assert.deepEqual(seenBody.messages, [{ role: 'user', content: '在吗' }])
  } finally {
    restore()
  }
})

test('DeepSeek 推理模型：reasoning_content 单独取，不混进正文', async () => {
  const restore = setGatewayForTest(FAST)
  try {
    const fetchImpl = (async () =>
      ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          choices: [{ message: { content: '在的', reasoning_content: '  她问我在不在，回一句就好  ' } }],
        }),
        text: async () => '',
      }) as unknown as Response) as unknown as typeof fetch

    const result = await complete(req('在吗', { fetchImpl }))
    assert.equal(result.content, '在的')
    assert.equal(result.thinking, '她问我在不在，回一句就好')
  } finally {
    restore()
  }
})

test('普通模型没有思考过程：thinking 字段不出现', async () => {
  const restore = setGatewayForTest(FAST)
  try {
    const fetchImpl = (async () => okResponse('嗯')) as unknown as typeof fetch
    const result = await complete(req('嗯？', { fetchImpl }))
    assert.equal(result.content, '嗯')
    assert.equal('thinking' in result, false)
  } finally {
    restore()
  }
})

test('anthropic 扩展思考：thinking 块单独取，正文只留 text 块', async () => {
  const restore = setGatewayForTest(FAST)
  try {
    const fetchImpl = (async () =>
      ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          content: [
            { type: 'thinking', thinking: '先想想她为什么这么问' },
            { type: 'text', text: '没什么事' },
          ],
        }),
        text: async () => '',
      }) as unknown as Response) as unknown as typeof fetch

    const result = await complete(req('怎么了', { apiFormat: 'anthropic', fetchImpl }))
    assert.equal(result.content, '没什么事')
    assert.equal(result.thinking, '先想想她为什么这么问')
  } finally {
    restore()
  }
})

test('调试日志：成功、失败、丢弃都留痕，且只留标签不留正文', async () => {
  const restore = setGatewayForTest({ ...FAST, laterRetries: 1, laterBaseDelayMs: 5 })
  try {
    let flaky = 0
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
      const last = body.messages[body.messages.length - 1]!.content
      if (last === '会失败') return errResponse(400)
      if (last === '先失败') {
        flaky += 1
        return flaky === 1 ? errResponse(500) : okResponse('好')
      }
      return okResponse('好')
    }) as unknown as typeof fetch

    await complete(req('会成功', { fetchImpl, label: '聊天回复' }))
    await assert.rejects(complete(req('会失败', { fetchImpl, label: '写信' })))
    await complete(req('先失败', { fetchImpl, label: '记忆抽取' }))

    const log = llmDebugLog()
    const ok = log.find((e) => e.label === '聊天回复')!
    assert.equal(ok.state, 'ok')
    assert.equal(ok.attempt, 1)
    assert.ok(ok.tookMs !== undefined && ok.tookMs >= 0)

    const failed = log.find((e) => e.label === '写信')!
    assert.equal(failed.state, 'failed')
    assert.ok(failed.error)

    const retried = log.find((e) => e.label === '记忆抽取')!
    assert.equal(retried.state, 'ok')
    assert.equal(retried.attempt, 2)
    assert.ok(retried.lastError)

    // 正文不进调试日志
    assert.ok(!JSON.stringify(log).includes('会成功'))
  } finally {
    restore()
  }
})
