import { createHash, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { createMemberAuth } from './members.mjs'
import { createMusicApi } from './music-api.mjs'
import { createMusicProvider } from './music-provider.mjs'
import { createMusicHandler } from './music.mjs'

const minute = 60_000
const sessionTtl = 8 * 60 * minute
const idleTtl = 30 * minute
const fail = (status, code, message) =>
  Object.assign(new Error(message), { status, code, expose: true })

// Fixed windows and fixed cleanup intervals. No randomized delays or unbounded queues.
function rateLimiter(now) {
  const entries = new Map()
  const prune = () => {
    for (const [key, value] of entries) if (value.until <= now()) entries.delete(key)
  }
  return {
    take(key, maximum, duration) {
      let entry = entries.get(key)
      if (entry?.until <= now()) {
        entries.delete(key)
        entry = null
      }
      if (!entry) {
        if (entries.size >= 4096) prune()
        if (entries.size >= 4096) throw fail(429, 'MUSIC_BUSY', '请求较多，请稍后重试')
        entry = { count: 0, until: now() + duration }
        entries.set(key, entry)
      }
      if (entry.count >= maximum) {
        const error = fail(429, 'MUSIC_RATE_LIMITED', '操作较频繁，请稍后再试')
        error.retryAfter = Math.max(1, Math.ceil((entry.until - now()) / 1000))
        throw error
      }
      entry.count++
    },
    prune,
    clear: () => entries.clear(),
  }
}

export function createPublicMusicApp({
  origin,
  memberStore,
  adminKey,
  trustProxy = false,
  secureCookies = origin?.startsWith('https:'),
  api,
  providerFactory = createMusicProvider,
  now = Date.now,
  maxMusicSessions = 100,
  maxPendingLogins = 8,
} = {}) {
  const parsedOrigin = new URL(origin)
  if (parsedOrigin.origin !== origin || !['http:', 'https:'].includes(parsedOrigin.protocol))
    throw new Error('Invalid public music origin')
  if (!memberStore || !/^[a-f0-9]{64}$/.test(adminKey))
    throw new Error('Invalid public music configuration')
  const keyDigest = createHash('sha256').update(adminKey).digest()
  const states = new Map()
  const limiter = rateLimiter(now)
  const client = api || createMusicApi({ maxPending: 4, idleTimeoutMs: 30_000 })
  let disposed = false
  let requestCount = 0
  let limitedCount = 0
  const drop = (id) => {
    const state = states.get(id)
    if (!state) return
    states.delete(id)
    state.cache.clear()
    void state.provider.logout().catch(() => {})
  }
  const auth = createMemberAuth({
    store: memberStore,
    origin,
    trustProxy,
    secureCookies,
    now,
    onLogout: drop,
  })
  const prune = () => {
    limiter.prune()
    for (const [id, state] of states)
      if (state.expiresAt <= now() || state.lastUsed + idleTtl <= now()) drop(id)
  }
  const cleanup = setInterval(prune, minute)
  cleanup.unref()
  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
    res.end(JSON.stringify(body))
  }
  const ipFor = (req) => {
    // Traefik appends the immediate client's address. Never trust the leftmost
    // address, which can be supplied by the requester before reaching Traefik.
    const forwarded = trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1)?.trim()
    return forwarded && isIP(forwarded) ? forwarded : req.socket.remoteAddress || 'unknown'
  }
  const makeState = (session, ip) => {
    if (states.size >= maxMusicSessions) prune()
    if (
      states.size >= maxMusicSessions ||
      [...states.values()].filter((state) => state.ip === ip).length >= 8
    )
      throw fail(429, 'MUSIC_BUSY', '当前连接较多，请稍后再试')
    const provider = providerFactory({ api: client, sessionFile: null, now })
    const state = {
      provider,
      ip,
      userId: session.userId,
      cache: new Map(),
      qrExpiresAt: 0,
      expiresAt: Math.min(session.expiresAt, now() + sessionTtl),
      lastUsed: now(),
      lastCheckAt: -Infinity,
    }
    const assertActive = () => {
      if (session.expiresAt <= now()) {
        drop(session.id)
        throw fail(401, 'MEMBER_LOGIN_REQUIRED', '会员登录已过期，请重新登录')
      }
      if (
        states.get(session.id) !== state ||
        state.expiresAt <= now() ||
        state.lastUsed + idleTtl <= now()
      ) {
        if (states.get(session.id) === state) drop(session.id)
        throw fail(401, 'MUSIC_SESSION_EXPIRED', '音乐连接已过期，请重新扫码')
      }
    }
    // Cache only this visitor's small, normalized DTOs. Nothing is shared across
    // accounts; misses share one in-flight operation and the map has a hard cap.
    const cached = async (name, args, ttl) => {
      assertActive()
      const key = name + JSON.stringify(args)
      const entry = state.cache.get(key)
      if (entry && entry.until > now()) {
        const value = await entry.value
        assertActive()
        return value
      }
      if (state.cache.size >= 8) state.cache.delete(state.cache.keys().next().value)
      const record = { until: now() + ttl, value: null }
      record.value = Promise.resolve()
        .then(() => provider[name](...args))
        .catch((error) => {
          if (state.cache.get(key) === record) state.cache.delete(key)
          throw error
        })
      state.cache.set(key, record)
      const value = await record.value
      assertActive()
      return value
    }
    state.handler = createMusicHandler({
      now,
      delivery: 'direct',
      provider: {
        status: () => cached('status', [], 30_000),
        playlists: (options) => cached('playlists', [options], 30_000),
        tracks: (id, options) => cached('tracks', [id, options], 60_000),
        async playback(...args) {
          assertActive()
          const result = await provider.playback(...args)
          assertActive()
          return result
        },
        async startLogin() {
          try {
            const result = await provider.startLogin()
            assertActive()
            state.qrExpiresAt = result.expiresAt
            return result
          } catch (error) {
            state.qrExpiresAt = 0
            throw error
          }
        },
        async checkLogin(key) {
          const result = await provider.checkLogin(key)
          assertActive()
          if (['connected', 'expired'].includes(result.state)) state.qrExpiresAt = 0
          if (result.state === 'connected') state.cache.clear()
          return result
        },
        logout: () => provider.logout(),
      },
    })
    states.set(session.id, state)
    return state
  }
  const internal = async (req, res, path) => {
    const supplied = req.headers['x-ripple-admin-key']
    const candidate = createHash('sha256')
      .update(typeof supplied === 'string' ? supplied : '')
      .digest()
    if (!timingSafeEqual(candidate, keyDigest))
      return json(res, 404, { error: { code: 'NOT_FOUND', message: '接口不存在' } })
    limiter.take('internal', 60, minute)
    if (path === '/internal/metrics' && req.method === 'GET')
      return json(res, 200, {
        musicSessions: states.size,
        requests: requestCount,
        limited: limitedCount,
      })
    const id = path.match(/^\/internal\/invites\/([a-f0-9]{32})$/)?.[1]
    if (path === '/internal/invites' && req.method === 'GET')
      return json(res, 200, { items: await memberStore.listInvites() })
    if (path === '/internal/invites' && req.method === 'POST') {
      const item = await memberStore.createInvite()
      return json(res, 200, {
        invite: {
          id: item.id,
          code: item.invite,
          createdAt: item.createdAt,
          expiresAt: item.expiresAt,
        },
      })
    }
    if (id && req.method === 'DELETE') {
      await memberStore.revokeInvite(id)
      return json(res, 200, { ok: true })
    }
    return json(res, 404, { error: { code: 'NOT_FOUND', message: '接口不存在' } })
  }

  const handler = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    try {
      if (disposed) throw fail(503, 'MUSIC_UNAVAILABLE', '音乐服务暂时不可用')
      const url = new URL(req.url, origin)
      const path = decodeURIComponent(url.pathname)
      if (path === '/healthz' && req.method === 'GET') return json(res, 200, { status: 'ok' })
      // These paths are never matched by the external Traefik router. The secret
      // is also required so other services on the Docker network cannot mint invites.
      if (path.startsWith('/internal/')) return await internal(req, res, path)
      if (req.headers.host?.toLowerCase() !== parsedOrigin.host.toLowerCase())
        throw fail(404, 'NOT_FOUND', '接口不存在')
      const ip = ipFor(req)
      requestCount++
      limiter.take('ip:' + ip, 180, minute)
      const session = auth.getSession(req)
      if (session) {
        limiter.take('session:' + session.id, 90, minute)
        limiter.take('account:' + session.userId, 120, minute)
      }
      if (path.startsWith('/api/member/')) {
        if (
          ![
            '/api/member/session',
            '/api/member/login',
            '/api/member/register',
            '/api/member/logout',
          ].includes(path)
        )
          throw fail(404, 'NOT_FOUND', '接口不存在')
        if (session) limiter.take('all-members', 900, minute)
        else if (['/api/member/login', '/api/member/register'].includes(path)) {
          limiter.take('auth-ip:' + ip, 10, minute)
          limiter.take('all-anonymous-auth', 120, minute)
        }
        if (!(await auth.handle(req, res, { url, path, ip })))
          throw fail(404, 'NOT_FOUND', '接口不存在')
        return
      }
      const track = /^\/api\/music\/playlists\/\d{1,20}\/tracks$/.test(path)
      const read = ['/api/music/status', '/api/music/playlists'].includes(path) || track
      const write = [
        '/api/music/login/start',
        '/api/music/login/check',
        '/api/music/logout',
        '/api/music/playback',
      ].includes(path)
      // No audio proxy, arbitrary URL endpoint, or direct provider API is exposed.
      if (!read && !write) throw fail(404, 'NOT_FOUND', '接口不存在')
      if ((read && req.method !== 'GET') || (write && req.method !== 'POST'))
        return json(
          res,
          405,
          { error: { code: 'METHOD_NOT_ALLOWED', message: '请求方法不支持' } },
          { Allow: read ? 'GET' : 'POST' },
        )
      if (write && req.headers.origin !== origin)
        throw fail(403, 'ORIGIN_DENIED', '请求来源不匹配，请刷新后重试')
      if (req.headers['sec-fetch-site'] === 'cross-site')
        throw fail(403, 'ORIGIN_DENIED', '请求来源不匹配，请刷新后重试')
      if (!session) throw fail(401, 'MEMBER_LOGIN_REQUIRED', '请先登录后使用背景音乐')
      limiter.take('all-members', 900, minute)
      prune()
      let state = states.get(session.id)
      if (path === '/api/music/status' && !state) return json(res, 200, { connected: false })
      if (path === '/api/music/logout') {
        drop(session.id)
        return json(res, 200, { connected: false })
      }
      if (path === '/api/music/login/start') {
        if (!state || state.qrExpiresAt <= now()) {
          if (
            [...states.values()].filter((item) => item.qrExpiresAt > now()).length >=
            maxPendingLogins
          )
            throw fail(429, 'MUSIC_BUSY', '扫码请求较多，请稍后重试')
          limiter.take('qr-ip:' + ip, 5, 10 * minute)
          limiter.take('qr-account:' + session.userId, 5, 10 * minute)
          limiter.take('qr-global', 30, 10 * minute)
          if (!state) state = makeState(session, ip)
          state.qrExpiresAt = now() + 3 * minute
        }
      }
      if (!state) throw fail(401, 'MUSIC_SESSION_EXPIRED', '音乐连接已过期，请重新扫码')
      if (path === '/api/music/login/check') {
        if (now() - state.lastCheckAt < 2800) {
          const error = fail(429, 'MUSIC_RATE_LIMITED', '请等待二维码状态更新')
          error.retryAfter = 3
          throw error
        }
        state.lastCheckAt = now()
      }
      if (path === '/api/music/playback') {
        limiter.take('play:' + session.id, 12, minute)
        limiter.take('play-account:' + session.userId, 20, minute)
      }
      state.lastUsed = now()
      return await state.handler(req, res, { url, path, sessionId: session.id })
    } catch (error) {
      if (res.headersSent) return res.destroy()
      const safe = error.expose === true
      const status = safe ? error.status : 503
      if (status === 429) limitedCount++
      return json(
        res,
        status,
        {
          error: {
            code: safe ? error.code : 'MUSIC_UNAVAILABLE',
            message: safe ? error.message : '音乐服务暂时不可用，请稍后重试',
          },
        },
        status === 429 ? { 'Retry-After': String(error.retryAfter || 5) } : {},
      )
    }
  }
  handler.dispose = async () => {
    disposed = true
    clearInterval(cleanup)
    auth.dispose()
    const providers = [...states.values()].map((state) => state.provider)
    states.clear()
    limiter.clear()
    await Promise.allSettled(providers.map((provider) => provider.logout()))
    if (!api) await client.dispose()
  }
  return handler
}
