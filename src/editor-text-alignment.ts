import type { EditorState } from '@tiptap/pm/state'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

export type TextAlignment = 'left' | 'center' | 'right'
type TextBlock = { node: ProseMirrorNode; position: number }

export function selectedTextBlocks(state: EditorState): TextBlock[] {
  const blocks: TextBlock[] = []
  state.doc.nodesBetween(state.selection.from, state.selection.to, (node, position) => {
    if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') return false
    if (node.type.name === 'paragraph' || node.type.name === 'heading') {
      if (!state.selection.empty && state.selection.to === position + 1) return false
      blocks.push({ node, position })
      return false
    }
  })
  return blocks
}

export function selectedTextAlignment(state: EditorState): {
  value: TextAlignment | null
  available: boolean
} {
  const blocks = selectedTextBlocks(state)
  const alignments = new Set(
    blocks.map(({ node }): TextAlignment => {
      const alignment = node.attrs.textAlign
      return alignment === 'center' || alignment === 'right' ? alignment : 'left'
    }),
  )
  return {
    value: alignments.size === 1 ? alignments.values().next().value! : null,
    available: blocks.length > 0,
  }
}
