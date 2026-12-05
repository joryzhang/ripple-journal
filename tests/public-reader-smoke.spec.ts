import { test, expect } from '@playwright/test'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Set RIPPLE_PUBLIC_BASE_URL to verify an anonymous reading site')

test('the anonymous public site renders desktop and phone articles without editing tools', async ({
  page,
}) => {
  const errors: string[] = []
  const privateRequests: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (
      /^\/api\/(?:auth|music|member)\//.test(path) ||
      /\/assets\/(?:Editor|MembersAdmin|login)[-.]/.test(path)
    )
      privateRequests.push(path)
  })
  const response = await page.goto(publicBase!)
  expect(response?.status()).toBe(200)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('让思绪')
  const first = page.locator('.post-card').first()
  await expect(first).toBeVisible()
  const title = await first.locator('h3').textContent()
  await page.screenshot({ path: 'artifacts/public-reader-desktop.png', fullPage: true })
  await first.click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title!)
  await expect(page.locator('.reading-prose')).toBeVisible()
  // Published posts may contain paragraphs, images or lists without any headings.
  await expect(page.locator('.reading-prose > :not(.article-signoff)').first()).toBeVisible()
  await expect(page.getByRole('link', { name: '编辑文章' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '删除文章' })).toHaveCount(0)
  await expect(page.locator('.mobile-write')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '打开音乐播放器', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '管理邀请码', exact: true })).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: 'artifacts/public-reader-phone.png', fullPage: true })
  for (const path of ['/write', '/login', '/api/auth/session'])
    expect((await page.request.get(publicBase! + path)).status()).toBe(404)
  for (const path of ['/api/member/session', '/api/music/status'])
    expect((await page.request.get(publicBase! + path)).status()).toBe(401)
  expect(errors).toEqual([])
  expect(privateRequests).toEqual([])
})
