import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 日历标题的人名兜底过滤：提示词已禁止写人名，服务端再拦一道。
// 已知人名来源 = 他自己的名字 + identity/person 事实里「叫X」式的名字。
// facts.ts / mail.ts 都在 import 时把文件路径绑到 cwd，所以先切临时目录再动态 import。
process.chdir(mkdtempSync(join(tmpdir(), 'noct-os-name-filter-')))
mkdirSync(join(process.cwd(), 'data'), { recursive: true })
writeFileSync(
  join(process.cwd(), 'data', 'facts.json'),
  JSON.stringify({
    facts: [
      { id: 'f1', text: '她叫林一诺，在出版社做编辑', category: 'identity', createdAt: 1, updatedAt: 1 },
      { id: 'f2', text: '她同事叫小林，总拉她喝奶茶', category: 'person', createdAt: 1, updatedAt: 1 },
      { id: 'f3', text: '她领导名字是老周，很严厉', category: 'person', createdAt: 1, updatedAt: 1 },
      { id: 'f4', text: '她喜欢下厨', category: 'pref', createdAt: 1, updatedAt: 1 },
      { id: 'f5', text: '她养了只猫叫布丁', category: 'other', createdAt: 1, updatedAt: 1 },
    ],
  }),
  'utf8',
)
writeFileSync(
  join(process.cwd(), 'data', 'mail.json'),
  JSON.stringify({ mails: [], character: { name: '阿岚', persona: '测试人设' } }),
  'utf8',
)

const { knownNames, titleHasKnownName, filterCalendarAddsByName } = await import('./agent.ts')

function add(title: string) {
  return { kind: 'calendar_add', payload: { kind: 'calendar_add', title, at: Date.now(), yearly: false } }
}

test('knownNames 从 identity/person 事实和他自己的名字里抽人名', () => {
  const names = knownNames()
  assert.ok(names.includes('林一诺'))
  assert.ok(names.includes('小林'))
  assert.ok(names.includes('老周'))
  assert.ok(names.includes('阿岚'))
  // pref/other 分类不参与抽取
  assert.ok(!names.includes('布丁'))
})

test('「叫」后面跟普通动词/疑问词时不误伤', () => {
  assert.equal(titleHasKnownName('叫他来拿东西'), null)
  assert.equal(titleHasKnownName('约了人问名字'), null)
})

test('标题命中人名时整条 calendar_add 被挑出，其他动作不受影响', () => {
  const actions = [
    { kind: 'memo_write', payload: { kind: 'memo_write', body: '提醒她给小林带咖啡' } },
    add('陪小林去医院'),
    add('体检'),
    add('跟阿岚哥吃饭'),
  ] as never[]

  const { kept, offenders } = filterCalendarAddsByName(actions)
  assert.deepEqual(offenders.sort(), ['小林', '阿岚'].sort())
  assert.deepEqual(
    kept.map((a) => a.kind),
    ['memo_write', 'calendar_add'],
  )
  assert.equal((kept[1].payload as { title: string }).title, '体检')
})

test('没有已知人名时原样放行', () => {
  const { kept, offenders } = filterCalendarAddsByName([add('交房租'), add('兄弟生日局')] as never[])
  assert.equal(offenders.length, 0)
  assert.equal(kept.length, 2)
})
