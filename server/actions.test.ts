import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_ACTIONS_PER_TURN,
  actionGate,
  dropRepetition,
  makeId,
  parseActions,
  parseWhen,
} from './actions.ts'
import type { CharAction, ParseOptions } from './actions.ts'

const NOW = new Date('2026-01-15T10:00:00').getTime()
const base: ParseOptions = { seed: 'turn-1', now: NOW }

const run = (raw: string, opts: ParseOptions = base) => parseActions(raw, opts)

test('没有标记时原样返回', () => {
  const r = run('今天过得怎么样')
  assert.equal(r.text, '今天过得怎么样')
  assert.equal(r.actions.length, 0)
  assert.equal(r.rejected.length, 0)
})

test('正文完整，标记之后的内容不进正文', () => {
  const r = run('路过花店想起你了\n<<<ACTIONS>>>\nmemo_write|记得买花')
  assert.equal(r.text, '路过花店想起你了')
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].kind, 'memo_write')
  assert.deepEqual(r.actions[0].payload, { kind: 'memo_write', body: '记得买花' })
})

test('标记没有独占一行时当成正文，只抹掉标记', () => {
  const r = run('我刚看到 <<<ACTIONS>>> 这个词，好笑吧\n后面还有话')
  assert.equal(r.actions.length, 0)
  assert.ok(!r.text.includes('<<<'))
  assert.ok(r.text.includes('好笑吧'))
  assert.ok(r.text.includes('后面还有话'))
  assert.deepEqual(r.rejected, ['marker-inline'])
})

test('未知类型静默丢弃，其它动作照常', () => {
  const r = run('好\n<<<ACTIONS>>>\nwallpaper_set|星空\nmemo_write|喝水')
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].kind, 'memo_write')
  assert.ok(r.rejected.some((x) => x.startsWith('unknown-kind')))
})

test('缺参数丢弃', () => {
  const r = run('好\n<<<ACTIONS>>>\nmemo_write|')
  assert.equal(r.actions.length, 0)
  assert.ok(r.rejected.includes('memo_write:empty'))
})

test('备忘录超长被截断而不是丢弃', () => {
  const long = '啊'.repeat(300)
  const r = run(`好\n<<<ACTIONS>>>\nmemo_write|${long}`)
  assert.equal(r.actions.length, 1)
  assert.equal((r.actions[0].payload as { body: string }).body.length, 120)
})

test('过去的日期丢弃，未来保留', () => {
  const past = run('好\n<<<ACTIONS>>>\ncalendar_add|看医生|at=2020-05-01T09:00')
  assert.equal(past.actions.length, 0)
  assert.ok(past.rejected.includes('calendar_add:bad-time'))

  const future = run('好\n<<<ACTIONS>>>\ncalendar_add|看医生|at=2026-01-16T09:00')
  assert.equal(future.actions.length, 1)
  const p = future.actions[0].payload as { at: number; yearly: boolean }
  assert.equal(p.at, new Date(2026, 0, 16, 9, 0, 0, 0).getTime())
  assert.equal(p.yearly, false)
})

test('日程标题超长截断，yearly 可识别', () => {
  const r = run(`好\n<<<ACTIONS>>>\ncalendar_add|${'纪'.repeat(50)}|at=+3d|yearly=1`)
  const p = r.actions[0].payload as { title: string; yearly: boolean }
  assert.equal(p.title.length, 30)
  assert.equal(p.yearly, true)
})

test('相对时间 +2h / +30m / 只写时间', () => {
  assert.equal(parseWhen('+2h', NOW), NOW + 2 * 3_600_000)
  assert.equal(parseWhen('+30m', NOW), NOW + 30 * 60_000)
  const clock = parseWhen('09:30', NOW)
  assert.ok(clock !== null && clock > NOW, '今天 09:30 已过，应顺延到明天')
  assert.equal(parseWhen('+9999d', NOW), null, '超过 90 天丢弃')
  assert.equal(parseWhen('随便什么', NOW), null)
  assert.equal(parseWhen('', NOW), null)
})

test('非法分类退化成 other，合法分类前缀可识别', () => {
  const r = run('好\n<<<ACTIONS>>>\nfact_write|她妹妹叫小雨|cat=personality')
  const p = r.actions[0].payload as { category: string }
  assert.equal(p.category, 'person')

  const bad = run('好\n<<<ACTIONS>>>\nfact_write|她喜欢香菜|cat=xyz')
  assert.equal((bad.actions[0].payload as { category: string }).category, 'other')

  const none = run('好\n<<<ACTIONS>>>\nfact_write|她叫小鱼')
  assert.equal((none.actions[0].payload as { category: string }).category, 'other')
})

test('每轮上限 2 条，多余的丢弃', () => {
  const r = run(
    '好\n<<<ACTIONS>>>\nmemo_write|第一条\nmemo_write|第二条\nmemo_write|第三条\nmemo_write|第四条',
  )
  assert.equal(r.actions.length, MAX_ACTIONS_PER_TURN)
  assert.ok(r.rejected.includes('over-per-turn'))
})

test('budget 可以进一步收紧', () => {
  const r = run('好\n<<<ACTIONS>>>\nmemo_write|第一条\nmemo_write|第二条', { ...base, budget: 1 })
  assert.equal(r.actions.length, 1)
})

test('budget 为 0 时一条都不给', () => {
  const r = run('好\n<<<ACTIONS>>>\nmemo_write|第一条', { ...base, budget: 0 })
  assert.equal(r.actions.length, 0)
})

test('photo 只有说明文字也算合法（占位用）', () => {
  const r = run('好\n<<<ACTIONS>>>\nphoto|今天的晚霞')
  assert.equal(r.actions.length, 1)
  assert.deepEqual(r.actions[0].payload, { kind: 'photo', caption: '今天的晚霞' })
})

test('同一粒种子重复解析得到同样的 id（补发去重的前提）', () => {
  const raw = '好\n<<<ACTIONS>>>\nmemo_write|带伞'
  const a = run(raw)
  const b = run(raw)
  assert.equal(a.actions[0].id, b.actions[0].id)
  assert.equal(makeId('turn-1', 'memo_write', 0), a.actions[0].id)
  assert.notEqual(makeId('turn-2', 'memo_write', 0), a.actions[0].id)
})

test('标记独占一行但后面什么都没有', () => {
  const r = run('好\n<<<ACTIONS>>>')
  assert.equal(r.text, '好')
  assert.equal(r.actions.length, 0)
})

test('动作块里的空行和多余空白不影响解析', () => {
  const r = run('好\n<<<ACTIONS>>>\n\n   memo_write|   带伞   \n\n')
  assert.equal(r.actions.length, 1)
  assert.equal((r.actions[0].payload as { body: string }).body, '带伞')
})

test('位置参数里的等号不会被当成具名参数', () => {
  const r = run('好\n<<<ACTIONS>>>\nmemo_write|储物柜密码是 a=3')
  assert.equal((r.actions[0].payload as { body: string }).body, '储物柜密码是 a=3')
})

test('具名参数写在前面也能对上', () => {
  const r = run('好\n<<<ACTIONS>>>\ncalendar_add|at=+1d|体检')
  const p = r.actions[0].payload as { title: string }
  assert.equal(p.title, '体检')
})

// ---------- 反重复 ----------
const act = (kind: CharAction['kind']): CharAction => ({ id: kind, v: 1, kind, at: NOW, payload: {} as CharAction['payload'] })

test('反重复：最近连着同一种动作时不再落同一种', () => {
  assert.deepEqual(dropRepetition([act('memo_write')], ['memo_write', 'memo_write', 'memo_write', 'memo_write', 'memo_write']), [])
  assert.deepEqual(dropRepetition([act('memo_write')], ['memo_write', 'memo_write']).map((a) => a.kind), ['memo_write'])
  assert.deepEqual(dropRepetition([act('calendar_add')], ['memo_write', 'memo_write']).map((a) => a.kind), ['calendar_add'])
})

test('反重复：最近四条同类时，一轮里的两条同类只放行第一条', () => {
  const out = dropRepetition([act('memo_write'), act('memo_write')], ['calendar_add', 'memo_write', 'memo_write', 'memo_write', 'memo_write'])
  assert.deepEqual(out.map((a) => a.kind), ['memo_write'])
})

test('反重复：中间隔了别的动作就重新计数', () => {
  const out = dropRepetition([act('memo_write')], ['memo_write', 'memo_write', 'calendar_add', 'memo_write', 'memo_write', 'memo_write'])
  assert.deepEqual(out.map((a) => a.kind), ['memo_write'])
})

// ---------- 概率闸门 ----------
test('闸门：同一种子结果确定（重放一致）', () => {
  const a = actionGate('seed-abc', 0.25)
  for (let i = 0; i < 5; i++) assert.equal(actionGate('seed-abc', 0.25), a)
})

test('闸门：概率 0 永不放行，概率 1 永远放行', () => {
  for (let i = 0; i < 50; i++) {
    assert.equal(actionGate(`seed-${i}`, 0), false)
    assert.equal(actionGate(`seed-${i}`, 1), true)
  }
})

test('闸门：不同种子的放行率大致符合概率', () => {
  let pass = 0
  const N = 2000
  for (let i = 0; i < N; i++) if (actionGate(`s-${i}`, 0.25)) pass++
  assert.ok(pass > N * 0.18 && pass < N * 0.32, `放行率异常：${pass}/${N}`)
})

// ---------- 反重复（收紧的 maxStreak） ----------
test('反重复：主动消息用 maxStreak=3，连续三条同类就拦', () => {
  assert.deepEqual(dropRepetition([act('memo_write')], ['memo_write', 'memo_write', 'memo_write'], 3), [])
  assert.deepEqual(dropRepetition([act('memo_write')], ['memo_write', 'memo_write'], 3).map((a) => a.kind), ['memo_write'])
})

// ---------- recall ----------
test('recall：match 关键词解析', () => {
  const r = run('算了\n<<<ACTIONS>>>\nrecall|昨天那件事')
  assert.equal(r.actions.length, 1)
  assert.deepEqual(r.actions[0].payload, { kind: 'recall', match: '昨天那件事' })
})

test('recall：id 优先，非法 id 退回 match', () => {
  const ok = run('x\n<<<ACTIONS>>>\nrecall|id=ab12cd34|关键词')
  assert.deepEqual(ok.actions[0].payload, { kind: 'recall', id: 'ab12cd34', match: '关键词' })
  const bad = run('x\n<<<ACTIONS>>>\nrecall|id=!!|关键词')
  assert.deepEqual(bad.actions[0].payload, { kind: 'recall', match: '关键词' })
})

test('recall：id 和 match 都没有时丢弃', () => {
  const r = run('x\n<<<ACTIONS>>>\nrecall')
  assert.equal(r.actions.length, 0)
})
