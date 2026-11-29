import { useState } from 'react'
import type { Character, Note, OsState } from '../lib/types'
import type { MemoItem } from '../lib/api'
import { formatDate } from '../lib/useClock'
import { AppBackButton } from '../components/AppBackButton'

interface Props {
  os: OsState
  onChange: (next: OsState) => void
  character: Character
  /** 后端每天生成的「今日留言」，和首页小组件展示的是同一条 */
  memo: MemoItem | null
  onBack: () => void
  /** 从首页小组件点进来时 = true，直接展示那条留言 */
  initialMemoView?: boolean
}

function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

function formatNoteDate(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === now.toDateString()) return `今天 ${time}`
  return `${formatDate(d)} ${time}`
}

export function NotesApp({ os, onChange, character, memo, initialMemoView, onBack }: Props) {
  const [editing, setEditing] = useState<Note | null>(null)
  const [viewingMemo, setViewingMemo] = useState(initialMemoView ?? false)

  const save = (note: Note) => {
    const exists = os.notes.some((n) => n.id === note.id)
    onChange({
      ...os,
      notes: exists
        ? os.notes.map((n) => (n.id === note.id ? note : n))
        : [note, ...os.notes],
    })
    setEditing(null)
  }

  const remove = (id: string) => {
    onChange({ ...os, notes: os.notes.filter((n) => n.id !== id) })
    setEditing(null)
  }

  if (editing) {
    return (
      <div className="app-body notes-app">
        <div className="app-toolbar">
          <div className="app-toolbar-leading">
            <AppBackButton onBack={onBack} />
            <button className="app-toolbar-btn" onClick={() => setEditing(null)}>
              取消
            </button>
          </div>
          <span className="app-toolbar-title">编辑</span>
          <button className="app-toolbar-btn" onClick={() => save(editing)}>
            保存
          </button>
        </div>
        <div className="note-editor">
          <input
            className="note-title-input"
            value={editing.title}
            placeholder="标题"
            onChange={(e) => setEditing({ ...editing, title: e.target.value })}
          />
          <textarea
            className="note-body-input"
            value={editing.body}
            placeholder="写点什么…"
            onChange={(e) => setEditing({ ...editing, body: e.target.value })}
          />
          <div className="note-editor-footer">
            <button className="app-toolbar-btn danger" onClick={() => remove(editing.id)}>
              删除这条
            </button>
          </div>
        </div>
      </div>
    )
  }

  // 今日留言详情：和小组件内容一致，只读
  if (viewingMemo && memo) {
    return (
      <div className="app-body notes-app">
        <div className="app-toolbar">
          <div className="app-toolbar-leading">
            <AppBackButton onBack={onBack} />
            <button className="app-toolbar-btn" onClick={() => setViewingMemo(false)}>
              返回
            </button>
          </div>
          <span className="app-toolbar-title">今日留言</span>
          <span className="app-toolbar-btn invisible" aria-hidden>
            返回
          </span>
        </div>
        <div className="note-detail">
          <div className="note-detail-title">{memo.title}</div>
          <div className="note-detail-meta">
            {character.name} · {formatNoteDate(memo.createdAt)}
          </div>
          <div className="note-detail-body">{memo.body}</div>
        </div>
      </div>
    )
  }

  return (
    <div className="app-body notes-app">
      <div className="app-toolbar">
        <AppBackButton onBack={onBack} />
        <span className="app-toolbar-title">备忘录 · {os.notes.length}</span>
        <button
          className="app-toolbar-btn"
          onClick={() =>
            setEditing({ id: uid(), title: '', body: '', createdAt: Date.now() })
          }
        >
          新建
        </button>
      </div>
      <div className="note-list">
        {memo && (
          <button className="note-card memo-card" onClick={() => setViewingMemo(true)}>
            <div className="memo-card-label">{character.name} 的今日留言</div>
            <div className="note-card-title">{memo.title}</div>
            <div className="note-card-body">{memo.body}</div>
            <div className="note-card-time">{formatNoteDate(memo.createdAt)}</div>
          </button>
        )}
        {os.notes.length === 0 && !memo && (
          <div className="note-empty">
            <div className="note-empty-icon">✎</div>
            还没有备忘录
            <br />
            点右上角「新建」写下今天想说的话
          </div>
        )}
        {os.notes.map((n) => (
          <div
            key={n.id}
            className="note-card"
            role="button"
            tabIndex={0}
            onClick={() => setEditing(n)}
            onKeyDown={(e) => e.key === 'Enter' && setEditing(n)}
          >
            <div className="note-card-head">
              <div className="note-card-title">{n.title || '无标题'}</div>
              <button
                className="note-card-del"
                aria-label="删除这条备忘"
                onClick={(e) => {
                  e.stopPropagation()
                  remove(n.id)
                }}
              >
                ×
              </button>
            </div>
            <div className="note-card-body">{n.body || '空白备忘'}</div>
            <div className="note-card-time">{formatNoteDate(n.createdAt)}</div>
          </div>
        ))}
      </div>
    </div>
  )
}
