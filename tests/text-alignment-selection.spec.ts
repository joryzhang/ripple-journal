import { expect, test } from '@playwright/test'
import { getSchema } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { AllSelection, EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { AlignedParagraph, AlignedHeading, AlignedListItem } from '../src/aligned-text'
import AlignedImage from '../src/aligned-image'
import { selectedTextAlignment, selectedTextBlocks } from '../src/editor-text-alignment'

const schema = getSchema([
  StarterKit.configure({ paragraph: false, heading: false, listItem: false }),
  AlignedParagraph,
  AlignedHeading,
  AlignedListItem,
  AlignedImage,
  TableKit,
])

const paragraph = (text: string, textAlign = 'left') => ({
  type: 'paragraph',
  attrs: { textAlign },
  content: [{ type: 'text', text }],
})

function paragraphStart(document: ProseMirrorNode, text: string) {
  let position = -1
  document.descendants((node, offset) => {
    if (node.isTextblock && node.textContent === text) position = offset + 1
  })
  expect(position).toBeGreaterThan(0)
  return position
}

function documentWithParagraphs() {
  return schema.nodeFromJSON({
    type: 'doc',
    content: [
      paragraph('First paragraph'),
      paragraph('Second paragraph', 'right'),
      paragraph('Third paragraph'),
    ],
  })
}

function selectedText(document: ProseMirrorNode, from: number, to = from) {
  const state = EditorState.create({
    doc: document,
    selection: TextSelection.create(document, from, to),
  })
  return selectedTextBlocks(state).map(({ node }) => node.textContent)
}

test('a collapsed cursor at a paragraph start targets that paragraph', () => {
  const document = documentWithParagraphs()
  const start = paragraphStart(document, 'Second paragraph')
  expect(selectedText(document, start)).toEqual(['Second paragraph'])
  const state = EditorState.create({
    doc: document,
    selection: TextSelection.create(document, start),
  })
  expect(selectedTextAlignment(state)).toEqual({ value: 'right', available: true })
})

test('a nonempty selection ending at the next paragraph start excludes its empty boundary', () => {
  const document = documentWithParagraphs()
  const first = paragraphStart(document, 'First paragraph')
  const second = paragraphStart(document, 'Second paragraph')
  expect(selectedText(document, first, second)).toEqual(['First paragraph'])
  // A backwards selection has the same block boundaries.
  expect(selectedText(document, second, first)).toEqual(['First paragraph'])
})

test('selecting actual text in the last paragraph includes it and reports mixed alignment', () => {
  const document = documentWithParagraphs()
  const first = paragraphStart(document, 'First paragraph')
  const second = paragraphStart(document, 'Second paragraph')
  expect(selectedText(document, first, second + 1)).toEqual(['First paragraph', 'Second paragraph'])
  const state = EditorState.create({
    doc: document,
    selection: TextSelection.create(document, first, second + 1),
  })
  expect(selectedTextAlignment(state)).toEqual({ value: null, available: true })
})

test('mixed document selections target text blocks in quotes and lists while excluding code, images and tables', () => {
  const document = schema.nodeFromJSON({
    type: 'doc',
    content: [
      paragraph('Ordinary paragraph'),
      {
        type: 'heading',
        attrs: { level: 3, textAlign: 'center' },
        content: [{ type: 'text', text: 'Heading' }],
      },
      { type: 'codeBlock', content: [{ type: 'text', text: 'Code text' }] },
      { type: 'image', attrs: { src: '/media/example.webp', alt: 'Image' } },
      { type: 'blockquote', content: [paragraph('Quoted paragraph')] },
      {
        type: 'bulletList',
        content: [{ type: 'listItem', content: [paragraph('List paragraph')] }],
      },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [paragraph('Header text')] },
              { type: 'tableCell', content: [paragraph('Cell text')] },
            ],
          },
        ],
      },
    ],
  })
  const state = EditorState.create({ doc: document, selection: new AllSelection(document) })
  expect(selectedTextBlocks(state).map(({ node }) => node.textContent)).toEqual([
    'Ordinary paragraph',
    'Heading',
    'Quoted paragraph',
    'List paragraph',
  ])
  for (const text of ['Header text', 'Cell text', 'Code text']) {
    const start = paragraphStart(document, text)
    const focused = EditorState.create({
      doc: document,
      selection: TextSelection.create(document, start),
    })
    expect(selectedTextBlocks(focused)).toEqual([])
    expect(selectedTextAlignment(focused)).toEqual({ value: null, available: false })
  }
})

test('selecting an image alone keeps the text alignment controls unavailable', () => {
  const document = schema.nodeFromJSON({
    type: 'doc',
    content: [
      paragraph('Before'),
      { type: 'image', attrs: { src: '/media/example.webp' } },
      paragraph('After'),
    ],
  })
  const imagePosition = document.child(0).nodeSize
  const state = EditorState.create({
    doc: document,
    selection: NodeSelection.create(document, imagePosition),
  })
  expect(selectedTextBlocks(state)).toEqual([])
  expect(selectedTextAlignment(state)).toEqual({ value: null, available: false })
})
