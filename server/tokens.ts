/**
 * 字面重合度用的切词器（阶段 4 起三处共用：事实检索、共同记忆检索、装配层 relevance）。
 * 中文按二元组、英文按单词切，够用且零依赖；和 text.ts 的单字去停用词是两套口径，
 * 那套是给 sameMeaning 去重用的，别混用。
 */
export function tokens(text: string): Set<string> {
  const out = new Set<string>()
  const lower = text.toLowerCase()
  for (const m of lower.match(/[a-z0-9]+/g) ?? []) out.add(m)
  const zh = lower.replace(/[^一-鿿]+/g, '')
  for (let i = 0; i + 2 <= zh.length; i++) out.add(zh.slice(i, i + 2))
  return out
}

/** query 与 target 的字面重合 token 数：装配层 relevance 的默认口径 */
export function tokenOverlap(query: string, target: string): number {
  if (!query || !target) return 0
  const q = tokens(query)
  if (!q.size) return 0
  let n = 0
  for (const t of tokens(target)) if (q.has(t)) n++
  return n
}
