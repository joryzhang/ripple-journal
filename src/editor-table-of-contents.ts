import { Node, nodeInputRule } from '@tiptap/core'
import type { JSONContent, MarkdownParseResult, MarkdownToken } from '@tiptap/core'
import { AlignedListItem, AlignedParagraph, AlignedTaskItem } from './aligned-text'
import type { TableOfContentsEntry, TableOfContentsItem } from './table-of-contents'
import {
  buildTableOfContents,
  createHeadingIdFactory,
  isTableOfContentsMarker,
} from './table-of-contents'

function isContentsToken(token: MarkdownToken | undefined): boolean {
  return !!(
    token &&
    isTableOfContentsMarker(token.raw ?? '') &&
    token.tokens?.length === 1 &&
    token.tokens[0].type === 'text' &&
    isTableOfContentsMarker(token.tokens[0].raw ?? '') &&
    isTableOfContentsMarker(token.tokens[0].text ?? '')
  )
}

function convertFirstListParagraph(result: MarkdownParseResult): MarkdownParseResult {
  const convert = (node: JSONContent): JSONContent => {
    const first = node.content?.[0]
    if (first?.type !== 'paragraph') return node
    return { ...node, content: [{ type: 'tableOfContents' }, ...node.content!.slice(1)] }
  }
  if (Array.isArray(result)) return result.map(convert)
  return 'mark' in result ? result : convert(result)
}

export const ContentsParagraph = AlignedParagraph.extend({
  parseMarkdown(token, helpers) {
    if (isContentsToken(token)) return helpers.createNode('tableOfContents')
    return this.parent!(token, helpers)
  },
  renderMarkdown(node, helpers, context) {
    const rendered = this.parent!(node, helpers, context)
    // Decoded escapes and entities may produce literal text equal to the
    // directive. Re-escape that paragraph so a later mode switch stays literal.
    return isTableOfContentsMarker(rendered) ? rendered.replace('[', '\\[') : rendered
  },
})

// Compact Markdown lists build their first paragraph without invoking paragraph
// parsers. Allow the same directive there without adding a blank list entry.
export const ContentsListItem = AlignedListItem.extend({
  content: '(paragraph | tableOfContents) block*',
  parseMarkdown(token, helpers) {
    const result = this.parent!(token, helpers)
    return isContentsToken(token.tokens?.[0]) ? convertFirstListParagraph(result) : result
  },
})

export const ContentsTaskItem = AlignedTaskItem.extend({
  content: '(paragraph | tableOfContents) block*',
  parseMarkdown(token, helpers) {
    const result = this.parent!(token, helpers)
    return isContentsToken({ ...token, raw: token.text })
      ? convertFirstListParagraph(result)
      : result
  },
})

export const TableOfContents = Node.create({
  name: 'tableOfContents',
  priority: 500,
  group: 'block',
  atom: true,
  selectable: true,

  parseHTML() {
    return [{ tag: 'nav[data-table-of-contents]' }]
  },

  renderHTML() {
    return ['nav', { 'data-table-of-contents': '', 'aria-label': '文章目录' }, '目录']
  },

  renderMarkdown(_node, _helpers, context) {
    const inList = context.parentType === 'listItem' || context.parentType === 'taskItem'
    // A custom block following the first list paragraph needs a blank line;
    // otherwise Markdown merges the directive back into that paragraph.
    return inList && context.index > 0 ? '\n[TOC]' : '[TOC]'
  },

  addInputRules() {
    return [nodeInputRule({ find: /^\[toc\][ \t]$/i, type: this.type })]
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { selection } = this.editor.state
        const { $from } = selection
        if (
          !selection.empty ||
          $from.parent.type.name !== 'paragraph' ||
          $from.parentOffset !== $from.parent.content.size ||
          !isTableOfContentsMarker($from.parent.textContent) ||
          $from.parent.childCount !== 1 ||
          $from.parent.firstChild?.marks.length
        ) {
          return false
        }
        return this.editor
          .chain()
          .insertContentAt({ from: $from.before(), to: $from.after() }, [
            { type: this.name },
            { type: 'paragraph' },
          ])
          .run()
      },
    }
  },

  addNodeView() {
    return ({ editor }) => {
      const dom = document.createElement('nav')
      dom.className = 'table-of-contents'
      dom.dataset.tableOfContents = ''
      dom.setAttribute('aria-label', '文章目录')
      dom.contentEditable = 'false'

      const title = document.createElement('p')
      title.className = 'table-of-contents-title'
      title.textContent = '目录'
      dom.append(title)
      const outline = document.createElement('div')
      dom.append(outline)

      let previousDocument = editor.state.doc
      const updateOutline = () => {
        const createId = createHeadingIdFactory()
        const entries: TableOfContentsEntry[] = []
        const positions = new Map<string, number>()
        editor.state.doc.descendants((node, position) => {
          if (node.type.name !== 'heading') return
          const text = node.textContent.replace(/\s+/g, ' ').trim()
          const id = createId(text)
          entries.push({ id, text: text || '未命名标题', level: Number(node.attrs.level) })
          positions.set(id, position + 1)
        })

        const createList = (items: TableOfContentsItem[]): HTMLOListElement => {
          const list = document.createElement('ol')
          for (const item of items) {
            const entry = document.createElement('li')
            const button = document.createElement('button')
            button.type = 'button'
            button.textContent = item.text
            button.addEventListener('click', () => {
              const position = positions.get(item.id)
              if (position !== undefined)
                editor.chain().focus().setTextSelection(position).scrollIntoView().run()
            })
            entry.append(button)
            if (item.children.length) entry.append(createList(item.children))
            list.append(entry)
          }
          return list
        }

        if (entries.length) {
          outline.replaceChildren(createList(buildTableOfContents(entries)))
        } else {
          const empty = document.createElement('p')
          empty.className = 'table-of-contents-empty'
          empty.textContent = '添加标题后，目录会自动显示在这里。'
          outline.replaceChildren(empty)
        }
      }
      updateOutline()
      const onTransaction = () => {
        if (previousDocument === editor.state.doc) return
        previousDocument = editor.state.doc
        updateOutline()
      }
      editor.on('transaction', onTransaction)

      return {
        dom,
        ignoreMutation: () => true,
        stopEvent: (event) => event.target instanceof Element && !!event.target.closest('button'),
        destroy: () => editor.off('transaction', onTransaction),
      }
    }
  },
})

export default TableOfContents
