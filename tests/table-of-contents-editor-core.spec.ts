import { expect, test } from '@playwright/test'
import type { JSONContent } from '@tiptap/core'
import { getSchema } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import { TaskList } from '@tiptap/extension-list'
import { AlignedHeading } from '../src/aligned-text'
import TableOfContents, {
  ContentsListItem,
  ContentsParagraph,
  ContentsTaskItem,
} from '../src/editor-table-of-contents'

function extensions() {
  return [
    StarterKit.configure({ paragraph: false, heading: false, listItem: false }),
    ContentsParagraph,
    AlignedHeading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    ContentsListItem,
    TaskList,
    ContentsTaskItem.configure({ nested: true }),
    TableOfContents,
  ]
}

function manager() {
  return new MarkdownManager({ extensions: extensions() })
}

function nodes(document: JSONContent, type: string): JSONContent[] {
  return [
    ...(document.type === type ? [document] : []),
    ...(document.content || []).flatMap((child) => nodes(child, type)),
  ]
}

for (const source of ['[TOC]', '  [toc]  ', '[ToC]\n\n## 标题']) {
  test(`standalone ${JSON.stringify(source)} remains a directive after repeated mode roundtrips`, () => {
    const markdown = manager()
    let document = markdown.parse(source)
    expect(nodes(document, 'tableOfContents')).toHaveLength(1)
    for (let iteration = 0; iteration < 4; iteration++) {
      const saved = markdown.serialize(document)
      expect(saved).toMatch(/(?:^|\n)\[TOC\](?:\n|$)/)
      document = markdown.parse(saved)
      expect(nodes(document, 'tableOfContents')).toHaveLength(1)
    }
  })
}

test('a directive without headings stays an atomic empty directory rather than disappearing', () => {
  const markdown = manager()
  const document = markdown.parse('[TOC]')
  expect(document.content).toEqual([{ type: 'tableOfContents' }])
  expect(markdown.serialize(document)).toBe('[TOC]')
  expect(nodes(document, 'heading')).toHaveLength(0)
})

for (const source of [
  '\\[TOC]',
  '\\[TOC\\]',
  '&#91;TOC&#93;',
  '`[TOC]`',
  '```markdown\n[TOC]\n```',
  '    [TOC]',
  '文字 [TOC]',
  '[TOC] 后面还有文字',
  '[TOC]\n下一行仍是同一段',
  '[TOC](https://example.com)',
  '[TOC]\n\n[TOC]: https://example.com',
]) {
  test(`${JSON.stringify(source)} remains literal through editor serialization`, () => {
    const markdown = manager()
    let document = markdown.parse(source)
    for (let iteration = 0; iteration < 3; iteration++) {
      expect(nodes(document, 'tableOfContents')).toHaveLength(0)
      document = markdown.parse(markdown.serialize(document))
    }
    expect(nodes(document, 'tableOfContents')).toHaveLength(0)
  })
}

for (const source of [
  '> [TOC]\n\n## 标题',
  '- [TOC]\n\n## 标题',
  '1. [TOC]\n\n## 标题',
  '- [ ] [TOC]\n\n## 标题',
  '- 内容\n\n  [TOC]\n\n## 标题',
  '- 外层\n  - [TOC]\n\n## 标题',
]) {
  test(`a nested directive ${JSON.stringify(source)} survives repeated Markdown roundtrips`, () => {
    const markdown = manager()
    const schema = getSchema(extensions())
    let document = markdown.parse(source)
    for (let iteration = 0; iteration < 3; iteration++) {
      expect(nodes(document, 'tableOfContents')).toHaveLength(1)
      expect(() => schema.nodeFromJSON(document).check()).not.toThrow()
      document = markdown.parse(markdown.serialize(document))
    }
    expect(nodes(document, 'tableOfContents')).toHaveLength(1)
  })
}

test('TOC parsing preserves h1 through h6, formatted headings and existing alignment metadata', () => {
  const markdown = manager()
  const source = [
    '[TOC]',
    ...[1, 2, 3, 4, 5, 6].map(
      (level) => `${'#'.repeat(level)} 层级 **${level}** {text-align=center}`,
    ),
  ].join('\n\n')
  let document = markdown.parse(source)
  for (let iteration = 0; iteration < 3; iteration++) {
    const headings = nodes(document, 'heading')
    expect(headings.map((heading) => heading.attrs?.level)).toEqual([1, 2, 3, 4, 5, 6])
    expect(headings.every((heading) => heading.attrs?.textAlign === 'center')).toBe(true)
    expect(
      headings.every((heading) =>
        nodes(heading, 'text').some((text) => text.marks?.some((mark) => mark.type === 'bold')),
      ),
    ).toBe(true)
    document = markdown.parse(markdown.serialize(document))
  }
})

test('an empty editor still starts with a paragraph instead of a table of contents', () => {
  const schema = getSchema(extensions())
  expect(schema.topNodeType.createAndFill()?.firstChild?.type.name).toBe('paragraph')
})
