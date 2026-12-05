import type {
  JSONContent,
  MarkdownParseHelpers,
  MarkdownParseResult,
  MarkdownToken,
} from '@tiptap/core'
import Paragraph from '@tiptap/extension-paragraph'
import Heading from '@tiptap/extension-heading'
import { ListItem, TaskItem } from '@tiptap/extension-list'
import { appendTextAlignment, decodeTextAlignment, normalizeTextAlignment } from './text-alignment'

function textAlignmentAttribute() {
  return {
    default: 'left',
    parseHTML: (element: HTMLElement) =>
      normalizeTextAlignment(element.getAttribute('data-text-align')),
    renderHTML: (attributes: Record<string, unknown>) => ({
      'data-text-align': normalizeTextAlignment(attributes.textAlign),
    }),
  }
}

function alignParsedNode(node: JSONContent, eligible: WeakSet<JSONContent[]>): JSONContent {
  if (node.type === 'table' || node.type === 'tableCell' || node.type === 'tableHeader') return node
  let content = node.content
  let attrs = node.attrs
  if (
    (node.type === 'paragraph' || node.type === 'heading') &&
    attrs?.textAlign === undefined &&
    content &&
    eligible.has(content)
  ) {
    const last = content?.at(-1)
    if (last?.type === 'text' && !last.marks?.length && typeof last.text === 'string') {
      const decoded = decodeTextAlignment(last.text)
      if (decoded.marked) {
        content = [
          ...content!.slice(0, -1),
          ...(decoded.text ? [{ ...last, text: decoded.text }] : []),
        ]
        attrs = { ...attrs, textAlign: decoded.alignment }
      }
    }
  }
  return {
    ...node,
    ...(attrs ? { attrs } : {}),
    ...(content ? { content: content.map((child) => alignParsedNode(child, eligible)) } : {}),
  }
}

function alignParsedResult(
  result: MarkdownParseResult,
  eligible: WeakSet<JSONContent[]>,
): MarkdownParseResult {
  if (Array.isArray(result)) return result.map((node) => alignParsedNode(node, eligible))
  if ('mark' in result) return result
  return alignParsedNode(result, eligible)
}

function parseAligned(
  parent: (token: MarkdownToken, helpers: MarkdownParseHelpers) => MarkdownParseResult,
  token: MarkdownToken,
  helpers: MarkdownParseHelpers,
): MarkdownParseResult {
  const eligible = new WeakSet<JSONContent[]>()
  const result = parent(token, {
    ...helpers,
    parseInline(tokens) {
      const content = helpers.parseInline(tokens)
      // Validate the original syntax before decoding escapes/entities. A literal
      // \{text-align=center} must remain text in both editor and reader.
      if (decodeTextAlignment(tokens.map((part) => part.raw ?? part.text ?? '').join('')).marked)
        eligible.add(content)
      return content
    },
  })
  return alignParsedResult(result, eligible)
}

function renderAligned(value: string, alignment: unknown): string {
  // Literal text can end with the reserved marker after escapes/entities have
  // been decoded. Re-escape its brace before appending the real block metadata.
  if (decodeTextAlignment(value).marked) {
    const markerStart = value.lastIndexOf('{text-align=')
    value = `${value.slice(0, markerStart)}\\${value.slice(markerStart)}`
  }
  return appendTextAlignment(value, alignment)
}

export const AlignedParagraph = Paragraph.extend({
  addAttributes() {
    return { ...this.parent?.(), textAlign: textAlignmentAttribute() }
  },
  parseMarkdown(token, helpers) {
    return parseAligned(this.parent!, token, helpers)
  },
  renderMarkdown(node, helpers, context) {
    return renderAligned(this.parent!(node, helpers, context), node.attrs?.textAlign)
  },
})

export const AlignedHeading = Heading.extend({
  addAttributes() {
    return { ...this.parent?.(), textAlign: textAlignmentAttribute() }
  },
  parseMarkdown(token, helpers) {
    return parseAligned(this.parent!, token, helpers)
  },
  renderMarkdown(node, helpers, context) {
    return renderAligned(
      this.parent!({ ...node, content: node.content || [] }, helpers, context),
      node.attrs?.textAlign,
    )
  },
})

// Compact list parsers construct their first paragraph directly; process their
// resulting subtree as well so nested paragraph alignment survives reloads.
export const AlignedListItem = ListItem.extend({
  parseMarkdown(token, helpers) {
    return parseAligned(this.parent!, token, helpers)
  },
})

export const AlignedTaskItem = TaskItem.extend({
  parseMarkdown(token, helpers) {
    return parseAligned(this.parent!, token, helpers)
  },
})
