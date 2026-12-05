import { open, mkdir, rename, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/
const digestPattern = /^[a-f0-9]{64}$/
const visitWindowMs = 30 * 60_000
const visitorTtlMs = 30 * 24 * 60 * 60_000
const maxStoreBytes = 16 * 1024 * 1024
const maxArticles = 10_000
const maxDedup = 50_000
const maxQueue = 128
const rateWindowMs = 60_000
const maxRates = 10_000
const maxRequestsPerWindow = 60

class ViewsError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message)
    this.status = status
    this.code = code
    this.headers = headers
  }
}
const fail = (status, code, message, headers) => {
  throw new ViewsError(status, code, message, headers)
}
const busy = () => fail(503, 'VIEWS_BUSY', '访问统计暂时繁忙，请稍后再试', { 'Retry-After': '30' })
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const keyFor = (id, visitor) => id + ':' + visitor

function validateState(value) {
  if (
    !isObject(value) ||
    value.version !== 1 ||
    !digestPattern.test(value.secret || '') ||
    !Array.isArray(value.totals) ||
    value.totals.length > maxArticles ||
    !Array.isArray(value.dedup) ||
    value.dedup.length > maxDedup
  )
    throw new Error('Invalid views store')
  const totals = new Map()
  const dedup = new Map()
  for (const entry of value.totals) {
    if (
      !isObject(entry) ||
      !idPattern.test(entry.id || '') ||
      !Number.isSafeInteger(entry.views) ||
      entry.views < 1 ||
      totals.has(entry.id)
    )
      throw new Error('Invalid views store')
    totals.set(entry.id, entry.views)
  }
  for (const entry of value.dedup) {
    if (
      !isObject(entry) ||
      !idPattern.test(entry.id || '') ||
      !digestPattern.test(entry.visitor || '') ||
      !Number.isSafeInteger(entry.until) ||
      entry.until < 1 ||
      !totals.has(entry.id) ||
      dedup.has(keyFor(entry.id, entry.visitor))
    )
      throw new Error('Invalid views store')
    dedup.set(keyFor(entry.id, entry.visitor), {
      id: entry.id,
      visitor: entry.visitor,
      until: entry.until,
    })
  }
  return { secret: value.secret, totals, dedup }
}

// A single process owns this independent file. Visits never mutate article revisions.
export async function createViewsStore({ file = '.local/views.json', now = Date.now } = {}) {
  const target = resolve(file)
  let state
  let queue = Promise.resolve()
  let queued = 0
  const persist = async (next) => {
    const serialized = JSON.stringify({
      version: 1,
      secret: next.secret,
      totals: [...next.totals].map(([id, views]) => ({ id, views })),
      dedup: [...next.dedup.values()],
    })
    if (Buffer.byteLength(serialized) > maxStoreBytes) busy()
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    const temporary = target + '.' + randomBytes(8).toString('hex') + '.tmp'
    try {
      const handle = await open(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(serialized)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(temporary, target)
    } finally {
      await unlink(temporary).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
  }
  try {
    const handle = await open(target, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > maxStoreBytes)
        throw new Error('Views store exceeds size limit')
      const bytes = await handle.readFile()
      if (bytes.length > maxStoreBytes) throw new Error('Views store exceeds size limit')
      state = validateState(JSON.parse(bytes.toString('utf8')))
    } finally {
      await handle.close()
    }
  } catch (error) {
    // Never reset totals or signing secrets when an existing file is unreadable/corrupt.
    if (error.code !== 'ENOENT') throw error
    state = { secret: randomBytes(32).toString('hex'), totals: new Map(), dedup: new Map() }
    await persist(state)
  }
  const activeDedup = new Map([...state.dedup].filter(([, entry]) => entry.until > now()))
  if (activeDedup.size !== state.dedup.size) {
    state = { ...state, dedup: activeDedup }
    await persist(state)
  }
  const hmac = (value) =>
    createHmac('sha256', Buffer.from(state.secret, 'hex')).update(value).digest('hex')
  return {
    async get(id) {
      await queue
      return state.totals.get(id) || 0
    },
    record(id, visitor) {
      if (!idPattern.test(id || '') || !digestPattern.test(visitor || ''))
        fail(400, 'INVALID_VIEW', '访问统计参数不正确')
      if (queued >= maxQueue) busy()
      queued++
      const result = queue
        .then(async () => {
          const time = now()
          const key = keyFor(id, visitor)
          const views = state.totals.get(id) || 0
          if (state.dedup.get(key)?.until > time) return { views, counted: false }
          if (!state.totals.has(id) && state.totals.size >= maxArticles) busy()
          if (views >= Number.MAX_SAFE_INTEGER) busy()
          const dedup = new Map([...state.dedup].filter(([, entry]) => entry.until > time))
          if (dedup.size >= maxDedup) busy()
          dedup.set(key, { id, visitor, until: time + visitWindowMs })
          const totals = new Map(state.totals)
          totals.set(id, views + 1)
          const next = { secret: state.secret, totals, dedup }
          await persist(next)
          state = next
          return { views: views + 1, counted: true }
        })
        .finally(() => {
          queued--
        })
      queue = result.catch(() => {})
      return result
    },
    pseudonym(token) {
      return hmac('visitor:' + token)
    },
    signVisitor(token, issuedAt = now()) {
      if (!digestPattern.test(token || '') || !Number.isSafeInteger(issuedAt) || issuedAt < 1)
        throw new Error('Invalid visitor token')
      const content = token + '.' + issuedAt
      return content + '.' + hmac('cookie:' + content)
    },
    verifyVisitor(value) {
      if (typeof value !== 'string' || value.length > 160) return null
      const match = /^([a-f0-9]{64})\.([0-9]{1,16})\.([a-f0-9]{64})$/.exec(value)
      if (!match) return null
      const issuedAt = Number(match[2])
      const time = now()
      if (
        !Number.isSafeInteger(issuedAt) ||
        issuedAt < 1 ||
        issuedAt > time ||
        issuedAt + visitorTtlMs <= time
      )
        return null
      const expected = hmac('cookie:' + match[1] + '.' + match[2])
      return timingSafeEqual(Buffer.from(match[3], 'hex'), Buffer.from(expected, 'hex'))
        ? match[1]
        : null
    },
  }
}

export function createViewsHandler({
  store,
  posts,
  publicOrigin,
  secureCookies = true,
  trustProxy = false,
  now = Date.now,
}) {
  const rates = new Map()
  const cookieName = secureCookies ? '__Host-ripple-visitor' : 'ripple_visitor'
  const json = (res, status, value, headers = {}) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    })
    res.end(JSON.stringify(value))
  }
  const rateLimit = (req) => {
    // Match app.mjs: only the final proxy-supplied address is trusted.
    const ip = trustProxy
      ? req.headers['x-forwarded-for']?.split(',').at(-1)?.trim() || req.socket.remoteAddress
      : req.socket.remoteAddress
    const time = now()
    for (const [key, entry] of rates) if (entry.until <= time) rates.delete(key)
    let entry = rates.get(ip)
    if (entry?.count >= maxRequestsPerWindow)
      fail(429, 'VIEW_RATE_LIMITED', '访问统计请求过于频繁，请稍后再试', {
        'Retry-After': String(Math.max(1, Math.ceil((entry.until - time) / 1000))),
      })
    if (!entry) {
      if (rates.size >= maxRates) busy()
      entry = { count: 0, until: time + rateWindowMs }
      rates.set(ip, entry)
    }
    entry.count++
  }
  return async (req, res, { path, isPublic = false }) => {
    try {
      const match = /^\/api\/posts\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,159})\/views$/.exec(path)
      if (!match || !(await posts.get(match[1], { publishedOnly: true })))
        fail(404, 'POST_NOT_FOUND', '文章不存在')
      const id = match[1]
      if (!['GET', 'POST'].includes(req.method))
        fail(405, 'METHOD_NOT_ALLOWED', '请使用 GET 或 POST', { Allow: 'GET, POST' })
      if (req.method === 'GET') return json(res, 200, { views: await store.get(id) })
      // This event has no payload. Close rather than drain an unbounded public upload.
      if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) !== 0)
        fail(413, 'BODY_NOT_ALLOWED', '访问统计请求无需正文', { Connection: 'close' })
      if (!isPublic) return json(res, 200, { views: await store.get(id), counted: false })
      if (
        !publicOrigin ||
        req.headers.origin !== publicOrigin ||
        req.headers['sec-fetch-site'] === 'cross-site'
      )
        fail(403, 'ORIGIN_DENIED', '请求来源不匹配，请刷新后重试')
      const purpose = `${req.headers.purpose || ''} ${req.headers['sec-purpose'] || ''}`
      const agent = req.headers['user-agent'] || ''
      if (
        /prefetch|prerender/i.test(purpose) ||
        /bot|crawler|spider|slurp|facebookexternalhit|bingpreview|headlesschrome|lighthouse|pagespeed|preview/i.test(
          agent,
        )
      )
        return json(res, 200, { views: await store.get(id), counted: false })
      rateLimit(req)
      const cookies =
        req.headers.cookie
          ?.split(';')
          .map((value) => value.trim())
          .filter((value) => value.startsWith(cookieName + '=')) || []
      let token =
        cookies.length === 1 ? store.verifyVisitor(cookies[0].slice(cookieName.length + 1)) : null
      let newCookie
      if (!token) {
        token = randomBytes(32).toString('hex')
        newCookie = `${cookieName}=${store.signVisitor(token, now())}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${visitorTtlMs / 1000}${secureCookies ? '; Secure' : ''}`
        // Count only after a subsequent request proves the browser stored its identifier.
        return json(
          res,
          200,
          {
            views: await store.get(id),
            counted: false,
            needsConfirmation: true,
          },
          { 'Set-Cookie': newCookie },
        )
      }
      const result = await store.record(id, store.pseudonym(token))
      return json(res, 200, result)
    } catch (error) {
      if (error instanceof ViewsError)
        return json(
          res,
          error.status,
          { error: { code: error.code, message: error.message } },
          error.headers,
        )
      return json(res, 503, {
        error: { code: 'VIEWS_UNAVAILABLE', message: '访问统计暂时不可用，请稍后再试' },
      })
    }
  }
}
