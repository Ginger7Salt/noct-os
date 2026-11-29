import type { Character } from '../lib/types'

interface Props {
  character: Character
  affection: { score: number; mood: string }
  onBack: () => void
}

export function ChatHeader({ character, affection, onBack }: Props) {
  return (
    <div className="chat-peer">
      <button className="peer-back" onClick={onBack} aria-label="返回桌面">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M14.5 5.5 8 12l6.5 6.5" />
        </svg>
      </button>
      <div className="peer-avatar">
        {character.avatar ? (
          <img src={character.avatar} alt="" />
        ) : (
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M20.4 14.9A8.6 8.6 0 0 1 9.1 3.6a8.6 8.6 0 1 0 11.3 11.3Z" />
          </svg>
        )}
      </div>
      <div className="peer-info">
        <div className="peer-name">{character.name}</div>
        <div className="peer-status">
          <span className="peer-dot" />
          在线 · {affection.mood}
        </div>
      </div>
      <button className="peer-action" aria-label="更多">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="5" cy="12" r="1.7" />
          <circle cx="12" cy="12" r="1.7" />
          <circle cx="19" cy="12" r="1.7" />
        </svg>
      </button>
    </div>
  )
}
