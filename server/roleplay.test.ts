import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  POV_RULE,
  ROLEPLAY_CARDS,
  ROLEPLAY_MAX_ROUNDS,
  parseRoleplayJson,
  roundTypeFor,
  validateRoleplayEnding,
  validateRoleplayOpening,
  validateRoleplayTurn,
} from './roleplay.ts'

test('卡池覆盖多种 AU 世界、关系和类型', () => {
  assert.ok(ROLEPLAY_CARDS.backgrounds.length >= 5)
  assert.ok(ROLEPLAY_CARDS.relationships.length >= 5)
  assert.ok(ROLEPLAY_CARDS.genres.length >= 5)
  assert.equal(ROLEPLAY_MAX_ROUNDS, 4)
})

test('模型输出支持 JSON 围栏并拒绝无效 JSON', () => {
  assert.deepEqual(parseRoleplayJson('```json\n{"ok":true}\n```'), { ok: true })
  assert.throws(() => parseRoleplayJson('not json'))
})

test('JSON 前后夹带说明文字时仍能抠出对象', () => {
  assert.deepEqual(
    parseRoleplayJson('好的，这是本局设定：\n{"ok":true,"note":"含 } 的字符串"}\n还需要调整吗？'),
    { ok: true, note: '含 } 的字符串' },
  )
  assert.throws(() => parseRoleplayJson('{"ok":true,"note":"被截断了'))
})

test('轮型按轮号固定：你出招→他出招→对撞→收尾', () => {
  assert.equal(roundTypeFor(1), 'user')
  assert.equal(roundTypeFor(2), 'char')
  assert.equal(roundTypeFor(3), 'clash')
  assert.equal(roundTypeFor(ROLEPLAY_MAX_ROUNDS), 'final')
})

test('开场只给玩家三个选项（第1轮是她出招）', () => {
  const opening = {
    userRole: '逃亡的公主',
    charRole: '沉默的护卫',
    premise: '天亮前必须离开王城。',
    scene: '宫门即将关闭。',
    prompt: '你打算怎么做？',
    userOptions: ['翻墙', '混入车队', '说服守卫'],
  }
  assert.equal(validateRoleplayOpening(opening), true)
  assert.equal(validateRoleplayOpening({ ...opening, userOptions: ['只剩一个'] }), false)
})

test('下一幕结构随轮型变化：char 轮要明牌行动，clash 轮要暗选', () => {
  const base = {
    beat: '城门后传来脚步声。',
    nextScene: '你们躲进空马车。',
    prompt: '马车即将出发，你要？',
    userOptions: ['藏起来', '跳车', '叫住车夫'],
  }
  assert.equal(validateRoleplayTurn({ ...base, charMove: '掀开车帘确认无人' }, 'char'), true)
  assert.equal(validateRoleplayTurn(base, 'char'), false)

  const clash = {
    ...base,
    charOptions: ['握住你的手', '先下车查看', '把令牌交给你'],
    charChoice: 0,
  }
  assert.equal(validateRoleplayTurn(clash, 'clash'), true)
  assert.equal(validateRoleplayTurn({ ...clash, charOptions: [] }, 'clash'), false)
  assert.equal(validateRoleplayTurn({ ...clash, charChoice: 5 }, 'clash'), false)

  assert.equal(validateRoleplayTurn(base, 'final'), true)
})

test('人称规则：叙述中 char 保持第三人称，选项禁止第一人称', () => {
  assert.match(POV_RULE, /第三人称/)
  assert.match(POV_RULE, /禁止用“我”指代该角色/)
  assert.match(POV_RULE, /userOptions/)
  assert.match(POV_RULE, /charOptions\/charChoice/)
  assert.match(POV_RULE, /roast/)
})

test('结局必须包含戏内结局和戏外吐槽', () => {
  assert.equal(
    validateRoleplayEnding({
      beat: '你们冲出城门。',
      ending: '天亮时，你们已走上南方的官道。',
      roast: '你刚刚还想和守卫讲道理，胆子倒是不小。',
    }),
    true,
  )
  assert.equal(validateRoleplayEnding({ beat: '完了', ending: '', roast: '笑你' }), false)
})
