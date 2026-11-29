import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import type { Character } from '../lib/types'
import type { Book, BookState, ReadingNote } from '../lib/api'
import { addBookNote, deleteBookNote, setBookProgress } from '../lib/api'
import {
  READER_THEMES,
  AUTO_THEME_ID,
  useReaderTheme,
  loadReaderSettings,
  saveReaderSettings,
} from '../lib/readerSettings'

const FONT_SIZES = [15, 16, 17, 18, 20, 22, 24]
/** 滚动停下多久后开始判定位置，以及同一段需驻留多久才算在读 */
const SETTLE_MS = 700
const DWELL_MS = 2000
const LINE_HEIGHTS = [
  { value: 1.7, label: '紧凑' },
  { value: 2, label: '适中' },
  { value: 2.3, label: '宽松' },
]

/** 段落绝对字符偏移 -> {章节, 段落}（与服务端 reading.ts 一致） */
function locate(book: Book, pos: number): { ci: number; pi: number } {
  let ci = 0
  for (let i = 0; i < book.chapters.length; i++) {
    if (book.chapters[i].start <= pos) ci = i
    else break
  }
  const ch = book.chapters[ci]
  let off = ch.start
  let pi = 0
  while (pi < ch.paragraphs.length && off + ch.paragraphs[pi].length < pos) {
    off += ch.paragraphs[pi].length + 1
    pi++
  }
  return { ci, pi: Math.min(pi, Math.max(0, ch.paragraphs.length - 1)) }
}

/** {章节, 段落} -> 段落绝对字符偏移 */
function paraOffset(book: Book, ci: number, pi: number): number {
  const ch = book.chapters[ci]
  if (!ch) return 0
  let off = ch.start
  for (let i = 0; i < pi && i < ch.paragraphs.length; i++) off += ch.paragraphs[i].length + 1
  return off
}

function noteTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

interface Props {
  st: BookState
  character: Character
  focusNote: ReadingNote | null
  onState: (s: BookState) => void
  onBack: () => void
}

/** 全屏阅读器：Apple Books 风格，配色/字号/行距/字体全部可换（存本机） */
export function ReaderView({ st, character, focusNote, onState, onBack }: Props) {
  const book = st.book
  const [settings, setSettings] = useState(loadReaderSettings)
  const [cursor, setCursor] = useState(() =>
    book ? locate(book, st.userPos) : { ci: 0, pi: 0 },
  )
  const [sheet, setSheet] = useState<'none' | 'settings' | 'notes'>('none')
  const [draft, setDraft] = useState('')
  const [replyTo, setReplyTo] = useState<ReadingNote | null>(null)
  const [sending, setSending] = useState(false)
  const [hint, setHint] = useState('')
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const hintTimer = useRef(0)
  const press = useRef<{ x: number; y: number; t: number } | null>(null)

  const theme = useReaderTheme(settings.themeId)
  const ci = Math.min(cursor.ci, (book?.chapters.length ?? 1) - 1)
  const chapter = book?.chapters[ci]
  const charAt = useMemo(() => (book ? locate(book, st.charPos) : null), [book, st.charPos])

  /** 当前章的批注：段落下标 -> 批注列表 */
  const anchors = useMemo(() => {
    const map = new Map<number, ReadingNote[]>()
    for (const n of st.notes) {
      if (n.chapterIndex !== ci) continue
      const list = map.get(n.paraIndex) ?? []
      list.push(n)
      map.set(n.paraIndex, list)
    }
    return map
  }, [st.notes, ci])

  // 程序性跳转（从批注列表点开评论、跳到某条批注所在位置）时暂停自动记录，
  // 否则"只是去看评论"会被当成"读到了那里"，把进度顶前。
  // 只有用户自己动手（滚轮 / 手指滑动 / 按键 / 按住正文）才恢复自动记录。
  const suppressAuto = useRef(focusNote != null)
  const releaseSuppress = useCallback(() => {
    suppressAuto.current = false
  }, [])

  // 跳到的那段附近算"保护区"：在保护区里滚来滚去（翻评论）不记进度，
  // 滚出保护区才恢复。否则手指一划去看评论，进度就被顶到评论那里了。
  const guard = useRef<{ ci: number; pi: number } | null>(
    focusNote ? { ci: focusNote.chapterIndex, pi: focusNote.paraIndex } : null,
  )

  useEffect(() => {
    if (!focusNote) return
    suppressAuto.current = true
    guard.current = { ci: focusNote.chapterIndex, pi: focusNote.paraIndex }
    // 从书架点开批注：直接落到那条批注那里，而不是我自己的进度
    setCursor({ ci: focusNote.chapterIndex, pi: focusNote.paraIndex })
    window.setTimeout(() => {
      const el = scrollRef.current
      const node = el?.querySelector<HTMLElement>(`[data-note="${focusNote.id}"]`)
      if (el && node) el.scrollTop = Math.max(0, node.offsetTop - el.clientHeight * 0.35)
    }, 150)
  }, [focusNote])

  // 打开 / 换章 / 从批注跳进来时，滚到我的位置
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !chapter) return
    const node = el.querySelector<HTMLElement>(`[data-pi="${cursor.pi}"]`)
    el.scrollTop = node ? Math.max(0, node.offsetTop - el.clientHeight * 0.3) : 0
  }, [ci, focusNote])

  useEffect(
    () => () => window.clearTimeout(hintTimer.current),
    [],
  )

  /** 自动记录阅读位置：滚动停下来 + 在同一段驻留一会儿才上报，只前进不后退 */
  const sentPos = useRef(st.userPos)
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !book) return
    let timer = 0
    let seenPi = -1
    let since = 0

    /** 视口上三分之一处正在读的那一段 */
    const anchorPi = () => {
      const line = el.getBoundingClientRect().top + el.clientHeight * 0.35
      let pi = -1
      for (const node of Array.from(el.querySelectorAll<HTMLElement>('[data-pi]'))) {
        if (node.getBoundingClientRect().top <= line) pi = Number(node.dataset.pi)
      }
      return pi
    }
    /**
     * 跳去看批注时，那段正文连同下面的评论会占掉一大屏。
     * 视线（锚线）还落在这块区域里时不记进度，滚出去了才继续记。
     */
    const inGuardZone = () => {
      const g = guard.current
      if (!g) return false
      if (g.ci !== ci) {
        guard.current = null
        return false
      }
      const para = el.querySelector<HTMLElement>(`[data-pi="${g.pi}"]`)
      const block = (para?.parentElement as HTMLElement | null) ?? para
      if (!block) {
        guard.current = null
        return false
      }
      const pad = el.clientHeight * 0.4
      const box = block.getBoundingClientRect()
      const rect = el.getBoundingClientRect()
      const line = rect.top + el.clientHeight * 0.35
      if (line < box.top - pad || line > box.bottom + pad) {
        guard.current = null
        return false
      }
      return true
    }
    const report = (pi: number, moveCursor: boolean) => {
      if (inGuardZone()) return
      const offset = paraOffset(book, ci, pi)
      if (offset <= sentPos.current) return
      sentPos.current = offset
      if (moveCursor) setCursor({ ci, pi })
      setBookProgress(offset)
        .then(onState)
        .catch(() => {})
    }

    const check = () => {
      const pi = anchorPi()
      if (pi < 0) return
      const now = Date.now()
      if (seenPi !== pi) {
        // 换段了，重新计驻留时间
        seenPi = pi
        since = now
        timer = window.setTimeout(check, DWELL_MS)
        return
      }
      const wait = since + DWELL_MS - now
      if (wait > 0) {
        timer = window.setTimeout(check, wait)
        return
      }
      report(pi, true)
    }

    const onScroll = () => {
      if (suppressAuto.current) return
      window.clearTimeout(timer)
      timer = window.setTimeout(check, SETTLE_MS)
    }
    const flush = () => {
      // 切后台/关页面：当前视口位置当作已读，跳过驻留直接补发
      if (suppressAuto.current) return
      window.clearTimeout(timer)
      const pi = anchorPi()
      if (pi >= 0) report(pi, false)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
      else seenPi = -1
    }
    // 用户自己动手滚动 = 跳转结束，恢复自动记录
    const onResume = () => {
      suppressAuto.current = false
    }

    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onResume, { passive: true })
    el.addEventListener('touchmove', onResume, { passive: true })
    window.addEventListener('keydown', onResume)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flush)
    return () => {
      window.clearTimeout(timer)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onResume)
      el.removeEventListener('touchmove', onResume)
      window.removeEventListener('keydown', onResume)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flush)
    }
  }, [book, ci, onState])

  const update = useCallback((patch: Partial<ReturnType<typeof loadReaderSettings>>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch }
      saveReaderSettings(next)
      return next
    })
  }, [])

  const flash = (text: string) => {
    setHint(text)
    window.clearTimeout(hintTimer.current)
    hintTimer.current = window.setTimeout(() => setHint(''), 1000)
  }

  const goChapter = (index: number) => {
    if (!book || index < 0 || index >= book.chapters.length) return
    setCursor({ ci: index, pi: 0 })
  }

  /** 点正文 = 记下我读到这里（手动点算明确的阅读意图，保护区也让位） */
  const markPosition = (pi: number) => {
    if (!book) return
    guard.current = null
    suppressAuto.current = false
    setCursor({ ci, pi })
    const offset = paraOffset(book, ci, pi)
    if (offset > sentPos.current) sentPos.current = offset
    setBookProgress(offset)
      .then(onState)
      .catch(() => {})
    flash('已标记读到这里')
  }

  /** 从批注列表跳到那条批注：只是去看评论，不算读到那里 */
  const jumpToNote = (note: ReadingNote) => {
    setSheet('none')
    suppressAuto.current = true
    guard.current = { ci: note.chapterIndex, pi: note.paraIndex }
    setCursor({ ci: note.chapterIndex, pi: note.paraIndex })
    window.setTimeout(() => {
      const el = scrollRef.current
      const node = el?.querySelector<HTMLElement>(`[data-note="${note.id}"]`)
      if (el && node) el.scrollTop = Math.max(0, node.offsetTop - el.clientHeight * 0.35)
    }, 150)
  }

  const send = async () => {
    if (!draft.trim() || sending) return
    setSending(true)
    try {
      const next = await addBookNote(
        replyTo ? replyTo.chapterIndex : ci,
        replyTo ? replyTo.paraIndex : cursor.pi,
        draft.trim(),
        replyTo?.id,
      )
      onState(next)
      setDraft('')
      setReplyTo(null)
      flash(replyTo ? '已回复' : '批注写好了')
    } finally {
      setSending(false)
    }
  }

  const removeNote = async (id: string) => {
    if (!window.confirm('删除这条批注？它的回复也会一起删掉。')) return
    const next = await deleteBookNote(id).catch(() => null)
    if (next) onState(next)
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    releaseSuppress()
    press.current = { x: e.clientX, y: e.clientY, t: Date.now() }
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current
    press.current = null
    if (!p) return
    if (Math.abs(e.clientX - p.x) > 12 || Math.abs(e.clientY - p.y) > 12) return
    if (Date.now() - p.t > 600) return
    if ((e.target as HTMLElement).closest('button')) return
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    // 左右边缘 = 翻页（避开 AppShell 左边缘返回手势的 28px）
    if (x < rect.width * 0.16 && x > 34) {
      goChapter(ci - 1)
      flash('上一章')
      return
    }
    if (x > rect.width * 0.84) {
      goChapter(ci + 1)
      flash('下一章')
      return
    }
    const node = (e.target as HTMLElement).closest<HTMLElement>('[data-pi]')
    if (!node) return
    const pi = Number(node.dataset.pi)
    if (!Number.isNaN(pi)) markPosition(pi)
  }

  if (!book || !chapter) return null

  const pct = book.totalChars > 0 ? Math.round((st.userPos / book.totalChars) * 100) : 0
  const charPct = book.totalChars > 0 ? Math.round((st.charPos / book.totalChars) * 100) : 0

  const rootStyle = {
    ...theme.vars,
    '--reader-font': settings.serif
      ? "'Songti SC', 'Noto Serif SC', 'Source Han Serif SC', Georgia, serif"
      : 'var(--font-ui)',
    fontSize: `${settings.fontSize}px`,
    lineHeight: settings.lineHeight,
  } as CSSProperties

  return (
    <div className="reader-screen" style={rootStyle}>
      <header className="reader-top">
        <button type="button" className="reader-head-btn" onClick={onBack} aria-label="返回书房">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14.5 5.5 8 12l6.5 6.5" />
          </svg>
        </button>
        <div className="reader-head-mid">
          <div className="reader-head-title">{book.title}</div>
          <div className="reader-head-sub">
            {book.author || '佚名'} · 第 {ci + 1} 章
          </div>
        </div>
        <button
          type="button"
          className={`reader-head-btn${sheet === 'settings' ? ' is-on' : ''}`}
          onClick={() => setSheet(sheet === 'settings' ? 'none' : 'settings')}
          aria-label="阅读设置"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M4 7V5h9v2M8.5 5v14M6.5 19h4" />
            <path d="M14 12v-1.5h6V12M17 10.5V19M15.5 19h3" />
          </svg>
        </button>
      </header>

      <div
        ref={scrollRef}
        className="reader-scroll"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
      >
        <div className="reader-chapterhead">
          <div className="reader-chapterkicker">第 {ci + 1} 章</div>
          <h2 className="reader-chaptertitle">{chapter.title}</h2>
        </div>

        {chapter.paragraphs.map((p, pi) => {
          const isMine = cursor.pi === pi
          const isHis = charAt?.ci === ci && charAt.pi === pi
          const notes = settings.showNotes ? anchors.get(pi) ?? [] : []
          return (
            <div key={pi} className="reader-block">
              {settings.showNotes && isHis && (
                <div className="reader-marker is-him">
                  <span className="reader-marker-dot" />
                  {character.name} 读到这里
                </div>
              )}
              {settings.showNotes && isMine && (
                <div className="reader-marker is-me">
                  <span className="reader-marker-dot" />我读到这里
                </div>
              )}
              <p data-pi={pi} className={`reader-para${isMine ? ' is-current' : ''}`}>
                {p}
              </p>
              {notes.map((n) => (
                <div key={n.id} data-note={n.id} className={`reader-note${n.author === 'user' ? ' is-mine' : ''}`}>
                  <div className="reader-notehead">
                    <span className="reader-note-who">{n.author === 'user' ? '我' : character.name}</span>
                    <span className="reader-note-time">{noteTime(n.createdAt)}</span>
                    {n.author === 'user' && (
                      <button
                        type="button"
                        className="reader-note-del"
                        aria-label="删除批注"
                        onClick={() => void removeNote(n.id)}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                          <path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13M10.5 11v6M13.5 11v6" />
                        </svg>
                      </button>
                    )}
                  </div>
                  <div className="reader-note-text">{n.text}</div>
                  {n.replies.map((r, i) => (
                    <div key={i} className={`reader-reply${r.author === 'user' ? ' is-mine' : ''}`}>
                      <span className="reader-reply-who">{r.author === 'user' ? '我' : character.name}</span>
                      <span>{r.text}</span>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="reader-note-reply"
                    onClick={() => {
                      setReplyTo(n)
                      setSheet('none')
                    }}
                  >
                    回复
                  </button>
                </div>
              ))}
            </div>
          )
        })}
        <div className="reader-scrollend" />
      </div>

      {hint && <div className="reader-toast">{hint}</div>}

      <footer className="reader-bar">
        <button
          type="button"
          className="reader-tool"
          disabled={ci <= 0}
          onClick={() => goChapter(ci - 1)}
          aria-label="上一章"
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14.5 5.5 8 12l6.5 6.5" />
          </svg>
        </button>
        <div className="reader-progress">
          <div className="reader-track">
            <div className="reader-fill-him" style={{ width: `${charPct}%` }} />
            <div className="reader-fill-me" style={{ width: `${pct}%` }} />
          </div>
          <span className="reader-pct">{pct}%</span>
        </div>
        <button
          type="button"
          className={`reader-tool${sheet === 'notes' ? ' is-on' : ''}`}
          onClick={() => setSheet(sheet === 'notes' ? 'none' : 'notes')}
          aria-label="批注"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 12.5A7.5 7.5 0 0 1 12.5 20H5l1.6-4.2A7.5 7.5 0 1 1 20 12.5Z" />
          </svg>
          {st.notes.length > 0 && <span className="reader-badge">{st.notes.length}</span>}
        </button>
        <button
          type="button"
          className="reader-tool"
          disabled={ci >= book.chapters.length - 1}
          onClick={() => goChapter(ci + 1)}
          aria-label="下一章"
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9.5 5.5 16 12l-6.5 6.5" />
          </svg>
        </button>
      </footer>

      <div className="reader-compose">
        {replyTo && (
          <div className="reader-replybar">
            <span>
              回复 {replyTo.author === 'user' ? '自己' : character.name}：{replyTo.text.slice(0, 24)}
            </span>
            <button type="button" onClick={() => setReplyTo(null)} aria-label="取消回复">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                <path d="M5 5l14 14M19 5 5 19" />
              </svg>
            </button>
          </div>
        )}
        <div className="reader-composerow">
          <input
            className="reader-input"
            value={draft}
            placeholder={replyTo ? '回复这条批注…' : '点一段文字，再写下批注…'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void send()
            }}
          />
          <button
            type="button"
            className="reader-send"
            disabled={!draft.trim() || sending}
            onClick={() => void send()}
          >
            写下
          </button>
        </div>
      </div>

      {/* 底部弹层：阅读设置 / 批注列表 */}
      <div
        className={`reader-scrim${sheet !== 'none' ? ' is-open' : ''}`}
        onClick={() => setSheet('none')}
      />
      <div className={`reader-sheet${sheet === 'settings' ? ' is-open' : ''}`} role="dialog" aria-label="阅读设置">
        <div className="reader-grip" />
        <div className="reader-sheettitle">阅读设置</div>

        <div className="reader-group">
          <div className="reader-grouplabel">配色</div>
          <div className="reader-swatches">
            <button
              type="button"
              className={`reader-swatch reader-swatch--auto${settings.themeId === AUTO_THEME_ID ? ' is-on' : ''}`}
              onClick={() => update({ themeId: AUTO_THEME_ID })}
            >
              <span className="reader-swatch-aa">Aa</span>
              <span className="reader-swatch-name">自动</span>
            </button>
            {READER_THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`reader-swatch${settings.themeId === t.id ? ' is-on' : ''}`}
                style={{ background: t.vars['--book-bg'], color: t.vars['--book-text'] }}
                onClick={() => update({ themeId: t.id })}
              >
                <span className="reader-swatch-aa">Aa</span>
                <span className="reader-swatch-name">{t.name}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="reader-group">
          <div className="reader-grouplabel">字号</div>
          <div className="reader-seg is-size">
            <button
              type="button"
              disabled={settings.fontSize <= FONT_SIZES[0]}
              onClick={() => {
                const i = FONT_SIZES.indexOf(settings.fontSize)
                if (i > 0) update({ fontSize: FONT_SIZES[i - 1] })
              }}
            >
              A−
            </button>
            <span className="reader-sizeval">{settings.fontSize}</span>
            <button
              type="button"
              disabled={settings.fontSize >= FONT_SIZES[FONT_SIZES.length - 1]}
              onClick={() => {
                const i = FONT_SIZES.indexOf(settings.fontSize)
                if (i >= 0 && i < FONT_SIZES.length - 1) update({ fontSize: FONT_SIZES[i + 1] })
              }}
            >
              A＋
            </button>
          </div>
        </div>

        <div className="reader-group">
          <div className="reader-grouplabel">行距</div>
          <div className="reader-seg">
            {LINE_HEIGHTS.map((o) => (
              <button
                key={o.value}
                type="button"
                className={settings.lineHeight === o.value ? 'is-on' : ''}
                onClick={() => update({ lineHeight: o.value })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>

        <div className="reader-group">
          <div className="reader-grouplabel">字体</div>
          <div className="reader-seg">
            <button type="button" className={settings.serif ? 'is-on' : ''} onClick={() => update({ serif: true })}>
              宋体
            </button>
            <button type="button" className={!settings.serif ? 'is-on' : ''} onClick={() => update({ serif: false })}>
              黑体
            </button>
          </div>
        </div>

        <button
          type="button"
          className="reader-toggle"
          onClick={() => update({ showNotes: !settings.showNotes })}
        >
          <span>显示批注和阅读位置</span>
          <span className={`reader-switch${settings.showNotes ? ' is-on' : ''}`}>
            <span className="reader-knob" />
          </span>
        </button>
      </div>

      <div className={`reader-sheet${sheet === 'notes' ? ' is-open' : ''}`} role="dialog" aria-label="批注">
        <div className="reader-grip" />
        <div className="reader-sheettitle">
          全部批注<span className="reader-sheetcount">{st.notes.length}</span>
        </div>
        <div className="reader-notelist">
          {st.notes.length === 0 && (
            <div className="reader-noteempty">
              还没有批注。读到有感觉的句子，点一下那段文字，再写下来。
            </div>
          )}
          {[...st.notes].reverse().map((n) => (
            <button key={n.id} type="button" className="reader-noteitem" onClick={() => jumpToNote(n)}>
              <div className="reader-noteitem-head">
                <span className="reader-noteitem-who">{n.author === 'user' ? '我' : character.name}</span>
                <span className="reader-noteitem-ch">
                  第 {n.chapterIndex + 1} 章 · {book.chapters[n.chapterIndex]?.title ?? ''}
                </span>
                {!n.read && <span className="reader-noteitem-new">新</span>}
              </div>
              <div className="reader-noteitem-text">{n.text}</div>
              {n.replies.length > 0 && (
                <div className="reader-noteitem-reply">
                  {n.replies[n.replies.length - 1].author === 'user' ? '我' : character.name}：
                  {n.replies[n.replies.length - 1].text}
                </div>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
