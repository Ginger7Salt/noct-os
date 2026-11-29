/**
 * 五子棋的对局状态：棋盘只存在服务端（data/gomoku.json），
 * 客户端只是显示器——这样他「什么时候落的子」由服务端说了算，
 * 关掉网页、换台设备，棋局和他思考的进度都不丢。
 *
 * 节奏（docs/功能路线图.md §3）：她走完后，他有空的场合 1~5 分钟回一手，
 * 忙/睡就等忙完、睡醒再回。调度器每 TICK 检查一次到点没有。
 * 胜负写进事件流（game.start / game.end），日记和战绩页都从那里读。
 */

import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { resolve } from 'node:path'
import { broadcast } from './notify.ts'
import { availability, busyUntil } from './agent.ts'
import { gameEnd, gameStart } from './games.ts'
import { didGameCommentFail, isGameCommentPending, queueGameComment } from './game-chat.ts'
import type { GameChatMessage } from './game-chat.ts'
import {
  CELLS,
  DIRS,
  SIZE,
  aiChooseMove,
  emptyBoard,
  findWin,
  isBoardFull,
  other,
  place,
  scheduleAiMoveAt,
} from './gomoku-engine.ts'
import type { Board, Player } from './gomoku-engine.ts'
import { notify } from './push.ts'

export interface GomokuMove {
  x: number
  y: number
  player: Player
  at: number
}

export type GomokuStatus = 'playing' | 'win' | 'lose' | 'draw' | 'quit'

export interface GomokuGame {
  id: string
  /** 225 个格子，0 空 / 1 她 / 2 他（序列化后的棋盘） */
  board: number[]
  /**
   * 她执哪一方：1 = 她先手，2 = 她后手。先手必然执 1，
   * 所以这个字段同时决定了双方的棋子颜色。旧存档缺这个字段，load 时补成 1。
   */
  herPlayer: Player
  /** 接下来轮到谁 */
  turn: Player
  moves: GomokuMove[]
  /** 他计划落子的时间戳；不是他的回合就为 null */
  aiMoveAt: number | null
  status: GomokuStatus
  winLine: Array<[number, number]> | null
  chat?: GameChatMessage[]
  startedAt: number
  endedAt: number | null
}

interface GomokuState {
  game: GomokuGame | null
}

const FILE = resolve(process.cwd(), 'data', 'gomoku.json')
/** 调度轮询粒度：他落子的时间精度到分钟，20 秒够了 */
const TICK = 20_000

// ------------------------------------------------------------ 存取

function load(): GomokuState {
  try {
    if (!existsSync(FILE)) return { game: null }
    const raw = JSON.parse(readFileSync(FILE, 'utf8')) as GomokuState
    const g = raw?.game
    if (g && (!Array.isArray(g.board) || g.board.length !== CELLS)) return { game: null }
    if (g && g.herPlayer !== 1 && g.herPlayer !== 2) g.herPlayer = 1 // 旧存档：她先手
    return { game: g ?? null }
  } catch {
    return { game: null }
  }
}

let state: GomokuState | null = null

function getState(): GomokuState {
  if (!state) state = load()
  return state
}

function persist() {
  writePrivate(FILE, JSON.stringify(getState(), null, 2))
  broadcast('gomoku')
}

// ------------------------------------------------------------ 查询

export interface GomokuView {
  game: GomokuGame | null
  /** 现在能点棋盘吗 */
  myTurn: boolean
  chatPending: boolean
  chatError: boolean
}

export function gomokuStatus(): GomokuView {
  const g = getState().game
  return {
    game: g,
    myTurn: !!g && g.status === 'playing' && g.turn === herOf(g),
    chatPending: !!g && isGameCommentPending('gomoku', g.id),
    chatError: !!g && didGameCommentFail('gomoku', g.id),
  }
}

/** 她执哪一方（防御性兜底：万一存档缺字段就当她先手） */
function herOf(g: GomokuGame): Player {
  return g.herPlayer === 2 ? 2 : 1
}

/** 他执哪一方 */
function hisOf(g: GomokuGame): Player {
  return other(herOf(g))
}

function toBoard(g: GomokuGame): Board {
  const b = emptyBoard()
  for (let i = 0; i < CELLS; i++) b[i] = g.board[i]
  return b
}

function fromBoard(b: Board): number[] {
  return Array.from(b)
}

// ------------------------------------------------------------ 对局操作

type GomokuResult = { ok: true; view: GomokuView } | { ok: false; error: string }

function view(): GomokuView {
  return gomokuStatus()
}

/** 她开局选边：'me' = 她先手，'him' = 她后手（他先落第一手） */
type GomokuFirst = 'me' | 'him'

/** 开新局。已有没下完的局就直接续上，不覆盖（此时 first 被忽略） */
export function gomokuStart(first: GomokuFirst = 'me'): GomokuResult {
  const s = getState()
  if (s.game && s.game.status === 'playing') return { ok: true, view: view() }
  const now = Date.now()
  const herPlayer: Player = first === 'him' ? 2 : 1
  gameStart('gomoku', { size: SIZE, first: herPlayer === 1 ? 'me' : 'him' })
  s.game = {
    id: `g${now.toString(36)}`,
    board: fromBoard(emptyBoard()),
    herPlayer,
    // 先手永远执 1，所以开局总是轮到 1 号位：她先手就是等她，她后手就是等他
    turn: 1,
    moves: [],
    aiMoveAt: null,
    status: 'playing',
    winLine: null,
    chat: [],
    startedAt: now,
    endedAt: null,
  }
  // 她选后手：他的第一手当场排上日程
  if (herPlayer === 2) {
    s.game.aiMoveAt = scheduleAiMoveAt(
      now,
      availability(new Date(now)),
      busyUntil(new Date(now)),
      `gomoku-delay|${s.game.id}|0`,
    )
  }
  persist()
  queueGomokuComment(
    s.game,
    herPlayer === 1 ? '开局了，你先走' : '开局了，你让我先走',
    'start',
    true,
  )
  return { ok: true, view: view() }
}

/** 她落子。落完立刻算好他什么时候回 */
export function gomokuMove(x: number, y: number): GomokuResult {
  const s = getState()
  const g = s.game
  if (!g || g.status !== 'playing') return { ok: false, error: '现在没有进行中的棋局' }
  const her = herOf(g)
  if (g.turn !== her) return { ok: false, error: '轮到他落了，等等' }
  const board = toBoard(g)
  if (!place(board, x, y, her)) return { ok: false, error: '这个位置已经有子了' }

  const now = Date.now()
  g.board = fromBoard(board)
  g.moves.push({ x, y, player: her, at: now })

  const win = findWin(board, x, y)
  if (win) {
    finish(g, 'win', win, now)
    queueGomokuComment(g, '你落下这一手并连成五子，赢下了本局', `move-${g.moves.length}`, true)
    return { ok: true, view: view() }
  }
  if (isBoardFull(board)) {
    finish(g, 'draw', null, now)
    queueGomokuComment(g, '你落下最后一手，棋盘下满，双方和局', `move-${g.moves.length}`, true)
    return { ok: true, view: view() }
  }

  g.turn = hisOf(g)
  g.aiMoveAt = scheduleAiMoveAt(
    now,
    availability(new Date(now)),
    busyUntil(new Date(now)),
    `gomoku-delay|${g.id}|${g.moves.length}`,
  )
  persist()
  queueGomokuComment(
    g,
    `你在第 ${x + 1} 列、第 ${y + 1} 行落子`,
    `move-${g.moves.length}`,
    hasThreeInARow(board, x, y),
  )
  return { ok: true, view: view() }
}

/** 认输走掉。对她而言记负局（resign 写进 meta，日记里能区分） */
export function gomokuResign(): GomokuResult {
  const s = getState()
  const g = s.game
  if (!g || g.status !== 'playing') return { ok: false, error: '现在没有进行中的棋局' }
  finish(g, 'quit', null, Date.now(), { resign: true })
  queueGomokuComment(g, '你认输了，这局结束了', `resign-${g.moves.length}`, true)
  return { ok: true, view: view() }
}

function finish(
  g: GomokuGame,
  status: Exclude<GomokuStatus, 'playing'>,
  winLine: Array<[number, number]> | null,
  now: number,
  meta?: Record<string, unknown>,
) {
  g.status = status
  g.winLine = winLine
  g.aiMoveAt = null
  g.endedAt = now
  // 事件流的 result 是「对她而言」：她五连=win，他五连=lose
  gameEnd('gomoku', status, { moves: g.moves.length, ...(meta ?? {}) }, now)
  persist()
}

function hasThreeInARow(board: Board, x: number, y: number): boolean {
  const player = board[y * SIZE + x]
  return DIRS.some(([dx, dy]) => {
    let count = 1
    for (const sign of [-1, 1]) {
      let nx = x + dx * sign
      let ny = y + dy * sign
      while (nx >= 0 && nx < SIZE && ny >= 0 && ny < SIZE && board[ny * SIZE + nx] === player) {
        count++
        nx += dx * sign
        ny += dy * sign
      }
    }
    return count >= 3
  })
}

function queueGomokuComment(g: GomokuGame, event: string, eventKey: string, important: boolean, force = false): boolean {
  g.chat ??= []
  const id = g.id
  const her = herOf(g)
  const recentMoves = g.moves.slice(-8).map((move) =>
    `${move.player === her ? '你' : '我'}：${move.x + 1}列${move.y + 1}行`,
  )
  const counts = [
    g.moves.filter((move) => move.player === her).length,
    g.moves.filter((move) => move.player !== her).length,
  ]
  const context = [
    `状态：${g.status === 'playing' ? '进行中' : g.status}`,
    `棋子数：你 ${counts[0]} 枚，我 ${counts[1]} 枚`,
    `接下来：${g.status === 'playing' ? (g.turn === her ? '你落子' : '我落子') : '本局已结束'}`,
    `最近落子：${recentMoves.length ? recentMoves.join('；') : '还没有落子'}`,
  ].join('\n')
  return queueGameComment({
    game: 'gomoku',
    gameId: id,
    eventKey,
    event,
    important,
    force,
    context,
    history: g.chat,
    isCurrent: () => getState().game?.id === id,
    append: (message) => {
      const current = getState().game
      if (!current || current.id !== id) return
      current.chat ??= []
      current.chat.push(message)
      if (current.chat.length > 30) current.chat.splice(0, current.chat.length - 30)
      persist()
    },
  })
}

// ------------------------------------------------------------ 他的一手

/** 到点了就替他落子。返回是否真落了。force=true 时跳过忙/睡的顺延（调试用） */
async function playAiMove(now = Date.now(), force = false): Promise<boolean> {
  const s = getState()
  const g = s.game
  if (!g || g.status !== 'playing' || g.turn !== hisOf(g) || g.aiMoveAt == null) return false
  if (now < g.aiMoveAt) return false

  // 时间到了但他又忙/睡了（比如她落子后他才进入日程里的忙时段）：往后顺延
  const avail = availability(new Date(now))
  if (avail !== 'free' && !force) {
    g.aiMoveAt = scheduleAiMoveAt(
      now,
      avail,
      busyUntil(new Date(now)),
      `gomoku-delay|${g.id}|${g.moves.length}|r${Math.floor(now / TICK)}`,
    )
    persist()
    return false
  }

  const board = toBoard(g)
  const his = hisOf(g)
  const pick = aiChooseMove(board, `gomoku-ai|${g.id}|${g.moves.length}`, his)
  if (pick == null) {
    finish(g, 'draw', null, now)
    queueGomokuComment(g, '我无处可下，这局和棋', `ai-move-${g.moves.length}`, true)
    return true
  }
  const x = pick % SIZE
  const y = Math.floor(pick / SIZE)
  place(board, x, y, his)
  g.board = fromBoard(board)
  g.moves.push({ x, y, player: his, at: now })
  g.turn = herOf(g)
  g.aiMoveAt = null

  const win = findWin(board, x, y)
  if (win) finish(g, 'lose', win, now)
  else if (isBoardFull(board)) finish(g, 'draw', null, now)
  else persist()

  queueGomokuComment(
    g,
    win
      ? `我在第 ${x + 1} 列、第 ${y + 1} 行落子并连成五子，赢下了本局`
      : `我在第 ${x + 1} 列、第 ${y + 1} 行落子`,
    `ai-move-${g.moves.length}`,
    !!win || isBoardFull(board) || hasThreeInARow(board, x, y),
  )

  void notify({
    body: win ? '他赢了。不服就再来一盘。' : '他落子了，轮到你了。',
    tag: 'gomoku',
    url: '/?open=gomoku',
  })
  return true
}

// ------------------------------------------------------------ 调度器

let timer: NodeJS.Timeout | null = null

export function startGomokuScheduler(): void {
  if (timer) return
  const tick = () => {
    playAiMove().catch((e) =>
      console.error('[gomoku] 落子失败：', e instanceof Error ? e.message : e),
    )
  }
  timer = setInterval(tick, TICK)
  timer.unref?.()
  // 启动时补一次：服务停着的时候可能已经过了他的回合时间
  tick()
}

/** 测试/调试用：假装到点，立刻让他落一手（无视忙/睡） */
export function gomokuDevForceMove(): Promise<boolean> {
  const g = getState().game
  if (g && g.turn === hisOf(g) && g.aiMoveAt != null && g.aiMoveAt > Date.now()) {
    g.aiMoveAt = Date.now()
    persist()
  }
  return playAiMove(Date.now(), true)
}

/** 测试/调试用：跳过触发概率，围绕当前局面强制生成一条吐槽 */
export function gomokuDevForceComment(): boolean {
  const g = getState().game
  if (!g || g.status !== 'playing') return false
  const last = g.moves[g.moves.length - 1]
  const event = last
    ? `${last.player === herOf(g) ? '你' : '我'}刚在第 ${last.x + 1} 列、第 ${last.y + 1} 行落子，说点什么`
    : '这局刚开始，还没落子，说点什么'
  return queueGomokuComment(g, event, `dev-${g.moves.length}`, false, true)
}
