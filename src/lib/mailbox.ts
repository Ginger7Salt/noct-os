import type { MailItem } from './api'

/**
 * 邮箱的本地文件夹（草稿/已发送/回收站）只存在浏览器里，服务端不知道。
 * 首页小组件也要读同一份回收站，否则「已删除」的邮件会被轮询重新带回首页。
 */

export interface MailDraft {
  id: string
  to: string
  subject: string
  body: string
  updatedAt: number
}

export interface SentMail {
  id: string
  to: string
  subject: string
  body: string
  createdAt: number
}

export interface TrashedMail {
  id: string
  origin: 'inbox' | 'drafts' | 'sent'
  title: string
  body: string
  createdAt: number
  read: boolean
  to?: string
  replies?: MailItem['replies']
}

export interface LocalMailbox {
  drafts: MailDraft[]
  sent: SentMail[]
  trash: TrashedMail[]
}

export const EMPTY_LOCAL_MAILBOX: LocalMailbox = { drafts: [], sent: [], trash: [] }

export const LOCAL_MAILBOX_KEY = 'phone.mailbox-ui.v1'

/** 本地信箱变化（已读、删除、还原等）后广播，让首页不必等下一次轮询 */
export const MAIL_CHANGED_EVENT = 'noct-os:mail-changed'

export function notifyMailChanged() {
  window.dispatchEvent(new Event(MAIL_CHANGED_EVENT))
}

export function loadLocalMailbox(): LocalMailbox {
  try {
    const raw = localStorage.getItem(LOCAL_MAILBOX_KEY)
    if (!raw) return EMPTY_LOCAL_MAILBOX
    const saved = JSON.parse(raw) as Partial<LocalMailbox>
    return {
      drafts: Array.isArray(saved.drafts) ? saved.drafts : [],
      sent: Array.isArray(saved.sent) ? saved.sent : [],
      trash: Array.isArray(saved.trash) ? saved.trash : [],
    }
  } catch {
    return EMPTY_LOCAL_MAILBOX
  }
}

export function persistLocalMailbox(next: LocalMailbox) {
  localStorage.setItem(LOCAL_MAILBOX_KEY, JSON.stringify(next))
  notifyMailChanged()
}

/** 服务端镜像用：原样读，本机从没写过就返回 undefined（不要拿默认值去覆盖服务端） */
export function readLocalMailboxRaw(): LocalMailbox | undefined {
  try {
    return localStorage.getItem(LOCAL_MAILBOX_KEY) ? loadLocalMailbox() : undefined
  } catch {
    return undefined
  }
}

/** 服务端副本写回本机；静默写入，靠调用方刷新界面 */
export function writeLocalMailboxRaw(next: LocalMailbox) {
  localStorage.setItem(LOCAL_MAILBOX_KEY, JSON.stringify(next))
}

export function clearLocalMailbox() {
  localStorage.removeItem(LOCAL_MAILBOX_KEY)
}

/** 被移入回收站的收件箱邮件 id：服务端还留着，但界面上要当作不存在 */
export function trashedInboxIds(mailbox: LocalMailbox): Set<string> {
  return new Set(
    mailbox.trash
      .filter((item) => item.origin === 'inbox')
      .map((item) => item.id),
  )
}

/** 收件箱 = 服务端邮件 - 已删除 */
export function visibleInboxMails(mails: MailItem[], mailbox: LocalMailbox): MailItem[] {
  const trashed = trashedInboxIds(mailbox)
  return mails.filter((mail) => !trashed.has(mail.id))
}

export function unreadInboxMails(mails: MailItem[], mailbox: LocalMailbox): MailItem[] {
  return visibleInboxMails(mails, mailbox).filter((mail) => !mail.read)
}
