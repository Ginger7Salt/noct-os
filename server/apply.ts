/**
 * 动作落地（服务端这一半）
 *
 * 动作类型分两拨：
 * - memo_write / calendar_add 改的是浏览器里的 OsState，服务端碰不到，
 *   由 src/lib/actions.ts 的注册表落地；
 * - fact_write / loop_close / recall 改的是服务端自己的记忆
 *   （facts.json / agent.json），就在这里当场落地，落完把 applied 回给前端，
 *   留痕才能写「真的记下了」。recall 落的是服务端账本；聊天气泡在客户端，
 *   由前端按同一个 id 删掉。
 *
 * 和解析层一样：这里永不抛异常。落不了就 applied:false + 原因，只进日志。
 */

import { addFactManually } from './facts.ts'
import type { FactCategory } from './facts.ts'
import { activeLoops, findSentMessage, forgetLoop, removeSentMessage } from './agent.ts'
import { sameMeaning } from './text.ts'
import { appendEvent } from './events.ts'
import type { CharAction } from './actions.ts'

export interface LandResult {
  id: string
  kind: CharAction['kind']
  applied: boolean
  /** 没落地的原因，只写日志和事件流 */
  reason?: string
}

/** 这条动作该由服务端落地吗？客户端负责的（备忘录/日历）和占位的（photo）都归 false */
export function isServerSide(kind: CharAction['kind']): boolean {
  return kind === 'fact_write' || kind === 'loop_close' || kind === 'recall'
}

/**
 * 用一句关键词找他要收尾的那条心结。
 * 先做字面包含（模型抄原话是最常见的情况），再退到和事实库同一套模糊匹配。
 * 匹配不到就什么都不做——宁可不结，也不能把他还惦记的事悄悄抹掉。
 */
export function matchLoop(match: string, loops: { id: string; text: string }[]): string | null {
  const needle = match.trim().toLowerCase()
  if (!needle) return null
  for (const l of loops) {
    if (l.text.toLowerCase().includes(needle)) return l.id
  }
  for (const l of loops) {
    if (sameMeaning(l.text, match)) return l.id
  }
  return null
}

/** 落一条服务端侧动作。调用方自己保证 isServerSide(action.kind)。 */
export function landAction(action: CharAction): LandResult {
  try {
    if (action.kind === 'fact_write') {
      const p = action.payload as { text: string; category: FactCategory }
      const ok = addFactManually(p.text, p.category)
      return { id: action.id, kind: action.kind, applied: ok, ...(ok ? {} : { reason: 'duplicate' }) }
    }

    if (action.kind === 'loop_close') {
      const p = action.payload as { match: string }
      const id = matchLoop(p.match, activeLoops())
      if (!id) return { id: action.id, kind: action.kind, applied: false, reason: 'no-match' }
      // 默认进「别再提」名单：这件事结了，下次主动开场不该又翻出来
      forgetLoop(id)
      return { id: action.id, kind: action.kind, applied: true }
    }

    if (action.kind === 'recall') {
      const p = action.payload as { id?: string; match?: string }
      const hit = findSentMessage(p.id, p.match)
      if (!hit) return { id: action.id, kind: action.kind, applied: false, reason: 'no-match' }
      removeSentMessage(hit.id)
      // 把命中的消息 id 写回 payload：动作会原样回传给客户端，
      // 前端按这个 id 删掉对应气泡（模型通常只给 match，不知道 id）。
      p.id = hit.id
      return { id: action.id, kind: action.kind, applied: true }
    }

    return { id: action.id, kind: action.kind, applied: false, reason: 'client-side' }
  } catch (e) {
    return {
      id: action.id,
      kind: action.kind,
      applied: false,
      reason: `error:${e instanceof Error ? e.message.slice(0, 40) : 'unknown'}`,
    }
  }
}

/**
 * 一批动作里属于服务端的那半：当场落地并补事件流，返回 id → 是否落地。
 * 聊天回复和主动消息共用这条路径，两边留痕的「实/虚」语义才一致。
 */
export function landServerActions(actions: CharAction[]): Map<string, boolean> {
  const landed = new Map<string, boolean>()
  for (const a of actions) {
    if (!isServerSide(a.kind)) continue
    const r = landAction(a)
    landed.set(a.id, r.applied)
    appendEvent(r.applied ? 'action.applied' : 'action.dropped', {
      id: r.id,
      kind: r.kind,
      ...(r.reason ? { reason: r.reason } : {}),
    })
    if (!r.applied) console.log('[actions] 未落地：', r.kind, r.reason)
  }
  return landed
}
