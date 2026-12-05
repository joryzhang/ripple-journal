import { test, expect } from '@playwright/test'
import type { BrowserContext, Locator, Page, Route } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Requires an isolated server with a configured public origin')
test.describe.configure({ mode: 'serial' })

type Picture = { name: string; mimeType: string; buffer: Buffer }
const created = new WeakMap<BrowserContext, Set<string>>()
const runtimeErrors = new WeakMap<Page, string[]>()

async function picture(page: Page, name = '截图.png', hue = 165): Promise<Picture> {
  const encoded = await page.evaluate((color) => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 400
    const context = canvas.getContext('2d')!
    const gradient = context.createLinearGradient(0, 0, 640, 400)
    gradient.addColorStop(0, `hsl(${color} 50% 80%)`)
    gradient.addColorStop(1, '#f5fcff')
    context.fillStyle = gradient
    context.fillRect(0, 0, 640, 400)
    context.fillStyle = '#17352d'
    context.font = '32px sans-serif'
    context.fillText('A clear image, inside Markdown', 35, 190)
    return canvas.toDataURL('image/png').split(',')[1]
  }, hue)
  return { name, mimeType: 'image/png', buffer: Buffer.from(encoded, 'base64') }
}

async function transfer(
  target: Locator,
  kind: 'paste' | 'drop',
  files: Picture[],
  point?: { x: number; y: number },
) {
  await target.evaluate(
    (element, payload) => {
      const transfer = new DataTransfer()
      for (const file of payload.files) {
        const bytes = Uint8Array.from(atob(file.base64), (character) => character.charCodeAt(0))
        transfer.items.add(new File([bytes], file.name, { type: file.mimeType }))
      }
      const bounds = element.getBoundingClientRect()
      const event =
        payload.kind === 'paste'
          ? new ClipboardEvent('paste', {
              clipboardData: transfer,
              bubbles: true,
              cancelable: true,
            })
          : new DragEvent('drop', {
              dataTransfer: transfer,
              bubbles: true,
              cancelable: true,
              clientX: payload.point?.x ?? bounds.left + Math.min(50, bounds.width / 2),
              clientY: payload.point?.y ?? bounds.top + Math.min(20, bounds.height / 2),
            })
      element.dispatchEvent(event)
    },
    {
      kind,
      point,
      files: files.map(({ name, mimeType, buffer }) => ({
        name,
        mimeType,
        base64: buffer.toString('base64'),
      })),
    },
  )
}

// Hold a real upload at the network boundary, so edits happen before the saved URL arrives.
async function holdUpload(page: Page) {
  let release!: () => void
  let started!: () => void
  let finished!: () => void
  const ready = new Promise<void>((resolve) => (started = resolve))
  const gate = new Promise<void>((resolve) => (release = resolve))
  const settled = new Promise<void>((resolve) => (finished = resolve))
  const handler = async (route: Route) => {
    started()
    await gate
    try {
      await route.continue()
    } catch {
      // Switching drafts is expected to abort the pending request.
    } finally {
      finished()
    }
  }
  await page.route('**/api/images', handler)
  return { ready, release, settled }
}

test.beforeEach(async ({ page, context, baseURL }) => {
  // This suite publishes temporary articles and must never target production data.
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
    if (response.request().method() === 'PUT' && response.ok()) {
      const id = new URL(response.url()).pathname.match(/^\/api\/posts\/([^/]+)$/)?.[1]
      if (id) ids.add(id)
    }
  })
  const errors: string[] = []
  runtimeErrors.set(page, errors)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/write')
})

test.afterEach(async ({ context, page, baseURL }) => {
  for (const id of created.get(context) || []) {
    const response = await context.request.delete(`/api/posts/${id}`, {
      headers: { Origin: new URL(baseURL!).origin },
    })
    expect(response.status(), 'remove only this test’s article').toBe(204)
  }
  expect(runtimeErrors.get(page), 'no browser runtime errors').toEqual([])
})

test('a pasted screenshot survives Markdown, preview, recovery and anonymous publication', async ({
  page,
  browser,
}) => {
  const title = `正文图片 ${randomUUID()}`
  await page.getByRole('textbox', { name: '文章标题' }).fill(title)
  const visual = page.getByTestId('visual-editor')
  await visual.fill('把截图留在文字之间。')
  await visual.press('End')
  await transfer(visual, 'paste', [await picture(page)])
  const image = page.locator('.tiptap img:not(.ProseMirror-separator)')
  await expect(image).toHaveCount(1)
  const source = await image.getAttribute('src')
  expect(source).toMatch(/^\/media\/[a-f0-9]+\.webp$/)
  await expect(image).toHaveJSProperty('naturalWidth', 640)
  await page.screenshot({
    path: 'artifacts/inline-images-desktop.png',
    fullPage: true,
    animations: 'disabled',
  })
  const theme = await page.locator('html').getAttribute('data-theme')
  await page.locator('html').evaluate((element) => element.setAttribute('data-theme', 'dark'))
  await page.screenshot({
    path: 'artifacts/inline-images-dark.png',
    fullPage: true,
    animations: 'disabled',
  })
  await page.locator('html').evaluate((element, original) => {
    if (original === null) element.removeAttribute('data-theme')
    else element.setAttribute('data-theme', original)
  }, theme)
  await page.setViewportSize({ width: 375, height: 850 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.screenshot({
    path: 'artifacts/inline-images-mobile.png',
    fullPage: true,
    animations: 'disabled',
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Markdown 源码' })).toHaveValue(
    new RegExp(`!\\[[^\\]]*\\]\\(${source!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`),
  )
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click()
  const downloaded = await downloading
  const exported = await readFile((await downloaded.path())!, 'utf8')
  expect(exported).toContain(`# ${title}\n\n`)
  expect(exported).toContain(`](${new URL(source!, publicBase!).href})`)
  expect(exported).not.toContain('](/media/')
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
  await expect(image).toHaveAttribute('src', source!)
  await page.getByRole('button', { name: '预览', exact: true }).click()
  await expect(page.locator('.editor-preview img')).toHaveAttribute('src', source!)
  await expect(page.locator('.editor-preview img')).toHaveJSProperty('naturalWidth', 640)
  await page.reload()
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue(title)
  await expect(image).toHaveAttribute('src', source!)
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await page.getByRole('button', { name: '发布到博客', exact: true }).click()
  await expect(page).toHaveURL(/\/post\//)
  const readerContext = await browser.newContext()
  try {
    const reader = await readerContext.newPage()
    await reader.goto(publicBase! + new URL(page.url()).pathname)
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText(title)
    await expect(reader.locator('.reading-prose img')).toHaveAttribute('src', source!)
    await expect(reader.locator('.reading-prose img')).toHaveJSProperty('naturalWidth', 640)
    const asset = await reader.request.get(publicBase! + source)
    expect(asset.status()).toBe(200)
    expect(asset.headers()['content-type']).toContain('image/webp')
    await expect(reader.getByRole('link', { name: '编辑文章' })).toHaveCount(0)
  } finally {
    await readerContext.close()
  }
})

test('source paste replaces the captured selection and preserves typing during upload', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const source = page.getByRole('textbox', { name: 'Markdown 源码' })
  await source.fill('LEFT TARGET RIGHT')
  await source.evaluate((element: HTMLTextAreaElement) => {
    element.focus()
    element.setSelectionRange(5, 11)
  })
  const held = await holdUpload(page)
  try {
    await transfer(source, 'paste', [await picture(page, '选择区.png')])
    await held.ready
    await expect(page.getByText(/正在上传/).first()).toBeVisible()
    await source.press('Control+End')
    await source.pressSequentially('|still writing|')
    held.release()
    await expect(source).toHaveValue(
      /LEFT [\s\S]*!\[[^\]]*\]\(\/media\/[^)]+\)[\s\S]* RIGHT\|still writing\|/,
    )
    expect(await source.inputValue()).not.toContain('TARGET')
    await page.getByRole('button', { name: '即时排版', exact: true }).click()
    await expect(page.locator('.tiptap img:not(.ProseMirror-separator)')).toHaveCount(1)
    await expect(page.locator('.tiptap')).toContainText('|still writing|')
  } finally {
    held.release()
  }
})

test('visual paste tracks the original cursor while subsequent edits move its position', async ({
  page,
}) => {
  const visual = page.getByTestId('visual-editor')
  await visual.fill('LEFT RIGHT')
  await visual.evaluate((element) => {
    const text = element.querySelector('p')!.firstChild!
    const selection = window.getSelection()!
    selection.setBaseAndExtent(text, 5, text, 5)
    ;(element as HTMLElement).focus()
  })
  const held = await holdUpload(page)
  try {
    await transfer(visual, 'paste', [await picture(page, '位置.png')])
    await held.ready
    // Set the next edit's cursor explicitly: this test exercises the upload
    // bookmark mapping, independent of native Home navigation around its widget.
    await visual.evaluate((element) => {
      const text = element.querySelector('p')!.firstChild!
      ;(element as HTMLElement).focus()
      window.getSelection()!.setBaseAndExtent(text, 0, text, 0)
    })
    await expect
      .poll(() =>
        visual.evaluate((element) => {
          const selection = window.getSelection()!
          return (
            selection.anchorNode === element.querySelector('p')!.firstChild &&
            selection.anchorOffset === 0 &&
            selection.isCollapsed
          )
        }),
      )
      .toBe(true)
    await visual.pressSequentially('LATE ')
    held.release()
    await expect(page.locator('.tiptap img:not(.ProseMirror-separator)')).toHaveCount(1)
    await page.getByRole('button', { name: 'Markdown', exact: true }).click()
    const value = await page.getByRole('textbox', { name: 'Markdown 源码' }).inputValue()
    expect(value.indexOf('LATE LEFT')).toBeGreaterThanOrEqual(0)
    expect(value.indexOf('![')).toBeGreaterThan(value.indexOf('LATE LEFT'))
    expect(value.indexOf('RIGHT')).toBeGreaterThan(value.indexOf('!['))
  } finally {
    held.release()
  }
})

test('toolbar accepts multiple files and Markdown drag-and-drop inserts durable image links', async ({
  page,
}) => {
  const first = await picture(page, '第一张.png', 160)
  const second = await picture(page, '第二张.png', 210)
  const chooser = page.getByLabel('选择正文图片')
  await expect(chooser).toHaveAttribute('multiple', '')
  await page.getByRole('button', { name: '插入图片', exact: true }).click()
  await chooser.setInputFiles([first, second])
  await expect(page.locator('.tiptap img:not(.ProseMirror-separator)')).toHaveCount(2)
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const source = page.getByRole('textbox', { name: 'Markdown 源码' })
  await source.fill((await source.inputValue()) + '\n\n')
  await source.press('Control+End')
  const endPoint = await source.evaluate((element: HTMLTextAreaElement) => {
    const bounds = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return {
      x: bounds.left + parseFloat(style.paddingLeft) + 1,
      y: bounds.bottom - parseFloat(style.paddingBottom) - parseFloat(style.lineHeight) / 2,
    }
  })
  await transfer(source, 'drop', [await picture(page, '拖进来的.png', 180)], endPoint)
  await expect(source).toHaveValue(/拖进来的/)
  expect((await source.inputValue()).match(/!\[/g)).toHaveLength(3)
  await page.getByRole('button', { name: '插入图片', exact: true }).click()
  await chooser.setInputFiles(await picture(page, '源码选图.png', 190))
  await expect(source).toHaveValue(/源码选图/)
  expect((await source.inputValue()).match(/!\[/g)).toHaveLength(4)
  await page.getByRole('button', { name: '预览', exact: true }).click()
  await expect(page.locator('.editor-preview img')).toHaveCount(4)
  for (const image of await page.locator('.editor-preview img').all()) {
    await expect(image).toHaveJSProperty('naturalWidth', 640)
  }
})

test('visual drag-and-drop inserts an image without losing the existing text', async ({ page }) => {
  const visual = page.getByTestId('visual-editor')
  await visual.fill('拖入照片后，这句话也应保留。')
  await transfer(visual, 'drop', [await picture(page, '照片.png')])
  await expect(page.locator('.tiptap img:not(.ProseMirror-separator)')).toHaveCount(1)
  await expect(visual).toContainText('拖入照片后，这句话也应保留。')
  await expect(page.locator('.tiptap img:not(.ProseMirror-separator)')).toHaveJSProperty(
    'naturalWidth',
    640,
  )
})

test('source drop follows the pointer and keeps an unrelated selection, including scrolled wrapped text', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const source = page.getByRole('textbox', { name: 'Markdown 源码' })
  for (const scrolled of [false, true]) {
    const prefix = scrolled
      ? Array.from({ length: 10 }, (_, index) => `Earlier row ${index}\n\n`).join('')
      : ''
    const target = 'DROP HERE ' + 'a wrapped line '.repeat(50)
    const content = `${prefix}${target}\n\nKEEP SELECTED`
    await source.fill(content)
    const point = await source.evaluate((element: HTMLTextAreaElement, scroll) => {
      element.style.width = '350px'
      element.style.height = '220px'
      element.style.minHeight = '220px'
      element.style.overflowY = 'auto'
      element.focus()
      element.setSelectionRange(element.value.length - 'KEEP SELECTED'.length, element.value.length)
      const style = getComputedStyle(element)
      const lineHeight = parseFloat(style.lineHeight)
      element.scrollTop = scroll ? 20 * lineHeight : 0
      element.scrollIntoView({ block: 'center' })
      const bounds = element.getBoundingClientRect()
      return {
        x: bounds.left + parseFloat(style.paddingLeft) + 1,
        y: bounds.top + parseFloat(style.paddingTop) + lineHeight / 2,
      }
    }, scrolled)
    await transfer(source, 'drop', [await picture(page, `落点-${scrolled}.png`)], point)
    await expect(source).toHaveValue(/!\[/)
    const inserted = await source.inputValue()
    expect(inserted.indexOf('![')).toBe(prefix.length)
    expect(inserted).toContain(target)
    expect(inserted).toContain('KEEP SELECTED')
    if (prefix) expect(inserted.startsWith(prefix)).toBe(true)
  }
})

test('unsafe and oversized files show errors before upload and preserve the draft', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const source = page.getByRole('textbox', { name: 'Markdown 源码' })
  await source.fill('这一段正文必须原样保留。')
  const uploads: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/images') uploads.push(request.method())
  })
  const chooser = page.getByLabel('选择正文图片')
  await chooser.setInputFiles({
    name: 'unsafe.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
  })
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(source).toHaveValue('这一段正文必须原样保留。')
  await chooser.setInputFiles({
    name: 'too-large.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(15 * 1024 * 1024 + 1),
  })
  await expect(page.getByRole('alert')).toContainText('15 MB')
  await expect(source).toHaveValue('这一段正文必须原样保留。')
  expect(uploads).toEqual([])
})

test('upload failure preserves content and a successful retry still inserts the image', async ({
  page,
}) => {
  const visual = page.getByTestId('visual-editor')
  await visual.fill('上传失败也不能丢失文字。')
  await visual.press('End')
  await page.route('**/api/images', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: '暂时无法上传' }),
    }),
  )
  const image = await picture(page)
  await transfer(visual, 'paste', [image])
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(visual).toHaveText('上传失败也不能丢失文字。')
  await expect(page.locator('.tiptap img:not(.ProseMirror-separator)')).toHaveCount(0)
  await page.unroute('**/api/images')
  await transfer(visual, 'paste', [image])
  await expect(page.locator('.tiptap img:not(.ProseMirror-separator)')).toHaveCount(1)
  await expect(visual).toContainText('上传失败也不能丢失文字。')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a cancelled upload cannot insert into a new draft', async ({ page }) => {
  await page.getByRole('textbox', { name: '文章标题' }).fill('原草稿')
  const visual = page.getByTestId('visual-editor')
  await visual.fill('旧草稿的正文。')
  const held = await holdUpload(page)
  try {
    await transfer(visual, 'paste', [await picture(page)])
    await held.ready
    await page.getByRole('button', { name: '草稿箱', exact: true }).click()
    await page.getByRole('button', { name: '开始一篇新的文字' }).click()
    await page.getByRole('textbox', { name: '文章标题' }).fill('新的草稿')
    await visual.fill('新草稿自己的内容。')
    held.release()
    await held.settled
    await expect(page.getByText(/正在上传/)).toHaveCount(0)
    await expect(page.locator('.tiptap img:not(.ProseMirror-separator)')).toHaveCount(0)
    await expect(visual).toHaveText('新草稿自己的内容。')
    await page.reload()
    await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue('新的草稿')
    await expect(visual).toHaveText('新草稿自己的内容。')
    await expect(page.locator('.tiptap img:not(.ProseMirror-separator)')).toHaveCount(0)
  } finally {
    held.release()
  }
})
