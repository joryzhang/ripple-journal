import { Extension } from '@tiptap/core'
import type { Editor } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Slice } from '@tiptap/pm/model'
import type { Fragment, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { closeHistory } from '@tiptap/pm/history'

// This is only a gate for ambiguous plain text. The editor's configured Markdown
// parser decides which nodes, marks and custom directives the paste actually creates.
const blockSyntax =
  /^ {0,3}(?:#{1,6}(?:\s|$)|>|(?:[-+*]|\d{1,9}[.)])[ \t]+|`{3,}|~{3,}|(?:[-*_][ \t]*){3,}$|=+[ \t]*$|\[toc\][ \t]*$|\|?[ \t]*:?-{3,}:?[ \t]*\|)/im
const inlineSyntax =
  /(?:\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`|~~[^\n]+?~~|\[[^\]\n]*\](?:\(|\[)|\{text-align=(?:center|right)\})/
const looksLikeMarkdown = (text: string) => blockSyntax.test(text) || inlineSyntax.test(text)

function hasFormatting(content: Fragment, ignoreLineBreaks = false) {
  return content.content.some(
    (node) =>
      node.type.name !== 'paragraph' ||
      (node.attrs.textAlign && node.attrs.textAlign !== 'left') ||
      node.content.content.some(
        (child) =>
          (!ignoreLineBreaks || child.type.name !== 'hardBreak') &&
          (!child.isText || child.marks.length > 0),
      ),
  )
}

function clipboardSource(editor: Editor, data: DataTransfer, slice: Slice) {
  const html = data.getData('text/html')
  if (/\bdata-pm-slice\s*=/i.test(html)) return null
  const explicit = data.getData('text/markdown')
  if (explicit) return explicit
  const text = data.getData('text/plain').replace(/\r\n?/g, '\n')
  const vscode = data.getData('vscode-editor-data')
  if (vscode) {
    try {
      const { mode } = JSON.parse(vscode)
      if (mode === 'markdown') return text
      if (mode && mode !== 'plaintext') return null
    } catch {
      /* Unrecognized editor metadata. Use the ordinary clipboard formats. */
    }
  }
  if (!html) return looksLikeMarkdown(text) ? text : null

  const blocks = slice.content.content
  if (text && !hasFormatting(slice.content, true)) return looksLikeMarkdown(text) ? text : null
  if (
    blocks.length === 1 &&
    blocks[0].type.name === 'codeBlock' &&
    /^(md|markdown)$/i.test(blocks[0].attrs.language)
  )
    return blocks[0].textContent
  // A browser selection can contain literal '# ' and '> ' alongside real HTML
  // links, emphasis or code. Plain text alone would discard those inline marks.
  const hasLiteralSyntax = (node: ProseMirrorNode) => {
    if (node.type.name !== 'paragraph') return false
    const literalText = node.content.content
      .map((child) => {
        if (child.type.name === 'hardBreak') return '\n'
        return child.isText && !child.marks.length ? child.text : '\uFFFC'
      })
      .join('')
    return looksLikeMarkdown(literalText)
  }
  if (!blocks.some(hasLiteralSyntax)) return null
  const manager = editor.markdown!
  return blocks
    .map((node) => {
      if (!hasLiteralSyntax(node))
        return manager.serialize({ type: 'doc', content: [node.toJSON()] })
      return node.content.content
        .map((child) => {
          if (child.isText && !child.marks.length) return child.text
          if (child.type.name === 'hardBreak') return '\n'
          return manager.renderNodes([child.toJSON()], { type: 'paragraph' })
        })
        .join('')
    })
    .join('\n\n')
}

export const MarkdownPaste = Extension.create({
  name: 'markdownPaste',
  priority: 1100,
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handlePaste: (view, event, nativeSlice) => {
            const { markdown } = this.editor
            const { state } = view
            if (!markdown || !event.clipboardData) return false
            if (state.selection.$from.parent.type.spec.code || this.editor.isActive('code')) {
              const explicit = event.clipboardData.getData('text/markdown')
              if (!explicit || event.clipboardData.getData('text/plain')) return false
              view.dispatch(
                closeHistory(state.tr)
                  .insertText(explicit.replace(/\r\n?/g, '\n'))
                  .scrollIntoView(),
              )
              return true
            }
            const source = clipboardSource(this.editor, event.clipboardData, nativeSlice)
            if (!source) return false
            let doc: ProseMirrorNode
            try {
              doc = state.schema.nodeFromJSON(markdown.parse(source))
              doc.check()
            } catch {
              return false
            }
            if (!hasFormatting(doc.content) && !event.clipboardData.getData('text/markdown'))
              return false
            if (!doc.childCount) return false
            // Join ordinary paragraph edges to the cursor's paragraph. Keep structural
            // edges closed so a leading heading or list retains its own node type.
            const slice = new Slice(
              doc.content,
              doc.firstChild?.type.name === 'paragraph' && doc.firstChild.attrs.textAlign === 'left'
                ? 1
                : 0,
              doc.lastChild?.type.name === 'paragraph' && doc.lastChild.attrs.textAlign === 'left'
                ? 1
                : 0,
            )
            view.dispatch(
              closeHistory(state.tr)
                .replaceSelection(slice)
                .setMeta('paste', true)
                .scrollIntoView(),
            )
            return true
          },
        },
      }),
    ]
  },
})
