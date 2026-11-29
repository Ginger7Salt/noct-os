import { useRef } from 'react'
import type { OsState, Photo } from '../lib/types'
import { AppBackButton } from '../components/AppBackButton'

interface Props {
  os: OsState
  onChange: (next: OsState) => void
  onBack: () => void
}

function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

export function PhotosApp({ os, onChange, onBack }: Props) {
  const fileRef = useRef<HTMLInputElement>(null)

  const addFiles = (files: FileList | null) => {
    if (!files?.length) return
    const readers = Array.from(files).map(
      (file) =>
        new Promise<Photo>((resolve) => {
          const reader = new FileReader()
          reader.onload = () =>
            resolve({
              id: uid(),
              src: String(reader.result),
              caption: file.name.replace(/\.[^.]+$/, ''),
              createdAt: Date.now(),
            })
          reader.readAsDataURL(file)
        }),
    )
    void Promise.all(readers).then((photos) => {
      onChange({ ...os, photos: [...photos, ...os.photos] })
    })
  }

  const remove = (id: string) => {
    onChange({ ...os, photos: os.photos.filter((p) => p.id !== id) })
  }

  return (
    <div className="app-body photos-app">
      <div className="app-toolbar">
        <AppBackButton onBack={onBack} />
        <span className="app-toolbar-title">相册 · {os.photos.length}</span>
        <button className="app-toolbar-btn" onClick={() => fileRef.current?.click()}>
          添加
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files)
            e.target.value = ''
          }}
        />
      </div>

      {os.photos.length === 0 ? (
        <div className="app-empty">
          <p>还没有照片</p>
          <p className="app-empty-sub">把他的立绘、你们的截图放进来</p>
        </div>
      ) : (
        <div className="photo-grid">
          {os.photos.map((p) => (
            <button
              key={p.id}
              className="photo-cell"
              onDoubleClick={() => remove(p.id)}
              title="双击删除"
            >
              <img src={p.src} alt={p.caption} />
              <span className="photo-caption">{p.caption}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
