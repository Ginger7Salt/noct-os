/**
 * 整机备份：把浏览器里的全部数据导出成一个 JSON 文件，换设备 / 换浏览器时再导回去。
 *
 * 为什么需要它：聊天、相册、备忘、人设、邮箱草稿都只存在 localStorage，
 * 换 origin（http↔https、IP 变了、端口变了）、换浏览器、清站点数据就全没了。
 * 服务端 data/sync.json 只是镜像，不是备份 —— 它跟着同一台机器走。
 *
 * 刻意不做的事：
 * - 不导出 phone.sync.meta.v1（纯本机同步元数据，导过去只会让新设备误判服务端版本）
 * - 不导出 API key（在服务端 data/settings.json 里，不进浏览器）
 * - 不压缩、不加密（用户要能自己打开看、自己 diff）
 */
import { readLocalBlock, writeLocalBlock } from './storage'
import type { LocalKeyName } from './storage'
import { replaceSyncState } from './api'

export const BACKUP_APP = 'noct-os'
export const BACKUP_VERSION = 1

/** 备份里带哪些块；顺序即写入顺序 */
const BACKUP_BLOCKS: LocalKeyName[] = [
  'chat',
  'settings',
  'os',
  'character',
  'mailbox',
  'appliedActions',
  'reader',
]

export interface BackupFile {
  app: typeof BACKUP_APP
  version: number
  exportedAt: string
  /** 只记录有内容的块，空块不占地方 */
  data: Partial<Record<LocalKeyName, unknown>>
}

export interface BackupSummary {
  messages: number
  photos: number
  notes: number
  anniversaries: number
  drafts: number
  sent: number
  trashed: number
  appliedActions: number
  hasCharacter: boolean
  hasReader: boolean
}

function count(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

function block<T>(value: unknown): Partial<T> | undefined {
  return value && typeof value === 'object' ? (value as Partial<T>) : undefined
}

/** 给确认弹窗用的人话摘要 */
export function summarizeBackup(data: Partial<Record<LocalKeyName, unknown>>): BackupSummary {
  const chat = block<{ messages?: unknown[] }>(data.chat)
  const os = block<{ photos?: unknown[]; notes?: unknown[]; anniversaries?: unknown[] }>(data.os)
  const mailbox = block<{ drafts?: unknown[]; sent?: unknown[]; trash?: unknown[] }>(data.mailbox)
  return {
    messages: count(chat?.messages),
    photos: count(os?.photos),
    notes: count(os?.notes),
    anniversaries: count(os?.anniversaries),
    drafts: count(mailbox?.drafts),
    sent: count(mailbox?.sent),
    trashed: count(mailbox?.trash),
    appliedActions: count(data.appliedActions),
    hasCharacter: Boolean(data.character),
    hasReader: Boolean(data.reader),
  }
}

/** 收集本机全部数据；没写过的块直接跳过 */
export function collectBackup(): BackupFile {
  const data: BackupFile['data'] = {}
  for (const name of BACKUP_BLOCKS) {
    const value = readLocalBlock(name)
    if (value !== undefined) data[name] = value
  }
  return {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    data,
  }
}

function stamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
  ].join('')
}

/** 触发浏览器下载；返回文件名和字节数，方便界面回显 */
export function downloadBackup(): { filename: string; bytes: number } {
  const backup = collectBackup()
  const text = JSON.stringify(backup, null, 2)
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const filename = `noct-backup-${stamp(new Date())}.json`
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Safari 上立刻 revoke 会让下载拿到空文件，挪到下一轮事件循环
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return { filename, bytes: blob.size }
}

export class BackupError extends Error {}

function isBackupFile(value: unknown): value is BackupFile {
  if (!value || typeof value !== 'object') return false
  const file = value as Partial<BackupFile>
  return file.app === BACKUP_APP && typeof file.version === 'number' && Boolean(file.data)
}

/** 读文件并校验；不合法就抛 BackupError，调用方直接显示 message */
export async function readBackupFile(file: File): Promise<BackupFile> {
  let text: string
  try {
    text = await file.text()
  } catch {
    throw new BackupError('读不了这个文件')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new BackupError('不是合法的 JSON，可能选错了文件')
  }
  if (!isBackupFile(parsed)) {
    throw new BackupError('这不是 noct 的备份文件')
  }
  if (parsed.version > BACKUP_VERSION) {
    throw new BackupError(`备份版本 ${parsed.version} 比当前版本新，请先更新 noct`)
  }
  return parsed
}

/**
 * 写回本机并覆盖服务端副本。
 * 调用方负责在成功后刷新页面 —— 这里不 reload，方便先显示结果。
 */
export async function restoreBackup(backup: BackupFile): Promise<BackupSummary> {
  const data = backup.data ?? {}
  for (const name of BACKUP_BLOCKS) {
    if (data[name] !== undefined) writeLocalBlock(name, data[name])
  }
  // 服务端整包覆盖：走合并的话旧消息会按 ID 混回来，导入就变成「并集」了
  try {
    await replaceSyncState(data)
  } catch {
    // 服务端没连上也不该拦住本机恢复；下次推送会再补一次
  }
  return summarizeBackup(data)
}
