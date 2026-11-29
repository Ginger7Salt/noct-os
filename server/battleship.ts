/**
 * 海战棋的对局状态：两块棋盘、开火记录全在服务端（data/battleship.json）。
 *
 * 关键约定：他的舰队位置**永远不出这台服务器**。接口只回她打过哪些格、
 * 每发是命中还是落空、哪艘沉了——想靠翻接口偷看坐标是翻不到的。
 * 他的排布和瞄准都从种子推导（见 battleship-engine.ts），所以可回放、没法赖账。
 *
 * 节奏和五子棋/飞行棋一致：她齐射一轮后，他有空的场合 1~5 分钟回一轮，
 * 忙/睡就等忙完、睡醒再回。调度器每 TICK 检查一次到点没有。
 * 开局/终局写进事件流（game.start / game.end），日记和战绩页都从那里读。
 */

import { existsSync, readFileSync } from 'node:fs'
import { writePrivate } from './persist.ts'
import { resolve } from 'node:path'
import { broadcast } from './notify.ts'
import { availability, busyUntil } from './agent.ts'
import {
  CELLS,
  FLEET,
  SALVO,
  aiChooseShots,
  aliveShips,
  allSunk,
  coordLabel,
  placeFleet,
  resolveSalvo,
} from './battleship-engine.ts'
import type { Board } from './battleship-engine.ts'
import { gameEnd, gameStart } from './games.ts'
import { didGameCommentFail, isGameCommentPending, queueGameComment } from './game-chat.ts'
import type { GameChatMessage } from './game-chat.ts'
import { scheduleAiMoveAt } from './gomoku-engine.ts'
import { notify } from './push.ts'

export type BattleshipStatus = 'playing' | 'win' | 'lose' | 'draw' | 'quit'

/** 1 = 她，2 = 他 */
export type Side = 1 | 2

/** 一轮齐射的记账 */
export interface BattleshipVolley {
  round: number
  player: Side
  shots: number[]
  hits: number[]
  /** 这一轮沉掉的船下标 */
  sunk: number[]
  at: number
}

export interface BattleshipGame {
  id: string
  /** 她的舰队（对她自己完全可见） */
  herBoard: Board
  /** 他的舰队——只在服务端，任何接口都不会把它序列化出去 */
  hisBoard: Board
  /** 她开过火的格 */
  herShots: number[]
  /** 他开过火的格 */
  hisShots: number[]
  /** 换排布的次数，只影响她自己的舰队种子 */
  layout: number
  round: number
  turn: Side
  /** 她这一轮已经把他打光了：他还要回最后一轮，所以可能打成平局 */
  decisive: boolean
  aiMoveAt: number | null
  status: BattleshipStatus
  chat?: GameChatMessage[]
  history: BattleshipVolley[]
  startedAt: number
  endedAt: number | null
}

interface BattleshipState {
  game: BattleshipGame | null
}

const FILE = resolve(process.cwd(), 'data', 'battleship.json')
const TICK = 20_000
const HISTORY_LIMIT = 200

// ------------------------------------------------------------ 存取

function isBoard(v: unknown): v is Board {
  if (!Array.isArray(v) || v.length !== FLEET.length) return false
  return v.every((s, i) => {
    if (!s || typeof s !== 'object') return false
    const ship = s as Board[number]
    return (
      ship.len === FLEET[i] &&
      Array.isArray(ship.cells) &&
      ship.cells.length === ship.len &&
      ship.cells.every((c) => Number.isInteger(c) && c >= 0 && c < CELLS) &&
      Array.isArray(ship.hits) &&
      ship.hits.every((c) => ship.cells.includes(c)) &&
      ship.hits.length <= ship.len
    )
  })
}

function load(): BattleshipState {
  try {
    if (!existsSync(FILE)) return { game: null }
    const raw = JSON.parse(readFileSync(FILE, 'utf8')) as BattleshipState
    const g = raw?.game
    if (!g || typeof g.id !== 'string' || !isBoard(g.herBoard) || !isBoard(g.hisBoard)) {
      return { game: null }
    }
    if (!Array.isArray(g.herShots) || !Array.isArray(g.hisShots)) return { game: null }
    return { game: g }
  } catch {
    return { game: null }
  }
}

let state: BattleshipState | null = null

function getState(): BattleshipState {
  if (!state) state = load()
  return state
}

function persist() {
  writePrivate(FILE, JSON.stringify(getState(), null, 2))
  broadcast('battleship')
}

// ------------------------------------------------------------ 查询

/** 一发炮弹的结果。sunk 表示这发所在的船已经沉了 */
export interface BattleshipMark {
  cell: number
  hit: boolean
  sunk: boolean
}

export interface BattleshipGameView {
  id: string
  round: number
  turn: Side
  status: BattleshipStatus
  /** 她的舰队，含中弹情况 */
  herBoard: Board
  /** 她打出去的每一发及结果（他的船位绝不外泄） */
  herShots: BattleshipMark[]
  /** 他打出去的每一发及结果 */
  hisShots: BattleshipMark[]
  herAlive: number
  hisAlive: number
  aiMoveAt: number | null
  chat?: GameChatMessage[]
  history: BattleshipVolley[]
  startedAt: number
  endedAt: number | null
}

export interface BattleshipView {
  game: BattleshipGameView | null
  /** 现在能齐射吗 */
  canFire: boolean
  /** 还能不能换排布（开第一炮之前都可以） */
  canReshuffle: boolean
  /** 这一轮该发几炮 */
  volley: number
  chatPending: boolean
  chatError: boolean
}

/** 把内部对局转成能出服务端的视图：只保留结果，不保留他的船位 */
function publicView(g: BattleshipGame): BattleshipGameView {
  const mark = (board: Board, shots: number[]): BattleshipMark[] => {
    const owner = new Map<number, number>()
    board.forEach((s, i) => s.cells.forEach((c) => owner.set(c, i)))
    const sunkSet = new Set<number>()
    board.forEach((s, i) => {
      if (s.hits.length >= s.len) sunkSet.add(i)
    })
    return shots.map((cell) => {
      const idx = owner.get(cell)
      return {
        cell,
        hit: idx !== undefined,
        sunk: idx !== undefined && sunkSet.has(idx),
      }
    })
  }
  return {
    id: g.id,
    round: g.round,
    turn: g.turn,
    status: g.status,
    herBoard: g.herBoard,
    herShots: mark(g.hisBoard, g.herShots),
    hisShots: mark(g.herBoard, g.hisShots),
    herAlive: aliveShips(g.herBoard),
    hisAlive: aliveShips(g.hisBoard),
    aiMoveAt: g.aiMoveAt,
    chat: g.chat,
    history: g.history,
    startedAt: g.startedAt,
    endedAt: g.endedAt,
  }
}

/** 这一轮该发几炮（格子快不够时按剩下的算） */
function volleySize(shots: number[]): number {
  return Math.min(SALVO, CELLS - shots.length)
}

export function battleshipStatus(): BattleshipView {
  const g = getState().game
  const playable = !!g && g.status === 'playing'
  return {
    game: g ? publicView(g) : null,
    canFire: playable && g!.turn === 1,
    canReshuffle: playable && g!.round === 1 && g!.herShots.length === 0,
    volley: g ? volleySize(g.herShots) : SALVO,
    chatPending: !!g && isGameCommentPending('battleship', g.id),
    chatError: !!g && didGameCommentFail('battleship', g.id),
  }
}

export type BattleshipResult = { ok: true; view: BattleshipView } | { ok: false; error: string }

// ------------------------------------------------------------ 对局操作

/** 开新局。有没打完的局就直接续上，不覆盖 */
export function battleshipStart(): BattleshipResult {
  const s = getState()
  if (s.game && s.game.status === 'playing') return { ok: true, view: battleshipStatus() }
  const now = Date.now()
  const id = `${now % 1_000_000_000 + Math.floor(Math.random() * 1000)}`
  gameStart('battleship', { size: CELLS, fleet: FLEET, salvo: SALVO })
  s.game = {
    id,
    herBoard: placeFleet(`battleship|${id}|she|0`),
    hisBoard: placeFleet(`battleship|${id}|he`),
    herShots: [],
    hisShots: [],
    layout: 0,
    round: 1,
    turn: 1,
    decisive: false,
    aiMoveAt: null,
    status: 'playing',
    chat: [],
    history: [],
    startedAt: now,
    endedAt: null,
  }
  persist()
  queueBattleshipComment(
    s.game,
    '新的一局海战开始了，你的舰队已经就位，等我先挨第一轮',
    'start',
    true,
  )
  return { ok: true, view: battleshipStatus() }
}

/** 开第一炮之前，让她换个排布（种子递增，仍然可回放） */
export function battleshipReshuffle(): BattleshipResult {
  const g = getState().game
  if (!g || g.status !== 'playing') return { ok: false, error: '现在没有进行中的对局' }
  if (g.round !== 1 || g.herShots.length > 0) return { ok: false, error: '开过炮就不能再挪了' }
  g.layout += 1
  g.herBoard = placeFleet(`battleship|${g.id}|she|${g.layout}`)
  persist()
  return { ok: true, view: battleshipStatus() }
}

/** 她齐射一轮。坐标必须正好一轮的量、不能重复、不能打打过的地方 */
export function battleshipFire(shots: number[]): BattleshipResult {
  const g = getState().game
  if (!g || g.status !== 'playing') return { ok: false, error: '现在没有进行中的对局' }
  if (g.turn !== 1) return { ok: false, error: '轮到他开炮了，等等' }

  const need = volleySize(g.herShots)
  if (need < 1) return { ok: false, error: '整片海域都犁过一遍了，重开一局吧' }
  if (shots.length !== need) return { ok: false, error: `这一轮要打 ${need} 发` }
  if (shots.some((c) => !Number.isInteger(c) || c < 0 || c >= CELLS)) {
    return { ok: false, error: '坐标超出海域了' }
  }
  if (new Set(shots).size !== shots.length) return { ok: false, error: '同一个格子不能打两发' }
  const already = new Set(g.herShots)
  if (shots.some((c) => already.has(c))) return { ok: false, error: '这些格子已经打过了' }

  const now = Date.now()
  const res = resolveSalvo(g.hisBoard, shots)
  g.hisBoard = res.board
  g.herShots.push(...shots)
  g.history.push({ round: g.round, player: 1, shots, hits: res.hits, sunk: res.sunk, at: now })
  trimHistory(g)

  const event = describeVolley(1, g.round, shots, res.hits, res.sunk, g.hisBoard)
  const important = res.hits.length > 0

  if (allSunk(g.hisBoard)) {
    // 齐射是同时的：他已经把这一轮的炮弹发出去了，所以他还有一次回击的机会
    g.decisive = true
    passToHim(now)
    queueBattleshipComment(g, `${event}，我的舰队全沉了`, `volley-${g.round}`, true)
    return { ok: true, view: battleshipStatus() }
  }
  passToHim(now)
  queueBattleshipComment(g, event, `volley-${g.round}`, important)
  return { ok: true, view: battleshipStatus() }
}

/** 不玩了。她的舰队亮出来，免得死无对证 */
export function battleshipGiveup(): BattleshipResult {
  const g = getState().game
  if (!g || g.status !== 'playing') return { ok: false, error: '现在没有进行中的对局' }
  finish(g, 'quit', Date.now())
  queueBattleshipComment(g, '你收旗认输了，这局结束了', `giveup-${g.round}`, true)
  return { ok: true, view: battleshipStatus() }
}

function trimHistory(g: BattleshipGame) {
  if (g.history.length > HISTORY_LIMIT) g.history.splice(0, g.history.length - HISTORY_LIMIT)
}

function finish(
  g: BattleshipGame,
  status: Exclude<BattleshipStatus, 'playing'>,
  now: number,
) {
  g.status = status
  g.aiMoveAt = null
  g.endedAt = now
  // 事件流的 result 是「对她而言」
  gameEnd(
    'battleship',
    status,
    {
      rounds: g.round,
      shots: g.herShots.length,
      herAlive: aliveShips(g.herBoard),
      hisAlive: aliveShips(g.hisBoard),
    },
    now,
  )
  persist()
}

/** 把回合交给他，并排好他回炮的时间 */
function passToHim(now: number) {
  const g = getState().game!
  g.turn = 2
  g.aiMoveAt = scheduleAiMoveAt(
    now,
    availability(new Date(now)),
    busyUntil(new Date(now)),
    `battleship-delay|${g.id}|${g.round}`,
  )
  persist()
}

// ------------------------------------------------------------ 他的一回合

/** 到点了就替他打一轮。返回是否真开了炮 */
async function playAiTurn(now = Date.now(), force = false): Promise<boolean> {
  const s = getState()
  const g = s.game
  if (!g || g.status !== 'playing' || g.turn !== 2 || g.aiMoveAt == null) return false
  if (now < g.aiMoveAt) return false

  // 时间到了但他又忙/睡了：往后顺延
  const avail = availability(new Date(now))
  if (avail !== 'free' && !force) {
    g.aiMoveAt = scheduleAiMoveAt(
      now,
      avail,
      busyUntil(new Date(now)),
      `battleship-delay|${g.id}|${g.round}|r${Math.floor(now / TICK)}`,
    )
    persist()
    return false
  }

  const unresolved = g.herBoard
    .filter((ship) => ship.hits.length > 0 && ship.hits.length < ship.len)
    .flatMap((ship) => ship.hits)
  const shots = aiChooseShots(
    new Set(g.hisShots),
    unresolved,
    volleySize(g.hisShots),
    `battleship|${g.id}|round|${g.round}`,
  )
  const res = resolveSalvo(g.herBoard, shots)
  g.herBoard = res.board
  g.hisShots.push(...shots)
  g.history.push({ round: g.round, player: 2, shots, hits: res.hits, sunk: res.sunk, at: now })
  trimHistory(g)

  const event = describeVolley(2, g.round, shots, res.hits, res.sunk, g.herBoard)
  const herDead = allSunk(g.herBoard)

  if (herDead && g.decisive) {
    // 两边在同一轮里把对方打光了
    finish(g, 'draw', now)
    queueBattleshipComment(g, `${event}，你的舰队也沉了——两败俱伤，算平局`, `ai-${g.round}`, true)
    void notify({ body: '最后一轮互相打光，这局算平局。', tag: 'battleship', url: '/?open=battleship' })
    return true
  }
  if (herDead) {
    finish(g, 'lose', now)
    queueBattleshipComment(g, `${event}，你的舰队全沉了，我赢下这局`, `ai-${g.round}`, true)
    void notify({ body: '他的炮弹沉了她最后一艘船。要不要再来一局？', tag: 'battleship', url: '/?open=battleship' })
    return true
  }
  if (g.decisive) {
    // 她上一轮已经把他打光了，他回完这一炮就没船了
    finish(g, 'win', now)
    queueBattleshipComment(g, `${event}，但我已经没有船可开了`, `ai-${g.round}`, true)
    void notify({ body: '她赢了。最后一轮他也把旗收了。', tag: 'battleship', url: '/?open=battleship' })
    return true
  }

  const played = g.round
  g.round += 1
  g.turn = 1
  g.aiMoveAt = null
  persist()
  queueBattleshipComment(g, event, `ai-${played}`, res.hits.length > 0)
  void notify({
    body:
      res.hits.length > 0
        ? `他还了一轮，命中 ${res.hits.length} 发。`
        : '他还了一轮，全打空了。轮到你。',
    tag: 'battleship',
    url: '/?open=battleship',
  })
  return true
}

// ------------------------------------------------------------ 战报文案

function describeVolley(
  player: Side,
  round: number,
  shots: number[],
  hits: number[],
  sunk: number[],
  target: Board,
): string {
  // 吐槽文案的人称：1 号位是她（对她说「你」），2 号位是他自己（自称「我」）
  const who = player === 1 ? '你' : '我'
  const victim = player === 1 ? '我' : '你'
  const coords = shots.map((c) => coordLabel(c)).join('、')
  const names = sunk.map((i) => `${target[i]?.len ?? '?'} 号舰`)
  const base = `${who}第 ${round} 轮齐射 ${coords}`
  if (!hits.length) return `${base}，全部落空`
  const hitPart = `命中 ${hits.length} 发（${hits.map((c) => coordLabel(c)).join('、')}）`
  return sunk.length ? `${base}，${hitPart}，击沉${victim}的${names.join('、')}` : `${base}，${hitPart}`
}

// ------------------------------------------------------------ 陪聊

function queueBattleshipComment(
  g: BattleshipGame,
  event: string,
  eventKey: string,
  important: boolean
): void {
  g.chat ??= []
  const id = g.id
  const recent = g.history.slice(-6).map((v) => {
    const who = v.player === 1 ? '你' : '我'
    return `${who}第 ${v.round} 轮打 ${v.shots.map((c) => coordLabel(c)).join(' ')}，命中 ${v.hits.length}${v.sunk.length ? `、击沉 ${v.sunk.length} 艘` : ''}`
  })
  const context = [
    `状态：${g.status === 'playing' ? '进行中' : g.status}`,
    `轮到：${g.status === 'playing' ? (g.turn === 1 ? '你齐射' : '我齐射') : '本局已结束'}`,
    `第 ${g.round} 轮，每轮各打 ${SALVO} 发`,
    `你还剩 ${aliveShips(g.herBoard)} 艘船，我还剩 ${aliveShips(g.hisBoard)} 艘船`,
    `你已开火 ${g.herShots.length} 发，我已开火 ${g.hisShots.length} 发`,
    `最近战况：${recent.length ? recent.join('；') : '还没有开炮'}`,
    '注意：我看不见你的船在哪，只能靠命中记录推；你也不知道我的船位。',
  ].join('\n')
  queueGameComment({
    game: 'battleship',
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

// ------------------------------------------------------------ 调度器

let timer: NodeJS.Timeout | null = null

export function startBattleshipScheduler(): void {
  if (timer) return
  const tick = () => {
    playAiTurn().catch((e) =>
      console.error('[battleship] 齐射失败：', e instanceof Error ? e.message : e),
    )
  }
  timer = setInterval(tick, TICK)
  timer.unref?.()
  // 启动时补一次：服务停着的时候可能已经过了他的回合时间
  tick()
}

/** 测试/调试用：假装到点，立刻让他回一轮 */
export function battleshipDevForceMove(): Promise<boolean> {
  const g = getState().game
  if (g && g.turn === 2 && g.aiMoveAt != null && g.aiMoveAt > Date.now()) {
    g.aiMoveAt = Date.now()
    persist()
  }
  return playAiTurn(Date.now(), true)
}
