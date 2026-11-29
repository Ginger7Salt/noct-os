import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAIL_DESCRIBERS,
  MAIL_KIND,
  journalActionPart,
  journalGameEndPart,
  payloadOf,
  str,
} from './describers.ts'
import type { DescribeContext } from './describers.ts'

// 注册表本身是纯函数表：这里只测「同一件事在信里 / 日记里分别怎么说」，
// 装配（去重、排期）在 mail-topics.test.ts，落盘在 journal.test.ts。

const EMPTY: DescribeContext = { finishedGames: new Set() }

function mail(kind: string, payload: Record<string, unknown>, ctx: DescribeContext = EMPTY) {
  const d = MAIL_DESCRIBERS[kind]
  assert.ok(d, `来信注册表里应有 ${kind}`)
  return d(payload, ctx)
}

test('来信：一局打完的说法，含结果与不认识的兜底', () => {
  assert.equal(mail('game.end', { game: 'gomoku', result: 'lose' }), '五子棋你输了')
  assert.equal(mail('game.end', { game: 'ludo', result: 'win' }), '飞行棋你赢了')
  assert.equal(mail('game.end', { game: 'quiz', result: 'draw' }), '问答游戏平局')
  assert.equal(mail('game.end', { game: 'gomoku' }), '你们下了局五子棋')
  assert.equal(mail('game.end', { game: 'chess', result: 'win' }), null, '没登记的游戏不进素材')
})

test('来信：AU 故事按回合数说，没有回合数就说编完啦', () => {
  assert.equal(mail('game.end', { game: 'roleplay', rounds: 12 }), '一起编的 AU 故事（12 回合）')
  assert.equal(mail('game.end', { game: 'roleplay' }), '一起编的 AU 故事（编完啦）')
  assert.equal(mail('game.end', { game: 'roleplay', rounds: 0 }), '一起编的 AU 故事（编完啦）')
})

test('来信：没打完的局才说「正下着」，打完的不再说', () => {
  assert.equal(mail('game.start', { game: 'gomoku' }), '你们正下着五子棋')
  const ctx: DescribeContext = { finishedGames: new Set(['gomoku']) }
  assert.equal(mail('game.start', { game: 'gomoku' }, ctx), null)
  assert.equal(mail('game.start', { game: 'ludo' }, ctx), '你们正下着飞行棋')
  assert.equal(mail('game.start', { game: 'chess' }), null)
})

test('来信：他做的事各说各的，缺内容就不提', () => {
  assert.equal(mail('action.memo_write', { body: '买花' }), '他写了条备忘：买花')
  assert.equal(mail('action.calendar_add', { title: '看展' }), '他记了个日程：看展')
  assert.equal(mail('action.fact_write', { text: '她不吃香菜' }), '他记下了一件事：她不吃香菜')
  assert.equal(mail('action.photo', { caption: '楼下的猫' }), '他拍了张照片：楼下的猫')
  assert.equal(mail('action.memo_write', { body: '   ' }), null)
  assert.equal(mail('action.photo', {}), null)
})

test('来信：了结事情、翻旧账这类账本动作故意不登记', () => {
  for (const kind of ['action.loop_close', 'action.recall', 'action.gated', 'chat.turn']) {
    assert.equal(MAIL_DESCRIBERS[kind], undefined, `${kind} 不该出现在来信素材里`)
  }
})

test('来信：game 的开始和结束归成同一类，好去重', () => {
  assert.equal(MAIL_KIND['game.start'], 'game')
  assert.equal(MAIL_KIND['game.end'], 'game')
  assert.equal(MAIL_KIND['journal.diary'], 'journal')
  assert.equal(MAIL_KIND['journal.dream'], 'journal')
  assert.equal(MAIL_KIND['action.memo_write'], undefined)
})

test('来信：日记和梦的说法沿用旧 mailExtras 的措辞，没有标题就不进素材', () => {
  assert.equal(mail('journal.diary', { title: '深夜的厨房', day: '2026-11-04' }), '你写了篇日记：深夜的厨房')
  assert.equal(mail('journal.dream', { title: '会飞的阳台' }), '你昨晚做了个梦：会飞的阳台')
  assert.equal(mail('journal.diary', { title: '  带空格  ' }), '你写了篇日记：带空格')
  assert.equal(mail('journal.diary', { day: '2026-11-04' }), null, '没标题不进素材')
  assert.equal(mail('journal.dream', {}), null)
})

test('日记：动作的说法和信里不一样，认不出的也有兜底', () => {
  assert.equal(journalActionPart('memo_write', { text: '买花' }), '记了条备忘「买花」')
  assert.equal(journalActionPart('photo', { caption: '猫' }), '画了张画给她「猫」')
  assert.equal(journalActionPart('sweep_floor', {}), '做了个sweep_floor的动作')
  assert.equal(journalActionPart('memo_write', undefined), '记了条备忘')
})

test('日记：内容取 payload 里第一个字符串，太长截断', () => {
  const long = '一'.repeat(60)
  assert.equal(journalActionPart('fact_write', { count: 3, text: long }), `记下了一件关于她的事「${'一'.repeat(40)}」`)
  assert.equal(journalActionPart('fact_write', { text: '她喜欢桂花', n: 1 }), '记下了一件关于她的事「她喜欢桂花」')
})

test('日记：游戏叫法和结果说法走日记自己的口径', () => {
  assert.equal(journalGameEndPart({ game: 'gomoku', result: 'win' }), '五子棋（她赢了）')
  assert.equal(journalGameEndPart({ game: 'gomoku', result: 'lose' }), '五子棋（我赢了）')
  assert.equal(journalGameEndPart({ game: 'quiz', result: 'quit' }), '问答（中途停了）')
  assert.equal(journalGameEndPart({ game: 'roleplay', result: 'draw' }), 'AU（下成平局）')
  assert.equal(journalGameEndPart({ game: 'chess', result: 'win' }), '游戏（她赢了）')
  assert.equal(journalGameEndPart({}), '游戏（打完了）')
})

test('payloadOf / str：什么怪形状都收得住', () => {
  assert.deepEqual(payloadOf(undefined), {})
  assert.deepEqual(payloadOf(null), {})
  assert.deepEqual(payloadOf('x'), {})
  assert.deepEqual(payloadOf([1, 2]), {})
  assert.deepEqual(payloadOf({ a: 1 }), { a: 1 })
  assert.equal(str('  买花 '), '买花')
  assert.equal(str(3), '')
  assert.equal(str(undefined), '')
})
