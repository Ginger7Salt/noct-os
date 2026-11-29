import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import {
  assembleContext,
  clearProviders,
  providersFor,
  registerProvider,
  unregisterProvider,
  type ContextProvider,
} from './context.ts'

function provider(id: string, slot: number, text: string, opts: Partial<ContextProvider> = {}): ContextProvider {
  return {
    id,
    kind: opts.kind ?? id,
    required: opts.required ?? false,
    slot,
    collect: opts.collect ?? (() => ({ candidates: [{ id, kind: opts.kind ?? id, text }] })),
  }
}

afterEach(() => clearProviders())

describe('context 装配层', () => {
  it('按 slot 升序输出块，空文本候选被丢弃', () => {
    registerProvider('x', provider('b', 20, '第二'))
    registerProvider('x', provider('a', 10, '第一'))
    registerProvider('x', provider('c', 30, '')) // 空块应被丢
    registerProvider('x', provider('d', 5, '第零'))
    const r = assembleContext('x')
    assert.deepEqual(r.blocks, ['第零', '第一', '第二'])
    assert.deepEqual(r.injected.map((c) => c.id), ['d', 'a', 'b'])
  })

  it('阶段 4：required 段永远在前，dynamic 段整体在尾', () => {
    registerProvider('x', provider('dyn', 10, '动态', { required: false }))
    registerProvider('x', provider('req', 20, '必带', { required: true }))
    const r = assembleContext('x')
    assert.deepEqual(r.required.map((c) => c.id), ['req'])
    assert.deepEqual(r.dynamic.map((c) => c.id), ['dyn'])
    assert.deepEqual(r.blocks, ['必带', '动态']) // 两段式：必带在前，哪怕 slot 更大
  })

  it('阶段 4：required 段内部仍按 slot 升序', () => {
    registerProvider('x', provider('r2', 30, '必带2', { required: true }))
    registerProvider('x', provider('r1', 10, '必带1', { required: true }))
    registerProvider('x', provider('r3', 20, '必带3', { required: true }))
    const r = assembleContext('x')
    assert.deepEqual(r.blocks, ['必带1', '必带3', '必带2'])
  })

  it('阶段 4：dynamic 段按 relevance 降序，并列按 slot 升序兜底', () => {
    const dyn = (id: string, slot: number, text: string, relevance?: number) =>
      provider(id, slot, text, { collect: () => ({ candidates: [{ id, kind: id, text, relevance }] }) })
    registerProvider('x', dyn('low', 10, '低相关', 1))
    registerProvider('x', dyn('high', 50, '高相关', 9))
    registerProvider('x', dyn('tie-b', 30, '并列B', 5))
    registerProvider('x', dyn('tie-a', 20, '并列A', 5))
    registerProvider('x', dyn('zero', 5, '没分')) // relevance 缺省 0
    const r = assembleContext('x')
    assert.deepEqual(r.blocks, ['高相关', '并列A', '并列B', '低相关', '没分'])
  })

  it('阶段 4：required 无视 relevance，dynamic 分数再高也不插到必带前面', () => {
    registerProvider('x', provider('req', 90, '必带', { required: true, collect: () => ({ candidates: [{ id: 'req', kind: 'req', text: '必带', relevance: 0 }] }) }))
    registerProvider('x', provider('dyn', 10, '超相关动态', { collect: () => ({ candidates: [{ id: 'dyn', kind: 'dyn', text: '超相关动态', relevance: 999 }] }) }))
    const r = assembleContext('x')
    assert.deepEqual(r.blocks, ['必带', '超相关动态'])
  })

  it('commit 只对进入输出的候选执行，被丢的空块不 commit', () => {
    const committed: string[] = []
    registerProvider(
      'x',
      provider('ok', 10, '有内容', {
        collect: () => ({ candidates: [{ id: 'ok', kind: 'ok', text: '有内容', commit: () => committed.push('ok') }] }),
      }),
    )
    registerProvider(
      'x',
      provider('empty', 20, '', {
        collect: () => ({ candidates: [{ id: 'empty', kind: 'empty', text: '', commit: () => committed.push('empty') }] }),
      }),
    )
    assembleContext('x')
    assert.deepEqual(committed, ['ok'])
  })

  it('单个 provider 抛错不拖垮整体，其余块照常输出', () => {
    registerProvider('x', provider('good', 10, '正常'))
    registerProvider('x', provider('boom', 20, '', { collect: () => { throw new Error('炸了') } }))
    const r = assembleContext('x')
    assert.deepEqual(r.blocks, ['正常'])
  })

  it('同 id 重复注册视为替换', () => {
    registerProvider('x', provider('a', 10, '旧'))
    registerProvider('x', provider('a', 10, '新'))
    assert.deepEqual(assembleContext('x').blocks, ['新'])
  })

  it('providersFor 按 slot 排序；unregisterProvider 能摘掉', () => {
    registerProvider('x', provider('b', 20, 'B'))
    registerProvider('x', provider('a', 10, 'A'))
    assert.deepEqual(providersFor('x').map((p) => p.id), ['a', 'b'])
    unregisterProvider('x', 'a')
    assert.deepEqual(providersFor('x').map((p) => p.id), ['b'])
  })

  it('未注册场景返回空装配', () => {
    const r = assembleContext('nothing-here')
    assert.deepEqual(r.blocks, [])
    assert.equal(r.injected.length, 0)
  })
})
