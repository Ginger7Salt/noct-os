import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 统一上下文层的黄金快照测试（实施计划阶段 0）。
 *
 * 目的：在 context.ts 重构**之前**把 buildSystemPrompt 的输出逐字节钉死。
 * 之后每个迁移阶段都必须让这份快照原样通过——输出变了，要么是无心之失，
 * 要么得写明理由再更新快照（GOLDEN_UPDATE=1 重新生成，然后 review diff）。
 *
 * 隔离手法沿用 reply-queue.test.ts：先 chdir 到临时目录再动态 import，
 * 所有 data/*.json 都落在沙箱里。时间用 mock.timers 钉死，TZ 固定成
 * Asia/Shanghai（提示词里有大量本地时间渲染，不锁时区快照就没法比）。
 */

process.env.TZ = 'Asia/Shanghai'
process.chdir(mkdtempSync(join(tmpdir(), 'noct-os-golden-')))

// 固定「现在」：2026-11-05（周四）21:30，本地时区。夜行日程还醒着。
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
      openLoops: [
        {
          id: 'loop-1',
          text: '说好这周末一起去新开的那家面馆',
          dueAt: NOW + 2 * DAY,
          createdAt: NOW - DAY,
          expiresAt: NOW + 3 * DAY,
          nudged: 0,
          nudge: true,
        },
      ],
      retired: [{ text: '上周答应帮她抢的演唱会票', retiredAt: NOW - 2 * 3_600_000 }],
      dayPlan: {
        day: '2026-11-05',
        createdAt: DAY_START,
        dayStart: DAY_START,
        wakeAt: DAY_START + 10 * 3_600_000,
        sleepAt: DAY_START + 26 * 3_600_000,
        mood: '难得不赶，慢慢过',
        slots: [
          { start: DAY_START + 10 * 3_600_000, end: DAY_START + 12 * 3_600_000, title: '上午去市场买菜', busy: true },
          { start: DAY_START + 13 * 3_600_000, end: DAY_START + 17 * 3_600_000, title: '下午在店里帮忙', busy: true },
          { start: DAY_START + 20 * 3_600_000, end: DAY_START + 22 * 3_600_000, title: '晚上打烊前盘账', busy: false },
        ],
      },
      planAttempts: 0,
      affection: { score: 72, mood: '心情不错', tunedAt: '2026-11-05' },
      recent: [
        { role: 'user', content: '今天面试完啦，感觉还行', createdAt: NOW - 3 * 3_600_000 },
        { role: 'assistant', content: '面完就好，出来吃点什么没', createdAt: NOW - 3 * 3_600_000 + 60_000 },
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
      sentMessages: [
        { id: 'm-101', text: '面完就好，出来吃点什么没', at: NOW - 3 * 3_600_000 },
        { id: 'm-102', text: '晚上打烊给你带桂花糕', at: NOW - 2 * 3_600_000 },
      ],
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

const { buildSystemPrompt, setLettersProvider, setSharedProvider } = await import('./prompt.ts')

// 信件与共同记忆走 provider 注入（真实实现在 mail/shared-memory，测试里给固定桩，
// 保证快照只反映 prompt.ts 自己的装配逻辑）。
setLettersProvider(() => '[11月3日] 关于你换工作这件事\n纸短，想说的事长。')
setSharedProvider(() => '- 上周末一起下了三盘五子棋，她赢了两盘（weight 3）')

const payload = {
  character: { name: '', persona: '', style: '' },
  memory: '（有事实库时这块不该出现）我们是一起逛书店认识的',
  affection: { score: 72, mood: '心情不错' },
  messages: [
    { role: 'user' as const, content: '今天面试完啦，感觉还行', createdAt: NOW - 3 * 3_600_000 },
    { role: 'assistant' as const, content: '面完就好，出来吃点什么没', createdAt: NOW - 3 * 3_600_000 + 60_000 },
    { role: 'user' as const, content: '还没吃，在等面试结果，有点紧张', createdAt: NOW - 10 * 60_000 },
  ],
  reading: '【共读】你们正在一起读《夜航西飞》，读到第三章，她批注了一句「飞行救了她」。',
  proactive: true,
  pulseReason: '她三小时前说面试完了，一直没回音',
}

const SNAPSHOT = join(import.meta.dirname!, '__snapshots__', 'context.golden.txt')

test('黄金快照：buildSystemPrompt 的输出逐字节钉死（重构前后必须一致）', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })

  const output = buildSystemPrompt(payload)
  assert.ok(output.length > 1000, '提示词不应为空')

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

  assert.equal(output, expected, '提示词输出与黄金快照不一致；若为有意变更，GOLDEN_UPDATE=1 重新生成并 review diff')
})
