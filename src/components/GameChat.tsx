import { useEffect, useRef, useState } from 'react'
import type { GameChatMessage } from '../lib/api'

interface Props {
  messages: GameChatMessage[]
  pending: boolean
  error: boolean
}

/** 折叠时只露最近几条 */
const COLLAPSED_COUNT = 4

function timeText(at: number): string {
  const d = new Date(at)
  const now = new Date()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  return sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

export function GameChat({ messages, pending, error }: Props) {
  const [expanded, setExpanded] = useState(false)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const recent = expanded ? messages : messages.slice(-COLLAPSED_COUNT)
  const lastId = messages.length ? messages[messages.length - 1].id : null
  const hidden = messages.length - recent.length

  // 新消息进来就滚到底
  useEffect(() => {
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lastId, pending, expanded])

  return (
    <section className="game-chat" aria-label="本局吐槽" aria-live="polite">
      <div className="game-chat-head">
        <span className="game-chat-title">本局吐槽</span>
        {messages.length > COLLAPSED_COUNT ? (
          <button
            type="button"
            className="game-chat-toggle"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? '收起' : `展开全部 ${messages.length} 条`}
          </button>
        ) : null}
      </div>
      <div className="game-chat-messages" ref={bodyRef}>
        {hidden > 0 ? <p className="game-chat-hidden">还有 {hidden} 条没显示</p> : null}
        {!recent.length && !pending && !error ? (
          <p className="game-chat-empty">等个有意思的局面，我再开口。</p>
        ) : null}
        {recent.map((message, i) => {
          const isLatest = message.id === lastId && i === recent.length - 1
          return (
            <div key={message.id} className={`game-chat-row${isLatest ? ' game-chat-row--latest' : ''}`}>
              {isLatest ? <span className="game-chat-badge">最新</span> : null}
              <p className="game-chat-bubble">{message.text}</p>
              <span className="game-chat-time">{timeText(message.createdAt)}</span>
            </div>
          )
        })}
        {pending ? <p className="game-chat-pending">他正想怎么吐槽…</p> : null}
        {error ? <p className="game-chat-error">刚才没接上话，先继续玩吧。</p> : null}
      </div>
    </section>
  )
}
