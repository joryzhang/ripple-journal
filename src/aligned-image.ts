import Image from '@tiptap/extension-image'
import type { ImageOptions } from '@tiptap/extension-image'
import { mergeAttributes } from '@tiptap/core'
import type { JSONContent } from '@tiptap/core'
import { decodeImageTitle, encodeImageTitle, normalizeImageAlignment } from './image-alignment'
import { postMediaPath } from './post-media'

function plainText(nodes: JSONContent[]): string {
  return nodes.map((node) => node.text ?? (node.content ? plainText(node.content) : '')).join('')
}

function markdownImageSource(src: string): string {
  if (!/[\s<>()]/.test(src)) return src
  return `<${src.replace(/\\/g, '\\\\').replace(/</g, '%3C').replace(/>/g, '%3E').replace(/\r?\n/g, '%0A')}>`
}

export const AlignedImage = Image.extend<ImageOptions & { publicOrigin: string }>({
  addOptions() {
    return { ...this.parent!(), publicOrigin: '' }
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      alignment: {
        default: 'left',
        parseHTML: (element) => normalizeImageAlignment(element.getAttribute('data-align')),
        renderHTML: (attributes) => ({
          'data-align': normalizeImageAlignment(attributes.alignment),
        }),
      },
    }
  },

  renderHTML({ HTMLAttributes }) {
    const attributes = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)
    if (this.options.publicOrigin && typeof attributes.src === 'string')
      attributes.src = postMediaPath(attributes.src, this.options.publicOrigin)
    return ['img', attributes]
  },

  parseMarkdown(token, helpers) {
    const { title, alignment } = decodeImageTitle(token.title)
    return helpers.createNode('image', {
      src: token.href,
      alt: token.tokens ? plainText(helpers.parseInline(token.tokens)) : token.text,
      title: title || null,
      alignment,
    })
  },

  renderMarkdown(node) {
    const src = markdownImageSource(node.attrs?.src ?? '')
    const alt = String(node.attrs?.alt ?? '').replace(/[\\[\]*_`]/g, '\\$&')
    const title = encodeImageTitle(
      node.attrs?.title,
      normalizeImageAlignment(node.attrs?.alignment),
    )
    const escapedTitle = title.replace(/[\\"]/g, '\\$&')
    return title ? `![${alt}](${src} "${escapedTitle}")` : `![${alt}](${src})`
  },
})

export default AlignedImage
