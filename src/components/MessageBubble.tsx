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
  return (
    <div className={`bubble-row ${mine ? 'mine' : 'theirs'}`}>
      <div className="bubble-wrap">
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
