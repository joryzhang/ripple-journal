import { test, expect } from '@playwright/test'

test('login protects direct routes, returns to the editor, and logout revokes the session', async ({
  page,
}) => {
  await page.goto('/write')
  await expect(page).toHaveURL(/\/login\?next=/)
  await expect(page.getByRole('heading', { name: '好久不见。' })).toBeVisible()
  await page.getByLabel('用户名', { exact: false }).fill('editor')
  await page.getByLabel('密码 PASSWORD', { exact: true }).fill('incorrect-password')
  await page.getByRole('button', { name: '回到涟漪' }).click()
  await expect(page.getByRole('alert')).toHaveText('用户名或密码不正确')
  await page.getByLabel('密码 PASSWORD', { exact: true }).fill(process.env.RIPPLE_TEST_PASSWORD!)
  await page.getByRole('button', { name: '回到涟漪' }).click()
  await expect(page).toHaveURL(/\/write$/)
  await expect(page.getByRole('textbox', { name: '文章标题' })).toBeVisible()
  await page.goto('/')
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect((await page.request.get('/api/auth/session')).status()).toBe(401)
  await page.goto('/write')
  await expect(page).toHaveURL(/\/login\?next=/)
})

test('login fits a phone and has usable password visibility controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/login')
  const password = page.locator('#password')
  await password.fill('visibility-test')
  await page.getByRole('button', { name: '显示密码' }).click()
  await expect(password).toHaveAttribute('type', 'text')
  await page.getByRole('button', { name: '隐藏密码' }).click()
  await expect(password).toHaveAttribute('type', 'password')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(page.getByRole('button', { name: '回到涟漪' })).toBeInViewport()
})
