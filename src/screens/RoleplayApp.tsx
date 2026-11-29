import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { AppBackButton } from '../components/AppBackButton'
import { loadReaderSettings, useReaderTheme } from '../lib/readerSettings'
import { onEvent } from '../lib/events'
import {
  chooseRoleplayOption,
  deleteRoleplayHistory,
  endRoleplay,
  getRoleplay,
  getRoleplayCards,
  getRoleplayHistory,
  startRoleplay,
} from '../lib/api'
import type {
  RoleplayCard,
  RoleplayCardCatalog,
  RoleplayCardCategory,
  RoleplayCards,
  RoleplayGameItem,
  RoleplayRoundType,
  RoleplayView,
} from '../lib/api'

interface Props {
  onBack: () => void
}

const CATEGORY_LABELS: Record<RoleplayCardCategory, string> = {
  backgrounds: '世界背景',
  relationships: '你们的关系',
  genres: '故事类型',
}

const CATEGORIES: RoleplayCardCategory[] = ['backgrounds', 'relationships', 'genres']

const ROUND_HEADERS: Record<RoleplayRoundType, string> = {
  user: '你的回合 · 你先出招，他会接招',
  char: '他的回合 · 行动已公开，选一个反应',
  clash: '对撞回合 · 你们各自暗选，同时揭晓',
  final: '收尾回合 · 你的选择将决定结局',
}

const REVEAL_LABELS: Record<RoleplayRoundType, string> = {
  user: '你出招，他接招',
  char: '他出招，你反应',
  clash: '双方行动揭晓',
  final: '最终抉择',
}

const PENDING_COPY: Record<RoleplayRoundType, string> = {
  user: '你已经选好了，看他怎么接…',
  char: '你的反应已送出…',
  clash: '你已经选好了，他也做出了自己的选择…',
  final: '结局正在落下…',
}

// 旧存档可能缺少轮型字段，查表统一兜底，避免渲染空白
function revealLabel(type: RoleplayRoundType): string {
  return REVEAL_LABELS[type] ?? '剧情回合'
}

function roundHeader(type: RoleplayRoundType): string {
  return ROUND_HEADERS[type] ?? '本回合'
}

function pendingCopy(type: RoleplayRoundType): string {
  return PENDING_COPY[type] ?? '正在生成下一幕…'
}

function randomCards(catalog: RoleplayCardCatalog): RoleplayCards {
  return {
    backgrounds: pick(catalog.backgrounds).id,
    relationships: pick(catalog.relationships).id,
    genres: pick(catalog.genres).id,
  }
}

function pick(cards: RoleplayCard[]): RoleplayCard {
  return cards[Math.floor(Math.random() * cards.length)]
}

function formatHistoryDate(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function RoleplayApp({ onBack }: Props) {
  const [catalog, setCatalog] = useState<RoleplayCardCatalog | null>(null)
  const [cards, setCards] = useState<RoleplayCards | null>(null)
  const [view, setView] = useState<RoleplayView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // 历史记录：列表 → 点进去看整局剧情（只读回放）
  const [mode, setMode] = useState<'game' | 'history' | 'replay'>('game')
  const [history, setHistory] = useState<RoleplayGameItem[] | null>(null)
  const [replay, setReplay] = useState<RoleplayGameItem | null>(null)

  const apply = useCallback((next: RoleplayView) => {
    setView(next)
    // 后台生成失败的一次性报错也走这条通道（error 为 null 时清掉旧的）
    setError(next.error ?? '')
  }, [])

  const refresh = useCallback(async () => {
    try {
      const [nextCatalog, nextView] = await Promise.all([getRoleplayCards(), getRoleplay()])
      setCatalog(nextCatalog)
      setCards((current) => current ?? randomCards(nextCatalog))
      apply(nextView)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '加载失败')
    }
  }, [apply])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // 后台生成中：服务端一落盘就推 'roleplay'，这里只管去取，不再每 1.5 秒问一次
  useEffect(() => {
    if (!view?.pending) return
    return onEvent('roleplay', () => {
      getRoleplay().then(apply).catch((e: unknown) => setError(e instanceof Error ? e.message : '刷新失败'))
    })
  }, [view?.pending, apply])

  const game = view?.game ?? null
  const theme = useReaderTheme(loadReaderSettings().themeId)
  // 开场在后台生成中（可能来自关窗前的一次点击）：game 还没落盘，先占住抽卡界面等它接回
  const openingPending = !!view?.pending && !game
  const cardMap = useMemo(() => {
    if (!catalog) return null
    return {
      backgrounds: new Map(catalog.backgrounds.map((card) => [card.id, card])),
      relationships: new Map(catalog.relationships.map((card) => [card.id, card])),
      genres: new Map(catalog.genres.map((card) => [card.id, card])),
    }
  }, [catalog])

  // reconcile：失败后仍去拉一次服务端状态。重复点击「开始这一局」会收到 409
  // 「开场正在生成」，但其实后台已经在写了，拉一次才能接回轮询而不是卡死。
  const run = useCallback(
    async (operation: () => Promise<RoleplayView>, reconcile = false) => {
      setBusy(true)
      setError('')
      try {
        apply(await operation())
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : '操作失败'
        if (reconcile) {
          await refresh()
          setError(message)
        } else {
          setError(message)
        }
      } finally {
        setBusy(false)
      }
    },
    [apply, refresh],
  )

  const reroll = (category: RoleplayCardCategory) => {
    if (!catalog || !cards) return
    const choices = catalog[category].filter((card) => card.id !== cards[category])
    const next = pick(choices.length ? choices : catalog[category]).id
    setCards((previous) => previous ? { ...previous, [category]: next } : previous)
  }

  const openHistory = async () => {
    setMode('history')
    setError('')
    try {
      setHistory((await getRoleplayHistory()).games)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '历史记录加载失败')
    }
  }

  const removeHistory = async (id: string) => {
    setError('')
    try {
      const next = await deleteRoleplayHistory(id)
      setHistory(next.games)
      if (replay?.id === id) {
        setReplay(null)
        setMode('history')
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '删除失败')
    }
  }

  const historyList = (
    <div className="roleplay-scroll">
      <div className="roleplay-history">
        <div className="roleplay-eyebrow">本机的 AU 存档</div>
        <h1>历史记录</h1>
        <p className="roleplay-muted">每讲完一局（含提前收尾）都会留一份完整剧情，点开可以重看，也可以随时删掉。</p>
        {history === null ? (
          <p className="roleplay-muted">正在翻档案…</p>
        ) : history.length === 0 ? (
          <p className="roleplay-muted">还没有讲完的故事。先演一局，结局会自动存进这里。</p>
        ) : (
          <ul className="roleplay-history-list">
            {history.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="roleplay-history-item"
                  onClick={() => {
                    setReplay(item)
                    setMode('replay')
                  }}
                >
                  <div className="roleplay-history-tags">
                    {CATEGORIES.map((category) => (
                      <span key={category}>{item.cardLabels[category]}</span>
                    ))}
                    <span className="roleplay-history-date">{formatHistoryDate(item.endedAt ?? item.startedAt)}</span>
                  </div>
                  <strong>{item.premise}</strong>
                  <p>{item.ending ?? `停在第 ${item.round} 轮`}</p>
                </button>
                <button
                  type="button"
                  className="roleplay-history-delete"
                  aria-label="删除这条记录"
                  onClick={() => void removeHistory(item.id)}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )

  const replayView = replay ? (
    <div className="roleplay-scroll">
      <div className="roleplay-story">
        <div className="roleplay-world-tags">
          {CATEGORIES.map((category) => (
            <span key={category}>{replay.cardLabels[category]}</span>
          ))}
        </div>
        <h1>{replay.premise}</h1>
        <div className="roleplay-cast">
          <span>你 · {replay.userRole}</span>
          <span>他 · {replay.charRole}</span>
        </div>
        {replay.turns.map((turn) => (
          <article className="roleplay-beat" key={turn.round}>
            <div className="roleplay-beat-label">第 {turn.round} 轮 · {revealLabel(turn.type)}</div>
            <p className="roleplay-choice-line"><b>{turn.type === 'char' ? '你（反应）' : '你'}</b>{turn.userChoice}</p>
            {turn.charChoice ? <p className="roleplay-choice-line"><b>他</b>{turn.charChoice}</p> : null}
            <p className="roleplay-beat-text">{turn.beat}</p>
          </article>
        ))}
        {replay.ending ? (
          <section className="roleplay-ending">
            <div className="roleplay-ending-label">故事结局</div>
            <p>{replay.ending}</p>
            <div className="roleplay-roast">
              <div>戏外的他</div>
              <p>{replay.roast}</p>
            </div>
          </section>
        ) : (
          <p className="roleplay-muted">这一局停在了第 {replay.round} 轮，没有写下结局。</p>
        )}
      </div>
    </div>
  ) : null

  const content = mode === 'history' ? historyList
    : mode === 'replay' ? replayView
    : !game ? (
    <div className="roleplay-scroll">
      <div className="roleplay-intro">
        <div className="roleplay-eyebrow">ALTERNATE UNIVERSE · SHORT STORY</div>
        <h1>抽一组卡，演一段故事</h1>
        <p>世界、关系和类型每次重组。你出招、他出招、正面暗选对撞，四种回合节奏交替，四轮内必然迎来结局。</p>
        {catalog && cards ? (
          <div className="roleplay-cards">
            {CATEGORIES.map((category) => {
              const card = cardMap?.[category].get(cards[category])
              return (
                <article className={`roleplay-card roleplay-card--${category}`} key={category}>
                  <div className="roleplay-card-top">
                    <span>{CATEGORY_LABELS[category]}</span>
                    <button type="button" disabled={busy} onClick={() => reroll(category)} aria-label={`重抽${CATEGORY_LABELS[category]}`}>
                      ↻ 重抽
                    </button>
                  </div>
                  <strong>{card?.label}</strong>
                  <p>{card?.detail}</p>
                </article>
              )
            })}
          </div>
        ) : (
          <p className="roleplay-muted">正在洗牌…</p>
        )}
        <div className="roleplay-intro-actions">
          <button
            type="button"
            className="roleplay-button roleplay-button--primary"
            disabled={busy || openingPending || !cards}
            onClick={() => cards && void run(() => startRoleplay(cards), true)}
          >
            {busy || openingPending ? '正在写开场…' : '开始这一局'}
          </button>
          <button type="button" className="roleplay-text-button" disabled={busy || openingPending || !catalog} onClick={() => catalog && setCards(randomCards(catalog))}>
            整组重抽
          </button>
        </div>
        <p className="roleplay-footnote">
          {openingPending ? '开场正在后台生成，写好会自动进入这一幕…' : '最多四轮 · 不限结局 · 随时可以提前收尾'}
        </p>
      </div>
    </div>
  ) : (
    <div className="roleplay-scroll">
      <div className="roleplay-story">
        <div className="roleplay-world-tags">
          {CATEGORIES.map((category) => (
            <span key={category}>{game.cardLabels[category]}</span>
          ))}
        </div>
        <h1>{game.premise}</h1>
        <div className="roleplay-cast">
          <span>你 · {game.userRole}</span>
          <span>他 · {game.charRole}</span>
        </div>

        {game.turns.map((turn) => (
          <article className="roleplay-beat" key={turn.round}>
            <div className="roleplay-beat-label">第 {turn.round} 轮 · {revealLabel(turn.type)}</div>
            <p className="roleplay-choice-line"><b>{turn.type === 'char' ? '你（反应）' : '你'}</b>{turn.userChoice}</p>
            {turn.charChoice ? <p className="roleplay-choice-line"><b>他</b>{turn.charChoice}</p> : null}
            <p className="roleplay-beat-text">{turn.beat}</p>
          </article>
        ))}

        {game.status === 'playing' && game.current ? (
          <>
            <section className="roleplay-scene">
              <div className="roleplay-round">第 {game.round} / {game.maxRounds} 轮 · {roundHeader(game.current.roundType)}</div>
              <p>{game.current.scene}</p>
              {game.current.roundType === 'char' && game.current.charMove ? (
                <div className="roleplay-char-move">
                  <span className="roleplay-char-move-label">他的行动</span>
                  <p>{game.current.charMove}</p>
                </div>
              ) : null}
              <h2>{game.current.prompt}</h2>
            </section>
            {view?.pending ? (
              <div className="roleplay-reveal-wait">{pendingCopy(game.current.roundType)}</div>
            ) : (
              <div className="roleplay-choice-area">
                <div className="roleplay-options">
                  {game.current.userOptions.map((option, index) => (
                    <button
                      type="button"
                      className="roleplay-option"
                      key={`${game.round}-${index}`}
                      disabled={busy}
                      onClick={() => void run(() => chooseRoleplayOption(index, game.round))}
                    >
                      <span>{String.fromCharCode(65 + index)}</span>
                      {option}
                    </button>
                  ))}
                </div>
                {game.current.roundType === 'clash' ? (
                  <div className="roleplay-char-hidden" aria-label="他有三个选项，已暗中选好">
                    <span className="roleplay-hidden-card">?</span>
                    <span className="roleplay-hidden-copy">他也有三个行动，已经暗选</span>
                  </div>
                ) : null}
              </div>
            )}
            <button
              type="button"
              className="roleplay-text-button roleplay-end-button"
              disabled={busy || view?.pending}
              onClick={() => void run(endRoleplay)}
            >
              就到这里，直接收尾
            </button>
          </>
        ) : (
          <section className="roleplay-ending">
            <div className="roleplay-ending-label">故事结局</div>
            <p>{game.ending}</p>
            <div className="roleplay-roast">
              <div>戏外的他</div>
              <p>{game.roast}</p>
            </div>
            <button
              type="button"
              className="roleplay-button roleplay-button--primary"
              disabled={busy || view?.pending}
              onClick={() => {
                setView({ game: null, pending: false, error: null })
                setCards(catalog ? randomCards(catalog) : null)
              }}
            >
              再抽一局
            </button>
          </section>
        )}
      </div>
    </div>
  )

  return (
    <div className="app-body roleplay-app" style={theme.vars as CSSProperties}>
      <div className="app-toolbar">
        <AppBackButton onBack={mode === 'history' ? () => setMode('game') : mode === 'replay' ? () => setMode('history') : onBack} />
        {mode === 'game' ? (
          <button type="button" className="app-toolbar-btn" onClick={() => void openHistory()}>历史</button>
        ) : mode === 'replay' && replay ? (
          <button type="button" className="app-toolbar-btn danger" onClick={() => void removeHistory(replay.id)}>删除</button>
        ) : (
          <span className="app-toolbar-leading" />
        )}
      </div>
      {content}
      {busy ? <div className="roleplay-loading">剧情正在发生…</div> : null}
      {error ? <div className="roleplay-error">{error}</div> : null}
    </div>
  )
}
