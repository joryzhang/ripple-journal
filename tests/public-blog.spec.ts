import { test, expect } from '@playwright/test'
import type { BrowserContext, Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Requires an isolated server with a configured public origin')

const created = new WeakMap<BrowserContext, Set<string>>()
const runtimeErrors = new WeakMap<Page, string[]>()
const article = (id: string, published = true) => ({
  id,
  title: `公开站测试 ${id}`,
  excerpt: '后台发布的文字，访客可以直接阅读。',
  content: '## 一点回响\n\n这些文字在后台保存，公开站只负责阅读。',
  category: '生活随笔',
  date: '2026-10-18',
  image: '',
  published,
})

test.beforeEach(async ({ page, context, baseURL }) => {
  // These mutation tests must never target the real publishing service.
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
    if (response.request().method() === 'PUT' && response.ok()) {
      const id = new URL(response.url()).pathname.match(/^\/api\/posts\/([^/]+)$/)?.[1]
      if (id) ids.add(id)
    }
  })
  const errors: string[] = []
  runtimeErrors.set(page, errors)
  page.on('pageerror', (error) => errors.push(error.message))
})

test.afterEach(async ({ context, page, baseURL }) => {
  for (const id of created.get(context) || []) {
    expect(
      (
        await context.request.delete(`/api/posts/${id}`, {
          headers: { Origin: new URL(baseURL!).origin },
        })
      ).status(),
    ).toBe(204)
  }
  expect(runtimeErrors.get(page)).toEqual([])
})

test('anonymous readers can browse and search without private controls or private requests', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (request) => requests.push(new URL(request.url()).pathname))
  await page.goto(publicBase!)
  await expect(page.locator('.post-card').first()).toBeVisible()
  for (const label of ['写点什么', '编辑文章', '删除文章', '退出登录', '管理邀请码']) {
    await expect(page.getByRole('button', { name: label, exact: false })).toHaveCount(0)
    await expect(page.getByRole('link', { name: label, exact: false })).toHaveCount(0)
  }
  await page.getByRole('button', { name: '搜索文章' }).click()
  await page.getByRole('textbox', { name: '搜索关键词' }).fill('呼吸感')
  await page.locator('.search-results a').first().click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('好的设计，应该有呼吸感')
  await expect(page.locator('.reading-prose')).toContainText('留白也是一种语言')
  await page.getByRole('link', { name: '关于', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('很高兴')
  await expect(page.getByRole('button', { name: '打开音乐播放器', exact: true })).toBeVisible()
  expect(requests.filter((path) => /\/api\/(?:auth|music|member)\//.test(path))).toEqual([])
  expect(
    requests.filter((path) => /\/assets\/(?:Editor|MembersAdmin|login)[-.]/.test(path)),
  ).toEqual([])
})

test('publishing, updating, cancelling deletion and deleting reach a separate anonymous reader', async ({
  page,
  browser,
}) => {
  const title = `一篇新的公开文章 ${randomUUID()}`
  await page.goto('/write')
  await page.getByRole('textbox', { name: '文章标题' }).fill(title)
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await page
    .getByRole('textbox', { name: 'Markdown 源码' })
    .fill('## 今日\n\n把一点新想法留在这里。')
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await page.getByRole('button', { name: '发布到博客', exact: true }).click()
  await expect(page).toHaveURL(/\/post\//)
  const path = new URL(page.url()).pathname
  const readerContext = await browser.newContext()
  const reader = await readerContext.newPage()
  try {
    await reader.goto(publicBase! + path)
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText(title)
    await expect(reader.getByRole('link', { name: '编辑文章' })).toHaveCount(0)
    await page.getByRole('link', { name: '编辑文章' }).click()
    await page.getByRole('textbox', { name: '文章标题' }).fill(title + ' 更新')
    await reader.reload()
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText(title)
    await page.getByRole('button', { name: '更新文章', exact: true }).click()
    await page.getByRole('button', { name: '保存并更新文章' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title + ' 更新')
    await reader.reload()
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText(title + ' 更新')
    await page.getByRole('button', { name: '删除文章', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '确认删除文章', exact: true })
    await expect(dialog).toContainText(title)
    await dialog.getByRole('button', { name: '保留文章', exact: true }).click()
    await reader.reload()
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText(title + ' 更新')
    await page.getByRole('button', { name: '删除文章', exact: true }).click()
    await page
      .getByRole('dialog', { name: '确认删除文章', exact: true })
      .getByRole('button', { name: '确认删除' })
      .click()
    await expect(page).toHaveURL(/\/$/)
    await reader.reload()
    await expect(reader.getByRole('heading', { level: 1 })).toContainText('这片水面')
    expect(
      (await reader.request.get(publicBase! + '/api' + path.replace('/post/', '/posts/'))).status(),
    ).toBe(404)
  } finally {
    await readerContext.close()
  }
})

test('only-me posts are readable in the admin and can be made public', async ({
  page,
  browser,
  context,
  baseURL,
}) => {
  const unique = randomUUID()
  const title = `只留给自己的文字 ${unique}`
  const body = '只有作者可以看到这段文字。'
  await page.goto('/write')
  const png = await page.evaluate((label) => {
    const canvas = document.createElement('canvas')
    canvas.width = 300
    canvas.height = 40
    const context = canvas.getContext('2d')!
    context.fillText(label, 10, 20)
    return canvas.toDataURL('image/png').split(',')[1]
  }, unique)
  const upload = await context.request.post('/api/images', {
    headers: { Origin: new URL(baseURL!).origin, 'Content-Type': 'image/png' },
    data: Buffer.from(png, 'base64'),
  })
  expect(upload.status()).toBe(201)
  const { url: mediaPath } = (await upload.json()) as { url: string }
  expect(mediaPath).toMatch(/^\/media\/[a-f0-9]{48}\.webp$/)
  const content = `${body}\n\n![仅作者配图](${mediaPath})`

  await page.getByRole('textbox', { name: '文章标题' }).fill(title)
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill(content)
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  const visibility = page.getByRole('combobox', { name: '可见范围' })
  await expect(visibility).toHaveValue('public')
  await visibility.selectOption({ label: '仅自己可见' })
  await page.getByRole('button', { name: '发布到博客', exact: true }).click()
  await expect(page).toHaveURL(/\/post\//)
  const path = new URL(page.url()).pathname
  const postId = path.split('/').at(-1)!
  const apiPath = `/api/posts/${postId}`
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
  await expect(page.locator('.reading-prose')).toContainText(body)
  await expect(page.getByText('仅自己可见', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '放大图片：仅作者配图' })).toHaveJSProperty(
    'naturalWidth',
    300,
  )

  const adminCookie = (await context.cookies(baseURL!))
    .map(({ name, value }) => `${name}=${value}`)
    .join('; ')
  const updateVisibility = async (label: '公开' | '仅自己可见', current: 'private' | 'public') => {
    await page.getByRole('link', { name: '编辑文章' }).click()
    await page.getByRole('button', { name: '更新文章', exact: true }).click()
    await expect(visibility).toHaveValue(current)
    await visibility.selectOption({ label })
    await page.getByRole('button', { name: '保存并更新文章' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
  }

  const readerContext = await browser.newContext()
  try {
    const reader = await readerContext.newPage()
    const privateList = await reader.request.get(publicBase! + '/api/posts?limit=100')
    expect(privateList.status()).toBe(200)
    expect((await privateList.json()).items.map(({ id }: { id: string }) => id)).not.toContain(
      postId,
    )
    expect((await reader.request.get(publicBase! + apiPath)).status()).toBe(404)
    expect(
      (
        await reader.request.get(publicBase! + apiPath, { headers: { Cookie: adminCookie } })
      ).status(),
    ).toBe(404)
    expect(
      (
        await reader.request.get(publicBase! + mediaPath, { headers: { Cookie: adminCookie } })
      ).status(),
    ).toBe(404)
    const privatePage = await reader.goto(publicBase! + path)
    expect(privatePage?.status()).toBe(404)
    await expect(reader.getByText(title, { exact: true })).toHaveCount(0)
    await expect(reader.getByText(body, { exact: true })).toHaveCount(0)
    await reader.goto(publicBase!)
    await expect(reader.locator('.post-card').first()).toBeVisible()
    await expect(reader.getByText(title, { exact: true })).toHaveCount(0)

    await updateVisibility('公开', 'private')

    const publicApi = await reader.request.get(publicBase! + apiPath)
    expect(publicApi.status()).toBe(200)
    expect((await publicApi.json()).post).toMatchObject({ title, content })
    const publicPage = await reader.goto(publicBase! + path)
    expect(publicPage?.status()).toBe(200)
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText(title)
    await expect(reader.locator('.reading-prose')).toContainText(body)
    await expect(reader.getByRole('button', { name: '放大图片：仅作者配图' })).toHaveJSProperty(
      'naturalWidth',
      300,
    )
    const publicMedia = await reader.request.get(publicBase! + mediaPath)
    expect(publicMedia.status()).toBe(200)
    const etag = publicMedia.headers().etag
    expect(etag).toBeTruthy()

    await updateVisibility('仅自己可见', 'public')
    expect((await reader.request.get(publicBase! + apiPath)).status()).toBe(404)
    expect((await reader.reload())?.status()).toBe(404)
    expect(
      (
        await reader.request.get(publicBase! + mediaPath, { headers: { 'If-None-Match': etag } })
      ).status(),
    ).toBe(404)
  } finally {
    await readerContext.close()
  }
})

test('drafts stay private and public writes stay denied even with the admin cookie', async ({
  page,
  context,
  baseURL,
}) => {
  const id = `draft-${randomUUID()}`
  created.get(context)!.add(id)
  const saved = await context.request.put(`/api/posts/${id}`, {
    headers: { Origin: new URL(baseURL!).origin },
    data: article(id, false),
  })
  expect(saved.status()).toBe(200)
  expect((await context.request.get(publicBase! + `/api/posts/${id}`)).status()).toBe(404)
  await page.goto(publicBase! + `/post/${id}`)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('这片水面')
  const cookies = await context.cookies(baseURL!)
  const cookie = cookies.map((entry) => `${entry.name}=${entry.value}`).join('; ')
  for (const method of ['PUT', 'DELETE', 'POST']) {
    const response = await context.request.fetch(publicBase! + `/api/posts/${id}`, {
      method,
      headers: { Cookie: cookie, Origin: new URL(baseURL!).origin },
      data: article(id),
    })
    expect(response.status(), `public ${method} is denied`).toBe(404)
  }
  for (const path of ['/write', '/login', '/api/auth/session', '/server/seed-posts.json']) {
    expect(
      (await context.request.get(publicBase! + path, { headers: { Cookie: cookie } })).status(),
    ).toBe(404)
  }
  expect(
    (
      await context.request.get(publicBase! + '/api/music/status', { headers: { Cookie: cookie } })
    ).status(),
  ).toBe(401)
})

test('legacy local articles migrate once and cannot resurrect after deletion', async ({
  page,
  context,
  baseURL,
}) => {
  const id = `legacy-${randomUUID()}`
  created.get(context)!.add(id)
  const legacy = article(id)
  await page.addInitScript((post) => {
    if (!sessionStorage.getItem('legacy-initialized')) {
      localStorage.setItem('ripple.posts.v1', JSON.stringify([post]))
      localStorage.removeItem('ripple.posts.server-migrated.v1')
      sessionStorage.setItem('legacy-initialized', '1')
    }
  }, legacy)
  await page.goto(`/post/${id}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(legacy.title)
  expect((await context.request.get(publicBase! + `/api/posts/${id}`)).status()).toBe(200)
  expect(
    (
      await context.request.delete(`/api/posts/${id}`, {
        headers: { Origin: new URL(baseURL!).origin },
      })
    ).status(),
  ).toBe(204)
  await page.evaluate((post) => {
    localStorage.setItem('ripple.posts.v1', JSON.stringify([post]))
    localStorage.removeItem('ripple.posts.server-migrated.v1')
  }, legacy)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('这片水面')
  expect((await context.request.get(publicBase! + `/api/posts/${id}`)).status()).toBe(404)
})

test('a failed server publication leaves the article draft and editor intact', async ({ page }) => {
  await page.goto('/write')
  await page.getByRole('textbox', { name: '文章标题' }).fill('网络中断也保留的草稿')
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('这些文字不能丢失。')
  await page.route('**/api/posts/*', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: '测试连接中断，请重试' } }),
        })
      : route.continue(),
  )
  await page.getByRole('button', { name: '发布文章', exact: true }).click()
  await page.getByRole('button', { name: '发布到博客', exact: true }).click()
  await expect(page).toHaveURL(/\/write$/)
  await expect(page.getByRole('dialog', { name: '发布文章' }).getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: '关闭发布窗口' }).click()
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue('网络中断也保留的草稿')
  await page.reload()
  await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue('网络中断也保留的草稿')
  await expect(page.locator('.tiptap')).toContainText('这些文字不能丢失。')
})

test('the public reading layout fits phones and keeps theme controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  for (const path of ['/', '/notes', '/about', '/post/the-art-of-slowing-down']) {
    await page.goto(publicBase! + path)
    await expect(page.locator('main')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.getByRole('button', { name: '切换深色模式' }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('.reading-prose h2').first()).toBeVisible()
  await page.screenshot({ path: 'artifacts/public-reader-phone-dark.png', fullPage: true })
})

for (const legacy of [true, false]) {
  test(`${legacy ? 'a legacy unversioned' : 'a stale versioned'} draft cannot overwrite a newer server article`, async ({
    page,
    context,
    baseURL,
  }) => {
    const id = `conflict-${randomUUID()}`
    created.get(context)!.add(id)
    const original = article(id)
    const headers = { Origin: new URL(baseURL!).origin }
    const first = await context.request.put(`/api/posts/${id}`, { headers, data: original })
    expect(first.status()).toBe(200)
    const initial = (await first.json()).post
    const newer = { ...initial, title: '另一个设备已经更新的标题' }
    const update = await context.request.put(`/api/posts/${id}`, {
      headers: { ...headers, 'If-Match': `"${initial.revision}"` },
      data: newer,
    })
    expect(update.status()).toBe(200)
    await page.addInitScript(
      ({ post, unversioned }) => {
        const draft = { ...post, title: '本机尚未提交的旧稿', updatedAt: new Date().toISOString() }
        if (unversioned) delete draft.revision
        localStorage.setItem('ripple.drafts.v1', JSON.stringify([draft]))
        localStorage.setItem('ripple.active-draft.v1', draft.id)
      },
      { post: initial, unversioned: legacy },
    )
    await page.goto(`/write/${id}`)
    await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue('本机尚未提交的旧稿')
    if (legacy) {
      await expect(page.getByText(/旧本机|版本/).first()).toBeVisible()
      await page.getByRole('button', { name: '另存为新草稿' }).click()
      await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue(
        '本机尚未提交的旧稿',
      )
      await expect(page.getByRole('button', { name: '发布文章', exact: true })).toBeVisible()
    } else {
      await page.getByRole('button', { name: '更新文章', exact: true }).click()
      await page.getByRole('button', { name: '保存并更新文章' }).click()
      await expect(page.getByRole('dialog', { name: '发布文章' }).getByRole('alert')).toContainText(
        '其他页面',
      )
      await page.getByRole('button', { name: '关闭发布窗口' }).click()
      await expect(page.getByRole('textbox', { name: '文章标题' })).toHaveValue(
        '本机尚未提交的旧稿',
      )
    }
    const server = await context.request.get(`/api/posts/${id}`)
    expect((await server.json()).post.title).toBe(newer.title)
    const reader = await context.request.get(publicBase! + `/api/posts/${id}`)
    expect((await reader.json()).post.title).toBe(newer.title)
  })
}
