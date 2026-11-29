import type { ReactElement } from 'react'

/** 把字符画渲染成像素矩形（横向连续格合并成一个 rect） */
export function PixelSprite({
  art,
  palette,
  cell,
  x = 0,
  y = 0,
}: {
  art: string[]
  palette: Record<string, string>
  cell: number
  x?: number
  y?: number
}) {
  const rects: ReactElement[] = []
  art.forEach((row, ry) => {
    let rx = 0
    while (rx < row.length) {
      const ch = row[rx]
      const fill = palette[ch]
      if (!fill) {
        rx += 1
        continue
      }
      let run = 1
      while (rx + run < row.length && row[rx + run] === ch) run += 1
      rects.push(
        <rect
          key={`${ry}-${rx}`}
          x={x + rx * cell}
          y={y + ry * cell}
          width={run * cell}
          height={cell}
          fill={fill}
        />,
      )
      rx += run
    }
  })
  return <g>{rects}</g>
}

/** 参考图的原始壁纸场景；裁切后的壁纸只包含无遮挡的夜空与城堡部分。 */
export function Wallpaper() {
  return <img className="wallpaper-scene" src="/a_moody_pixel_illustration_digital_matte_painti.webp" alt="" aria-hidden />
}

const CLOUD_ICON_ART = [' ### ', '#######', '#######']

const HEART_ART = [' # # ', '#####', '#####', ' ### ', '  #  ']

function makeIcon(art: string[], className: string) {
  const rows = art.length
  const cols = Math.max(...art.map((r) => r.length))
  return function Icon() {
    return (
      <svg
        className={className}
        viewBox={`0 0 ${cols} ${rows}`}
        shapeRendering="crispEdges"
        aria-hidden
      >
        <PixelSprite art={art} palette={{ '#': 'currentColor' }} cell={1} x={0} y={0} />
      </svg>
    )
  }
}

export const CloudIcon = makeIcon(CLOUD_ICON_ART, 'pixel-icon')
export const HeartPixelIcon = makeIcon(HEART_ART, 'pixel-icon')
/** 线性描边爱心，与 App 图标的线条风格一致 */
export function HeartOutlineIcon() {
  return (
    <svg
      className="pixel-icon logo-heart-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden
    >
      <path d="M12 20.5C7 17 3.5 13.9 3.5 10.3 3.5 7.9 5.4 6 7.8 6c1.7 0 3.2 1 4.2 2.6C13 7 14.5 6 16.2 6c2.4 0 4.3 1.9 4.3 4.3 0 3.6-3.5 6.7-8.5 10.2Z" />
    </svg>
  )
}
export function MailIcon() {
  return (
    <svg className="mail-icon" viewBox="0 0 24 24" aria-hidden>
      <path d="M2 5h20v14H2z" fill="currentColor" />
      <path d="m3 7 9 7 9-7" fill="none" stroke="var(--titlebar)" strokeWidth="1.5" />
    </svg>
  )
}

export function DiscIcon() {
  return (
    <svg className="pixel-icon disc-icon" viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="10" fill="#625a6d" />
      <circle cx="12" cy="12" r="7.2" fill="none" stroke="#8f8797" strokeWidth="1" />
      <circle cx="12" cy="12" r="5.1" fill="none" stroke="#81798a" strokeWidth="0.7" />
      <circle cx="12" cy="12" r="2.1" fill="#d8d0dc" />
      <circle cx="12" cy="12" r="0.7" fill="#625a6d" />
    </svg>
  )
}

/** 正在播放标题旁的音频波形图标 */
export function WaveformIcon() {
  return (
    <svg className="pixel-icon" viewBox="0 0 24 24" fill="none" aria-hidden>
      <g stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <line x1="4" y1="10" x2="4" y2="14" />
        <line x1="8" y1="7" x2="8" y2="17" />
        <line x1="12" y1="4" x2="12" y2="20" />
        <line x1="16" y1="7" x2="16" y2="17" />
        <line x1="20" y1="10" x2="20" y2="14" />
      </g>
    </svg>
  )
}

/** 播放器封面：深色唱片 + 中心音符 */
export function AlbumDiscIcon() {
  return (
    <svg className="pixel-icon disc-icon" viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="10" fill="#2c2637" />
      <circle cx="12" cy="12" r="7.4" fill="none" stroke="#4a4258" strokeWidth="0.8" />
      <circle cx="12" cy="12" r="5.4" fill="#221d2c" />
      <g fill="#e9e3f0">
        <ellipse cx="10.4" cy="15.4" rx="2.3" ry="1.7" transform="rotate(-18 10.4 15.4)" />
        <rect x="11.9" y="8.4" width="1.1" height="7.2" rx="0.55" />
        <path d="M13 8.4c1.7.4 2.7 1.6 2.9 3.3-.9-.8-1.9-1.2-2.9-1.3z" />
      </g>
    </svg>
  )
}
