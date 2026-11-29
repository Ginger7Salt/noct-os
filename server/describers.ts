/**
 * 事件「怎么开口提」的注册表。
 *
 * 同一件事，不同场合的说法不一样：来信里是「他写了条备忘：买花」，日记里是
 * 「记了条备忘「买花」」；连下棋的称呼都不统一（信里叫「问答游戏」，日记里叫「问答」）。
 * 以前这些说法散在 mail-topics.ts 和 journal.ts 各自的 if 链和标签表里，新增一种
 * 事件要挨个文件去改。这里收拢成一处：
 *
 *   - 来信口径：MAIL_DESCRIBERS（kind → 一句话素材；不值得提的返回 null）
 *   - 日记口径：journalActionPart / journalGameEndPart（永远有说法，认不出的用兜底文案）
 *
 * 新增事件类型时：在对应口径登记一条即可，消费方（来信、日记）不用改。
 * 纯模块：零依赖、不读数据，事件从参数进来，方便单测。
 */

/** 事件流里的 payload 可能是任何形状（甚至没有），统一收成对象再取值 */
export function payloadOf(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

export function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

// ────────────────────────── 来信口径 ──────────────────────────

/** 信里怎么称呼各种局（和日记口径的叫法故意不一样，信里要说得完整些） */
const GAME_LABEL: Record<string, string> = {
  gomoku: '五子棋',
  ludo: '飞行棋',
  battleship: '海战棋',
  quiz: '问答游戏',
  roleplay: 'AU 故事',
}

/** 事件流的 result 是「对她而言」：win = 她赢了，lose = 他赢了 */
const RESULT_TEXT: Record<string, string> = {
  win: '你赢了',
  lose: '你输了',
  draw: '平局',
  quit: '中途退出',
}

export interface DescribeContext {
  /** 新鲜期内打完的局（game.end 里的 game）；打完的局不再说「正在下」 */
  finishedGames: ReadonlySet<string>
}

export type MailDescriber = (
  payload: Record<string, unknown>,
  ctx: DescribeContext,
) => string | null

/** 素材归类：来信按这个分组，game 类的 start / end 归成同一类好去重 */
export const MAIL_KIND: Record<string, string> = {
  'game.end': 'game',
  'game.start': 'game',
  'journal.diary': 'journal',
  'journal.dream': 'journal',
}

function describeGameEnd(payload: Record<string, unknown>): string | null {
  const game = str(payload.game)
  const label = GAME_LABEL[game]
  if (!label) return null
  if (game === 'roleplay') {
    const rounds = Number(payload.rounds)
    return `一起编的 AU 故事（${Number.isFinite(rounds) && rounds > 0 ? `${rounds} 回合` : '编完啦'}）`
  }
  // 素材要短：越短越准，「你们上次下五子棋那局你输了」这种长句拿去比对必然误判
  const result = RESULT_TEXT[str(payload.result)]
  return result ? `${label}${result}` : `你们${GAME_VERB[game] ?? '下了局'}${label}`
}

/** 棋类「下」，海战棋习惯说「打」，混在一起会读出「下了局海战棋」这种别扭话。 */
const GAME_VERB: Record<string, string> = {
  battleship: '玩了局',
}

const GAME_PROGRESS: Record<string, string> = {
  battleship: '你们正打着',
}

function describeGameStart(payload: Record<string, unknown>, ctx: DescribeContext): string | null {
  const game = str(payload.game)
  const label = GAME_LABEL[game]
  if (!label || ctx.finishedGames.has(game)) return null
  return `${GAME_PROGRESS[game] ?? '你们正下着'}${label}`
}

function mailAction(payload: Record<string, unknown>, field: string, prefix: string): string | null {
  const v = str(payload[field])
  return v ? `${prefix}${v}` : null
}

/**
 * 来信的事件注册表：kind → 一句话素材，没有登记 = 不进素材。
 * loop_close / recall 是他自己账本上的动作，写进信里像汇报工作，所以故意不登记。
 */
export const MAIL_DESCRIBERS: Record<string, MailDescriber> = {
  'game.end': (payload) => describeGameEnd(payload),
  'game.start': (payload, ctx) => describeGameStart(payload, ctx),
  'action.memo_write': (payload) => mailAction(payload, 'body', '他写了条备忘：'),
  'action.calendar_add': (payload) => mailAction(payload, 'title', '他记了个日程：'),
  'action.fact_write': (payload) => mailAction(payload, 'text', '他记下了一件事：'),
  'action.photo': (payload) => mailAction(payload, 'caption', '他拍了张照片：'),
  // 日记/梦境是他自己的事，信里对着她说「你」；措辞沿用旧 mailExtras()，改动会让素材口径漂移
  'journal.diary': (payload) => mailAction(payload, 'title', '你写了篇日记：'),
  'journal.dream': (payload) => mailAction(payload, 'title', '你昨晚做了个梦：'),
}

// ────────────────────────── 日记口径 ──────────────────────────

/** 日记里对动作的叫法：新增动作类型在这里登记一句，日记就能提到它 */
const JOURNAL_ACTION_LABEL: Record<string, string> = {
  memo_write: '记了条备忘',
  calendar_add: '加了个日程',
  fact_write: '记下了一件关于她的事',
  loop_close: '了结了一件事',
  photo: '画了张画给她',
  recall: '收回了一句说错的话',
}

const JOURNAL_GAME_LABEL: Record<string, string> = {
  gomoku: '五子棋',
  ludo: '飞行棋',
  battleship: '海战棋',
  quiz: '问答',
  roleplay: 'AU',
}

/**
 * 日记是他自己写的，人称是「我 / 她」：result 对她而言，翻过来就是他的口吻。
 * 以前 lose 写成「你赢了」，日记里读出来成了「五子棋（你赢了）」——她输的局记成她赢。
 */
const JOURNAL_GAME_RESULT_LABEL: Record<string, string> = {
  win: '她赢了',
  lose: '我赢了',
  draw: '下成平局',
  quit: '中途停了',
}

/** 日记里一条动作的样子：记了条备忘「买花」。取 payload 里第一个字符串当内容，认不出的动作也有兜底说法 */
export function journalActionPart(kind: string, payload: unknown): string {
  const label = JOURNAL_ACTION_LABEL[kind] ?? `做了个${kind}的动作`
  const text = Object.values(payloadOf(payload)).find((v) => typeof v === 'string')
  return typeof text === 'string' ? `${label}「${text.slice(0, 40)}」` : label
}

/** 日记里一局游戏的样子：五子棋（我赢了）。认不出的游戏和结果都走兜底文案 */
export function journalGameEndPart(payload: unknown): string {
  const p = payloadOf(payload) as { game?: string; result?: string }
  const label = JOURNAL_GAME_LABEL[p.game ?? ''] ?? '游戏'
  const res = JOURNAL_GAME_RESULT_LABEL[p.result ?? ''] ?? '打完了'
  return `${label}（${res}）`
}
