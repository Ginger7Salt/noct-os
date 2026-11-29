import type { CharAction } from '../lib/actions'
import { traceOf } from '../lib/actions'

interface Props {
  actions: CharAction[]
}

/**
 * photo 占位卡。真生图还没接（要额外的生图 API、风格约束、安全审核），
 * 但 DSL 已经留好了位置：这里渲染一张「洗出来之前」的占位相纸，
 * 以后接上生图只需把 caption 换成真 <img>，动作协议一个字都不用改。
 */
function PhotoCard({ action }: { action: CharAction }) {
  const caption = action.payload.kind === 'photo' ? action.payload.caption : ''
  return (
    <div className="photo-card">
      <div className="photo-frame" aria-hidden>
        <span className="photo-icon">📷</span>
        <span className="photo-note">照片还在路上</span>
      </div>
      {caption && <div className="photo-caption">{caption}</div>}
    </div>
  )
}

/**
 * 动作留痕。
 *
 * 留痕分两种虚实：真的改到了这台手机（或他记忆）里的，字亮一点；
 * 没落地的（photo 这类占位、或者落败了）保持原来的灰字。
 * 「他说他记了」和「他真的记了」得看得出来 —— 前者是角色扮演，后者是承诺。
 */
export function ActionCard({ actions }: Props) {
  if (!actions.length) return null
  const photos = actions.filter((a) => a.kind === 'photo')
  const traces = actions.filter((a) => a.kind !== 'photo')
  return (
    <>
      {photos.map((a) => (
        <PhotoCard key={a.id} action={a} />
      ))}
      {traces.length > 0 && (
        <div className="action-trace">
          {traces.map((a) => (
            <span key={a.id} className={a.applied ? 'trace-line trace-landed' : 'trace-line'}>
              {traceOf(a)}
            </span>
          ))}
        </div>
      )}
    </>
  )
}
