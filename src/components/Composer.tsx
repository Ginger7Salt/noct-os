import { useState } from 'react'

interface Props {
  onSend: (text: string) => void
  disabled: boolean
  name: string
}

export function Composer({ onSend, disabled, name }: Props) {
  const [text, setText] = useState('')

  const submit = () => {
    const value = text.trim()
    if (!value || disabled) return
    onSend(value)
    setText('')
  }

  return (
    <div className="composer">
      <div className="composer-input-row">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
          }}
          placeholder={`想和${name}说点什么…`}
          disabled={disabled}
        />
        <span className="composer-emoji" aria-hidden="true">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
            <circle cx="12" cy="12" r="9" />
            <circle cx="9" cy="10" r=".9" fill="currentColor" stroke="none" />
            <circle cx="15" cy="10" r=".9" fill="currentColor" stroke="none" />
            <path d="M8.5 14.2a4.2 4.2 0 0 0 7 0" />
          </svg>
        </span>
      </div>

      <button className="send-btn" onClick={submit} disabled={disabled || !text.trim()} aria-label="发送">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M12 19V5M6 11l6-6 6 6" />
        </svg>
      </button>
    </div>
  )
}
