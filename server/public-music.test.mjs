import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { createMemberStore } from './members.mjs'
import { createPublicMusicApp } from './public-music.mjs'
import { createApp, createPasswordRecord } from './app.mjs'
import { createMemberInvitesProxy } from './member-invites-proxy.mjs'

const origin = 'https://ripple.example'
const adminKey = 'b'.repeat(64)

const http = (address, options = {}) =>
  new Promise((resolveResponse, reject) => {
    const req = httpRequest(
      address,
      { method: options.method || 'GET', headers: options.headers },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8')
          const headers = new Headers()
          for (const [key, value] of Object.entries(res.headers))
            if (value !== undefined)
              headers.set(key, Array.isArray(value) ? value.join(', ') : value)
          resolveResponse({
            status: res.statusCode,
            headers,
            json: async () => JSON.parse(body),
            text: async () => body,
          })
        })
      },
    )
    req.on('error', reject)
    req.end(options.body)
  })

async function fixture(t, options = {}) {
  let now = 1_800_000_000_000
  const directory = await mkdtemp(join(tmpdir(), 'ripple-public-music-'))
  const store = await createMemberStore({ file: join(directory, 'members.json'), now: () => now })
  const providers = []
  const handler = createPublicMusicApp({
    origin,
    adminKey,
    memberStore: store,
    now: () => now,
    trustProxy: true,
    providerFactory(config) {
      assert.equal(config.sessionFile, null)
      const index = providers.length + 1
      const instance = {
        connected: false,
        statuses: 0,
        polls: 0,
        playback: t.mock.fn(async () => ({
          url: `https://m801.music.126.net/member-${index}.mp3`,
          quality: 'exhigh',
          bitrate: 320000,
          format: 'mp3',
          trial: false,
        })),
        logouts: 0,
        async status() {
          this.statuses++
          return {
            connected: this.connected,
            profile: { id: String(index), nickname: 'visitor-' + index },
          }
        },
        async startLogin() {
          return {
            key: 'fake-key-' + index,
            qrImage: 'data:image/png;base64,AA==',
            expiresAt: now + 180_000,
          }
        },
        async checkLogin() {
          this.connected = true
          this.polls++
          return {
            state: 'connected',
            profile: { id: String(index), nickname: 'visitor-' + index },
          }
        },
        async playlists() {
          return {
            items: [{ id: String(index), name: 'private-' + index }],
            hasMore: false,
            nextOffset: null,
          }
        },
        async tracks() {
          return {
            items: [{ id: String(index), name: 'track-' + index }],
            hasMore: false,
            nextOffset: null,
          }
        },
        async logout() {
          this.logouts++
          this.connected = false
        },
      }
      providers.push(instance)
      return instance
    },
    ...options,
  })
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const request = (
    path,
    {
      cookie = '',
      body,
      method = body === undefined ? 'GET' : 'POST',
      ip = '198.51.100.1',
      headers = {},
    } = {},
  ) =>
    http(base + path, {
      method,
      headers: {
        Host: 'ripple.example',
        Origin: origin,
        Cookie: cookie,
        'X-Forwarded-For': ip,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    })
  const member = async (number) => {
    const invite = await store.createInvite()
    const response = await request('/api/member/register', {
      ip: '198.51.100.' + number,
      body: {
        username: 'visitor-' + number,
        password: 'test-password-123456',
        invite: invite.invite,
      },
    })
    assert.equal(response.status, 200)
    return response.headers.get('set-cookie').split(';')[0]
  }
  const connect = async (cookie, ip) => {
    const start = await request('/api/music/login/start', { cookie, ip, body: {} })
    assert.equal(start.status, 200)
    const { loginId } = await start.json()
    const checked = await request('/api/music/login/check', { cookie, ip, body: { loginId } })
    assert.equal(checked.status, 200)
    assert.equal((await checked.json()).state, 'connected')
    return loginId
  }
  t.after(async () => {
    await handler.dispose()
    server.closeAllConnections()
    await new Promise((resolveClose) => server.close(resolveClose))
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))
    await rm(directory, { recursive: true, force: true })
  })
  return {
    handler,
    store,
    server,
    base,
    request,
    member,
    connect,
    providers,
    advance: (ms) => {
      now += ms
    },
  }
}

test('public music requires a member session; merely browsing or checking status creates no provider', async (t) => {
  const f = await fixture(t)
  for (const path of ['/api/music/status', '/api/music/playlists']) {
    const response = await f.request(path)
    assert.equal(response.status, 401)
    assert.equal((await response.json()).error.code, 'MEMBER_LOGIN_REQUIRED')
    assert.equal(response.headers.get('set-cookie'), null)
  }
  assert.equal((await f.request('/api/member/session')).status, 401)
  assert.equal((await f.request('/api/music/login/start', { body: {} })).status, 401)
  assert.equal(
    (await f.request('/api/music/playback', { body: { id: '123', quality: 'hires' } })).status,
    401,
  )
  for (const path of [
    '/api/music/audio/' + 'a'.repeat(48),
    '/api/posts',
    '/api/auth/login',
    '/api/member/unknown',
  ])
    assert.equal((await f.request(path)).status, 404)
  const cookie = await f.member(1)
  const status = await f.request('/api/music/status', { cookie })
  assert.deepEqual(await status.json(), { connected: false })
  assert.equal(f.providers.length, 0)
})

test('two members keep music libraries and playback lookups isolated and receive their own official CDN URLs', async (t) => {
  const f = await fixture(t)
  const a = await f.member(1),
    b = await f.member(2)
  const loginA = await f.connect(a, '198.51.100.1')
  const qrB = await f.request('/api/music/login/start', { cookie: b, ip: '198.51.100.2', body: {} })
  const loginB = (await qrB.json()).loginId
  assert.notEqual(loginA, loginB)
  const stolen = await f.request('/api/music/login/check', { cookie: b, body: { loginId: loginA } })
  assert.deepEqual(await stolen.json(), { state: 'expired' })
  f.advance(3000)
  assert.equal(
    (await f.request('/api/music/login/check', { cookie: b, body: { loginId: loginB } })).status,
    200,
  )
  for (const [cookie, number] of [
    [a, 1],
    [b, 2],
  ]) {
    const status = await (await f.request('/api/music/status', { cookie })).json()
    assert.equal(status.profile.nickname, 'visitor-' + number)
    const list = await (await f.request('/api/music/playlists', { cookie })).json()
    assert.equal(list.items[0].name, 'private-' + number)
    const tracks = await (
      await f.request('/api/music/playlists/' + number + '/tracks', { cookie })
    ).json()
    assert.equal(tracks.items[0].name, 'track-' + number)
    const playback = await f.request('/api/music/playback', {
      cookie,
      body: { id: '123', quality: 'lossless' },
    })
    assert.equal(playback.status, 200)
    assert.deepEqual(await playback.json(), {
      delivery: 'direct',
      url: `https://m801.music.126.net/member-${number}.mp3`,
      quality: 'exhigh',
      bitrate: 320000,
      format: 'mp3',
      trial: false,
    })
    assert.deepEqual(f.providers[number - 1].playback.mock.calls[0].arguments, [
      '123',
      { quality: 'lossless' },
    ])
    assert.equal((await f.request('/api/music/audio/' + 'a'.repeat(48), { cookie })).status, 404)
  }
  assert.equal((await f.request('/api/music/logout', { cookie: a, body: {} })).status, 200)
  assert.equal(f.providers[0].logouts, 1)
  assert.equal(f.providers[1].logouts, 0)
  assert.equal((await (await f.request('/api/music/status', { cookie: b })).json()).connected, true)
  // Membership logout also destroys only this browser's provider.
  assert.equal((await f.request('/api/member/logout', { cookie: b, body: {} })).status, 204)
  assert.equal(f.providers[1].logouts, 1)
  assert.equal((await f.request('/api/music/status', { cookie: b })).status, 401)
})

test('origin, fixed poll interval, cached reads and idle expiration are enforced', async (t) => {
  const f = await fixture(t)
  const cookie = await f.member(1)
  assert.equal(
    (
      await f.request('/api/music/login/start', {
        cookie,
        body: {},
        headers: { Origin: 'https://evil.example' },
      })
    ).status,
    403,
  )
  assert.equal(f.providers.length, 0)
  const loginId = await f.connect(cookie, '198.51.100.1')
  const poll = await f.request('/api/music/login/check', { cookie, body: { loginId } })
  assert.equal(poll.status, 429)
  assert.equal(poll.headers.get('retry-after'), '3')
  for (let n = 0; n < 2; n++)
    assert.equal((await f.request('/api/music/status', { cookie })).status, 200)
  assert.equal(f.providers[0].statuses, 1)
  for (let i = 0; i < 12; i++)
    assert.equal(
      (await f.request('/api/music/playback', { cookie, body: { id: '123', quality: 'hires' } }))
        .status,
      200,
    )
  const limited = await f.request('/api/music/playback', {
    cookie,
    body: { id: '123', quality: 'hires' },
  })
  assert.equal(limited.status, 429)
  assert.equal(f.providers[0].playback.mock.callCount(), 12)
  f.advance(30 * 60_000 + 1)
  assert.deepEqual(await (await f.request('/api/music/status', { cookie })).json(), {
    connected: false,
  })
  assert.equal(f.providers[0].logouts, 1)
  assert.equal((await f.request('/api/member/session', { cookie })).status, 200)
})

test('QR and provider capacity are bounded even for valid members', async (t) => {
  const f = await fixture(t, { maxMusicSessions: 2, maxPendingLogins: 1 })
  const a = await f.member(1),
    b = await f.member(2),
    c = await f.member(3)
  assert.equal((await f.request('/api/music/login/start', { cookie: a, body: {} })).status, 200)
  assert.equal(
    (await f.request('/api/music/login/start', { cookie: b, ip: '198.51.100.2', body: {} })).status,
    429,
  )
  assert.equal(
    (await f.request('/api/music/login/start', { cookie: c, ip: '198.51.100.3', body: {} })).status,
    429,
  )
  assert.equal(f.providers.length, 1)
  await f.request('/api/music/logout', { cookie: a, body: {} })
  assert.equal(
    (await f.request('/api/music/login/start', { cookie: b, ip: '198.51.100.2', body: {} })).status,
    200,
  )
})

test('rejected anonymous traffic cannot spend the authenticated global request budget', async (t) => {
  const f = await fixture(t)
  const cookie = await f.member(2)
  for (let n = 0; n < 950; n++)
    await f.request(n % 2 ? '/api/music/status' : '/api/member/session', { ip: '198.51.100.100' })
  const status = await f.request('/api/music/status', { cookie, ip: '198.51.100.2' })
  assert.equal(status.status, 200)
  assert.deepEqual(await status.json(), { connected: false })
  assert.equal(
    (
      await f.request('/api/member/login', {
        ip: '198.51.100.2',
        body: { username: 'visitor-2', password: 'test-password-123456' },
      })
    ).status,
    200,
  )
})

test('a track list arriving after membership expires cannot disclose library data', async (t) => {
  const f = await fixture(t)
  const cookie = await f.member(1)
  f.advance(8 * 60 * 60_000 - 1000)
  await f.connect(cookie, '198.51.100.1')
  let release, started
  const barrier = new Promise((resolveGate) => {
    release = resolveGate
  })
  const arrived = new Promise((resolveStarted) => {
    started = resolveStarted
  })
  f.providers[0].tracks = async () => {
    started()
    await barrier
    return { items: [{ id: '123' }], nextOffset: null, hasMore: false }
  }
  const pending = f.request('/api/music/playlists/123/tracks', { cookie })
  await arrived
  f.advance(2000)
  release()
  const response = await pending
  assert.equal(response.status, 401)
  const result = await response.json()
  assert.equal(result.error.code, 'MEMBER_LOGIN_REQUIRED')
  assert.equal(result.items, undefined)
})

test('invitation bridge needs both administrator login and the private service key; membership never grants editing', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.request('/internal/invites')).status, 404)
  assert.equal(
    (await f.request('/internal/invites', { headers: { 'X-Ripple-Admin-Key': 'bad' } })).status,
    404,
  )
  const account = await createPasswordRecord('test-admin', 'admin-test-password')
  const app = createApp({
    root: '.',
    account,
    origin: 'https://wave.example',
    publicOrigin: origin,
    audit: () => {},
    memberInvitesHandler: createMemberInvitesProxy({ serviceUrl: f.base, adminKey }),
  })
  const server = createServer(app)
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  t.after(
    () =>
      new Promise((resolveClose) => {
        server.closeAllConnections()
        server.close(resolveClose)
      }),
  )
  const base = `http://127.0.0.1:${server.address().port}`
  const request = (path, options = {}) =>
    http(base + path, {
      ...options,
      headers: { Host: 'wave.example', Origin: 'https://wave.example', ...options.headers },
    })
  assert.equal((await request('/api/member-invites')).status, 401)
  const memberCookie = await f.member(1)
  assert.equal(
    (await request('/api/member-invites', { headers: { Cookie: memberCookie } })).status,
    401,
  )
  assert.equal(
    (
      await request('/api/posts', {
        method: 'PUT',
        headers: { Host: 'ripple.example', Cookie: memberCookie },
      })
    ).status,
    404,
  )
  const login = await request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'test-admin', password: 'admin-test-password' }),
  })
  assert.equal(login.status, 200)
  const adminCookie = login.headers.get('set-cookie').split(';')[0]
  assert.equal(
    (
      await request('/api/member-invites', {
        method: 'POST',
        headers: { Cookie: adminCookie, Origin: 'https://evil.example' },
        body: '{}',
      })
    ).status,
    403,
  )
  const generated = await request('/api/member-invites', {
    method: 'POST',
    headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.equal(generated.status, 200)
  const item = (await generated.json()).invite
  assert.match(item.code, /^rpl_/)
  const listed = await (
    await request('/api/member-invites', { headers: { Cookie: adminCookie } })
  ).json()
  assert.doesNotMatch(JSON.stringify(listed), /rpl_|"hash"|password|salt/)
  assert.equal(
    (
      await request('/api/member-invites/' + item.id, {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      })
    ).status,
    200,
  )
  assert.equal(
    (
      await request('/api/member-invites', {
        headers: { Host: 'ripple.example', Cookie: adminCookie },
      })
    ).status,
    404,
  )
})
