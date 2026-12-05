import { test, expect } from '@playwright/test'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Set RIPPLE_PUBLIC_BASE_URL for read-only public membership checks')

test('anonymous readers see invitation registration and cannot start background audio', async ({
  page,
}) => {
  const errors: string[] = []
  const musicRequests: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/music/')) musicRequests.push(request.url())
  })
  const response = await page.goto(publicBase!)
  expect(response?.status()).toBe(200)
  await page.getByRole('button', { name: '打开音乐播放器', exact: true }).click()
  const panel = page.getByRole('dialog', { name: '音乐播放器', exact: true })
  await expect(panel.getByRole('textbox', { name: '会员用户名' })).toBeVisible()
  await expect(panel.getByRole('button', { name: '开启水声' })).toBeDisabled()
  await panel.getByRole('button', { name: '邀请码注册', exact: true }).click()
  await expect(panel.getByRole('textbox', { name: '邀请码', exact: true })).toBeVisible()
  await page.screenshot({ path: 'artifacts/public-member-desktop.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(panel.getByRole('button', { name: '注册并登录', exact: true })).toBeVisible()
  await page.screenshot({ path: 'artifacts/public-member-phone.png' })
  await expect(page.locator('audio')).not.toHaveAttribute('src', /.+/)
  expect(musicRequests).toEqual([])
  expect(errors).toEqual([])
  for (const path of ['/api/music/status', '/api/member/session']) {
    const result = await page.request.get(publicBase! + path)
    expect(result.status()).toBe(401)
    expect((await result.json()).error.code).toBe('MEMBER_LOGIN_REQUIRED')
  }
})
