import { expect, test } from '@playwright/test'
import type { JSONContent } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import { TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import {
  AlignedParagraph,
  AlignedHeading,
  AlignedListItem,
  AlignedTaskItem,
} from '../src/aligned-text'
import AlignedImage from '../src/aligned-image'
import {
  decodeTextAlignment,
  normalizeTextAlignment,
  remarkTextAlignment,
} from '../src/text-alignment'
import type { TextAlignment } from '../src/text-alignment'

function manager() {
  return new MarkdownManager({
    extensions: [
      StarterKit.configure({ paragraph: false, heading: false, listItem: false }),
      AlignedParagraph,
      AlignedHeading,
      AlignedListItem,
      TaskList,
      AlignedTaskItem,
      AlignedImage,
      TableKit,
    ],
  })
}

function textBlocks(document: JSONContent): JSONContent[] {
  const result: JSONContent[] = []
  const visit = (node: JSONContent) => {
    if (node.type === 'paragraph' || node.type === 'heading') result.push(node)
    for (const child of node.content || []) visit(child)
  }
  visit(document)
  return result
}

async function renderedTree(content: string) {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkTextAlignment)
    .use(remarkRehype)
  const file = { value: content }
  return processor.run(processor.parse(file), file)
}

test('text alignment metadata accepts only three constrained values', () => {
  expect(decodeTextAlignment('Text {text-align=center}')).toEqual({
    text: 'Text',
    alignment: 'center',
    marked: true,
  })
  expect(decodeTextAlignment('{text-align=right}')).toEqual({
    text: '',
    alignment: 'right',
    marked: true,
  })
  for (const value of ['justify', 'center;display:none', 'CENTER']) {
    const text = `Text {text-align=${value}}`
    expect(decodeTextAlignment(text)).toEqual({ text, alignment: 'left', marked: false })
    expect(normalizeTextAlignment(value)).toBe('left')
  }
})

for (const alignment of ['left', 'center', 'right'] as TextAlignment[]) {
  test(`${alignment} paragraph and heading preserve marks, hard breaks, levels and empty blocks`, () => {
    const markdown = manager()
    const content = [
      { type: 'text', text: 'Bold', marks: [{ type: 'bold' }] },
      { type: 'text', text: ' and ' },
      {
        type: 'text',
        text: 'linked',
        marks: [{ type: 'link', attrs: { href: 'https://example.test/' } }],
      },
      { type: 'hardBreak' },
      { type: 'text', text: 'code', marks: [{ type: 'code' }] },
      { type: 'text', text: ' and plain text' },
    ]
    const document: JSONContent = {
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { textAlign: alignment }, content },
        {
          type: 'heading',
          attrs: { level: 3, textAlign: alignment },
          content: content.filter((node) => node.type !== 'hardBreak'),
        },
        { type: 'paragraph', attrs: { textAlign: alignment }, content: [] },
        { type: 'heading', attrs: { level: 2, textAlign: alignment } },
      ],
    }
    let source = markdown.serialize(document)
    for (let iteration = 0; iteration < 3; iteration++) {
      const parsed = markdown.parse(source)
      const blocks = textBlocks(parsed)
      expect(normalizeTextAlignment(blocks[0].attrs?.textAlign)).toBe(alignment)
      expect(normalizeTextAlignment(blocks[1].attrs?.textAlign)).toBe(alignment)
      expect(blocks[1].attrs?.level).toBe(3)
      expect(blocks[0].content?.some((node) => node.type === 'hardBreak')).toBe(true)
      expect(
        blocks[0].content?.some((node) => node.marks?.some((mark) => mark.type === 'bold')),
      ).toBe(true)
      expect(
        blocks[0].content?.some((node) => node.marks?.some((mark) => mark.type === 'link')),
      ).toBe(true)
      expect(
        blocks[0].content?.some((node) => node.marks?.some((mark) => mark.type === 'code')),
      ).toBe(true)
      if (alignment !== 'left') {
        expect(blocks).toHaveLength(4)
        expect(blocks[2].attrs?.textAlign).toBe(alignment)
        expect(blocks[2].content || []).toHaveLength(0)
        expect(blocks[3].attrs).toMatchObject({ textAlign: alignment, level: 2 })
        expect(blocks[3].content || []).toHaveLength(0)
      }
      source = markdown.serialize(parsed)
    }
    expect(source.includes('{text-align=')).toBe(alignment !== 'left')
  })
}

test('compact bullet, ordered and task lists plus blockquotes preserve nested paragraph alignment', () => {
  const markdown = manager()
  let source = [
    '- First **bold** {text-align=center}',
    '- Second item {text-align=right}',
    '  - Nested item {text-align=center}',
    '',
    '1. Ordered one {text-align=right}',
    '2. Ordered two',
    '',
    '- [x] Finished task {text-align=center}',
    '- [ ] Unfinished task {text-align=right}',
    '',
    '> Quoted paragraph {text-align=center}',
    '>',
    '> ## Quoted heading {text-align=right}',
  ].join('\n')
  for (let iteration = 0; iteration < 3; iteration++) {
    const document = markdown.parse(source)
    const aligned = textBlocks(document).filter((node) => node.attrs?.textAlign)
    expect(aligned.map((node) => node.attrs?.textAlign)).toEqual([
      'center',
      'right',
      'center',
      'right',
      'center',
      'right',
      'center',
      'right',
    ])
    expect(document.content?.some((node) => node.type === 'taskList')).toBe(true)
    source = markdown.serialize(document)
  }
})

test('literal markers, code, links, image titles and table cells stay unchanged', () => {
  const markdown = manager()
  const examples = [
    'Escaped \\{text-align=center}',
    'Entity &#123;text-align=center}',
    'Code `{text-align=center}`',
    '**{text-align=center}**',
    '[{text-align=center}](https://example.test/)',
    'Invalid {text-align=justify}',
    'Joined{text-align=right}',
  ]
  for (const source of examples) {
    let parsed = markdown.parse(source)
    expect(textBlocks(parsed)[0].attrs?.textAlign, source).toBeUndefined()
    parsed = markdown.parse(markdown.serialize(parsed))
    expect(textBlocks(parsed)[0].attrs?.textAlign, source).toBeUndefined()
  }
  const fenced = markdown.parse('```md\nCode {text-align=center}\n```')
  expect(fenced.content?.[0].type).toBe('codeBlock')
  expect(fenced.content?.[0].content?.[0].text).toContain('{text-align=center}')
  const image = markdown.parse('![Image](/media/a.webp "Caption {align=right}")')
  expect(image.content?.[0]).toMatchObject({
    type: 'image',
    attrs: { alignment: 'right', title: 'Caption' },
  })
  const table = markdown.parse('| Header |\n| --- |\n| Literal {text-align=center} |')
  expect(textBlocks(table).every((node) => !node.attrs?.textAlign)).toBe(true)
})

test('reading renderer applies safe alignment through formatting and preserves tight-list paragraphs', async () => {
  const tree = await renderedTree(
    '## A **heading** {text-align=right}\n\n- A **bold** item {text-align=center}\n- Plain item\n\nFirst  \nSecond {text-align=center}',
  )
  const serialized = JSON.stringify(tree)
  expect(serialized).not.toContain('{text-align=')
  expect(serialized).toContain('"data-text-align":"right"')
  expect(serialized.match(/"data-text-align":"center"/g)).toHaveLength(2)
  expect(serialized).toContain('"tagName":"strong"')
  expect(serialized).toContain('"tagName":"br"')
  expect(serialized.match(/"tagName":"p"/g)).toHaveLength(3)
})

test('reading renderer keeps escaped, coded and malformed markers literal without exposing styles', async () => {
  const source =
    'Escaped \\{text-align=center}\n\nCode `{text-align=center}`\n\n[{text-align=right}](https://example.test/)\n\nInvalid {text-align=center;display:none}\n\n![Image](/media/a.webp "Caption {align=center}")'
  const tree = await renderedTree(source)
  const serialized = JSON.stringify(tree)
  expect(serialized).not.toContain('data-text-align')
  expect(serialized).toContain('Escaped {text-align=center}')
  expect(serialized).toContain('center;display:none')
  expect(serialized).toContain('Caption {align=center}')
})
