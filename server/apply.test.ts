import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isServerSide, landServerActions, matchLoop } from './apply.ts'
import type { CharAction } from './actions.ts'

// landAction 会真的写 data/facts.json、data/agent.json，单测里不碰它，
// 只测纯逻辑：谁该在服务端落、以及「一句关键词」怎么找到那条心结。

test('只有事实和心结由服务端落地', () => {
  assert.equal(isServerSide('fact_write'), true)
  assert.equal(isServerSide('loop_close'), true)
  assert.equal(isServerSide('memo_write'), false)
  assert.equal(isServerSide('calendar_add'), false)
  assert.equal(isServerSide('photo'), false)
})

const loops = [
  { id: 'l1', text: '她说过周末一起去看展' },
  { id: 'l2', text: '下周体检' },
]

test('字面包含优先命中', () => {
  assert.equal(matchLoop('周末一起去看展', loops), 'l1')
  assert.equal(matchLoop('体检', loops), 'l2')
})

test('空关键词什么都不匹配', () => {
  assert.equal(matchLoop('', loops), null)
  assert.equal(matchLoop('   ', loops), null)
  assert.equal(matchLoop('随便什么', []), null)
})

test('匹配不到就返回 null，绝不悄悄关掉一条心结', () => {
  assert.equal(matchLoop('完全无关的三十七件事', loops), null)
})

// landServerActions 会写事件流，单测只喂纯客户端动作——它必须一条都不碰。
test('纯客户端动作交给 landServerActions 等于空转', () => {
  const actions: CharAction[] = [
    { id: 'a1', v: 1, kind: 'memo_write', at: 0, payload: { kind: 'memo_write', body: '记得带伞' } },
    {
      id: 'a2',
      v: 1,
      kind: 'calendar_add',
      at: 0,
      payload: { kind: 'calendar_add', title: '体检', at: 1, yearly: false },
    },
    { id: 'a3', v: 1, kind: 'photo', at: 0, payload: { kind: 'photo', caption: '路过' } },
  ]
  assert.equal(landServerActions(actions).size, 0)
})
