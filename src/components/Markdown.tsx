import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { ComponentPropsWithoutRef } from 'react'
import { useLocation } from 'react-router-dom'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import ImageLightbox from './ImageLightbox'
import type { ImageLightboxImage } from './ImageLightbox'
import { decodeImageTitle } from '../image-alignment'
import { remarkTextAlignment } from '../text-alignment'
import { remarkTableOfContents } from '../table-of-contents'
import { postMediaPath } from '../post-media'

const LinkedImageContext = createContext(false)
const ZoomImageContext = createContext<
  ((image: ImageLightboxImage, trigger: HTMLElement) => void) | null
>(null)

type ZoomImage = ImageLightboxImage & { returnFocus: HTMLElement; content: string }

function MarkdownImage({
  node: _node,
  ...props
}: ComponentPropsWithoutRef<'img'> & {
  node?: unknown
}) {
  const linked = useContext(LinkedImageContext)
  const onZoom = useContext(ZoomImageContext)
  const { title, alignment } = decodeImageTitle(props.title)
  const imageProps = { ...props, title: title || undefined, 'data-align': alignment }
  if (linked || !props.src || !onZoom)
    return <img {...imageProps} decoding="async" loading="lazy" />

  const image = { src: props.src, alt: props.alt || '' }
  return (
    <img
      {...imageProps}
      className={`${props.className || ''} zoomable-image`.trim()}
      decoding="async"
      loading="lazy"
      role="button"
      tabIndex={0}
      aria-label={image.alt ? `放大图片：${image.alt}` : '放大图片'}
      onClick={(event) => onZoom(image, event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onZoom(image, event.currentTarget)
        }
      }}
    />
  )
}

function MarkdownLink({
  node: _node,
  children,
  ...props
}: ComponentPropsWithoutRef<'a'> & { node?: unknown }) {
  if (props.href?.startsWith('#')) {
    return (
      <a
        {...props}
        onClick={(event) => {
          props.onClick?.(event)
          if (
            event.defaultPrevented ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return
          let id: string
          try {
            id = decodeURIComponent(props.href!.slice(1))
          } catch {
            return
          }
          const target = document.getElementById(id)
          // Native fragment navigation updates history and scrolls. Move keyboard
          // focus as well, without causing an extra scroll or opening a new tab.
          if (target instanceof HTMLElement && target.matches('h1, h2, h3, h4, h5, h6'))
            target.focus({ preventScroll: true })
        }}
      >
        <LinkedImageContext.Provider value>{children}</LinkedImageContext.Provider>
      </a>
    )
  }
  return (
    <a {...props} target="_blank" rel="noopener noreferrer">
      <LinkedImageContext.Provider value>{children}</LinkedImageContext.Provider>
    </a>
  )
}

// Stable component identities keep the focused image mounted while its viewer opens.
const markdownComponents: Components = { a: MarkdownLink, img: MarkdownImage }

export default function MarkdownRenderer({
  content,
  publicOrigin,
}: {
  content: string
  publicOrigin?: string
}) {
  const { pathname, hash } = useLocation()
  const [viewer, setViewer] = useState<ZoomImage | null>(null)
  const currentViewer = viewer?.content === content ? viewer : null
  useEffect(() => setViewer(null), [content])
  useEffect(() => {
    if (!hash.startsWith('#heading-')) return
    let id: string
    try {
      id = decodeURIComponent(hash.slice(1))
    } catch {
      return
    }
    const target = document.getElementById(id)
    // The article's lazy renderer may mount after the browser first processes a
    // deep link. Restore it once per URL change, never on live preview edits.
    if (target instanceof HTMLElement && target.closest('.reading-prose')) {
      target.scrollIntoView({ block: 'start', behavior: 'instant' })
      target.focus({ preventScroll: true })
    }
  }, [pathname, hash])
  const openImage = useCallback(
    (image: ImageLightboxImage, returnFocus: HTMLElement) =>
      setViewer({ ...image, returnFocus, content }),
    [content],
  )

  return (
    <>
      <ZoomImageContext.Provider value={openImage}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkTextAlignment, remarkTableOfContents]}
          components={markdownComponents}
          urlTransform={(url) =>
            defaultUrlTransform(publicOrigin ? postMediaPath(url, publicOrigin) : url)
          }
        >
          {content}
        </ReactMarkdown>
      </ZoomImageContext.Provider>
      <ImageLightbox
        image={currentViewer}
        returnFocus={currentViewer?.returnFocus}
        onClose={() => setViewer(null)}
      />
    </>
  )
}
