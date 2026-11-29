import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  decideResult,
  parseBlindAnswers,
  parseQuestionPack,
  shuffleOptions,
} from './quiz.ts'

test('parseQuestionPack：正常 JSONL 全部收下', () => {
  const raw = [
    '{"prompt":"她最喜欢喝什么？","options":["奶茶","美式","白开水","可乐"],"correct":0}',
    '{"prompt":"她养了几只猫？","options":["一只","两只","没养","三只"],"correct":1}',
  ].join('\n')
  const pack = parseQuestionPack(raw)
  assert.equal(pack.length, 2)
  assert.equal(pack[0].prompt, '她最喜欢喝什么？')
  assert.equal(pack[1].correct, 1)
})

test('parseQuestionPack：脏行、缺字段、选项数不对、下标越界都丢掉', () => {
  const raw = [
    '这不是 JSON',
    '{"prompt":"缺选项"}',
    '{"prompt":"两个选项","options":["对","错"],"correct":0}',
    '{"prompt":"六个选项","options":["1","2","3","4","5","6"],"correct":0}',
    '{"prompt":"下标越界","options":["a","b","c"],"correct":3}',
    '{"prompt":"下标负数","options":["a","b","c"],"correct":-1}',
    '{"prompt":"选项重复","options":["a","a","b"],"correct":0}',
    '{"prompt":"正常题","options":["a","b","c"],"correct":2}',
  ].join('\n')
  const pack = parseQuestionPack(raw)
  assert.equal(pack.length, 1)
  assert.equal(pack[0].prompt, '正常题')
})

test('parseQuestionPack：重复题干只留一题', () => {
  const line = '{"prompt":"重复题","options":["a","b","c"],"correct":0}'
  assert.equal(parseQuestionPack(`${line}\n${line}`).length, 1)
})

test('parseQuestionPack：代码围栏里的行也能解析', () => {
  const raw = [
    '```json',
    '{"prompt":"围栏题","options":["a","b","c"],"correct":1}',
    '```',
  ].join('\n')
  assert.equal(parseQuestionPack(raw).length, 1)
})

test('shuffleOptions：同种子可重放，正确答案跟着挪位', () => {
  const q = { prompt: 'p', options: ['A', 'B', 'C', 'D'], correct: 2 }
  const a = shuffleOptions(q, 'seed-x')
  const b = shuffleOptions(q, 'seed-x')
  assert.deepEqual(a, b)
  assert.equal(a.options[a.correct], 'C')
  assert.deepEqual([...a.options].sort(), ['A', 'B', 'C', 'D'])
})

test('shuffleOptions：不同种子会打乱顺序', () => {
  const q = { prompt: 'p', options: ['A', 'B', 'C', 'D'], correct: 0 }
  const results = new Set<string>()
  for (let i = 0; i < 20; i++) {
    const s = shuffleOptions(q, `seed-${i}`)
    assert.equal(s.options[s.correct], 'A')
    results.add(s.options.join(''))
  }
  assert.ok(results.size > 1)
})

test('parseBlindAnswers：解析「题号|选项」，容忍分隔符变体', () => {
  const map = parseBlindAnswers('1|0\n2｜3\n3. 1\n4、2\n5：0\n垃圾行')
  assert.equal(map.get(1), 0)
  assert.equal(map.get(2), 3)
  assert.equal(map.get(3), 1)
  assert.equal(map.get(4), 2)
  assert.equal(map.get(5), 0)
  assert.equal(map.size, 5)
})

test('parseBlindAnswers：同题号只留第一个答案', () => {
  const map = parseBlindAnswers('1|0\n1|2')
  assert.equal(map.get(1), 0)
})

test('decideResult：≥80% 赢、≤40% 输、中间平', () => {
  assert.equal(decideResult(5, 5), 'win')
  assert.equal(decideResult(4, 5), 'win')
  assert.equal(decideResult(3, 5), 'draw')
  assert.equal(decideResult(2, 5), 'lose')
  assert.equal(decideResult(0, 5), 'lose')
  assert.equal(decideResult(0, 0), 'lose')
})
