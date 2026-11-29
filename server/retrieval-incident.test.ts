import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 阶段 4 验收：馆子事故的检索层用例（定案见 docs/功能路线图.md「阶段 4 定案」）。
 *
 * 事故回放：首页留言写了「晚上去馆子」，可他的今日行程里没这件事，等于许了个
 * 自己不知道的约。阶段 4 只验收「检索层能不能把相关的事排到前面」：
 * fixture 放一条含餐厅的今日日程 + 一条 memo.created 事件，query「晚上是要去
 * 那家餐厅嘛」，断言这两条相关候选都排在不相关动态候选之前。
 * 把 memo.created 真正接进 chat 场景是阶段 5 的事，这里由测试自己注册 provider 模拟。
 *
 * 顺带验收 hits.ts 通用命中登记：正例（回复提到五子棋 → 续命）、
 * 负例（闲聊天气 → 谁都不加分）。
 */

process.env.TZ = 'Asia/Shanghai'
process.chdir(mkdtempSync(join(tmpdir(), 'noct-os-p4-')))
process.env.SHARED_MEMORY_FILE = join(process.cwd(), 'data', 'shared-memories.json')

const NOW = new Date(2026, 10, 5, 21, 30).getTime()
const DAY_START = new Date(2026, 10, 5).getTime()

const dataDir = join(process.cwd(), 'data')
mkdirSync(dataDir, { recursive: true })

// 今日日程：晚上真有一顿馆子（订了位）
writeFileSync(
  join(dataDir, 'agent.json'),
  JSON.stringify({
    openLoops: [],
    retired: [],
    dayPlan: {
      day: '2026-11-05',
      createdAt: DAY_START,
      dayStart: DAY_START,
      wakeAt: DAY_START + 10 * 3_600_000,
      sleepAt: DAY_START + 26 * 3_600_000,
      mood: '难得不赶',
      slots: [
        { start: DAY_START + 13 * 3_600_000, end: DAY_START + 17 * 3_600_000, title: '下午在店里帮忙', busy: true },
        { start: DAY_START + 18 * 3_600_000, end: DAY_START + 20 * 3_600_000, title: '晚上去巷口那家馆子吃饭，位已经订好', busy: true },
      ],
    },
    recent: [],
    sentMessages: [],
  }),
  'utf8',
)

// 留言事件：他写下「晚上去馆子」的那一刻（阶段 0.5 起 memo.created 进事件流）
writeFileSync(
  join(dataDir, 'events.jsonl'),
  [
    JSON.stringify({ at: DAY_START + 9 * 3_600_000, kind: 'memo.created', payload: { day: '2026-11-05', title: '晚上去馆子', body: '订好了那家餐厅六点半的位子，别迟到' } }),
    JSON.stringify({ at: DAY_START + 8 * 3_600_000, kind: 'pulse.sent', payload: { text: '今天降温，多穿点' } }),
  ].join('\n') + '\n',
  'utf8',
)

const { registerProvider, assembleContext, clearProviders } = await import('./context.ts')
const { dayPlanText } = await import('./agent.ts')
const { readEvents } = await import('./events.ts')
const { tokenOverlap } = await import('./tokens.ts')
const { noteHits, registerHitScanner } = await import('./hits.ts')
const { setSharedForTest, allShared, addShared, markInjected } = await import('./shared-memory.ts')

const QUERY = '晚上是要去那家餐厅嘛'

test('馆子事故：日程与留言事件都排在不相关动态候选之前', () => {
  clearProviders()
  // 模拟阶段 5 的接法：日程和留言事件作为动态候选，relevance 用与 query 的字面重合
  registerProvider('p4', {
    id: 'p4:plan',
    kind: 'plan',
    required: false,
    slot: 10,
    collect: () => {
      const text = dayPlanText(new Date(NOW))
      return { candidates: text ? [{ id: 'p4:plan', kind: 'plan', text, relevance: tokenOverlap(QUERY, text) }] : [] }
    },
  })
  registerProvider('p4', {
    id: 'p4:memo',
    kind: 'memo',
    required: false,
    slot: 20,
    collect: () => {
      const evs = readEvents({ kinds: ['memo.created'], limit: 5 })
      const text = evs.map((e) => (e.payload as { title: string; body: string }).title + '：' + (e.payload as { body: string }).body).join('\n')
      return { candidates: text ? [{ id: 'p4:memo', kind: 'memo', text, relevance: tokenOverlap(QUERY, text) }] : [] }
    },
  })
  // 不相关的动态候选：闲聊天气的 pulse 消息、共读块
  registerProvider('p4', {
    id: 'p4:pulse',
    kind: 'proactive',
    required: false,
    slot: 30,
    collect: () => {
      const evs = readEvents({ kinds: ['pulse.sent'], limit: 5 })
      const text = evs.map((e) => (e.payload as { text: string }).text).join('\n')
      return { candidates: text ? [{ id: 'p4:pulse', kind: 'proactive', text, relevance: tokenOverlap(QUERY, text) }] : [] }
    },
  })
  registerProvider('p4', {
    id: 'p4:reading',
    kind: 'reading',
    required: false,
    slot: 40,
    collect: () => ({
      candidates: [{ id: 'p4:reading', kind: 'reading', text: '【共读】你们正在一起读《夜航西飞》，读到第三章。', relevance: tokenOverlap(QUERY, '【共读】你们正在一起读《夜航西飞》，读到第三章。') }],
    }),
  })

  const r = assembleContext('p4')
  const order = r.dynamic.map((c) => c.id)
  assert.ok(order.includes('p4:plan') && order.includes('p4:memo'), '日程与留言事件都应进入动态段')
  assert.ok(order.indexOf('p4:plan') < order.indexOf('p4:pulse'), '日程应排在闲聊消息前')
  assert.ok(order.indexOf('p4:memo') < order.indexOf('p4:pulse'), '留言事件应排在闲聊消息前')
  assert.ok(order.indexOf('p4:plan') < order.indexOf('p4:reading'), '日程应排在共读块前')
  assert.ok(order.indexOf('p4:memo') < order.indexOf('p4:reading'), '留言事件应排在共读块前')
  // 相关候选的分数必须真的高于不相关候选
  const rel = new Map(r.dynamic.map((c) => [c.id, c.relevance ?? 0]))
  assert.ok(rel.get('p4:memo')! > rel.get('p4:pulse')!)
  assert.ok(rel.get('p4:plan')! > rel.get('p4:reading')!)
  clearProviders()
})

// ------------------------------------------------------------------ hits.ts 通用命中登记

test('noteHits：回复真提到刚注入的五子棋，那条记忆续命', () => {
  setSharedForTest([])
  const m = addShared({ kind: 'game', text: '上周末一起下了三盘五子棋，她赢了两盘', tags: ['五子棋'], weight: 3 }, NOW)
  assert.ok(m)
  markInjected([m!.id], NOW - 60_000)
  noteHits('哈哈，那盘五子棋我让你了', NOW)
  assert.equal(allShared().find((x) => x.id === m!.id)!.hits, 1)
})

test('noteHits：闲聊天气不给任何记忆加分', () => {
  setSharedForTest([])
  const m = addShared({ kind: 'game', text: '上周末一起下了三盘五子棋，她赢了两盘', tags: ['五子棋'], weight: 3 }, NOW)
  assert.ok(m)
  markInjected([m!.id], NOW - 60_000)
  noteHits('今天天气不错，适合出门散步', NOW)
  assert.equal(allShared().find((x) => x.id === m!.id)!.hits, 0)
})

test('noteHits：空回复不分发，扫描器抛错不拖垮其他来源', () => {
  const seen: string[] = []
  registerHitScanner('boom', () => {
    throw new Error('炸了')
  })
  registerHitScanner('ok', (_reply, _now) => seen.push('ok'))
  noteHits('', NOW)
  assert.deepEqual(seen, []) // 空回复根本不分发
  noteHits('随便说点什么', NOW)
  assert.deepEqual(seen, ['ok']) // 坏扫描器被静默跳过
})
