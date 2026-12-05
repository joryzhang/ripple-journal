import { test, expect } from '@playwright/test'
import type { BrowserContext, Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Requires an isolated server with a configured public origin')
test.describe.configure({ mode: 'serial' })

const created = new WeakMap<BrowserContext, Set<string>>()
const runtimeErrors = new WeakMap<Page, string[]>()
const frame = (page: Page) => page.getByRole('group', { name: '封面取景区域', exact: true })
const cropPreview = (page: Page) => page.getByRole('img', { name: '封面取景预览', exact: true })
const preview = (page: Page) => page.getByRole('img', { name: '自选封面预览', exact: true })
const colors = [
  [220, 35, 45],
  [30, 185, 85],
  [30, 80, 225],
] as const

async function bands(orientation: 'tall' | 'wide') {
  const width = orientation === 'tall' ? 600 : 1800
  const height = orientation === 'tall' ? 1800 : 600
  const pixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = colors[Math.floor((orientation === 'tall' ? y : x) / 600)]
      const offset = (y * width + x) * 3
      pixels[offset] = color[0]
      pixels[offset + 1] = color[1]
      pixels[offset + 2] = color[2]
    }
  }
  return {
    name: `${orientation}-取景.png`,
    mimeType: 'image/png',
    buffer: await sharp(pixels, { raw: { width, height, channels: 3 } })
      .png()
      .toBuffer(),
  }
}

async function raster(source: string) {
  const bytes = Buffer.from(source.split(',')[1], 'base64')
  return sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true })
}

async function expectPixel(source: string, color: readonly number[], x = 0.5, y = 0.5) {
  const { data, info } = await raster(source)
  const offset =
    (Math.min(info.height - 1, Math.floor(info.height * y)) * info.width +
      Math.min(info.width - 1, Math.floor(info.width * x))) *
    info.channels
  for (let channel = 0; channel < 3; channel++) {
    expect(Math.abs(data[offset + channel] - color[channel])).toBeLessThanOrEqual(12)
  }
}

async function expectWidescreen(source: string) {
  const { info } = await raster(source)
  expect(Math.abs(info.width / info.height - 16 / 9)).toBeLessThan(0.005)
  expect(info.width).toBeGreaterThanOrEqual(200)
}

async function cropSource(page: Page) {
  await expect(cropPreview(page)).toHaveJSProperty('complete', true)
  await expect(frame(page)).toBeFocused()
  return (await cropPreview(page).getAttribute('src'))!
}

async function applyCrop(page: Page) {
  await page.getByRole('button', { name: '使用此取景', exact: true }).click()
  await expect(frame(page)).toHaveCount(0)
  await expect(preview(page)).toHaveAttribute('src', /^data:image\//)
  await expect(page.getByRole('button', { name: '调整取景', exact: true })).toBeFocused()
  return (await preview(page).getAttribute('src'))!
}

async function cancelCrop(page: Page, existing = true) {
  await page.getByRole('button', { name: '取消取景', exact: true }).click()
  await expect(frame(page)).toHaveCount(0)
  await expect(
    page.getByRole('button', {
      name: existing ? '调整取景' : '上传自己的图片',
      exact: existing,
    }),
  ).toBeFocused()
}

async function upload(page: Page, orientation: 'tall' | 'wide') {
  await page.getByLabel('选择封面图片').setInputFiles(await bands(orientation))
  await expect(frame(page)).toBeVisible()
  const zoom = page.getByRole('slider', { name: '封面缩放', exact: true })
  await expect(zoom).toBeEnabled()
  await expect(zoom).toHaveValue('1')
  await expect(page.getByRole('button', { name: '请先确认封面取景', exact: true })).toBeDisabled()
  return cropSource(page)
}

async function doubleZoom(page: Page) {
  const zoom = page.getByRole('slider', { name: '封面缩放', exact: true })
  await zoom.focus()
  await zoom.press('Home')
  for (let step = 0; step < 100; step++) await zoom.press('ArrowRight')
  await expect(zoom).toHaveValue('2')
}

async function openPublish(page: Page, updating = false) {
  await page.getByRole('button', { name: updating ? '更新文章' : '发布文章', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '发布文章', exact: true })).toBeVisible()
}

async function savedDraft(page: Page) {
  return page.evaluate(() => {
    const active = localStorage.getItem('ripple.active-draft.v1')
    return JSON.parse(localStorage.getItem('ripple.drafts.v1') || '[]').find(
      (draft: { id: string }) => draft.id === active,
    )
  })
}

test.beforeEach(async ({ page, context, baseURL }) => {
  // Every mutation in this suite is restricted to disposable localhost storage.
  expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname)
  expect(['localhost', '127.0.0.1']).toContain(new URL(publicBase!).hostname)
  const login = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: { username: 'editor', password: process.env.RIPPLE_TEST_PASSWORD },
  })
  expect(login.status()).toBe(200)
  const ids = new Set<string>()
  created.set(context, ids)
  page.on('response', (response) => {
    if (response.ok() && response.request().method() === 'PUT') {
      const id = new URL(response.url()).pathname.match(/^\/api\/posts\/([^/]+)$/)?.[1]
      if (id) ids.add(id)
    }
  })
  const errors: string[] = []
  runtimeErrors.set(page, errors)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/write')
  await page.getByRole('textbox', { name: '文章标题' }).fill(`封面取景 ${randomUUID()}`)
  await page.getByTestId('visual-editor').fill('让读者看见选定的风景。')
  await openPublish(page)
})

test.afterEach(async ({ context, page, baseURL }) => {
  for (const id of created.get(context) || []) {
    const response = await context.request.delete(`/api/posts/${id}`, {
      headers: { Origin: new URL(baseURL!).origin },
    })
    expect(response.status()).toBe(204)
  }
  expect(runtimeErrors.get(page), 'no browser runtime errors').toEqual([])
})

test('dragging a tall image produces the chosen pixels in a real 16:9 cover', async ({ page }) => {
  const original = await upload(page, 'tall')
  await cancelCrop(page, false)
  await upload(page, 'tall')
  const bounds = (await frame(page).boundingBox())!
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height * 3)
  await page.mouse.up()
  const selected = await applyCrop(page)
  await expectWidescreen(selected)
  await expectPixel(selected, colors[0])
  expect(selected).not.toBe(original)
  const draft = await savedDraft(page)
  expect(draft.coverOriginal).toBe(original)
  expect(draft.coverCrop).toEqual(expect.objectContaining({ zoom: 1 }))
  await page.getByRole('button', { name: '调整取景', exact: true }).click()
  expect(await cropSource(page)).toBe(original)
  await page.getByRole('button', { name: '重置取景', exact: true }).click()
  const centered = await applyCrop(page)
  await expectPixel(centered, colors[1])
})

test('zoom changes the actual crop and cancel preserves the previous cover and saved framing', async ({
  page,
}) => {
  const original = await upload(page, 'wide')
  const centered = await applyCrop(page)
  await expectPixel(centered, colors[0], 0.05)
  await expectPixel(centered, colors[2], 0.95)
  await page.getByRole('button', { name: '调整取景', exact: true }).click()
  await doubleZoom(page)
  const zoomed = await applyCrop(page)
  await expectWidescreen(zoomed)
  await expectPixel(zoomed, colors[1], 0.05)
  await expectPixel(zoomed, colors[1], 0.95)
  expect(zoomed).not.toBe(centered)
  await upload(page, 'tall')
  await cancelCrop(page)
  await expect(preview(page)).toHaveAttribute('src', zoomed)
  await page.getByRole('button', { name: '调整取景', exact: true }).click()
  await expect(page.getByRole('slider', { name: '封面缩放', exact: true })).toHaveValue('2')
  await frame(page).focus()
  for (let step = 0; step < 10; step++) await page.keyboard.press('Shift+ArrowRight')
  await cancelCrop(page)
  await expect(preview(page)).toHaveAttribute('src', zoomed)
  await page.reload()
  await openPublish(page)
  await page.getByRole('button', { name: '调整取景', exact: true }).click()
  expect(await cropSource(page)).toBe(original)
  await expect(page.getByRole('slider', { name: '封面缩放', exact: true })).toHaveValue('2')
  const unchanged = await applyCrop(page)
  await expectPixel(unchanged, colors[1], 0.05)
  await expectPixel(unchanged, colors[1], 0.95)
})

test('published and anonymous covers match the crop, and server editing retains the original source', async ({
  page,
  context,
  browser,
}) => {
  const original = await upload(page, 'tall')
  await frame(page).focus()
  for (let step = 0; step < 10; step++) await page.keyboard.press('Shift+ArrowUp')
  const selected = await applyCrop(page)
  await expectPixel(selected, colors[2])
  await page.getByRole('button', { name: '发布到博客', exact: true }).click()
  await expect(page).toHaveURL(/\/post\//)
  await expect(page.locator('.article-cover')).toHaveAttribute('src', selected)
  const path = new URL(page.url()).pathname
  const id = path.split('/').at(-1)!
  const response = await context.request.get(`/api/posts/${id}`)
  const { post } = await response.json()
  expect(post.image).toBe(selected)
  expect(post.coverOriginal).toBe(original)
  expect(post.coverCrop).toEqual(expect.objectContaining({ zoom: 1 }))

  const anonymous = await browser.newContext()
  try {
    const reader = await anonymous.newPage()
    await reader.goto(publicBase! + path)
    await expect(reader.locator('.article-cover')).toHaveAttribute('src', selected)
    await reader.goto(publicBase!)
    const card = reader
      .locator(`a[href="${path}"]`)
      .filter({ has: reader.locator('img') })
      .first()
    await expect(card.locator('img')).toHaveAttribute('src', selected)
  } finally {
    await anonymous.close()
  }

  // Remove the local draft to prove that the edit restores server metadata.
  await page.evaluate(() => {
    localStorage.removeItem('ripple.drafts.v1')
    localStorage.removeItem('ripple.active-draft.v1')
  })
  await page.reload()
  await page.getByRole('link', { name: '编辑文章', exact: true }).click()
  await openPublish(page, true)
  await page.getByRole('button', { name: '调整取景', exact: true }).click()
  expect(await cropSource(page)).toBe(original)
  await page.getByRole('button', { name: '重置取景', exact: true }).click()
  const reset = await applyCrop(page)
  await expectPixel(reset, colors[1])
  await page.getByRole('button', { name: '保存并更新文章', exact: true }).click()
  await expect(page.locator('.article-cover')).toHaveAttribute('src', reset)
})

test('failed draft storage keeps the old image and crop and allows retrying the same upload', async ({
  page,
}) => {
  const original = await upload(page, 'tall')
  const previous = await applyCrop(page)
  const before = await savedDraft(page)
  await upload(page, 'wide')
  await doubleZoom(page)
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'ripple.drafts.v1') {
        Storage.prototype.setItem = setItem
        throw new DOMException('Storage full', 'QuotaExceededError')
      }
      return setItem.call(this, key, value)
    }
  })
  await page.getByRole('button', { name: '使用此取景', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('原封面已保留')
  const after = await savedDraft(page)
  expect(after.image).toBe(previous)
  expect(after.coverOriginal).toBe(original)
  expect(after.coverCrop).toEqual(before.coverCrop)
  await page.reload()
  await openPublish(page)
  await expect(preview(page)).toHaveAttribute('src', previous)
  await upload(page, 'wide')
  const replacement = await applyCrop(page)
  expect(replacement).not.toBe(previous)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('mobile touch panning and keyboard framing remain accessible without horizontal overflow', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 375, height: 850 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await upload(page, 'tall')
  await frame(page).scrollIntoViewIfNeeded()
  const bounds = (await frame(page).boundingBox())!
  expect(Math.abs(bounds.width / bounds.height - 16 / 9)).toBeLessThan(0.03)
  const touch = await context.newCDPSession(page)
  const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [point],
  })
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: point.x, y: point.y + bounds.height * 3 }],
  })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  const touched = await applyCrop(page)
  await expectPixel(touched, colors[0])
  await page.getByRole('button', { name: '调整取景', exact: true }).click()
  const slider = page.getByRole('slider', { name: '封面缩放', exact: true })
  await slider.focus()
  await slider.press('ArrowRight')
  await expect(slider).toHaveValue('1.01')
  await frame(page).focus()
  for (let step = 0; step < 10; step++) await page.keyboard.press('Shift+ArrowUp')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.screenshot({ path: 'artifacts/cover-crop-mobile.png', animations: 'disabled' })
  const keyboardSelected = await applyCrop(page)
  await expectPixel(keyboardSelected, colors[2])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
})
