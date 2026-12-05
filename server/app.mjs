import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { readFile, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { resolve, extname, sep } from 'node:path'

const scrypt = promisify(scryptCallback)
const parameters = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
export async function createPasswordRecord(username, password) {
  const salt = randomBytes(32).toString('hex')
  const hash = (await scrypt(password, salt, 64, parameters)).toString('hex')
  return { username, salt, hash }
}

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
}
const tokenHash = (token) => createHash('sha256').update(token).digest('hex')

export function createApp({
  root,
  account,
  origin,
  additionalOrigins = [],
  secureCookies = true,
  trustProxy = false,
  sessionTtl = 8 * 60 * 60_000,
  now = Date.now,
  publicAssets = new Set(),
  development = false,
  fallback,
  musicHandler,
  publicMusicHandler,
  memberInvitesHandler,
  postsHandler,
  viewsHandler,
  imagesHandler,
  publicOrigin,
  publicAssetsReader = new Set(),
  audit = (event) => console.info(JSON.stringify(event)),
}) {
  if (
    !account ||
    typeof account.username !== 'string' ||
    !/^[a-f0-9]{64}$/.test(account.salt) ||
    !/^[a-f0-9]{128}$/.test(account.hash)
  )
    throw new Error('Invalid account configuration')
  const allowedOrigins = new Set([origin, ...additionalOrigins])
  for (const allowed of allowedOrigins) {
    let parsed
    try {
      parsed = new URL(allowed)
    } catch {
      throw new Error('Invalid origin configuration')
    }
    if (
      parsed.origin !== allowed ||
      !['http:', 'https:'].includes(parsed.protocol) ||
      (secureCookies && parsed.protocol !== 'https:')
    )
      throw new Error('Invalid origin configuration')
  }
  if (publicOrigin) {
    const parsed = new URL(publicOrigin)
    if (
      parsed.origin !== publicOrigin ||
      !['http:', 'https:'].includes(parsed.protocol) ||
      (secureCookies && parsed.protocol !== 'https:') ||
      allowedOrigins.has(publicOrigin)
    )
      throw new Error('Invalid public origin configuration')
  }
  const adminHosts = new Set([...allowedOrigins].map((value) => new URL(value).host.toLowerCase()))
  const publicHost = publicOrigin && new URL(publicOrigin).host.toLowerCase()
  const sessions = new Map()
  const attempts = new Map()
  const cookieName = secureCookies ? '__Host-ripple' : 'ripple_session'
  let hashing = 0
  const cookie = (token, age) =>
    `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secureCookies ? '; Secure' : ''}`
  const json = (res, status, value, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
    res.end(JSON.stringify(value))
  }
  const error = (res, status, code, message, headers) =>
    json(res, status, { error: { code, message } }, headers)
  const getSession = (req) => {
    const token = req.headers.cookie
      ?.split(';')
      .map((x) => x.trim())
      .find((x) => x.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1)
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null
    const key = tokenHash(token),
      session = sessions.get(key)
    if (!session) return null
    if (session.expires <= now()) {
      sessions.delete(key)
      return null
    }
    return { key, ...session }
  }
  const readBody = async (req) => {
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > 2048) {
        const err = new Error('Body too large')
        err.status = 413
        throw err
      }
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; script-src 'self'${development ? " 'unsafe-inline'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self'; connect-src 'self'${development ? ' ws: wss:' : ''}; media-src 'self' blob: https://*.music.126.net https://*.music.163.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    )
    if (secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000')
    try {
      const url = new URL(req.url, origin)
      const path = decodeURIComponent(url.pathname)
      const host = req.headers.host?.toLowerCase()
      const isPublic = !!publicHost && host === publicHost
      // The container health probe deliberately uses the loopback Host.
      if (path === '/healthz') return json(res, 200, { status: 'ok' })
      if (publicOrigin && !isPublic && !adminHosts.has(host))
        return error(res, 404, 'NOT_FOUND', '页面不存在')
      // Apply before the development middleware too: persisted credentials must never be assets.
      const hiddenSegments = path.split(/[\\/]/).filter((segment) => segment.startsWith('.'))
      const developmentDependencies =
        development &&
        path.startsWith('/node_modules/.vite/') &&
        hiddenSegments.length === 1 &&
        hiddenSegments[0] === '.vite'
      if (hiddenSegments.length && !developmentDependencies)
        return error(res, 404, 'NOT_FOUND', '文件不存在')
      if (path.startsWith('/media/')) {
        if (!imagesHandler) return error(res, 503, 'IMAGES_UNAVAILABLE', '图片服务暂时不可用')
        return await imagesHandler(req, res, {
          path,
          isPublic,
          sessionId: isPublic ? null : getSession(req)?.key,
          isPublicMedia: postsHandler?.isPublicMedia,
        })
      }
      if (path.startsWith('/api/')) {
        if (path === '/api/site' && req.method === 'GET')
          return json(res, 200, {
            mode: isPublic ? 'public' : 'admin',
            publicOrigin: publicOrigin || null,
          })
        if (path === '/api/images') {
          if (isPublic) return error(res, 404, 'NOT_FOUND', '接口不存在')
          const session = getSession(req)
          if (!session) return error(res, 401, 'UNAUTHENTICATED', '请先登录')
          if (!['GET', 'HEAD'].includes(req.method) && !allowedOrigins.has(req.headers.origin))
            return error(res, 403, 'ORIGIN_DENIED', '请求来源不匹配，请刷新后重试')
          if (!imagesHandler) return error(res, 503, 'IMAGES_UNAVAILABLE', '图片服务暂时不可用')
          return await imagesHandler(req, res, { path, isPublic, sessionId: session.key })
        }
        if (/^\/api\/posts\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}\/views$/.test(path)) {
          if (!isPublic && !getSession(req)) return error(res, 401, 'UNAUTHENTICATED', '请先登录')
          if (!isPublic && req.method === 'POST' && !allowedOrigins.has(req.headers.origin))
            return error(res, 403, 'ORIGIN_DENIED', '请求来源不匹配，请刷新后重试')
          if (!viewsHandler) return error(res, 503, 'VIEWS_UNAVAILABLE', '访问量暂时无法读取')
          return await viewsHandler(req, res, { path, isPublic })
        }
        if (path === '/api/posts' || path.startsWith('/api/posts/')) {
          if (isPublic && req.method !== 'GET') return error(res, 404, 'NOT_FOUND', '接口不存在')
          const session = isPublic ? null : getSession(req)
          if (!isPublic && !session) return error(res, 401, 'UNAUTHENTICATED', '请先登录')
          if (
            !isPublic &&
            !['GET', 'HEAD'].includes(req.method) &&
            !allowedOrigins.has(req.headers.origin)
          )
            return error(res, 403, 'ORIGIN_DENIED', '请求来源不匹配，请刷新后重试')
          if (!postsHandler) return error(res, 503, 'POSTS_UNAVAILABLE', '文章服务暂时不可用')
          return await postsHandler(req, res, { url, path, isPublic, sessionId: session?.key })
        }
        if (isPublic && publicMusicHandler && /^\/api\/(?:member|music)\//.test(path))
          return await publicMusicHandler(req, res)
        if (isPublic) return error(res, 404, 'NOT_FOUND', '接口不存在')
        if (path === '/api/member-invites' || path.startsWith('/api/member-invites/')) {
          const session = getSession(req)
          if (!session) return error(res, 401, 'UNAUTHENTICATED', '请先登录')
          if (!['GET', 'HEAD'].includes(req.method) && !allowedOrigins.has(req.headers.origin))
            return error(res, 403, 'ORIGIN_DENIED', '请求来源不匹配，请刷新后重试')
          if (!memberInvitesHandler)
            return error(res, 503, 'MEMBERS_UNAVAILABLE', '访客服务暂时不可用')
          return await memberInvitesHandler(req, res, { path, url, sessionId: session.key })
        }
        if (path === '/api/auth/session' && req.method === 'GET') {
          const session = getSession(req)
          return session
            ? json(res, 200, { username: account.username, expiresAt: session.expires })
            : error(res, 401, 'UNAUTHENTICATED', '请先登录')
        }
        if (path.startsWith('/api/music/')) {
          const session = getSession(req)
          if (!session) return error(res, 401, 'UNAUTHENTICATED', '请先登录')
          if (!['GET', 'HEAD'].includes(req.method) && !allowedOrigins.has(req.headers.origin))
            return error(res, 403, 'ORIGIN_DENIED', '请求来源不匹配，请刷新后重试')
          if (!musicHandler) return error(res, 503, 'MUSIC_UNAVAILABLE', '音乐服务暂时不可用')
          return await musicHandler(req, res, { url, path, sessionId: session.key })
        }
        if (!['/api/auth/login', '/api/auth/logout'].includes(path))
          return error(res, 404, 'NOT_FOUND', '接口不存在')
        if (req.method !== 'POST')
          return error(res, 405, 'METHOD_NOT_ALLOWED', '请使用 POST', { Allow: 'POST' })
        if (!allowedOrigins.has(req.headers.origin))
          return error(res, 403, 'ORIGIN_DENIED', '请求来源不匹配，请刷新后重试')
        if (path === '/api/auth/logout') {
          const session = getSession(req)
          if (session) {
            sessions.delete(session.key)
            audit({ event: 'logout', at: now() })
          }
          res.writeHead(204, { 'Set-Cookie': cookie('', 0) })
          return res.end()
        }
        if (!req.headers['content-type']?.startsWith('application/json'))
          return error(res, 415, 'INVALID_CONTENT_TYPE', '请使用 JSON')
        // Traefik overwrites client IP headers. Direct/dev requests never trust them.
        const ip = trustProxy
          ? req.headers['x-forwarded-for']?.split(',').at(-1)?.trim() || req.socket.remoteAddress
          : req.socket.remoteAddress
        for (const [key, entry] of attempts) if (entry.until <= now()) attempts.delete(key)
        let entry = attempts.get(ip)
        if (entry?.count >= 10)
          return error(res, 429, 'TOO_MANY_ATTEMPTS', '尝试次数过多，请稍后再试', {
            'Retry-After': String(Math.ceil((entry.until - now()) / 1000)),
          })
        if (hashing >= 4 || (attempts.size >= 10000 && !entry))
          return error(res, 429, 'BUSY', '登录请求较多，请稍后再试', { 'Retry-After': '30' })
        if (Number(req.headers['content-length']) > 2048)
          return error(res, 413, 'BODY_TOO_LARGE', '请求内容过长')
        let body
        try {
          body = await readBody(req)
        } catch (err) {
          return error(res, err.status || 400, 'INVALID_BODY', '请求格式不正确')
        }
        if (
          typeof body?.username !== 'string' ||
          typeof body?.password !== 'string' ||
          body.username.length > 128 ||
          body.password.length > 256
        )
          return error(res, 400, 'INVALID_INPUT', '请输入有效的用户名和密码')
        // Recheck after the asynchronous body read, then reserve the slot without yielding.
        entry = attempts.get(ip)
        if (entry?.count >= 10)
          return error(res, 429, 'TOO_MANY_ATTEMPTS', '尝试次数过多，请稍后再试', {
            'Retry-After': String(Math.max(1, Math.ceil((entry.until - now()) / 1000))),
          })
        if (hashing >= 4 || (attempts.size >= 10000 && !entry))
          return error(res, 429, 'BUSY', '登录请求较多，请稍后再试', { 'Retry-After': '30' })
        if (!entry) {
          entry = { count: 0, until: now() + 15 * 60_000 }
          attempts.set(ip, entry)
        }
        entry.count++
        hashing++
        let hash
        try {
          hash = await scrypt(body.password, account.salt, 64, parameters)
        } finally {
          hashing--
        }
        const matches = timingSafeEqual(hash, Buffer.from(account.hash, 'hex'))
        if (body.username !== account.username || !matches) {
          audit({ event: 'login_failed', ip, at: now() })
          return error(res, 401, 'INVALID_CREDENTIALS', '用户名或密码不正确')
        }
        attempts.delete(ip)
        const old = getSession(req)
        if (old) sessions.delete(old.key)
        for (const [key, session] of sessions) if (session.expires <= now()) sessions.delete(key)
        if (sessions.size >= 1024) sessions.delete(sessions.keys().next().value)
        const token = randomBytes(32).toString('hex')
        const expires = now() + sessionTtl
        sessions.set(tokenHash(token), { expires })
        audit({ event: 'login_succeeded', ip, at: now() })
        return json(
          res,
          200,
          { username: account.username, expiresAt: expires },
          { 'Set-Cookie': cookie(token, Math.floor(sessionTtl / 1000)) },
        )
      }
      if (!['GET', 'HEAD'].includes(req.method))
        return error(res, 405, 'METHOD_NOT_ALLOWED', '方法不支持', { Allow: 'GET, HEAD' })
      if (isPublic) {
        const article = /^\/post\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,159})$/.exec(path)
        const readerPage = ['/', '/notes', '/about'].includes(path) || !!article
        const readerAsset =
          path === '/favicon.svg' ||
          publicAssetsReader.has(path) ||
          /^\/(?:images|fonts)\//.test(path)
        if (!readerPage && !readerAsset) return error(res, 404, 'NOT_FOUND', '页面不存在')
        const status = article && !(await postsHandler?.isPublicPost?.(article[1])) ? 404 : 200
        if (fallback) {
          if (readerPage) req.url = '/reader/index.html'
          return await fallback(req, res, { isPublic: true, status })
        }
        const file = readerPage ? 'reader/index.html' : path.slice(1)
        const target = resolve(root, file)
        if (
          !target.startsWith(resolve(root) + sep) ||
          file.split(/[\\/]/).some((part) => part.startsWith('.'))
        )
          return error(res, 404, 'NOT_FOUND', '页面不存在')
        const info = await stat(target).catch(() => null)
        if (!info?.isFile()) return error(res, 404, 'NOT_FOUND', '文件不存在')
        const type = mime[extname(target)] || 'application/octet-stream'
        if (!type.startsWith('text/html'))
          res.setHeader(
            'Cache-Control',
            path.startsWith('/assets/')
              ? 'public, max-age=31536000, immutable'
              : 'public, max-age=86400',
          )
        res.writeHead(status, { 'Content-Type': type, 'Content-Length': info.size })
        if (req.method === 'HEAD') return res.end()
        const stream = createReadStream(target)
        stream.on('error', () => res.destroy())
        stream.pipe(res)
        return
      }
      const publicFile =
        path === '/login' ||
        path === '/login/' ||
        path === '/login/index.html' ||
        path === '/images/water.jpg' ||
        path.startsWith('/fonts/') ||
        publicAssets.has(path)
      if (
        !publicFile &&
        !getSession(req) &&
        !(development && /^(\/src\/|\/@|\/node_modules\/)/.test(path))
      ) {
        res.writeHead(303, {
          Location: '/login?next=' + encodeURIComponent(url.pathname + url.search),
        })
        return res.end()
      }
      if (fallback) {
        if (path === '/login' || path === '/login/') req.url = '/login/index.html'
        return fallback(req, res)
      }
      let file =
        path === '/login' || path === '/login/'
          ? 'login/index.html'
          : path === '/'
            ? 'index.html'
            : path.slice(1)
      let target = resolve(root, file)
      if (
        !target.startsWith(resolve(root) + sep) ||
        file.split(/[\\/]/).some((x) => x.startsWith('.'))
      )
        return error(res, 404, 'NOT_FOUND', '页面不存在')
      let info = await stat(target).catch(() => null)
      if (!info?.isFile()) {
        if (extname(file)) return error(res, 404, 'NOT_FOUND', '文件不存在')
        target = resolve(root, 'index.html')
        info = await stat(target)
      }
      const type = mime[extname(target)] || 'application/octet-stream'
      if (!type.startsWith('text/html'))
        res.setHeader(
          'Cache-Control',
          path.startsWith('/assets/')
            ? 'private, max-age=31536000, immutable'
            : 'private, max-age=86400',
        )
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size })
      if (req.method === 'HEAD') return res.end()
      const stream = createReadStream(target)
      stream.on('error', () => res.destroy())
      stream.pipe(res)
    } catch (err) {
      if (!res.headersSent)
        error(res, err instanceof URIError ? 400 : 500, 'REQUEST_FAILED', '请求暂时无法完成')
      else res.destroy()
      // Never log request bodies, cookies, or credentials.
      if (!(err instanceof URIError))
        console.error(JSON.stringify({ event: 'request_failed', code: err.code || 'UNKNOWN' }))
    }
  }
}

export async function loginAssets(root) {
  const manifest = JSON.parse(await readFile(resolve(root, '.vite/manifest.json'), 'utf8'))
  const assets = new Set()
  const visit = (key) => {
    const item = manifest[key]
    if (!item || assets.has('/' + item.file)) return
    assets.add('/' + item.file)
    for (const css of item.css || []) assets.add('/' + css)
    for (const imported of item.imports || []) visit(imported)
  }
  visit('login/index.html')
  return assets
}

export async function readerAssets(root) {
  const manifest = JSON.parse(await readFile(resolve(root, '.vite/manifest.json'), 'utf8'))
  const assets = new Set()
  const visit = (key, dynamic = false) => {
    const item = manifest[key]
    if (!item || assets.has('/' + item.file)) return
    assets.add('/' + item.file)
    for (const css of item.css || []) assets.add('/' + css)
    for (const asset of item.assets || []) assets.add('/' + asset)
    for (const imported of item.imports || []) visit(imported)
    if (dynamic) for (const imported of item.dynamicImports || []) visit(imported, true)
  }
  visit('reader/index.html')
  // App shares its static shell, while only the read-only Markdown lazy entry is public.
  visit('src/components/Markdown.tsx', true)
  visit('src/components/MusicPlayer.tsx', true)
  return assets
}
