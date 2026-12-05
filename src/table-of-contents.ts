import type { Blockquote, Heading, List, ListItem, Root, RootContent } from 'mdast'
import type { VFile } from 'vfile'

export type TableOfContentsEntry = { id: string; text: string; level: number }
export type TableOfContentsItem = TableOfContentsEntry & { children: TableOfContentsItem[] }

export function isTableOfContentsMarker(value: string): boolean {
  return /^\[toc\]$/i.test(value.trim())
}

// Keep identifiers document-local and prefix every value, including user text
// such as "location" or "__proto__", before using it as a DOM identifier.
export function createHeadingIdFactory(): (text: string) => string {
  const used = new Set<string>()
  const nextSuffix = new Map<string, number>()
  return (text) => {
    const slug = text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
      .replace(/[\s_]+/g, '-')
      .replace(/^-+|-+$/g, '')
    const base = `heading-${slug || 'section'}`
    let id = base
    if (used.has(id)) {
      let suffix = nextSuffix.get(base) || 2
      do {
        id = `${base}-${suffix++}`
      } while (used.has(id))
      nextSuffix.set(base, suffix)
    }
    used.add(id)
    return id
  }
}

export function buildTableOfContents(
  entries: readonly TableOfContentsEntry[],
): TableOfContentsItem[] {
  const roots: TableOfContentsItem[] = []
  const ancestors: TableOfContentsItem[] = []
  for (const entry of entries) {
    const item: TableOfContentsItem = { ...entry, children: [] }
    while (ancestors.length && ancestors.at(-1)!.level >= item.level) ancestors.pop()
    const parent = ancestors.at(-1)
    if (parent) parent.children.push(item)
    else roots.push(item)
    ancestors.push(item)
  }
  return roots
}

function headingText(node: Root | RootContent): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value
  if (node.type === 'image' || node.type === 'imageReference') return node.alt || ''
  if (node.type === 'break') return ' '
  return 'children' in node
    ? node.children.map((child) => headingText(child as RootContent)).join('')
    : ''
}

function contentsList(items: readonly TableOfContentsItem[]): List {
  return {
    type: 'list',
    ordered: true,
    spread: false,
    children: items.map((item): ListItem => ({
      type: 'listItem',
      spread: false,
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'link', url: `#${item.id}`, children: [{ type: 'text', value: item.text }] },
          ],
        },
        ...(item.children.length ? [contentsList(item.children)] : []),
      ],
    })),
  }
}

function contentsNavigation(entries: readonly TableOfContentsEntry[]): Blockquote {
  return {
    type: 'blockquote',
    data: {
      hName: 'nav',
      hProperties: { className: ['table-of-contents'], 'aria-label': '文章目录' },
    },
    children: [
      {
        type: 'paragraph',
        data: { hProperties: { className: ['table-of-contents-title'] } },
        children: [{ type: 'text', value: '目录' }],
      },
      ...(entries.length
        ? [contentsList(buildTableOfContents(entries))]
        : [
            {
              type: 'paragraph' as const,
              data: { hProperties: { className: ['table-of-contents-empty'] } },
              children: [{ type: 'text' as const, value: '添加标题后，目录会自动显示在这里。' }],
            },
          ]),
    ],
  }
}

// Work on parsed Markdown so code, links, escaped markers and HTML never turn
// into directives. Keep this after text alignment so metadata is not in labels.
export function remarkTableOfContents() {
  return (tree: Root, file: VFile) => {
    const entries: TableOfContentsEntry[] = []
    const nextId = createHeadingIdFactory()
    const visit = (node: Root | RootContent) => {
      if (node.type === 'heading') {
        const heading = node as Heading
        const text = headingText(heading).replace(/\s+/g, ' ').trim()
        const id = nextId(text)
        entries.push({ id, text: text || '未命名标题', level: heading.depth })
        heading.data = {
          ...heading.data,
          hProperties: { ...heading.data?.hProperties, id, tabIndex: -1 },
        }
      }
      if ('children' in node) for (const child of node.children) visit(child as RootContent)
    }
    visit(tree)
    const replaceMarker = (node: RootContent): RootContent => {
      // Recurse through the original containers only; never visit a navigation
      // subtree generated below. Nested standalone markers behave like the editor.
      if ('children' in node)
        node.children = node.children.map((child) =>
          replaceMarker(child as RootContent),
        ) as typeof node.children
      if (
        node.type !== 'paragraph' ||
        node.children.length !== 1 ||
        node.children[0].type !== 'text'
      )
        return node
      if (!isTableOfContentsMarker(node.children[0].value)) return node
      const source =
        node.position && typeof file.value === 'string'
          ? file.value.slice(node.position.start.offset, node.position.end.offset)
          : undefined
      // The raw source distinguishes literal \[TOC] and entity-encoded brackets.
      return source !== undefined && isTableOfContentsMarker(source)
        ? contentsNavigation(entries)
        : node
    }
    tree.children = tree.children.map(replaceMarker)
  }
}
