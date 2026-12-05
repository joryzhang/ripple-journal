import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export type ImageAnchor = { from: number; to: number }
export const imageAnchorKey = new PluginKey<ImageAnchor | null>('inline-image-upload')

// A transient bookmark follows document edits without saving upload placeholders in Markdown.
export const ImageUploadBookmark = Extension.create({
  name: 'imageUploadBookmark',
  addProseMirrorPlugins() {
    return [
      new Plugin<ImageAnchor | null>({
        key: imageAnchorKey,
        state: {
          init: () => null,
          apply(transaction, anchor) {
            const meta = transaction.getMeta(imageAnchorKey)
            if (meta !== undefined) return meta as ImageAnchor | null
            if (!anchor || !transaction.docChanged) return anchor
            let { from, to } = anchor
            for (const map of transaction.mapping.maps) {
              let touched = false
              map.forEach((start, end) => {
                if (from === to ? start < from && end > from : start < to && end > from)
                  touched = true
              })
              if (touched) return null
              const collapsed = from === to
              from = map.map(from, collapsed ? -1 : 1)
              to = map.map(to, -1)
            }
            return { from, to }
          },
        },
        props: {
          decorations(state) {
            const anchor = imageAnchorKey.getState(state)
            if (!anchor) return null
            return DecorationSet.create(state.doc, [
              Decoration.widget(
                anchor.from,
                () => {
                  const placeholder = document.createElement('span')
                  placeholder.className = 'image-upload-placeholder'
                  placeholder.textContent = '图片正在上传…'
                  placeholder.contentEditable = 'false'
                  return placeholder
                },
                { side: -1 },
              ),
            ])
          },
        },
      }),
    ]
  },
})

export function mapSourceImageAnchor(
  anchor: ImageAnchor,
  previous: string,
  next: string,
): ImageAnchor | null {
  let start = 0
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++
  let end = previous.length,
    nextEnd = next.length
  while (end > start && nextEnd > start && previous[end - 1] === next[nextEnd - 1]) {
    end--
    nextEnd--
  }
  if (start === end && start === nextEnd) return anchor
  const { from, to } = anchor
  if (from === to ? start < from && end > from : start < to && end > from) return null
  const delta = nextEnd - end
  const map = (position: number, right: boolean) =>
    position < start || (position === start && !right)
      ? position
      : position >= end
        ? position + delta
        : nextEnd
  return { from: map(from, from !== to), to: map(to, false) }
}

export function transferredImageFiles(data: DataTransfer | null): File[] {
  if (!data) return []
  // HTML clipboard images without binary data keep their normal Tiptap paste behavior.
  const files = Array.from(data.files)
  return files.filter(
    (file) =>
      file.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif|avif|svg|bmp|heic)$/i.test(file.name),
  )
}

export function validateImageFiles(files: File[]) {
  if (files.length > 8) throw new Error('一次最多插入 8 张图片，请分批上传。')
  for (const file of files) {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'].includes(file.type))
      throw new Error('支持 PNG、JPEG、WebP、GIF 和 AVIF 图片；暂不支持 SVG 等格式。')
    if (!file.size || file.size > 15 * 1024 * 1024)
      throw new Error('请选择大于 0 且不超过 15 MB 的图片。')
  }
}

export async function uploadInlineImage(file: File, signal: AbortSignal): Promise<string> {
  const response = await fetch('/api/images', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': file.type },
    body: file,
    signal,
  })
  const result = await response.json().catch(() => null)
  if (!response.ok) {
    if (response.status === 401)
      throw new Error('登录已过期，请重新登录后再上传图片。正文仍已保留。')
    throw new Error(result?.error?.message || '图片上传失败，请检查网络后重试。')
  }
  if (typeof result?.url !== 'string' || !/^\/media\/[a-f0-9]{48}\.webp$/.test(result.url))
    throw new Error('图片地址无效，请重新上传。')
  return result.url
}

export function imageDescription(file: File) {
  return (
    file.name
      .replace(/\.[^.]+$/, '')
      .replace(/[\[\]\\\r\n]/g, ' ')
      .slice(0, 120) || '图片'
  )
}

// Textarea caret APIs do not expose a drop position. Measure its text with the same
// wrapping and font, then find the character under the pointer in logarithmic time.
export function sourceDropPosition(textarea: HTMLTextAreaElement, x: number, y: number) {
  const mirror = document.createElement('div')
  const style = getComputedStyle(textarea)
  for (const property of [
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'font-variant',
    'letter-spacing',
    'line-height',
    'text-align',
    'tab-size',
    'padding-top',
    'padding-bottom',
    'padding-left',
    'padding-right',
    'text-indent',
    'word-break',
    'overflow-wrap',
  ])
    mirror.style.setProperty(property, style.getPropertyValue(property))
  const bounds = textarea.getBoundingClientRect()
  Object.assign(mirror.style, {
    position: 'fixed',
    pointerEvents: 'none',
    opacity: '0',
    margin: '0',
    border: '0',
    boxSizing: 'border-box',
    whiteSpace: 'pre-wrap',
    width: `${textarea.clientWidth}px`,
    left: `${bounds.left + textarea.clientLeft - textarea.scrollLeft}px`,
    top: `${bounds.top + textarea.clientTop - textarea.scrollTop}px`,
  })
  const text = document.createTextNode(textarea.value + '\u200b')
  mirror.append(text)
  document.body.append(mirror)
  const range = document.createRange()
  try {
    let low = 0,
      high = textarea.value.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      range.setStart(text, middle)
      range.setEnd(text, middle + 1)
      const rect = range.getBoundingClientRect()
      if (y >= rect.bottom || (y >= rect.top && x > rect.left + rect.width / 2)) low = middle + 1
      else high = middle
    }
    return low
  } finally {
    mirror.remove()
  }
}
