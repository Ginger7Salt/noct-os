import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * characterContext 的黄金快照（实施计划阶段 1b）。
 *
 * characterContext 是邮件/留言/日记/pulse/测验/agent 六处共用的「非聊天」人设块。
 * 迁到 'character' 场景 provider 前，先把它现在的输出逐字节钉死，迁移后必须原样通过。
 *
 * 与 chat 场景的差异（provider 要如实复刻）：
 * - 好感度取 withCard 合并后的 card.affection（不是 payload.affection）
 * - factsBlock() 不带 query（退化为最近聊天记录）
 * - 无事实时退化的长期记忆措辞不同：「你记得的往事（可以自然地提起，但不要生硬复述）：」
 * - 世界书查询只用 recentChat（不拼本轮用户消息）
 * - 没有时间/日程/loops/信/共同记忆/动作规则/共读/主动这些块
 *
 * 隔离手法同 context.golden.test.ts：chdir 临时目录 + 动态 import + mock Date。
 */

process.env.TZ = 'Asia/Shanghai'
process.chdir(mkdtempSync(join(tmpdir(), 'noct-os-char-golden-')))

const NOW = new Date(2026, 10, 5, 21, 30).getTime()
const DAY_START = new Date(2026, 10, 5).getTime()
const DAY = 86_400_000

const dataDir = join(process.cwd(), 'data')
mkdirSync(dataDir, { recursive: true })

writeFileSync(
  join(dataDir, 'character.json'),
  JSON.stringify(
    {
      name: '阿澈',
      description: '二十四岁，开一家小面馆的老板，话不多但记性好。',
      personality: '表面懒散，实际上把每个人的口味都记得清清楚楚。',
      scenario: '',
      firstMes: '',
      mesExample: '嗯，老样子？\n今天下雨，带伞了没。',
      systemPrompt: '你扮演阿澈，是她交往半年的男朋友。',
      style: '句子短，爱用问句收尾，不发消息语音。',
      avatar: '',
      accent: '#8fb8c9',
      createdAt: DAY_START,
      updatedAt: DAY_START,
    },
    null,
    2,
  ),
  'utf8',
)

writeFileSync(
  join(dataDir, 'agent.json'),
  JSON.stringify(
    {
      openLoops: [],
      retired: [],
      dayPlan: null,
      planAttempts: 0,
      affection: { score: 72, mood: '心情不错', tunedAt: '2026-11-05' },
      recent: [
        { role: 'user', content: '今天面试完啦，感觉还行', createdAt: NOW - 3 * 3_600_000 },
        { role: 'assistant', content: '面完就好，出来吃点什么没', createdAt: NOW - 3 * 3_600_000 + 60_000 },
        { role: 'user', content: '不吃香菜，你记着点', createdAt: NOW - 2 * 3_600_000 },
        { role: 'assistant', content: '记着呢，芝麻也替你养着', createdAt: NOW - 2 * 3_600_000 + 60_000 },
      ],
      anniversaries: [],
      togetherSince: DAY_START - 180 * DAY,
      reasonsToday: [],
      lastUserAt: NOW - 3 * 3_600_000,
      lastSeenAt: NOW - 30 * 60_000,
      lastCharAt: NOW - 3 * 3_600_000,
      lastRead: true,
      sentToday: 0,
      sentDay: '2026-11-05',
      actionsToday: 0,
      recentActionKinds: [],
      sentMessages: [],
      nextThinkAt: NOW + 30 * 60_000,
      pending: [],
      pushSubs: [],
      lastExtractedAt: NOW - DAY,
      pendingExtract: 0,
    },
    null,
    2,
  ),
  'utf8',
)

writeFileSync(
  join(dataDir, 'facts.json'),
  JSON.stringify(
    {
      facts: [
        {
          id: 'f-1',
          text: '她在找新工作，11 月初面试了一家互联网公司',
          category: 'work',
          createdAt: NOW - 20 * DAY,
          updatedAt: NOW - 2 * DAY,
        },
        {
          id: 'f-2',
          text: '不吃香菜',
          category: 'pref',
          createdAt: NOW - 100 * DAY,
          updatedAt: NOW - 100 * DAY,
        },
        {
          id: 'f-3',
          text: '养了一只橘猫，叫芝麻',
          category: 'person',
          createdAt: NOW - 90 * DAY,
          updatedAt: NOW - 30 * DAY,
        },
      ],
    },
    null,
    2,
  ),
  'utf8',
)

writeFileSync(
  join(dataDir, 'worldbook.json'),
  JSON.stringify(
    {
      entries: [
        {
          id: 'w-1',
          comment: '面馆',
          keys: [],
          content: '阿澈的面馆开在老城区巷口，只卖六样面。',
          constant: true,
          enabled: true,
          order: 10,
          createdAt: DAY_START,
          updatedAt: DAY_START,
        },
        {
          id: 'w-2',
          comment: '面试',
          keys: ['面试'],
          content: '她面试的那家公司做地图产品，她面试的岗位是交互设计。',
          constant: false,
          enabled: true,
          order: 20,
          createdAt: DAY_START,
          updatedAt: DAY_START,
        },
      ],
    },
    null,
    2,
  ),
  'utf8',
)

const { characterContext } = await import('./prompt.ts')

const character = {
  name: '',
  persona: '',
  style: '',
  memory: '（有事实库时这块不该出现）我们是一起逛书店认识的',
  affection: { score: 72, mood: '心情不错' },
}

const SNAPSHOT = join(import.meta.dirname!, '__snapshots__', 'character.golden.txt')

test('黄金快照：characterContext 的输出逐字节钉死（迁 character 场景前后必须一致）', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })

  const output = characterContext(character)
  assert.ok(output.length > 100, '人设块不应为空')

  let expected: string | null = null
  try {
    expected = readFileSync(SNAPSHOT, 'utf8')
  } catch {
    /* 首次运行，快照还不存在 */
  }

  if (process.env.GOLDEN_UPDATE || expected === null) {
    mkdirSync(join(import.meta.dirname!, '__snapshots__'), { recursive: true })
    writeFileSync(SNAPSHOT, output, 'utf8')
    return // 首次生成或显式更新，都视为通过
  }

  assert.equal(output, expected, 'characterContext 输出与黄金快照不一致；若为有意变更，GOLDEN_UPDATE=1 重新生成并 review diff')
})
