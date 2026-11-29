import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 事故复盘：首页留言写了「晚上去馆子」，可那天没有真日程、行程里也没这件事，
// 等于替他许了一个他自己都不知道的约。这里只测止血的两条纯逻辑：
// commitmentGuard（没真日程 → 禁止许诺时间地点）和 pickTheme（没真日程 → 不抽「约事」主题）。
// 生成链路本身要调模型，按项目惯例不做单测。
const sandbox = mkdtempSync(join(tmpdir(), 'noct-os-memo-'))
process.chdir(sandbox)
mkdirSync(join(sandbox, 'data'), { recursive: true })

const NOW = new Date(2026, 10, 5, 21, 30)
const DAY = '2026-11-05'
const DAY_START = new Date(2026, 10, 5, 0, 0).getTime()
const H = 3_600_000

const realPlan = {
  day: DAY,
  createdAt: DAY_START,
  dayStart: DAY_START,
  wakeAt: DAY_START + 10 * H,
  sleepAt: DAY_START + 26 * H,
  // 注意：心情为「平常的一天」会被 normalizePlan 认成兜底日程，这里要避开
  mood: '周二，店里事不多',
  slots: [
    { start: DAY_START + 20 * H, end: DAY_START + 22 * H, title: '晚上打烊前盘账', busy: true },
  ],
}

/**
 * agent.ts 把状态缓存在模块里，改文件不会被已加载的实例看见；
 * 每个场景带不同的 query 重新 import，拿到一份干净的模块状态。
 */
async function guardFor(dayPlan: unknown, seed: string) {
  writeFileSync(join(sandbox, 'data', 'agent.json'), JSON.stringify({ dayPlan }), 'utf8')
  const mod = await import(`./agent.ts?case=${seed}`)
  return mod.commitmentGuard(NOW) as string
}

test('commitmentGuard：没有日程 → 上禁令', async () => {
  const g = await guardFor(null, 'none')
  assert.ok(g.includes('不要许诺具体的时间或地点'))
  assert.ok(g.includes('晚上去馆子'))
})

test('commitmentGuard：兜底日程 → 同样上禁令', async () => {
  const g = await guardFor({ ...realPlan, fallback: true }, 'fallback')
  assert.ok(g.includes('不要许诺具体的时间或地点'))
})

test('commitmentGuard：真日程 → 不设限', async () => {
  assert.equal(await guardFor(realPlan, 'real'), '')
})

test('pickTheme：没真日程时抽不到「约事」主题', async () => {
  const { pickTheme } = await import('./memo.ts')
  for (let i = 0; i < 50; i++) {
    const t = pickTheme(false, () => i / 50)
    assert.ok(!/约一件|今天或晚上/.test(t), `不该抽到：${t}`)
  }
})

test('pickTheme：有真日程时主题池保持原样', async () => {
  const { pickTheme } = await import('./memo.ts')
  const seen = new Set<string>()
  for (let i = 0; i < 7; i++) seen.add(pickTheme(true, () => i / 7))
  assert.ok([...seen].some((t) => /约一件/.test(t)))
})

test('rankFacts：和查询无关的事实排到后面，不再霸占开头', async () => {
  const { rankFacts } = await import('./retriever.ts')
  const now = Date.now()
  const facts = [
    { id: 'a', text: '用户觉得下棋比看书更好玩', category: 'pref' as const, createdAt: now, updatedAt: now },
    { id: 'b', text: '用户觉得看书很难', category: 'pref' as const, createdAt: now, updatedAt: now },
    { id: 'c', text: '用户今天加班到很晚', category: 'work' as const, createdAt: now, updatedAt: now },
  ]
  const ranked = rankFacts('今天加班累不累，早点睡', facts)
  assert.equal(ranked[0].id, 'c')
})

test('rankFacts：查询为空时只留常驻分类，不制造虚假相关性', async () => {
  const { rankFacts } = await import('./retriever.ts')
  const now = Date.now()
  const facts = [
    { id: 'a', text: '用户觉得下棋比看书更好玩', category: 'pref' as const, createdAt: now, updatedAt: now },
    { id: 'b', text: '用户觉得看书很难', category: 'pref' as const, createdAt: now, updatedAt: now },
    { id: 'c', text: '用户叫小满', category: 'identity' as const, createdAt: now, updatedAt: now },
  ]
  assert.deepEqual(rankFacts('', facts).map((f) => f.id), ['c'])
})

test('rankFacts：相关事实按重合度排序，无关的被筛掉', async () => {
  const { rankFacts } = await import('./retriever.ts')
  const now = Date.now()
  const facts = [
    { id: 'a', text: '用户觉得下棋比看书更好玩', category: 'pref' as const, createdAt: now, updatedAt: now },
    { id: 'b', text: '用户喜欢下棋', category: 'pref' as const, createdAt: now, updatedAt: now },
    { id: 'c', text: '用户今天加班到很晚', category: 'work' as const, createdAt: now, updatedAt: now },
  ]
  const ranked = rankFacts('下棋和看书哪个好玩', facts)
  // a 命中 3 个二元组（下棋/看书/好玩），b 只命中 1 个（下棋），c 命中 0 个
  assert.deepEqual(ranked.map((f) => f.id), ['a'])
  // 门槛是 2：只撞上 1 个二元组不算「有关」，这正是棋/书偏置的来源
  assert.equal(rankFacts('陪我下棋吧', facts).length, 0)
})

test('rankFacts：常驻分类不受相关性门槛约束，永远留下', async () => {
  const { rankFacts } = await import('./retriever.ts')
  const now = Date.now()
  const facts = [
    { id: 'a', text: '用户觉得下棋比看书更好玩', category: 'pref' as const, createdAt: now, updatedAt: now },
    { id: 'b', text: '用户叫小满', category: 'identity' as const, createdAt: now, updatedAt: now },
    { id: 'c', text: '答应过周末陪她去看海', category: 'promise' as const, createdAt: now, updatedAt: now },
  ]
  const ranked = rankFacts('今天加班好累', facts)
  assert.deepEqual(ranked.map((f) => f.id).sort(), ['b', 'c'])
})

// ---------------------------------------------------------------------------
// 留言排班：以前是每天必有一句，19 天 19 条，主题池只有 7 个，必然滑回
// 被子/发顶/黑咖啡/下棋那几个画面。现在按「昨天留没留」决定今天留不留。
// ---------------------------------------------------------------------------

const EVENTS = join(sandbox, 'data', 'events.jsonl')

/** 把事件流重置成「只在 at 这些时刻留过言」 */
function seedMemos(ats: number[]) {
  writeFileSync(EVENTS, ats.map((at) => JSON.stringify({ at, kind: 'memo.created', payload: { body: 'x' } }) + '\n').join(''), 'utf8')
}

const NOON = new Date(2026, 10, 5, 12, 0).getTime()
const YESTERDAY_NOON = new Date(2026, 10, 4, 12, 0).getTime()
const TWO_DAYS_AGO = new Date(2026, 10, 3, 12, 0).getTime()

test('shouldWriteMemo：昨天留过 → 今天歇一天', async () => {
  const { shouldWriteMemo } = await import('./memo.ts')
  seedMemos([YESTERDAY_NOON])
  // 随机源给 0（必写）也不该写：昨天写过就是硬性不写
  assert.equal(shouldWriteMemo(NOON, () => 0), false)
})

test('shouldWriteMemo：昨天没留 → 今天按概率写', async () => {
  const { shouldWriteMemo, MEMO_CHANCE_AFTER_GAP } = await import('./memo.ts')
  seedMemos([TWO_DAYS_AGO])
  assert.equal(shouldWriteMemo(NOON, () => 0), true)
  assert.equal(shouldWriteMemo(NOON, () => 0.999), false)
  assert.ok(MEMO_CHANCE_AFTER_GAP > 0 && MEMO_CHANCE_AFTER_GAP < 1)
})

test('shouldWriteMemo：从没留过 → 按概率写', async () => {
  const { shouldWriteMemo } = await import('./memo.ts')
  seedMemos([])
  assert.equal(shouldWriteMemo(NOON, () => 0), true)
})

test('shouldWriteMemo：只看昨天，前天写过不算', async () => {
  const { shouldWriteMemo } = await import('./memo.ts')
  seedMemos([TWO_DAYS_AGO])
  assert.equal(shouldWriteMemo(NOON, () => 0), true)
})

test('shouldWriteMemo：今天已经写过不影响今天的判断（幂等）', async () => {
  const { shouldWriteMemo } = await import('./memo.ts')
  seedMemos([YESTERDAY_NOON, NOON])
  assert.equal(shouldWriteMemo(NOON, () => 0), false)
})

// ---------------------------------------------------------------------------
// 素材闸门：排班降下来只解决「写得太勤」，解决不了「没话找话」。
// 今天日程空、最近也没聊过什么的时候，模型只能回去翻旧画面，那就干脆不写。
// ---------------------------------------------------------------------------

const AGENT = join(sandbox, 'data', 'agent.json')

/** 写一份 agent.json 并拿一份干净的 agent 模块（状态缓存在模块里） */
async function agentWith(state: Record<string, unknown>, seed: string) {
  writeFileSync(AGENT, JSON.stringify(state), 'utf8')
  return import(`./agent.ts?case=${seed}`)
}

// 素材闸门本身是纯函数，直接喂对象测，不碰 agent.ts 的模块缓存
const { hasFreshMaterialIn } = await import('./memo.ts')
const NOW_MS = NOW.getTime()

test('hasFreshMaterial：真日程有安排 → 有素材', async () => {
  const agent = await agentWith({ dayPlan: realPlan }, 'material-plan')
  assert.equal(hasFreshMaterialIn({ plan: agent.todayPlan(NOW), openLoops: [], recent: [] }, NOW_MS), true)
})

test('hasFreshMaterial：兜底日程不算素材', async () => {
  // 心情换成兜底日程那句固定文案，normalizePlan 才会把它认成 fallback
  const agent = await agentWith(
    { dayPlan: { ...realPlan, mood: '平常的一天', fallback: true } },
    'material-fallback',
  )
  const plan = agent.todayPlan(NOW)
  assert.equal(plan?.fallback, true)
  assert.equal(hasFreshMaterialIn({ plan, openLoops: [], recent: [] }, NOW_MS), false)
})

test('hasFreshMaterial：日程空但她说了一句像样的话 → 有素材', () => {
  assert.equal(
    hasFreshMaterialIn(
      {
        plan: null,
        openLoops: [],
        recent: [
          { role: 'user', content: '今天面试完啦，感觉还行' },
          { role: 'assistant', content: '面完就好' },
        ],
      },
      NOW_MS,
    ),
    true,
  )
})

test('hasFreshMaterial：只有「嗯」「在」这种短句 → 不算素材', () => {
  assert.equal(
    hasFreshMaterialIn(
      {
        plan: null,
        openLoops: [],
        recent: [
          { role: 'user', content: '嗯' },
          { role: 'assistant', content: '在' },
        ],
      },
      NOW_MS,
    ),
    false,
  )
})

test('hasFreshMaterial：还有没过期的心结 → 有素材', () => {
  const loop = {
    id: 'loop-1',
    text: '说好这周末一起去新开的那家面馆',
    dueAt: NOW_MS + 2 * 86_400_000,
    createdAt: NOW_MS - 86_400_000,
    expiresAt: NOW_MS + 3 * 86_400_000,
    nudged: 0,
    nudge: true,
  }
  assert.equal(hasFreshMaterialIn({ plan: null, openLoops: [loop], recent: [] }, NOW_MS), true)
})

test('hasFreshMaterial：心结过期了 → 不算素材', () => {
  const loop = {
    id: 'loop-2',
    text: '说好这周末一起去新开的那家面馆',
    dueAt: NOW_MS - 2 * 86_400_000,
    createdAt: NOW_MS - 5 * 86_400_000,
    expiresAt: NOW_MS - 86_400_000,
    nudged: 0,
    nudge: true,
  }
  assert.equal(hasFreshMaterialIn({ plan: null, openLoops: [loop], recent: [] }, NOW_MS), false)
})

test('hasFreshMaterial：什么都没有 → 不写', () => {
  assert.equal(hasFreshMaterialIn({ plan: null, openLoops: [], recent: [] }, NOW_MS), false)
})
