export function AppBackButton({
  onBack,
  ariaLabel = '返回桌面',
}: {
  onBack: () => void
  ariaLabel?: string
}) {
  return (
    <button className="peer-back app-back-button" onClick={onBack} aria-label={ariaLabel}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M14.5 5.5 8 12l6.5 6.5" />
      </svg>
    </button>
  )
}
