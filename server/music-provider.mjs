import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const qualityLevels = new Set([
  'standard',
  'higher',
  'exhigh',
  'lossless',
  'hires',
  'jyeffect',
  'jymaster',
  'sky',
  'vivid',
])
const reportedLevels = new Set([...qualityLevels, 'dolby'])
const cookieNames = new Set([
  'MUSIC_U',
  'MUSIC_A',
  '__csrf',
  'NMTID',
  '_ntes_nuid',
  '_ntes_nnid',
  'WNMCID',
  'deviceId',
  'sDeviceId',
])
const loginTtl = 3 * 60_000
const idPattern = /^[1-9]\d{0,19}$/

export class MusicProviderError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = 'MusicProviderError'
    this.status = status
    this.code = code
    this.expose = true
  }
}

const failure = (status, code, message) => new MusicProviderError(status, code, message)
const cancelled = () => failure(409, 'MUSIC_REQUEST_CANCELLED', '音乐登录状态已更改，请重试')
const text = (value, max = 300) => (typeof value === 'string' ? value.slice(0, max) : '')
const positiveInteger = (value, fallback = 0) =>
  Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : fallback

function requireId(value) {
  const id = String(value ?? '')
  if (!idPattern.test(id)) throw failure(400, 'INVALID_MUSIC_ID', '歌曲或歌单编号无效')
  return id
}

// Only NetEase's own music/CDN hosts may be fetched by the authenticated audio proxy.
export function validateMusicUrl(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw failure(502, 'INVALID_MUSIC_URL', '网易云返回的音频地址无效，请重试')
  }
  const host = url.hostname.toLowerCase()
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !(host.endsWith('.music.126.net') || host.endsWith('.music.163.com'))
  )
    throw failure(502, 'INVALID_MUSIC_URL', '网易云返回的音频地址无效，请重试')
  url.protocol = 'https:'
  url.hash = ''
  return url.href
}

function imageUrl(value) {
  if (typeof value !== 'string') return ''
  try {
    // NetEase also returns http image URLs; its image CDN supports HTTPS.
    return validateMusicUrl(value.replace(/^http:\/\//, 'https://'))
  } catch {
    return ''
  }
}

function normalizeProfile(value, account) {
  const id = String(value?.userId ?? account?.id ?? '')
  if (!value || !idPattern.test(id)) return null
  return { id, nickname: text(value.nickname, 100), avatarUrl: imageUrl(value.avatarUrl) }
}

function cookieObject(cookie) {
  const result = {}
  if (typeof cookie !== 'string' || cookie.length > 65_536) return result
  for (const part of cookie.split(';')) {
    const equals = part.indexOf('=')
    if (equals < 1) continue
    const name = part.slice(0, equals).trim()
    const value = part.slice(equals + 1).trim()
    if (cookieNames.has(name) && value && !/[\x00-\x20\x7f;]/.test(value)) result[name] = value
  }
  return result
}

function loginCookie(response) {
  const values = Array.isArray(response.cookie)
    ? response.cookie
        .map((value) => (typeof value === 'string' ? value.split(';')[0] : ''))
        .join(';')
    : response.body?.cookie
  const cookies = cookieObject(values)
  if (!cookies.MUSIC_U) throw failure(502, 'MUSIC_LOGIN_FAILED', '网易云登录凭据不完整，请重新扫码')
  return Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
}

function pageOptions({ offset = 0, limit = 50 } = {}) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 100_000 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw failure(400, 'INVALID_MUSIC_PAGE', '分页参数无效')
  return { offset, limit }
}

export function createMusicProvider({
  api,
  sessionFile = resolve('.local/music-session.json'),
  now = Date.now,
  requestTimeoutMs = 15_000,
} = {}) {
  let apiPromise
  let loadPromise
  let storedCookie = ''
  let profile = null
  let generation = 0
  let loginAttempt = 0
  let mutations = Promise.resolve()
  const pendingLogins = new Map()
  const playlistCounts = new Map()
  // The upstream SDK otherwise supplies worker-global identifiers. Keep a stable
  // anonymous device per provider, even when several visitors share one RPC API.
  const deviceNonce = randomBytes(32).toString('hex')
  const deviceCreatedAt = String(now())
  const anonymousDevice = {
    NMTID: '00O' + randomBytes(19).toString('hex'),
    WNMCID: `${[...randomBytes(6)].map((value) => String.fromCharCode(97 + (value % 26))).join('')}.${deviceCreatedAt}.01.0`,
    _ntes_nuid: deviceNonce,
    _ntes_nnid: `${deviceNonce},${deviceCreatedAt}`,
    deviceId: randomBytes(16).toString('hex'),
  }

  const queueMutation = (operation) => {
    const result = mutations.then(operation)
    mutations = result.catch(() => {})
    return result
  }
  const assertCurrent = (epoch) => {
    if (epoch !== generation) throw cancelled()
  }
  const load = () =>
    (loadPromise ||= (async () => {
      if (sessionFile === null) return
      const epoch = generation
      try {
        const contents = await readFile(sessionFile, 'utf8')
        if (contents.length > 65_536) throw new Error('Invalid state')
        const value = JSON.parse(contents)
        const cookies = cookieObject(value?.cookie)
        if (value?.version !== 1 || !cookies.MUSIC_U) throw new Error('Invalid state')
        if (epoch === generation) {
          storedCookie = Object.entries(cookies)
            .map(([name, content]) => `${name}=${content}`)
            .join('; ')
        }
      } catch (error) {
        if (error.code !== 'ENOENT')
          throw failure(500, 'MUSIC_STORAGE_FAILED', '音乐登录状态无法读取，请断开后重新连接')
      }
    })())

  const getApi = async () => {
    // Do not permit fallback sources, arbitrary proxies or forged regional IP headers.
    process.env.ENABLE_GENERAL_UNBLOCK = 'false'
    process.env.ENABLE_PROXY = 'false'
    process.env.ENABLE_RANDOM_CN_IP = 'false'
    if (api) return api
    try {
      apiPromise ||= import('./music-api.mjs').then(({ createMusicApi }) =>
        createMusicApi({ requestTimeoutMs }),
      )
      return await apiPromise
    } catch {
      throw failure(503, 'MUSIC_PROVIDER_UNAVAILABLE', '网易云连接组件暂不可用')
    }
  }

  const call = async (method, params, epoch, cookie = storedCookie) => {
    const client = await getApi()
    assertCurrent(epoch)
    let timer
    try {
      const response = await Promise.race([
        Promise.resolve().then(() =>
          client[method]({
            ...params,
            cookie: { ...anonymousDevice, ...cookieObject(cookie), os: 'pc' },
            crypto: method === 'song_url_v1' ? 'eapi' : 'weapi',
            timeout: requestTimeoutMs,
            randomCNIP: false,
            unblock: 'false',
            proxy: '',
            realIP: '',
            domain: 'https://music.163.com',
          }),
        ),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(failure(504, 'MUSIC_UPSTREAM_TIMEOUT', '网易云响应超时，请重试')),
            requestTimeoutMs,
          )
        }),
      ])
      assertCurrent(epoch)
      if (!response || typeof response.body !== 'object' || !response.body)
        throw failure(502, 'MUSIC_UPSTREAM_FAILED', '网易云暂时没有返回有效结果，请重试')
      const code = Number(response.body.code ?? response.body.data?.code)
      if (code === 301 || response.status === 401)
        throw failure(401, 'MUSIC_LOGIN_REQUIRED', '网易云登录已过期，请重新扫码')
      if (response.status >= 400 || (code >= 400 && ![800, 801, 802, 803].includes(code)))
        throw failure(502, 'MUSIC_UPSTREAM_FAILED', '网易云请求失败，请稍后重试')
      return response
    } catch (error) {
      if (epoch !== generation) throw cancelled()
      if (error instanceof MusicProviderError) throw error
      if (error?.code === 'MUSIC_BUSY') throw failure(429, 'MUSIC_BUSY', '音乐请求较多，请稍后重试')
      if (error?.code === 'MUSIC_UPSTREAM_TIMEOUT')
        throw failure(504, 'MUSIC_UPSTREAM_TIMEOUT', '网易云响应超时，请重试')
      if (Number(error?.body?.code) === 301 || error?.status === 401)
        throw failure(401, 'MUSIC_LOGIN_REQUIRED', '网易云登录已过期，请重新扫码')
      // Also covers the upstream QR-check module's faulty catch branch. Never expose its error/body.
      throw failure(502, 'MUSIC_UPSTREAM_FAILED', '网易云连接失败，请稍后重试')
    } finally {
      clearTimeout(timer)
    }
  }

  const save = (cookie, nextProfile, epoch) =>
    queueMutation(async () => {
      assertCurrent(epoch)
      if (sessionFile === null) {
        storedCookie = cookie
        profile = nextProfile
        return
      }
      const temporary = `${sessionFile}.${randomBytes(12).toString('hex')}.tmp`
      try {
        await mkdir(dirname(sessionFile), { recursive: true, mode: 0o700 })
        await writeFile(temporary, JSON.stringify({ version: 1, cookie }), {
          encoding: 'utf8',
          mode: 0o600,
          flag: 'wx',
        })
        assertCurrent(epoch)
        await rename(temporary, sessionFile)
        assertCurrent(epoch)
        storedCookie = cookie
        profile = nextProfile
      } catch (error) {
        if (error instanceof MusicProviderError) throw error
        throw failure(500, 'MUSIC_STORAGE_FAILED', '音乐登录状态无法保存，请重试')
      } finally {
        await rm(temporary, { force: true }).catch(() => {})
      }
    })

  const authenticated = async () => {
    const epoch = generation
    await load()
    assertCurrent(epoch)
    if (!storedCookie) throw failure(401, 'MUSIC_LOGIN_REQUIRED', '请先连接网易云音乐')
    return { epoch, cookie: storedCookie }
  }

  const status = async () => {
    const epoch = generation
    await load()
    assertCurrent(epoch)
    if (!storedCookie) return { connected: false }
    const cookie = storedCookie
    let response
    try {
      response = await call('login_status', {}, epoch, cookie)
    } catch (error) {
      if (error.code === 'MUSIC_LOGIN_REQUIRED') return { connected: false }
      throw error
    }
    const data = response.body.data || response.body
    const current = normalizeProfile(data.profile, data.account)
    if (storedCookie === cookie) profile = current
    return current ? { connected: true, profile: current } : { connected: false }
  }

  return {
    status,

    async startLogin() {
      const epoch = generation
      const attempt = ++loginAttempt
      await load()
      assertCurrent(epoch)
      const keyResponse = await call('login_qr_key', {}, epoch, '')
      const key = keyResponse.body.data?.unikey
      if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,256}$/.test(key))
        throw failure(502, 'MUSIC_LOGIN_FAILED', '网易云没有返回有效二维码，请重试')
      const response = await call(
        'login_qr_create',
        { key, qrimg: true, platform: 'web' },
        epoch,
        '',
      )
      const qrImage = response.body.data?.qrimg
      if (
        typeof qrImage !== 'string' ||
        qrImage.length > 100_000 ||
        !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(qrImage)
      )
        throw failure(502, 'MUSIC_LOGIN_FAILED', '网易云二维码生成失败，请重试')
      if (attempt !== loginAttempt) throw cancelled()
      const expiresAt = now() + loginTtl
      pendingLogins.clear()
      pendingLogins.set(key, { epoch, expiresAt })
      return { key, qrImage, expiresAt }
    },

    async checkLogin(key) {
      const pending = typeof key === 'string' ? pendingLogins.get(key) : null
      if (!pending || pending.epoch !== generation || pending.expiresAt <= now()) {
        pendingLogins.delete(key)
        return { state: 'expired' }
      }
      const response = await call('login_qr_check', { key }, pending.epoch, '')
      if (pendingLogins.get(key) !== pending) throw cancelled()
      const code = Number(response.body.code)
      if (code === 800) {
        pendingLogins.delete(key)
        return { state: 'expired' }
      }
      if (code === 801) return { state: 'waiting' }
      if (code === 802) return { state: 'scanned' }
      if (code !== 803) throw failure(502, 'MUSIC_LOGIN_FAILED', '网易云登录状态暂不可用，请重试')
      const cookie = loginCookie(response)
      const status = await call('login_status', {}, pending.epoch, cookie)
      const data = status.body.data || status.body
      const connectedProfile = normalizeProfile(data.profile, data.account)
      if (!connectedProfile)
        throw failure(502, 'MUSIC_LOGIN_FAILED', '网易云登录未完成，请重新扫码')
      if (pendingLogins.get(key) !== pending) throw cancelled()
      await save(cookie, connectedProfile, pending.epoch)
      pendingLogins.clear()
      return { state: 'connected', profile: connectedProfile }
    },

    async logout() {
      ++generation
      ++loginAttempt
      storedCookie = ''
      profile = null
      pendingLogins.clear()
      playlistCounts.clear()
      // A failed/corrupt stored state must still be removable by Disconnect.
      await loadPromise?.catch(() => {})
      loadPromise = Promise.resolve()
      if (sessionFile === null) return
      await queueMutation(async () => {
        try {
          await rm(sessionFile, { force: true })
        } catch {
          throw failure(500, 'MUSIC_STORAGE_FAILED', '音乐登录状态无法清除，请重试')
        }
      })
    },

    async playlists(options) {
      const { offset, limit } = pageOptions(options)
      const { epoch, cookie } = await authenticated()
      if (!profile) {
        const current = await status()
        if (!current.connected)
          throw failure(401, 'MUSIC_LOGIN_REQUIRED', '网易云登录已过期，请重新扫码')
      }
      const response = await call(
        'user_playlist',
        { uid: profile.id, offset, limit },
        epoch,
        cookie,
      )
      if (!Array.isArray(response.body.playlist))
        throw failure(502, 'MUSIC_UPSTREAM_FAILED', '网易云歌单暂不可用，请重试')
      const items = response.body.playlist
        .filter((item) => idPattern.test(String(item?.id)))
        .map((item) => ({
          id: String(item.id),
          name: text(item.name),
          coverUrl: imageUrl(item.coverImgUrl),
          trackCount: positiveInteger(item.trackCount),
        }))
      for (const item of items) playlistCounts.set(item.id, item.trackCount)
      const hasMore = Boolean(
        response.body.more ?? response.body.hasMore ?? response.body.playlist.length === limit,
      )
      return { items, hasMore, nextOffset: hasMore ? offset + response.body.playlist.length : null }
    },

    async tracks(value, options) {
      const id = requireId(value)
      const { offset, limit } = pageOptions(options)
      const { epoch, cookie } = await authenticated()
      const response = await call('playlist_track_all', { id, offset, limit }, epoch, cookie)
      if (!Array.isArray(response.body.songs))
        throw failure(502, 'MUSIC_UPSTREAM_FAILED', '网易云歌曲列表暂不可用，请重试')
      const items = response.body.songs
        .filter((item) => idPattern.test(String(item?.id)))
        .map((item) => ({
          id: String(item.id),
          name: text(item.name),
          artists: (Array.isArray(item.ar) ? item.ar : [])
            .map((artist) => text(artist?.name, 100))
            .filter(Boolean)
            .join(' / '),
          album: text(item.al?.name),
          coverUrl: imageUrl(item.al?.picUrl),
          durationMs: positiveInteger(item.dt),
        }))
      const total = playlistCounts.get(id)
      const next = offset + response.body.songs.length
      const hasMore =
        response.body.songs.length > 0 &&
        (total === undefined ? response.body.songs.length === limit : next < total)
      return { items, hasMore, nextOffset: hasMore ? next : null }
    },

    async playback(value, { quality = 'lossless' } = {}) {
      const id = requireId(value)
      if (!qualityLevels.has(quality))
        throw failure(400, 'INVALID_MUSIC_QUALITY', '不支持这个音质选项')
      const { epoch, cookie } = await authenticated()
      const response = await call(
        'song_url_v1',
        {
          id,
          level: quality,
          // Request the provider's stereo surround asset for browser playback.
          ...(quality === 'sky' ? { immerseType: 'ste' } : {}),
        },
        epoch,
        cookie,
      )
      const song = Array.isArray(response.body.data)
        ? response.body.data.find((item) => String(item?.id) === id)
        : null
      if (!song?.url)
        throw failure(403, 'MUSIC_UNAVAILABLE', '这首歌当前无法播放，请在网易云音乐中查看')
      const result = {
        url: validateMusicUrl(song.url),
        quality: reportedLevels.has(song.level) ? song.level : 'unknown',
        bitrate: positiveInteger(song.br),
        format:
          typeof song.type === 'string' && /^[a-z0-9]{1,12}$/i.test(song.type)
            ? song.type.toLowerCase()
            : 'unknown',
        trial: song.freeTrialInfo != null && song.freeTrialInfo !== 'null',
      }
      if (positiveInteger(song.time)) result.durationMs = positiveInteger(song.time)
      return result
    },
  }
}
