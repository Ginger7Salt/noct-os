import type { Character, Message } from './types'
import type { CharAction } from './actions'
import { chat, getTurnStatus } from './api'
import type { TurnStatus } from './api'

export interface ChatRequest {
  character: Character
  memory: string
  affection: { score: number; mood: string }
  messages: Message[]
  temperature: number
  /** 主动发消息时给模型的额外指令 */
  proactive?: boolean
}

/** 只带最近 N 条，避免上下文无限增长 */
export function recentMessages(messages: Message[], limit = 20): Message[] {
  return messages.slice(-limit)
}

/** 发出去之后服务端立刻回的东西：这一轮的句柄 + 它算的好感度 */
export interface ChatAccepted {
  turnId: string
  affection?: { score: number; mood: string }
}

/**
 * 把消息交给服务端。它只登记一个轮次就返回，正文稍后由服务端生成 ——
 * 所以这里拿不到回复，要拿 turnId 去轮询 getTurn。
 */
export async function sendChat(req: ChatRequest): Promise<ChatAccepted> {
  const res = await chat({
    character: {
      name: req.character.name,
      persona: req.character.persona,
      style: req.character.style,
    },
    memory: req.memory,
    affection: req.affection,
    // 带上时间戳，服务端才能做时间感知（隔了多久回的、昨天还是今天）
    messages: recentMessages(req.messages).map((m) => ({
      role: m.role,
      content: m.content,
      createdAt: m.createdAt,
    })),
    temperature: req.temperature,
    proactive: req.proactive,
  })
  return { turnId: res.turnId, affection: res.affection }
}

/** 一轮回复的状态：pending / generating / done / error */
export function getTurn(turnId: string): Promise<TurnStatus> {
  return getTurnStatus(turnId)
}

/** 这一轮说完了，正文可以上屏 */
export interface ChatResult {
  content: string
  /** 服务端消息 id：气泡用它当 id，recall 动作靠它找到要收回哪条 */
  messageId?: string
  /** 服务端维护的好感度（比本地估算准） */
  affection?: { score: number; mood: string }
  /** 他这条回复里提议的动作（备忘录、日程…） */
  actions?: CharAction[]
}

/** 把 done 的轮次状态转成渲染用的结果 */
export function toChatResult(turn: TurnStatus): ChatResult {
  return {
    content: turn.content ?? '',
    messageId: turn.messageId,
    affection: turn.affection,
    actions: turn.actions,
  }
}
