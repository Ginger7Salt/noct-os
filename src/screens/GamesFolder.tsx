import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import type { GameAppId } from '../lib/types'
import { GAME_META } from '../lib/games'
import { getGames } from '../lib/api'
import type { GameSummaryItem } from '../lib/api'

export function GameGlyph({ id, size = 25 }: { id: GameAppId; size?: number }) {
  switch (id) {
    case 'gomoku':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M4 4h16v16H4z" />
          <path d="M4 9.3h16M4 14.6h16M9.3 4v16M14.6 4v16" />
          <circle cx="9.3" cy="9.3" r="1.9" fill="currentColor" stroke="none" />
          <circle cx="14.6" cy="14.6" r="1.9" fill="currentColor" stroke="none" opacity="0.45" />
        </svg>
      )
    case 'quiz':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M9.4 9a2.7 2.7 0 1 1 3.4 2.7c-.8.3-.8 1-.8 1.6" />
          <circle cx="12" cy="16.8" r="0.6" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'ludo':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M21 3 10.8 13.2" />
          <path d="M21 3c-6.5.4-11 3.4-12.8 8L21 3Z" />
          <path d="M21 3c-.4 6.5-3.4 11-8 12.8L21 3Z" />
          <path d="m8 16-3 5 5-3" />
        </svg>
      )
    case 'battleship':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M3 15h18l-2.6 4.2H5.6L3 15Z" />
          <path d="M7 15V9h9l3 6" />
          <path d="M11 9V6h3" />
          <path d="M2.5 21.2c1.6 0 1.6-1.2 3.2-1.2s1.6 1.2 3.2 1.2 1.6-1.2 3.2-1.2 1.6 1.2 3.2 1.2 1.6-1.2 3.2-1.2" />
        </svg>
      )
    case 'roleplay':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M4 5h16v11H9l-5 4V5Z" />
          <path d="M8 9h8M8 12h5" />
          <path d="m15.5 16 2 3 2-3" />
        </svg>
      )
  }
}

function scoreLine(s: GameSummaryItem | undefined): string {
  if (!s) return '还没一起玩过'
  if (s.playing) return '在对局中…'
  if (s.plays === 0) return '还没一起玩过'
  const parts = [`${s.wins}胜`]
  if (s.losses > 0) parts.push(`${s.losses}负`)
  if (s.draws > 0) parts.push(`${s.draws}和`)
  return parts.join(' ')
}

interface FolderProps {
  onOpenGame: (id: GameAppId) => void
  onClose: () => void
}

/**
 * 游戏文件夹：iOS 风格的浮层小宫格。
 * 首页格子点开它；点游戏图标则收起浮层、直接进那个独立 App。
 * 战绩从事件流汇总（GET /api/games），没打过也不显示空角标 —— 不催。
 */
export function GamesFolder({ onOpenGame, onClose }: FolderProps) {
  const [summaries, setSummaries] = useState<GameSummaryItem[]>([])

  useEffect(() => {
    let alive = true
    getGames()
      .then((r) => alive && setSummaries(r.games))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="folder-overlay" onClick={onClose} role="presentation">
      <div className="folder-panel" onClick={(e) => e.stopPropagation()}>
        <div className="folder-grid">
          {GAME_META.map((g) => {
            const s = summaries.find((x) => x.game === g.id)
            return (
              <button
                key={g.id}
                className="folder-item"
                onClick={() => onOpenGame(g.id)}
                aria-label={g.label}
                title={g.desc}
              >
                <span className="folder-item-tile" style={{ '--game-tint': g.tint } as CSSProperties}>
                  <GameGlyph id={g.id} size={30} />
                  {s?.playing && <span className="folder-item-dot" />}
                </span>
                <span className="folder-item-label">{g.label}</span>
                <span className={'folder-item-score' + (s?.playing ? ' is-playing' : '')}>{scoreLine(s)}</span>
              </button>
            )
          })}
        </div>
        <div className="folder-title">游戏</div>
      </div>
    </div>
  )
}
