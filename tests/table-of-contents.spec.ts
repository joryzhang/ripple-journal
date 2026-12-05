import { test, expect } from '@playwright/test'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Requires an isolated server with a configured public origin')
test.describe.configure({ mode: 'serial' })

const created = new WeakMap<BrowserContext, Set<string>>()
const runtimeErrors = new WeakMap<Page, string[]>()
const visual = (page: Page) => page.getByTestId('visual-editor')
const toc = (container: Page | Locator) =>
  container.getByRole('navigation', { name: '文章目录', exact: true })
const marker = /^\[toc\]$/gim
const outlineSource = [
  '[tOc]',
  '',
  '# 海的开场',
  '',
  '## 一、抵达 **海边**',
  '',
  '在波纹之间留下一段正文。',
  '',
  '#### 细处的 `光`',
  '',
  '###### 最深一层',
  '',
  '## 同名标题',
  '',
  '第一处。',
  '',
  '## 同名标题',
  '',
  '第二处。',
].join('\n')
const outlineLabels = ['海的开场', '一、抵达 海边', '细处的 光', '最深一层', '同名标题', '同名标题']

async function setSource(page: Page, content: string) {
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill(content)
}

async function readSource(page: Page) {
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  return page.getByRole('textbox', { name: 'Markdown 源码' }).inputValue()
}

async function expectReaderOutline(container: Locator) {
  const navigation = toc(container)
  await expect(navigation).toHaveCount(1)
  await expect(navigation.getByRole('link')).toHaveText(outlineLabels)
  expect(await navigation.locator('ol ol').count()).toBeGreaterThan(0)
  const ids = await container
    .locator('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]')
    .evaluateAll((headings) => headings.map((heading) => heading.id))
  expect(ids).toHaveLength(6)
  expect(new Set(ids).size).toBe(ids.length)
  for (const link of await navigation.getByRole('link').all()) {
    const href = await link.getAttribute('href')
    expect(href).toMatch(/^#.+/)
    expect(ids).toContain(decodeURIComponent(href!.slice(1)))
    expect(await link.getAttribute('target')).not.toBe('_blank')
  }
  return navigation
}

test.beforeEach(async ({ page, context, baseURL }) => {
  // These tests may publish only to a fresh local fixture, never the user's blog.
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
  await page.getByRole('textbox', { name: '文章标题' }).fill(`目录测试 ${randomUUID()}`)
})

test.afterEach(async ({ context, page, baseURL }) => {
  for (const id of created.get(context) || []) {
    const response = await context.request.delete(`/api/posts/${id}`, {
      headers: { Origin: new URL(baseURL!).origin },
    })
    expect(response.status(), 'remove only this test’s temporary article').toBe(204)
  }
  expect(runtimeErrors.get(page), 'no browser runtime errors').toEqual([])
})

test('visual outline follows edits, selects headings, and survives repeated Markdown roundtrips', async ({
  page,
}) => {
  await setSource(page, outlineSource)
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
  const navigation = toc(visual(page))
  await expect(navigation.getByRole('button')).toHaveText(outlineLabels)
  await expect(visual(page).locator('h4')).toHaveText('细处的 光')
  await expect(visual(page).locator('h6')).toHaveText('最深一层')

  const heading = visual(page).locator('h2').first()
  await heading.click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')
  await page.keyboard.insertText('一、抵达新的海边')
  await expect(
    navigation.getByRole('button', { name: '一、抵达新的海边', exact: true }),
  ).toBeVisible()
  await expect(navigation.getByRole('button', { name: '一、抵达 海边', exact: true })).toHaveCount(
    0,
  )
  await navigation.getByRole('button', { name: '最深一层', exact: true }).click()
  await expect
    .poll(() =>
      visual(page)
        .locator('h6')
        .evaluate((element) => {
          const anchor = window.getSelection()?.anchorNode
          return !!anchor && element.contains(anchor)
        }),
    )
    .toBe(true)

  for (let round = 0; round < 3; round++) {
    const source = await readSource(page)
    expect(source.match(marker)).toHaveLength(1)
    expect(source).toContain('#### 细处的 `光`')
    expect(source).toContain('###### 最深一层')
    expect(source).toContain('一、抵达新的海边')
    expect(source).not.toMatch(/^\\\[toc/i)
    await page.getByRole('button', { name: '即时排版', exact: true }).click()
    await expect(navigation.getByRole('button')).toHaveCount(6)
  }
})

test('preview distinguishes a standalone TOC from literals and uses unique same-page keyboard anchors', async ({
  page,
  context,
}) => {
  await setSource(
    page,
    outlineSource +
      [
        '',
        '',
        '`[TOC]`',
        '',
        '\\[TOC]',
        '',
        '正文里的 [TOC] 保持文字。',
        '',
        '```md',
        '[TOC]',
        '## 代码中的标题',
        '```',
        '',
        '[TOC](https://example.com)',
      ].join('\n'),
  )
  await page.getByRole('button', { name: '预览', exact: true }).click()
  const preview = page.locator('.editor-preview')
  const navigation = await expectReaderOutline(preview)
  await expect(navigation).not.toContainText('代码中的标题')
  await expect(preview.locator('pre code')).toContainText('[TOC]\n## 代码中的标题')
  await expect(preview.locator('p > code')).toHaveText('[TOC]')
  await expect(preview.locator('p').filter({ hasText: '正文里的 [TOC] 保持文字。' })).toBeVisible()
  await expect(preview.locator('a[href="https://example.com"]')).toHaveText('TOC')

  const pagesBefore = context.pages().length
  const link = navigation.getByRole('link', { name: '同名标题', exact: true }).nth(1)
  const href = await link.getAttribute('href')
  await link.focus()
  await link.press('Enter')
  const target = preview
    .locator('h2')
    .filter({ hasText: /^同名标题$/ })
    .nth(1)
  await expect(target).toBeFocused()
  expect(decodeURIComponent(new URL(page.url()).hash.slice(1))).toBe(
    decodeURIComponent(href!.slice(1)),
  )
  expect(context.pages()).toHaveLength(pagesBefore)
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return bounds.top >= 0 && bounds.top < innerHeight
      }),
    )
    .toBe(true)
})

test('imported TOC remains Markdown through export, local recovery and anonymous publication', async ({
  page,
  browser,
}) => {
  const title = `一篇带目录的文章 ${randomUUID()}`
  await page.getByLabel('选择 Markdown 文件', { exact: true }).setInputFiles({
    name: '带目录的文章.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(`# ${title}\n\n${outlineSource}`, 'utf8'),
  })
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue(title)
  await expect(toc(visual(page)).getByRole('button')).toHaveText(outlineLabels)
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click()
  const download = await downloading
  const exported = await readFile((await download.path())!, 'utf8')
  expect(exported).toContain(`# ${title}\n\n`)
  expect(exported.match(marker)).toHaveLength(1)
  expect(exported).not.toContain('<nav')
  expect(exported).not.toContain('[海的开场](#')

  await page.reload()
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue(title)
  await expect(toc(visual(page)).getByRole('button')).toHaveText(outlineLabels)
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await page.getByRole('button', { name: '发布到博客', exact: true }).click()
  await expect(page).toHaveURL(/\/post\//)
  const path = new URL(page.url()).pathname
  const anonymous = await browser.newContext()
  try {
    const reader = await anonymous.newPage()
    const errors: string[] = []
    reader.on('pageerror', (error) => errors.push(error.message))
    await reader.goto(publicBase! + path)
    await expect(reader.getByRole('heading', { level: 1 }).first()).toHaveText(title)
    const article = reader.locator('.reading-prose')
    await expectReaderOutline(article)
    await expect(reader.getByRole('link', { name: '编辑文章' })).toHaveCount(0)
    const saved = await reader.request.get(publicBase! + path.replace('/post/', '/api/posts/'))
    expect(saved.status()).toBe(200)
    const { post } = await saved.json()
    expect(post.content.match(marker)).toHaveLength(1)
    expect(post.content).not.toContain('<nav')

    // Open a fresh document with a fragment before the lazy Markdown renderer loads.
    // The same destination must survive reload rather than returning to the article top.
    const fragment = await toc(article).getByRole('link').last().getAttribute('href')
    expect(fragment).toMatch(/^#.+/)
    const deepReader = await anonymous.newPage()
    deepReader.on('pageerror', (error) => errors.push(error.message))
    await deepReader.emulateMedia({ reducedMotion: 'reduce' })
    await deepReader.goto(publicBase! + path + fragment)
    const destination = deepReader
      .locator('.reading-prose h2')
      .filter({ hasText: /^同名标题$/ })
      .nth(1)
    await expect(destination).toBeFocused()
    await expect(destination).toBeInViewport()
    expect(decodeURIComponent(new URL(deepReader.url()).hash)).toBe(decodeURIComponent(fragment!))
    await deepReader.reload()
    await expect(destination).toBeFocused()
    await expect(destination).toBeInViewport()
    expect(decodeURIComponent(new URL(deepReader.url()).hash)).toBe(decodeURIComponent(fragment!))
    expect(errors).toEqual([])
  } finally {
    await anonymous.close()
  }
})

test('typing and slash insertion expose a compact mobile outline with an informative empty state', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 850 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await visual(page).fill('[TOC]')
  await visual(page).press('Enter')
  await expect(toc(visual(page))).toBeVisible()
  await expect(toc(visual(page)).locator('.table-of-contents-empty')).toBeVisible()
  expect((await readSource(page)).match(marker)).toHaveLength(1)
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
  await visual(page).fill('')
  await visual(page).pressSequentially('/')
  const menu = page.getByRole('menu', { name: '插入内容', exact: true })
  await expect(menu.getByRole('menuitem', { name: /目录/ })).toBeVisible()
  await visual(page).press('ArrowUp')
  await visual(page).press('Enter')
  await expect(toc(visual(page))).toHaveCount(1)
  await expect(menu).toHaveCount(0)

  const longHeading = '这是一个比较长的中文标题，用来确认目录在窄屏下可以自然换行'.repeat(2)
  await setSource(page, `[TOC]\n\n## ${longHeading}\n\n### 小标题\n\n末尾。`)
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
  await expect(toc(visual(page)).getByRole('button')).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.getByRole('button', { name: '预览', exact: true }).click()
  const navigation = toc(page.locator('.editor-preview'))
  await expect(navigation.getByRole('link')).toHaveCount(2)
  await expect(navigation.getByRole('link').first()).toContainText(longHeading)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.screenshot({ path: 'artifacts/table-of-contents-mobile.png', animations: 'disabled' })
  await page.getByRole('button', { name: 'Markdown 小抄', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Markdown 小抄', exact: true })).toContainText(
    '[TOC]',
  )
})
