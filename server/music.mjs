import { randomBytes } from 'node:crypto'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { validateMusicUrl } from './music-provider.mjs'

const qualities = new Set([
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
const idPattern = /^\d{1,20}$/

class MusicRequestError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function createMusicHandler({
  provider,
  fetchAudio = fetch,
  now = Date.now,
  delivery = 'proxy',
}) {
  if (!['proxy', 'direct'].includes(delivery)) throw new Error('Invalid music delivery')
  const logins = new Map()
  const startingLogins = new Map()
  const tickets = new Map()
  const activeStreams = new Set()
  let generation = 0
  const json = (res, status, value, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
    res.end(JSON.stringify(value))
  }
  const fail = (status, code, message) => {
    throw new MusicRequestError(status, code, message)
  }
  const readBody = async (req) => {
    if (!req.headers['content-type']?.startsWith('application/json'))
      fail(415, 'INVALID_CONTENT_TYPE', '请使用 JSON')
    if (Number(req.headers['content-length']) > 2048) fail(413, 'BODY_TOO_LARGE', '请求内容过长')
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 2048) fail(413, 'BODY_TOO_LARGE', '请求内容过长')
      chunks.push(chunk)
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
      return value
    } catch {
      fail(400, 'INVALID_BODY', '请求格式不正确')
    }
  }
  const pagination = (url, defaultLimit) => {
    const offset = url.searchParams.get('offset') || '0'
    const limit = url.searchParams.get('limit') || String(defaultLimit)
    if (!/^\d{1,7}$/.test(offset) || !/^\d{1,3}$/.test(limit))
      fail(400, 'INVALID_PAGE', '分页参数不正确')
    if (Number(limit) < 1 || Number(limit) > 100) fail(400, 'INVALID_PAGE', '每次最多读取 100 项')
    return { offset: Number(offset), limit: Number(limit) }
  }
  const prune = () => {
    for (const [key, entry] of logins) if (entry.expiresAt <= now()) logins.delete(key)
    for (const [key, entry] of tickets) if (entry.expiresAt <= now()) tickets.delete(key)
  }
  const streamAudio = async (req, res, token, sessionId) => {
    const ticket = tickets.get(token)
    if (!ticket || ticket.sessionId !== sessionId)
      fail(410, 'MUSIC_URL_EXPIRED', '播放地址已过期，请重新选择这首歌')
    const headers = { 'Accept-Encoding': 'identity' }
    if (req.headers.range) {
      if (!/^bytes=\d*-\d*$/.test(req.headers.range) || req.headers.range === 'bytes=-')
        fail(416, 'INVALID_RANGE', '播放范围不正确')
      headers.Range = req.headers.range
    }
    const controller = new AbortController()
    activeStreams.add(controller)
    const onClose = () => controller.abort()
    res.on('close', onClose)
    const timeout = setTimeout(() => controller.abort(), 12_000)
    let idleTimeout
    try {
      let address = validateMusicUrl(ticket.url)
      let upstream
      for (let count = 0; count < 4; count++) {
        upstream = await fetchAudio(address, {
          method: req.method,
          headers,
          signal: controller.signal,
          redirect: 'manual',
        })
        if (![301, 302, 303, 307, 308].includes(upstream.status)) break
        const location = upstream.headers.get('location')
        await upstream.body?.cancel()
        if (!location || count === 3)
          fail(502, 'MUSIC_STREAM_FAILED', '暂时无法读取音频，请重新播放')
        address = validateMusicUrl(new URL(location, address).href)
      }
      clearTimeout(timeout)
      if (upstream.status === 416) {
        res.writeHead(416, {
          ...(upstream.headers.get('content-range')
            ? { 'Content-Range': upstream.headers.get('content-range') }
            : {}),
        })
        await upstream.body?.cancel()
        return res.end()
      }
      if (![200, 206].includes(upstream.status)) {
        await upstream.body?.cancel()
        fail(410, 'MUSIC_URL_EXPIRED', '音频暂时不可用，请重新选择这首歌')
      }
      const type = upstream.headers.get('content-type')?.split(';')[0]?.trim() || ''
      if (!type.startsWith('audio/') && type !== 'application/octet-stream') {
        await upstream.body?.cancel()
        fail(502, 'MUSIC_STREAM_FAILED', '收到的音频格式不正确，请重新播放')
      }
      const responseHeaders = { 'Content-Type': type }
      for (const name of ['content-length', 'content-range', 'accept-ranges']) {
        const value = upstream.headers.get(name)
        if (value) responseHeaders[name] = value
      }
      res.writeHead(upstream.status, responseHeaders)
      if (req.method === 'HEAD' || !upstream.body) {
        await upstream.body?.cancel()
        return res.end()
      }
      const touch = () => {
        clearTimeout(idleTimeout)
        idleTimeout = setTimeout(() => controller.abort(), 30_000)
      }
      touch()
      const monitor = new Transform({
        transform(chunk, encoding, callback) {
          touch()
          callback(null, chunk)
        },
      })
      await pipeline(Readable.fromWeb(upstream.body), monitor, res)
    } finally {
      clearTimeout(timeout)
      clearTimeout(idleTimeout)
      res.removeListener('close', onClose)
      activeStreams.delete(controller)
    }
  }

  return async (req, res, { url, path, sessionId }) => {
    prune()
    try {
      const audio = delivery === 'proxy' && path.match(/^\/api\/music\/audio\/([a-f0-9]{48})$/)
      const track = path.match(/^\/api\/music\/playlists\/(\d{1,20})\/tracks$/)
      const methods = audio
        ? ['GET', 'HEAD']
        : track || ['/api/music/status', '/api/music/playlists'].includes(path)
          ? ['GET']
          : [
                '/api/music/login/start',
                '/api/music/login/check',
                '/api/music/logout',
                '/api/music/playback',
              ].includes(path)
            ? ['POST']
            : null
      if (!methods) fail(404, 'NOT_FOUND', '接口不存在')
      if (!methods.includes(req.method))
        return json(
          res,
          405,
          { error: { code: 'METHOD_NOT_ALLOWED', message: '请求方法不支持' } },
          { Allow: methods.join(', ') },
        )
      if (audio) return await streamAudio(req, res, audio[1], sessionId)
      if (path === '/api/music/status') return json(res, 200, await provider.status())
      if (path === '/api/music/logout') {
        generation++
        logins.clear()
        startingLogins.clear()
        tickets.clear()
        for (const controller of activeStreams) controller.abort()
        await provider.logout()
        return json(res, 200, { connected: false })
      }
      if (path === '/api/music/login/start') {
        const pending = [...logins.entries()].find(
          ([, item]) => item.sessionId === sessionId && !item.result,
        )
        if (pending) {
          const [loginId, item] = pending
          return json(res, 200, { loginId, qrImage: item.qrImage, expiresAt: item.expiresAt })
        }
        if (!startingLogins.has(sessionId)) {
          if (logins.size + startingLogins.size >= 16)
            fail(429, 'MUSIC_BUSY', '登录请求较多，请稍后重试')
          const current = generation
          const pendingStart = (async () => {
            const result = await provider.startLogin()
            if (current !== generation) fail(409, 'MUSIC_LOGIN_CANCELLED', '登录已取消，请重新扫码')
            const loginId = randomBytes(24).toString('hex')
            logins.set(loginId, { ...result, sessionId })
            return { loginId, qrImage: result.qrImage, expiresAt: result.expiresAt }
          })()
          startingLogins.set(sessionId, pendingStart)
          void pendingStart
            .finally(() => {
              if (startingLogins.get(sessionId) === pendingStart) startingLogins.delete(sessionId)
            })
            .catch(() => {})
        }
        return json(res, 200, await startingLogins.get(sessionId))
      }
      if (path === '/api/music/login/check') {
        const { loginId } = await readBody(req)
        if (typeof loginId !== 'string' || !/^[a-f0-9]{48}$/.test(loginId))
          fail(400, 'INVALID_LOGIN', '登录请求不正确')
        const item = logins.get(loginId)
        if (!item || item.sessionId !== sessionId) return json(res, 200, { state: 'expired' })
        if (item.result) return json(res, 200, item.result)
        if (!item.checking) {
          item.checking = provider.checkLogin(item.key).finally(() => {
            item.checking = null
          })
        }
        const result = await item.checking
        if (result.state === 'connected' || result.state === 'expired') item.result = result
        return json(res, 200, result)
      }
      if (path === '/api/music/playlists')
        return json(res, 200, await provider.playlists(pagination(url, 30)))
      if (track) return json(res, 200, await provider.tracks(track[1], pagination(url, 50)))
      if (path === '/api/music/playback') {
        const { id, quality = 'lossless' } = await readBody(req)
        if (typeof id !== 'string' || !idPattern.test(id) || !qualities.has(quality))
          fail(400, 'INVALID_TRACK', '歌曲或音质参数不正确')
        const current = generation
        const result = await provider.playback(id, { quality })
        if (current !== generation) fail(409, 'MUSIC_LOGIN_CANCELLED', '已退出网易云，请重新登录')
        if (delivery === 'direct')
          return json(res, 200, {
            ...result,
            url: validateMusicUrl(result.url),
            delivery: 'direct',
          })
        const token = randomBytes(24).toString('hex')
        if (tickets.size >= 128) tickets.delete(tickets.keys().next().value)
        tickets.set(token, {
          url: validateMusicUrl(result.url),
          sessionId,
          expiresAt: now() + 20 * 60_000,
        })
        return json(res, 200, { ...result, url: '/api/music/audio/' + token })
      }
    } catch (err) {
      if (res.headersSent) {
        res.destroy()
        return
      }
      const safe = err instanceof MusicRequestError || err.expose === true
      return json(
        res,
        safe ? err.status : 502,
        {
          error: {
            code: safe ? err.code : 'MUSIC_UNAVAILABLE',
            message: safe ? err.message : '音乐服务暂时无法连接，请稍后重试',
          },
        },
        safe && err.status === 429 ? { 'Retry-After': '5' } : {},
      )
    }
  }
}
