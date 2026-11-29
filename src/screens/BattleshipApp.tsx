import { type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  BATTLESHIP_SIZE,
  battleshipFire,
  battleshipGiveup,
  battleshipReshuffle,
  getBattleship,
  startBattleship,
} from '../lib/api'
import type { BattleshipGameItem, BattleshipMark, BattleshipView } from '../lib/api'
import { AppBackButton } from '../components/AppBackButton'
import { GameChat } from '../components/GameChat'
import { loadReaderSettings, useReaderTheme } from '../lib/readerSettings'
import { onEvent } from '../lib/events'

interface Props {
  onBack: () => void
}

const SIZE = BATTLESHIP_SIZE
const CELLS = SIZE * SIZE

/** 给人类看的坐标，和服务端 coordLabel 一致：A1 ~ H8 */
function coordLabel(cell: number): string {
  return `${String.fromCharCode(65 + Math.floor(cell / SIZE))}${(cell % SIZE) + 1}`
}

function coordList(cells: number[]): string {
  return cells.map(coordLabel).join('、')
}

/** 他回炮的预告：一小时内给分钟数，更远就说“忙完” */
function waitText(aiMoveAt: number | null): string {
  if (aiMoveAt == null) return '他在瞄…'
  const mins = Math.max(0, Math.round((aiMoveAt - Date.now()) / 60_000))
  if (mins <= 60) return `他在瞄，大约 ${Math.max(1, mins)} 分钟后回炮`
  return '他在忙，忙完就回炮'
}

function statusText(game: BattleshipGameItem, canFire: boolean): string {
  switch (game.status) {
    case 'win':
      return '他的舰队全沉了，这局是你的。'
    case 'lose':
      return '你的舰队沉完了。不服就再来一局。'
    case 'draw':
      return '最后一轮互相打光，算平局。'
    case 'quit':
      return '你收了旗，他记下这一局。'
    default:
      return canFire ? `第 ${game.round} 轮，该你齐射了` : waitText(game.aiMoveAt)
  }
}

/** 把射击结果按格子摊平，画棋盘时 O(1) 查 */
function toMap(marks: BattleshipMark[]): Map<number, BattleshipMark> {
  const m = new Map<number, BattleshipMark>()
  for (const mark of marks) m.set(mark.cell, mark)
  return m
}

/** 船身胶囊的几何：按整格定位，四周留 0.16 格缝隙，横竖都是圆头 */
function shipStyle(cells: number[]): CSSProperties {
  const GAP = 0.16
  const row = Math.floor(cells[0] / SIZE)
  const col = cells[0] % SIZE
  const span = cells.length
  const horizontal = span === 1 || Math.floor(cells[1] / SIZE) === row
  const w = horizontal ? span : 1
  const h = horizontal ? 1 : span
  return {
    left: `${((col + GAP) / SIZE) * 100}%`,
    top: `${((row + GAP) / SIZE) * 100}%`,
    width: `${((w - GAP * 2) / SIZE) * 100}%`,
    height: `${((h - GAP * 2) / SIZE) * 100}%`,
  }
}

/** 棋盘外圈刻度：上边 1~8（列），左边 A~H（行），和 coordLabel 的读法一致 */
function AxisLabels() {
  return (
    <>
      <span className="bs-axis bs-axis--cols" aria-hidden>
        {Array.from({ length: SIZE }, (_, i) => (
          <i key={i}>{i + 1}</i>
        ))}
      </span>
      <span className="bs-axis bs-axis--rows" aria-hidden>
        {Array.from({ length: SIZE }, (_, i) => (
          <i key={i}>{String.fromCharCode(65 + i)}</i>
        ))}
      </span>
    </>
  )
}

/** 规则弹窗的内容，点开顶栏的 i 显示；theme 变量由调用方传进来（弹窗挂在 .bs-app 外面） */
function RulesDialog({ style, onClose }: { style: CSSProperties; onClose: () => void }) {
  const items: { title: string; body: ReactNode }[] = [
    {
      title: '海域',
      body: '8×8 的棋盘，行是 A~H，列是 1~8，一个格子就是一个坐标（比如 D6）。',
    },
    {
      title: '舰队',
      body: (
        <>
          各有 4 条船，占{' '}
          <span className="bs-len">4</span>
          <span className="bs-len">3</span>
          <span className="bs-len">3</span>
          <span className="bs-len">2</span>{' '}
          格，排布由系统摊好；开第一炮之前可以「换个排布」，开炮之后就定死了。
        </>
      ),
    },
    {
      title: '齐射',
      body: '一轮最多挑 4 个格子开炮，两边同时打：你开完炮他就开始瞄，他有空才回，所以一局能打上一下午。',
    },
    {
      title: '命中与击沉',
      body: '炮弹落在船的格子上算「命中」，但船不会立刻沉——一条船的所有格子都中弹才「击沉」，这时「在航」的船数才会减一。',
    },
    {
      title: '胜负',
      body: '先把他 4 条船全部打沉就赢；你的先沉完就输；最后一轮两边互相打光算平局。',
    },
  ]
  return (
    <div className="bs-rules-overlay" style={style} role="presentation" onClick={onClose}>
      <div className="bs-rules-panel" role="dialog" aria-label="规则说明" onClick={(e) => e.stopPropagation()}>
        <div className="bs-rules-title">规则</div>
        <ul className="bs-rules-list">
          {items.map((it) => (
            <li key={it.title}>
              <b>{it.title}</b>
              <span>{it.body}</span>
            </li>
          ))}
        </ul>
        <button type="button" className="bs-btn bs-btn--primary" onClick={onClose}>
          知道了
        </button>
      </div>
    </div>
  )
}

/**
 * 海战棋（Salvo 规则）：一轮四发，两边同时开炮。
 * 他的舰队只存在服务端，这里拿到的永远只是「我打出去的那几发中了没有」。
 */
export function BattleshipApp({ onBack }: Props) {
  const [view, setView] = useState<BattleshipView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState<number[]>([])
  const [rulesOpen, setRulesOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const [shell, setShell] = useState<HTMLElement | null>(null)
  const theme = useReaderTheme(loadReaderSettings().themeId)

  useEffect(() => {
    setShell(rootRef.current?.closest('.app-shell') ?? null)
  }, [])

  useEffect(() => {
    if (!rulesOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRulesOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [rulesOpen])

  // resetTarget=true：主动操作（出海/开炮/换排布/收旗）后清空瞄准；
  // 后台轮询走 false，保留她正在挑的格子，只把已经打过的剔掉，免得每 20 秒把瞄准冲没。
  const apply = useCallback((v: BattleshipView, resetTarget = false) => {
    setView(v)
    setError('')
    if (resetTarget) {
      setTarget([])
      return
    }
    setTarget((prev) => {
      if (prev.length === 0) return prev
      const fired = new Set((v.game?.herShots ?? []).map((m) => m.cell))
      const next = prev.filter((c) => !fired.has(c))
      return next.length === prev.length ? prev : next
    })
  }, [])

  const refresh = useCallback(() => {
    getBattleship()
      .then((v) => apply(v))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : '加载失败'))
  }, [apply])

  useEffect(() => {
    refresh()
  }, [refresh])

  // 对局进行中才轮询；回到前台时立刻补一次
  const playing = view?.game?.status === 'playing'
  // 对局进行中：他落子由服务端推 'battleship'，这里只管去取；
  // 回到前台时补一次（后台期间连接可能被系统掐了）
  useEffect(() => {
    if (!playing) return
    const off = onEvent('battleship', refresh)
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [playing, refresh])

  // 他正在回话：等 'battleship' 事件，不再每 2.5 秒问一次
  useEffect(() => {
    if (!view?.chatPending) return
    return onEvent('battleship', refresh)
  }, [view?.chatPending, refresh])

  const run = useCallback(
    async (fn: () => Promise<BattleshipView>) => {
      setBusy(true)
      try {
        apply(await fn(), true)
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : '操作失败')
      } finally {
        setBusy(false)
      }
    },
    [apply],
  )

  const game = view?.game ?? null
  const canFire = !!view?.canFire && !busy
  const volley = view?.volley ?? 4

  const hisMarks = useMemo(() => toMap(game?.herShots ?? []), [game])
  const herMarks = useMemo(() => toMap(game?.hisShots ?? []), [game])

  const toggleTarget = (cell: number) => {
    if (!canFire || hisMarks.has(cell)) return
    setTarget((prev) => {
      if (prev.includes(cell)) return prev.filter((c) => c !== cell)
      if (prev.length >= volley) return [...prev.slice(1), cell]
      return [...prev, cell]
    })
  }

  const lastVolley = game && game.history.length ? game.history[game.history.length - 1] : null

  // 上一轮双方的落点，用来在高亮「刚打过的格子」
  const { herLastShots, hisLastShots } = useMemo(() => {
    const last = game && game.history.length ? game.history[game.history.length - 1] : null
    return {
      herLastShots: new Set(last?.player === 1 ? last.shots : []),
      hisLastShots: new Set(last?.player === 2 ? last.shots : []),
    }
  }, [game])

  const herCells: React.ReactNode[] = []
  const hisCells: React.ReactNode[] = []
  const hulls: React.ReactNode[] = []
  if (game) {
    // 她的海图：船看得见，他的落点标在上面
    const shipAt = new Map<number, { hit: boolean; sunk: boolean }>()
    game.herBoard.forEach((ship, i) => {
      const sunk = ship.hits.length >= ship.len
      for (const c of ship.cells) shipAt.set(c, { hit: ship.hits.includes(c), sunk })
      hulls.push(
        <span
          key={i}
          className={`bs-hull bs-hull--${ship.len}${sunk ? ' bs-hull--sunk' : ''}`}
          style={shipStyle(ship.cells)}
          aria-hidden
        />,
      )
    })
    for (let cell = 0; cell < CELLS; cell++) {
      const ship = shipAt.get(cell)
      const mark = herMarks.get(cell)
      herCells.push(
        <span
          key={cell}
          className={
            'bs-cell' +
            `${ship?.hit ? ' bs-cell--hit' : ''}` +
            `${ship?.sunk ? ' bs-cell--sunk' : ''}${!ship && mark ? ' bs-cell--miss' : ''}` +
            `${hisLastShots.has(cell) ? ' bs-cell--last' : ''}`
          }
        >
          {ship?.hit ? <i className="bs-mark bs-mark--hit" /> : null}
          {!ship && mark ? <i className="bs-mark bs-mark--miss" /> : null}
        </span>,
      )
    }
    // 他的海图：只有她打过的格子有信息，其余一片空白
    for (let cell = 0; cell < CELLS; cell++) {
      const mark = hisMarks.get(cell)
      const picked = target.includes(cell)
      if (mark) {
        hisCells.push(
          <span
            key={cell}
            className={
              'bs-cell bs-cell--fired' +
              `${mark.hit ? ' bs-cell--hit' : ' bs-cell--miss'}` +
              `${mark.sunk ? ' bs-cell--sunk' : ''}${herLastShots.has(cell) ? ' bs-cell--last' : ''}`
            }
          >
            <i className={`bs-mark bs-mark--${mark.hit ? 'hit' : 'miss'}`} />
          </span>,
        )
      } else if (canFire) {
        hisCells.push(
          <button
            key={cell}
            type="button"
            className={`bs-cell bs-cell--aim${picked ? ' bs-cell--picked' : ''}`}
            aria-label={`瞄准 ${coordLabel(cell)}${picked ? `（已选中，第 ${target.indexOf(cell) + 1} 发）` : ''}`}
            onClick={() => toggleTarget(cell)}
          >
            {picked ? <i className="bs-mark bs-mark--aim">{target.indexOf(cell) + 1}</i> : null}
          </button>,
        )
      } else {
        hisCells.push(<span key={cell} className="bs-cell" />)
      }
    }
  }

  return (
    <div ref={rootRef} className="app-body bs-app" style={theme.vars as CSSProperties}>
      <div className="app-toolbar">
        <AppBackButton onBack={onBack} />
        <span className="app-toolbar-leading" />
        <button
          type="button"
          className="bs-info-btn"
          aria-label="规则说明"
          aria-haspopup="dialog"
          onClick={() => setRulesOpen(true)}
        >
          i
        </button>
      </div>

      {!game ? (
        <div className="bs-intro">
          <p>
            8×8 的海域，你 4 条船（<span className="bs-len">4</span>
            <span className="bs-len">3</span>
            <span className="bs-len">3</span>
            <span className="bs-len">2</span> 格），他也一样。排布系统摊好，开第一炮之前可以换。
          </p>
          <p className="bs-intro-note">
            一轮四发，两边同时开炮：你打完他就开始瞄，他有空才回。所以一局能打上一下午，急不得。
          </p>
          <button
            type="button"
            className="bs-btn bs-btn--primary"
            disabled={busy}
            onClick={() => void run(startBattleship)}
          >
            出海
          </button>
        </div>
      ) : (
        <>
          <div className={`bs-status${game.status !== 'playing' ? ' bs-status--end' : ''}`}>
            {statusText(game, !!view?.canFire)}
          </div>
          <div className="bs-fleet">
            <span className="bs-fleet-item">
              你的船 <b>{game.herAlive}</b>/{game.herBoard.length}
            </span>
            <span className="bs-fleet-item">
              他的船 <b>{game.hisAlive}</b>/{game.herBoard.length}
            </span>
            <span className="bs-fleet-round">第 {game.round} 轮</span>
          </div>

          <div className="bs-boards">
            <section className="bs-section">
              <h3 className="bs-section-title">
                你的海图
                <span className="bs-section-tag">
                  {game.herAlive}/{game.herBoard.length} 艘在航
                </span>
              </h3>
              <div className="bs-board">
                <AxisLabels />
                <div className="bs-board-inner">
                  <span className="bs-sea" aria-hidden>
                    <span className="bs-grid" />
                    {hulls}
                  </span>
                  {herCells}
                </div>
              </div>
              <p className="bs-section-note">
                {herMarks.size > 0 ? `他往你海域里打了 ${herMarks.size} 发` : '他还没开炮'}
              </p>
            </section>

            <section className="bs-section">
              <h3 className="bs-section-title">
                他的海图
                <span className="bs-section-tag">
                  {game.hisAlive}/{game.herBoard.length} 艘在航
                </span>
              </h3>
              <div className="bs-board bs-board--target">
                <AxisLabels />
                <div className="bs-board-inner">
                  <span className="bs-sea" aria-hidden>
                    <span className="bs-grid" />
                  </span>
                  {hisCells}
                </div>
              </div>
              <p className="bs-section-note">
                {canFire
                  ? `挑 ${volley} 格开炮（已选 ${target.length}）`
                  : game.status === 'playing'
                    ? '等他那轮打完'
                    : '这局结束了'}
              </p>
            </section>
          </div>

          {lastVolley ? (
            <div className="bs-last">
              {lastVolley.player === 1 ? '你' : '他'}第 {lastVolley.round} 轮打了{' '}
              {coordList(lastVolley.shots)}
              {lastVolley.hits.length > 0 ? `，命中 ${lastVolley.hits.length} 发` : '，全部落空'}
              {lastVolley.sunk.length > 0 ? '，打沉一条' : ''}
            </div>
          ) : null}

          <div className="bs-actions">
            {game.status === 'playing' ? (
              <>
                {view?.canReshuffle ? (
                  <button
                    type="button"
                    className="bs-btn"
                    disabled={busy}
                    onClick={() => void run(battleshipReshuffle)}
                  >
                    换个排布
                  </button>
                ) : null}
                {canFire ? (
                  <button
                    type="button"
                    className="bs-btn bs-btn--primary"
                    disabled={target.length !== volley}
                    onClick={() => void run(() => battleshipFire([...target].sort((a, b) => a - b)))}
                  >
                    开炮
                  </button>
                ) : null}
                <button
                  type="button"
                  className="bs-btn"
                  disabled={busy}
                  onClick={() => void run(battleshipGiveup)}
                >
                  收旗
                </button>
              </>
            ) : (
              <button
                type="button"
                className="bs-btn bs-btn--primary"
                disabled={busy}
                onClick={() => void run(startBattleship)}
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

      {error ? <div className="bs-error">{error}</div> : null}

      {/* 弹窗要盖住整个应用，但 .app-body 是能滚动的，absolute 会跟着内容一起滚走，
          所以挂到外层不滚动的 .app-shell 上 */}
      {rulesOpen && shell
        ? createPortal(
            <RulesDialog style={theme.vars as CSSProperties} onClose={() => setRulesOpen(false)} />,
            shell,
          )
        : null}
    </div>
  )
}
