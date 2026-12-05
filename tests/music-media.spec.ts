import { test, expect } from '@playwright/test'

// A silent PCM fixture exercises the browser's real media pipeline without playing sound.
function silentWave(seconds: number) {
  const sampleRate = 8000
  const bytes = sampleRate * seconds * 2
  const buffer = Buffer.alloc(44 + bytes)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + bytes, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(bytes, 40)
  return buffer
}

test('real browser audio decodes, keeps playing across routes, pauses and seeks', async ({
  page,
  context,
  baseURL,
}) => {
  const login = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: { username: 'editor', password: process.env.RIPPLE_TEST_PASSWORD },
  })
  expect(login.ok()).toBe(true)
  const wave = silentWave(30)
  const audioRanges: string[] = []
  await page.route('**/api/music/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const reply = (value: unknown) => route.fulfill({ json: value })
    if (path.endsWith('/status'))
      return reply({ connected: true, profile: { id: '1', nickname: '音频测试' } })
    if (path.endsWith('/playlists'))
      return reply({
        items: [{ id: '11', name: '媒体验证', trackCount: 1 }],
        hasMore: false,
        nextOffset: null,
      })
    if (path.endsWith('/tracks'))
      return reply({
        items: [{ id: '101', name: '静音验证', artists: '本地测试', album: '', durationMs: 30000 }],
        hasMore: false,
        nextOffset: null,
      })
    if (path === '/api/music/playback') {
      expect(route.request().postDataJSON()).toEqual({ id: '101', quality: 'lossless' })
      return reply({
        url: '/api/music/audio/' + 'a'.repeat(48),
        quality: 'lossless',
        bitrate: 128000,
        format: 'wav',
        trial: false,
      })
    }
    if (path !== '/api/music/audio/' + 'a'.repeat(48))
      throw new Error(`Unexpected music request ${path}`)
    const range = route.request().headers().range
    if (!range)
      return route.fulfill({
        status: 200,
        contentType: 'audio/wav',
        headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String(wave.length) },
        body: wave,
      })
    audioRanges.push(range)
    const match = /^bytes=(\d+)-(\d*)$/.exec(range)
    const start = match ? Number(match[1]) : wave.length
    const end = match?.[2] ? Math.min(Number(match[2]), wave.length - 1) : wave.length - 1
    if (start > end)
      return route.fulfill({
        status: 416,
        headers: { 'Content-Range': `bytes */${wave.length}` },
      })
    return route.fulfill({
      status: 206,
      contentType: 'audio/wav',
      headers: {
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${wave.length}`,
        'Content-Length': String(end - start + 1),
      },
      body: wave.subarray(start, end + 1),
    })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '打开音乐播放器', exact: true }).click()
  const panel = page.getByRole('dialog', { name: '音乐播放器', exact: true })
  await panel.getByRole('button', { name: /媒体验证/ }).click()
  await panel.getByRole('button', { name: '播放 静音验证，本地测试' }).click()
  const audio = page.locator('audio')
  await expect(audio).toHaveJSProperty('paused', false)
  await expect.poll(() => audio.evaluate((node) => (node as HTMLAudioElement).duration)).toBe(30)
  await expect
    .poll(() =>
      audio.evaluate((node) => {
        const { seekable } = node as HTMLAudioElement
        return Array.from({ length: seekable.length }, (_, index) => [
          seekable.start(index),
          seekable.end(index),
        ])
      }),
    )
    .toEqual([[0, 30]])
  expect(audioRanges).toContain('bytes=0-')
  await expect
    .poll(() => audio.evaluate((node) => (node as HTMLAudioElement).currentTime))
    .toBeGreaterThan(0)
  await audio.evaluate((node) => node.setAttribute('data-test-instance', 'same-audio'))
  await panel.getByRole('button', { name: '收起音乐播放器', exact: true }).click()
  await page.getByRole('link', { name: '灵感', exact: true }).click()
  await expect(page).toHaveURL(/\/notes$/)
  await expect(audio).toHaveAttribute('data-test-instance', 'same-audio')
  await expect(audio).toHaveJSProperty('paused', false)
  await page.getByRole('button', { name: /^打开音乐播放器/ }).click()
  await panel.getByRole('button', { name: '暂停音乐', exact: true }).click()
  await expect(audio).toHaveJSProperty('paused', true)
  const seek = panel.getByRole('slider', { name: '播放进度', exact: true })
  await seek.press('Home')
  await seek.press('ArrowRight')
  await expect(seek).toHaveValue('0.1')
  await expect
    .poll(() => audio.evaluate((node) => (node as HTMLAudioElement).currentTime))
    .toBeCloseTo(0.1, 1)
  await panel.getByRole('button', { name: '播放音乐', exact: true }).click()
  await expect(audio).toHaveJSProperty('paused', false)
})
