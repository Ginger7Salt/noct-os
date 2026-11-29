import { allFacts, type Fact } from './facts.ts'
import { tokens } from './tokens.ts'

export { tokens }

/**
 * 事实检索接口。现在只有本地启发式实现（零调用零延迟）；
 * 以后接 embedding 服务时新增 HybridRetriever，按 EMBED_MODEL 是否配置来切换，
 * 失败时退回启发式，调用方无感知。
 */
export interface FactRetriever {
  select(query: string, facts: Fact[], budget: number): Promise<Fact[]>
}

/** 常驻分类：不管聊什么都始终带着。 */
const RESIDENT: ReadonlySet<string> = new Set(['identity', 'person'])
const HOT_DAYS = 7
const DAY = 86_400_000

/**
 * 启发式打分：分类权重 + 新鲜度 + 与最近对话的字面重合 + 最近使用时间。
 * 分层：常驻层（identity/person 全带）→ 热层（7 天内更新过）→ 匹配层（重合度 top-N）。
 */
export class HeuristicRetriever implements FactRetriever {
  async select(query: string, facts: Fact[], budget: number): Promise<Fact[]> {
    return this.selectSync(query, facts, budget)
  }

  selectSync(query: string, facts: Fact[], budget: number): Fact[] {
    if (facts.length <= budget) return facts.slice()
    const now = Date.now()
    const q = tokens(query)

    const score = (f: Fact): number => {
      let s = 0
      // 字面重合：每条命中的二元组/单词都算分，是主要信号
      const ft = tokens(f.text)
      let overlap = 0
      for (const t of ft) if (q.has(t)) overlap++
      s += overlap * 10
      // 新鲜度：一周内线性衰减到 0，最多 3 分
      const age = now - Math.max(f.updatedAt, f.lastUsedAt ?? 0)
      s += Math.max(0, 3 - (age / (7 * DAY)) * 3)
      // 常用加分：最近用过的稍微靠前，最多 1 分
      if (f.lastUsedAt) s += Math.max(0, 1 - (now - f.lastUsedAt) / (3 * DAY))
      return s
    }

    const resident = facts.filter((f) => RESIDENT.has(f.category))
    const rest = facts.filter((f) => !RESIDENT.has(f.category))
    const hot = rest.filter((f) => now - f.updatedAt < HOT_DAYS * DAY)
    const matched = rest
      .filter((f) => now - f.updatedAt >= HOT_DAYS * DAY)
      .map((f) => ({ f, s: score(f) }))
      .filter((x) => x.s > 3) // 只有字面重合才算匹配，纯新鲜度不算
      .sort((a, b) => b.s - a.s)
      .map((x) => x.f)

    const out = [...resident, ...hot]
    for (const f of matched) {
      if (out.length >= budget) break
      out.push(f)
    }
    // 常驻+热层就超预算时，按分数截断（常驻优先保留）
    if (out.length > budget) {
      const head = out.slice(0, budget)
      const tail = out.slice(budget).sort((a, b) => score(b) - score(a))
      for (const f of tail) {
        if (head.length >= budget) break
        if (score(f) > 5) head.push(f)
      }
      return head
    }
    return out
  }
}

export const heuristic = new HeuristicRetriever()
export const retriever: FactRetriever = heuristic

/** 事实少于这个数就全量注入，不做筛选 */
export const FULL_INJECT_THRESHOLD = 40
/** 需要筛选时最多注入多少条 */
export const INJECT_BUDGET = 60

/**
 * 全量注入时的硬门槛：一条事实至少要和查询重合这么多 token 才进提示词。
 * 中文二元组下，一个 8 字的短句和一个 15 字的事实偶然撞上 1 个二元组很常见
 * （「下棋」和「下棋比看书更好玩」），所以门槛定在 2。
 */
export const RELEVANT_OVERLAP = 2

/**
 * 常驻分类：不管聊什么都始终带着。
 * 这些是「她是谁」的底色，不是「她此刻在聊什么」——按相关性筛会把它们筛掉，
 * 角色就失忆了。所以它们不受 RELEVANT_OVERLAP 约束，永远进。
 */
const ALWAYS_INJECT: ReadonlySet<string> = new Set(['identity', 'person', 'promise'])

/**
 * 全量注入时的筛选：只留和查询有关的事实，相关的排前面。
 *
 * 事故回放：事实库只有两条，都是「下棋比看书更好玩」「看书很难」。
 * 以前少于 40 条就全量注入、且按分类固定顺序拼，`pref` 永远排在最前面，
 * 于是这两条和当下毫无关系的偏好，天天出现在留言、邮件、聊天的开头，
 * 把每一次生成都往棋和书上拽——留言翻来覆去就是下棋、看书、黑咖啡。
 *
 * 现在：重合度 ≥ RELEVANT_OVERLAP 的留下并按重合度降序；
 * 常驻分类（ALWAYS_INJECT）无条件留下，按新鲜度垫后。
 * 查询为空（没有最近聊天）时退化为纯新鲜度，不制造虚假的相关性。
 */
export function rankFacts(query: string, facts: Fact[]): Fact[] {
  const q = query ? tokens(query) : new Set<string>()
  const scored = facts.map((f, i) => {
    let overlap = 0
    if (q.size) for (const t of tokens(f.text)) if (q.has(t)) overlap++
    return { f, i, overlap, always: ALWAYS_INJECT.has(f.category), fresh: Math.max(f.updatedAt, f.lastUsedAt ?? 0) }
  })
  const kept = scored.filter((x) => x.always || x.overlap >= RELEVANT_OVERLAP)
  kept.sort((a, b) => {
    const ra = a.overlap >= RELEVANT_OVERLAP ? 1 : 0
    const rb = b.overlap >= RELEVANT_OVERLAP ? 1 : 0
    if (ra !== rb) return rb - ra
    if (ra === 1 && a.overlap !== b.overlap) return b.overlap - a.overlap
    if (a.fresh !== b.fresh) return b.fresh - a.fresh
    return a.i - b.i // 稳定排序：同分保持原顺序，黄金快照才可复现
  })
  return kept.map((x) => x.f)
}

/** 提示词注入用的同步入口（启发式无 IO；以后 Hybrid 版在写入侧异步算向量，选择侧仍同步） */
export function selectFactsSync(query: string): Fact[] {
  const facts = allFacts()
  if (facts.length <= FULL_INJECT_THRESHOLD) return rankFacts(query, facts)
  return heuristic.selectSync(query, facts, INJECT_BUDGET)
}
