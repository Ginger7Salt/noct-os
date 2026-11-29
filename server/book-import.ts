// 把 inbox 目录里的文件变成书：EPUB 服务端解包、TXT 章节切分、编码嗅探。
// 产出的结构与 /api/book/import 的 ImportPayload 完全一致，共读引擎不需要知道书的来源。
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { unzipSync } from 'fflate'

export interface ImportChapter {
  title: string
  paragraphs: string[]
}

export interface ImportPayload {
  title: string
  author?: string
  chapters: ImportChapter[]
}

export interface InboxFile {
  name: string
  size: number
}

export interface ImportOutcome {
  file: string
  ok: boolean
  title?: string
  chapters?: number
  chars?: number
  error?: string
}

// 单本书的体积上限，防止误把整个合集丢进 inbox 把内存打满
const MAX_FILE = 60_000_000
const MAX_PARAGRAPHS = 60_000
const MIN_PARAGRAPHS = 5
const MAX_CHAPTERS = 800
// 一章太短（只有标题、版权页）就没有共读价值
const MIN_CHAPTER_PARAS = 2

const CHAPTER_RE = /^第\s*([0-9零〇一二三四五六七八九十百千两壹贰叁肆伍陆柒捌玖拾佰仟万萬]+)\s*[章回节卷篇](?:[\s　]|$|[^a-zA-Z])/
const FALLBACK_CHUNK = 2000
const ENCODINGS = ['utf-8', 'gb18030', 'big5', 'shift_jis'] as const

// ---------------------------------------------------------------- 文本清洗

function decode(buf: Uint8Array): string {
  for (const enc of ENCODINGS) {
    try {
      const text = new TextDecoder(enc, { fatal: true }).decode(buf)
      return enc === 'utf-8' ? text.replace(/^\uFEFF/, '') : text
    } catch {
      // 换下一种编码
    }
  }
  // 都不是：按 utf-8 宽松解，替换符比整本乱码好定位
  return new TextDecoder('utf-8').decode(buf).replace(/^\uFEFF/, '')
}

const ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  mdash: '—', ndash: '–', hellip: '…', middot: '·', copy: '©',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', laquo: '«', raquo: '»',
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanParagraphs(raw: string[]): string[] {
  const out: string[] = []
  for (const p of raw) {
    if (!p) continue
    if (out.length >= MAX_PARAGRAPHS) break
    // 中文排版里连续空行算同一段，只把真正的换行当分段
    if (out.length && (p === out[out.length - 1] || p === '…' || p === '***')) continue
    out.push(p)
  }
  return out
}

// ------------------------------------------------------------------- TXT

function splitTxt(text: string): ImportChapter[] {
  const lines = text.split(/\r?\n/)
  const chapters: ImportChapter[] = []
  let title = ''
  let buf: string[] = []

  const flush = () => {
    const paragraphs = cleanParagraphs(buf)
    buf = []
    if (paragraphs.length >= MIN_CHAPTER_PARAS) {
      chapters.push({ title: title || `第${chapters.length + 1}章`, paragraphs })
    } else {
      buf.push(...paragraphs)
    }
    title = ''
  }

  for (const line of lines) {
    const t = line.trim()
    if (t && CHAPTER_RE.test(t) && t.length <= 50) {
      flush()
      title = t
    } else {
      buf.push(t)
    }
  }
  flush()

  if (chapters.length) return chapters.slice(0, MAX_CHAPTERS)
  const paragraphs = cleanParagraphs(buf)
  if (paragraphs.length < MIN_PARAGRAPHS) return []
  const chunks: ImportChapter[] = []
  for (let i = 0; i < paragraphs.length; i += FALLBACK_CHUNK) {
    chunks.push({
      title: `第${chunks.length + 1}章`,
      paragraphs: paragraphs.slice(i, i + FALLBACK_CHUNK),
    })
  }
  return chunks
}

export function parseTxt(filename: string, buf: Uint8Array): ImportPayload | null {
  const text = decode(buf)
  const chapters = splitTxt(text)
  if (!chapters.length) return null
  return { title: titleFromFilename(filename), chapters }
}

function titleFromFilename(name: string): string {
  return path.basename(name).replace(/\.(txt|epub|md)$/i, '').replace(/[_+]/g, ' ').trim() || name
}

// ------------------------------------------------------------------ EPUB

interface EpubDoc {
  html: string
  manifest: Map<string, { href: string; mediaType: string }>
  spine: string[]
  title?: string
  creator?: string
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(name + '\\s*=\\s*"([^"]*)"|' + name + "\\s*=\\s*'([^']*)'", 'i').exec(tag)
  return m ? (m[1] ?? m[2]) : undefined
}

function dirOf(href: string): string {
  const i = href.lastIndexOf('/')
  return i < 0 ? '' : href.slice(0, i + 1)
}

function resolvePath(base: string, rel: string): string {
  const parts = (dirOf(base) + rel).split('/')
  const out: string[] = []
  for (const p of parts) {
    if (!p || p === '.') continue
    if (p === '..') out.pop()
    else out.push(p)
  }
  return out.join('/')
}

function parseContainer(xml: string): string | null {
  const full = /<rootfile\b[^>]*>/i.exec(xml)
  const p = full ? attr(full[0], 'full-path') : undefined
  return p ? decodeURIComponent(p) : null
}

function parseOpf(xml: string): Pick<EpubDoc, 'manifest' | 'spine' | 'title' | 'creator'> {
  const manifest = new Map<string, { href: string; mediaType: string }>()
  for (const m of xml.matchAll(/<item\b[^>]*>/gi)) {
    const tag = m[0]
    const id = attr(tag, 'id')
    const href = attr(tag, 'href')
    const mediaType = attr(tag, 'media-type') ?? ''
    if (!id || !href) continue
    manifest.set(id, { href: decodeURIComponent(href), mediaType })
  }
  const spine: string[] = []
  const spineBlock = /<spine\b[\s\S]*?<\/spine>/i.exec(xml)
  if (spineBlock) {
    for (const m of spineBlock[0].matchAll(/<itemref\b[^>]*>/gi)) {
      const idref = attr(m[0], 'idref')
      if (idref && manifest.has(idref)) spine.push(idref)
    }
  }
  const head = xml.slice(0, xml.indexOf('<manifest') > 0 ? xml.indexOf('<manifest') : 4000)
  const titleText = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(head)
  const creatorText = /<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i.exec(head)
  return {
    manifest,
    spine,
    title: titleText ? stripTags(titleText[1]) : undefined,
    creator: creatorText ? stripTags(creatorText[1]) : undefined,
  }
}

// 从一章的 XHTML 里切出标题和段落：<h1-3> 是标题，<p>/<div> 是段落
function parseXhtml(html: string): { title?: string; paragraphs: string[] } {
  const body = (/<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html) ?? [])[1] ?? html
  const paragraphs: string[] = []
  let title: string | undefined
  // 先去掉不会承载正文的容器
  const cleaned = body
    .replace(/<(script|style|svg|table|nav|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
  const blocks = cleaned.match(/<(p|h[1-6]|div|li|blockquote)[\s\S]*?<\/\1>/gi) ?? []
  for (const block of blocks) {
    const tag = /^<(p|h[1-6]|div|li|blockquote)\b/i.exec(block)?.[1]?.toLowerCase()
    const text = stripTags(block.replace(/<\/?(p|h[1-6]|div|li|blockquote)[^>]*>/gi, ''))
    if (!text) continue
    if (tag && /^h[1-6]$/.test(tag)) {
      if (!title && text.length <= 60) title = text
      else if (text.length <= 40) paragraphs.push(text)
      continue
    }
    // 嵌套的 div 会把父容器的整段文字再抓一遍，重复的直接丢
    if (paragraphs.length && text.startsWith(paragraphs[paragraphs.length - 1])) {
      paragraphs[paragraphs.length - 1] = text
      continue
    }
    paragraphs.push(text)
  }
  if (!paragraphs.length) {
    // 没有块级标签的极端情况：整块文本按空行切
    const flat = stripTags(body)
    for (const p of flat.split(/\n{2,}/)) if (p.trim()) paragraphs.push(p.trim())
  }
  return { title, paragraphs: cleanParagraphs(paragraphs) }
}

export function parseEpub(filename: string, buf: Uint8Array): ImportPayload {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(buf, {
      filter: (f) => !/(^|\/)\./.test(f.name) && !/\.(png|jpe?g|gif|webp|woff2?|ttf|otf|mp3|mp4)$/i.test(f.name),
    })
  } catch (err) {
    throw new Error(`${filename} 不是有效的 EPUB（解压失败：${(err as Error).message}）`)
  }
  const names = Object.keys(files)
  if (!names.length) throw new Error(`${filename} 解压后是空的，可能是 DRM 加密的 EPUB`)

  const lower = new Map<string, string>()
  for (const n of names) lower.set(n.toLowerCase(), n)
  const containerName = lower.get('meta-inf/container.xml')
  if (!containerName) throw new Error(`${filename} 缺少 META-INF/container.xml，不是有效的 EPUB`)

  const opfPath = parseContainer(decode(files[containerName]))
  if (!opfPath) throw new Error(`${filename} 的 container.xml 里找不到 OPF 路径`)
  const opfName = lower.get(opfPath.toLowerCase()) ?? lower.get(opfPath.replace(/^\//, '').toLowerCase())
  if (!opfName) throw new Error(`${filename} 里找不到内容清单 ${opfPath}`)

  const { manifest, spine, title, creator } = parseOpf(decode(files[opfName]))
  if (!spine.length) throw new Error(`${filename} 的目录（spine）是空的`)

  const chapters: ImportChapter[] = []
  let imageOnly = 0
  for (const id of spine) {
    if (chapters.length >= MAX_CHAPTERS) break
    const item = manifest.get(id)
    if (!item) continue
    if (!/xhtml|html|xml/i.test(item.mediaType)) {
      if (/image/.test(item.mediaType)) imageOnly++
      continue
    }
    const key = resolvePath(opfName, item.href)
    const file = lower.get(key.toLowerCase()) ?? lower.get(item.href.toLowerCase())
    const target = file ? files[file] : undefined
    if (!target) continue
    const { title: chTitle, paragraphs } = parseXhtml(decode(target))
    if (paragraphs.length < MIN_CHAPTER_PARAS) continue
    chapters.push({ title: chTitle || `第${chapters.length + 1}章`, paragraphs })
  }

  if (!chapters.length) {
    throw new Error(
      imageOnly > spine.length / 2
        ? `${filename} 是扫描版（正文都是图片），暂时读不了`
        : `${filename} 里没解析出正文段落`,
    )
  }
  const payload: ImportPayload = { title: title || titleFromFilename(filename), chapters }
  if (creator) payload.author = creator
  return payload
}

// ----------------------------------------------------------------- inbox

export function inboxFiles(dir: string): Promise<InboxFile[]> {
  return readdir(dir).then(async (names) => {
    const out: InboxFile[] = []
    for (const name of names) {
      if (!/\.(epub|txt)$/i.test(name) || name.startsWith('.')) continue
      const st = await stat(path.join(dir, name)).catch(() => null)
      if (st?.isFile()) out.push({ name, size: st.size })
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
  })
}

export function parseInboxFile(dir: string, name: string): Promise<ImportPayload | null> {
  return (async () => {
    const full = path.join(dir, name)
    const st = await stat(full)
    if (!st.isFile()) throw new Error(`${name} 不是文件`)
    if (st.size > MAX_FILE) throw new Error(`${name} 超过 ${Math.round(MAX_FILE / 1e6)}MB，先拆分一下`)
    // 刚拖进去还在写，别读到半截
    if (Date.now() - st.mtimeMs < 3000) throw new Error(`${name} 还在写入，稍后再扫描`)
    const buf = new Uint8Array(await readFile(full))
    return /\.epub$/i.test(name) ? parseEpub(name, buf) : parseTxt(name, buf)
  })()
}

export function charCount(chapters: ImportChapter[]): number {
  let n = 0
  for (const c of chapters) for (const p of c.paragraphs) n += p.length + 1
  return n
}
