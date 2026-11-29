import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 后台轮次的语义：/api/chat 只登记不生成，生成由调度器按 dueAt 认领。
// 这里只测 agent.ts 里的轮次状态机（不碰 llm），所以先切临时目录再动态 import，
// 免得把真实的 data/agent.json 改脏。
process.chdir(mkdtempSync(join(tmpdir(), 'noct-os-chat-turn-')))

const {
  openTurn,
  getTurn,
  dueTurns,
  claimTurn,
  finishTurn,
  failTurn,
  requeueStalledTurns,
  queueReply,
  replyByMessageId,
  turnReceipts,
} = await import('./agent.ts')

test('openTurn：登记后立刻到点，claim 之后不再出现在到点队列里', () => {
  const turn = openTurn({ messages: [{ role: 'user', content: '在吗' }] })
  assert.equal(turn.status, 'pending')
  assert.equal(turn.startedAt, null)
  assert.deepEqual(dueTurns().map((t) => t.id), [turn.id])

  const claimed = claimTurn(turn.id)
  assert.equal(claimed?.status, 'generating')
  assert.ok(claimed?.startedAt && claimed.startedAt > 0)
  assert.deepEqual(dueTurns(), [])
  // 一个轮次只能被认领一次，免得并发生成两条
  assert.equal(claimTurn(turn.id), undefined)
  failTurn(turn.id, '测试收尾')
})

test('finishTurn：正文从补发队列里按 messageId 取回，payload 落盘即丢', () => {
  const turn = openTurn({ messages: [{ role: 'user', content: '吃饭了吗' }] })
  claimTurn(turn.id)
  const now = Date.now()
  queueReply('刚吃完', { messageId: 'msg-1', deliverAt: now + 60_000 })
  finishTurn(turn.id, 'msg-1', now + 60_000)

  const done = getTurn(turn.id)
  assert.equal(done?.status, 'done')
  assert.equal(done?.payload, null)
  assert.equal(done?.deliverAt, now + 60_000)
  assert.equal(replyByMessageId('msg-1')?.content, '刚吃完')
  assert.equal(replyByMessageId('nope'), undefined)
})

test('failTurn：留下错误文本，重试靠前端重新发一条', () => {
  const turn = openTurn({ messages: [{ role: 'user', content: 'hi' }] })
  claimTurn(turn.id)
  failTurn(turn.id, '上游炸了')
  assert.equal(getTurn(turn.id)?.status, 'error')
  assert.equal(getTurn(turn.id)?.error, '上游炸了')
  assert.equal(getTurn(turn.id)?.payload, null)
})

test('dueAt 没到的轮次不生成，到点才排队', () => {
  const now = Date.now()
  const late = openTurn({ n: 1 }, now + 60_000)
  // 同一时刻只留一轮待生成：第二条会并进上面那条（见合并的测试），
  // 所以这里先把它认领掉，才能单独观察「到点才排队」
  claimTurn(late.id)
  const early = openTurn({ n: 2 }, now - 1)
  assert.deepEqual(dueTurns(now).map((t) => t.id), [early.id])
  assert.deepEqual(dueTurns(now + 60_000).map((t) => t.id), [early.id])
  failTurn(late.id, '测试收尾')
  failTurn(early.id, '测试收尾')
})

test('requeueStalledTurns：重启后卡在生成中的轮次退回待生成', () => {
  const turn = openTurn({ n: 3 })
  claimTurn(turn.id)
  assert.equal(requeueStalledTurns(), 1)
  assert.equal(getTurn(turn.id)?.status, 'pending')
  assert.equal(getTurn(turn.id)?.startedAt, null)
  assert.ok(dueTurns().some((t) => t.id === turn.id))
})

test('turnReceipts：只给回执需要的元信息，不带 payload', () => {
  const turn = openTurn({ secret: '一整份 transcript' })
  const receipt = turnReceipts().find((t) => t.id === turn.id)
  assert.deepEqual(Object.keys(receipt ?? {}).sort(), ['deliverAt', 'id', 'startedAt', 'status'])
})

test('openTurn：还没开始生成时，新消息并进同一轮并覆盖 payload', () => {
  const first = openTurn({ messages: [{ role: 'user', content: '在吗' }] }, Date.now() + 8_000)
  const second = openTurn(
    { messages: [{ role: 'user', content: '在吗' }, { role: 'user', content: '今天好累' }] },
    Date.now() + 8_000,
  )
  // 连发两条只该换来一轮回复
  assert.equal(second.id, first.id)
  const merged = getTurn(first.id)?.payload as { messages: unknown[] }
  assert.equal(merged.messages.length, 2)
  failTurn(first.id, '测试收尾')
})

test('openTurn：合并窗口有上限，一直打字也不会把回复无限期压住', () => {
  const first = openTurn({ n: 1 }, Date.now() + 8_000)
  const firstAt = getTurn(first.id)?.firstAt ?? 0
  // 假装她一直发，每次都想再压 8 秒
  for (let i = 0; i < 100; i++) openTurn({ n: i }, Date.now() + 8_000)
  const dueAt = getTurn(first.id)?.dueAt ?? 0
  assert.ok(dueAt <= firstAt + 4 * 60_000, `dueAt 应被窗口封顶，实际 ${dueAt - firstAt}ms`)
  failTurn(first.id, '测试收尾')
})

test('openTurn：已经开始生成的那一轮不再被并进去', () => {
  const first = openTurn({ n: 1 })
  claimTurn(first.id)
  const second = openTurn({ n: 2 })
  assert.notEqual(second.id, first.id)
  assert.equal((getTurn(first.id)?.payload as { n: number }).n, 1)
  failTurn(first.id, '测试收尾')
  failTurn(second.id, '测试收尾')
})

test('openTurn：睡着时收到的消息带上醒来时刻，合并时取最早的那个', () => {
  const a = openTurn({ messages: [{ role: 'user', content: '一' }] }, Date.now() + 1000, 5000)
  assert.equal(a.wokeAt, 5000)
  // 第二条并进来：醒来时刻更晚，仍保留最早的那次（同一觉醒来看到的一批）
  const b = openTurn({ messages: [{ role: 'user', content: '二' }] }, Date.now() + 2000, 9000)
  assert.equal(b.id, a.id)
  assert.equal(b.wokeAt, 5000)
  failTurn(a.id, '测试收尾')
})

test('openTurn：醒着时登记不带 wokeAt', () => {
  const turn = openTurn({ messages: [{ role: 'user', content: '在吗' }] })
  assert.equal(turn.wokeAt, undefined)
  failTurn(turn.id, '测试收尾')
})
