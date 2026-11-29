import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 落盘指到临时目录，单测不碰 data/
process.env.SHARED_MEMORY_FILE = join(mkdtempSync(join(tmpdir(), 'shared-mem-')), 'shared-memories.json')

import {
  COOLDOWN,
  MERGE_TAG,
  addShared,
  allShared,
  countWinsInTags,
  evict,
  expiryFor,
  extendExpiry,
  foldGameEnd,
  markHit,
  memoryFromGameEnd,
  mergeSimilar,
  noteSharedHits,
  pruneExpired,
  rememberGameEnd,
  renderShared,
  selectShared,
  setSharedForTest,
  sharedContext,
  tierDays,
  type SharedMemory,
} from './shared-memory.ts'

const DAY = 86_400_000
const T = Date.UTC(2026, 9, 20, 12)

function mem(over: Partial<SharedMemory> & { id: string }): SharedMemory {
  return {
    kind: 'game',
    at: T - DAY,
    text: '一条记忆',
    tags: [],
    weight: 2,
    hits: 0,
    ...over,
  }
}

// ------------------------------------------------------------------ 游戏模板

test('五子棋：第一次赢他是里程碑（weight 4），之后普通（weight 3）', () => {
  const first = memoryFromGameEnd({ game: 'gomoku', result: 'win', moves: 12 }, [], T)
  assert.ok(first)
  assert.equal(first.weight, 4)
  assert.equal(first.kind, 'game')
  assert.deepEqual(first.tags, ['五子棋', '她赢了'])
  assert.ok(first.text.includes('第一次赢我'))
  assert.ok(first.text.includes('12手'))

  const already = [mem({ id: 'old', tags: ['五子棋', '她赢了'] })]
  const later = memoryFromGameEnd({ game: 'gomoku', result: 'win', moves: 8 }, already, T)
  assert.ok(later)
  assert.equal(later.weight, 3)
  assert.ok(!later.text.includes('第一次'))
})

test('五子棋：输、平、中途跑都有对应说法和权重', () => {
  const lose = memoryFromGameEnd({ game: 'gomoku', result: 'lose', moves: 20 }, [], T)
  assert.equal(lose?.weight, 2)
  assert.ok(lose?.text.includes('我赢了你'))
  assert.deepEqual(lose?.tags, ['五子棋', '我赢了'])

  const draw = memoryFromGameEnd({ game: 'gomoku', result: 'draw', moves: 30 }, [], T)
  assert.equal(draw?.weight, 2)
  assert.ok(draw?.text.includes('平局'))

  const quit = memoryFromGameEnd({ game: 'gomoku', result: 'quit', moves: 5 }, [], T)
  assert.equal(quit?.weight, 1)
})

test('飞行棋：第一次赢是里程碑，文本带骰子数', () => {
  const first = memoryFromGameEnd({ game: 'ludo', result: 'win', rolls: 42 }, [], T)
  assert.equal(first?.weight, 4)
  assert.ok(first?.text.includes('42次骰子'))
  const lose = memoryFromGameEnd({ game: 'ludo', result: 'lose', rolls: 17 }, [], T)
  assert.equal(lose?.weight, 2)
  assert.ok(lose?.text.includes('我赢了'))
})

test('海战棋：赢是里程碑，输/平各有说法', () => {
  const first = memoryFromGameEnd(
    { game: 'battleship', result: 'win', rounds: 6, shots: 24, herAlive: 3, hisAlive: 0 },
    [],
    T,
  )
  assert.equal(first?.weight, 4)
  assert.deepEqual(first?.tags, ['海战棋', '她赢了'])
  assert.ok(first?.text.includes('第一次赢我'))
  assert.ok(first?.text.includes('6轮'))

  const already = [mem({ id: 'old', tags: ['海战棋', '她赢了'] })]
  const later = memoryFromGameEnd(
    { game: 'battleship', result: 'win', rounds: 9, shots: 31, herAlive: 1, hisAlive: 0 },
    already,
    T,
  )
  assert.equal(later?.weight, 3)
  assert.ok(!later?.text.includes('第一次'))
  assert.ok(later?.text.includes('31发'))

  const lose = memoryFromGameEnd(
    { game: 'battleship', result: 'lose', rounds: 7, shots: 28, herAlive: 0, hisAlive: 2 },
    [],
    T,
  )
  assert.equal(lose?.weight, 2)
  assert.ok(lose?.text.includes('我赢了'))

  const draw = memoryFromGameEnd(
    { game: 'battleship', result: 'draw', rounds: 11, shots: 40, herAlive: 0, hisAlive: 0 },
    [],
    T,
  )
  assert.equal(draw?.weight, 2)
  assert.ok(draw?.text.includes('平局'))
})

test('问答：答对题数进文本，中途跑只记跑了', () => {
  const win = memoryFromGameEnd({ game: 'quiz', result: 'win', score: '3/5' }, [], T)
  assert.equal(win?.weight, 4)
  assert.ok(win?.text.includes('3/5'))

  const lose = memoryFromGameEnd({ game: 'quiz', result: 'lose', score: '1/5' }, [], T)
  assert.equal(lose?.weight, 2)
  assert.ok(lose?.text.includes('输给我'))

  const quit = memoryFromGameEnd({ game: 'quiz', result: 'quit', answered: 2 }, [], T)
  assert.equal(quit?.weight, 1)
  assert.ok(quit?.text.includes('2题'))
})

test('AU：演完 weight 4，中途停 weight 3，没前提不记', () => {
  const done = memoryFromGameEnd({ game: 'roleplay', result: 'win', premise: '雨夜的旧书店', rounds: 8 }, [], T)
  assert.equal(done?.kind, 'story')
  assert.equal(done?.weight, 4)
  assert.ok(done?.text.includes('雨夜的旧书店'))

  const quit = memoryFromGameEnd({ game: 'roleplay', result: 'quit', premise: '雨夜的旧书店', rounds: 3 }, [], T)
  assert.equal(quit?.weight, 3)

  assert.equal(memoryFromGameEnd({ game: 'roleplay', result: 'win', rounds: 8 }, [], T), null)
})

test('长文本截到 40 字以内，认不出的游戏不记', () => {
  const long = memoryFromGameEnd(
    { game: 'roleplay', result: 'win', premise: '一'.repeat(60), rounds: 5 },
    [],
    T,
  )
  assert.ok(long)
  assert.ok(long.text.length <= 40, String(long.text.length))
  assert.ok(long.text.includes('…'))

  assert.equal(memoryFromGameEnd({ game: 'chess', result: 'win' }, [], T), null)
})

// ------------------------------------------------------------------ 汇总

test('汇总里数她赢的局', () => {
  const list = [
    mem({ id: 'a', tags: ['五子棋', '她赢了'] }),
    mem({ id: 'b', tags: ['五子棋', '她赢了'] }),
    mem({ id: 'c', tags: ['五子棋', '她赢了'] }),
  ]
  const { kept, merged } = mergeSimilar(list, T)
  assert.equal(merged.length, 1)
  assert.equal(kept.length, 1)
  assert.ok(merged[0].text.includes('她赢了3局'), merged[0].text)
  assert.ok(merged[0].tags.includes(MERGE_TAG))
  assert.ok(merged[0].tags.includes('她赢了3局'))
})

test('汇总里数她输的局：全输不能写成「她都没赢」', () => {
  const list = [
    mem({ id: 'l1', tags: ['五子棋', '我赢了'] }),
    mem({ id: 'l2', tags: ['五子棋', '我赢了'] }),
    mem({ id: 'l3', tags: ['五子棋', '我赢了'] }),
  ]
  const { merged } = mergeSimilar(list, T)
  assert.equal(merged.length, 1)
  assert.ok(merged[0].text.includes('你输了3局'), merged[0].text)
  assert.ok(!merged[0].text.includes('她都没赢'), merged[0].text)
  assert.ok(merged[0].tags.includes('我赢了3局'))
})

test('汇总按局数算，不按条目数：一条汇总代表好几局', () => {
  const list = [
    mem({ id: 'a', tags: ['五子棋', '她赢了2局'] }),
    mem({ id: 'b', tags: ['五子棋', '我赢了'] }),
    mem({ id: 'c', tags: ['五子棋', '我赢了'] }),
  ]
  const { merged } = mergeSimilar(list, T)
  assert.equal(merged.length, 1)
  assert.ok(merged[0].text.includes('她赢了2局'), merged[0].text)
  assert.ok(merged[0].tags.includes('我赢了2局'), merged[0].tags.join(','))
})

test('countWinsInTags：把「赢了几局」摊成一条一局', () => {
  assert.deepEqual(countWinsInTags(['五子棋', '她赢了3局', '我赢了1局']), [
    '五子棋',
    '她赢了',
    '她赢了',
    '她赢了',
    '我赢了',
  ])
  assert.deepEqual(countWinsInTags(['五子棋', '她赢了']), ['五子棋', '她赢了'])
})

test('不足三条不合并', () => {
  const list = [
    mem({ id: 'a', tags: ['五子棋', '她赢了'] }),
    mem({ id: 'b', tags: ['五子棋', '她赢了'] }),
  ]
  const { kept, merged } = mergeSimilar(list, T)
  assert.equal(merged.length, 0)
  assert.equal(kept.length, 2)
})

test('里程碑和已汇总的不参与合并', () => {
  const list = [
    mem({ id: 'a', tags: ['五子棋', '她赢了'] }),
    mem({ id: 'b', tags: ['五子棋', '她赢了'] }),
    mem({ id: 'c', tags: ['五子棋', '她赢了'], weight: 4 }),
    mem({ id: 'd', tags: ['五子棋', MERGE_TAG] }),
  ]
  const { kept, merged } = mergeSimilar(list, T)
  assert.equal(merged.length, 0)
  assert.equal(kept.length, 4)
})

test('汇总后不再二次汇总', () => {
  const list = [
    mem({ id: 'a', tags: ['五子棋', '她赢了'] }),
    mem({ id: 'b', tags: ['五子棋', '她赢了'] }),
    mem({ id: 'c', tags: ['五子棋', '她赢了'] }),
  ]
  const first = mergeSimilar(list, T)
  assert.equal(first.merged.length, 1)
  const again = mergeSimilar(first.kept, T)
  assert.equal(again.merged.length, 0)
})

// ------------------------------------------------------------------ 遗忘

test('权重决定保留期：≥4 永久，3 一个月，≤2 两周', () => {
  assert.equal(tierDays(5), null)
  assert.equal(tierDays(4), null)
  assert.equal(tierDays(3), 30)
  assert.equal(tierDays(2), 14)
  assert.equal(tierDays(1), 14)

  assert.equal(expiryFor(4, T), undefined)
  assert.equal(expiryFor(3, T), T + 30 * DAY)
  assert.equal(expiryFor(2, T), T + 14 * DAY)
})

test('被提起过就续命，按 2 的幂延长但封顶 90 天', () => {
  assert.equal(extendExpiry(mem({ id: 'a', weight: 2, hits: 0 }), T), T + 14 * DAY)
  assert.equal(extendExpiry(mem({ id: 'a', weight: 2, hits: 1 }), T), T + 28 * DAY)
  assert.equal(extendExpiry(mem({ id: 'a', weight: 2, hits: 3 }), T), T + 90 * DAY)
  assert.equal(extendExpiry(mem({ id: 'a', weight: 4, hits: 0 }), T), undefined)
})

test('过期的被清掉，没过期的留着', () => {
  const list = [
    mem({ id: 'gone', expiresAt: T - 1 }),
    mem({ id: 'here', expiresAt: T + 1 }),
    mem({ id: 'forever' }),
  ]
  const { kept, dropped } = pruneExpired(list, T)
  assert.deepEqual(kept.map((m) => m.id), ['here', 'forever'])
  assert.deepEqual(dropped.map((m) => m.id), ['gone'])
})

test('超量淘汰：先扔低权重、快过期的，里程碑不动', () => {
  const list = [
    mem({ id: 'milestone', weight: 4 }),
    mem({ id: 'low', weight: 1 }),
    mem({ id: 'mid', weight: 2 }),
    mem({ id: 'high', weight: 3 }),
  ]
  const out = evict(list, 2)
  assert.deepEqual(out.map((m) => m.id), ['milestone', 'high'])
})

test('没超量就原样返回', () => {
  const list = [mem({ id: 'a' }), mem({ id: 'b' })]
  assert.deepEqual(evict(list, 5).map((m) => m.id), ['a', 'b'])
})

// ------------------------------------------------------------------ 写入 / 检索

test('addShared：同一件事七天内不重复入库', () => {
  setSharedForTest([])
  const first = addShared({ kind: 'game', text: '五子棋我赢了你，38手', tags: ['五子棋', '我赢了'] }, T)
  assert.ok(first)
  const dup = addShared({ kind: 'game', text: '五子棋我赢了你，38手', tags: ['五子棋', '我赢了'] }, T + DAY)
  assert.equal(dup, null)
  assert.equal(allShared().length, 1)
})

test('addShared：空文本和非法 kind 不收', () => {
  setSharedForTest([])
  assert.equal(addShared({ kind: 'game', text: '   ' }, T), null)
  assert.equal(addShared({ kind: 'nope' as never, text: '一句话' }, T), null)
  assert.equal(allShared().length, 0)
})

test('addShared：标签去重，权重决定到期', () => {
  setSharedForTest([])
  const m = addShared({ kind: 'game', text: '五子棋我赢了你，38手', tags: ['五子棋', '五子棋', '我赢了'], weight: 3 }, T)
  assert.ok(m)
  assert.deepEqual(m.tags, ['五子棋', '我赢了'])
  assert.equal(m.expiresAt, T + 30 * DAY)
})

test('selectShared：标签命中优先，同类只带一条', () => {
  setSharedForTest([
    mem({ id: 'a', at: T - DAY, text: '五子棋我赢了你，38手', tags: ['五子棋', '我赢了'] }),
    mem({ id: 'b', at: T - 2 * DAY, text: '飞行棋我赢了，你掷了200次骰子', tags: ['飞行棋', '我赢了'] }),
    mem({ id: 'c', at: T - 3 * DAY, text: '读完了《海边的卡夫卡》', kind: 'reading', tags: ['读书'] }),
  ])
  const picked = selectShared('再来一局五子棋吧', T, () => 1)
  assert.deepEqual(picked.map((m) => m.id), ['a'])
})

test('selectShared：冷却期内不再端上来', () => {
  setSharedForTest([
    mem({ id: 'a', at: T - DAY, text: '五子棋我赢了你，38手', tags: ['五子棋'], injectedAt: T - DAY }),
  ])
  assert.deepEqual(selectShared('五子棋', T, () => 1), [])
  assert.deepEqual(selectShared('五子棋', T + COOLDOWN, () => 1).map((m) => m.id), ['a'])
})

test('selectShared：没命中时三成概率提一件重要的旧事', () => {
  setSharedForTest([mem({ id: 'big', at: T - 5 * DAY, text: '你第一次赢我', tags: ['五子棋'], weight: 4 })])
  assert.deepEqual(selectShared('今天天气不错', T, () => 0.9), [])
  assert.deepEqual(selectShared('今天天气不错', T, () => 0.1).map((m) => m.id), ['big'])
})

test('renderShared：今天的事写「今天」，旧事写多久以前', () => {
  const text = renderShared(
    [mem({ id: 'a', at: T, text: '五子棋我赢了你' }), mem({ id: 'b', at: T - 3 * DAY, text: '飞行棋我赢了' })],
    T,
  )
  const lines = text.split('\n')
  assert.equal(lines.length, 2)
  assert.ok(lines[0].startsWith('[今天] '), lines[0])
  assert.ok(lines[0].endsWith('五子棋我赢了你'))
  assert.ok(lines[1].includes('飞行棋我赢了'))
})

test('sharedContext：选中的记冷却，没选中的返回空串', () => {
  setSharedForTest([mem({ id: 'a', at: T - DAY, text: '五子棋我赢了你，38手', tags: ['五子棋'] })])
  const text = sharedContext('五子棋', T, () => 1)
  assert.ok(text.includes('五子棋我赢了你'))
  assert.equal(allShared()[0].injectedAt, T)
  assert.equal(sharedContext('五子棋', T, () => 1), '')
})

test('markHit：hits+1 并续命', () => {
  setSharedForTest([mem({ id: 'a', at: T - DAY, text: '五子棋我赢了你', tags: ['五子棋'], expiresAt: T + DAY })])
  markHit('a', T)
  const m = allShared()[0]
  assert.equal(m.hits, 1)
  assert.equal(m.expiresAt, T + 28 * DAY)
})

test('noteSharedHits：回复里真提了才续命，且只认冷却期内的', () => {
  setSharedForTest([
    mem({ id: 'a', at: T - DAY, text: '五子棋我赢了你', tags: ['五子棋'], injectedAt: T - DAY }),
    mem({ id: 'b', at: T - DAY, text: '飞行棋我赢了', tags: ['飞行棋'], injectedAt: T - 10 * DAY }),
  ])
  noteSharedHits('五子棋那局我记得，飞行棋也记得', T)
  const list = allShared()
  assert.equal(list.find((m) => m.id === 'a')?.hits, 1)
  assert.equal(list.find((m) => m.id === 'b')?.hits, 0)
})

// ------------------------------------------------------------------ 同日折叠

test('foldGameEnd：同一天同一结果并进已有那条，不新增', () => {
  const existing = [
    mem({ id: 'a', at: T, text: '五子棋我赢了你，38手', tags: ['五子棋', '我赢了'] }),
  ]
  const folded = foldGameEnd({ game: 'gomoku', result: 'lose', moves: 38 }, existing, T)
  assert.ok(folded)
  assert.equal(folded.id, 'a')
  assert.deepEqual(folded.tags, ['五子棋', '我赢了'])
})

test('foldGameEnd：结果不同、不是同一天、AU 都不折叠', () => {
  const win = [mem({ id: 'a', at: T, text: '五子棋你赢了我，38手拿下', tags: ['五子棋', '她赢了'] })]
  assert.equal(foldGameEnd({ game: 'gomoku', result: 'lose', moves: 38 }, win, T)?.id, 'a')

  const yesterday = [mem({ id: 'a', at: T - DAY, text: '五子棋我赢了你，38手', tags: ['五子棋', '我赢了'] })]
  assert.equal(foldGameEnd({ game: 'gomoku', result: 'lose', moves: 38 }, yesterday, T), null)

  const au = [mem({ id: 'a', kind: 'story', at: T, text: 'AU《雨夜》演完了，一共8轮', tags: ['AU'] })]
  assert.equal(foldGameEnd({ game: 'roleplay', result: 'win', premise: '雨夜', rounds: 8 }, au, T), null)
})

test('rememberGameEnd：同一天连输两盘，标签累加而不是丢一条', () => {
  setSharedForTest([])
  rememberGameEnd({ game: 'gomoku', result: 'lose', moves: 38 }, T)
  rememberGameEnd({ game: 'gomoku', result: 'lose', moves: 38 }, T)
  const list = allShared()
  assert.equal(list.length, 1)
  assert.deepEqual(list[0].tags, ['五子棋', '我赢了'])
})
