import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

type MusicMock = {
  connected: boolean
  statusFailures: number
  trackFailures: number
  loginState: 'waiting' | 'scanned' | 'expired' | 'connected'
  loginStarts: number
  loginChecks: number
  playbacks: { id: string; quality: string }[]
  unexpected: string[]
  runtimeErrors: string[]
}

const mocks = new WeakMap<Page, MusicMock>()
const profile = { id: '7', nickname: '测试听众' }
const playlist = { id: '11', name: '晚风歌单', coverUrl: '', trackCount: 3 }
const tracks = [
  { id: '101', name: '晚风', artists: '测试歌手', album: '测试专辑', durationMs: 180_000 },
  { id: '102', name: '海边', artists: '另一位歌手', album: '测试专辑', durationMs: 200_000 },
  { id: '103', name: '片段', artists: '测试歌手', album: '测试专辑', durationMs: 210_000 },
]
const qrImage =
  'data:image/svg+xml;base64,' +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="160" height="160" fill="white"/><path d="M20 20h40v40H20zM100 20h40v40h-40zM20 100h40v40H20zM90 90h20v20H90z" fill="black"/></svg>',
  ).toString('base64')

async function openPlayer(page: Page) {
  await page.getByRole('button', { name: /^打开音乐播放器/ }).click()
  const panel = page.getByRole('dialog', { name: '音乐播放器', exact: true })
  await expect(panel).toBeVisible()
  return panel
}

async function openTracks(page: Page) {
  const panel = await openPlayer(page)
  await panel.getByRole('button', { name: /晚风歌单.*3 首歌曲/ }).click()
  await expect(panel.getByRole('button', { name: '播放 晚风，测试歌手' })).toBeVisible()
  return panel
}

test.beforeEach(async ({ page }) => {
  const state: MusicMock = {
    connected: true,
    statusFailures: 0,
    trackFailures: 0,
    loginState: 'waiting',
    loginStarts: 0,
    loginChecks: 0,
    playbacks: [],
    unexpected: [],
    runtimeErrors: [],
  }
  mocks.set(page, state)
  page.on('pageerror', (error) => state.runtimeErrors.push(error.message))

  await page.route('**/api/music/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const reply = (value: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) })
    const fail = (message: string, code = 'MUSIC_UNAVAILABLE', status = 502) =>
      reply({ error: { code, message } }, status)

    if (path === '/api/music/status') {
      if (state.statusFailures-- > 0) return fail('音乐服务暂时无法连接，请稍后重试')
      return reply({ connected: state.connected, ...(state.connected ? { profile } : {}) })
    }
    if (path === '/api/music/login/start') {
      state.loginStarts += 1
      return reply({
        loginId: 'a'.repeat(48),
        qrImage,
        expiresAt: Date.now() + 180_000,
      })
    }
    if (path === '/api/music/login/check') {
      state.loginChecks += 1
      expect(request.postDataJSON()).toEqual({ loginId: 'a'.repeat(48) })
      if (state.loginState === 'connected') state.connected = true
      return reply({
        state: state.loginState,
        ...(state.connected ? { profile } : {}),
      })
    }
    if (path === '/api/music/logout') {
      state.connected = false
      return reply({ connected: false })
    }
    if (path === '/api/music/playlists') {
      return reply({ items: [playlist], hasMore: false, nextOffset: null })
    }
    if (path === '/api/music/playlists/11/tracks') {
      if (state.trackFailures-- > 0) return fail('歌单连接暂时中断')
      return reply({ items: tracks, hasMore: false, nextOffset: null })
    }
    if (path === '/api/music/playback') {
      const { id, quality } = request.postDataJSON()
      state.playbacks.push({ id, quality })
      return reply({
        url: '/api/music/audio/' + id.padStart(48, '0'),
        quality: quality === 'sky' ? 'exhigh' : quality,
        format: 'mp3',
        bitrate: 320000,
        trial: id === '103',
      })
    }
    if (/^\/api\/music\/audio\/[a-f0-9]{48}$/.test(path))
      return route.fulfill({ status: 204, body: '' })
    state.unexpected.push(`${request.method()} ${path}`)
    return fail('测试遇到未约定的音乐接口')
  })

  await page.addInitScript(() => {
    if (!sessionStorage.getItem('music-test-initialized')) {
      localStorage.clear()
      sessionStorage.setItem('music-test-initialized', 'yes')
    }
    // These tests cover controls and route persistence, not audio decoding or NetEase access.
    const playing = new WeakSet<HTMLMediaElement>()
    const positions = new WeakMap<HTMLMediaElement, number>()
    Object.defineProperties(HTMLMediaElement.prototype, {
      paused: {
        configurable: true,
        get() {
          return !playing.has(this)
        },
      },
      duration: {
        configurable: true,
        get() {
          return 180
        },
      },
      currentTime: {
        configurable: true,
        get() {
          return positions.get(this) || 0
        },
        set(value: number) {
          positions.set(this, value)
        },
      },
      load: {
        configurable: true,
        value() {
          playing.delete(this)
          positions.set(this, 0)
          queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata')))
        },
      },
      play: {
        configurable: true,
        value() {
          playing.add(this)
          this.dispatchEvent(new Event('play'))
          return Promise.resolve()
        },
      },
      pause: {
        configurable: true,
        value() {
          playing.delete(this)
          this.dispatchEvent(new Event('pause'))
        },
      },
    })
  })

  const password = process.env.RIPPLE_TEST_PASSWORD
  expect(password, 'RIPPLE_TEST_PASSWORD must identify an isolated test account').toBeTruthy()
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: false }).fill('editor')
  await page.getByLabel('密码 PASSWORD', { exact: true }).fill(password!)
  await page.getByRole('button', { name: '回到涟漪' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test.afterEach(async ({ page }) => {
  const state = mocks.get(page)!
  expect(state.unexpected, 'all music requests are handled by local fixtures').toEqual([])
  expect(state.runtimeErrors, 'no browser runtime errors').toEqual([])
})

test('a small circular music control replaces the homepage water prompt and opens on every page', async ({
  page,
}) => {
  await expect(page.getByText('听一会儿水声', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '开启水声', exact: true })).toHaveCount(0)
  const trigger = page.getByRole('button', { name: '打开音乐播放器', exact: true })
  const shape = await trigger.evaluate((button) => {
    const bounds = button.getBoundingClientRect()
    return {
      width: bounds.width,
      height: bounds.height,
      radius: getComputedStyle(button).borderRadius,
    }
  })
  expect(shape.width).toBeGreaterThanOrEqual(40)
  expect(shape.width).toBeLessThanOrEqual(64)
  expect(shape.width).toBe(shape.height)
  expect(shape.radius).toBe('50%')
  await page.screenshot({ path: 'artifacts/music-collapsed.png' })

  for (const path of ['/', '/notes', '/about', '/write', '/post/design-that-breathes']) {
    await page.goto(path)
    const panel = await openPlayer(page)
    await expect(panel.getByRole('heading', { name: '听一会儿', exact: true })).toBeVisible()
    await panel.getByRole('button', { name: '收起音乐播放器', exact: true }).click()
    await expect(panel).toHaveCount(0)
    await expect(page.getByRole('button', { name: '打开音乐播放器', exact: true })).toBeFocused()
  }
})

test('playlist playback requests audio tickets, supports quality switching and displays previews', async ({
  page,
}) => {
  const state = mocks.get(page)!
  const panel = await openTracks(page)
  await panel.getByRole('button', { name: '播放 晚风，测试歌手' }).click()
  const quality = panel.getByRole('combobox', { name: '播放音质' })
  await expect(quality).toHaveValue('lossless')
  await expect(panel.getByText('无损 · MP3 · 320 kbps', { exact: true })).toBeVisible()
  await quality.selectOption('sky')
  await expect(panel.getByRole('status')).toContainText('未返回所选音质')
  await expect(panel.getByText('极高 · MP3 · 320 kbps', { exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: '暂停音乐', exact: true })).toBeEnabled()
  const audio = page.locator('audio')
  await expect(audio).toHaveAttribute(
    'src',
    new URL('/api/music/audio/' + '101'.padStart(48, '0'), page.url()).href,
  )
  await page.screenshot({ path: 'artifacts/music-desktop.png' })

  await panel.getByRole('button', { name: '暂停音乐', exact: true }).click()
  await expect(panel.getByRole('button', { name: '播放音乐', exact: true })).toBeVisible()
  await panel.getByRole('button', { name: '播放音乐', exact: true }).click()
  await expect(panel.getByRole('button', { name: '暂停音乐', exact: true })).toBeVisible()
  const volume = panel.getByRole('slider', { name: '音乐音量' })
  await volume.press('Home')
  await volume.press('ArrowRight')
  await expect(page.locator('audio')).toHaveJSProperty('volume', 0.01)
  const progress = panel.getByRole('slider', { name: '播放进度' })
  await progress.press('Home')
  await progress.press('ArrowRight')
  await expect(page.locator('audio')).toHaveJSProperty('currentTime', 0.1)

  await panel.getByRole('button', { name: '下一首', exact: true }).click()
  await expect(audio).toHaveAttribute(
    'src',
    new URL('/api/music/audio/' + '102'.padStart(48, '0'), page.url()).href,
  )
  await expect(audio).toHaveJSProperty('volume', 0.01)
  await expect(panel.getByRole('button', { name: '播放 海边，另一位歌手' })).toHaveAttribute(
    'aria-current',
    'true',
  )
  await panel.getByRole('button', { name: '下一首', exact: true }).click()
  await expect(audio).toHaveAttribute(
    'src',
    new URL('/api/music/audio/' + '103'.padStart(48, '0'), page.url()).href,
  )
  await expect(panel.getByRole('button', { name: '下一首', exact: true })).toBeDisabled()
  await expect(panel.getByText('试听', { exact: true })).toBeVisible()
  expect(state.playbacks).toEqual([
    { id: '101', quality: 'lossless' },
    { id: '101', quality: 'sky' },
    { id: '102', quality: 'sky' },
    { id: '103', quality: 'sky' },
  ])
  await panel.getByRole('button', { name: '上一首', exact: true }).click()
  await expect(audio).toHaveAttribute(
    'src',
    new URL('/api/music/audio/' + '102'.padStart(48, '0'), page.url()).href,
  )
  await panel.getByRole('button', { name: '退出网易云音乐', exact: true }).click()
  await expect(panel.getByRole('button', { name: '扫码登录网易云', exact: true })).toBeVisible()
  await expect(page.locator('audio')).not.toHaveAttribute('src', /.+/)
  await expect(page.locator('audio')).toHaveJSProperty('paused', true)
  expect(state.connected).toBe(false)
})

test('every advertised quality has its own lookup and unsupported AV3A keeps the current source', async ({
  page,
}) => {
  const state = mocks.get(page)!
  const panel = await openTracks(page)
  await panel.getByRole('button', { name: '播放 晚风，测试歌手' }).click()
  const select = panel.getByRole('combobox', { name: '播放音质' })
  const audio = page.locator('audio')
  await expect(select).toHaveValue('lossless')
  for (const quality of ['exhigh', 'hires', 'jyeffect', 'jymaster', 'sky', 'vivid']) {
    await select.selectOption(quality)
    await expect.poll(() => state.playbacks.at(-1)).toEqual({ id: '101', quality })
    await expect(panel.getByRole('button', { name: '暂停音乐', exact: true })).toBeEnabled()
  }
  await select.selectOption('lossless')
  await expect(panel.getByText('无损 · MP3 · 320 kbps', { exact: true })).toBeVisible()
  const previous = await audio.getAttribute('src')
  await page.route('**/api/music/playback', (route) =>
    route.fulfill({
      json: {
        url: '/api/music/audio/' + 'f'.repeat(48),
        format: 'av3a',
        quality: 'vivid',
        bitrate: 1000000,
        trial: false,
      },
    }),
  )
  await select.selectOption('vivid')
  await expect(panel.getByRole('alert')).toContainText('当前浏览器暂不支持 AV3A 音源')
  await expect(audio).toHaveAttribute('src', previous!)
})

test('closing the panel and navigating between pages keeps the same playing audio element', async ({
  page,
}) => {
  let panel = await openTracks(page)
  await panel.getByRole('button', { name: '播放 晚风，测试歌手' }).click()
  await expect(panel.getByRole('button', { name: '暂停音乐', exact: true })).toBeVisible()
  const audio = page.locator('audio')
  const original = await audio.elementHandle()
  expect(original).not.toBeNull()
  const source = await audio.getAttribute('src')
  await audio.evaluate((element: HTMLAudioElement) => {
    element.currentTime = 37
    element.dispatchEvent(new Event('timeupdate'))
  })
  await panel.getByRole('button', { name: '收起音乐播放器', exact: true }).click()
  await expect(panel).toHaveCount(0)
  await expect(audio).toHaveJSProperty('paused', false)

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '灵感' }).click()
  await expect(page).toHaveURL(/\/notes$/)
  expect(await audio.evaluate((element, previous) => element === previous, original)).toBe(true)
  await expect(audio).toHaveAttribute('src', source!)
  await expect(audio).toHaveJSProperty('currentTime', 37)
  panel = await openPlayer(page)
  await expect(panel.getByRole('button', { name: '暂停音乐', exact: true })).toBeVisible()
  await expect(panel.getByText('0:37', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: /写点什么/ }).click()
  await expect(page).toHaveURL(/\/write$/)
  expect(await audio.evaluate((element, previous) => element === previous, original)).toBe(true)
  await expect(audio).toHaveJSProperty('paused', false)
  await openPlayer(page)
  await page.screenshot({ path: 'artifacts/music-editor.png' })
})

test('QR login reports waiting, phone confirmation, and connection without exposing credentials', async ({
  page,
}) => {
  const state = mocks.get(page)!
  state.connected = false
  await page.clock.install()
  const panel = await openPlayer(page)
  await panel.getByRole('button', { name: '扫码登录网易云', exact: true }).click()
  await expect(panel.getByRole('img', { name: '网易云音乐登录二维码' })).toHaveAttribute(
    'src',
    qrImage,
  )
  await expect(panel.getByRole('status')).toHaveText('用网易云音乐 App 扫码登录')
  state.loginState = 'scanned'
  await page.clock.runFor(3100)
  await expect(panel.getByRole('status')).toHaveText('已扫码，请在手机上确认登录')
  state.loginState = 'connected'
  await page.clock.runFor(3100)
  await expect(panel.getByText('测试听众', { exact: false })).toBeVisible()
  await expect(panel.getByRole('button', { name: /晚风歌单.*3 首歌曲/ })).toBeVisible()
  await expect(panel.getByRole('img', { name: '网易云音乐登录二维码' })).toHaveCount(0)
  expect(state.loginChecks).toBeGreaterThanOrEqual(2)
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
  ).not.toMatch(/MUSIC_U|privateKey|accessToken/)
})

test('an expired QR code can be refreshed and a music account expiry keeps the website signed in', async ({
  page,
}) => {
  const state = mocks.get(page)!
  state.connected = false
  state.loginState = 'expired'
  await page.clock.install()
  const panel = await openPlayer(page)
  await panel.getByRole('button', { name: '扫码登录网易云', exact: true }).click()
  await expect(panel.getByRole('img', { name: '网易云音乐登录二维码' })).toBeVisible()
  await page.clock.runFor(3100)
  await expect(panel.getByRole('status')).toHaveText('二维码已过期，刷新后再试')
  await panel.getByRole('button', { name: '刷新二维码', exact: true }).click()
  await expect.poll(() => state.loginStarts).toBe(2)
  await expect(panel.getByRole('status')).toHaveText('用网易云音乐 App 扫码登录')
  state.loginState = 'connected'
  await page.clock.runFor(3100)
  await expect(panel.getByRole('button', { name: /晚风歌单.*3 首歌曲/ })).toBeVisible()
  await page.route('**/api/music/playlists/11/tracks?**', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'MUSIC_LOGIN_REQUIRED', message: '请重新登录网易云音乐' },
      }),
    }),
  )
  await panel.getByRole('button', { name: /晚风歌单.*3 首歌曲/ }).click()
  await expect(panel.getByRole('alert')).toContainText('网易云登录已过期')
  await expect(panel.getByRole('button', { name: '扫码登录网易云', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
  expect((await page.request.get('/api/auth/session')).status()).toBe(200)
  await panel.getByRole('button', { name: '扫码登录网易云', exact: true }).click()
  await page.clock.runFor(3100)
  await expect(panel.getByRole('button', { name: /晚风歌单.*3 首歌曲/ })).toBeVisible()
  await expect(panel.getByRole('button', { name: '播放 晚风，测试歌手' })).toHaveCount(0)
})

test('logout discards an earlier playlist response before a fresh QR login', async ({ page }) => {
  const state = mocks.get(page)!
  let playlistRequests = 0
  let releaseOld!: () => void
  const oldResponse = new Promise<void>((resolve) => (releaseOld = resolve))
  await page.route('**/api/music/playlists?**', async (route) => {
    playlistRequests += 1
    const firstRequest = playlistRequests === 1
    if (firstRequest) await oldResponse
    await route
      .fulfill({
        json: {
          items: [{ ...playlist, name: firstRequest ? '旧账号的歌单' : '重新登录的歌单' }],
          hasMore: false,
          nextOffset: null,
        },
      })
      .catch(() => {}) // The old request is expected to have been aborted by logout.
  })
  await page.clock.install()
  const panel = await openPlayer(page)
  await expect.poll(() => playlistRequests).toBe(1)
  await panel.getByRole('button', { name: '退出网易云音乐', exact: true }).click()
  await panel.getByRole('button', { name: '扫码登录网易云', exact: true }).click()
  state.loginState = 'connected'
  await page.clock.runFor(3100)
  await expect(panel.getByText('测试听众', { exact: false })).toBeVisible()
  releaseOld()
  await expect(panel.getByRole('button', { name: /重新登录的歌单.*3 首歌曲/ })).toBeVisible()
  await expect(panel.getByRole('button', { name: /旧账号的歌单/ })).toHaveCount(0)
  expect(playlistRequests).toBe(2)
})

test('connection and track-list errors recover before requesting a playback ticket', async ({
  page,
}) => {
  const state = mocks.get(page)!
  state.statusFailures = 1
  const panel = await openPlayer(page)
  await expect(panel.getByRole('alert')).toContainText('音乐服务暂时无法连接')
  await panel.getByRole('button', { name: '重新连接', exact: true }).click()
  state.trackFailures = 1
  await panel.getByRole('button', { name: /晚风歌单.*3 首歌曲/ }).click()
  await expect(panel.getByRole('alert')).toContainText('歌单连接暂时中断')
  await panel.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(panel.getByRole('button', { name: '播放 晚风，测试歌手' })).toBeVisible()
  await panel.getByRole('button', { name: '播放 晚风，测试歌手' }).click()
  await expect(page.locator('audio')).toHaveAttribute(
    'src',
    new URL('/api/music/audio/' + '101'.padStart(48, '0'), page.url()).href,
  )
  await expect(panel.getByRole('alert')).toHaveCount(0)
})

test('the music panel and playback controls fit a phone without horizontal overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const panel = await openTracks(page)
  await panel.getByRole('button', { name: '播放 晚风，测试歌手' }).click()
  await expect(panel.getByRole('button', { name: '暂停音乐', exact: true })).toBeInViewport()
  await expect(panel.getByRole('slider', { name: '音乐音量' })).toBeInViewport()
  await expect(panel.getByRole('combobox', { name: '播放音质' })).toBeInViewport()
  await expect(panel.getByRole('button', { name: '收起音乐播放器', exact: true })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const bounds = await panel.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  expect(bounds!.y).toBeGreaterThanOrEqual(0)
  await page.screenshot({ path: 'artifacts/music-mobile.png' })
})
