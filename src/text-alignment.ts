import type { Root, RootContent } from 'mdast'
import type { VFile } from 'vfile'

export type TextAlignment = 'left' | 'center' | 'right'

export function normalizeTextAlignment(value: unknown): TextAlignment {
  return value === 'center' || value === 'right' ? value : 'left'
}

export function decodeTextAlignment(value: string) {
  const marker = /(?:^|[ \t])\{text-align=(left|center|right)\}$/.exec(value)
  return marker
    ? { text: value.slice(0, marker.index), alignment: marker[1] as TextAlignment, marked: true }
    : { text: value, alignment: 'left' as TextAlignment, marked: false }
}

export function appendTextAlignment(value: string, alignment: unknown): string {
  const normalized = normalizeTextAlignment(alignment)
  return normalized === 'left' ? value : `${value}${value ? ' ' : ''}{text-align=${normalized}}`
}

// Operate on parsed text nodes only. Code spans, fenced code, image titles and
// links cannot become CSS, and formatting before the marker stays untouched.
export function remarkTextAlignment() {
  return (tree: Root, file: VFile) => {
    const visit = (node: Root | RootContent, parent?: Root | RootContent) => {
      if (node.type === 'paragraph' || node.type === 'heading') {
        const last = node.children.at(-1)
        if (last?.type === 'text') {
          const decoded = decodeTextAlignment(last.value)
          if (decoded.marked) {
            // Escaped braces produce the same text value, so use source positions
            // to reject markers whose opening brace was escaped in Markdown.
            const source =
              last.position && typeof file.value === 'string'
                ? file.value.slice(last.position.start.offset, last.position.end.offset)
                : undefined
            if (source !== undefined && !decodeTextAlignment(source).marked) return
            last.value = decoded.text
            if (!last.value) node.children.pop()
            node.data = {
              ...node.data,
              hProperties: {
                ...node.data?.hProperties,
                'data-text-align': decoded.alignment,
              },
            }
            if (parent?.type === 'listItem') parent.spread = true
          }
        }
      }
      if ('children' in node) for (const child of node.children) visit(child as RootContent, node)
    }
    visit(tree)
  }
}
