/**
 * 文本归一化与相似度：给记忆去重用。
 * 抽取出来的同一件事经常是两种写法（「妹妹下周三生日」/「妹妹周三生日」），
 * 精确字符串比较挡不住，所以这里做一层很笨但够用的模糊匹配。
 */

/**
 * 语气词、助词、代词这类对「是不是同一件事」没有信息量的字。
 * 注意「不/没/别」这类否定词要留着：「颈椎好多了」和「颈椎不好」差的就是它。
 */
const STOP_CHARS: ReadonlySet<string> = new Set(
  ('的了是在和与就都也要会有个吗呢吧啊把被给让跟对从到过着我你您们之而但还再又很太些儿点' +
    '去来时候一下呀嘛哦嗯啦呗它他她这那').split(''),
)

/** 去掉标点、空白，英文统一小写 */
function normalizeText(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** 关键词集合：中文按单字（去掉语气词），英文数字按整词 */
function keywords(text: string): Set<string> {
  const norm = normalizeText(text)
  const out = new Set<string>()
  for (const m of norm.match(/[a-z0-9]+/g) ?? []) out.add(m)
  for (const ch of norm.replace(/[a-z0-9]+/g, '')) {
    if (!STOP_CHARS.has(ch)) out.add(ch)
  }
  return out
}

/** 实义字太少就不做模糊判断，免得「喜欢猫」把「喜欢狗」吃掉 */
const MIN_KEYWORDS = 4

/** 否定词：两句话差的就是这个，就不能算同一件事 */
const NEGATION: ReadonlySet<string> = new Set(['不', '没', '无', '非', '别', '莫'])

function hasNegation(text: string): boolean {
  for (const ch of normalizeText(text)) if (NEGATION.has(ch)) return true
  return false
}

/**
 * 是否算「同一件事」。
 * 包含度（交集/较小集合）高说明一方是另一方的换说法或扩写；
 * 短句之间再用 Jaccard 兜一道，避免「喜欢猫 / 喜欢狗」这类误判。
 */
export function sameMeaning(a: string, b: string): boolean {
  const na = normalizeText(a)
  const nb = normalizeText(b)
  if (!na || !nb) return false
  if (na === nb) return true
  if (hasNegation(a) !== hasNegation(b)) return false
  const ka = keywords(a)
  const kb = keywords(b)
  if (ka.size < MIN_KEYWORDS || kb.size < MIN_KEYWORDS) return false
  let inter = 0
  for (const t of ka) if (kb.has(t)) inter++
  if (inter === 0) return false
  const containment = inter / Math.min(ka.size, kb.size)
  const jaccard = inter / (ka.size + kb.size - inter)
  // 长句完整包住短句（「妹妹下周三生日」/「阿远有个妹妹，下周三生日…」）
  if (containment >= 0.9 && inter >= 5) return true
  return containment >= 0.85 && jaccard >= 0.55
}
