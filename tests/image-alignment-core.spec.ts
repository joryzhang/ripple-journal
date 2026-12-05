import { expect, test } from '@playwright/test'
import { MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import AlignedImage from '../src/aligned-image'
import { decodeImageTitle, encodeImageTitle, normalizeImageAlignment } from '../src/image-alignment'
import type { ImageAlignment } from '../src/image-alignment'

test('image title metadata preserves captions and only accepts supported alignment values', () => {
  expect(decodeImageTitle(undefined)).toEqual({ title: '', alignment: 'left' })
  expect(decodeImageTitle('A caption')).toEqual({ title: 'A caption', alignment: 'left' })
  expect(decodeImageTitle('A caption {align=center}')).toEqual({
    title: 'A caption',
    alignment: 'center',
  })
  expect(decodeImageTitle('{align=right}')).toEqual({ title: '', alignment: 'right' })
  expect(decodeImageTitle('A caption {align=left}')).toEqual({
    title: 'A caption',
    alignment: 'left',
  })
  for (const value of ['justify', 'right;display:none', 'CENTER']) {
    const title = `Caption {align=${value}}`
    expect(decodeImageTitle(title)).toEqual({ title, alignment: 'left' })
    expect(normalizeImageAlignment(value)).toBe('left')
  }
  expect(encodeImageTitle('Caption {align=center}', 'left')).toBe('Caption')
  expect(encodeImageTitle('Caption {align=center}', 'right')).toBe('Caption {align=right}')
  expect(decodeImageTitle('Caption{align=center}')).toEqual({
    title: 'Caption{align=center}',
    alignment: 'left',
  })
  expect(decodeImageTitle(encodeImageTitle('Caption  ', 'center'))).toEqual({
    title: 'Caption  ',
    alignment: 'center',
  })
})

for (const alignment of ['left', 'center', 'right'] as ImageAlignment[]) {
  test(`${alignment} alignment survives repeated Markdown mode roundtrips`, () => {
    const manager = new MarkdownManager({ extensions: [StarterKit, AlignedImage] })
    const attributes = {
      src: '/media/012345678901234567890123456789012345678901234567.webp',
      alt: 'A [diagram] with *stars* and \\ paths',
      title: 'A "quoted" caption with \\ paths',
      alignment,
    }
    let markdown = manager.serialize({
      type: 'doc',
      content: [{ type: 'image', attrs: attributes }],
    })
    for (let iteration = 0; iteration < 3; iteration++) {
      const document = manager.parse(markdown)
      const image = document.content?.find((node) => node.type === 'image')
      expect(image?.attrs).toEqual(attributes)
      markdown = manager.serialize(document)
    }
    expect(markdown.includes('{align=')).toBe(alignment !== 'left')
  })
}

test('old images and captions retain default left alignment', () => {
  const manager = new MarkdownManager({ extensions: [StarterKit, AlignedImage] })
  const markdown = '![Old picture](/media/old.webp "Original caption")'
  const document = manager.parse(markdown)
  expect(document.content?.[0].attrs).toMatchObject({
    src: '/media/old.webp',
    alt: 'Old picture',
    title: 'Original caption',
    alignment: 'left',
  })
  expect(manager.serialize(document)).toBe(markdown)
})

test('Markdown image destinations containing spaces and parentheses retain their source', () => {
  const manager = new MarkdownManager({ extensions: [StarterKit, AlignedImage] })
  const src = 'https://example.test/a (diagram).png'
  const markdown = manager.serialize({
    type: 'doc',
    content: [{ type: 'image', attrs: { src, alt: 'Diagram', alignment: 'right' } }],
  })
  expect(manager.parse(markdown).content?.[0].attrs).toMatchObject({ src, alignment: 'right' })
})
