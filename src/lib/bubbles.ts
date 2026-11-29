/**
 * 一条回复怎么变成几条气泡、气泡之间隔多久冒出来。
 *
 * 实时回复（ChatScreen 里刚发完消息）和补发回复（App 收到 reply 事件后取回的）
 * 走的是同一套节奏 —— 否则「他回得慢」和「他回得快」看起来像两个人。
 */

export function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

/**
 * 把一条回复拆成若干条气泡，模拟真人连发。
 * 换行是模型显式分的段，直接作为气泡边界；
 * 只有一整段没有换行时，才按句末标点拆，并把过碎的片段（如「嗯。」）并入前一条。
 * 最多 3 条。
 */
export function splitBubbles(text: string): string[] {
  const lines = text
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (lines.length <= 1) {
    const one = lines[0] ?? text.trim()
    if (!one) return []
    return capBubbles(mergeTiny(one.split(/(?<=[。！？!?])/).map((s) => s.trim()).filter(Boolean)))
  }
  return capBubbles(lines)
}

/** 合并过短（<4 字）的碎片到前一条，避免出现孤立的「嗯。」「哦。」气泡 */
function mergeTiny(segs: string[]): string[] {
  const out: string[] = []
  for (const seg of segs) {
    if (out.length && seg.length < 4) out[out.length - 1] += seg
    else out.push(seg)
  }
  return out
}

/** 超过 3 条时，把多出来的并进最后一条 */
function capBubbles(segs: string[]): string[] {
  if (segs.length <= 3) return segs
  return [...segs.slice(0, 2), segs.slice(2).join('')]
}

/** 气泡之间的打字间隔：按内容长度给点真实感，带点随机 */
export function typingDelay(text: string) {
  const base = 700 + Math.min(text.length * 45, 1800)
  return base + Math.random() * 400
}

/**
 * 已经上屏的回复（按服务端 messageId 记）。
 * 实时回复（ChatScreen）和事件补发（App）是两条独立的路，各自去重会漏：
 * 同一轮先被实时渲染、再被补发捞到，就会冒出两份气泡。所以台账放在模块级，
 * 两条路共用同一本。
 */
export const renderedReplies = new Set<string>()
