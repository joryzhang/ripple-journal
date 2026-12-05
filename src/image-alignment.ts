export type ImageAlignment = 'left' | 'center' | 'right'

export function normalizeImageAlignment(value: unknown): ImageAlignment {
  return value === 'center' || value === 'right' ? value : 'left'
}

// Alignment lives in a standard Markdown image title so drafts and exports stay
// readable without enabling raw HTML or arbitrary inline styles.
export function decodeImageTitle(value: string | null | undefined): {
  title: string
  alignment: ImageAlignment
} {
  const title = value || ''
  const marker = /(?:^|[ \t])\{align=(left|center|right)\}$/.exec(title)
  return marker
    ? { title: title.slice(0, marker.index), alignment: marker[1] as ImageAlignment }
    : { title, alignment: 'left' }
}

export function encodeImageTitle(
  value: string | null | undefined,
  alignment: ImageAlignment,
): string {
  const { title } = decodeImageTitle(value)
  const normalized = normalizeImageAlignment(alignment)
  return normalized === 'left' ? title : `${title}${title ? ' ' : ''}{align=${normalized}}`
}
