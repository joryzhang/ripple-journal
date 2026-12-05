import { test, expect } from '@playwright/test'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Requires an isolated server with a configured public origin')
test.describe.configure({ mode: 'serial' })

const created = new WeakMap<BrowserContext, Set<string>>()
const errors = new WeakMap<Page, string[]>()

async function picture(page: Page, width = 400, height = 1400) {
  const encoded = await page.evaluate(
    ({ width, height }) => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')!
      const gradient = context.createLinearGradient(0, 0, width, height)
      gradient.addColorStop(0, '#bbdccb')
      gradient.addColorStop(1, '#e1f3ff')
      context.fillStyle = gradient
      context.fillRect(0, 0, width, height)
      context.fillStyle = '#1d4236'
      context.font = '26px sans-serif'
      for (let row = 0; row < height; row += 160) {
        context.fillText(`Image row ${row / 160 + 1}`, 20, row + 60)
        context.fillRect(20, row + 80, width - 40, 2)
      }
      return canvas.toDataURL('image/png').split(',')[1]
    },
    { width, height },
  )
  return { name: '长截图.png', mimeType: 'image/png', buffer: Buffer.from(encoded, 'base64') }
}

async function insertPicture(page: Page, width = 400, height = 1400) {
  await page.getByRole('textbox', { name: '文章标题' }).fill(`优雅的图片 ${randomUUID()}`)
  await page.getByTestId('visual-editor').fill('图片前后的文字仍然可以自由编辑。')
  await page.getByLabel('选择正文图片').setInputFiles(await picture(page, width, height))
  const image = page.locator('.tiptap img:not(.ProseMirror-separator)')
  await expect(image).toHaveCount(1)
  await expect(image).toHaveJSProperty('naturalWidth', width)
  return image
}

async function compactImage(image: Locator) {
  const measured = await image.evaluate((element: HTMLImageElement) => {
    const rect = element.getBoundingClientRect()
    const container = element.closest('.tiptap, .prose')!.getBoundingClientRect()
    return {
      width: rect.width,
      height: rect.height,
      ratio: element.naturalWidth / element.naturalHeight,
      left: rect.left,
      containerLeft: container.left,
      viewport: { width: innerWidth, height: innerHeight },
    }
  })
  expect(measured.width).toBeGreaterThan(0)
  expect(measured.height).toBeGreaterThan(0)
  expect(measured.width).toBeLessThanOrEqual(Math.min(560, measured.viewport.width) + 1)
  expect(measured.height).toBeLessThanOrEqual(Math.min(460, measured.viewport.height * 0.6) + 1)
  expect(measured.width / measured.height).toBeCloseTo(measured.ratio, 2)
  expect(Math.abs(measured.left - measured.containerLeft)).toBeLessThan(2)
}

function viewer(page: Page) {
  return page.getByRole('dialog', { name: '查看图片', exact: true })
}

test.beforeEach(async ({ page, context, baseURL }) => {
  // Temporary posts must never be created against real user data.
  expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname)
  expect(['localhost', '127.0.0.1']).toContain(new URL(publicBase!).hostname)
  const response = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: { username: 'editor', password: process.env.RIPPLE_TEST_PASSWORD },
  })
  expect(response.status()).toBe(200)
  const ids = new Set<string>()
  created.set(context, ids)
  page.on('response', (response) => {
    if (response.ok() && response.request().method() === 'PUT') {
      const id = new URL(response.url()).pathname.match(/^\/api\/posts\/([^/]+)$/)?.[1]
      if (id) ids.add(id)
    }
  })
  const runtimeErrors: string[] = []
  errors.set(page, runtimeErrors)
  page.on('pageerror', (error) => runtimeErrors.push(error.message))
  await page.goto('/write')
})

test.afterEach(async ({ context, page, baseURL }) => {
  for (const id of created.get(context) || []) {
    const response = await context.request.delete(`/api/posts/${id}`, {
      headers: { Origin: new URL(baseURL!).origin },
    })
    expect(response.status()).toBe(204)
  }
  expect(errors.get(page), 'no browser runtime errors').toEqual([])
})

test('long screenshots stay compact on the left and opening the editor viewer leaves Markdown editable', async ({
  page,
}) => {
  const image = await insertPicture(page)
  const src = await image.getAttribute('src')
  await compactImage(image)
  await page.screenshot({ path: 'artifacts/image-viewer-desktop.png', animations: 'disabled' })
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const before = await page.getByRole('textbox', { name: 'Markdown 源码' }).inputValue()
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
  await image.click()
  await expect(viewer(page)).toBeVisible()
  await expect(viewer(page).getByRole('img')).toHaveAttribute('src', src!)
  await page.keyboard.press('Escape')
  await expect(viewer(page)).toBeHidden()
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const source = page.getByRole('textbox', { name: 'Markdown 源码' })
  await expect(source).toHaveValue(before)
  await source.press('Control+End')
  await source.pressSequentially('\n\nStill editable after viewing.')
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
  await page.reload()
  await expect(page.getByTestId('visual-editor')).toContainText('Still editable after viewing.')
  await expect(image).toHaveAttribute('src', src!)
  await compactImage(image)
})

test('preview supports keyboard opening, all close methods, and natural-size long-image scrolling', async ({
  page,
}) => {
  await insertPicture(page)
  await page.getByRole('button', { name: '预览', exact: true }).click()
  const image = page.locator('.editor-preview img')
  await compactImage(image)
  await image.focus()
  await image.press('Enter')
  await expect(viewer(page)).toBeVisible()
  await expect(viewer(page).getByRole('img')).toHaveClass(/is-loaded/)
  await viewer(page)
    .getByRole('img')
    .evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished))
    })
  const fitted = await viewer(page).getByRole('img').boundingBox()
  expect(fitted!.height).toBeLessThan(1000)
  await viewer(page).getByRole('button', { name: '放大至原始尺寸', exact: true }).click()
  const original = await viewer(page).getByRole('img').boundingBox()
  expect(original!.width).toBeCloseTo(400, 0)
  expect(original!.height).toBeCloseTo(1400, 0)
  const scrollable = await viewer(page)
    .getByRole('img')
    .evaluate((element) => {
      let node = element.parentElement
      while (node && node !== document.documentElement) {
        if (
          node.scrollHeight > node.clientHeight + 100 &&
          /auto|scroll/.test(getComputedStyle(node).overflowY)
        )
          return true
        node = node.parentElement
      }
      return false
    })
  expect(scrollable, 'long original image has a scrollable viewport').toBe(true)
  await viewer(page).getByRole('button', { name: '适应窗口', exact: true }).click()
  await expect(viewer(page)).not.toHaveClass(/is-zoomed/)
  await expect(
    viewer(page).getByRole('button', { name: '放大至原始尺寸', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false')
  await expect
    .poll(async () =>
      Math.abs((await viewer(page).getByRole('img').boundingBox())!.height - fitted!.height),
    )
    .toBeLessThanOrEqual(1)
  await viewer(page).getByRole('button', { name: '关闭图片', exact: true }).click()
  await expect(viewer(page)).toBeHidden()
  await expect(image).toBeFocused()
  await image.press('Space')
  await expect(viewer(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer(page)).toBeHidden()
  await expect(image).toBeFocused()
  await image.click()
  await expect(viewer(page)).toBeVisible()
  await viewer(page).click({ position: { x: 4, y: 4 } })
  await expect(viewer(page)).toBeHidden()
  await expect(image).toBeFocused()
})

test('published public images are compact on the left and open anonymously without changing article content', async ({
  page,
  browser,
}) => {
  await insertPicture(page, 1400, 500)
  const title = await page.getByRole('textbox', { name: '文章标题' }).inputValue()
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await page.getByRole('button', { name: '发布到博客', exact: true }).click()
  await expect(page).toHaveURL(/\/post\//)
  const path = new URL(page.url()).pathname
  const anonymous = await browser.newContext()
  try {
    const reader = await anonymous.newPage()
    await reader.goto(publicBase! + path)
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText(title)
    const image = reader.locator('.reading-prose img')
    await expect(image).toHaveJSProperty('naturalWidth', 1400)
    await compactImage(image)
    await image.focus()
    await image.press('Enter')
    await expect(viewer(reader)).toBeVisible()
    await viewer(reader).getByRole('button', { name: '关闭图片', exact: true }).click()
    await expect(viewer(reader)).toBeHidden()
    await expect(image).toBeFocused()
    await expect(reader.getByRole('link', { name: '编辑文章' })).toHaveCount(0)
    expect((await reader.request.get(publicBase! + '/api/auth/session')).status()).toBe(404)
  } finally {
    await anonymous.close()
  }
})

test('mobile dark reduced-motion preview keeps the full screenshot and viewer inside the viewport', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 375, height: 850 })
  await page.locator('html').evaluate((element) => element.setAttribute('data-theme', 'dark'))
  const image = await insertPicture(page)
  await compactImage(image)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.getByRole('button', { name: '预览', exact: true }).click()
  const previewImage = page.locator('.editor-preview img')
  await compactImage(previewImage)
  await previewImage.click()
  await expect(viewer(page)).toBeVisible()
  const box = await viewer(page).getByRole('img').boundingBox()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.y).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(375)
  expect(box!.y + box!.height).toBeLessThanOrEqual(850)
  expect(box!.width / box!.height).toBeCloseTo(400 / 1400, 2)
  await page.screenshot({ path: 'artifacts/image-viewer-mobile-dark.png', animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(viewer(page)).toBeHidden()
  await expect(previewImage).toBeFocused()
})
