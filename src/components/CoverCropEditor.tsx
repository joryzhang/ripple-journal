import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { Check, Crop, Minus, Move, Plus, RotateCcw } from 'lucide-react'
import {
  COVER_ASPECT_RATIO,
  DEFAULT_COVER_CROP,
  calculateCoverCrop,
  normalizeCoverCrop,
} from '../cover-crop'
import type { CoverCrop } from '../cover-crop'
import './cover-crop-editor.css'

type CoverCropEditorProps = {
  source: string
  initialCrop?: CoverCrop
  busy?: boolean
  error?: string
  onCancel: () => void
  onApply: (crop: CoverCrop) => void
}

type ImageSize = { width: number; height: number }
type DragOrigin = {
  pointerId: number
  clientX: number
  clientY: number
  crop: CoverCrop
  overflowX: number
  overflowY: number
}

export default function CoverCropEditor(props: CoverCropEditorProps) {
  return <CoverCropCanvas key={props.source} {...props} />
}

function CoverCropCanvas({
  source,
  initialCrop = DEFAULT_COVER_CROP,
  busy = false,
  error,
  onCancel,
  onApply,
}: CoverCropEditorProps) {
  const [crop, setCrop] = useState(() => normalizeCoverCrop(initialCrop))
  const [imageSize, setImageSize] = useState<ImageSize | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragOrigin = useRef<DragOrigin | null>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const instructionId = useId()
  const zoomId = useId()
  const ready = imageSize !== null && !loadError
  const disabled = !ready || busy
  const rect = imageSize ? calculateCoverCrop(imageSize.width, imageSize.height, crop) : null
  useLayoutEffect(() => {
    if (ready) viewportRef.current?.focus({ preventScroll: true })
  }, [ready])

  function beginDrag(event: PointerEvent<HTMLDivElement>) {
    if (disabled || !imageSize || !rect || event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    const bounds = event.currentTarget.getBoundingClientRect()
    const scale = bounds.width / rect.width
    dragOrigin.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      crop,
      overflowX: (imageSize.width - rect.width) * scale,
      overflowY: (imageSize.height - rect.height) * scale,
    }
    setDragging(true)
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const origin = dragOrigin.current
    if (!origin || origin.pointerId !== event.pointerId || disabled) return
    setCrop(
      normalizeCoverCrop({
        ...origin.crop,
        x:
          origin.overflowX > 0
            ? origin.crop.x - (event.clientX - origin.clientX) / origin.overflowX
            : origin.crop.x,
        y:
          origin.overflowY > 0
            ? origin.crop.y - (event.clientY - origin.clientY) / origin.overflowY
            : origin.crop.y,
      }),
    )
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (dragOrigin.current?.pointerId !== event.pointerId) return
    dragOrigin.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  function moveWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      return
    }
    event.preventDefault()
    const step = event.shiftKey ? 0.1 : 0.025
    setCrop((current) =>
      normalizeCoverCrop({
        ...current,
        x: current.x + (event.key === 'ArrowLeft' ? step : event.key === 'ArrowRight' ? -step : 0),
        y: current.y + (event.key === 'ArrowUp' ? step : event.key === 'ArrowDown' ? -step : 0),
      }),
    )
  }

  function changeZoom(zoom: number) {
    if (!imageSize || disabled) return
    setCrop((current) => {
      const next = normalizeCoverCrop({ ...current, zoom })
      const before = calculateCoverCrop(imageSize.width, imageSize.height, current)
      const after = calculateCoverCrop(imageSize.width, imageSize.height, next)
      return normalizeCoverCrop({
        ...next,
        x:
          imageSize.width > after.width
            ? (before.x + before.width / 2 - after.width / 2) / (imageSize.width - after.width)
            : 0.5,
        y:
          imageSize.height > after.height
            ? (before.y + before.height / 2 - after.height / 2) / (imageSize.height - after.height)
            : 0.5,
      })
    })
  }

  return (
    <section className="cover-crop-editor" aria-label="调整封面取景" aria-busy={busy}>
      <header className="cover-crop-header">
        <div>
          <Crop size={15} aria-hidden="true" />
          <h3>封面取景</h3>
        </div>
        <span className="cover-crop-ratio">16 : 9</span>
      </header>

      <div
        ref={viewportRef}
        className={`cover-crop-viewport${dragging ? ' is-dragging' : ''}`}
        style={{ aspectRatio: COVER_ASPECT_RATIO }}
        role="group"
        aria-label="封面取景区域"
        aria-describedby={instructionId}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : 0}
        onPointerDown={beginDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={() => {
          dragOrigin.current = null
          setDragging(false)
        }}
        onKeyDown={moveWithKeyboard}
      >
        <img
          className="cover-crop-image"
          src={source}
          alt="封面取景预览"
          draggable={false}
          decoding="async"
          style={
            rect && imageSize
              ? {
                  width: `${(imageSize.width / rect.width) * 100}%`,
                  height: `${(imageSize.height / rect.height) * 100}%`,
                  left: `${(-rect.x / rect.width) * 100}%`,
                  top: `${(-rect.y / rect.height) * 100}%`,
                  visibility: ready ? 'visible' : 'hidden',
                }
              : { visibility: 'hidden' }
          }
          onLoad={(event) => {
            const image = event.currentTarget
            if (image.naturalWidth > 0 && image.naturalHeight > 0) {
              setImageSize({ width: image.naturalWidth, height: image.naturalHeight })
              setLoadError(false)
            } else {
              setLoadError(true)
            }
          }}
          onError={() => setLoadError(true)}
        />
        <div className="cover-crop-grid" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
        <span className="cover-crop-frame" aria-hidden="true" />
        {!ready && !loadError && (
          <span className="cover-crop-loading" role="status">
            正在载入图片…
          </span>
        )}
      </div>

      <p className="cover-crop-instructions" id={instructionId}>
        <Move size={13} aria-hidden="true" />
        <span>
          拖动图片，留下想展示的部分
          <span className="cover-crop-keyboard-hint">；也可用方向键微调，Shift 加快</span>
        </span>
      </p>

      <div className="cover-crop-zoom-heading">
        <label htmlFor={zoomId}>缩放</label>
        <output htmlFor={zoomId}>{Math.round(crop.zoom * 100)}%</output>
      </div>
      <div className="cover-crop-zoom">
        <button
          type="button"
          aria-label="缩小封面"
          disabled={disabled || crop.zoom <= 1}
          onClick={() => changeZoom(crop.zoom - 0.1)}
        >
          <Minus size={16} aria-hidden="true" />
        </button>
        <input
          id={zoomId}
          type="range"
          aria-label="封面缩放"
          aria-valuetext={`${Math.round(crop.zoom * 100)}%`}
          min="1"
          max="4"
          step="0.01"
          value={crop.zoom}
          disabled={disabled}
          onChange={(event) => changeZoom(Number(event.currentTarget.value))}
        />
        <button
          type="button"
          aria-label="放大封面"
          disabled={disabled || crop.zoom >= 4}
          onClick={() => changeZoom(crop.zoom + 0.1)}
        >
          <Plus size={16} aria-hidden="true" />
        </button>
      </div>

      {(loadError || error) && (
        <p className="cover-crop-error" role="alert">
          {loadError ? '图片未能载入，请取消后重新选择图片。' : error}
        </p>
      )}

      <footer className="cover-crop-footer">
        <button
          className="cover-crop-reset"
          type="button"
          disabled={disabled}
          onClick={() => setCrop({ ...DEFAULT_COVER_CROP })}
        >
          <RotateCcw size={13} aria-hidden="true" />
          <span>重置取景</span>
        </button>
        <div className="cover-crop-actions">
          <button
            className="cover-crop-cancel"
            type="button"
            aria-label="取消取景"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </button>
          <button
            className="cover-crop-apply"
            type="button"
            disabled={disabled}
            onClick={() => onApply(crop)}
          >
            <Check size={14} aria-hidden="true" />
            {busy ? '正在生成…' : '使用此取景'}
          </button>
        </div>
      </footer>
    </section>
  )
}
