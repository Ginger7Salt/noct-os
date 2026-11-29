import { useCallback, useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import type { Character } from '../lib/types'
import type { BookState, InboxOutcome, ReadingNote, Shelf, ShelfEntry } from '../lib/api'
import {
  activateBook,
  bookTick,
  deleteBook,
  deleteBookNote,
  getBook,
  getShelf,
  markBookNotesRead,
  scanInbox,
  setBookProgress,
} from '../lib/api'
import { loadReaderSettings, useReaderTheme } from '../lib/readerSettings'
import { onEvent } from '../lib/events'
import { ReaderView } from './ReaderView'

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / M月D日 */
function noteTime(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

/** 字数：一万以上折成「N.N 万字」 */
function wordCount(n: number): string {
  return n >= 10_000 ? `${(n / 10_000).toFixed(1)} 万字` : `${n} 字`
}

/** 封面配色：按书名+id 算一个稳定的色相，同一本书每次都是同一个颜色 */
function coverStyle(seed: string): CSSProperties {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360
  return {
    backgroundImage: `linear-gradient(155deg, hsl(${h} 34% 34%), hsl(${(h + 42) % 360} 40% 16%))`,
  }
}

function BookHeader({
  character,
  status,
  onBack,
}: {
  character: Character
  status: string
  onBack: () => void
}) {
  return (
    <div className="books-header">
      <button type="button" className="books-back" onClick={onBack} aria-label="返回桌面">
        <svg
          width="21"
          height="21"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M14.5 5.5 8 12l6.5 6.5" />
        </svg>
      </button>
      <div className="books-header-avatar">
        {character.avatar ? (
          <img src={character.avatar} alt="" />
        ) : (
          <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
            <path d="M20.4 14.9A8.6 8.6 0 0 1 9.1 3.6a8.6 8.6 0 1 0 11.3 11.3Z" />
          </svg>
        )}
      </div>
      <div className="books-header-status">{status}</div>
    </div>
  )
}

function NoteRow({
  note,
  character,
  onOpen,
  onDelete,
}: {
  note: ReadingNote
  character: Character
  onOpen: (n: ReadingNote) => void
  onDelete: (n: ReadingNote) => void
}) {
  return (
    <div
      className={`books-noterow ${note.author}${note.read ? '' : ' is-unread'}`}
      onClick={() => onOpen(note)}
    >
      <div className="books-noterow-head">
        <span className="books-noterow-who">{note.author === 'char' ? character.name : '你'}</span>
        <span className="books-noterow-time">{noteTime(note.createdAt)}</span>
        <button
          type="button"
          className="books-noterow-del"
          aria-label="删除批注"
          onClick={(e) => {
            e.stopPropagation()
            onDelete(note)
          }}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
          >
            <path d="M5 5l14 14M19 5 5 19" />
          </svg>
        </button>
      </div>
      <div className="books-noterow-text">{note.text}</div>
      {note.replies.length > 0 && (
        <div className="books-noterow-replies">
          {note.replies.map((r, i) => (
            <div className={`books-reply ${r.author}`} key={i}>
              <span className="books-reply-who">{r.author === 'char' ? character.name : '你'}</span>
              <span>{r.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

interface Props {
  character: Character
  onBack: () => void
}

/** 书房：书架 + 共读入口。他读到哪、写了什么批注，全在服务端 */
export function BookApp({ character, onBack }: Props) {
  const [state, setState] = useState<BookState | null>(null)
  const [books, setBooks] = useState<ShelfEntry[]>([])
  const [inboxDir, setInboxDir] = useState('')
  const [pending, setPending] = useState<{ name: string; size: number }[]>([])
  const [outcomes, setOutcomes] = useState<InboxOutcome[]>([])
  const [loading, setLoading] = useState(true)
  const [scanning, setScanning] = useState(false)
  const [inboxOpen, setInboxOpen] = useState(false)
  const [sheet, setSheet] = useState<ShelfEntry | null>(null)
  const [error, setError] = useState('')
  const [view, setView] = useState<'shelf' | 'reader'>('shelf')
  const [focusNote, setFocusNote] = useState<ReadingNote | null>(null)

  const apply = useCallback((s: BookState) => setState(s), [])

  const refresh = useCallback(() => {
    getShelf()
      .then((s: Shelf) => {
        setBooks(s.books)
        setInboxDir(s.inbox.dir)
        setPending(s.inbox.pending)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    let alive = true
    Promise.all([getBook(), getShelf()])
      .then(([b, s]) => {
        if (!alive) return
        apply(b)
        setBooks(s.books)
        setInboxDir(s.inbox.dir)
        setPending(s.inbox.pending)
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : '加载失败'))
      .finally(() => alive && setLoading(false))
    // 书架先渲染出来，书状态慢一点也没关系
    getBook()
      .then((b) => alive && apply(b))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [apply])

  // 他读到哪、写了什么批注，由服务端推 'book' 事件；不再每 45 秒问一次
  useEffect(() => {
    if (!state?.book) return
    return onEvent('book', () => {
      getBook()
        .then(apply)
        .catch(() => {})
    })
  }, [state?.book, apply])

  const doScan = () => {
    setScanning(true)
    setError('')
    scanInbox()
      .then((r) => {
        setOutcomes(r.outcomes)
        setBooks(r.books)
        setPending([])
        return getBook()
      })
      .then(apply)
      .catch((e) => setError(e instanceof Error ? e.message : '扫描失败'))
      .finally(() => setScanning(false))
  }

  const openBook = (b: ShelfEntry) => {
    setError('')
    setSheet(null)
    const go = (s: BookState) => {
      apply(s)
      refresh()
      setView('reader')
    }
    if (b.active) {
      setFocusNote(null)
      setView('reader')
    } else {
      activateBook(b.id)
        .then((r) => go(r.state))
        .catch((e) => setError(e instanceof Error ? e.message : '切换失败'))
    }
  }

  const switchTo = (b: ShelfEntry) => {
    setSheet(null)
    if (b.active) return
    activateBook(b.id)
      .then((r) => {
        apply(r.state)
        setBooks(r.books)
      })
      .catch(() => setError('切换失败'))
  }

  const dropBook = (b: ShelfEntry) => {
    setSheet(null)
    if (!window.confirm(`确定弃书《${b.title}》？这本的批注和进度都会清空。`)) return
    deleteBook(b.id)
      .then((r) => {
        apply(r.state)
        setBooks(r.books)
        setView('shelf')
      })
      .catch(() => setError('删除失败'))
  }

  const openNote = (n: ReadingNote) => {
    setFocusNote(n)
    setView('reader')
    markBookNotesRead()
      .then(apply)
      .catch(() => {})
  }

  const removeNote = (n: ReadingNote) => {
    if (!window.confirm('删除这条批注？它下面的回复也会一起删掉。')) return
    deleteBookNote(n.id)
      .then((s) => {
        apply(s)
        if (focusNote?.id === n.id) setFocusNote(null)
      })
      .catch(() => setError('删除失败'))
  }

  const theme = useReaderTheme(loadReaderSettings().themeId)
  const style = theme.vars as CSSProperties

  if (loading) {
    return (
      <div className="books-screen" style={style}>
        <BookHeader character={character} status="正在打开书房…" onBack={onBack} />
        <div className="books-scroll">
          <div className="books-loading">正在打开书房…</div>
        </div>
      </div>
    )
  }

  if (state?.book && view === 'reader') {
    return (
      <ReaderView
        st={state}
        character={character}
        focusNote={focusNote}
        onState={apply}
        onBack={() => {
          setFocusNote(null)
          setView('shelf')
          bookTick()
            .then(apply)
            .catch(() => {})
          refresh()
        }}
      />
    )
  }

  const active = books.find((b) => b.active) ?? null
  const failed = outcomes.filter((o) => !o.ok)
  const ok = outcomes.filter((o) => o.ok)

  return (
    <div className="books-screen" style={style}>
      <BookHeader
        character={character}
        status={active ? `正在共读《${active.title}》` : '书架是空的'}
        onBack={onBack}
      />
      <div className="books-scroll">
        <div className="books-title">书房</div>
        {error && <div className="config-status-err">{error}</div>}

        {books.length === 0 && (
          <div className="books-empty">
            <div className="books-empty-art">
              <svg
                width="46"
                height="46"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 6.5C10.5 5 8.5 4.5 4 4.8v12.4c4.5-.3 6.5.2 8 1.7 1.5-1.5 3.5-2 8-1.7V4.8c-4.5-.3-6.5.2-8 1.7Z" />
                <path d="M12 6.5v12.1" />
              </svg>
            </div>
            <p className="books-empty-title">书架上还没有书</p>
            <p className="books-empty-sub">
              把 EPUB 或 TXT 丢进导入文件夹，点下面的「导入书籍」，
              <br />
              {character.name} 会陪你一起读，随手写批注给你看。
            </p>
          </div>
        )}

        {active && (
          <section className="books-section">
            <h2 className="books-section-title">继续阅读</h2>
            <div className="books-continue">
              <button
                type="button"
                className="books-cover is-large"
                style={coverStyle(active.title + active.id)}
                onClick={() => openBook(active)}
                aria-label={`继续阅读《${active.title}》`}
              >
                <span className="books-cover-spine" />
                <span className="books-cover-title">{active.title}</span>
                <span className="books-cover-author">{active.author || ''}</span>
              </button>
              <div className="books-continue-info">
                <div className="books-continue-name">{active.title}</div>
                <div className="books-continue-meta">
                  {active.author || '佚名'} · {active.chapters} 章 · {wordCount(active.totalChars)}
                </div>
                <div className="books-bars">
                  <div className="books-bar-row">
                    <span className="books-bar-who">你</span>
                    <span className="books-bar-track">
                      <span className="books-bar-fill is-me" style={{ width: `${active.userPct}%` }} />
                    </span>
                    <span className="books-bar-pct">{active.userPct}%</span>
                  </div>
                  <div className="books-bar-row">
                    <span className="books-bar-who">{character.name}</span>
                    <span className="books-bar-track">
                      <span className="books-bar-fill is-him" style={{ width: `${active.charPct}%` }} />
                    </span>
                    <span className="books-bar-pct">{active.charPct}%</span>
                  </div>
                </div>
                <button type="button" className="books-continue-btn" onClick={() => openBook(active)}>
                  继续阅读
                </button>
              </div>
            </div>
          </section>
        )}

        {state?.book && (
          <div className="books-noteblock">
            <div className="books-section-head">
              <h2 className="books-section-title">
                批注
                <span className="books-section-count">{state.notes.length}</span>
                {state.unread > 0 && <span className="books-newtag">{state.unread} 条新</span>}
              </h2>
              <button
                type="button"
                className="books-jump"
                onClick={() => {
                  setBookProgress(state.charPos)
                    .then((s) => {
                      apply(s)
                      setView('reader')
                    })
                    .catch(() => {})
                }}
              >
                跳到他读的位置
              </button>
            </div>
            <div className="books-notegroup">
              {state.notes.length === 0 && (
                <div className="books-noteempty">
                  还没有批注。读起来之后，{character.name} 会时不时在书页上留一句话。
                </div>
              )}
              {[...state.notes].reverse().map((n) => (
                <NoteRow
                  key={n.id}
                  note={n}
                  character={character}
                  onOpen={openNote}
                  onDelete={removeNote}
                />
              ))}
            </div>
          </div>
        )}

        {books.length > 0 && (
          <section className="books-section">
            <h2 className="books-section-title">
              书架
              <span className="books-section-count">{books.length}</span>
            </h2>
            <div className="books-grid">
              {books.map((b) => (
                <div className="books-cell" key={b.id}>
                  <button
                    type="button"
                    className={`books-cover${b.active ? ' is-active' : ''}`}
                    style={coverStyle(b.title + b.id)}
                    onClick={() => openBook(b)}
                    aria-label={`打开《${b.title}》`}
                  >
                    <span className="books-cover-spine" />
                    <span className="books-cover-title">{b.title}</span>
                    <span className="books-cover-author">{b.author || ''}</span>
                    {b.userPct > 0 && (
                      <span className="books-cover-progress">
                        <span style={{ width: `${b.userPct}%` }} />
                      </span>
                    )}
                    {b.unread > 0 && <span className="books-cover-badge">{b.unread}</span>}
                  </button>
                  <div className="books-cell-name">{b.title}</div>
                  <div className="books-cell-meta">
                    {b.active ? '在读' : `${b.userPct}%`}
                    {b.author ? ` · ${b.author}` : ''}
                  </div>
                  <button
                    type="button"
                    className="books-cell-more"
                    aria-label={`${b.title} 的更多操作`}
                    onClick={() => setSheet(b)}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                      <circle cx="5.5" cy="12" r="1.7" />
                      <circle cx="12" cy="12" r="1.7" />
                      <circle cx="18.5" cy="12" r="1.7" />
                    </svg>
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="books-section">
          <h2 className="books-section-title">导入书籍</h2>
          <div className="books-card">
            <button
              type="button"
              className="books-row"
              onClick={() => setInboxOpen((v) => !v)}
              aria-expanded={inboxOpen}
            >
              <span className="books-row-label">导入文件夹</span>
              <span className="books-row-value">
                {pending.length > 0 ? `${pending.length} 个文件待导入` : inboxOpen ? '收起' : '查看'}
              </span>
              <svg
                className={`books-row-chevron${inboxOpen ? ' is-open' : ''}`}
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M9.5 5.5 16 12l-6.5 6.5" />
              </svg>
            </button>
            {inboxOpen && (
              <div className="books-inbox">
                <p className="books-inbox-hint">
                  把 <code>.epub</code> / <code>.txt</code> 复制到
                  <code className="books-inbox-path">{inboxDir || 'data/inbox'}</code>
                  然后扫描导入（导入后文件会挪进 <code>imported/</code>）。
                </p>
                {pending.length > 0 && (
                  <div className="books-inbox-files">
                    {pending.map((f) => (
                      <div className="books-inbox-file" key={f.name}>
                        {f.name}
                        <span>{Math.round(f.size / 1024)} KB</span>
                      </div>
                    ))}
                  </div>
                )}
                <button type="button" className="books-primary" onClick={doScan} disabled={scanning}>
                  {scanning ? '扫描中…' : '扫描导入文件夹'}
                </button>
                {ok.length > 0 && (
                  <div className="books-scan-ok">
                    {ok.map((o) => (
                      <div key={o.file}>
                        已导入《{o.title}》· {o.chapters} 章 · {wordCount(o.chars ?? 0)}
                      </div>
                    ))}
                  </div>
                )}
                {failed.length > 0 && (
                  <div className="books-scan-err">
                    {failed.map((o) => (
                      <div key={o.file}>
                        {o.file}：{o.error}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
        <div className="books-scrollend" />
      </div>

      <div className={`books-scrim${sheet ? ' is-open' : ''}`} onClick={() => setSheet(null)} />
      <div
        className={`books-actionsheet${sheet ? ' is-open' : ''}`}
        role="dialog"
        aria-label="书籍操作"
      >
        {sheet && (
          <>
            <div className="books-actionsheet-title">{sheet.title}</div>
            <button type="button" className="books-actionsheet-item" onClick={() => openBook(sheet)}>
              {sheet.active ? '继续阅读' : '开始共读'}
            </button>
            <button
              type="button"
              className="books-actionsheet-item"
              disabled={sheet.active}
              onClick={() => switchTo(sheet)}
            >
              {sheet.active ? '他正在读这本' : '让他读这本'}
            </button>
            <button
              type="button"
              className="books-actionsheet-item is-danger"
              onClick={() => dropBook(sheet)}
            >
              弃书（清空进度和批注）
            </button>
            <button type="button" className="books-actionsheet-cancel" onClick={() => setSheet(null)}>
              取消
            </button>
          </>
        )}
      </div>
    </div>
  )
}
