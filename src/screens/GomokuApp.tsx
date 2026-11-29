import { type CSSProperties, useCallback, useEffect, useState } from 'react'
import { getGomoku, gomokuMove, gomokuResign, startGomoku } from '../lib/api'
import type { GomokuFirst, GomokuGameItem, GomokuView } from '../lib/api'
import { AppBackButton } from '../components/AppBackButton'
import { GameChat } from '../components/GameChat'
import { loadReaderSettings, useReaderTheme } from '../lib/readerSettings'
import { onEvent } from '../lib/events'

interface Props {
  onBack: () => void
}

const SIZE = 15
/** 边缘留半格，棋盘上的线才收得进来 */
const PAD = 100 / (SIZE * 2)
const SPAN = 100 - PAD * 2

function pos(i: number): number {
  return PAD + (i * SPAN) / (SIZE - 1)
}

/** 她执哪一方（旧存档缺字段按先手处理） */
function herOf(g: GomokuGameItem): 1 | 2 {
  return g.herPlayer === 2 ? 2 : 1
}

/** 他落子的预告：一小时内给分钟数，更远就说“忙完” */
function waitText(aiMoveAt: number | null): string {
  if (aiMoveAt == null) return '他在想棋…'
  const mins = Math.max(0, Math.round((aiMoveAt - Date.now()) / 60_000))
  if (mins <= 60) return `他在想棋，大约 ${Math.max(1, mins)} 分钟后落子`
  return '他在忙，忙完就落子'
}

function statusText(g: GomokuGameItem): string {
  switch (g.status) {
    case 'win':
      return '五连了，你赢！'
    case 'lose':
      return '他赢了。不服就再来一盘。'
    case 'draw':
      return '下满了，算和。'
    case 'quit':
      return '这盘你走了，他记下这一局。'
    default:
      return g.turn === herOf(g) ? '轮到你了' : waitText(g.aiMoveAt)
  }
}

/**
 * 五子棋：棋盘只在服务端，这里每 20 秒拉一次状态。
 * 他落子有「思考时间」（1~5 分钟，忙/睡就顺延），所以关掉页面也没关系，
 * 他落完会推通知。
 */
export function GomokuApp({ onBack }: Props) {
  const [view, setView] = useState<GomokuView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [first, setFirst] = useState<GomokuFirst>('me')
  // 背景跟着读书 app 的主题走（auto = 跟随系统 light/dark）
  const theme = useReaderTheme(loadReaderSettings().themeId)

  const apply = useCallback((v: GomokuView) => {
    setView(v)
    setError('')
    // 开局选择跟当前这局保持一致（续盘、再来一局都延用她上一局挑的那一边）
    if (v.game) setFirst(herOf(v.game) === 1 ? 'me' : 'him')
  }, [])

  const refresh = useCallback(() => {
    getGomoku()
      .then(apply)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : '加载失败'))
  }, [apply])

  useEffect(() => {
    refresh()
  }, [refresh])

  // 对局进行中才轮询；回到前台时立刻补一次
  const playing = view?.game?.status === 'playing'
  // 对局进行中：他落子由服务端推 'gomoku'，这里只管去取；
  // 回到前台时补一次（后台期间连接可能被系统掐了）
  useEffect(() => {
    if (!playing) return
    const off = onEvent('gomoku', refresh)
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [playing, refresh])

  // 他正在回话：等 'gomoku' 事件，不再每 2.5 秒问一次
  useEffect(() => {
    if (!view?.chatPending) return
    return onEvent('gomoku', refresh)
  }, [view?.chatPending, refresh])

  const run = useCallback(
    async (fn: () => Promise<GomokuView>) => {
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
  const myTurn = !!view?.myTurn && !busy
  const her = game ? herOf(game) : 1

  const last = game && game.moves.length > 0 ? game.moves[game.moves.length - 1] : null
  const winSet = new Set((game?.winLine ?? []).map(([x, y]) => y * SIZE + x))

  const cells: React.ReactNode[] = []
  if (game) {
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const i = y * SIZE + x
        const v = game.board[i]
        const isLast = !!last && last.x === x && last.y === y
        const inWin = winSet.has(i)
        if (v !== 0) {
          cells.push(
            <span
              key={i}
              className={`gomoku-stone ${v === her ? 'gomoku-stone--her' : 'gomoku-stone--him'}${inWin ? ' gomoku-stone--win' : ''}`}
              style={{ left: `${pos(x)}%`, top: `${pos(y)}%` }}
            >
              {isLast ? <i className="gomoku-stone-mark" /> : null}
            </span>,
          )
        } else if (myTurn) {
          cells.push(
            <button
              key={i}
              type="button"
              className="gomoku-point"
              aria-label={`落子在 ${x + 1} 列 ${y + 1} 行`}
              onClick={() => void run(() => gomokuMove(x, y))}
              style={{ left: `${pos(x)}%`, top: `${pos(y)}%` }}
            />,
          )
        }
      }
    }
  }

  const lines: React.ReactNode[] = []
  for (let i = 0; i < SIZE; i++) {
    lines.push(<span key={`h${i}`} className="gomoku-line gomoku-line--h" style={{ top: `${pos(i)}%` }} />)
    lines.push(<span key={`v${i}`} className="gomoku-line gomoku-line--v" style={{ left: `${pos(i)}%` }} />)
  }

  return (
    <div className="app-body gomoku-app" style={theme.vars as CSSProperties}>
      <div className="app-toolbar">
        <AppBackButton onBack={onBack} />
        <span className="app-toolbar-leading" />
      </div>

      {!game ? (
        <div className="gomoku-intro">
          <p>先手执<span className="gomoku-swatch gomoku-swatch--first" />紫，后手执<span className="gomoku-swatch gomoku-swatch--second" />白。挑一个吧。</p>
          <div className="gomoku-first-choices" role="radiogroup" aria-label="选择先手还是后手">
            <button
              type="button"
              role="radio"
              aria-checked={first === 'me'}
              className={`gomoku-choice${first === 'me' ? ' gomoku-choice--on' : ''}`}
              disabled={busy}
              onClick={() => setFirst('me')}
            >
              <span className="gomoku-choice-title">我执先手</span>
              <span className="gomoku-choice-sub">紫子，我先走</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={first === 'him'}
              className={`gomoku-choice${first === 'him' ? ' gomoku-choice--on' : ''}`}
              disabled={busy}
              onClick={() => setFirst('him')}
            >
              <span className="gomoku-choice-title">我执后手</span>
              <span className="gomoku-choice-sub">白子，他先走</span>
            </button>
          </div>
          <p className="gomoku-intro-note">他异步应战：有空一两分钟回一手，忙或睡着就等他有空。</p>
          <button type="button" className="gomoku-btn gomoku-btn--primary" disabled={busy} onClick={() => void run(() => startGomoku(first))}>
            开一局
          </button>
        </div>
      ) : (
        <>
          <div className={`gomoku-status${game.status !== 'playing' ? ' gomoku-status--end' : ''}`}>
            {statusText(game)}
          </div>
          {last ? (
            <div className="gomoku-last">
              {last.player === her ? '你' : '他'}落在 {last.x + 1} 列 {last.y + 1} 行
            </div>
          ) : null}
          <div className="gomoku-board">
            {lines}
            {cells}
          </div>
          <div className="gomoku-actions">
            {game.status === 'playing' ? (
              <button type="button" className="gomoku-btn" disabled={busy} onClick={() => void run(gomokuResign)}>
                认输
              </button>
            ) : (
              <button type="button" className="gomoku-btn gomoku-btn--primary" disabled={busy} onClick={() => void run(() => startGomoku(first))}>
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

      {error ? <div className="gomoku-error">{error}</div> : null}
    </div>
  )
}
