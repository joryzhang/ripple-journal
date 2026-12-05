import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
const browserAgent =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
test.skip(!publicBase, 'Requires an isolated admin/public server')
test.use({ userAgent: browserAgent })

const created = new WeakMap<object, string>()
test.beforeEach(async ({ context, baseURL }) => {
  // These tests publish temporary posts and must never mutate the live blog.
  expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname)
  expect(['localhost', '127.0.0.1']).toContain(new URL(publicBase!).hostname)
  const login = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: { username: 'editor', password: process.env.RIPPLE_TEST_PASSWORD },
  })
  expect(login.status()).toBe(200)
  const id = 'visits-' + randomUUID()
  const saved = await context.request.put(`/api/posts/${id}`, {
    headers: { Origin: new URL(baseURL!).origin },
    data: {
      id,
      title: '一篇文字，遇见多少人',
      excerpt: '让每一次真实的阅读留下回响。',
      content: '## 一点回响\n\n打开文字，听见水面上的回声。',
      category: '生活随笔',
      date: '2026-10-20',
      image: '',
      published: true,
    },
  })
  expect(saved.status()).toBe(200)
  created.set(context, id)
})
test.afterEach(async ({ context, baseURL }) => {
  const id = created.get(context)
  if (!id) return
  expect(
    (
      await context.request.delete(`/api/posts/${id}`, {
        headers: { Origin: new URL(baseURL!).origin },
      })
    ).status(),
  ).toBe(204)
})

test('visits persist across refresh; initial parallel tabs count once and admin browsing does not count', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  const id = created.get(context)!
  const endpoint = `/api/posts/${id}/views`
  expect((await context.request.get(publicBase! + endpoint)).status()).toBe(200)
  await page.goto(publicBase! + '/post/' + id)
  await expect(page.locator('.article-views')).toHaveText('1 次访问')
  await expect(page.locator('.article-author')).not.toContainText('分钟阅读')
  await page.reload()
  await expect(page.locator('.article-views')).toHaveText('1 次访问')

  const other = await browser.newContext({ userAgent: browserAgent })
  try {
    const [first, second] = await Promise.all([other.newPage(), other.newPage()])
    await Promise.all([
      first.goto(publicBase! + '/post/' + id),
      second.goto(publicBase! + '/post/' + id),
    ])
    await expect(first.locator('.article-views')).toHaveText('2 次访问')
    await expect(second.locator('.article-views')).toHaveText('2 次访问')
    const cookie = (await other.cookies()).find((item) => item.name.includes('visitor'))
    expect(cookie?.httpOnly).toBe(true)
  } finally {
    await other.close()
  }

  const adminMethods: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === endpoint) adminMethods.push(request.method())
  })
  await page.goto(baseURL! + '/post/' + id)
  await expect(page.locator('.article-views')).toHaveText('2 次访问')
  await page.screenshot({ path: 'artifacts/views-admin-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: 'artifacts/views-admin-mobile.png', fullPage: true })
  expect(adminMethods).toEqual(['GET'])
})

test('a hidden article is read-only until it becomes visible', async ({ page, context }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, 'visibilityState', {
      get: () => Reflect.get(window, 'testVisibility') || 'hidden',
    })
  })
  const id = created.get(context)!
  await page.goto(publicBase! + '/post/' + id)
  await expect(page.locator('.article-views')).toHaveText('0 次访问')
  await page.evaluate(() => {
    Reflect.set(window, 'testVisibility', 'visible')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.locator('.article-views')).toHaveText('1 次访问')
})

test('unavailable statistics are not displayed as a zero count', async ({ page, context }) => {
  const id = created.get(context)!
  await page.route(`**/api/posts/${id}/views`, (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'VIEWS_UNAVAILABLE' } }),
    }),
  )
  await page.goto(publicBase! + '/post/' + id)
  await expect(page.locator('.article-views')).toHaveText('访问量暂不可用')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('一篇文字，遇见多少人')
  await expect(page.locator('.reading-prose')).toContainText('水面上的回声')
})
