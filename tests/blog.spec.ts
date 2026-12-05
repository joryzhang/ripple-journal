import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { resolve } from 'node:path'
import { initialPosts } from '../src/data'

const runtimeErrors = new WeakMap<Page, string[]>()
const createdPosts = new WeakMap<Page, Set<string>>()
const seedIds = new Set(initialPosts.map((post) => post.id))

// Published articles now share server storage; keep publication cases isolated.
test.describe.configure({ mode: 'serial' })

test.beforeEach(async ({ page, context, baseURL }) => {
  const account = { username: 'editor', password: process.env.RIPPLE_TEST_PASSWORD }
  const response = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: account,
  })
  expect(response.ok(), 'test login succeeds').toBe(true)
  const errors: string[] = []
  const created = new Set<string>()
  createdPosts.set(page, created)
  page.on('response', (response) => {
    const request = response.request()
    if (request.method() === 'PUT' && response.ok()) {
      const id = new URL(response.url()).pathname.match(/^\/api\/posts\/([^/]+)$/)?.[1]
      if (id && !seedIds.has(id)) created.add(id)
    }
  })
  runtimeErrors.set(page, errors)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('test-initialized')) {
      localStorage.clear()
      sessionStorage.setItem('test-initialized', 'yes')
    }
  })
})

test.afterEach(async ({ page, context, baseURL }) => {
  for (const id of createdPosts.get(page) || []) {
    const response = await context.request.delete(`/api/posts/${id}`, {
      headers: { Origin: new URL(baseURL!).origin },
    })
    expect(response.status(), 'remove this test’s published article').toBe(204)
  }
  expect(runtimeErrors.get(page), 'no browser runtime errors').toEqual([])
})

test('homepage renders water, filters categories, and changes article layout', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('让思绪')
  await expect(page.locator('canvas')).toHaveAttribute('data-renderer', 'webgl')
  await expect(page.locator('canvas')).toHaveAttribute('data-texture-loaded', 'true')
  await expect(page.locator('.post-card')).toHaveCount(6)
  await page.getByRole('button', { name: '设计思考', exact: true }).click()
  await expect(page.locator('.post-card')).toHaveCount(2)
  await page.getByRole('button', { name: '列表视图' }).click()
  await expect(page.locator('.posts-list .post-list-item')).toHaveCount(2)
  await page.getByRole('button', { name: '全部文章', exact: false }).click()
  await expect(page.locator('.post-card')).toHaveCount(6)
  await expect(page.locator('img').first()).toHaveJSProperty('complete', true)
  await page.getByRole('button', { name: '切换深色模式' }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('keyboard search finds a post; bookmark survives reload and appears on home', async ({
  page,
}) => {
  await page.goto('/')
  await page.keyboard.press('Control+k')
  await page.getByRole('textbox', { name: '搜索关键词' }).fill('呼吸感')
  await expect(page.locator('.search-results a')).toHaveCount(1)
  await page.locator('.search-results a').click()
  await expect(page).toHaveURL(/post\/design-that-breathes/)
  await expect(page.locator('.reading-prose h2').first()).toHaveText('留白也是一种语言')
  await page.getByRole('button', { name: '收藏文章', exact: true }).click()
  await page.reload()
  await expect(page.getByRole('button', { name: '取消收藏', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.getByRole('link', { name: '回到文字' }).click()
  await page.getByRole('button', { name: '收藏的文字' }).click()
  await expect(page.locator('.post-card')).toHaveCount(1)
  await expect(page.locator('.post-card h3')).toHaveText('好的设计，应该有呼吸感')
})

test('Markdown round trip, draft recovery, server publication, and isolated editing', async ({
  page,
}) => {
  await page.goto('/write')
  await page.getByRole('textbox', { name: '文章标题' }).fill('我的涟漪测试')
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const source =
    '## 一个标题\n\n这是一段 **加粗文字**，还有 [链接](https://example.com)。\n\n- 第一件事\n- 第二件事\n\n> 留一点空白。\n\n```js\nconst ripple = true\n```\n\n| 名称 | 内容 |\n| --- | --- |\n| 水面 | 波纹 |\n\n- [ ] 尚未完成\n- [x] 已经完成'
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill(source)
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
  await expect(page.locator('.tiptap h2')).toHaveText('一个标题')
  await expect(page.locator('.tiptap strong')).toHaveText('加粗文字')
  await expect(page.locator('.tiptap table')).toBeVisible()
  await expect(page.locator('.tiptap input[type=checkbox]')).toHaveCount(2)
  await page.reload()
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue('我的涟漪测试')
  await expect(page.locator('.tiptap h2')).toHaveText('一个标题')
  await page.getByRole('button', { name: '预览', exact: true }).click()
  await expect(page.locator('.editor-preview table')).toBeVisible()
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await page.getByRole('button', { name: '发布到博客' }).click()
  await expect(page).toHaveURL(/\/post\//)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('我的涟漪测试')
  await expect(page.locator('.reading-prose table')).toBeVisible()
  const articleUrl = page.url()
  await page.getByRole('link', { name: '编辑文章' }).click()
  await expect(page.getByRole('button', { name: '更新文章', exact: true })).toBeVisible()
  await page.getByRole('textbox', { name: '文章标题' }).fill('尚未发布的修改')
  await page.goto(articleUrl)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('我的涟漪测试')
  await page.getByRole('link', { name: '编辑文章' }).click()
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue('尚未发布的修改')
  await page.getByRole('button', { name: '更新文章', exact: true }).click()
  await page.getByRole('button', { name: '保存并更新文章' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('尚未发布的修改')
})

test('a personal cover survives draft recovery, publication, replacement, and removal', async ({
  page,
}) => {
  await page.goto('/write')
  await page.getByRole('textbox', { name: '文章标题' }).fill('属于自己的风景')
  await page.getByTestId('visual-editor').fill('把今天看到的风景留在这里。')
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  const upload = page.getByLabel('选择封面图片')
  await expect(upload).toBeAttached()
  await upload.setInputFiles(resolve('public/images/forest.jpg'))
  await page.getByRole('button', { name: '使用此取景', exact: true }).click()
  const preview = page.getByRole('img', { name: '自选封面预览' })
  await expect(preview).toHaveAttribute('src', /^data:image\//)
  const original = await preview.getAttribute('src')
  await page.reload()
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await expect(preview).toHaveAttribute('src', original!)
  await page.getByRole('button', { name: '发布到博客' }).click()
  await expect(page.locator('.article-cover')).toHaveAttribute('src', original!)
  await page.reload()
  await expect(page.locator('.article-cover')).toHaveAttribute('src', original!)
  await page.getByRole('link', { name: '回到文字' }).click()
  await expect(
    page.locator('.post-card').filter({ hasText: '属于自己的风景' }).locator('img'),
  ).toHaveAttribute('src', original!)
  await page.locator('.post-card').filter({ hasText: '属于自己的风景' }).click()
  await page.getByRole('link', { name: '编辑文章' }).click()
  await page.getByRole('button', { name: '更新文章', exact: true }).click()
  await upload.setInputFiles(resolve('public/images/mist.jpg'))
  await page.getByRole('button', { name: '使用此取景', exact: true }).click()
  await expect(preview).not.toHaveAttribute('src', original!)
  await expect(preview).toHaveAttribute('src', /^data:image\//)
  const replacement = await preview.getAttribute('src')
  await page.getByRole('button', { name: '保存并更新文章' }).click()
  await expect(page.locator('.article-cover')).toHaveAttribute('src', replacement!)
  await page.getByRole('link', { name: '编辑文章' }).click()
  await page.getByRole('button', { name: '更新文章', exact: true }).click()
  await page.getByRole('button', { name: '移除封面' }).click()
  await expect(preview).toHaveCount(0)
  await expect(page.getByRole('radio', { name: '纯色' })).toBeChecked()
  await page.getByRole('button', { name: '保存并更新文章' }).click()
  await page.reload()
  await expect(page.locator('.article-cover')).toHaveCount(0)
})

test('unusable files and full browser storage leave the previous cover intact', async ({
  page,
}) => {
  await page.goto('/write')
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  const upload = page.getByLabel('选择封面图片')
  await upload.setInputFiles(resolve('public/images/forest.jpg'))
  await page.getByRole('button', { name: '使用此取景', exact: true }).click()
  const preview = page.getByRole('img', { name: '自选封面预览' })
  await expect(preview).toHaveAttribute('src', /^data:image\//)
  const original = await preview.getAttribute('src')

  for (const invalid of [
    {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('some text'),
      error: '请选择',
    },
    {
      name: 'broken.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('not an image'),
      error: '未能读取',
    },
    {
      name: 'huge.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(15 * 1024 * 1024 + 1),
      error: '超过 15 MB',
    },
  ]) {
    const { error, ...file } = invalid
    await upload.setInputFiles(file)
    await expect(page.getByRole('alert')).toContainText(error)
    await expect(preview).toHaveAttribute('src', original!)
  }

  // Simulate the browser refusing its next draft write, without changing existing saved data.
  await page.evaluate(() => {
    const originalSetItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'ripple.drafts.v1') {
        Storage.prototype.setItem = originalSetItem
        throw new DOMException('Storage full', 'QuotaExceededError')
      }
      return originalSetItem.call(this, key, value)
    }
  })
  await upload.setInputFiles(resolve('public/images/mist.jpg'))
  await page.getByRole('button', { name: '使用此取景', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('原封面已保留')
  await page.getByRole('button', { name: '取消取景', exact: true }).click()
  await expect(preview).toHaveAttribute('src', original!)
  await page.reload()
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await expect(preview).toHaveAttribute('src', original!)
  // The same file remains selectable after a failed attempt.
  await upload.setInputFiles(resolve('public/images/mist.jpg'))
  await page.getByRole('button', { name: '使用此取景', exact: true }).click()
  await expect(preview).not.toHaveAttribute('src', original!)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('choosing a preset cancels an unfinished upload and mobile preview keeps its size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/write')
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await page.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode
    HTMLImageElement.prototype.decode = async function () {
      await decode.call(this)
      await new Promise<void>((resolveDecode) => {
        Object.assign(window, { releaseCoverDecode: resolveDecode })
      })
    }
  })
  const upload = page.getByLabel('选择封面图片')
  await upload.setInputFiles(resolve('public/images/forest.jpg'))
  await expect(page.getByRole('dialog', { name: '发布文章' }).getByRole('status')).toContainText(
    '正在优化图片',
  )
  await expect(page.getByRole('button', { name: '正在准备封面' })).toBeDisabled()
  await expect
    .poll(() => page.evaluate(() => typeof Reflect.get(window, 'releaseCoverDecode')))
    .toBe('function')
  await page.getByRole('radio', { name: '山雾', exact: true }).check()
  await page.evaluate(async () => {
    Reflect.get(window, 'releaseCoverDecode')()
    await new Promise<void>((resolveFrame) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame())),
    )
  })
  await expect(page.getByRole('img', { name: '自选封面预览' })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: '山雾', exact: true })).toBeChecked()
  await page.reload()
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await expect(page.getByRole('radio', { name: '山雾', exact: true })).toBeChecked()
  await upload.setInputFiles(resolve('public/images/forest.jpg'))
  await page.getByRole('button', { name: '使用此取景', exact: true }).click()
  const preview = page.getByRole('img', { name: '自选封面预览' })
  await expect(preview).toHaveAttribute('src', /^data:image\//)
  expect((await preview.boundingBox())!.height).toBeGreaterThanOrEqual(140)
  const publishButton = await page.getByRole('button', { name: '发布到博客' }).boundingBox()
  expect(publishButton!.y + publishButton!.height).toBeLessThanOrEqual(844)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('visual editor recognizes Markdown input; focus and slash menu work', async ({ page }) => {
  await page.goto('/write')
  await page.getByTestId('visual-editor').click()
  await page.keyboard.type('## ')
  await page.keyboard.insertText('自然成形的标题')
  await expect(page.locator('.tiptap h2')).toHaveText('自然成形的标题')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')
  await expect(page.getByRole('menu', { name: '插入内容' })).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('安静地写下一句话。')
  await expect(page.locator('.tiptap blockquote')).toContainText('安静地写下一句话。')
  await page.getByRole('button', { name: '进入专注模式' }).click()
  await expect(page.locator('.editor-page')).toHaveClass(/is-focused/)
  await page.keyboard.press('Escape')
  await expect(page.locator('.editor-page')).not.toHaveClass(/is-focused/)
})

test('Markdown import creates a draft and export preserves its content', async ({ page }) => {
  await page.goto('/write')
  await page.getByLabel('选择 Markdown 文件').setInputFiles({
    name: '想法.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# 导入的想法\n\n## 今天\n\n一起去看树。\n'),
  })
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue('导入的想法')
  await expect(page.locator('.tiptap h2')).toHaveText('今天')
  const downloadEvent = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click()
  const download = await downloadEvent
  expect(download.suggestedFilename()).toBe('导入的想法.md')
  const stream = await download.createReadStream()
  const buffers: Buffer[] = []
  for await (const chunk of stream!) buffers.push(Buffer.from(chunk))
  expect(Buffer.concat(buffers).toString()).toContain('一起去看树。')
  await page.getByRole('button', { name: '草稿箱' }).click()
  await expect(page.getByRole('dialog', { name: '草稿箱' })).toContainText('导入的想法')
  await page.getByRole('button', { name: '开始一篇新的文字' }).click()
  await expect(page.getByRole('textbox', { name: '文章标题' })).toBeEmpty()
  await page.getByRole('button', { name: '草稿箱' }).click()
  await page.locator('.draft-row-main').filter({ hasText: '导入的想法' }).click()
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue('导入的想法')
})

test('mobile pages fit their viewport, including editor and publish dialog', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  for (const path of ['/', '/notes', '/about', '/post/the-art-of-slowing-down', '/write']) {
    await page.goto(path)
    await expect(page.locator('main')).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `${path} does not overflow`,
    ).toBe(true)
  }
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '发布文章' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: '关闭发布窗口' }).click()
  await page.getByRole('button', { name: 'Markdown 小抄' }).click()
  await expect(page.getByRole('dialog', { name: 'Markdown 小抄' })).toContainText('任务列表')
})

test('HTTP IP deployments can create and restore drafts without secure UUID APIs', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true })
  })
  await page.goto('/write')
  await page.getByRole('textbox', { name: '文章标题' }).fill('公网写作')
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await page
    .getByRole('textbox', { name: 'Markdown 源码' })
    .fill('## 一点回响\n\nIP 地址也能安静写作。')
  await page.reload()
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue('公网写作')
  await expect(page.locator('.tiptap h2')).toHaveText('一点回响')
})

test('reduced-motion visitors get a static water surface and keyboard dialog dismissal', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await expect(page.locator('canvas')).toHaveAttribute('data-renderer', 'webgl')
  await expect(page.locator('canvas')).toHaveAttribute('data-texture-loaded', 'true')
  const initial = await page.locator('canvas').screenshot()
  await page.mouse.move(600, 300)
  const after = await page.locator('canvas').screenshot()
  expect(initial.equals(after)).toBe(true)
  await page.getByRole('button', { name: '搜索文章' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
