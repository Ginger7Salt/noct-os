import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Character } from '../lib/types'
import {
  getMails,
  registerMailCharacter,
  markMailsRead,
  deleteMail,
  generateMailNow,
  replyMail,
  generateMailReply,
  ApiError,
} from '../lib/api'
import type { MailItem, MailSettings } from '../lib/api'
import {
  loadLocalMailbox,
  notifyMailChanged,
  persistLocalMailbox,
  visibleInboxMails,
} from '../lib/mailbox'
import type { LocalMailbox, MailDraft, SentMail, TrashedMail } from '../lib/mailbox'
import { AppBackButton } from '../components/AppBackButton'

interface Props {
  character: Character
  onBack: () => void
}

type MailFolder = 'inbox' | 'drafts' | 'sent' | 'trash'

interface DisplayMail {
  id: string
  title: string
  body: string
  createdAt: number
  read: boolean
  sender: string
  recipient: string
  replies?: MailItem['replies']
  source: 'inbox' | 'drafts' | 'sent' | 'trash'
}

const FOLDERS: { id: MailFolder; label: string }[] = [
  { id: 'inbox', label: '收件箱' },
  { id: 'drafts', label: '草稿箱' },
  { id: 'sent', label: '已发送' },
  { id: 'trash', label: '已删除' },
]

function formatMailDate(ts: number): string {
  const date = new Date(ts)
  const now = new Date()
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  if (date.toDateString() === now.toDateString()) return `今天 ${time}`
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`
}

function nextLabel(nextAt: number | null): string {
  if (!nextAt) return ''
  const diff = nextAt - Date.now()
  if (diff <= 0) return '正在等一个合适的由头…'
  const hours = diff / 3600_000
  if (hours < 1) return `下一封大约 ${Math.max(1, Math.round(diff / 60_000))} 分钟后`
  if (hours < 24) return `下一封大约 ${Math.round(hours)} 小时后`
  // 间隔按天算，写「72 小时后」既难读也不像人话；真到点还可能被「刚聊过」之类的由头往后挪，所以是「大约」
  const days = hours / 24
  const text = days < 3 ? days.toFixed(1).replace(/\.0$/, '') : String(Math.round(days))
  return `下一封大约 ${text} 天后`
}

function createId(): string {
  return `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function MailApp({ character, onBack }: Props) {
  const [mails, setMails] = useState<MailItem[]>([])
  const [nextAt, setNextAt] = useState<number | null>(null)
  const [settings, setSettings] = useState<MailSettings | null>(null)
  const [localMailbox, setLocalMailbox] = useState<LocalMailbox>(loadLocalMailbox)
  const [folder, setFolder] = useState<MailFolder>('inbox')
  const [openId, setOpenId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [writing, setWriting] = useState(false)
  const [replyText, setReplyText] = useState('')
  const [replyBusy, setReplyBusy] = useState<'send' | 'ask' | null>(null)
  const [composing, setComposing] = useState(false)
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null)
  const [to, setTo] = useState(character.name)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')

  const saveLocalMailbox = (next: LocalMailbox) => {
    try {
      persistLocalMailbox(next)
      setLocalMailbox(next)
    } catch (e) {
      setError(e instanceof Error ? `保存本地邮箱失败：${e.message}` : '保存本地邮箱失败')
    }
  }

  const applyBox = useCallback((box: { mails: MailItem[]; nextAt: number | null; settings: MailSettings }) => {
    setMails(box.mails)
    setNextAt(box.nextAt)
    setSettings(box.settings)
  }, [])

  useEffect(() => {
    registerMailCharacter({
      name: character.name,
      persona: character.persona,
      style: character.style,
      avatar: character.avatar || undefined,
      accent: character.accent || undefined,
    }).catch(() => {})
  }, [character])

  useEffect(() => {
    let alive = true
    getMails()
      .then((box) => alive && applyBox(box))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : '加载失败'))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [applyBox])

  const inboxMails = useMemo(() => visibleInboxMails(mails, localMailbox), [mails, localMailbox])
  const opened = useMemo<DisplayMail | null>(() => {
    if (!openId) return null
    if (folder === 'inbox') {
      const mail = inboxMails.find((item) => item.id === openId)
      return mail
        ? {
            id: mail.id,
            title: mail.title,
            body: mail.body,
            createdAt: mail.createdAt,
            read: mail.read,
            sender: character.name,
            recipient: '我',
            replies: mail.replies,
            source: 'inbox',
          }
        : null
    }
    if (folder === 'sent') {
      const mail = localMailbox.sent.find((item) => item.id === openId)
      return mail
        ? {
            id: mail.id,
            title: mail.subject || '(无主题)',
            body: mail.body,
            createdAt: mail.createdAt,
            read: true,
            sender: '我',
            recipient: mail.to,
            source: 'sent',
          }
        : null
    }
    if (folder === 'trash') {
      const mail = localMailbox.trash.find((item) => item.id === openId)
      return mail
        ? {
            id: mail.id,
            title: mail.title || '(无主题)',
            body: mail.body,
            createdAt: mail.createdAt,
            read: mail.read,
            sender: mail.origin === 'sent' ? '我' : character.name,
            recipient: mail.origin === 'sent' ? mail.to || character.name : '我',
            replies: mail.replies,
            source: 'trash',
          }
        : null
    }
    return null
  }, [character.name, folder, inboxMails, localMailbox.sent, localMailbox.trash, openId])

  const folderCount = (id: MailFolder) => {
    if (id === 'inbox') return inboxMails.length
    return localMailbox[id].length
  }

  const changeFolder = (nextFolder: MailFolder) => {
    setFolder(nextFolder)
    setOpenId(null)
    setError('')
  }

  const openMail = (mail: MailItem) => {
    setOpenId(mail.id)
    if (!mail.read) {
      markMailsRead([mail.id])
        .then((result) => {
          setMails(result.mails)
          // 首页小组件立刻掉未读数，不用等下一次轮询
          notifyMailChanged()
        })
        .catch(() => {})
    }
  }

  const startCompose = (draft?: MailDraft) => {
    setEditingDraftId(draft?.id ?? null)
    setTo(draft?.to ?? character.name)
    setSubject(draft?.subject ?? '')
    setBody(draft?.body ?? '')
    setComposing(true)
    setOpenId(null)
    setError('')
  }

  const closeCompose = () => {
    setComposing(false)
    setEditingDraftId(null)
    setError('')
  }

  const saveDraft = () => {
    const draft: MailDraft = {
      id: editingDraftId ?? createId(),
      to: to.trim() || character.name,
      subject: subject.trim(),
      body,
      updatedAt: Date.now(),
    }
    saveLocalMailbox({
      ...localMailbox,
      drafts: [draft, ...localMailbox.drafts.filter((item) => item.id !== draft.id)],
    })
    setFolder('drafts')
    closeCompose()
  }

  const sendComposedMail = () => {
    if (!subject.trim() && !body.trim()) {
      setError('请填写邮件主题或正文')
      return
    }
    const sentMail: SentMail = {
      id: createId(),
      to: to.trim() || character.name,
      subject: subject.trim(),
      body: body.trim(),
      createdAt: Date.now(),
    }
    saveLocalMailbox({
      ...localMailbox,
      drafts: localMailbox.drafts.filter((item) => item.id !== editingDraftId),
      sent: [sentMail, ...localMailbox.sent],
    })
    setFolder('sent')
    closeCompose()
  }

  const moveToTrash = (mail: DisplayMail) => {
    const item: TrashedMail = {
      id: mail.id,
      origin: mail.source === 'trash' ? 'inbox' : mail.source,
      title: mail.title,
      body: mail.body,
      createdAt: mail.createdAt,
      read: mail.read,
      to: mail.recipient,
      replies: mail.replies,
    }
    saveLocalMailbox({
      ...localMailbox,
      drafts: mail.source === 'drafts' ? localMailbox.drafts.filter((entry) => entry.id !== mail.id) : localMailbox.drafts,
      sent: mail.source === 'sent' ? localMailbox.sent.filter((entry) => entry.id !== mail.id) : localMailbox.sent,
      trash: [item, ...localMailbox.trash.filter((entry) => entry.id !== item.id)],
    })
    setOpenId(null)
    setFolder('trash')
  }

  const restoreFromTrash = (mail: TrashedMail) => {
    const restored = localMailbox.trash.filter((item) => item.id !== mail.id)
    if (mail.origin === 'sent') {
      saveLocalMailbox({
        ...localMailbox,
        trash: restored,
        sent: [{ id: mail.id, to: mail.to || character.name, subject: mail.title, body: mail.body, createdAt: mail.createdAt }, ...localMailbox.sent],
      })
    } else if (mail.origin === 'drafts') {
      saveLocalMailbox({
        ...localMailbox,
        trash: restored,
        drafts: [{ id: mail.id, to: mail.to || character.name, subject: mail.title, body: mail.body, updatedAt: mail.createdAt }, ...localMailbox.drafts],
      })
    } else {
      saveLocalMailbox({ ...localMailbox, trash: restored })
    }
    setOpenId(null)
    setFolder(mail.origin === 'inbox' ? 'inbox' : mail.origin)
  }

  const permanentlyDelete = (id: string) => {
    const item = localMailbox.trash.find((entry) => entry.id === id)
    saveLocalMailbox({
      ...localMailbox,
      trash: localMailbox.trash.filter((entry) => entry.id !== id),
    })
    // 收件箱的信服务端还有一份，不删掉的话下次轮询又会回到收件箱
    if (item?.origin === 'inbox') {
      deleteMail(id).catch(() => {})
    }
    setOpenId(null)
  }

  const deleteEditingDraft = () => {
    if (!editingDraftId) return
    const draft = localMailbox.drafts.find((item) => item.id === editingDraftId)
    if (!draft) return
    const trashed: TrashedMail = {
      id: draft.id,
      origin: 'drafts',
      title: draft.subject,
      body: draft.body,
      createdAt: draft.updatedAt,
      read: true,
      to: draft.to,
    }
    saveLocalMailbox({
      ...localMailbox,
      drafts: localMailbox.drafts.filter((item) => item.id !== draft.id),
      trash: [trashed, ...localMailbox.trash.filter((item) => item.id !== draft.id)],
    })
    closeCompose()
    setFolder('trash')
  }

  const sendReply = () => {
    const text = replyText.trim()
    if (!opened || opened.source !== 'inbox' || !text || replyBusy) return
    setReplyBusy('send')
    setError('')
    replyMail(opened.id, text)
      .then((result) => setMails((previous) => previous.map((mail) => mail.id === result.mail.id ? result.mail : mail)))
      .then(() => setReplyText(''))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : '发送失败'))
      .finally(() => setReplyBusy(null))
  }

  const askReply = () => {
    if (!opened || opened.source !== 'inbox' || replyBusy) return
    setReplyBusy('ask')
    setError('')
    generateMailReply(opened.id)
      .then((result) => setMails((previous) => previous.map((mail) => mail.id === result.mail.id ? result.mail : mail)))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : '他还没回'))
      .finally(() => setReplyBusy(null))
  }

  const writeNow = () => {
    setWriting(true)
    setError('')
    generateMailNow()
      .then((box) => applyBox(box))
      .catch((e: unknown) =>
        setError(e instanceof ApiError ? `写不出来：${e.message}` : '写不出来：网络错误'),
      )
      .finally(() => setWriting(false))
  }

  const unreadCount = inboxMails.filter((mail) => !mail.read).length
  const folderLabel = FOLDERS.find((item) => item.id === folder)?.label ?? '收件箱'
  const listItems: DisplayMail[] = folder === 'inbox'
    ? inboxMails.map((mail) => ({
        id: mail.id,
        title: mail.title,
        body: mail.body,
        createdAt: mail.createdAt,
        read: mail.read,
        sender: character.name,
        recipient: '我',
        replies: mail.replies,
        source: 'inbox',
      }))
    : folder === 'drafts'
    ? localMailbox.drafts.map((mail) => ({
        id: mail.id,
        title: mail.subject || '(无主题)',
        body: mail.body,
        createdAt: mail.updatedAt,
        read: true,
        sender: '草稿',
        recipient: mail.to,
        source: 'drafts',
      }))
    : folder === 'sent'
    ? localMailbox.sent.map((mail) => ({
        id: mail.id,
        title: mail.subject || '(无主题)',
        body: mail.body,
        createdAt: mail.createdAt,
        read: true,
        sender: '我',
        recipient: mail.to,
        source: 'sent',
      }))
    : localMailbox.trash.map((mail) => ({
        id: mail.id,
        title: mail.title || '(无主题)',
        body: mail.body,
        createdAt: mail.createdAt,
        read: mail.read,
        sender: mail.origin === 'sent' ? '我' : character.name,
        recipient: mail.origin === 'sent' ? mail.to || character.name : '我',
        replies: mail.replies,
        source: 'trash',
      }))

  if (loading) {
    return (
      <div className="app-body mail-app">
        <div className="app-toolbar">
          <AppBackButton onBack={onBack} />
          <span className="app-toolbar-title">邮箱</span>
          <span />
        </div>
        <div className="mail-empty">
          <span className="mail-empty-icon" aria-hidden>✉</span>
          正在打开信箱…
        </div>
      </div>
    )
  }

  if (composing) {
    return (
      <div className="app-body mail-app">
        <div className="app-toolbar">
          <AppBackButton onBack={closeCompose} ariaLabel="取消写信" />
          <span className="app-toolbar-title">新邮件</span>
          <button className="app-toolbar-btn mail-send-btn" onClick={sendComposedMail}>发送</button>
        </div>
        <div className="mail-compose">
          <label className="mail-compose-row">
            <span>收件人</span>
            <input value={to} onChange={(event) => setTo(event.target.value)} placeholder="收件人" />
          </label>
          <label className="mail-compose-row">
            <span>主题</span>
            <input value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="添加主题" />
          </label>
          <textarea
            className="mail-compose-body"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder="撰写邮件…"
          />
          {error && <div className="config-status-err">{error}</div>}
          <div className="mail-compose-footer">
            <span>邮件仅保存在本机，此处暂未接入实际投递。</span>
            <div className="mail-compose-actions">
              {editingDraftId && <button className="app-toolbar-btn danger" onClick={deleteEditingDraft}>删除草稿</button>}
              <button className="app-toolbar-btn" onClick={saveDraft}>存为草稿</button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (opened) {
    const trashedMail = folder === 'trash' ? localMailbox.trash.find((mail) => mail.id === opened.id) : null
    const draftMail = folder === 'drafts' ? localMailbox.drafts.find((mail) => mail.id === opened.id) : null
    return (
      <div className="app-body mail-app">
        <div className="app-toolbar">
          <AppBackButton onBack={() => setOpenId(null)} ariaLabel={`返回${folderLabel}`} />
          <span className="app-toolbar-title">邮件</span>
          {folder === 'trash' ? (
            <button className="app-toolbar-btn danger" onClick={() => permanentlyDelete(opened.id)}>永久删除</button>
          ) : (
            <button className="app-toolbar-btn danger" onClick={() => moveToTrash(opened)}>删除</button>
          )}
        </div>
        <div className="mail-detail">
          <div className="mail-detail-title">{opened.title}</div>
          <div className="mail-sender">
            <div className="mail-sender-info">
              <div className="mail-sender-line">
                <span className="mail-sender-name">{opened.sender}</span>
                <span className="mail-sender-address">发给 {opened.recipient}</span>
              </div>
              <div className="mail-detail-meta">{formatMailDate(opened.createdAt)}</div>
            </div>
          </div>
          <div className="mail-detail-body">{opened.body || <span className="mail-placeholder">(无正文)</span>}</div>
          {(opened.replies?.length ?? 0) > 0 && (
            <div className="mail-thread">
              {opened.replies!.map((reply, index) => (
                <div key={index} className={`mail-reply ${reply.author === 'user' ? 'mine' : 'theirs'}`}>
                  <div className="mail-reply-head">
                    <div className="mail-reply-meta">
                      <strong>{reply.author === 'user' ? '我' : character.name}</strong>
                      <span>{formatMailDate(reply.createdAt)}</span>
                    </div>
                  </div>
                  <div className="mail-reply-text">{reply.text}</div>
                </div>
              ))}
            </div>
          )}
          {folder === 'trash' && trashedMail && (
            <div className="mail-reply-actions">
              <button className="app-toolbar-btn" onClick={() => restoreFromTrash(trashedMail)}>移回原文件夹</button>
            </div>
          )}
          {folder === 'drafts' && draftMail && (
            <div className="mail-reply-actions">
              <button className="app-toolbar-btn" onClick={() => startCompose(draftMail)}>继续编辑</button>
            </div>
          )}
          {folder === 'inbox' && (
            <div className="mail-reply-box">
              <div className="mail-reply-caption">回复邮件</div>
              <textarea
                className="mail-reply-input"
                rows={3}
                placeholder="回他几句…"
                value={replyText}
                onChange={(event) => setReplyText(event.target.value)}
              />
              <div className="mail-reply-actions">
                <button className="app-toolbar-btn" onClick={sendReply} disabled={!replyText.trim() || replyBusy !== null}>
                  {replyBusy === 'send' ? '寄出中…' : '寄出回信'}
                </button>
                <button className="app-toolbar-btn" onClick={askReply} disabled={replyBusy !== null}>
                  {replyBusy === 'ask' ? '等他想…' : '让他回信'}
                </button>
              </div>
              {error && <div className="config-status-err">{error}</div>}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="app-body mail-app">
      <div className="app-toolbar">
        <AppBackButton onBack={onBack} />
        <span className="app-toolbar-title">邮箱</span>
        <button className="mail-compose-icon" onClick={() => startCompose()} aria-label="写邮件" title="写邮件">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
            <path d="M4 5h16v14H4zM4 7l8 6 8-6" />
            <path d="M18 2v6M15 5h6" />
          </svg>
        </button>
      </div>
      {error && <div className="config-status-err">{error}</div>}
      <nav className="mail-folders" aria-label="邮箱文件夹">
        {FOLDERS.map((item) => (
          <button
            key={item.id}
            className={`mail-folder${folder === item.id ? ' active' : ''}`}
            onClick={() => changeFolder(item.id)}
            aria-pressed={folder === item.id}
          >
            <span>{item.label}</span>
            <span className="mail-folder-count">{folderCount(item.id)}</span>
          </button>
        ))}
      </nav>
      {folder === 'inbox' && (
        <>
          {settings && !settings.enabled && <div className="mail-hint">他暂停写信了，可以在设置里重新打开。</div>}
          {nextAt !== null && settings?.enabled && <div className="mail-hint">{nextLabel(nextAt)}</div>}
          <div className="mail-inbox-toolbar">
            <span>{inboxMails.length} 封邮件{unreadCount ? ` · ${unreadCount} 封未读` : ''}</span>
            <button className="app-toolbar-btn" onClick={writeNow} disabled={writing}>
              {writing ? '写信中…' : '催一封'}
            </button>
          </div>
        </>
      )}
      {folder !== 'inbox' && <div className="mail-inbox-toolbar">{folderLabel}</div>}
      <div className="note-list mail-list-app">
        {listItems.length === 0 ? (
          <div className="mail-empty">
            <span className="mail-empty-icon" aria-hidden>{folder === 'drafts' ? '✎' : folder === 'sent' ? '↗' : folder === 'trash' ? '⌫' : '✉'}</span>
            <strong>{folder === 'inbox' ? '收件箱是空的' : `${folderLabel}为空`}</strong>
            <span>
              {folder === 'inbox'
                ? <>他隔一段时间会悄悄写一封给你，<br />也可以点右上角写邮件。</>
                : folder === 'drafts'
                ? '未发送的邮件会保存在这里。'
                : folder === 'sent'
                ? '发送的邮件会显示在这里。'
                : '删除的邮件会暂存在这里。'}
            </span>
          </div>
        ) : listItems.map((mail) => (
          <button
            key={mail.id}
            className={`mail-card${mail.read ? '' : ' unread'}${mail.source === 'drafts' ? ' draft' : ''}`}
            onClick={() => {
              if (mail.source === 'drafts') {
                const draft = localMailbox.drafts.find((item) => item.id === mail.id)
                if (draft) startCompose(draft)
              } else {
                setOpenId(mail.id)
                if (mail.source === 'inbox') {
                  const original = inboxMails.find((item) => item.id === mail.id)
                  if (original) openMail(original)
                }
              }
            }}
          >
            <span className="mail-card-avatar" aria-hidden>
              {(mail.source === 'inbox' ? mail.sender : mail.source === 'drafts' ? '草稿' : mail.sender)
                .trim()
                .charAt(0)
                .toUpperCase() || '·'}
            </span>
            <div className="mail-card-content">
              <div className="mail-card-top">
                <span className="mail-card-sender">{mail.source === 'inbox' ? mail.sender : mail.source === 'drafts' ? '草稿' : mail.sender}</span>
                <span className="mail-card-time">{formatMailDate(mail.createdAt)}</span>
              </div>
              <div className="mail-card-title">{mail.title}</div>
              <div className="mail-card-preview">{mail.body.split('\n')[0] || '(无正文)'}</div>
            </div>
            {!mail.read && <span className="mail-card-dot" aria-hidden />}
          </button>
        ))}
      </div>
    </div>
  )
}
