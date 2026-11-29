import { useState } from 'react'
import { Window } from './Window'
import { useClock, formatTime, formatDate, daysBetween } from '../lib/useClock'
import type { OsState } from '../lib/types'
import type { MailItem, MemoItem } from '../lib/api'
import { HeartOutlineIcon, MailIcon, WaveformIcon, AlbumDiscIcon } from './PixelArt'

export function ClockWidget() {
  const now = useClock()
  const weekday = '星期' + '日一二三四五六'[now.getDay()]
  return (
    <Window
      icon={<ClockGlyph />}
      title="此刻 / TIME"
      extra={<MoonGlyph />}
      className="window-clock"
    >
      <div className="card-clock">
        <div className="clock-time">{formatTime(now)}</div>
        <div className="clock-meta">
          {formatDate(now)} · {weekday} · 18°C
        </div>
      </div>
    </Window>
  )
}

/** 半宽卡片里用点号分隔的日期最省宽度，比「6月28日」更适合等宽小字 */
function formatSince(ts: number) {
  const d = new Date(ts)
  const pad = (n: number) => n.toString().padStart(2, '0')
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`
}

export function DaysWidget({ os }: { os: OsState }) {
  const now = useClock()
  const days = daysBetween(os.togetherSince, now.getTime()) + 1
  return (
    <Window
      icon={<HeartOutlineIcon />}
      title="相恋天数"
      extra={<SparkleGlyph />}
      className="window-days"
    >
      <div className="card-days">
        <div className="days-count">
          <span>{days}</span>
          <span className="days-unit">天</span>
          <HeartOutlineIcon />
        </div>
        <div className="days-since">始于 {formatSince(os.togetherSince)}</div>
      </div>
    </Window>
  )
}

interface MailRow {
  id: string
  title: string
  time: string
  preview: string
}

/** 小组件固定两行的高度，多出来的未读靠邮箱里的角标提示 */
const MAX_ROWS = 2
const PREVIEW_MAX = 46

/** 正文往往是一整段，取第一行再按宽度截断，免得整封信挤进小卡片 */
function previewOf(body: string) {
  const firstLine = body.split('\n').find((line) => line.trim()) ?? ''
  const text = firstLine.trim()
  return text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX)}…` : text
}

export function MailWidget({
  mails,
  characterName,
  onOpenMail,
}: {
  mails: MailItem[]
  characterName: string
  onOpenMail: () => void
}) {
  const [open, setOpen] = useState(true)
  const [visible, setVisible] = useState(true)
  // 只报未读：已读的和「已删除」（本地回收站）都不算，标题数字与列表来自同一个集合
  const unread: MailRow[] = mails.slice(0, MAX_ROWS).map((m) => ({
    id: m.id,
    title: m.title,
    time: formatTime(new Date(m.createdAt)),
    preview: characterName ? `${characterName}：${previewOf(m.body)}` : previewOf(m.body),
  }))
  if (!visible) return null

  return (
    <Window
      icon={<MailIcon />}
      title={unread.length ? `未读邮件 · ${mails.length}` : '未读邮件'}
      collapsible
      open={open}
      onToggle={() => setOpen((v) => !v)}
      onClose={() => setVisible(false)}
      className="window-mail"
    >
      <div className="card-message mail-list">
        {unread.length === 0 ? (
          <p className="mail-empty-hint">没有未读邮件</p>
        ) : (
          unread.map((mail) => (
            <button key={mail.id} className="mail-row" onClick={onOpenMail}>
              <span className="mail-title">{mail.title}</span>
              <span className="mail-time">{mail.time}</span>
              <span className="mail-preview">{mail.preview}</span>
            </button>
          ))
        )}
      </div>
    </Window>
  )
}

export function MemoWidget({
  os,
  memo,
  onOpenNotes,
}: {
  os: OsState
  memo: MemoItem | null
  onOpenNotes: () => void
}) {
  // 优先展示后端生成的「今日留言」，没有时退回本地最新备忘录
  const local = os.notes[0]
  const item = memo
    ? { title: memo.title, body: memo.body, createdAt: memo.createdAt }
    : local
    ? { title: local.title, body: local.body, createdAt: local.createdAt }
    : null
  return (
    <Window
      icon={<MemoGlyph />}
      title="今日留言"
      extra={<SparkleGlyph />}
      className="window-memo"
    >
      <button
        type="button"
        className="memo-body"
        onClick={onOpenNotes}
        aria-label="打开备忘录"
      >
        {item ? (
          <>
            <span className="memo-title">{item.title}</span>
            <span className="memo-text">{item.body}</span>
            <span className="memo-time">{formatDate(new Date(item.createdAt))}</span>
          </>
        ) : (
          <>
            <span className="memo-title">今天还没有留言</span>
            <span className="memo-text">打开备忘录，写下今天想说的话。</span>
            <span className="memo-time">memo · empty</span>
          </>
        )}
      </button>
    </Window>
  )
}

export function NowPlayingWidget({ characterName }: { characterName: string }) {
  const [playing, setPlaying] = useState(true)
  return (
    <Window icon={<WaveformIcon />} title="正在播放" dark className="window-player">
      <div className="player">
        <div className="player-album">
          <AlbumDiscIcon />
        </div>
        <div className="player-info">
          <div className="player-title">把晚风暴给你</div>
          <div className="player-artist">{characterName ? `${characterName}的晚安歌单` : '晚安歌单'}</div>
          <div className="player-progress">
            <span className="player-bar">
              <span className="player-bar-fill" />
            </span>
            <span className="player-time">01:28 / 03:42</span>
          </div>
        </div>
        <div className="player-controls">
          <button className="player-btn" aria-label="上一首">
            <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden>
              <path d="M3 4v12M17 4 8 10l9 6V4Z" fill="none" stroke="currentColor" strokeWidth="1.7" />
            </svg>
          </button>
          <button
            className="player-btn player-btn-main"
            aria-label={playing ? '暂停' : '播放'}
            onClick={() => setPlaying((v) => !v)}
          >
            {playing ? (
              <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
                <path d="M6 4h3v12H6zM12 4h3v12h-3z" fill="currentColor" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
                <path d="m6 3 11 7-11 7V3Z" fill="currentColor" />
              </svg>
            )}
          </button>
          <button className="player-btn" aria-label="下一首">
            <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden>
              <path d="M17 4v12M3 4l9 6-9 6V4Z" fill="none" stroke="currentColor" strokeWidth="1.7" />
            </svg>
          </button>
        </div>
      </div>
    </Window>
  )
}

function ClockGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 6v6l4 2" />
    </svg>
  )
}

function MoonGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M19 15.5A8 8 0 0 1 8.5 5 8 8 0 1 0 19 15.5Z" />
      <path d="M16 4v4M14 6h4" />
    </svg>
  )
}

function MemoGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 8h8M8 12h8M8 16h5" />
    </svg>
  )
}

function SparkleGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="m12 2 2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3L12 2Z" />
    </svg>
  )
}
