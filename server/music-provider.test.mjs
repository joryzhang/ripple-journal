import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createMusicProvider, validateMusicUrl } from './music-provider.mjs'

const profile = {
  userId: 12345,
  nickname: '听歌的人',
  avatarUrl: 'http://p1.music.126.net/avatar.jpg',
}
const ok = (body, cookie = []) => ({ status: 200, body, cookie })
const execFileAsync = promisify(execFile)
const account = () => ok({ data: { code: 200, profile, account: { id: 12345 } } })
const qr = () => ok({ code: 200, data: { qrimg: 'data:image/png;base64,aGVsbG8=' } })
const deferred = () => {
  let resolve
  const promise = new Promise((accept) => {
    resolve = accept
  })
  return { promise, resolve }
}

async function fixture(t, overrides = {}, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'ripple-music-provider-'))
  assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))
  assert.ok(basename(directory).startsWith('ripple-music-provider-'))
  const sessionFile = join(directory, 'music-session.json')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const calls = []
  const implementations = {
    login_qr_key: () => ok({ code: 200, data: { code: 200, unikey: 'test-login-key-123' } }),
    login_qr_create: qr,
    login_qr_check: () =>
      ok({ code: 803, cookie: 'MUSIC_U=private-test-secret; __csrf=csrf-secret' }, [
        'MUSIC_U=private-test-secret; Path=/; HttpOnly; Domain=.music.163.com',
        '__csrf=csrf-secret; Path=/',
      ]),
    login_status: account,
    ...overrides,
  }
  const api = Object.fromEntries(
    Object.entries(implementations).map(([name, implementation]) => [
      name,
      async (params) => {
        calls.push({ name, params })
        return implementation(params)
      },
    ]),
  )
  const provider = createMusicProvider({ api, sessionFile, ...options })
  const login = async () => {
    const start = await provider.startLogin()
    return provider.checkLogin(start.key)
  }
  return { provider, api, calls, sessionFile, login }
}

test('QR login keeps credentials only on disk and restores a verified session', async (t) => {
  const f = await fixture(t)
  assert.deepEqual(await f.provider.status(), { connected: false })
  assert.equal(f.calls.length, 0)
  const start = await f.provider.startLogin()
  assert.match(start.qrImage, /^data:image\/png;base64,/)
  const connected = await f.provider.checkLogin(start.key)
  assert.deepEqual(connected, {
    state: 'connected',
    profile: {
      id: '12345',
      nickname: '听歌的人',
      avatarUrl: 'https://p1.music.126.net/avatar.jpg',
    },
  })
  assert.doesNotMatch(
    JSON.stringify({ start, connected }),
    /MUSIC_U|private-test-secret|csrf-secret|cookie/i,
  )
  const persisted = JSON.parse(await readFile(f.sessionFile, 'utf8'))
  assert.equal(persisted.cookie, 'MUSIC_U=private-test-secret; __csrf=csrf-secret')
  assert.deepEqual(Object.keys(persisted).sort(), ['cookie', 'version'])
  const restored = createMusicProvider({ api: f.api, sessionFile: f.sessionFile })
  assert.deepEqual(await restored.status(), { connected: true, profile: connected.profile })
  assert.equal(f.calls.at(-1).name, 'login_status')
  for (const { name, params } of f.calls) {
    assert.equal(params.crypto, name === 'song_url_v1' ? 'eapi' : 'weapi')
    assert.equal(params.unblock, 'false')
    assert.equal(params.randomCNIP, false)
    assert.equal(params.proxy, '')
    assert.equal(params.domain, 'https://music.163.com')
  }
  assert.equal(process.env.ENABLE_GENERAL_UNBLOCK, 'false')
  assert.equal(process.env.ENABLE_PROXY, 'false')
  assert.equal(process.env.ENABLE_RANDOM_CN_IP, 'false')
})

test('QR statuses are normalized, unknown/expired keys never call upstream', async (t) => {
  let currentTime = 1000
  let code = 801
  const f = await fixture(t, { login_qr_check: () => ok({ code }) }, { now: () => currentTime })
  assert.deepEqual(await f.provider.checkLogin('unknown-key'), { state: 'expired' })
  const start = await f.provider.startLogin()
  assert.deepEqual(await f.provider.checkLogin(start.key), { state: 'waiting' })
  code = 802
  assert.deepEqual(await f.provider.checkLogin(start.key), { state: 'scanned' })
  const calls = f.calls.length
  currentTime = start.expiresAt
  assert.deepEqual(await f.provider.checkLogin(start.key), { state: 'expired' })
  assert.equal(f.calls.length, calls)
})

test('upstream failures are private, preserve login state and permit retry', async (t) => {
  let fail = false
  const f = await fixture(t, {
    login_status: () => {
      if (fail) throw new Error('MUSIC_U=private-test-secret https://upstream/?cookie=csrf-secret')
      return account()
    },
  })
  await f.login()
  const before = await readFile(f.sessionFile, 'utf8')
  fail = true
  await assert.rejects(f.provider.status(), (error) => {
    assert.equal(error.status, 502)
    assert.equal(error.code, 'MUSIC_UPSTREAM_FAILED')
    assert.doesNotMatch(JSON.stringify(error), /private-test-secret|csrf-secret/)
    return true
  })
  assert.equal(await readFile(f.sessionFile, 'utf8'), before)
  fail = false
  assert.equal((await f.provider.status()).connected, true)
})

test('status verifies an expired persisted login instead of treating file presence as connected', async (t) => {
  let expired = false
  const f = await fixture(t, { login_status: () => (expired ? ok({ code: 301 }) : account()) })
  await f.login()
  expired = true
  assert.deepEqual(await f.provider.status(), { connected: false })
  assert.match(await readFile(f.sessionFile, 'utf8'), /MUSIC_U/)
})

test('playlists/tracks expose bounded normalized data without leaking upstream credentials', async (t) => {
  const f = await fixture(t, {
    user_playlist: () =>
      ok({
        code: 200,
        more: true,
        cookie: 'private-test-secret',
        playlist: [
          {
            id: 123,
            name: '我的歌单',
            coverImgUrl: 'http://p2.music.126.net/cover.jpg',
            trackCount: 3,
            description: 'private-test-secret',
          },
        ],
      }),
    playlist_track_all: () =>
      ok({
        code: 200,
        songs: [
          {
            id: 456,
            name: '歌曲',
            ar: [{ name: '甲' }, { name: '乙' }],
            dt: 123_000,
            al: { name: '专辑', picUrl: 'https://attacker.example/tracker' },
            token: 'private-test-secret',
          },
        ],
      }),
  })
  await f.login()
  const playlists = await f.provider.playlists({ limit: 1 })
  assert.deepEqual(playlists, {
    items: [
      {
        id: '123',
        name: '我的歌单',
        coverUrl: 'https://p2.music.126.net/cover.jpg',
        trackCount: 3,
      },
    ],
    hasMore: true,
    nextOffset: 1,
  })
  const tracks = await f.provider.tracks('123', { offset: 1, limit: 1 })
  assert.deepEqual(tracks, {
    items: [
      {
        id: '456',
        name: '歌曲',
        artists: '甲 / 乙',
        album: '专辑',
        coverUrl: '',
        durationMs: 123_000,
      },
    ],
    hasMore: true,
    nextOffset: 2,
  })
  assert.doesNotMatch(JSON.stringify({ playlists, tracks }), /private-test-secret|token|cookie/i)
  const count = f.calls.length
  await assert.rejects(f.provider.playlists({ limit: 101 }), {
    code: 'INVALID_MUSIC_PAGE',
    status: 400,
  })
  await assert.rejects(f.provider.tracks('../123'), { code: 'INVALID_MUSIC_ID', status: 400 })
  assert.equal(f.calls.length, count)
})

test('playback reports actual quality/preview and upgrades only trusted CDN URLs', async (t) => {
  let song = {
    id: 456,
    url: 'http://m801.music.126.net/song.flac',
    level: 'exhigh',
    br: 320000,
    type: 'mp3',
    time: 30000,
    freeTrialInfo: { start: 40000, end: 70000 },
  }
  const f = await fixture(t, { song_url_v1: () => ok({ code: 200, data: [song] }) })
  await f.login()
  assert.deepEqual(await f.provider.playback('456', { quality: 'hires' }), {
    url: 'https://m801.music.126.net/song.flac',
    quality: 'exhigh',
    bitrate: 320000,
    format: 'mp3',
    trial: true,
    durationMs: 30000,
  })
  const request = f.calls.at(-1).params
  assert.equal(request.level, 'hires')
  assert.equal(request.unblock, 'false')
  song = {
    ...song,
    level: undefined,
    br: undefined,
    type: undefined,
    time: undefined,
    freeTrialInfo: null,
  }
  assert.deepEqual(await f.provider.playback('456'), {
    url: 'https://m801.music.126.net/song.flac',
    quality: 'unknown',
    bitrate: 0,
    format: 'unknown',
    trial: false,
  })
  song.url = null
  await assert.rejects(f.provider.playback('456'), { status: 403, code: 'MUSIC_UNAVAILABLE' })
  song.url = 'https://attacker.example/song.mp3'
  await assert.rejects(f.provider.playback('456'), { status: 502, code: 'INVALID_MUSIC_URL' })
  await assert.rejects(f.provider.playback('456', { quality: 'unblock' }), {
    status: 400,
    code: 'INVALID_MUSIC_QUALITY',
  })
})

test('advanced qualities preserve the requested level and report the actual upstream quality', async (t) => {
  let actualLevel
  const f = await fixture(t, {
    song_url_v1: ({ level }) =>
      ok({
        code: 200,
        data: [
          {
            id: 456,
            url: 'https://m10.music.126.net/original-audio',
            level: actualLevel ?? level,
            br: actualLevel ? 320000 : 1536000,
            type: actualLevel ? 'mp3' : 'flac',
            freeTrialInfo: null,
          },
        ],
      }),
  })
  await f.login()
  for (const quality of ['jyeffect', 'jymaster', 'sky', 'vivid']) {
    actualLevel = undefined
    const original = await f.provider.playback('456', { quality, immerseType: 'c51' })
    const request = f.calls.at(-1).params
    assert.equal(request.level, quality)
    assert.equal(request.immerseType, quality === 'sky' ? 'ste' : undefined)
    assert.equal(Object.hasOwn(request, 'immerseType'), quality === 'sky')
    assert.equal(request.unblock, 'false')
    assert.deepEqual(original, {
      url: 'https://m10.music.126.net/original-audio',
      quality,
      bitrate: 1536000,
      format: 'flac',
      trial: false,
    })

    actualLevel = 'exhigh'
    const downgraded = await f.provider.playback('456', { quality })
    assert.equal(f.calls.at(-1).params.level, quality)
    assert.deepEqual(downgraded, {
      url: 'https://m10.music.126.net/original-audio',
      quality: 'exhigh',
      bitrate: 320000,
      format: 'mp3',
      trial: false,
    })
  }
  for (const quality of ['standard', 'higher', 'exhigh', 'lossless', 'hires']) {
    await f.provider.playback('456', { quality, immerseType: 'ste' })
    assert.equal(Object.hasOwn(f.calls.at(-1).params, 'immerseType'), false)
  }
  for (const quality of ['dolby'])
    await assert.rejects(f.provider.playback('456', { quality }), {
      status: 400,
      code: 'INVALID_MUSIC_QUALITY',
    })
})

test('AV3A assets preserve their actual format for browser compatibility decisions', async (t) => {
  let type = 'av3a'
  const f = await fixture(t, {
    song_url_v1: () =>
      ok({
        code: 200,
        data: [
          {
            id: 456,
            level: 'vivid',
            type,
            url: 'https://m10.music.126.net/spatial.av3a',
          },
        ],
      }),
  })
  await f.login()
  for (type of ['av3a', 'AV3A']) {
    const playback = await f.provider.playback('456', { quality: 'vivid' })
    assert.equal(playback.format, 'av3a')
    assert.equal(playback.quality, 'vivid')
    assert.equal(playback.url, 'https://m10.music.126.net/spatial.av3a')
  }
})

test('URL validation rejects lookalikes, userinfo, nondefault ports and private IPs', () => {
  assert.equal(
    validateMusicUrl('https://m10.music.126.net/a#fragment'),
    'https://m10.music.126.net/a',
  )
  for (const value of [
    'https://music.126.net.attacker.example/a',
    'https://attacker-music.126.net/a',
    'https://m10.music.126.net@127.0.0.1/a',
    'https://user:pass@m10.music.126.net/a',
    'https://m10.music.126.net:8443/a',
    'http://127.0.0.1/a',
    'file:///etc/passwd',
    'https://m10.music.126.net./a',
    'data:audio/mpeg;base64,aGVsbG8=',
  ])
    assert.throws(() => validateMusicUrl(value), { code: 'INVALID_MUSIC_URL' })
})

test('logout invalidates a successful in-flight QR login and prevents session resurrection', async (t) => {
  const result = deferred()
  const entered = deferred()
  const f = await fixture(t, {
    login_qr_check: () => {
      entered.resolve()
      return result.promise
    },
  })
  const start = await f.provider.startLogin()
  const checking = f.provider.checkLogin(start.key)
  const assertion = assert.rejects(checking, { code: 'MUSIC_REQUEST_CANCELLED' })
  await entered.promise
  await f.provider.logout()
  result.resolve(ok({ code: 803 }, ['MUSIC_U=late-private-secret; Path=/']))
  await assertion
  assert.deepEqual(await f.provider.status(), { connected: false })
  await assert.rejects(readFile(f.sessionFile), { code: 'ENOENT' })
  assert.deepEqual(await f.provider.checkLogin(start.key), { state: 'expired' })
})

test('logout also invalidates requests from an existing session', async (t) => {
  const result = deferred()
  const entered = deferred()
  const f = await fixture(t, {
    song_url_v1: () => {
      entered.resolve()
      return result.promise
    },
  })
  await f.login()
  const playing = f.provider.playback('456')
  const assertion = assert.rejects(playing, { code: 'MUSIC_REQUEST_CANCELLED' })
  await entered.promise
  await f.provider.logout()
  result.resolve(ok({ code: 200, data: [{ id: 456, url: 'https://m10.music.126.net/a' }] }))
  await assertion
  await assert.rejects(readFile(f.sessionFile), { code: 'ENOENT' })
})

test('timeouts and upstream QR implementation errors produce safe recoverable errors', async (t) => {
  const f = await fixture(t, {
    login_qr_check: () => {
      throw new ReferenceError('result is not defined')
    },
  })
  const start = await f.provider.startLogin()
  await assert.rejects(f.provider.checkLogin(start.key), {
    status: 502,
    code: 'MUSIC_UPSTREAM_FAILED',
  })
  const timed = await fixture(
    t,
    { login_qr_key: () => new Promise(() => {}) },
    { requestTimeoutMs: 10 },
  )
  await assert.rejects(timed.provider.startLogin(), { status: 504, code: 'MUSIC_UPSTREAM_TIMEOUT' })
})

test('a corrupt persisted session can be cleared without exposing its contents', async (t) => {
  const f = await fixture(t)
  await writeFile(f.sessionFile, 'broken private-test-secret JSON')
  await assert.rejects(f.provider.status(), { status: 500, code: 'MUSIC_STORAGE_FAILED' })
  await f.provider.logout()
  assert.deepEqual(await f.provider.status(), { connected: false })
  await assert.rejects(readFile(f.sessionFile), { code: 'ENOENT' })
})

test('memory providers isolate accounts and anonymous devices while sharing one upstream API', async () => {
  const calls = []
  const keys = new Map()
  const api = {
    async login_qr_key(params) {
      calls.push({ name: 'key', params })
      const key = `test-key-${keys.size + 1}`
      keys.set(key, keys.size + 1)
      return ok({ code: 200, data: { unikey: key } })
    },
    async login_qr_create(params) {
      calls.push({ name: 'create', params })
      return qr()
    },
    async login_qr_check({ key }) {
      const id = keys.get(key)
      return ok({ code: 803 }, [
        `MUSIC_U=memory-account-${id}; Path=/`,
        `NMTID=server-device-${id}; Path=/`,
        `WNMCID=server-window-${id}; Path=/`,
      ])
    },
    async login_status(params) {
      calls.push({ name: 'status', params })
      const id = Number(params.cookie.MUSIC_U.slice(-1))
      return ok({ code: 200, profile: { userId: id, nickname: `listener-${id}` } })
    },
    async user_playlist(params) {
      calls.push({ name: 'playlists', params })
      return ok({ code: 200, playlist: [{ id: params.uid, name: `playlist-${params.uid}` }] })
    },
  }
  const first = createMusicProvider({ api, sessionFile: null })
  const second = createMusicProvider({ api, sessionFile: null })
  const [startA, startB] = await Promise.all([first.startLogin(), second.startLogin()])
  const starts = calls.filter(({ name }) => name === 'key').map(({ params }) => params.cookie)
  for (const name of ['NMTID', 'WNMCID', '_ntes_nuid', '_ntes_nnid', 'deviceId']) {
    assert.ok(starts[0][name])
    assert.notEqual(starts[0][name], starts[1][name])
    const creates = calls.filter(({ name }) => name === 'create')
    assert.equal(creates[0].params.cookie[name], starts[0][name])
    assert.equal(creates[1].params.cookie[name], starts[1][name])
  }
  const [connectedA, connectedB] = await Promise.all([
    first.checkLogin(startA.key),
    second.checkLogin(startB.key),
  ])
  assert.equal(connectedA.profile.id, '1')
  assert.equal(connectedB.profile.id, '2')
  assert.equal((await first.playlists()).items[0].name, 'playlist-1')
  assert.equal((await second.playlists()).items[0].name, 'playlist-2')
  for (const { params } of calls.filter(({ name }) => name === 'playlists')) {
    assert.equal(params.cookie.MUSIC_U, `memory-account-${params.uid}`)
    assert.equal(params.cookie.NMTID, `server-device-${params.uid}`)
    assert.equal(params.cookie.WNMCID, `server-window-${params.uid}`)
    assert.equal(params.realIP, '')
    assert.equal(params.randomCNIP, false)
  }
  await first.logout()
  assert.deepEqual(await first.status(), { connected: false })
  assert.equal((await second.status()).profile.id, '2')
  await second.logout()
})

test('memory mode never reads or writes session files during login, status or logout', async () => {
  const script = `
    import fs from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    for (const name of ['mkdir', 'readFile', 'rename', 'rm', 'writeFile'])
      fs[name] = () => { throw new Error('SESSION_FS_FORBIDDEN:' + name) }
    syncBuiltinESMExports()
    const { createMusicProvider } = await import(${JSON.stringify(new URL('./music-provider.mjs', import.meta.url).href)})
    const ok = (body, cookie = []) => ({ status: 200, body, cookie })
    const api = {
      login_qr_key: async () => ok({ code: 200, data: { unikey: 'memory-test-key' } }),
      login_qr_create: async () => ok({ code: 200, data: { qrimg: 'data:image/png;base64,aGVsbG8=' } }),
      login_qr_check: async () => ok({ code: 803 }, ['MUSIC_U=memory-only-test; Path=/']),
      login_status: async () => ok({ code: 200, profile: { userId: 123, nickname: 'memory' } }),
    }
    const provider = createMusicProvider({ api, sessionFile: null })
    if ((await provider.status()).connected) throw new Error('Unexpected initial login')
    const login = await provider.startLogin()
    await provider.checkLogin(login.key)
    if (!(await provider.status()).connected) throw new Error('Login failed')
    await provider.logout()
    if ((await provider.status()).connected) throw new Error('Logout failed')
    console.log('MEMORY_ONLY_OK')
  `
  const output = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    timeout: 5000,
    windowsHide: true,
  })
  assert.equal(output.stdout.trim(), 'MEMORY_ONLY_OK')
  assert.equal(output.stderr, '')
})

test('memory logout invalidates a late QR response and existing playback without reviving credentials', async (t) => {
  const checked = deferred()
  const entered = deferred()
  const f = await fixture(
    t,
    {
      login_qr_check: () => {
        entered.resolve()
        return checked.promise
      },
    },
    { sessionFile: null },
  )
  const start = await f.provider.startLogin()
  const checking = assert.rejects(f.provider.checkLogin(start.key), {
    code: 'MUSIC_REQUEST_CANCELLED',
  })
  await entered.promise
  await f.provider.logout()
  checked.resolve(ok({ code: 803 }, ['MUSIC_U=late-memory-test; Path=/']))
  await checking
  assert.deepEqual(await f.provider.status(), { connected: false })
  assert.deepEqual(await f.provider.checkLogin(start.key), { state: 'expired' })
  const playing = deferred()
  const playbackEntered = deferred()
  const live = await fixture(
    t,
    {
      song_url_v1: () => {
        playbackEntered.resolve()
        return playing.promise
      },
    },
    { sessionFile: null },
  )
  await live.login()
  const cancelled = assert.rejects(live.provider.playback('456'), {
    code: 'MUSIC_REQUEST_CANCELLED',
  })
  await playbackEntered.promise
  await live.provider.logout()
  playing.resolve(ok({ code: 200, data: [{ id: 456, url: 'https://m10.music.126.net/a' }] }))
  await cancelled
  assert.deepEqual(await live.provider.status(), { connected: false })
})

test('provider preserves a bounded RPC busy response as a safe 429', async () => {
  const provider = createMusicProvider({
    sessionFile: null,
    api: {
      login_qr_key: async () => {
        const error = new Error('private upstream detail')
        error.code = 'MUSIC_BUSY'
        throw error
      },
    },
  })
  await assert.rejects(provider.startLogin(), (error) => {
    assert.equal(error.status, 429)
    assert.equal(error.code, 'MUSIC_BUSY')
    assert.equal(error.expose, true)
    assert.doesNotMatch(error.message, /private upstream detail/)
    return true
  })
})
