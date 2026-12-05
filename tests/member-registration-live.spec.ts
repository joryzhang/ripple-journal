import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Requires an isolated server with a configured public origin')

test('real invite registration grants listening membership once and logout stops water', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname)
  expect(['localhost', '127.0.0.1']).toContain(new URL(publicBase!).hostname)
  const login = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: { username: 'editor', password: process.env.RIPPLE_TEST_PASSWORD },
  })
  expect(login.ok()).toBe(true)
  await page.goto('/')
  await page.getByRole('button', { name: '管理邀请码', exact: true }).click()
  const manager = page.getByRole('dialog', { name: '管理会员邀请码', exact: true })
  const generated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/member-invites' &&
      response.request().method() === 'POST',
  )
  await manager.getByRole('button', { name: '生成邀请码', exact: true }).click()
  const created = await generated
  expect(created.ok()).toBe(true)
  const { invite } = (await created.json()) as { invite: { id: string } }
  const code = await manager.getByRole('textbox', { name: '新邀请码', exact: true }).inputValue()
  expect(code.length > 20).toBe(true)
  const readerContext = await browser.newContext()
  const reader = await readerContext.newPage()
  let qrRequests = 0
  await reader.route('**/api/music/login/**', (route) => {
    qrRequests++
    return route.abort()
  })
  const username = 'member_' + randomUUID().replaceAll('-', '').slice(0, 12)
  try {
    await reader.goto(publicBase!)
    await reader.getByRole('button', { name: '打开音乐播放器', exact: true }).click()
    const panel = reader.getByRole('dialog', { name: '音乐播放器', exact: true })
    await expect(panel.getByRole('button', { name: '开启水声' })).toBeDisabled()
    await panel.getByRole('button', { name: '邀请码注册', exact: true }).click()
    await panel.getByRole('textbox', { name: '会员用户名' }).fill(username)
    await panel.getByLabel('会员密码').fill('fixture-member-password-only')
    await panel.getByRole('textbox', { name: '邀请码', exact: true }).fill(code)
    const registered = reader.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/member/register',
    )
    await panel.getByRole('button', { name: '注册并登录', exact: true }).click()
    expect((await registered).ok()).toBe(true)
    await expect(panel.getByRole('button', { name: '扫码登录网易云', exact: true })).toBeVisible()
    await expect(panel.getByRole('button', { name: '开启水声' })).toBeEnabled()
    await panel.getByRole('button', { name: '开启水声' }).click()
    await expect(panel.getByRole('button', { name: '关闭水声' })).toBeVisible()
    await panel.getByRole('button', { name: '退出会员登录' }).click()
    await expect(panel.getByRole('button', { name: '登录会员', exact: true })).toBeVisible()
    await expect(panel.getByRole('button', { name: '开启水声' })).toBeDisabled()
    expect((await reader.request.get(publicBase! + '/api/member/session')).status()).toBe(401)
    await expect(reader.getByRole('link', { name: '写点什么' })).toHaveCount(0)
    await expect(reader.getByRole('button', { name: '管理邀请码' })).toHaveCount(0)
    await panel.getByRole('button', { name: '邀请码注册', exact: true }).click()
    await panel.getByRole('textbox', { name: '会员用户名' }).fill(username + '_2')
    await panel.getByLabel('会员密码').fill('fixture-member-password-only')
    await panel.getByRole('textbox', { name: '邀请码', exact: true }).fill(code)
    const reused = reader.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/member/register',
    )
    await panel.getByRole('button', { name: '注册并登录', exact: true }).click()
    expect((await reused).status()).toBe(400)
    await expect(panel.getByRole('alert')).toContainText('邀请码无效、已使用或已过期')
    expect(qrRequests).toBe(0)
  } finally {
    await reader.request.post(publicBase! + '/api/member/logout', {
      headers: { Origin: new URL(publicBase!).origin },
      data: {},
    })
    await readerContext.close()
    await context.request.delete('/api/member-invites/' + invite.id, {
      headers: { Origin: new URL(baseURL!).origin },
    })
  }
})
