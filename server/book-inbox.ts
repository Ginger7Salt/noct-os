// 扫描 inbox 目录：把拖进来的 EPUB/TXT 变成书架上的书。
// 不做常驻轮询——只在服务启动、打开书房、以及手动点「扫描导入」时跑一次。
import { mkdirSync } from 'node:fs'
import { mkdir, rename } from 'node:fs/promises'
import path from 'node:path'
import { config } from './config.ts'
import { inboxFiles, parseInboxFile, type ImportOutcome } from './book-import.ts'
import { importBook } from './reading.ts'

/** 保证目录存在（data/ 整个被 gitignore，只能运行时建） */
export function ensureInboxDir(): string {
  mkdirSync(config.bookInbox, { recursive: true })
  return config.bookInbox
}

/** 已导入的文件挪进 imported/，避免每次扫描重复解析同一本 */
function importedDir(): string {
  return path.join(config.bookInbox, 'imported')
}

async function archive(dir: string, name: string) {
  const to = path.join(importedDir(), name)
  await mkdir(importedDir(), { recursive: true })
  // 同名就加时间戳，别覆盖上一次导入的副本
  try {
    await rename(path.join(dir, name), to)
  } catch {
    await rename(path.join(dir, name), to.replace(/(\.[^.]+)?$/, `-${Date.now()}$1`))
  }
}

/** 扫描并导入 inbox 里所有待处理的文件 */
export async function scanInbox(): Promise<{ dir: string; outcomes: ImportOutcome[] }> {
  const dir = ensureInboxDir()
  const files = await inboxFiles(dir)
  const outcomes: ImportOutcome[] = []
  for (const f of files) {
    try {
      const payload = await parseInboxFile(dir, f.name)
      if (!payload) {
        outcomes.push({ file: f.name, ok: false, error: '没有解析出正文（可能是扫描版图片书）' })
        continue
      }
      const book = importBook({ ...payload, source: f.name })
      await archive(dir, f.name)
      outcomes.push({ file: f.name, ok: true, title: book.title, chapters: book.chapters, chars: book.totalChars })
      console.log(`[inbox] 已导入《${book.title}》（${f.name}，${book.chapters} 章 ${book.totalChars} 字）`)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      outcomes.push({ file: f.name, ok: false, error: message })
      console.error(`[inbox] ${f.name} 导入失败：`, message)
    }
  }
  return { dir, outcomes }
}

/** 只列目录，不解析：给前端显示「有 N 个文件待导入」 */
export async function peekInbox(): Promise<{ dir: string; pending: { name: string; size: number }[] }> {
  const dir = ensureInboxDir()
  return { dir, pending: await inboxFiles(dir) }
}
