import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 补发队列的语义：回复不能混进主动消息的取货口，能被取回、能被销账、能过期。
// agent.ts 把状态写在 cwd/data/agent.json，所以先切到临时目录再动态 import，
// 免得测试把真实的 agent.json 改脏。
process.chdir(mkdtempSync(join(tmpdir(), 'noct-os-reply-queue-')))

const {
  queueMessage,
  queueReply,
  pendingPulses,
  ackPulses,
  deliverable,
  pendingReplies,
  ackReply,
  pendingRepliesToPush,
} = await import('./agent.ts')

test('queueReply：带 id 和动作入队，不会混进主动消息的取货口', () => {
  const msg = queueReply('刚那条没发完', { messageId: 'm-1', actions: [] })
  assert.equal(msg.kind, 'reply')
  assert.equal(msg.messageId, 'm-1')

  assert.deepEqual(pendingPulses().map((m) => m.id), [])
  assert.deepEqual(deliverable().map((m) => m.id), [])
  assert.deepEqual(pendingReplies().map((m) => m.messageId), ['m-1'])
  // 没推过的回复等着心跳补推
  assert.deepEqual(pendingRepliesToPush().map((m) => m.messageId), ['m-1'])
})

test('pulse 队列只读，写入聊天后回执才销账', () => {
  const pulse = queueMessage('主动搭话', '想他了', Date.now())
  const reply = queueReply('回复', { messageId: 'm-1' })
  assert.deepEqual(pendingPulses().map((m) => m.id), [pulse.id])
  assert.deepEqual(pendingPulses().map((m) => m.id), [pulse.id])
  assert.equal(ackReply('m-1'), true)
  assert.equal(ackPulses([reply.id, pulse.id]), 1)
  assert.equal(ackPulses([pulse.id]), 0)
  assert.deepEqual(pendingPulses(), [])
  assert.deepEqual(pendingReplies(), [])
})

test('pulse 尚未到投递时间时不会被读取或回执删除', () => {
  const deliverAt = Date.now() + 60_000
  const pulse = queueMessage('明早再说', '夜间延迟', deliverAt)
  assert.deepEqual(pendingPulses(), [])
  assert.equal(ackPulses([pulse.id]), 0)
  assert.deepEqual(pendingPulses(deliverAt).map((m) => m.id), [pulse.id])
  assert.equal(ackPulses([pulse.id], deliverAt), 1)
  assert.deepEqual(pendingPulses(deliverAt), [])
})

test('回复过期后被清掉，主动消息还留着', () => {
  queueReply('过期前的回复', { messageId: 'm-2' })
  assert.deepEqual(pendingReplies().map((m) => m.messageId), ['m-2'])
  // 13 小时后：超过 12h TTL，任何一次读取都会顺手 gc 掉
  const future = Date.now() + 13 * 60 * 60 * 1000
  assert.deepEqual(pendingRepliesToPush(future), [])
  assert.deepEqual(pendingReplies(), [])
})

test('deliverAt 没到的回复不算到，到点了才吐出来', () => {
  const now = Date.now()
  queueReply('还没到点', { messageId: 'm-late', deliverAt: now + 60_000 })
  queueReply('到点了', { messageId: 'm-now', deliverAt: now - 1 })
  assert.deepEqual(pendingReplies(now).map((m) => m.messageId), ['m-now'])
  assert.deepEqual(pendingRepliesToPush(now).map((m) => m.messageId), ['m-now'])
  // 心跳补推也不能把没到点的提前推出去
  assert.deepEqual(pendingRepliesToPush(now + 60_000).map((m) => m.messageId), ['m-late', 'm-now'])
})
