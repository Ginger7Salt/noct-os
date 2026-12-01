import { useState } from 'react'
import type { Message } from '../lib/types'
import { formatBubbleTime } from '../lib/useClock'
import { ActionCard } from './ActionCard'
import { stripActions } from '../lib/actions'

interface Props {
  message: Message
  /**
   * 这条用户消息登记的那一轮，她开始生成了没有。
   * undefined = 还不知道（没拿到回执），按「已读」画，免得老消息全变成未读。
   */
  read?: boolean
}

export function MessageBubble({ message, read }: Props) {
  const mine = message.role === 'user'
  const time = formatBubbleTime(message.createdAt)
  const unread = mine && read === false
  // 推理模型才有思考过程；普通模型没有这个字段，折叠区整个不出现
  const [thinkingOpen, setThinkingOpen] = useState(false)
  const thinking = !mine && message.thinking?.trim() ? message.thinking.trim() : ''
  return (
    <div className={`bubble-row ${mine ? 'mine' : 'theirs'}`}>
      <div className="bubble-wrap">
        {thinking ? (
          <div className={`thinking${thinkingOpen ? ' thinking-open' : ''}`}>
            <button
              type="button"
              className="thinking-toggle"
              aria-expanded={thinkingOpen}
              onClick={() => setThinkingOpen((v) => !v)}
            >
              <span className="thinking-caret" aria-hidden="true">
                ▸
              </span>
              思考过程
            </button>
            {thinkingOpen ? <div className="thinking-body">{thinking}</div> : null}
          </div>
        ) : null}
        <div className={`bubble ${mine ? 'bubble-mine' : 'bubble-theirs'}`}>
          {stripActions(message.content)}
        </div>
        {!mine && message.actions?.length ? <ActionCard actions={message.actions} /> : null}
        <span className={`bubble-meta${unread ? ' bubble-meta-unread' : ''}`}>
          {mine ? `${unread ? '未读' : '已读'} · ${time}` : time}
        </span>
      </div>
    </div>
  )
}
