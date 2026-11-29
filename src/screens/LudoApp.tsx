import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react'
import { getLudo, ludoGiveup, ludoMove, ludoRoll, startLudo } from '../lib/api'
import type { LudoGameItem, LudoRollItem, LudoView } from '../lib/api'
import { AppBackButton } from '../components/AppBackButton'
import { GameChat } from '../components/GameChat'
import { formatTime, useClock } from '../lib/useClock'
import { loadReaderSettings, useReaderTheme } from '../lib/readerSettings'
import { onEvent } from '../lib/events'

interface Props {
  onBack: () => void
}

// 和 server/ludo-engine.ts 保持一致的常量
const LOOP = 52
const LOOP_TRAVEL = 51
const GOAL = LOOP_TRAVEL + 5
const HANGAR = -1
const START_OFFSET = [0, 26]
const SAFE_CELLS = [0, 26]

/** 环线 52 格铺成 14×14 方格的边框，从左上角顺时针排 */
const GRID = 14
const PERIMETER: { col: number; row: number }[] = [
  ...Array.from({ length: GRID }, (_, col) => ({ col, row: 0 })),
  ...Array.from({ length: GRID - 1 }, (_, i) => ({ col: GRID - 1, row: i + 1 })),
  ...Array.from({ length: GRID - 1 }, (_, i) => ({ col: GRID - 2 - i, row: GRID - 1 })),
  ...Array.from({ length: GRID - 2 }, (_, i) => ({ col: 0, row: GRID - 2 - i })),
]
function ringCoords(abs: number): { col: number; row: number } {
  // 把两位玩家的起飞格放在棋盘上下方中央，便于连接各自的回家航道。
  return PERIMETER[(abs + 7) % PERIMETER.length]
}

/** 相对位置换算成环线绝对格；不在环线上（机库/航道/终点）就是 null */
function absCell(player: 1 | 2, pos: number): number | null {
  if (pos < 0 || pos >= LOOP_TRAVEL) return null
  return (START_OFFSET[player - 1] + pos) % LOOP
}

function laneCoords(player: 1 | 2, lane: number): { col: number; row: number } {
  return player === 1 ? { col: 6, row: lane + 1 } : { col: 7, row: GRID - 2 - lane }
}

/** 环线上每一格的飞行方向：0=右 90=下 180=左 270=上 */
const DIR: number[] = Array.from({ length: LOOP }, (_, abs) => {
  const a = ringCoords(abs)
  const b = ringCoords((abs + 1) % LOOP)
  const dx = b.col - a.col
  if (dx === 1) return 0
  if (dx === -1) return 180
  return b.row - a.row === 1 ? 90 : 270
})

/** 离基地还差几步；还在机库就是 null */
function stepsToHome(pos: number): number | null {
  return pos === HANGAR ? null : GOAL - pos
}

/** 骰子点数对应的九宫格点位置 */
const PIPS: Record<number, number[]> = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
}

/** 一颗骰子：把点数画成点，旁边再配一个数字 */
function Dice({
  value,
  size = 'lg',
  tone = 'her',
  className = '',
}: {
  value: number
  size?: 'lg' | 'sm'
  tone?: 'her' | 'him'
  className?: string
}) {
  const pips = PIPS[value] ?? []
  return (
    <span
      className={`ludo-dice ludo-dice--${size} ludo-dice--${tone}${className ? ` ${className}` : ''}`}
      aria-hidden="true"
    >
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} className={pips.includes(i) ? 'ludo-pip' : 'ludo-pip ludo-pip--off'} />
      ))}
    </span>
  )
}

/** 他飞行的预告：一小时内给分钟数，更远就说「忙完」 */
function waitText(aiMoveAt: number | null): string {
  if (aiMoveAt == null) return '他在飞…'
  const at = formatTime(new Date(aiMoveAt))
  const mins = Math.max(0, Math.round((aiMoveAt - Date.now()) / 60_000))
  if (mins <= 60) return `他在飞，大约 ${Math.max(1, mins)} 分钟后到（${at}）`
  return `他在忙，${at} 后有空`
}

/** 最近一次掷骰记录（两人共用一条历史） */
function latestRoll(g: LudoGameItem | null): LudoRollItem | null {
  return g && g.history.length > 0 ? g.history[g.history.length - 1] : null
}

function statusText(g: LudoGameItem): string {
  switch (g.status) {
    case 'win':
      return '四架全到家，你赢！'
    case 'lose':
      return '他先飞完了。不服就再来一盘。'
    case 'quit':
      return '这局你弃了，他记下这一局。'
    default:
      if (g.turn === 1) return g.pending ? '选一架飞机走' : '轮到你了 —— 掷骰子'
      return waitText(g.aiMoveAt)
  }
}

/**
 * 飞行棋：骰子和棋局都在服务端，这里每 20 秒拉一次状态。
 * 她掷骰子、选飞机，他异步应战；撞子、抢六这些规则服务端算，
 * 客户端只负责把 52 格环线铺成一个方形跑道画出来。
 */
export function LudoApp({ onBack }: Props) {
  const [view, setView] = useState<LudoView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // 和五子棋一样：背景跟读书 app 的主题走（auto = 跟随系统 light/dark）
  const theme = useReaderTheme(loadReaderSettings().themeId)

  const apply = useCallback((v: LudoView) => {
    setView(v)
    setError('')
  }, [])

  const refresh = useCallback(() => {
    getLudo()
      .then(apply)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : '加载失败'))
  }, [apply])

  useEffect(() => {
    refresh()
  }, [refresh])

  const playing = view?.game?.status === 'playing'
  // 对局进行中：他落子由服务端推 'ludo'，这里只管去取；
  // 回到前台时补一次（后台期间连接可能被系统掐了）
  useEffect(() => {
    if (!playing) return
    const off = onEvent('ludo', refresh)
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [playing, refresh])

  // 他正在回话：等 'ludo' 事件，不再每 2.5 秒问一次
  useEffect(() => {
    if (!view?.chatPending) return
    return onEvent('ludo', refresh)
  }, [view?.chatPending, refresh])

  const run = useCallback(
    async (fn: () => Promise<LudoView>) => {
      setBusy(true)
      try {
        apply(await fn())
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : '操作失败')
      } finally {
        setBusy(false)
      }
    },
    [apply],
  )

  const game = view?.game ?? null
  const canRoll = !!view?.canRoll && !busy
  const mustChoose = !!view?.mustChoose && !busy
  const options = new Set(game?.pending?.options ?? [])

  // 每 15 秒滴答一次，让「他 X 分钟后到」跟着走
  useClock()

  // 环线每格上的飞机
  const ring: { player: 1 | 2; piece: number; pos: number }[][] = Array.from({ length: LOOP }, () => [])
  if (game) {
    for (const player of [1, 2] as const) {
      game.pieces[player - 1].forEach((pos, piece) => {
        const abs = absCell(player, pos)
        if (abs != null) ring[abs].push({ player, piece, pos })
      })
    }
  }

  // 骰子：她掷完还没选就显示她的，否则显示最近一掷（他的）
  const roll = latestRoll(game)
  const dice = game?.pending
    ? { value: game.pending.dice, tone: 'her' as const }
    : roll
      ? { value: roll.dice, tone: roll.player === 1 ? ('her' as const) : ('him' as const) }
      : null
  const diceKey = game?.pending ? `pending-${game.rolls}` : roll ? `roll-${roll.at}` : ''
  const seenKey = useRef<string | null>(null)
  const [rolling, setRolling] = useState(false)
  useEffect(() => {
    if (seenKey.current === null) {
      seenKey.current = diceKey
      return
    }
    if (seenKey.current === diceKey) return
    seenKey.current = diceKey
    setRolling(true)
    const timer = setTimeout(() => setRolling(false), 900)
    return () => clearTimeout(timer)
  }, [diceKey])

  const cells: React.ReactNode[] = []
  const lanes: React.ReactNode[] = []
  if (game) {
    for (let abs = 0; abs < LOOP; abs++) {
      const { col, row } = ringCoords(abs)
      const safe = SAFE_CELLS.includes(abs)
      const start = abs === START_OFFSET[0] || abs === START_OFFSET[1]
      const owner = abs === START_OFFSET[0] ? 'her' : abs === START_OFFSET[1] ? 'him' : ''
      cells.push(
        <div
          key={abs}
          className={`ludo-cell${safe ? ` ludo-cell--safe ludo-cell--${owner}` : ''}${start ? ' ludo-cell--start' : ''}`}
          style={{
            left: `${(col * 100) / GRID}%`,
            top: `${(row * 100) / GRID}%`,
            width: `${100 / GRID}%`,
            height: `${100 / GRID}%`,
          }}
        >
          <span className="ludo-dir" style={{ transform: `rotate(${DIR[abs]}deg)` }} aria-hidden="true">
            ›
          </span>
          {safe ? <span className="ludo-star" aria-hidden="true">✦</span> : null}
          {ring[abs].map((p) => {
            const pick = p.player === 1 && mustChoose && options.has(p.piece)
            const left = stepsToHome(p.pos)
            return (
              <button
                key={`${p.player}-${p.piece}`}
                type="button"
                disabled={!pick}
                className={`ludo-plane ludo-plane--${p.player === 1 ? 'her' : 'him'}${pick ? ' ludo-plane--pick' : ''}`}
                aria-label={`${p.player === 1 ? '你的' : '他的'} ${p.piece + 1} 号飞机，离基地还有 ${left} 步`}
                onClick={() => void run(() => ludoMove(p.piece))}
              >
                ✈
                {left != null ? <span className="ludo-steps">{left}</span> : null}
              </button>
            )
          })}
        </div>,
      )
    }

    for (const player of [1, 2] as const) {
      for (let lane = 0; lane < 5; lane++) {
        const { col, row } = laneCoords(player, lane)
        const pieces = game.pieces[player - 1]
          .map((pos, piece) => ({ pos, piece }))
          .filter(({ pos }) => pos === LOOP_TRAVEL + lane)
        lanes.push(
          <div
            key={`lane-${player}-${lane}`}
            className={`ludo-lane-cell ludo-lane-cell--${player === 1 ? 'her' : 'him'}`}
            style={{
              left: `${(col * 100) / GRID}%`,
              top: `${(row * 100) / GRID}%`,
              width: `${100 / GRID}%`,
              height: `${100 / GRID}%`,
            }}
          >
            {pieces.map(({ piece, pos }) => {
              const pick = player === 1 && mustChoose && options.has(piece)
              const left = stepsToHome(pos)
              return (
                <button
                  key={piece}
                  type="button"
                  disabled={!pick}
                  className={`ludo-plane ludo-plane--${player === 1 ? 'her' : 'him'}${pick ? ' ludo-plane--pick' : ''}`}
                  aria-label={`${player === 1 ? '你的' : '他的'} ${piece + 1} 号飞机，回家航道，离基地还有 ${left} 步`}
                  onClick={() => void run(() => ludoMove(piece))}
                >
                  ✈
                  {left != null ? <span className="ludo-steps">{left}</span> : null}
                </button>
              )
            })}
          </div>,
        )
      }
    }
  }

  const hangar = (player: 1 | 2) => game?.pieces[player - 1].filter((p) => p === HANGAR).length ?? 0
  const home = (player: 1 | 2) => game?.pieces[player - 1].filter((p) => p === GOAL).length ?? 0

  const yard = (player: 1 | 2) => {
    if (!game) return null
    const isHer = player === 1
    const label = isHer ? '你的机库' : '他的机库'
    return (
      <div className={`ludo-yard ludo-yard--${isHer ? 'her' : 'him'}`}>
        <span className="ludo-yard-title">{label}</span>
        <div className="ludo-yard-pieces">
          {game.pieces[player - 1].map((pos, piece) => {
            const pick = isHer && pos === HANGAR && mustChoose && options.has(piece)
            return (
              <button
                key={piece}
                type="button"
                disabled={!pick}
                className={`ludo-yard-piece ludo-plane--${isHer ? 'her' : 'him'}${pos !== HANGAR ? ' ludo-yard-piece--empty' : ''}${pick ? ' ludo-plane--pick' : ''}`}
                aria-label={`${isHer ? '你的' : '他的'} ${piece + 1} 号飞机${pos === HANGAR ? '在机库' : '已起飞'}`}
                onClick={() => void run(() => ludoMove(piece))}
              >
                {pos === HANGAR ? '✈' : piece + 1}
              </button>
            )
          })}
        </div>
        <span className="ludo-yard-count">
          <span>{hangar(player)}待飞</span>
          <span>{home(player)}到家</span>
        </span>
      </div>
    )
  }

  return (
    <div className="app-body ludo-app" style={theme.vars as CSSProperties}>
      <div className="app-toolbar">
        <AppBackButton onBack={onBack} />
        <span className="app-toolbar-leading" />
      </div>

      {!game ? (
        <div className="ludo-intro">
          <p>
            你执<span className="ludo-swatch ludo-swatch--her" />紫，先飞；他执
            <span className="ludo-swatch ludo-swatch--him" />白。掷 6 起飞，四架全到家算赢，路上能把他的飞机撞回机库。
          </p>
          <p className="ludo-intro-note">
            他异步应战：有空一两分钟飞一手，忙或睡着就等他有空。
          </p>
          <button type="button" className="ludo-btn ludo-btn--primary" disabled={busy} onClick={() => void run(startLudo)}>
            开一局
          </button>
        </div>
      ) : (
        <>
          <div className={`ludo-status${game.status !== 'playing' ? ' ludo-status--end' : ''}`}>
            <span>{statusText(game)}</span>
            {game.pending?.extra ? <span className="ludo-tag">掷到 6，再飞一次</span> : null}
          </div>

          <div className="ludo-rollbar">
            {dice ? (
              <div className="ludo-rollbar-main">
                <Dice key={diceKey} value={dice.value} tone={dice.tone} className={rolling ? ' ludo-dice--roll' : ''} />
                <div className="ludo-rollbar-text">
                  <span className="ludo-rollbar-num">{dice.value} 点</span>
                  <span className="ludo-rollbar-who">
                    {game.pending
                      ? mustChoose
                        ? '你的骰子，挑一架飞'
                        : '你的骰子'
                      : roll && roll.player === 2
                        ? '他刚掷出'
                        : '上一掷'}
                  </span>
                </div>
              </div>
            ) : (
              <div className="ludo-rollbar-main">
                <span className="ludo-dice ludo-dice--lg ludo-dice--idle" aria-hidden="true">
                  <i className="ludo-pip ludo-pip--q">?</i>
                </span>
                <div className="ludo-rollbar-text">
                  <span className="ludo-rollbar-num">还没掷</span>
                  <span className="ludo-rollbar-who">点下面「掷骰子」</span>
                </div>
              </div>
            )}
            {roll && roll.captured > 0 ? <span className="ludo-tag ludo-tag--hit">撞掉 {roll.captured} 架</span> : null}
          </div>

          <div className="ludo-board">
            {cells}
            {lanes}
            {yard(1)}
            {yard(2)}
            <div className="ludo-center">
              <span className="ludo-goal ludo-goal--her" aria-label={`你到家 ${home(1)} 架`}>
                ✈
                <small>{home(1)}</small>
              </span>
              <span className="ludo-goal ludo-goal--him" aria-label={`他到家 ${home(2)} 架`}>
                ✈
                <small>{home(2)}</small>
              </span>
            </div>
          </div>

          <div className="ludo-legend">
            <span className="ludo-legend-item">
              <span className="ludo-dir ludo-dir--demo" aria-hidden="true">
                ›
              </span>
              箭头 = 飞行方向
            </span>
            <span className="ludo-legend-item">
              <span className="ludo-steps ludo-steps--demo">5</span>
              数字 = 离基地步数
            </span>
          </div>

          <div className="ludo-actions">
            {game.status === 'playing' ? (
              <>
                {canRoll ? (
                  <button
                    type="button"
                    className="ludo-btn ludo-btn--primary"
                    disabled={busy}
                    onClick={() => void run(ludoRoll)}
                  >
                    掷骰子
                  </button>
                ) : null}
                <button type="button" className="ludo-btn" disabled={busy} onClick={() => void run(ludoGiveup)}>
                  认输
                </button>
              </>
            ) : (
              <button
                type="button"
                className="ludo-btn ludo-btn--primary"
                disabled={busy}
                onClick={() => void run(startLudo)}
              >
                再来一局
              </button>
            )}
          </div>
          <GameChat
            messages={game.chat ?? []}
            pending={view?.chatPending ?? false}
            error={view?.chatError ?? false}
          />
        </>
      )}

      {error ? <div className="ludo-error">{error}</div> : null}
    </div>
  )
}
