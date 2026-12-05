import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Expand, Shrink, X } from 'lucide-react'
import type { ImageAlignment } from '../image-alignment'
import ImageAlignmentControls from './ImageAlignmentControls'
import './image-lightbox.css'

export type ImageLightboxImage = { src: string; alt: string }

type ImageLightboxProps = {
  image: ImageLightboxImage | null
  onClose: () => void
  returnFocus?: HTMLElement | null
  alignment?: {
    value: ImageAlignment
    onChange: (alignment: ImageAlignment) => void
  }
}

export default function ImageLightbox({
  image,
  onClose,
  returnFocus,
  alignment,
}: ImageLightboxProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const [zoomed, setZoomed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!image || !dialog) return

    setZoomed(false)
    setLoaded(false)
    setFailed(false)
    const previousFocus =
      returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    const scrollPosition = { left: window.scrollX, top: window.scrollY }
    const body = document.body
    const previousOverflow = [
      body.style.getPropertyValue('overflow'),
      body.style.getPropertyPriority('overflow'),
    ]
    const previousPadding = [
      body.style.getPropertyValue('padding-right'),
      body.style.getPropertyPriority('padding-right'),
    ]
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth
    const padding = Number.parseFloat(window.getComputedStyle(body).paddingRight) || 0
    body.style.setProperty('overflow', 'hidden')
    if (scrollbarWidth > 0) body.style.setProperty('padding-right', `${padding + scrollbarWidth}px`)

    dialog.showModal()
    closeRef.current?.focus({ preventScroll: true })

    return () => {
      dialog.close()
      if (previousOverflow[0])
        body.style.setProperty('overflow', previousOverflow[0], previousOverflow[1])
      else body.style.removeProperty('overflow')
      if (previousPadding[0])
        body.style.setProperty('padding-right', previousPadding[0], previousPadding[1])
      else body.style.removeProperty('padding-right')
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
      window.scrollTo({ ...scrollPosition, behavior: 'instant' })
    }
  }, [image?.src, image?.alt, returnFocus])

  useLayoutEffect(() => {
    viewportRef.current?.scrollTo({ left: 0, top: 0, behavior: 'instant' })
  }, [zoomed])

  if (!image) return null

  const toggleZoom = () => {
    if (loaded && !failed) setZoomed((value) => !value)
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      className={`image-lightbox${zoomed ? ' is-zoomed' : ''}${alignment ? ' has-alignment' : ''}`}
      aria-label="查看图片"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <header className="image-lightbox__toolbar">
        <p className="image-lightbox__caption">{image.alt || '图片预览'}</p>
        <div className="image-lightbox__tools">
          {alignment && (
            <ImageAlignmentControls value={alignment.value} onChange={alignment.onChange} />
          )}
          <div className="image-lightbox__actions">
            <button
              type="button"
              className="image-lightbox__zoom"
              aria-label={zoomed ? '适应窗口' : '放大至原始尺寸'}
              aria-pressed={zoomed}
              disabled={!loaded || failed}
              onClick={toggleZoom}
            >
              {zoomed ? (
                <Shrink size={17} aria-hidden="true" />
              ) : (
                <Expand size={17} aria-hidden="true" />
              )}
              <span>{zoomed ? '适应窗口' : '原始尺寸'}</span>
            </button>
            <span className="image-lightbox__divider" aria-hidden="true" />
            <button
              ref={closeRef}
              type="button"
              className="image-lightbox__close"
              aria-label="关闭图片"
              onClick={onClose}
            >
              <X size={21} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>
      <div
        ref={viewportRef}
        className="image-lightbox__viewport"
        tabIndex={zoomed ? 0 : -1}
        role={zoomed ? 'region' : undefined}
        aria-label={zoomed ? '原始尺寸图片，可滚动查看' : undefined}
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose()
        }}
      >
        {!loaded && !failed && (
          <p className="image-lightbox__status" role="status">
            正在加载图片…
          </p>
        )}
        {failed && (
          <p className="image-lightbox__status" role="status">
            图片未能加载，请关闭后重试。
          </p>
        )}
        <img
          key={`${image.src}:${image.alt}`}
          className={`image-lightbox__image${loaded ? ' is-loaded' : ''}`}
          src={image.src}
          alt={image.alt}
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          onClick={toggleZoom}
        />
      </div>
    </dialog>,
    document.body,
  )
}
