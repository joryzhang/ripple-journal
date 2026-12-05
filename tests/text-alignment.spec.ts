import { test, expect } from '@playwright/test'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Requires an isolated server with a configured public origin')
test.describe.configure({ mode: 'serial' })

type Alignment = 'left' | 'center' | 'right'
const labels: Record<Alignment, string> = {
  left: '文字居左',
  center: '文字居中',
  right: '文字居右',
}
const created = new WeakMap<BrowserContext, Set<string>>()
const errors = new WeakMap<Page, string[]>()
const visual = (page: Page) => page.getByTestId('visual-editor')
const alignmentButton = (page: Page, value: Alignment) =>
  page.getByRole('button', { name: labels[value], exact: true })

async function setContent(page: Page, content: string) {
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill(content)
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
}

async function readSource(page: Page) {
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  return page.getByRole('textbox', { name: 'Markdown 源码' }).inputValue()
}

async function selectBlock(block: Locator) {
  await block.click()
  await expect
    .poll(() =>
      block.evaluate((element) => {
        const anchor = window.getSelection()?.anchorNode
        return !!anchor && element.contains(anchor)
      }),
    )
    .toBe(true)
}

async function selectParagraphs(page: Page, first: number, last: number) {
  await selectBlock(visual(page).locator(':scope > p').nth(first))
  await visual(page).evaluate(
    (element, indexes) => {
      const paragraphs = element.querySelectorAll(':scope > p')
      const range = document.createRange()
      range.setStart(paragraphs[indexes.first], 0)
      range.setEnd(paragraphs[indexes.last], paragraphs[indexes.last].childNodes.length)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    },
    { first, last },
  )
}

async function expectAlignment(block: Locator, alignment: Alignment) {
  await expect
    .poll(() =>
      block.evaluate((element) => {
        const style = getComputedStyle(element)
        return style.textAlign === 'start'
          ? style.direction === 'rtl'
            ? 'right'
            : 'left'
          : style.textAlign === 'end'
            ? style.direction === 'rtl'
              ? 'left'
              : 'right'
            : style.textAlign
      }),
    )
    .toBe(alignment)
}

async function alignBlock(page: Page, block: Locator, alignment: Alignment) {
  await selectBlock(block)
  const button = alignmentButton(page, alignment)
  await expect(button).toBeEnabled()
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await expectAlignment(block, alignment)
}

async function picture(page: Page) {
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 240
    canvas.height = 640
    const context = canvas.getContext('2d')!
    context.fillStyle = '#b7ddcd'
    context.fillRect(0, 0, 240, 640)
    context.fillStyle = '#204738'
    context.font = '20px sans-serif'
    context.fillText('An independent image', 12, 50)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  return {
    name: '文字图片独立对齐.png',
    mimeType: 'image/png',
    buffer: Buffer.from(encoded, 'base64'),
  }
}

test.beforeEach(async ({ page, context, baseURL }) => {
  // Publication tests may only create articles in the isolated local server.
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
  await page.getByRole('textbox', { name: '文章标题' }).fill(`文字对齐 ${randomUUID()}`)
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

test('paragraphs default left and changing the current paragraph preserves its neighbors', async ({
  page,
}) => {
  await setContent(page, '第一段，留给开场。\n\n第二段，慢慢展开。\n\n第三段，留一点余韵。')
  const paragraphs = visual(page).locator(':scope > p')
  await expect(paragraphs).toHaveCount(3)
  for (const paragraph of await paragraphs.all()) await expectAlignment(paragraph, 'left')
  await selectBlock(paragraphs.nth(1))
  await expect(alignmentButton(page, 'left')).toHaveAttribute('aria-pressed', 'true')
  await alignBlock(page, paragraphs.nth(1), 'center')
  await expectAlignment(paragraphs.nth(0), 'left')
  await expectAlignment(paragraphs.nth(2), 'left')
  await visual(page).pressSequentially('补写')
  await expect(paragraphs.nth(1)).toContainText('补写')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(paragraphs.nth(1)).not.toContainText('补写')
  await expectAlignment(paragraphs.nth(1), 'center')
  await alignBlock(page, paragraphs.nth(1), 'right')
  await expectAlignment(paragraphs.nth(0), 'left')
  await expectAlignment(paragraphs.nth(2), 'left')
  await alignBlock(page, paragraphs.nth(1), 'left')
  const source = await readSource(page)
  expect(source).toContain('第一段，留给开场。')
  expect(source).toContain('第二段，慢慢展开。')
  expect(source).toContain('第三段，留一点余韵。')
  expect(source).not.toContain('{text-align=')
})

test('a mixed paragraph selection applies together and remains one undoable change; code and table selections disable text alignment', async ({
  page,
}) => {
  await setContent(page, '第一段。\n\n第二段。\n\n第三段。')
  const paragraphs = visual(page).locator(':scope > p')
  await alignBlock(page, paragraphs.nth(0), 'center')
  await selectParagraphs(page, 0, 1)
  for (const value of ['left', 'center', 'right'] as const) {
    await expect(alignmentButton(page, value)).toHaveAttribute('aria-pressed', 'false')
  }
  await alignmentButton(page, 'right').click()
  await expectAlignment(paragraphs.nth(0), 'right')
  await expectAlignment(paragraphs.nth(1), 'right')
  await expectAlignment(paragraphs.nth(2), 'left')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expectAlignment(paragraphs.nth(0), 'center')
  await expectAlignment(paragraphs.nth(1), 'left')
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expectAlignment(paragraphs.nth(0), 'right')
  await expectAlignment(paragraphs.nth(1), 'right')
  await setContent(page, '普通正文。\n\n```js\nconst alignment = "left"\n```')
  await selectBlock(visual(page).locator('pre code'))
  for (const value of ['left', 'center', 'right'] as const) {
    await expect(alignmentButton(page, value)).toBeDisabled()
  }
  expect(await readSource(page)).toContain('const alignment = "left"')
  await setContent(page, '| 项目 | 内容 |\n| --- | --- |\n| 一 | 二 |')
  await selectBlock(visual(page).locator('td p').first())
  for (const value of ['left', 'center', 'right'] as const) {
    await expect(alignmentButton(page, value)).toBeDisabled()
  }
})

test('headings, list items and quotes retain rich formatting through source and preview alignment', async ({
  page,
}) => {
  await setContent(
    page,
    '## 一段有 **重点** 的标题\n\n- 清单里的 **重点** 和 [链接](https://example.com)\n- 第二条清单\n\n> 引用里的 *轻声细语*。\n\n普通正文带着 `代码`。',
  )
  const heading = visual(page).locator('h2')
  const firstItem = visual(page).locator('ul > li').first().locator('p')
  const quote = visual(page).locator('blockquote p')
  await alignBlock(page, heading, 'right')
  await alignBlock(page, firstItem, 'center')
  await alignBlock(page, quote, 'right')
  const source = await readSource(page)
  expect(source).toContain('**重点**')
  expect(source).toContain('[链接](https://example.com)')
  expect(source).toContain('*轻声细语*')
  expect(source).toContain('`代码`')
  expect(source).toContain('{text-align=center}')
  expect(source).toContain('{text-align=right}')
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
  await expectAlignment(heading, 'right')
  await expectAlignment(firstItem, 'center')
  await expectAlignment(quote, 'right')
  await expect(heading.locator('strong')).toHaveText('重点')
  await expect(firstItem.locator('strong')).toHaveText('重点')
  await expect(firstItem.locator('a')).toHaveAttribute('href', 'https://example.com')
  await expect(quote.locator('em')).toHaveText('轻声细语')
  await page.screenshot({
    path: 'artifacts/text-alignment-desktop.png',
    fullPage: true,
    animations: 'disabled',
  })
  await page.getByRole('button', { name: '预览', exact: true }).click()
  const preview = page.locator('.editor-preview')
  await expectAlignment(preview.locator('h2'), 'right')
  const item = preview.locator('ul > li').first()
  await expectAlignment(
    (await item.locator('p').count()) ? item.locator('p').first() : item,
    'center',
  )
  await expectAlignment(preview.locator('blockquote p'), 'right')
  await expect(preview).not.toContainText('{text-align=')
  await expect(preview.locator('h2 strong')).toHaveText('重点')
  await expect(preview.locator('ul > li').first().locator('a')).toHaveAttribute(
    'href',
    'https://example.com',
  )
})

test('source alignment edits survive local recovery, Markdown export and anonymous publication', async ({
  page,
  browser,
}) => {
  const title = await page.getByRole('textbox', { name: '文章标题' }).inputValue()
  await setContent(
    page,
    '## 一封写给海的信 {text-align=center}\n\n这一行，向右边靠岸。 {text-align=right}\n\n平常的段落仍从左侧开始。',
  )
  await expectAlignment(visual(page).locator('h2'), 'center')
  const paragraph = visual(page).locator(':scope > p').filter({ hasText: '这一行，向右边靠岸。' })
  await expectAlignment(paragraph, 'right')
  await alignBlock(page, paragraph, 'center')
  const source = await readSource(page)
  expect(source.match(/\{text-align=center\}/g)).toHaveLength(2)
  expect(source).not.toContain('{text-align=right}')
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click()
  const downloaded = await downloading
  const exported = await readFile((await downloaded.path())!, 'utf8')
  expect(exported).toContain(`# ${title}\n\n`)
  expect(exported.match(/\{text-align=center\}/g)).toHaveLength(2)
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
  await page.reload()
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue(title)
  await expectAlignment(visual(page).locator('h2'), 'center')
  await expectAlignment(paragraph, 'center')
  await expect(visual(page)).not.toContainText('{text-align=')
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await page.getByRole('button', { name: '发布到博客', exact: true }).click()
  await expect(page).toHaveURL(/\/post\//)
  const anonymous = await browser.newContext()
  try {
    const reader = await anonymous.newPage()
    await reader.goto(publicBase! + new URL(page.url()).pathname)
    await expect(reader.locator('.article-heading > p')).toContainText('一封写给海的信')
    await expect(reader.locator('.article-heading > p')).not.toContainText('{text-align=')
    const article = reader.locator('.reading-prose')
    await expectAlignment(article.locator('h2'), 'center')
    await expectAlignment(
      article.locator('p').filter({ hasText: '这一行，向右边靠岸。' }),
      'center',
    )
    await expectAlignment(
      article.locator('p').filter({ hasText: '平常的段落仍从左侧开始。' }),
      'left',
    )
    await expect(article).not.toContainText('{text-align=')
    await expect(reader.getByRole('link', { name: '编辑文章' })).toHaveCount(0)
    expect((await reader.request.get(publicBase! + '/api/auth/session')).status()).toBe(404)
  } finally {
    await anonymous.close()
  }
})

test('mobile keyboard text alignment stays independent from image alignment and fits the viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 850 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('html').evaluate((element) => element.setAttribute('data-theme', 'dark'))
  await visual(page).fill('先放一张图片。')
  await page.getByLabel('选择正文图片').setInputFiles(await picture(page))
  const image = visual(page).locator('img:not(.ProseMirror-separator)')
  await expect(image).toHaveJSProperty('naturalWidth', 240)
  const src = await image.getAttribute('src')
  await setContent(
    page,
    `图片之前的文字。\n\n![安静的图片](${src} "{align=right}")\n\n图片之后的文字。`,
  )
  const first = visual(page).locator(':scope > p').filter({ hasText: '图片之前的文字。' })
  const last = visual(page).locator(':scope > p').filter({ hasText: '图片之后的文字。' })
  await selectBlock(first)
  const center = alignmentButton(page, 'center')
  await center.focus()
  await center.press('Enter')
  await expect(center).toHaveAttribute('aria-pressed', 'true')
  await expectAlignment(first, 'center')
  await expect(image).toHaveAttribute('data-align', 'right')
  await image.click()
  const dialog = page.getByRole('dialog', { name: '查看图片', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '关闭图片', exact: true }).click()
  for (const value of ['left', 'center', 'right'] as const) {
    await expect(alignmentButton(page, value)).toBeDisabled()
  }
  await page
    .getByRole('toolbar', { name: '图片对齐', exact: true })
    .getByRole('button', { name: '图片居中', exact: true })
    .click()
  await expect(image).toHaveAttribute('data-align', 'center')
  await expectAlignment(first, 'center')
  await selectBlock(last)
  await expect(alignmentButton(page, 'left')).toHaveAttribute('aria-pressed', 'true')
  const left = alignmentButton(page, 'left')
  const right = alignmentButton(page, 'right')
  await left.focus()
  await left.press('Home')
  await expect(left).toBeFocused()
  await left.press('ArrowRight')
  await expect(center).toBeFocused()
  await center.press('End')
  await expect(right).toBeFocused()
  const toolbar = page.getByRole('toolbar', { name: '文字格式', exact: true })
  await expect(toolbar.locator('.text-alignment-controls button')).toHaveCount(3)
  await expect.poll(() => toolbar.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
  await expect
    .poll(() =>
      toolbar.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const leftEdge = bounds.left + element.clientLeft
        const rightEdge = leftEdge + element.clientWidth
        return Array.from(element.querySelectorAll('.text-alignment-controls button'))
          .filter((button) => {
            const rect = button.getBoundingClientRect()
            return (
              rect.left < Math.max(0, leftEdge) - 1 ||
              rect.right > Math.min(innerWidth, rightEdge) + 1
            )
          })
          .map((button) => button.getAttribute('aria-label'))
      }),
    )
    .toEqual([])
  await right.press('Space')
  await expectAlignment(last, 'right')
  await expectAlignment(first, 'center')
  await expect(image).toHaveAttribute('data-align', 'center')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.screenshot({
    path: 'artifacts/text-alignment-mobile.png',
    fullPage: true,
    animations: 'disabled',
  })
  await page.getByRole('button', { name: '预览', exact: true }).click()
  const preview = page.locator('.editor-preview')
  await expectAlignment(preview.locator('p').filter({ hasText: '图片之前的文字。' }), 'center')
  await expectAlignment(preview.locator('p').filter({ hasText: '图片之后的文字。' }), 'right')
  await expect(preview.locator('img')).toHaveAttribute('data-align', 'center')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
})
