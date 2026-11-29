import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 阶段 5 验收：馆子事故端到端（定案见 docs/功能路线图.md「阶段 5 定案」）。
 *
 * 阶段 4 只验到「检索层能把留言事件排到前面」，由测试自己注册 provider 模拟。
 * 这里验的是接进真实 chat 场景之后：她问「晚上是要去那家餐厅嘛」，
 * 真实的 buildSystemPrompt 输出里必须带着他自己留的那条言，而且排在不相关
 * 动态候选（共读块）之前——他真的知道自己订了位。
 *
 * 另开文件而不是塞进 retrieval-incident.test.ts：node --test 每个文件独立进程，
 * 但同文件里 clearProviders() 会把 prompt.ts 注册的 chat provider 全清掉。
 */

process.env.TZ = 'Asia/Shanghai'
process.chdir(mkdtempSync(join(tmpdir(), 'noct-os-p5-')))

const NOW = new Date(2026, 10, 5, 21, 30).getTime()
const DAY_START = new Date(2026, 10, 5).getTime()
const HOUR = 3_600_000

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
      wakeAt: DAY_START + 10 * HOUR,
      sleepAt: DAY_START + 26 * HOUR,
      mood: '难得不赶',
      slots: [
        { start: DAY_START + 13 * HOUR, end: DAY_START + 17 * HOUR, title: '下午在店里帮忙', busy: true },
        { start: DAY_START + 18 * HOUR, end: DAY_START + 20 * HOUR, title: '晚上去巷口那家馆子吃饭，位已经订好', busy: true },
      ],
    },
    recent: [],
    sentMessages: [],
  }),
  'utf8',
)

const MEMO_EVENT = JSON.stringify({
  at: DAY_START + 9 * HOUR,
  kind: 'memo.created',
  payload: { day: '2026-11-05', title: '晚上去馆子', body: '订好了那家餐厅六点半的位子，别迟到' },
})

function writeEvents(lines: string[]) {
  const path = join(dataDir, 'events.jsonl')
  if (!lines.length) rmSync(path, { force: true })
  else writeFileSync(path, lines.join('\n') + '\n', 'utf8')
}

const { buildSystemPrompt } = await import('./prompt.ts')

const MEMO_TEXT = '订好了那家餐厅六点半的位子，别迟到'
const READING = '【共读】你们正在一起读《夜航西飞》，读到第三章，她批注了一句「飞行救了她」。'

function chatPayload(text: string) {
  return {
    character: { name: '阿澈', persona: '你扮演阿澈，是她交往半年的男朋友。', style: '句子短，爱用问句收尾。' },
    memory: '我们是一起逛书店认识的',
    messages: [{ role: 'user' as const, content: text, createdAt: NOW - 60_000 }],
    reading: READING,
  }
}

test('端到端：她问起餐厅，提示词里有他自己留的那条留言', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  writeEvents([MEMO_EVENT, JSON.stringify({ at: DAY_START + 8 * HOUR, kind: 'pulse.sent', payload: { text: '今天降温，多穿点' } })])

  const prompt = buildSystemPrompt(chatPayload('晚上是要去那家餐厅嘛'))

  // 他知道留言的存在，也知道留言的内容
  assert.ok(prompt.includes('你今天留在她首页的留言'), '提示词里应有留言块')
  assert.ok(prompt.includes('晚上去馆子'), '留言标题应进提示词')
  assert.ok(prompt.includes(MEMO_TEXT), '留言正文应进提示词')
  // 他也知道日程里有这顿饭（阶段 0.5 起 ensureDayPlan 保证日程真存在）
  assert.ok(prompt.includes('晚上去巷口那家馆子吃饭，位已经订好'), '今日日程应带着这顿饭')
  // 两段式生效：相关的留言块排在不相关的共读块之前
  assert.ok(prompt.indexOf(MEMO_TEXT) < prompt.indexOf(READING), '留言块应排在共读块之前')
})

test('没有留言事件就没有留言块（黄金快照逐字节不变的依据）', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  writeEvents([JSON.stringify({ at: DAY_START + 8 * HOUR, kind: 'pulse.sent', payload: { text: '今天降温，多穿点' } })])

  const prompt = buildSystemPrompt(chatPayload('晚上是要去那家餐厅嘛'))
  assert.ok(!prompt.includes('你今天留在她首页的留言'), '没有留言事件时不该凭空冒出留言块')
  assert.ok(prompt.includes(READING), '共读块照常在场')
})

test('超过 48 小时的留言不再端上来（今日留言不是历史留言）', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  const staleAt = DAY_START - 3 * 24 * HOUR
  writeEvents([
    JSON.stringify({ at: staleAt, kind: 'memo.created', payload: { day: '2026-11-02', title: '前天的留言', body: '记得给绿萝浇水' } }),
  ])

  const prompt = buildSystemPrompt(chatPayload('记得给绿萝浇水'))
  assert.ok(!prompt.includes('你今天留在她首页的留言'), '三天前的留言不该进提示词')
})
