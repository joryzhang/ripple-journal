import { test, expect } from '@playwright/test'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!process.env.RIPPLE_VIEWS_ONLINE || !publicBase || !process.env.RIPPLE_TEST_POST_ID, 'Explicit read-only deployment check')

test('the deployed article displays shared statistics without counting QA or administrator visits', async ({
  page,
  context,
  baseURL,
}) => {
  const id = process.env.RIPPLE_TEST_POST_ID!
  const endpoint = `/api/posts/${id}/views`
  const errors: string[] = []
  const counted: boolean[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname === endpoint && response.request().method() === 'POST') {
      counted.push((await response.json()).counted)
    }
  })
  // Default HeadlessChrome is deliberately excluded, so this check does not inflate real visits.
  await page.goto(publicBase! + '/post/' + id)
  await expect(page.locator('.article-views')).toHaveText(/^[\d,]+ 次访问$/)
  await expect(page.locator('.article-author')).not.toContainText('分钟阅读')
  expect(counted.length).toBeGreaterThan(0)
  expect(counted.every((value) => value === false)).toBe(true)
  await page.screenshot({ path: 'artifacts/views-online-public.png', fullPage: true })

  const login = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: { username: 'editor', password: process.env.RIPPLE_TEST_PASSWORD },
  })
  expect(login.status()).toBe(200)
  const adminMethods: string[] = []
  page.on('request', (request) => {
    if (
      new URL(request.url()).origin === new URL(baseURL!).origin &&
      new URL(request.url()).pathname === endpoint
    )
      adminMethods.push(request.method())
  })
  await page.goto(baseURL! + '/post/' + id)
  await expect(page.locator('.article-views')).toHaveText(/^[\d,]+ 次访问$/)
  await page.setViewportSize({ width: 775, height: 835 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: 'artifacts/views-online-admin.png', fullPage: true })
  expect(adminMethods).toEqual(['GET'])
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(page.locator('.article-views')).toBeVisible()
  expect(errors).toEqual([])
})
