import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 角色卡导入 / 世界书去重。
 *
 * 隔离手法同 character.golden.test.ts：chdir 到临时目录，让 card.ts 和
 * worldbook.ts 里 resolve(process.cwd(), 'data', ...) 落到临时目录。
 * 两个模块都在模块级缓存了内存状态，所以每个用例用不同的文件名前缀
 * 重新 import 一次，避免互相污染。
 */

process.chdir(mkdtempSync(join(tmpdir(), 'noct-os-card-')))

let seq = 0
async function freshModules(seed?: unknown[]) {
  seq++
  // 两个模块必须用同一个 query，否则 card.ts 里的 addEntries 和测试拿到的
  // worldbook 实例不是同一个模块，内存状态对不上。
  // 另外 worldbook.ts 的 entries 是模块级缓存，只换 query 不够——它还会从
  // 磁盘上的 data/worldbook.json 读回来，所以每个用例前先重置这个文件。
  const tag = `case=${seq}`
  if (seed) writeWorldbook(seed)
  else rmSync(join(process.cwd(), 'data', 'worldbook.json'), { force: true })
  const card = await import(`./card.ts?${tag}`)
  const worldbook = await import(`./worldbook.ts?${tag}`)
  return { card, worldbook }
}

function writeWorldbook(entries: unknown[]) {
  mkdirSync(join(process.cwd(), 'data'), { recursive: true })
  writeFileSync(join(process.cwd(), 'data', 'worldbook.json'), JSON.stringify({ entries }, null, 2))
}

test('parseCardJson：坏 JSON 抛中文提示，不是原始 SyntaxError', async () => {
  const { card } = await freshModules()
  assert.throws(
    () => card.parseCardJson('{ "name": "阿澈", '),
    (err: unknown) => {
      assert.ok(err instanceof Error)
      assert.equal(err.message, '角色卡不是合法的 JSON')
      assert.ok(!(err instanceof SyntaxError))
      return true
    },
  )
})

test('parseCardJson：合法 V1 卡照常解析', async () => {
  const { card } = await freshModules()
  const parsed = card.parseCardJson(
    JSON.stringify({ name: '阿澈', description: '开面馆的', personality: '话少' }),
  )
  assert.equal(parsed.card.name, '阿澈')
  assert.equal(parsed.card.description, '开面馆的')
  assert.deepEqual(parsed.entries, [])
})

test('addEntries：同一张卡重复导入不产生重复条目', async () => {
  const { worldbook } = await freshModules()
  const input = { comment: '面馆', keys: ['面馆'], content: '开在老城区巷口。' }
  assert.equal(worldbook.addEntries([input]), 1)
  assert.equal(worldbook.addEntries([input]), 0)
  assert.equal(worldbook.listEntries().length, 1)
})

test('addEntries：只改内容一个字算新条目，不算重复', async () => {
  const { worldbook } = await freshModules()
  worldbook.addEntries([{ comment: '面馆', keys: ['面馆'], content: '开在老城区巷口。' }])
  assert.equal(worldbook.addEntries([{ comment: '面馆', keys: ['面馆'], content: '开在老城区巷口，只卖六样面。' }]), 1)
  assert.equal(worldbook.listEntries().length, 2)
})

test('addEntries：同名但内容不同不算重复', async () => {
  const { worldbook } = await freshModules()
  worldbook.addEntries([{ comment: '面馆', keys: [], content: '只卖六样面。' }])
  assert.equal(worldbook.addEntries([{ comment: '面馆', keys: [], content: '早上六点开门。' }]), 1)
  assert.equal(worldbook.listEntries().length, 2)
})

test('addEntries：关键词顺序不同仍算同一条', async () => {
  const { worldbook } = await freshModules()
  worldbook.addEntries([{ comment: '面馆', keys: ['面馆', '巷口'], content: '开在老城区巷口。' }])
  assert.equal(worldbook.addEntries([{ comment: '面馆', keys: ['巷口', '面馆'], content: '开在老城区巷口。' }]), 0)
  assert.equal(worldbook.listEntries().length, 1)
})

test('addEntries：同一批里重复的条目只加一次', async () => {
  const { worldbook } = await freshModules()
  const input = { comment: '面馆', keys: [], content: '只卖六样面。' }
  assert.equal(worldbook.addEntries([input, { ...input }, input]), 1)
  assert.equal(worldbook.listEntries().length, 1)
})

test('addEntries：空内容跳过', async () => {
  const { worldbook } = await freshModules()
  assert.equal(worldbook.addEntries([{ comment: '空', keys: [], content: '   ' }]), 0)
  assert.equal(worldbook.listEntries().length, 0)
})

test('addEntries：已有条目里内容相同但标记不同，仍按新条目加入', async () => {
  const { worldbook } = await freshModules([
    {
      id: 'w-1',
      comment: '旧标记',
      keys: [],
      content: '只卖六样面。',
      constant: false,
      enabled: true,
      order: 100,
      createdAt: 1,
      updatedAt: 1,
    },
  ])
  assert.equal(worldbook.addEntries([{ comment: '新标记', keys: [], content: '只卖六样面。' }]), 1)
  assert.equal(worldbook.listEntries().length, 2)
})

test('saveCard：清空人设后不会被 legacy 迁移复活', async () => {
  const { card } = await freshModules()
  card.saveCard({ name: '阿澈', description: '开面馆的' })
  // 旧位置还留着人设，模拟「清空后重启进程」
  writeFileSync(
    join(process.cwd(), 'data', 'mail.json'),
    JSON.stringify({ character: { name: '阿澈', persona: '开面馆的，话少' } }),
    'utf8',
  )
  card.saveCard({ description: '' })
  assert.equal(card.getCard()?.description, '')
})

test('saveCard：updatedAt 每次保存刷新，createdAt 保持不变', async () => {
  const { card } = await freshModules()
  const first = card.saveCard({ name: '阿澈', description: '开面馆的' })
  const second = card.saveCard({ description: '开面馆的，话少' })
  assert.equal(second.createdAt, first.createdAt)
  assert.ok(second.updatedAt >= first.updatedAt)
  assert.equal(second.description, '开面馆的，话少')
})
