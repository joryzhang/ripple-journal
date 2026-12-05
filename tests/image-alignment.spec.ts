import { test, expect } from '@playwright/test'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Requires an isolated server with a configured public origin')
test.describe.configure({ mode: 'serial' })

type Alignment = 'left' | 'center' | 'right'
const labels: Record<Alignment, string> = {
  left: '图片居左',
  center: '图片居中',
  right: '图片居右',
}
const created = new WeakMap<BrowserContext, Set<string>>()
const errors = new WeakMap<Page, string[]>()
const images = (page: Page) => page.locator('.tiptap img:not(.ProseMirror-separator)')
const viewer = (page: Page) => page.getByRole('dialog', { name: '查看图片', exact: true })

async function picture(page: Page) {
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 400
    canvas.height = 1400
    const context = canvas.getContext('2d')!
    const gradient = context.createLinearGradient(0, 0, 400, 1400)
    gradient.addColorStop(0, '#bbdccb')
    gradient.addColorStop(1, '#e1f3ff')
    context.fillStyle = gradient
    context.fillRect(0, 0, 400, 1400)
    context.fillStyle = '#1d4236'
    context.font = '26px sans-serif'
    for (let row = 0; row < 1400; row += 160) {
      context.fillText(`A quiet image ${row / 160 + 1}`, 20, row + 60)
    }
    return canvas.toDataURL('image/png').split(',')[1]
  })
  return { name: '对齐测试.png', mimeType: 'image/png', buffer: Buffer.from(encoded, 'base64') }
}

async function insertPicture(page: Page) {
  await page.getByRole('textbox', { name: '文章标题' }).fill(`图片对齐 ${randomUUID()}`)
  await page.getByTestId('visual-editor').fill('文字与图片都需要呼吸的空间。')
  await page.getByLabel('选择正文图片').setInputFiles(await picture(page))
  const image = images(page).first()
  await expect(images(page)).toHaveCount(1)
  await expect(image).toHaveJSProperty('naturalWidth', 400)
  return (await image.getAttribute('src'))!
}

async function sourceContent(page: Page, content?: string) {
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const source = page.getByRole('textbox', { name: 'Markdown 源码' })
  if (content !== undefined) await source.fill(content)
  return source
}

async function visualMode(page: Page) {
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
}

async function expectAlignment(image: Locator, alignment: Alignment) {
  await expect(image).toHaveJSProperty('complete', true)
  await expect
    .poll(() =>
      image.evaluate((element: HTMLImageElement, align) => {
        const box = element.getBoundingClientRect()
        const parent = element.closest('.tiptap, .prose')!
        const bounds = parent.getBoundingClientRect()
        const style = getComputedStyle(parent)
        const left = bounds.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
        const right =
          bounds.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)
        const expected =
          align === 'left'
            ? left
            : align === 'right'
              ? right - box.width
              : (left + right - box.width) / 2
        return Math.abs(box.left - expected)
      }, alignment),
    )
    .toBeLessThan(2)
}

async function alignImage(page: Page, image: Locator, alignment: Alignment) {
  await image.click()
  await expect(viewer(page)).toBeVisible()
  const toolbar = viewer(page).getByRole('toolbar', { name: '图片对齐', exact: true })
  await expect(toolbar).toBeVisible()
  const button = toolbar.getByRole('button', { name: labels[alignment], exact: true })
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await viewer(page).getByRole('button', { name: '关闭图片', exact: true }).click()
  await expect(viewer(page)).toBeHidden()
  await expectAlignment(image, alignment)
}

test.beforeEach(async ({ page, context, baseURL }) => {
  // This suite creates disposable articles, so it must never target production storage.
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

test('new uploads and existing Markdown images start on the left and all three choices remain available', async ({
  page,
}) => {
  const src = await insertPicture(page)
  const image = images(page).first()
  await expectAlignment(image, 'left')
  await image.click()
  const toolbar = viewer(page).getByRole('toolbar', { name: '图片对齐', exact: true })
  await expect(toolbar.getByRole('button', { name: '图片居左', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(toolbar.getByRole('button')).toHaveCount(3)
  await page.keyboard.press('Escape')
  // Reopen without waiting: ProseMirror must handle its double/triple-click
  // classification even when modal clicks occur outside the editor.
  for (let reopen = 0; reopen < 2; reopen++) {
    await image.click()
    await expect(viewer(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(viewer(page)).toBeHidden()
  }
  await sourceContent(page, `前面的文字。\n\n![之前插入的图片](${src})\n\n后面的文字。`)
  await visualMode(page)
  await expectAlignment(image, 'left')
  for (const alignment of ['center', 'right', 'left'] as const)
    await alignImage(page, image, alignment)
  await image.click()
  await page.screenshot({
    path: 'artifacts/image-alignment-desktop-viewer.png',
    animations: 'disabled',
  })
  await page.keyboard.press('Escape')
  const source = await sourceContent(page)
  await expect(source).toHaveValue(/前面的文字。/)
  await expect(source).toHaveValue(/后面的文字。/)
  expect(await source.inputValue()).not.toContain('{align=')
})

test('duplicate image URLs align independently and each change can be undone and redone', async ({
  page,
}) => {
  const src = await insertPicture(page)
  await sourceContent(page, `![同一张图片](${src})\n\n中间的文字。\n\n![同一张图片](${src})`)
  await visualMode(page)
  const first = images(page).nth(0)
  const second = images(page).nth(1)
  await expect(images(page)).toHaveCount(2)
  await alignImage(page, second, 'center')
  await expectAlignment(first, 'left')
  await alignImage(page, first, 'right')
  await expectAlignment(second, 'center')
  await page
    .getByRole('toolbar', { name: '文字格式', exact: true })
    .getByRole('button', { name: '撤销', exact: true })
    .click()
  await expectAlignment(first, 'left')
  await expectAlignment(second, 'center')
  await page
    .getByRole('toolbar', { name: '文字格式', exact: true })
    .getByRole('button', { name: '重做', exact: true })
    .click()
  await expectAlignment(first, 'right')
  await expectAlignment(second, 'center')
  await expect(page.getByTestId('visual-editor')).toContainText('中间的文字。')
})

test('alignment and image captions survive Markdown export, local recovery, preview and anonymous publication', async ({
  page,
  browser,
}) => {
  const src = await insertPicture(page)
  const title = await page.getByRole('textbox', { name: '文章标题' }).inputValue()
  await sourceContent(page, `一张有说明的图片。\n\n![图片说明](${src} "A caption with (detail)")`)
  await visualMode(page)
  await alignImage(page, images(page).first(), 'center')
  const source = await sourceContent(page)
  const markdown = await source.inputValue()
  expect(markdown).toContain('A caption with (detail)')
  expect(markdown).toContain('{align=center}')
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click()
  const download = await downloading
  const exported = await readFile((await download.path())!, 'utf8')
  expect(exported).toContain(`# ${title}\n\n`)
  expect(exported).toContain(new URL(src, publicBase!).href)
  expect(exported).toContain('A caption with (detail)')
  expect(exported).toContain('{align=center}')
  expect(exported).not.toContain('](/media/')
  await visualMode(page)
  await page.reload()
  await expectAlignment(images(page).first(), 'center')
  await expect(images(page).first()).toHaveAttribute('title', 'A caption with (detail)')
  await page.getByRole('button', { name: '预览', exact: true }).click()
  const preview = page.locator('.editor-preview img')
  await expectAlignment(preview, 'center')
  await expect(preview).toHaveAttribute('title', 'A caption with (detail)')
  await preview.click()
  await expect(viewer(page)).toBeVisible()
  await expect(viewer(page).getByRole('toolbar', { name: '图片对齐', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await visualMode(page)
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await page.getByRole('button', { name: '发布到博客', exact: true }).click()
  await expect(page).toHaveURL(/\/post\//)
  const anonymous = await browser.newContext()
  try {
    const reader = await anonymous.newPage()
    await reader.goto(publicBase! + new URL(page.url()).pathname)
    const image = reader.locator('.reading-prose img')
    await expect(image).toHaveJSProperty('naturalWidth', 400)
    await expectAlignment(image, 'center')
    await expect(image).toHaveAttribute('title', 'A caption with (detail)')
    await image.click()
    await expect(viewer(reader)).toBeVisible()
    await expect(
      viewer(reader).getByRole('toolbar', { name: '图片对齐', exact: true }),
    ).toHaveCount(0)
    await reader.keyboard.press('Escape')
    await expect(image).toBeFocused()
  } finally {
    await anonymous.close()
  }
})

test('alignment controls work with the keyboard on a narrow screen without overflowing or changing the image viewer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 850 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('html').evaluate((element) => element.setAttribute('data-theme', 'dark'))
  await insertPicture(page)
  const image = images(page).first()
  await image.click()
  const dialog = viewer(page)
  const toolbar = dialog.getByRole('toolbar', { name: '图片对齐', exact: true })
  const center = toolbar.getByRole('button', { name: '图片居中', exact: true })
  await center.focus()
  await center.press('Enter')
  await expect(center).toHaveAttribute('aria-pressed', 'true')
  const right = toolbar.getByRole('button', { name: '图片居右', exact: true })
  await right.focus()
  await right.press('Space')
  await expect(right).toHaveAttribute('aria-pressed', 'true')
  const bounds = await toolbar.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375)
  await dialog.getByRole('button', { name: '放大至原始尺寸', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '适应窗口', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await center.focus()
  await center.press('Enter')
  await expect(center).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: '适应窗口', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await right.focus()
  await right.press('Space')
  await expect(right).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('button', { name: '适应窗口', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.screenshot({
    path: 'artifacts/image-alignment-mobile-viewer.png',
    animations: 'disabled',
  })
  await page.keyboard.press('Escape')
  await expectAlignment(image, 'right')
  const contextual = page.getByRole('toolbar', { name: '图片对齐', exact: true })
  await contextual.getByRole('button', { name: '图片居左', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expectAlignment(image, 'left')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.screenshot({ path: 'artifacts/image-alignment-mobile.png', animations: 'disabled' })
  await page.getByRole('button', { name: '预览', exact: true }).click()
  await expectAlignment(page.locator('.editor-preview img'), 'left')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
})
