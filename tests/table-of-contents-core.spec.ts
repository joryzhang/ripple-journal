import { expect, test } from '@playwright/test'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import type { Element, Root, RootContent } from 'hast'
import {
  buildTableOfContents,
  createHeadingIdFactory,
  isTableOfContentsMarker,
  remarkTableOfContents,
} from '../src/table-of-contents'
import { remarkTextAlignment } from '../src/text-alignment'

async function render(content: string) {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkTextAlignment)
    .use(remarkTableOfContents)
    .use(remarkRehype)
  const file = { value: content }
  return processor.run(processor.parse(file), file)
}

function elements(tree: Root | RootContent, predicate: (node: Element) => boolean): Element[] {
  const result: Element[] = []
  if (tree.type === 'element' && predicate(tree)) result.push(tree)
  if ('children' in tree)
    for (const child of tree.children) result.push(...elements(child, predicate))
  return result
}

function text(tree: Root | RootContent): string {
  if (tree.type === 'text') return tree.value
  return 'children' in tree ? tree.children.map(text).join('') : ''
}

test('marker syntax is standalone and case insensitive', async () => {
  for (const value of ['[TOC]', '[toc]', '  [ToC]  '])
    expect(isTableOfContentsMarker(value)).toBe(true)
  for (const value of [
    'prefix [TOC]',
    '[TOC] suffix',
    '\\[TOC]',
    '`[TOC]`',
    '[TOC](https://example.test)',
  ])
    expect(isTableOfContentsMarker(value)).toBe(false)
  const tree = await render('[toc]\n\n## 开始')
  expect(elements(tree, (node) => node.tagName === 'nav')).toHaveLength(1)
  expect(elements(tree, (node) => node.tagName === 'nav')[0].properties['aria-label']).toBe(
    '文章目录',
  )
})

test('literal markers, fenced code, prose and links never become directories', async () => {
  const tree = await render(
    [
      '\\[TOC]',
      'Paragraph with [TOC] inside.',
      '`[TOC]`',
      '**[TOC]**',
      '&#91;TOC]',
      '[TOC](https://example.test)',
      '> \\[TOC]',
      '- `[TOC]`',
      '```md\n[TOC]\n## Example\n```',
      '## Real heading',
    ].join('\n\n'),
  )
  expect(elements(tree, (node) => node.tagName === 'nav')).toHaveLength(0)
  expect(elements(tree, (node) => /^h[1-6]$/.test(node.tagName))).toHaveLength(1)
})

test('standalone markers work inside quotes and nested list containers', async () => {
  const tree = await render('> [TOC]\n\n- [toc]\n\n- List item\n  - [ToC]\n\n## Topic')
  const directories = elements(tree, (node) => node.tagName === 'nav')
  expect(directories).toHaveLength(3)
  expect(
    directories.every(
      (node) =>
        elements(node, (child) => child.tagName === 'a')[0].properties.href === '#heading-topic',
    ),
  ).toBe(true)
  expect(elements(tree, (node) => node.tagName === 'h2')).toHaveLength(1)
})

test('Chinese and formatted headings produce unique safe stable targets and labels', async () => {
  const content =
    '[TOC]\n\n# 开始\n\n## **准备**、`代码`与[链接](https://example.test) {text-align=center}\n\n### 重复\n\n### 重复\n\n### 重复-2\n\n###### !!!'
  const tree = await render(content)
  const headings = elements(tree, (node) => /^h[1-6]$/.test(node.tagName))
  const nav = elements(tree, (node) => node.tagName === 'nav')[0]
  const links = elements(nav, (node) => node.tagName === 'a')
  expect(headings.map((node) => node.properties.id)).toEqual([
    'heading-开始',
    'heading-准备代码与链接',
    'heading-重复',
    'heading-重复-2',
    'heading-重复-2-2',
    'heading-section',
  ])
  expect(headings.every((node) => node.properties.tabIndex === -1)).toBe(true)
  expect(links.map((node) => decodeURIComponent(String(node.properties.href)))).toEqual(
    headings.map((node) => `#${node.properties.id}`),
  )
  expect(links.map(text)).toEqual(['开始', '准备、代码与链接', '重复', '重复', '重复-2', '!!!'])
  expect(headings[1].properties['data-text-align']).toBe('center')
  const again = await render(content)
  expect(
    elements(again, (node) => /^h[1-6]$/.test(node.tagName)).map((node) => node.properties.id),
  ).toEqual(headings.map((node) => node.properties.id))
})

test('skipped levels and resets keep a valid heading hierarchy', () => {
  const entries = [
    { id: 'a', text: 'A', level: 2 },
    { id: 'b', text: 'B', level: 4 },
    { id: 'c', text: 'C', level: 3 },
    { id: 'd', text: 'D', level: 1 },
    { id: 'e', text: 'E', level: 6 },
  ]
  const tree = buildTableOfContents(entries)
  expect(tree.map((item) => item.id)).toEqual(['a', 'd'])
  expect(tree[0].children.map((item) => item.id)).toEqual(['b', 'c'])
  expect(tree[1].children[0].id).toBe('e')
  expect(entries.every((entry) => !('children' in entry))).toBe(true)
})

test('every marker uses the same headings and empty documents provide a helpful placeholder', async () => {
  const tree = await render('[TOC]\n\n[ToC]\n\n## Topic')
  const directories = elements(tree, (node) => node.tagName === 'nav')
  expect(directories).toHaveLength(2)
  expect(
    directories.map((node) => elements(node, (child) => child.tagName === 'a')[0].properties.href),
  ).toEqual(['#heading-topic', '#heading-topic'])
  const empty = await render('[TOC]')
  expect(text(empty)).toContain('添加标题后，目录会自动显示在这里。')
  expect(elements(empty, (node) => node.tagName === 'a')).toHaveLength(0)
})

test('identifier factories do not collide on empty, normalized or suffix-looking headings', () => {
  const make = createHeadingIdFactory()
  const ids = ['', '', 'section-2', 'ＡＢＣ', 'abc', 'location', '__proto__', 'constructor'].map(
    make,
  )
  expect(new Set(ids).size).toBe(ids.length)
  expect(ids.every((id) => id.startsWith('heading-') && !/[\s"'<>]/.test(id))).toBe(true)
  expect(ids[0]).toBe('heading-section')
  expect(ids[1]).toBe('heading-section-2')
  expect(ids[2]).toBe('heading-section-2-2')
})

test('a thousand repeated headings retain distinct targets despite reserved suffixes', async () => {
  const tree = await render(
    '[TOC]\n\n## Topic-2\n\n' + Array.from({ length: 1000 }, () => '## Topic').join('\n\n'),
  )
  const headings = elements(tree, (node) => node.tagName === 'h2')
  const ids = headings.map((node) => String(node.properties.id))
  const nav = elements(tree, (node) => node.tagName === 'nav')[0]
  const targets = elements(nav, (node) => node.tagName === 'a').map((node) =>
    String(node.properties.href).slice(1),
  )
  expect(headings).toHaveLength(1001)
  expect(new Set(ids).size).toBe(1001)
  expect(ids.slice(0, 4)).toEqual([
    'heading-topic-2',
    'heading-topic',
    'heading-topic-3',
    'heading-topic-4',
  ])
  expect(ids.at(-1)).toBe('heading-topic-1001')
  expect(targets).toEqual(ids)
})
