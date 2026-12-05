import { expect, test } from '@playwright/test'
import type { Locator } from '@playwright/test'

async function paste(body: Locator, formats: Record<string, string>) {
  await body.evaluate((element, formats) => {
    const data = new DataTransfer()
    for (const [type, text] of Object.entries(formats)) data.setData(type, text)
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  }, formats)
}

test.beforeEach(async ({ context, page, baseURL }) => {
  const login = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: { username: 'editor', password: process.env.RIPPLE_TEST_PASSWORD },
  })
  expect(login.ok()).toBeTruthy()
  await page.goto('/write')
  await page.getByTestId('visual-editor').click()
})

test('pasting a whole Markdown article builds blocks, saves source and undoes in one step', async ({
  page,
}) => {
  const body = page.getByTestId('visual-editor')
  const source =
    '# 架构设计\r\n\r\n> 基线：`AGENTS.md`\r\n\r\n---\r\n\r\n[TOC]\r\n\r\n## 总体链路\r\n\r\n**分类**\r\n\r\n1. 查询\r\n2. 决策\r\n\r\n| 分类 | 说明 |\r\n| --- | --- |\r\n| A | B |\r\n\r\n```js\r\n// **literal**\r\n```'
  await paste(body, { 'text/plain': source })
  await expect(body.locator('h1')).toHaveText('架构设计')
  await expect(body.locator('blockquote code')).toHaveText('AGENTS.md')
  await expect(body.locator('hr')).toHaveCount(1)
  await expect(body.locator('h2')).toHaveText('总体链路')
  await expect(body.locator('strong')).toHaveText('分类')
  await expect(body.locator(':scope > ol > li')).toHaveText(['查询', '决策'])
  await expect(body.locator('table td').first()).toHaveText('A')
  await expect(body.locator('pre code')).toHaveText('// **literal**')
  await expect(body.getByRole('navigation', { name: '文章目录' })).toBeVisible()
  await body.press('Control+z')
  await expect(body).toHaveText('')
  await body.press('Control+y')
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Markdown 源码' })).toHaveValue(/^# 架构设计\n/)
  await page.getByRole('button', { name: '预览', exact: true }).click()
  await expect(page.locator('.editor-preview blockquote code')).toHaveText('AGENTS.md')
})

test('mixed clipboard HTML keeps inline formatting while its literal block markers become Markdown', async ({
  page,
}) => {
  const body = page.getByTestId('visual-editor')
  await paste(body, {
    'text/plain': '# 架构设计\n\n> 文件 AGENTS.md\n\n---\n\n## 总体链路\n\n分类',
    'text/html':
      '<p># 架构设计</p><p>&gt; 文件 <code>AGENTS.md</code></p><p>---</p><p>## 总体链路</p><p><strong>分类</strong></p>',
  })
  await expect(body.locator('h1')).toHaveText('架构设计')
  await expect(body.locator('blockquote code')).toHaveText('AGENTS.md')
  await expect(body.locator('hr')).toHaveCount(1)
  await expect(body.locator('h2')).toHaveText('总体链路')
  await expect(body.locator('strong')).toHaveText('分类')
})

test('inline Markdown replaces only the selection; plain and rich clipboard data retain native behavior', async ({
  page,
}) => {
  const body = page.getByTestId('visual-editor')
  await paste(body, { 'text/plain': '前中后' })
  await body.press('Home')
  await body.press('ArrowRight')
  await body.press('Shift+ArrowRight')
  await paste(body, { 'text/markdown': '**替换**' })
  await expect(body.locator('p')).toHaveText('前替换后')
  await expect(body.locator('strong')).toHaveText('替换')
  await body.press('Control+z')
  await expect(body).toHaveText('前中后')
  await body.press('Control+a')
  await paste(body, {
    'text/plain': '标题\n链接',
    'text/html': '<h2>标题</h2><p><a href="https://example.org/">链接</a></p>',
  })
  await expect(body.locator('h2')).toHaveText('标题')
  await expect(body.getByRole('link')).toHaveAttribute('href', 'https://example.org/')
})

test('Markdown pasted into a code block remains literal', async ({ page }) => {
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('```text\n原文\n```')
  await page.getByRole('button', { name: '即时排版', exact: true }).click()
  const body = page.getByTestId('visual-editor')
  await body.locator('pre').click()
  await body.press('End')
  await paste(body, { 'text/plain': '\n# 保留\n> **原样**' })
  await expect(body.locator('pre code')).toHaveText('原文\n# 保留\n> **原样**')
  await expect(body.locator('h1, blockquote, strong')).toHaveCount(0)
})

test('ordinary Ctrl+V recognizes clipboard Markdown and preserves adjacent draft text', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const body = page.getByTestId('visual-editor')
  await body.pressSequentially('beforeafter')
  await body.press('Home')
  for (let i = 0; i < 6; i++) await body.press('ArrowRight')
  await page.evaluate(() => navigator.clipboard.writeText('## 中间的标题'))
  await body.press('Control+v')
  await expect(body.locator('h2')).toHaveText('中间的标题')
  await expect(body.locator('p')).toHaveText(['before', 'after'])
  await page.reload()
  await expect(body.locator('h2')).toHaveText('中间的标题')
})
