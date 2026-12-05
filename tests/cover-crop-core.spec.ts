import { expect, test } from '@playwright/test'
import { calculateCoverCrop, COVER_ASPECT_RATIO, normalizeCoverCrop } from '../src/cover-crop'
import { samePostContent } from '../src/posts-client'
import type { Post } from '../src/data'

test('cover framing defaults safely and bounds position and zoom', () => {
  expect(normalizeCoverCrop()).toEqual({ x: 0.5, y: 0.5, zoom: 1 })
  expect(normalizeCoverCrop({ x: -2, y: 5, zoom: 99 })).toEqual({ x: 0, y: 1, zoom: 4 })
  expect(normalizeCoverCrop({ x: NaN, y: Infinity, zoom: -1 })).toEqual({
    x: 0.5,
    y: 0.5,
    zoom: 1,
  })
})

test('portrait and landscape sources fill a 16:9 frame at each edge without empty areas', () => {
  for (const [width, height] of [
    [900, 1600],
    [2400, 900],
    [1600, 900],
  ]) {
    for (const zoom of [1, 2, 4]) {
      for (const x of [0, 0.5, 1]) {
        for (const y of [0, 0.5, 1]) {
          const area = calculateCoverCrop(width, height, { x, y, zoom })
          expect(area.width / area.height).toBeCloseTo(COVER_ASPECT_RATIO)
          expect(area.x).toBeGreaterThanOrEqual(0)
          expect(area.y).toBeGreaterThanOrEqual(0)
          expect(area.x + area.width).toBeLessThanOrEqual(width + 0.000001)
          expect(area.y + area.height).toBeLessThanOrEqual(height + 0.000001)
          if (x === 0) expect(area.x).toBe(0)
          if (x === 1) expect(area.x + area.width).toBeCloseTo(width)
          if (y === 0) expect(area.y).toBe(0)
          if (y === 1) expect(area.y + area.height).toBeCloseTo(height)
        }
      }
    }
  }
  expect(calculateCoverCrop(1600, 900, { x: 1, y: 1, zoom: 2 })).toEqual({
    x: 800,
    y: 450,
    width: 800,
    height: 450,
  })
})

test('invalid natural dimensions never produce a broken crop', () => {
  for (const [width, height] of [
    [0, 100],
    [100, -1],
    [NaN, 100],
    [100, Infinity],
  ]) {
    expect(() => calculateCoverCrop(width, height, { x: 0.5, y: 0.5, zoom: 1 })).toThrow()
  }
})

test('post conflict comparisons include framing semantically and preserve legacy absence', () => {
  const old: Post = {
    id: 'post',
    title: 'Title',
    excerpt: '',
    content: 'Body',
    category: '生活随笔',
    date: '2026-10-24',
    image: 'data:image/webp;base64,YQ==',
    published: false,
  }
  expect(samePostContent(old, { ...old, coverOriginal: undefined, coverCrop: undefined })).toBe(
    true,
  )
  const framed: Post = {
    ...old,
    coverOriginal: 'data:image/png;base64,Yg==',
    coverCrop: { x: 0.25, y: 0.75, zoom: 2 },
  }
  expect(samePostContent(framed, { ...framed, coverCrop: { zoom: 2, y: 0.75, x: 0.25 } })).toBe(
    true,
  )
  expect(samePostContent(old, framed)).toBe(false)
  expect(samePostContent(framed, { ...framed, coverOriginal: 'data:image/png;base64,Yw==' })).toBe(
    false,
  )
  expect(samePostContent(framed, { ...framed, coverCrop: { ...framed.coverCrop!, x: 0.5 } })).toBe(
    false,
  )
})
