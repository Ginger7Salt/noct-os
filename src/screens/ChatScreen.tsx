import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { Character, ChatState, Settings } from '../lib/types'
import { isCharacterReady } from '../lib/character'
import { sendChat, getTurn } from '../lib/llm'
import { speak } from '../lib/speech'
import type { CharAction } from '../lib/actions'
import { stripActions } from '../lib/actions'
import { splitBubbles, typingDelay, sleep, renderedReplies } from '../lib/bubbles'
import { ChatHeader } from '../components/ChatHeader'
import { MessageBubble } from '../components/MessageBubble'
import { Composer } from '../components/Composer'
import { useClock, formatTime, formatDate, formatWeekday } from '../lib/useClock'
import { heartbeat } from '../lib/api'
import { onConnectionRestored, onEvent } from '../lib/events'

interface Props {
  character: Character
  chat: ChatState
  settings: Settings
  onChange: (next: ChatState) => void
  /** 把动作落到这台手机上，返回带 applied 标记的副本（留痕的虚实由它决定） */
  onActions: (actions: CharAction[]) => CharAction[]
  onBack: () => void
  /** 角色还没设定时，引导用户去设置页填人设 */
  onSetupCharacter: () => void
}

function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

/** 一轮最多等多久。超过就当他没回，别让「正在输入」永远转下去 */
const TURN_TIMEOUT_MS = 5 * 60_000

/** 消息列表按自然日切段，隔了一晚就能看到真正的日期分隔 */
function dayKey(ts: number) {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function dayLabel(ts: number, now: number) {
  const diff = Math.round((new Date(now).setHours(0, 0, 0, 0) - dayKey(ts)) / 86_400_000)
  if (diff <= 0) return `今天 ${formatWeekday(new Date(ts))}`
  if (diff === 1) return `昨天 ${formatWeekday(new Date(ts))}`
  return `${formatDate(new Date(ts))} ${formatWeekday(new Date(ts))}`
}

export function ChatScreen({ character, chat, settings, onChange, onActions, onBack, onSetupCharacter }: Props) {
  // 正在生成的那几轮。她可以连发好几条，所以这是个集合而不是一个布尔
  const [thinking, setThinking] = useState<string[]>([])
  // 还没开始生成的轮次：气泡上画「未读」。一开始生成就从这里移走
  const [unreadTurns, setUnreadTurns] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const chatRef = useRef(chat)
  /** 正在等待的轮次：服务端合并后多条消息会共用一个 turnId，只监听一次 */
  const waitingTurnsRef = useRef<Set<string>>(new Set())
  const waitersRef = useRef(new Set<() => void>())
  const aliveRef = useRef(true)

  useEffect(() => {
    chatRef.current = chat
  }, [chat])

  useEffect(() => {
    const waiters = waitersRef.current
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      for (const wake of [...waiters]) wake()
    }
  }, [])

  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [chat.messages.length, thinking.length])

  const pushMessage = useCallback(
    (
      role: 'user' | 'assistant',
      content: string,
      affection?: { score: number; mood: string },
      createdAt?: number,
      actions?: CharAction[],
      id?: string,
      turnId?: string,
      thinking?: string,
    ) => {
      const current = chatRef.current
      const next: ChatState = {
        ...current,
        messages: [
          ...current.messages,
          {
            id: id ?? uid(),
            role,
            content,
            createdAt: createdAt ?? Date.now(),
            ...(actions && actions.length ? { actions } : {}),
            ...(turnId ? { turnId } : {}),
            ...(thinking ? { thinking } : {}),
          },
        ],
        affection: affection ?? current.affection,
        lastActiveAt: Date.now(),
      }
      // 立刻同步 ref：send() 里连续 await 后还要基于最新状态改消息（recall 删气泡），
      // 等 useEffect 回灌会慢一拍
      chatRef.current = next
      onChange(next)
      return next
    },
    [onChange],
  )

  /** 把一轮的正文渲染成气泡：拆句、连发、动作留痕、recall 删气泡 */
  const renderTurn = useCallback(
    async (
      turnId: string,
      content: string,
      messageId?: string,
      actions?: CharAction[],
      affection?: { score: number; mood: string },
      thinking?: string,
    ) => {
      // 台账按服务端 messageId 记：补发那条路手里只有 messageId，没有 turnId
      const key = messageId ?? turnId
      if (renderedReplies.has(key)) return
      renderedReplies.add(key)
      // 兜底再剥一次动作块：万一服务端没剥干净，也不能让 <<<ACTIONS>>> 出现在气泡里
      const text = stripActions(content)
      const bubbles = splitBubbles(text)
      if (!bubbles.length) return
      speak(text, settings.ttsEnabled)
      // 先落地再上屏：气泡里的留痕要如实反映「真的记了」还是「只是说了说」
      const landed = actions?.length ? onActions(actions) : undefined
      // 收回消息：服务端已把命中的气泡 id 回填进 payload.id，这里把气泡删掉。
      // 主动消息的气泡 id 带 pulse- 前缀，服务端账本用的就是同一形式，直接对得上。
      const recalled = (landed ?? []).filter(
        (a) => a.kind === 'recall' && a.applied && typeof (a.payload as { id?: string }).id === 'string',
      )
      if (recalled.length) {
        const ids = new Set(recalled.map((a) => (a.payload as { id: string }).id))
        const current = chatRef.current
        const next: ChatState = { ...current, messages: current.messages.filter((m) => !ids.has(m.id)) }
        // 和 pushMessage 一样先同步 ref 再上报：否则紧接着的 pushMessage
        // 会拿旧的 ref 重建消息列表，把刚删的气泡又带回来
        chatRef.current = next
        onChange(next)
      }
      // 连发：第一条立刻到，后面的保持「正在输入」，隔一小会儿再冒出来。
      // 即使中途退出了聊天页也继续发完（消息存在 App 层，中断会丢气泡）
      // 动作留痕只挂在最后一条气泡下面，像「说完顺手记了个东西」
      for (let i = 0; i < bubbles.length; i++) {
        if (i > 0) await sleep(typingDelay(bubbles[i - 1]))
        const last = i === bubbles.length - 1
        // 服务端给这条回复发了 id：拿它当气泡 id，以后 recall 才找得到这条
        pushMessage(
          'assistant',
          bubbles[i],
          last ? affection : undefined,
          undefined,
          last ? landed : undefined,
          last ? messageId : undefined,
          undefined,
          // 思考过程挂在最后一条气泡上：折叠区跟着「他这句话」走，而不是每条都重复一遍
          last ? thinking : undefined,
        )
      }
    },
    [pushMessage, settings, onActions, onChange],
  )

  /**
   * 只在首次、轮次事件、SSE 重连或页面回前台时读取状态，不定时轮询。
   * 失败只把错误挂到这一轮上 —— 别的轮次还在跑，不该被一起打断。
   */
  const awaitTurn = useCallback(
    async (turnId: string) => {
      const deadline = Date.now() + TURN_TIMEOUT_MS
      let signalVersion = 0
      const resolveWakeRef: { current: (() => void) | null } = { current: null }
      const signal = () => {
        signalVersion++
        resolveWakeRef.current?.()
      }
      const waitForSignal = (observedVersion: number) =>
        new Promise<void>((resolve) => {
          if (
            signalVersion !== observedVersion ||
            !aliveRef.current ||
            Date.now() >= deadline
          ) {
            resolve()
            return
          }
          const wake = () => {
            waitersRef.current.delete(wake)
            if (resolveWakeRef.current === wake) resolveWakeRef.current = null
            resolve()
          }
          resolveWakeRef.current = wake
          waitersRef.current.add(wake)
        })

      const offTurn = onEvent('turn', (payload) => {
        if (payload.turnId === turnId) signal()
      })
      const offConnection = onConnectionRestored(signal)
      const onVisible = () => {
        if (document.visibilityState === 'visible') signal()
      }
      document.addEventListener('visibilitychange', onVisible)
      const deadlineTimer = setTimeout(signal, Math.max(0, deadline - Date.now()))

      try {
        while (aliveRef.current && Date.now() < deadline) {
          const observedVersion = signalVersion
          let status
          try {
            status = await getTurn(turnId)
          } catch (e) {
            // 网络错误等 SSE 重连、页面恢复或本轮下一条事件后再查，不以定时请求重试
            if (e instanceof Error && 'status' in e && (e as { status: number }).status === 404) {
              setError('这一轮已经过期了，重新发一条吧')
              return
            }
            console.warn('[chat] 读取轮次状态失败，等待事件后重试：', e)
            await waitForSignal(observedVersion)
            continue
          }
          // 请求期间如果状态事件已到，丢弃可能过期的响应并立即重新读取
          if (signalVersion !== observedVersion) continue

          // 服务端一 claim 就说明她看到了，未读标记跟着撤
          if (status.status !== 'pending') {
            setUnreadTurns((prev) => {
              if (!prev.has(turnId)) return prev
              const next = new Set(prev)
              next.delete(turnId)
              return next
            })
          }
          // pending = 她还没看到；generating = 真的在打字
          if (status.status === 'generating') {
            setThinking((prev) => (prev.includes(turnId) ? prev : [...prev, turnId]))
          }
          if (status.status === 'error') {
            setError(status.error || '发送失败')
            return
          }
          if (status.status === 'done') {
            // 正文若已由补发事件取走，App 层会负责渲染它
            if (status.content) {
              await renderTurn(
                turnId,
                status.content,
                status.messageId,
                status.actions,
                status.affection,
                status.thinking,
              )
            }
            return
          }

          await waitForSignal(observedVersion)
        }
      } finally {
        clearTimeout(deadlineTimer)
        offTurn()
        offConnection()
        document.removeEventListener('visibilitychange', onVisible)
        resolveWakeRef.current?.()
      }
    },
    [renderTurn],
  )

  const send = useCallback(
    async (text: string) => {
      setError('')
      // 用户气泡立刻上屏，不等服务端 —— 输入框随即解锁，可以接着发下一条
      const base = pushMessage('user', text)
      try {
        const accepted = await sendChat({
          character,
          memory: base.memory,
          affection: base.affection,
          messages: base.messages,
          temperature: settings.temperature,
        })
        // 把 turnId 挂回刚发的那条用户消息：气泡上的未读/已读看它
        const current = chatRef.current
        const next: ChatState = {
          ...current,
          messages: current.messages.map((m) =>
            m.role === 'user' && m.content === text && !m.turnId ? { ...m, turnId: accepted.turnId } : m,
          ),
          affection: accepted.affection ?? current.affection,
        }
        chatRef.current = next
        onChange(next)
        // 服务端会把连发的几条并进同一轮：turnId 可能和上一条相同。
        // 同一轮只监听一次，否则回复会被渲染两遍。
        // 「正在输入」不在这里点亮 —— 交给 awaitTurn 看服务端状态，
        // 否则她还在睡（dueAt 在几小时后）时也会一直转圈
        if (waitingTurnsRef.current.has(accepted.turnId)) return
        waitingTurnsRef.current.add(accepted.turnId)
        setUnreadTurns((prev) => new Set(prev).add(accepted.turnId))
        void awaitTurn(accepted.turnId).finally(() => {
          waitingTurnsRef.current.delete(accepted.turnId)
          setThinking((prev) => prev.filter((id) => id !== accepted.turnId))
        })
      } catch (e) {
        setError(e instanceof Error ? e.message : '发送失败')
      }
    },
    [character, pushMessage, settings, onChange, awaitTurn],
  )

  // 打开聊天 = 人在线：告诉他「别催了，我在这」
  useEffect(() => {
    heartbeat().catch(() => {})
  }, [])

  const now = useClock()
  const ready = isCharacterReady(character)

  // 角色还没设定：不渲染聊天界面，也不发请求（服务端会 400）。
  // 这里只给一张引导卡，点进去就是设置页的角色区。
  if (!ready) {
    return (
      <div className="chat-screen">
        <div className="chat-peer">
          <button className="peer-back" onClick={onBack} aria-label="返回桌面">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M14.5 5.5 8 12l6.5 6.5" />
            </svg>
          </button>
          <div className="peer-info">
            <div className="peer-name">还没有人住在这里</div>
            <div className="peer-status">等待设定</div>
          </div>
        </div>

        <div className="chat-scroll">
          <div className="message-list">
            <div className="chat-setup">
              <span className="chat-setup-icon" aria-hidden>
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <circle cx="12" cy="8.5" r="3.6" />
                  <path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" />
                </svg>
              </span>
              <p className="chat-setup-title">先设定 TA 是谁</p>
              <p className="chat-setup-desc">
                名字、性格、说话方式都由你决定。
                <br />
                填好之后，这里才会有人回你。
              </p>
              <button className="primary-btn chat-setup-btn" onClick={onSetupCharacter}>
                去设定
              </button>
            </div>
          </div>
        </div>

        <div className="home-indicator" />
      </div>
    )
  }

  return (
    <div className="chat-screen">
      <ChatHeader character={character} affection={chat.affection} onBack={onBack} />

      <div className="chat-scroll">
          <div className="message-list" ref={listRef}>
            {chat.messages.length === 0 && (
              <div className="day-divider">今天 {formatTime(now)}</div>
            )}
            {chat.messages.length === 0 && (
              <div className="empty-hint">
                <p>还没有聊天记录</p>
                <p className="empty-sub">说句话，让他认识你</p>
              </div>
            )}
            {chat.messages.map((m, i) => (
              <Fragment key={m.id}>
                {i === 0 || dayKey(m.createdAt) !== dayKey(chat.messages[i - 1].createdAt) ? (
                  <div className="day-divider">{dayLabel(m.createdAt, now.getTime())}</div>
                ) : null}
                <MessageBubble
                  message={m}
                  // 还没开始生成 = 未读；一开始生成（或已经生成完）= 已读。
                  // 老消息没有 turnId，交给 undefined 按「已读」画
                  read={m.role === 'user' && m.turnId ? !unreadTurns.has(m.turnId) : undefined}
                />
              </Fragment>
            ))}
            {thinking.length > 0 && (
              <div className="bubble-row theirs">
                <div className="bubble bubble-theirs typing">
                  <span />
                  <span />
                  <span />
                </div>
              </div>
            )}
            {error && (
              <div className="error-bar">
                <span className="error-text">{error}</span>
                <button className="error-retry" onClick={() => setError('')}>
                  知道了
                </button>
              </div>
            )}
          </div>
      </div>

      <Composer onSend={send} disabled={false} name={character.name} />
      <div className="home-indicator" />
    </div>
  )
}
