import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createApp, createPasswordRecord } from './app.mjs'
import { createMusicHandler } from './music.mjs'

async function fixture(t, overrides = {}, { fetchAudio, ...appOptions } = {}) {
  const origin = 'http://journal.test'
  const calls = []
  const profile = { id: '123', nickname: '试听账号', avatarUrl: '' }
  const provider = {
    status: async () => ({ connected: true, profile }),
    startLogin: async () => ({
      key: 'server-only-qr-key',
      qrImage: 'data:image/png;base64,AAAA',
      expiresAt: Date.now() + 180_000,
    }),
    checkLogin: async (key) => {
      calls.push(key)
      return { state: 'connected', profile }
    },
    logout: async () => {},
    playlists: async (page) => ({ items: [], hasMore: false, nextOffset: null, ...page }),
    tracks: async () => ({ items: [], hasMore: false, nextOffset: null }),
    ...overrides,
  }
  const account = await createPasswordRecord('music-test', 'temporary-test-password')
  const handler = createMusicHandler({ provider, fetchAudio })
  const server = createServer(
    createApp({
      root: process.cwd(),
      account,
      origin,
      secureCookies: false,
      musicHandler: handler,
      audit: () => {},
      ...appOptions,
    }),
  )
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = (path, cookie = '', options = {}) =>
    fetch(base + path, {
      ...options,
      headers: { Cookie: cookie, Origin: origin, ...options.headers },
    })
  const login = async () => {
    const response = await request('/api/auth/login', '', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'music-test', password: 'temporary-test-password' }),
    })
    assert.equal(response.status, 200)
    return response.headers.get('set-cookie').split(';')[0]
  }
  const post = (path, cookie, body = {}) =>
    request('/api/music' + path, cookie, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  return { request, login, post, calls, provider }
}

test('music APIs require the site session, validate origins, methods and bounded input', async (t) => {
  const f = await fixture(t)
  for (const path of ['/status', '/playlists', '/audio/' + 'a'.repeat(48)])
    assert.equal((await f.request('/api/music' + path)).status, 401)
  assert.equal((await f.post('/login/start', '')).status, 401)
  const cookie = await f.login()
  const status = await f.request('/api/music/status', cookie)
  assert.equal(status.status, 200)
  assert.equal(status.headers.get('cache-control'), 'no-store')
  assert.equal((await status.json()).profile.nickname, '试听账号')
  const denied = await f.request('/api/music/login/start', cookie, {
    method: 'POST',
    headers: { Origin: 'https://attacker.example' },
  })
  assert.equal(denied.status, 403)
  assert.equal((await f.request('/api/music/login/start', cookie)).status, 405)
  assert.equal((await f.request('/api/music/arbitrary-upstream', cookie)).status, 404)
  for (const query of ['offset=-1', 'limit=101', 'offset=abc', 'limit=0'])
    assert.equal((await f.request('/api/music/playlists?' + query, cookie)).status, 400)
  assert.equal((await f.post('/login/check', cookie, { loginId: 'bad' })).status, 400)
  assert.equal((await f.post('/login/check', cookie, { loginId: '1'.repeat(3000) })).status, 413)
})

test('admin playback forwards the requested quality and issues a private ticket for the returned source', async (t) => {
  const url = 'https://m801.music.126.net/fixture.mp3'
  const metadata = { quality: 'exhigh', bitrate: 320000, format: 'mp3', trial: true }
  const playback = t.mock.fn(async () => ({ url, ...metadata }))
  const fetchAudio = t.mock.fn(
    async () =>
      new Response('song', {
        status: 206,
        headers: { 'Content-Type': 'audio/mpeg', 'Content-Range': 'bytes 0-3/98' },
      }),
  )
  const f = await fixture(t, { playback }, { fetchAudio })
  assert.equal((await f.post('/playback', '', { id: '123' })).status, 401)
  const cookie = await f.login()
  assert.equal((await f.post('/playback', cookie, { id: '123', quality: 'unknown' })).status, 400)
  assert.equal(playback.mock.callCount(), 0)
  let ticket
  for (const requested of [undefined, 'exhigh', 'hires', 'jyeffect', 'jymaster', 'sky', 'vivid']) {
    const result = await f.post('/playback', cookie, { id: '123', quality: requested })
    assert.equal(result.status, 200)
    const body = await result.json()
    ticket = body.url
    assert.match(ticket, /^\/api\/music\/audio\/[a-f0-9]{48}$/)
    assert.deepEqual(body, { ...metadata, url: ticket })
    assert.deepEqual(playback.mock.calls.at(-1).arguments, [
      '123',
      { quality: requested ?? 'lossless' },
    ])
  }
  assert.equal((await f.request(ticket)).status, 401)
  const other = await f.login()
  assert.equal((await f.request(ticket, other)).status, 410)
  assert.equal(fetchAudio.mock.callCount(), 0)
  const stream = await f.request(ticket, cookie, { headers: { Range: 'bytes=0-3' } })
  assert.equal(stream.status, 206)
  assert.equal(stream.headers.get('content-range'), 'bytes 0-3/98')
  assert.equal(await stream.text(), 'song')
  const [source, options] = fetchAudio.mock.calls[0].arguments
  assert.equal(source, url)
  assert.deepEqual(options.headers, { 'Accept-Encoding': 'identity', Range: 'bytes=0-3' })
  await f.post('/logout', cookie)
  assert.equal((await f.request(ticket, cookie)).status, 410)
  assert.equal(fetchAudio.mock.callCount(), 1)
})

test('an unavailable provider source never issues a playback ticket or triggers a fallback', async (t) => {
  const playback = t.mock.fn(async () => {
    throw Object.assign(new Error('音源不可用'), {
      status: 403,
      code: 'MUSIC_UNAVAILABLE',
      expose: true,
    })
  })
  const fetchAudio = t.mock.fn()
  const f = await fixture(t, { playback }, { fetchAudio })
  const cookie = await f.login()
  const response = await f.post('/playback', cookie, { id: '123', quality: 'sky' })
  assert.equal(response.status, 403)
  const body = await response.json()
  assert.equal(body.error.code, 'MUSIC_UNAVAILABLE')
  assert.equal(body.url, undefined)
  assert.equal(playback.mock.callCount(), 1)
  assert.equal(fetchAudio.mock.callCount(), 0)
})

test('QR identifiers are opaque and only the initiating site session can confirm login', async (t) => {
  const f = await fixture(t)
  const cookie = await f.login()
  const other = await f.login()
  const response = await f.post('/login/start', cookie)
  const login = await response.json()
  assert.match(login.loginId, /^[a-f0-9]{48}$/)
  assert.doesNotMatch(JSON.stringify(login), /server-only-qr-key|cookie|MUSIC_U/)
  const reused = await (await f.post('/login/start', cookie)).json()
  assert.equal(reused.loginId, login.loginId)
  const wrongSession = await (
    await f.post('/login/check', other, { loginId: login.loginId })
  ).json()
  assert.equal(wrongSession.state, 'expired')
  assert.equal(f.calls.length, 0)
  const confirmed = await (await f.post('/login/check', cookie, { loginId: login.loginId })).json()
  assert.equal(confirmed.state, 'connected')
  assert.deepEqual(f.calls, ['server-only-qr-key'])
})

test('upstream errors disclose no internals', async (t) => {
  const f = await fixture(t)
  const cookie = await f.login()
  f.provider.status = async () => {
    throw new Error('MUSIC_U=secret-at-internal-host')
  }
  const error = await f.request('/api/music/status', cookie)
  assert.equal(error.status, 502)
  assert.doesNotMatch(await error.text(), /secret|internal-host/)
})

test('disconnect prevents an in-flight login from issuing a new QR identifier', async (t) => {
  let started, release
  const startedPromise = new Promise((resolve) => {
    started = resolve
  })
  const resultPromise = new Promise((resolve) => {
    release = resolve
  })
  const f = await fixture(t, {
    startLogin: async () => {
      started()
      return resultPromise
    },
  })
  const cookie = await f.login()
  const pending = f.post('/login/start', cookie)
  await startedPromise
  await f.post('/logout', cookie)
  release({
    key: 'expired-test-key',
    qrImage: 'data:image/png;base64,AA==',
    expiresAt: Date.now() + 180_000,
  })
  assert.equal((await pending).status, 409)
})

test('development middleware never receives hidden credential paths', async (t) => {
  let fallbackCalls = 0
  const f = await fixture(
    t,
    {},
    {
      development: true,
      fallback: (req, res) => {
        fallbackCalls++
        res.end('DEVELOPMENT FILE')
      },
    },
  )
  const cookie = await f.login()
  for (const path of [
    '/.local/music-session.json',
    '/.local/account.json',
    '/@fs/C:/workspace/.local/music-session.json',
    '/fonts/%2eprivate.json',
    '/fonts/%2e%2e%5c.local%5cmusic-session.json',
  ])
    assert.equal((await f.request(path, cookie)).status, 404)
  assert.equal(fallbackCalls, 0)
  assert.equal((await f.request('/src/App.tsx', cookie)).status, 200)
  assert.equal((await f.request('/node_modules/.vite/deps/react.js', cookie)).status, 200)
  assert.equal(fallbackCalls, 2)
})
