/**
 * 统一上下文检索与装配层（实施计划阶段 1a）。
 *
 * 三条已拍板的设计（见 docs/功能路线图.md）：
 * 1. `assembleContext` 同步签名——重活留在来源自己的写入侧，装配时只做纯读取拼接。
 * 2. 副作用集中在提交点——`collect()` 必须是纯函数；候选可以带 `commit()`，
 *    装配完成后只有**真正进入 prompt** 的候选才会被 commit（被砍掉的不算「被看过」）。
 *    事实的 markUsed、共同记忆的 markInjected 都走这条路。
 * 3. 两段式装配——required（人设、时间、此刻、日程、时间纪律、动作规则……）
 *    标 `required: true`，阶段 4 起永不参排序；dynamic 候选整体排在尾部，
 *    按 provider 给出的 `relevance` 降序（并列按 slot）。阶段 1 为对齐旧
 *    buildSystemPrompt 曾统一按 slot 排，该保证已由黄金快照固化。
 *
 * 新场景接进来只要：注册几个 provider，调 assembleContext。
 * 概率抽样、embedding 检索明确不做（路线图「明确不做」一节）。
 */

/** 一次装配请求：scene 区分场景（chat / character / …），payload 是场景自定义数据。 */
export interface ContextRequest {
  scene: string
  /** 场景自定义数据（如聊天的 ChatPayload），provider 各自解读 */
  payload?: unknown
}

/** 来源适配器产出的临时统一视图：不写回 JSON，也不取代原始记录。 */
export interface Candidate {
  id: string
  /** 事件类型（fact / memory / shared-memory / loop / plan / …），阶段 2 的 kind 注册表会对上 */
  kind: string
  /** 最终进入 prompt 的文本；空文本的候选会被装配器丢弃 */
  text: string
  /** 可选提交动作：仅当该候选真正进入最终输出时才被装配器调用（刷冷却、记使用等） */
  commit?: () => void
  /**
   * 动态候选的排序分（阶段 4）：provider 自己按与 query 的相关度算，缺省 0。
   * 只是排序信号，不越过硬过滤；required 候选无视它。
   */
  relevance?: number
}

export interface CollectResult {
  candidates: Candidate[]
}

export interface ContextProvider {
  id: string
  /** 与 Candidate.kind 同一套命名，slot 按 kind 查 */
  kind: string
  /** required：阶段 4 起永不参排序（永远在头部段）；dynamic 才按 relevance 排 */
  required: boolean
  /** 固定槽位，决定输出顺序 */
  slot: number
  /** 纯函数：同一输入必须给同一输出，不许写库、不许刷冷却（副作用放 commit） */
  collect: (req: ContextRequest) => CollectResult
}

export interface AssembledContext {
  /** required 段（slot 升序）在前、dynamic 段（relevance 降序）在后的非空块（调用方自己 join('\n\n')） */
  blocks: string[]
  /** 真正进入输出的候选，顺序与 blocks 一致；commit 已对它们执行完 */
  injected: Candidate[]
  /** required 候选，按 slot 升序 */
  required: Candidate[]
  /** 动态候选，按 relevance 降序（并列按 slot 升序） */
  dynamic: Candidate[]
}

const registry = new Map<string, ContextProvider[]>()

/** 注册 provider；同 id 重复注册视为替换（测试隔离、热替换用）。 */
export function registerProvider(scene: string, provider: ContextProvider) {
  const list = registry.get(scene) ?? []
  const at = list.findIndex((p) => p.id === provider.id)
  if (at >= 0) list.splice(at, 1)
  list.push(provider)
  registry.set(scene, list)
}

export function unregisterProvider(scene: string, id: string) {
  const list = registry.get(scene)
  if (!list) return
  registry.set(
    scene,
    list.filter((p) => p.id !== id),
  )
}

/** 清空注册表（测试用；常驻 provider 由各自模块在加载时重新注册）。 */
export function clearProviders(scene?: string) {
  if (scene === undefined) registry.clear()
  else registry.delete(scene)
}

export function providersFor(scene: string): ContextProvider[] {
  return (registry.get(scene) ?? []).slice().sort((a, b) => a.slot - b.slot)
}

/**
 * 装配：收集所有 provider 的候选 → 丢空 → 两段式排序 → 对进入输出的候选执行 commit。
 *
 * 阶段 4（严格两段式）：required 段永远在前、按 slot 升序，位置稳定以照顾前缀缓存；
 * dynamic 段整体在尾部，按 relevance 降序，并列时按 slot 升序兜底保证确定性。
 * provider 想让某段文字挨着对方，就在自己的 collect 里拼好，装配器不做跨段插入。
 * 预算裁剪仍不做（路线图「明确不做」）。
 */
export function assembleContext(scene: string, req?: ContextRequest): AssembledContext {
  const request: ContextRequest = req ?? { scene }
  const head: { candidate: Candidate; slot: number }[] = []
  const tail: { candidate: Candidate; slot: number; rel: number }[] = []
  for (const p of providersFor(scene)) {
    let candidates: Candidate[]
    try {
      candidates = p.collect(request).candidates
    } catch {
      continue // 单个来源坏了不能拖垮整个 prompt（与旧代码 try/catch 行为一致）
    }
    for (const c of candidates) {
      if (!c.text) continue
      if (p.required) head.push({ candidate: c, slot: p.slot })
      else tail.push({ candidate: c, slot: p.slot, rel: c.relevance ?? 0 })
    }
  }
  head.sort((a, b) => a.slot - b.slot)
  tail.sort((a, b) => b.rel - a.rel || a.slot - b.slot)
  const ordered = [...head, ...tail]
  const injected = ordered.map((x) => x.candidate)
  for (const c of injected) c.commit?.()
  return {
    blocks: injected.map((c) => c.text),
    injected,
    required: head.map((x) => x.candidate),
    dynamic: tail.map((x) => x.candidate),
  }
}

// ---------------------------------------------------------------------------
// 外部来源的 provider 桩：mail / shared-memory 的实现各自 import 了 prompt.ts，
// 反向 import 会成环，所以由 app.ts 在启动时把函数塞进来（沿用旧 prompt.ts 的做法，
// 状态挪到这里，prompt.ts 只负责排版与再导出 setter）。
// ---------------------------------------------------------------------------

let lettersProvider: (() => string) | null = null

export function setLettersProvider(fn: () => string) {
  lettersProvider = fn
}

/** 调 letters provider；provider 抛错视为没有信。 */
export function lettersText(): string {
  try {
    return lettersProvider?.() ?? ''
  } catch {
    return ''
  }
}

/** 共同记忆 provider 的返回：纯文本，或「文本 + 进入输出后才执行的提交动作」。 */
export type SharedResult = string | { text: string; commit?: () => void }

let sharedProvider: ((query: string) => SharedResult) | null = null

export function setSharedProvider(fn: (query: string) => SharedResult) {
  sharedProvider = fn
}

/** 调 shared provider；provider 抛错视为这轮不带。commit 只在候选进入输出后由装配器执行。 */
export function sharedPick(query: string): { text: string; commit?: () => void } {
  try {
    const r = sharedProvider?.(query) ?? ''
    return typeof r === 'string' ? { text: r } : { text: r.text ?? '', commit: r.commit }
  } catch {
    return { text: '' }
  }
}
