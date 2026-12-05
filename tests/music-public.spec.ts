import { test, expect } from '@playwright/test'
import type { Page, Route } from '@playwright/test'

const publicBase = process.env.RIPPLE_PUBLIC_BASE_URL
test.skip(!publicBase, 'Requires an isolated server with a configured public origin')
const cdnUrl = (id: string, quality: string) =>
  `https://m801.music.126.net/fixture-${id}-${quality}.wav`
const ticket = '/api/music/audio/' + 'a'.repeat(48)
const profile = { id: 'fixture-member', username: '测试会员', expiresAt: Date.now() + 3_600_000 }
const qrImage =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD2kAAAAASUVORK5CYII='

// The official audio URL returns a silent PCM fixture for real browser decoding.
function silentWave() {
  const bytes = 8000 * 30 * 2
  const wave = Buffer.alloc(44 + bytes)
  wave.write('RIFF', 0)
  wave.writeUInt32LE(36 + bytes, 4)
  wave.write('WAVEfmt ', 8)
  wave.writeUInt32LE(16, 16)
  wave.writeUInt16LE(1, 20)
  wave.writeUInt16LE(1, 22)
  wave.writeUInt32LE(8000, 24)
  wave.writeUInt32LE(16000, 28)
  wave.writeUInt16LE(2, 32)
  wave.writeUInt16LE(16, 34)
  wave.write('data', 36)
  wave.writeUInt32LE(bytes, 40)
  return wave
}

type MockState = {
  member: boolean
  connected: boolean
  musicExpired: boolean
  memberExpired: boolean
  loginStarts: number
  loginChecks: number
  requests: string[]
  media: string[]
  playbacks: { id: string; quality: string }[]
  source: string | null
  delivery: string
  failedCdn: boolean
  registrations: { username: string; password: string; invite?: string }[]
}

async function mocks(page: Page, options: Partial<MockState> = {}) {
  const state: MockState = {
    member: true,
    connected: true,
    musicExpired: false,
    memberExpired: false,
    loginStarts: 0,
    loginChecks: 0,
    requests: [],
    media: [],
    playbacks: [],
    source: null,
    delivery: 'direct',
    failedCdn: false,
    registrations: [],
    ...options,
  }
  const wave = silentWave()
  const media = async (route: Route) => {
    state.media.push(route.request().url())
    if (state.failedCdn) return route.fulfill({ status: 403, body: 'Unavailable' })
    const match = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || '')
    const start = match ? Number(match[1]) : 0
    const end = match?.[2] ? Math.min(Number(match[2]), wave.length - 1) : wave.length - 1
    return route.fulfill({
      status: match ? 206 : 200,
      contentType: 'audio/wav',
      headers: {
        'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1),
        ...(match ? { 'Content-Range': `bytes ${start}-${end}/${wave.length}` } : {}),
      },
      body: wave.subarray(start, end + 1),
    })
  }
  await page.route('https://m801.music.126.net/**', media)
  await page.route('**/api/member/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    state.requests.push(path)
    const reply = (json: unknown, status = 200) => route.fulfill({ status, json })
    if (path.endsWith('/session'))
      return state.member
        ? reply(profile)
        : reply({ error: { code: 'MEMBER_LOGIN_REQUIRED', message: '请先登录会员' } }, 401)
    if (path.endsWith('/login') || path.endsWith('/register')) {
      state.registrations.push(request.postDataJSON())
      state.member = true
      return reply(profile)
    }
    if (path.endsWith('/logout')) {
      state.member = false
      state.connected = false
      return reply({ ok: true })
    }
    throw new Error(`Unexpected member endpoint ${path}`)
  })
  await page.route('**/api/music/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    state.requests.push(path)
    const reply = (json: unknown, status = 200) => route.fulfill({ status, json })
    if (path.includes('/audio/')) return media(route)
    if (path.endsWith('/playback')) {
      const { id, quality } = request.postDataJSON()
      state.playbacks.push({ id, quality })
      return reply({
        url: state.source ?? cdnUrl(id, quality),
        delivery: state.delivery,
        quality: quality === 'sky' ? 'exhigh' : quality,
        bitrate: 320000,
        format: 'wav',
        trial: id === '102',
        durationMs: 30000,
      })
    }
    if (path.endsWith('/status'))
      return reply({
        connected: state.connected,
        ...(state.connected ? { profile: { id: '1', nickname: '静音测试' } } : {}),
      })
    if (path.endsWith('/playlists'))
      return reply({
        items: [{ id: '11', name: '静音测试歌单', trackCount: 2 }],
        hasMore: false,
        nextOffset: null,
      })
    if (path.endsWith('/tracks')) {
      if (state.memberExpired)
        return reply({ error: { code: 'MEMBER_LOGIN_REQUIRED', message: '会员登录已过期' } }, 401)
      if (state.musicExpired)
        return reply({ error: { code: 'MUSIC_SESSION_EXPIRED', message: '音乐会话已过期' } }, 401)
      return reply({
        items: [
          { id: '101', name: '静音测试', artists: '合成音频', album: '', durationMs: 30000 },
          { id: '102', name: '另一首', artists: '合成音频', album: '', durationMs: 30000 },
        ],
        hasMore: false,
        nextOffset: null,
      })
    }
    if (path.endsWith('/login/start')) {
      state.loginStarts++
      return reply({ loginId: 'a'.repeat(48), qrImage, expiresAt: Date.now() + 180000 })
    }
    if (path.endsWith('/login/check')) {
      state.loginChecks++
      state.connected = true
      return reply({ state: 'connected', profile: { id: '1', nickname: '静音测试' } })
    }
    if (path.endsWith('/logout')) {
      state.connected = false
      return reply({ connected: false })
    }
    throw new Error(`Unexpected music endpoint ${path}`)
  })
  return state
}

async function open(page: Page) {
  await page.getByRole('button', { name: /^打开音乐播放器/ }).click()
  const panel = page.getByRole('dialog', { name: '音乐播放器', exact: true })
  await expect(panel).toBeVisible()
  return panel
}

async function openTrack(page: Page) {
  const panel = await open(page)
  await panel.getByRole('button', { name: /静音测试歌单/ }).click()
  return panel
}

test('public music waits for opening, requires membership for water, and supports invite registration', async ({
  page,
}) => {
  const state = await mocks(page, { member: false, connected: false })
  await page.goto(publicBase!)
  await expect(page.locator('.post-card').first()).toBeVisible()
  expect(state.requests).toEqual([])
  const panel = await open(page)
  await expect(panel.getByRole('heading', { name: '登录后，听一会儿' })).toBeVisible()
  await expect(panel.getByRole('button', { name: '开启水声' })).toBeDisabled()
  expect(state.requests).toEqual(['/api/member/session'])
  await panel.getByRole('button', { name: '邀请码注册', exact: true }).click()
  await panel.getByRole('textbox', { name: '会员用户名' }).fill('测试会员')
  await panel.getByLabel('会员密码').fill('fixture-password-only')
  await panel.getByRole('textbox', { name: '邀请码', exact: true }).fill('fixture-invite-code')
  await panel.getByRole('button', { name: '注册并登录', exact: true }).click()
  await expect(panel.getByRole('button', { name: '扫码登录网易云' })).toBeVisible()
  expect(state.registrations).toEqual([
    { username: '测试会员', password: 'fixture-password-only', invite: 'fixture-invite-code' },
  ])
  expect(state.requests).toContain('/api/music/status')
  expect(state.loginStarts).toBe(0)
  await expect(panel.getByRole('button', { name: '开启水声' })).toBeEnabled()
  await panel.getByRole('button', { name: '开启水声' }).click()
  await expect(panel.getByRole('button', { name: '关闭水声' })).toBeVisible()
  await panel.getByRole('button', { name: '退出会员登录' }).click()
  await expect(panel.getByRole('button', { name: '开启水声' })).toBeDisabled()
  await expect(panel.getByRole('button', { name: '登录会员', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '写点什么' })).toHaveCount(0)
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).some((key) => /member|cookie|invite|password/i.test(key)),
    ),
  ).toBe(false)
})

test('member login requests QR only on click and polls no sooner than three seconds', async ({
  page,
}) => {
  await page.clock.install()
  const state = await mocks(page, { member: false, connected: false })
  await page.goto(publicBase!)
  const panel = await open(page)
  await panel.getByRole('textbox', { name: '会员用户名' }).fill('fixture-member')
  await panel.getByLabel('会员密码').fill('fixture-password-only')
  await panel.getByRole('button', { name: '登录会员', exact: true }).click()
  await expect(panel.getByRole('button', { name: '扫码登录网易云' })).toBeVisible()
  expect(state.loginStarts).toBe(0)
  const frozenAt = await page.evaluate(() => Date.now() + 10_000)
  await page.clock.pauseAt(new Date(frozenAt))
  await panel.getByRole('button', { name: '扫码登录网易云' }).click()
  await expect(panel.getByRole('img', { name: '网易云音乐登录二维码' })).toBeVisible()
  await expect(panel).toContainText('最长 8 小时')
  await page.clock.runFor(2999)
  expect(state.loginChecks).toBe(0)
  await page.clock.runFor(1)
  await expect(panel.getByRole('button', { name: /静音测试歌单/ })).toBeVisible()
  expect(state.loginStarts).toBe(1)
  expect(state.loginChecks).toBe(1)
  expect(state.requests.some((path) => path.startsWith('/api/auth/'))).toBe(false)
})

test('member logout waits for confirmation and blocks login until a failed logout is retried', async ({
  page,
}) => {
  await mocks(page)
  let settle: ((status: number) => Promise<void>) | undefined
  await page.route('**/api/member/logout', async (route) => {
    await new Promise<void>((resolve) => {
      settle = async (status) => {
        await route.fulfill(
          status === 204
            ? { status: 204, body: '' }
            : { status, json: { error: { code: 'UNAVAILABLE', message: '服务器暂时不可用' } } },
        )
        resolve()
      }
    })
  })
  await page.goto(publicBase!)
  const panel = await openTrack(page)
  await panel.getByRole('button', { name: '播放 静音测试，合成音频' }).click()
  await expect(page.locator('audio')).toHaveJSProperty('paused', false)
  await panel.getByRole('button', { name: '退出会员登录' }).click()
  await expect(panel.getByRole('status')).toContainText('正在退出会员…')
  await expect(panel.getByRole('textbox', { name: '会员用户名' })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: '邀请码注册', exact: true })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: '开启水声' })).toBeDisabled()
  await expect(page.locator('audio')).not.toHaveAttribute('src', /.+/)
  await expect.poll(() => typeof settle).toBe('function')
  const failLogout = settle!
  settle = undefined
  await failLogout(503)
  await expect(panel.getByRole('alert')).toContainText('服务器尚未确认退出')
  await expect(panel.getByRole('textbox', { name: '会员用户名' })).toHaveCount(0)
  await panel.getByRole('button', { name: '重试退出会员' }).click()
  await expect(panel.getByRole('status')).toContainText('正在退出会员…')
  await expect.poll(() => typeof settle).toBe('function')
  await settle!(204)
  await expect(panel.getByRole('button', { name: '登录会员', exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: '开启水声' })).toBeDisabled()
})

test('public playback resolves each requested quality on the server and streams the returned CDN URL', async ({
  page,
}) => {
  const state = await mocks(page)
  await page.goto(publicBase!)
  const panel = await openTrack(page)
  expect(state.playbacks).toEqual([])
  await panel.getByRole('button', { name: '播放 静音测试，合成音频' }).click()
  const audio = page.locator('audio')
  const quality = panel.getByRole('combobox', { name: '播放音质' })
  await expect(quality).toHaveValue('lossless')
  await expect(audio).toHaveAttribute('src', cdnUrl('101', 'lossless'))
  await expect(audio).toHaveJSProperty('duration', 30)
  await expect(audio).toHaveJSProperty('paused', false)
  await quality.selectOption('sky')
  await expect(audio).toHaveAttribute('src', cdnUrl('101', 'sky'))
  await expect(panel.getByText('极高 · WAV · 320 kbps', { exact: true })).toBeVisible()
  await expect(panel.getByRole('status')).toContainText('未返回所选音质')
  await panel.getByRole('button', { name: '下一首', exact: true }).click()
  await expect(audio).toHaveAttribute('src', cdnUrl('102', 'sky'))
  await expect(panel.getByText('试听', { exact: true })).toBeVisible()
  expect(state.playbacks).toEqual([
    { id: '101', quality: 'lossless' },
    { id: '101', quality: 'sky' },
    { id: '102', quality: 'sky' },
  ])
  expect(state.requests.some((path) => path.includes('/audio/'))).toBe(false)
  await panel.getByRole('button', { name: '收起音乐播放器', exact: true }).click()
  await page.getByRole('link', { name: '关于', exact: true }).click()
  await expect(audio).toHaveJSProperty('paused', false)
})

test('public player rejects proxy responses, unsafe URLs and spoofed CDN hosts before loading audio', async ({
  page,
}) => {
  const state = await mocks(page)
  await page.goto(publicBase!)
  const panel = await openTrack(page)
  for (const bad of [
    ticket,
    'http://m801.music.126.net/a.mp3',
    'https://user:pass@m801.music.126.net/a.mp3',
    'https://m801.music.126.net:443/a.mp3',
    'https://music.126.net/a.mp3',
    'https://m801.music.126.net.evil.example/a.mp3',
  ]) {
    state.source = bad
    await panel.getByRole('button', { name: '播放 静音测试，合成音频' }).click()
    await expect(panel.getByRole('alert')).toContainText('音源暂时无法直连')
    await expect(page.locator('audio')).not.toHaveAttribute('src', /.+/)
  }
  state.source = null
  state.delivery = 'proxy'
  await panel.getByRole('button', { name: '播放 静音测试，合成音频' }).click()
  await expect(panel.getByRole('alert')).toContainText('音源暂时无法直连')
  expect(state.media).toEqual([])
  expect(state.requests.some((path) => path.includes('/audio/'))).toBe(false)
})

test('a failed public CDN does not fall back to the blog proxy and a new track can play', async ({
  page,
}) => {
  const state = await mocks(page, { failedCdn: true })
  await page.goto(publicBase!)
  const panel = await openTrack(page)
  await panel.getByRole('button', { name: '播放 静音测试，合成音频' }).click()
  await expect(panel.getByRole('alert')).toContainText('切换音质')
  state.failedCdn = false
  await panel.getByRole('button', { name: '播放 另一首，合成音频' }).click()
  await expect(page.locator('audio')).toHaveAttribute('src', cdnUrl('102', 'lossless'))
  await expect(page.locator('audio')).toHaveJSProperty('paused', false)
  await expect(panel.getByRole('alert')).toHaveCount(0)
  expect(state.requests.some((path) => path.includes('/audio/'))).toBe(false)
})

test('music and member expiry reset their own sessions without navigating to admin login', async ({
  page,
}) => {
  const state = await mocks(page, { musicExpired: true })
  await page.goto(publicBase!)
  const panel = await openTrack(page)
  await expect(panel.getByRole('alert')).toContainText('重新扫码')
  await expect(panel.getByRole('button', { name: '扫码登录网易云' })).toBeVisible()
  await expect(panel.getByRole('button', { name: '退出会员登录' })).toBeVisible()
  await expect(page.locator('audio')).not.toHaveAttribute('src', /.+/)
  expect(page.url()).toBe(publicBase! + '/')
  state.musicExpired = false
  state.memberExpired = true
  state.connected = true
  await page.reload()
  const reopened = await openTrack(page)
  await expect(reopened.getByRole('button', { name: '登录会员', exact: true })).toBeVisible()
  await expect(reopened.getByRole('button', { name: '开启水声' })).toBeDisabled()
  expect(page.url()).toBe(publicBase! + '/')
})

test('the admin accepts its own audio ticket and rejects CDN delivery without using public member auth', async ({
  page,
  context,
  baseURL,
}) => {
  expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname)
  const login = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: { username: 'editor', password: process.env.RIPPLE_TEST_PASSWORD },
  })
  expect(login.ok()).toBe(true)
  const state = await mocks(page, { delivery: 'proxy', source: ticket })
  await page.goto('/')
  const panel = await openTrack(page)
  await panel.getByRole('button', { name: '播放 静音测试，合成音频' }).click()
  await expect(page.locator('audio')).toHaveAttribute('src', new URL(ticket, baseURL!).href)
  await expect(page.locator('audio')).toHaveJSProperty('paused', false)
  await expect(panel.getByRole('combobox', { name: '播放音质' })).toHaveValue('lossless')
  state.source = null
  state.delivery = 'direct'
  await panel.getByRole('combobox', { name: '播放音质' }).selectOption('hires')
  await expect(panel.getByRole('alert')).toContainText('暂时无法播放这首歌')
  await expect(page.locator('audio')).toHaveAttribute('src', new URL(ticket, baseURL!).href)
  expect(state.playbacks).toEqual([
    { id: '101', quality: 'lossless' },
    { id: '101', quality: 'hires' },
  ])
  expect(state.requests.some((path) => path.startsWith('/api/member/'))).toBe(false)
})

test('admin invitation controls generate a one-time visible code and revoke it without browser persistence', async ({
  page,
  context,
  baseURL,
}) => {
  expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname)
  const login = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: { username: 'editor', password: process.env.RIPPLE_TEST_PASSWORD },
  })
  expect(login.ok()).toBe(true)
  const id = 'f'.repeat(32)
  const invite = { id, createdAt: Date.now(), expiresAt: Date.now() + 7 * 86400000 }
  let generated = false
  let revoked = false
  await page.route('**/api/member-invites**', async (route) => {
    const method = route.request().method()
    if (method === 'GET')
      return route.fulfill({
        json: { items: generated ? [{ ...invite, used: false, revoked }] : [] },
      })
    if (method === 'POST') {
      generated = true
      return route.fulfill({ json: { invite: { ...invite, code: 'fixture-invite-once' } } })
    }
    expect(method).toBe('DELETE')
    expect(route.request().url()).toContain(id)
    revoked = true
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '管理邀请码', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '管理会员邀请码', exact: true })
  await dialog.getByRole('button', { name: '生成邀请码', exact: true }).click()
  await expect(dialog.getByRole('textbox', { name: '新邀请码', exact: true })).toHaveValue(
    'fixture-invite-once',
  )
  await expect(dialog).toContainText('关闭窗口后无法再次查看')
  await dialog.getByRole('button', { name: '关闭邀请码管理' }).click()
  await page.getByRole('button', { name: '管理邀请码', exact: true }).click()
  await expect(dialog.getByRole('textbox', { name: '新邀请码', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: /^撤销 / }).click()
  await expect(dialog.locator('.members-admin-state')).toHaveText('已撤销')
  expect(revoked).toBe(true)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    'fixture-invite-once',
  )
})
