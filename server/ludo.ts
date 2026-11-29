/**
 * 飞行棋的对局状态：棋盘、骰子、走法全在服务端（data/ludo.json）。
 * 骰子是种子骰子（dice01），所以每一掷都能回放——谁也没法赖账，
 * 这也是「一局摆好几天」能成立的前提：关掉网页、换台设备，局面和他思考的进度都不丢。
 *
 * 节奏和五子棋一致：她走完（含掷出 6 的连掷）后，他有空的场合 1~5 分钟回一回合，
 * 忙/睡就等忙完、睡醒再回。调度器每 TICK 检查一次到点没有。
 * 开局/终局写进事件流（game.start / game.end），日记和战绩页都从那里读。
 */

import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { resolve } from 'node:path'
import { broadcast } from './notify.ts'
import { availability, busyUntil } from './agent.ts'
import { gameEnd, gameStart } from './games.ts'
import { didGameCommentFail, isGameCommentPending, queueGameComment } from './game-chat.ts'
import type { GameChatMessage } from './game-chat.ts'
import { scheduleAiMoveAt } from './gomoku-engine.ts'
import {
  GOAL,
  LOOP_TRAVEL,
  PIECES,
  TAKEOFF,
  aiChoose,
  applyMove,
  atGoal,
  initialPieces,
  legalMoves,
  rollDie,
} from './ludo-engine.ts'
import type { Pieces, Player } from './ludo-engine.ts'
import { notify } from './push.ts'

export type LudoStatus = 'playing' | 'win' | 'lose' | 'quit'

export interface LudoRoll {
  player: Player
  dice: number
  /** 没得走 / 连三 6 作废时为 null */
  piece: number | null
  to: number | null
  /** 这一掷撞掉的对方棋子数 */
  captured: number
  at: number
}

export interface LudoPending {
  dice: number
  /** 她可以走的棋子（空数组 = 这一掷没得走） */
  options: number[]
  /** 掷出 6 之后还能再掷一次 */
  extra: boolean
}

export interface LudoGame {
  id: string
  pieces: Pieces
  turn: Player
  /** 她掷完还没选子时挂在这里 */
  pending: LudoPending | null
  /** 当前这一回合连掷 6 的次数 */
  sixStreak: number
  rolls: number
  history: LudoRoll[]
  aiMoveAt: number | null
  status: LudoStatus
  chat?: GameChatMessage[]
  startedAt: number
  endedAt: number | null
}

interface LudoState {
  game: LudoGame | null
}

const FILE = resolve(process.cwd(), 'data', 'ludo.json')
const TICK = 20_000
/** 历史只留最近这么多条，文件不至于越长越大 */
const HISTORY_LIMIT = 200

// ------------------------------------------------------------ 存取

function load(): LudoState {
  try {
    if (!existsSync(FILE)) return { game: null }
    const raw = JSON.parse(readFileSync(FILE, 'utf8')) as LudoState
    const g = raw?.game
    if (!g || !Array.isArray(g.pieces) || g.pieces.length !== 2 || g.pieces[0].length !== PIECES) {
      return { game: null }
    }
    return { game: g }
  } catch {
    return { game: null }
  }
}

let state: LudoState | null = null

function getState(): LudoState {
  if (!state) state = load()
  return state
}

function persist() {
  writePrivate(FILE, JSON.stringify(getState(), null, 2))
  broadcast('ludo')
}

// ------------------------------------------------------------ 查询

export interface LudoView {
  game: LudoGame | null
  /** 现在能掷骰子吗 */
  canRoll: boolean
  /** 掷完了、该挑走哪架 */
  mustChoose: boolean
  chatPending: boolean
  chatError: boolean
}

export function ludoStatus(): LudoView {
  const g = getState().game
  const canRoll = !!g && g.status === 'playing' && g.turn === 1 && g.pending == null
  return {
    game: g,
    canRoll,
    mustChoose: !!g && g.pending != null && g.pending.options.length > 0,
    chatPending: !!g && isGameCommentPending('ludo', g.id),
    chatError: !!g && didGameCommentFail('ludo', g.id),
  }
}

function view(): LudoView {
  return ludoStatus()
}

export type LudoResult = { ok: true; view: LudoView } | { ok: false; error: string }

// ------------------------------------------------------------ 对局操作

/** 开新局。有没下完的局就直接续上，不覆盖 */
export function ludoStart(): LudoResult {
  const s = getState()
  if (s.game && s.game.status === 'playing') return { ok: true, view: view() }
  const now = Date.now()
  gameStart('ludo', { pieces: PIECES })
  s.game = {
    id: `${now % 1_000_000_000 + Math.floor(rollDie(`ludo-id|${now}`) * 1000)}`,
    pieces: initialPieces(),
    turn: 1,
    pending: null,
    sixStreak: 0,
    rolls: 0,
    history: [],
    aiMoveAt: null,
    status: 'playing',
    chat: [],
    startedAt: now,
    endedAt: null,
  }
  persist()
  queueLudoComment(s.game, '新的一局开始了，你先掷骰子', 'start', true)
  return { ok: true, view: view() }
}

function pushHistory(g: LudoGame, roll: LudoRoll) {
  g.history.push(roll)
  if (g.history.length > HISTORY_LIMIT) g.history.splice(0, g.history.length - HISTORY_LIMIT)
}

/** 她掷骰子。没得走就直接把回合交给他 */
export function ludoRoll(): LudoResult {
  const s = getState()
  const g = s.game
  if (!g || g.status !== 'playing') return { ok: false, error: '现在没有进行中的棋局' }
  if (g.turn !== 1) return { ok: false, error: '轮到他了，等等' }
  if (g.pending) return { ok: false, error: '先挑一架飞机走' }

  const now = Date.now()
  const dice = rollDie(`ludo-roll|${g.id}|${g.rolls}`)
  g.rolls += 1

  // 连掷三个 6 本轮作废（老规矩）
  if (dice === TAKEOFF) {
    g.sixStreak += 1
    if (g.sixStreak >= 3) {
      pushHistory(g, { player: 1, dice, piece: null, to: null, captured: 0, at: now })
      passToHim(now)
      queueLudoComment(g, '你连续掷出三个六，这一轮作废', `roll-${g.rolls}`, true)
      return { ok: true, view: view() }
    }
  }

  const options = legalMoves(g.pieces[0], dice).map((m) => m.piece)
  g.pending = { dice, options, extra: dice === TAKEOFF }
  if (options.length === 0) {
    // 掷了个没用的点数（或 6 但一架都动不了）：直接交给他
    pushHistory(g, { player: 1, dice, piece: null, to: null, captured: 0, at: now })
    persist()
    passToHim(now)
    queueLudoComment(g, `你掷出 ${dice} 点，但没有可走的飞机，回合交给我`, `roll-${g.rolls}`, false)
    return { ok: true, view: view() }
  }
  persist()
  return { ok: true, view: view() }
}

/** 她挑一架飞机走。掷 6 且没连满三个 6 就还能再掷 */
export function ludoMove(piece: number): LudoResult {
  const s = getState()
  const g = s.game
  if (!g || g.status !== 'playing') return { ok: false, error: '现在没有进行中的棋局' }
  if (!g.pending) return { ok: false, error: '先掷骰子' }
  const dice = g.pending.dice
  const moves = legalMoves(g.pieces[0], dice)
  const move = moves.find((m) => m.piece === piece)
  if (!move) return { ok: false, error: '这一架走不了' }

  const now = Date.now()
  const from = g.pieces[0][piece]
  const caps = applyMove(g.pieces, 1, move)
  pushHistory(g, { player: 1, dice, piece: move.piece, to: move.to, captured: caps.length, at: now })
  g.pending = null

  if (atGoal(g.pieces[0])) {
    finish(g, 'win', now)
    queueLudoComment(g, '你的四架飞机全部到家，赢下了本局', `move-${g.rolls}`, true)
    return { ok: true, view: view() }
  }
  if (dice === TAKEOFF) {
    // 掷 6 走完还能再掷（连三 6 在掷骰子那步已经拦掉了）
    persist()
    queueLudoComment(
      g,
      describeLudoMove(1, from, move.to, caps.length, dice),
      `move-${g.rolls}`,
      isImportantLudoMove(from, move.to, caps.length),
    )
    return { ok: true, view: view() }
  }
  passToHim(now)
  queueLudoComment(
    g,
    describeLudoMove(1, from, move.to, caps.length, dice),
    `move-${g.rolls}`,
    isImportantLudoMove(from, move.to, caps.length),
  )
  return { ok: true, view: view() }
}

/** 不玩了 */
export function ludoGiveup(): LudoResult {
  const s = getState()
  const g = s.game
  if (!g || g.status !== 'playing') return { ok: false, error: '现在没有进行中的棋局' }
  finish(g, 'quit', Date.now(), { rolls: g.rolls })
  queueLudoComment(g, '你认输了，这局结束了', `giveup-${g.rolls}`, true)
  return { ok: true, view: view() }
}

function finish(
  g: LudoGame,
  status: Exclude<LudoStatus, 'playing'>,
  now: number,
  meta?: Record<string, unknown>,
) {
  g.status = status
  g.pending = null
  g.aiMoveAt = null
  g.endedAt = now
  // 事件流的 result 是「对她而言」
  gameEnd('ludo', status, { rolls: g.rolls, ...(meta ?? {}) }, now)
  persist()
}

function isImportantLudoMove(from: number, to: number, captured: number): boolean {
  return captured > 0 || from === -1 || (from < LOOP_TRAVEL && to >= LOOP_TRAVEL)
}

/** 吐槽文案里的人称：1 号位是她（对她说「你」），2 号位是他自己（自称「我」） */
function ludoWho(player: 1 | 2): '你' | '我' {
  return player === 1 ? '你' : '我'
}

function describeLudoMove(player: 1 | 2, from: number, to: number, captured: number, dice: number): string {
  const who = ludoWho(player)
  const event = from === -1
    ? `${who}掷出 ${dice} 点，让一架飞机从机库起飞`
    : `${who}掷出 ${dice} 点，把一架飞机从 ${describeLudoPosition(from)} 飞到 ${describeLudoPosition(to)}`
  const victim = player === 1 ? '我' : '你'
  return captured > 0 ? `${event}，撞回了${victim} ${captured} 架飞机` : event
}

function describeLudoPosition(pos: number): string {
  if (pos < 0) return '机库'
  if (pos >= GOAL) return '终点'
  if (pos >= LOOP_TRAVEL) return `回家航道第 ${pos - LOOP_TRAVEL + 1} 格`
  return `环线第 ${pos + 1} 格`
}

function queueLudoComment(g: LudoGame, event: string, eventKey: string, important: boolean): void {
  g.chat ??= []
  const id = g.id
  const locationSummary = ([1, 2] as const).map((player) => {
    const positions = g.pieces[player - 1]
    return `${ludoWho(player)}：机库 ${positions.filter((p) => p < 0).length} 架，环线 ${positions.filter((p) => p >= 0 && p < LOOP_TRAVEL).length} 架，回家航道 ${positions.filter((p) => p >= LOOP_TRAVEL && p < GOAL).length} 架，到家 ${positions.filter((p) => p === GOAL).length} 架`
  })
  const recentRolls = g.history.slice(-6).map((roll) => {
    const player = ludoWho(roll.player)
    if (roll.piece == null || roll.to == null) return `${player}掷 ${roll.dice}，没有走子`
    return `${player}掷 ${roll.dice}，飞机 ${roll.piece + 1} 到${describeLudoPosition(roll.to)}${roll.captured > 0 ? `，撞回 ${roll.captured} 架` : ''}`
  })
  const context = [
    `状态：${g.status === 'playing' ? '进行中' : g.status}`,
    `轮到：${g.status === 'playing' ? (g.turn === 1 ? '你掷骰子' : '我行动') : '本局已结束'}`,
    ...locationSummary,
    `最近骰子与走子：${recentRolls.length ? recentRolls.join('；') : '还没有掷骰子'}`,
  ].join('\n')
  queueGameComment({
    game: 'ludo',
    gameId: id,
    eventKey,
    event,
    important,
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

/** 把回合交给他，并排好他回的时间 */
function passToHim(now: number): LudoResult {
  const g = getState().game!
  g.turn = 2
  g.sixStreak = 0
  g.pending = null
  g.aiMoveAt = scheduleAiMoveAt(
    now,
    availability(new Date(now)),
    busyUntil(new Date(now)),
    `ludo-delay|${g.id}|${g.rolls}`,
  )
  persist()
  return { ok: true, view: view() }
}

// ------------------------------------------------------------ 他的一回合

/** 到点了就替他走一整回合（掷出 6 就连掷）。返回是否真动了 */
async function playAiTurn(now = Date.now()): Promise<boolean> {
  const s = getState()
  const g = s.game
  if (!g || g.status !== 'playing' || g.turn !== 2 || g.aiMoveAt == null) return false
  if (now < g.aiMoveAt) return false

  // 时间到了但他又忙/睡了：往后顺延
  const avail = availability(new Date(now))
  if (avail !== 'free') {
    g.aiMoveAt = scheduleAiMoveAt(
      now,
      avail,
      busyUntil(new Date(now)),
      `ludo-delay|${g.id}|${g.rolls}|r${Math.floor(now / TICK)}`,
    )
    persist()
    return false
  }

  let captured = 0
  let moved = false
  let streak = 0
  const importantEvents: string[] = []
  for (let step = 0; step < 3; step++) {
    const dice = rollDie(`ludo-roll|${g.id}|${g.rolls}`)
    g.rolls += 1
    if (dice === TAKEOFF) {
      streak += 1
      if (streak >= 3) {
        pushHistory(g, { player: 2, dice, piece: null, to: null, captured: 0, at: now })
        break
      }
    }
    const move = aiChoose(g.pieces, 2, dice, `ludo-ai|${g.id}|${g.rolls}`)
    if (!move) {
      pushHistory(g, { player: 2, dice, piece: null, to: null, captured: 0, at: now })
      if (dice !== TAKEOFF) break
      continue
    }
    const from = g.pieces[1][move.piece]
    const caps = applyMove(g.pieces, 2, move)
    captured += caps.length
    moved = true
    pushHistory(g, { player: 2, dice, piece: move.piece, to: move.to, captured: caps.length, at: now })
    if (isImportantLudoMove(from, move.to, caps.length)) {
      importantEvents.push(describeLudoMove(2, from, move.to, caps.length, dice))
    }
    if (atGoal(g.pieces[1])) {
      finish(g, 'lose', now)
      queueLudoComment(g, '我的四架飞机全部到家，赢下了本局', `ai-turn-${g.rolls}`, true)
      void notify({
        body: '他先飞完了。要不要再来一盘？',
        tag: 'ludo',
        url: '/?open=ludo',
      })
      return true
    }
    if (dice !== TAKEOFF) break
  }

  g.turn = 1
  g.sixStreak = 0
  g.pending = null
  g.aiMoveAt = null
  persist()
  queueLudoComment(
    g,
    importantEvents.length ? importantEvents.join('；') : `我走完一轮，${moved ? '飞机继续前进' : '没有飞机能走'}`,
    `ai-turn-${g.rolls}`,
    importantEvents.length > 0,
  )

  void notify({
    body: captured > 0 ? '他一架撞上来，你的飞机回机库了。' : '他走完了，轮到你掷。',
    tag: 'ludo',
    url: '/?open=ludo',
  })
  return moved
}

// ------------------------------------------------------------ 调度器

let timer: NodeJS.Timeout | null = null

export function startLudoScheduler(): void {
  if (timer) return
  const tick = () => {
    playAiTurn().catch((e) =>
      console.error('[ludo] 走子失败：', e instanceof Error ? e.message : e),
    )
  }
  timer = setInterval(tick, TICK)
  timer.unref?.()
  // 启动时补一次：服务停着的时候可能已经过了他的回合时间
  tick()
}

/** 测试/调试用：假装到点，立刻让他走一回合 */
export function ludoDevForceMove(): Promise<boolean> {
  const g = getState().game
  if (g && g.turn === 2 && g.aiMoveAt != null && g.aiMoveAt > Date.now()) {
    g.aiMoveAt = Date.now()
  }
  return playAiTurn(Date.now())
}
