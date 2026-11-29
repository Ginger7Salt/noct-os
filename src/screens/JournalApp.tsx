import { useCallback, useEffect, useState } from 'react'
import { getJournal, markJournalRead } from '../lib/api'
import type { JournalItem } from '../lib/api'
import { AppBackButton } from '../components/AppBackButton'

interface Props {
  onBack: () => void
}

function fmtDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  if (!y || !m || !d) return day
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  if (day === today) return '今天'
  const yesterday = new Date(now.getTime() - 24 * 3_600_000)
  const yKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
  if (day === yKey) return '昨天'
  return `${m}月${d}日`
}

/**
 * 他的日记：他夜里写的东西，早上才看得到（服务端按 visibleAt 过滤，
 * 这里拿到的永远是「已经允许看的」）。只读 —— 日记不是聊天。
 */
export function JournalApp({ onBack }: Props) {
  const [entries, setEntries] = useState<JournalItem[]>([])
  const [hidden, setHidden] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)

  const apply = useCallback((box: { entries: JournalItem[]; hidden: number }) => {
    setEntries(box.entries)
    setHidden(box.hidden)
  }, [])

  useEffect(() => {
    let alive = true
    getJournal()
      .then((box) => alive && apply(box))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : '加载失败'))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [apply])

  const opened = entries.find((item) => item.id === openId) ?? null

  const openEntry = (item: JournalItem) => {
    setOpenId(item.id)
    if (!item.read) {
      markJournalRead([item.id])
        .then(apply)
        .catch(() => {})
    }
  }

  if (loading) {
    return (
      <div className="app-body journal-app">
        <div className="app-toolbar">
          <AppBackButton onBack={onBack} />
          <span className="app-toolbar-title">他的日记</span>
          <span />
        </div>
        <div className="mail-empty">
          <span className="mail-empty-icon" aria-hidden>✎</span>
          正在翻开…
        </div>
      </div>
    )
  }

  if (opened) {
    return (
      <div className="app-body journal-app">
        <div className="app-toolbar">
          <AppBackButton onBack={() => setOpenId(null)} />
          <span className="app-toolbar-title">{opened.kind === 'dream' ? '梦' : '日记'}</span>
          <span />
        </div>
        <div className="journal-detail">
          <div className="journal-detail-meta">
            {fmtDay(opened.day)}
            {opened.kind === 'dream' && <span className="journal-kind-tag">梦</span>}
          </div>
          <div className="journal-detail-title">{opened.title}</div>
          <div className="journal-detail-body">{opened.body}</div>
          {opened.kind === 'dream' && (
            <div className="journal-dream-note">梦是他自己的，当不得真。</div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="app-body journal-app">
      <div className="app-toolbar">
        <AppBackButton onBack={onBack} />
        <span className="app-toolbar-title">他的日记</span>
        <span />
      </div>
      {error && <div className="config-status-err">{error}</div>}
      <div className="mail-inbox-toolbar">
        <span>
          {entries.length} 篇
          {hidden > 0 ? ` · 还有 ${hidden} 篇他还没让你看到` : ''}
        </span>
      </div>
      <div className="note-list mail-list-app">
        {entries.length === 0 ? (
          <div className="mail-empty">
            <span className="mail-empty-icon" aria-hidden>✎</span>
            <strong>日记本还是空的</strong>
            <span>
              他夜里偶尔会写点东西，偶尔做梦。<br />
              等他愿意了，早上就会出现在这里。
            </span>
          </div>
        ) : (
          entries.map((item) => (
            <button
              key={item.id}
              className={`mail-card journal-card${item.read ? '' : ' unread'}`}
              onClick={() => openEntry(item)}
            >
              <div className="mail-card-content">
                <div className="mail-card-top">
                  <span className="mail-card-sender">
                    {fmtDay(item.day)}
                    {item.kind === 'dream' && <span className="journal-kind-tag">梦</span>}
                  </span>
                </div>
                <div className="mail-card-title">{item.title}</div>
                <div className="mail-card-preview">{item.body.split('\n')[0] || '(无正文)'}</div>
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  )
}
