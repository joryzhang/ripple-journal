import { randomBytes, createHash, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { readFile, mkdir, chmod, writeFile, rename, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { isIP } from 'node:net'

const scrypt = promisify(scryptCallback)
const parameters = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const inviteTtl = 7 * 24 * 60 * 60_000
const sessionTtl = 8 * 60 * 60_000
const maxUsers = 500
const maxInvites = 100
const maxHistory = 1000
const digest = (value) => createHash('sha256').update(value).digest('hex')
const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const idPattern = /^[a-f0-9]{32}$/
const hashPattern = /^[a-f0-9]{64}$/
const invitePattern = /^rpl_[A-Za-z0-9_-]{43}$/
const publicUser = (user) => ({ id: user.id, username: user.username })

export class MemberError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message)
    this.status = status
    this.code = code
    this.headers = headers
    this.expose = true
  }
}
const fail = (status, code, message, headers) => {
  throw new MemberError(status, code, message, headers)
}
const invalidInvite = () => fail(400, 'MEMBER_INVALID_INVITE', '邀请码无效、已使用或已过期')

function username(value) {
  if (typeof value !== 'string' || value.length > 128)
    fail(400, 'MEMBER_INVALID_USERNAME', '用户名需为3至32位中文、英文字母、数字、下划线或短横线')
  const normalized = value.normalize('NFKC').toLowerCase()
  const length = Array.from(normalized).length
  if (length < 3 || length > 32 || !/^[a-z0-9_\-\p{Script=Han}]+$/u.test(normalized))
    fail(400, 'MEMBER_INVALID_USERNAME', '用户名需为3至32位中文、英文字母、数字、下划线或短横线')
  return normalized
}

function password(value) {
  if (typeof value !== 'string' || value.length > 256)
    fail(400, 'MEMBER_INVALID_PASSWORD', '密码需为12至128个字符')
  const length = Array.from(value).length
  if (length < 12 || length > 128) fail(400, 'MEMBER_INVALID_PASSWORD', '密码需为12至128个字符')
  return value
}

async function passwordRecord(value) {
  const salt = randomBytes(32).toString('hex')
  const hash = (await scrypt(value, salt, 64, parameters)).toString('hex')
  return { salt, hash }
}

function validateState(value) {
  if (
    !object(value) ||
    value.version !== 1 ||
    !Array.isArray(value.users) ||
    !Array.isArray(value.invites) ||
    value.users.length > maxUsers ||
    value.invites.length > maxHistory
  )
    throw new Error('Invalid member store')
  const ids = new Set(),
    names = new Set(),
    inviteIds = new Set(),
    hashes = new Set()
  const users = value.users.map((entry) => {
    if (
      !object(entry) ||
      !idPattern.test(entry.id || '') ||
      ids.has(entry.id) ||
      username(entry.username) !== entry.username ||
      names.has(entry.username) ||
      !hashPattern.test(entry.salt || '') ||
      !/^[a-f0-9]{128}$/.test(entry.hash || '') ||
      !Number.isSafeInteger(entry.createdAt)
    )
      throw new Error('Invalid member store')
    ids.add(entry.id)
    names.add(entry.username)
    return {
      id: entry.id,
      username: entry.username,
      salt: entry.salt,
      hash: entry.hash,
      createdAt: entry.createdAt,
    }
  })
  const invites = value.invites.map((entry) => {
    if (
      !object(entry) ||
      !idPattern.test(entry.id || '') ||
      inviteIds.has(entry.id) ||
      !hashPattern.test(entry.hash || '') ||
      hashes.has(entry.hash) ||
      !Number.isSafeInteger(entry.createdAt) ||
      !Number.isSafeInteger(entry.expiresAt) ||
      entry.expiresAt - entry.createdAt !== inviteTtl ||
      ![entry.usedAt, entry.revokedAt].every((time) => time === null || Number.isSafeInteger(time))
    )
      throw new Error('Invalid member store')
    inviteIds.add(entry.id)
    hashes.add(entry.hash)
    return {
      id: entry.id,
      hash: entry.hash,
      createdAt: entry.createdAt,
      expiresAt: entry.expiresAt,
      usedAt: entry.usedAt,
      revokedAt: entry.revokedAt,
    }
  })
  return { version: 1, users, invites }
}

// This file has one owning process. Invite consumption and user creation commit together.
export async function createMemberStore({ file = '.local/members.json', now = Date.now } = {}) {
  const target = resolve(file)
  let state
  let queue = Promise.resolve()
  const persist = async (next) => {
    const bytes = JSON.stringify(next)
    if (Buffer.byteLength(bytes) > 2 * 1024 * 1024)
      fail(503, 'MEMBER_STORAGE_FULL', '会员存储空间已满，请联系站长')
    const temporary = target + '.' + randomBytes(12).toString('hex') + '.tmp'
    try {
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      await chmod(dirname(target), 0o700)
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
      await rename(temporary, target)
    } catch (error) {
      if (error instanceof MemberError) throw error
      fail(503, 'MEMBER_STORAGE_FAILED', '会员状态暂时无法保存，请稍后重试')
    } finally {
      await unlink(temporary).catch(() => {})
    }
  }
  try {
    const bytes = await readFile(target)
    if (bytes.length > 2 * 1024 * 1024) throw new Error('Invalid member store')
    state = validateState(JSON.parse(bytes.toString('utf8')))
    await chmod(dirname(target), 0o700)
    await chmod(target, 0o600)
  } catch (error) {
    if (error.code !== 'ENOENT') fail(503, 'MEMBER_STORAGE_FAILED', '会员状态无法读取，请联系站长')
    state = { version: 1, users: [], invites: [] }
    await persist(state)
  }
  const dummy = await passwordRecord(randomBytes(32).toString('hex'))
  const mutate = (change) => {
    const result = queue.then(async () => {
      const next = structuredClone(state)
      const result = change(next)
      await persist(next)
      state = next
      return result
    })
    queue = result.catch(() => {})
    return result
  }
  const findInvite = (current, code) => {
    if (typeof code !== 'string' || !invitePattern.test(code)) return null
    const key = digest(code)
    return (
      current.invites.find(
        (entry) =>
          entry.hash === key &&
          entry.usedAt === null &&
          entry.revokedAt === null &&
          entry.expiresAt > now(),
      ) || null
    )
  }
  const inviteView = (entry) => ({
    id: entry.id,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    used: entry.usedAt !== null,
    revoked: entry.revokedAt !== null,
    expired: entry.expiresAt <= now(),
  })
  return {
    async register({ username: name, password: secret, invite } = {}) {
      const normalized = username(name),
        validPassword = password(secret)
      // Reject invalid invitations before allocating a password hash; recheck at commit.
      if (!findInvite(state, invite)) invalidInvite()
      if (state.users.length >= maxUsers)
        fail(503, 'MEMBER_LIMIT_REACHED', '会员名额已满，请联系站长')
      if (state.users.some((entry) => entry.username === normalized))
        fail(409, 'MEMBER_USERNAME_TAKEN', '此用户名已被使用')
      const record = await passwordRecord(validPassword)
      return mutate((next) => {
        const invitation = findInvite(next, invite)
        if (!invitation) invalidInvite()
        if (next.users.length >= maxUsers)
          fail(503, 'MEMBER_LIMIT_REACHED', '会员名额已满，请联系站长')
        if (next.users.some((entry) => entry.username === normalized))
          fail(409, 'MEMBER_USERNAME_TAKEN', '此用户名已被使用')
        const user = {
          id: randomBytes(16).toString('hex'),
          username: normalized,
          ...record,
          createdAt: Math.trunc(now()),
        }
        invitation.usedAt = Math.trunc(now())
        next.users.push(user)
        return publicUser(user)
      })
    },
    async authenticate({ username: name, password: secret } = {}) {
      const normalized = username(name),
        validPassword = password(secret)
      const user = state.users.find((entry) => entry.username === normalized)
      const record = user || dummy
      const actual = await scrypt(validPassword, record.salt, 64, parameters)
      const valid = timingSafeEqual(actual, Buffer.from(record.hash, 'hex'))
      if (!valid || !user) fail(401, 'MEMBER_INVALID_CREDENTIALS', '用户名或密码不正确')
      return publicUser(user)
    },
    createInvite() {
      const invite = 'rpl_' + randomBytes(32).toString('base64url')
      return mutate((next) => {
        const time = Math.trunc(now())
        if (
          next.invites.filter(
            (entry) => entry.usedAt === null && entry.revokedAt === null && entry.expiresAt > time,
          ).length >= maxInvites
        )
          fail(429, 'MEMBER_INVITE_LIMIT_REACHED', '未使用的邀请码已达上限，请先撤销部分邀请码')
        // Keep a bounded recent history; active invitations are never discarded.
        const active = next.invites.filter(
          (entry) => entry.usedAt === null && entry.revokedAt === null && entry.expiresAt > time,
        )
        const history = next.invites.filter((entry) => !active.includes(entry))
        next.invites = [...history.slice(-(maxHistory - active.length - 1)), ...active]
        const entry = {
          id: randomBytes(16).toString('hex'),
          hash: digest(invite),
          createdAt: time,
          expiresAt: time + inviteTtl,
          usedAt: null,
          revokedAt: null,
        }
        next.invites.push(entry)
        return { id: entry.id, invite, createdAt: entry.createdAt, expiresAt: entry.expiresAt }
      })
    },
    async listInvites() {
      await queue
      return state.invites.map(inviteView).reverse()
    },
    revokeInvite(id) {
      if (typeof id !== 'string' || !idPattern.test(id))
        fail(400, 'MEMBER_INVALID_INVITE_ID', '邀请码编号无效')
      return mutate((next) => {
        const entry = next.invites.find((value) => value.id === id)
        if (!entry) fail(404, 'MEMBER_INVITE_NOT_FOUND', '邀请码不存在')
        if (entry.revokedAt === null) entry.revokedAt = Math.trunc(now())
        return inviteView(entry)
      })
    },
  }
}

const readBody = (req) =>
  new Promise((resolveBody, reject) => {
    let size = 0
    const chunks = []
    const finish = (error, value) => {
      clearTimeout(timer)
      req.off('data', data)
      req.off('end', end)
      req.off('aborted', aborted)
      req.off('error', aborted)
      if (error) {
        req.resume()
        reject(error)
      } else resolveBody(value)
    }
    const data = (chunk) => {
      size += chunk.length
      if (size > 2048)
        return finish(
          new MemberError(413, 'MEMBER_INVALID_BODY', '请求内容过长', { Connection: 'close' }),
        )
      chunks.push(chunk)
    }
    const end = () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!object(value)) throw new Error('Invalid body')
        finish(null, value)
      } catch {
        finish(new MemberError(400, 'MEMBER_INVALID_BODY', '请求格式不正确'))
      }
    }
    const aborted = () => finish(new MemberError(400, 'MEMBER_INVALID_BODY', '请求未完成'))
    const timer = setTimeout(
      () =>
        finish(
          new MemberError(408, 'MEMBER_BODY_TIMEOUT', '请求超时，请重试', { Connection: 'close' }),
        ),
      10_000,
    )
    timer.unref?.()
    req.on('data', data)
    req.on('end', end)
    req.on('aborted', aborted)
    req.on('error', aborted)
  })

export function createMemberAuth({
  store,
  origin,
  trustProxy = false,
  now = Date.now,
  secureCookies = true,
  onLogout = () => {},
} = {}) {
  const configured = new URL(origin)
  if (
    configured.origin !== origin ||
    !['http:', 'https:'].includes(configured.protocol) ||
    (secureCookies && configured.protocol !== 'https:') ||
    !store
  )
    throw new Error('Invalid member authentication configuration')
  const sessions = new Map(),
    attempts = new Map()
  const cookieName = secureCookies ? '__Host-ripple-member' : 'ripple_member'
  let hashing = 0,
    bodies = 0,
    disposed = false
  const cookie = (token, age) =>
    `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secureCookies ? '; Secure' : ''}`
  const notify = (id) => {
    try {
      Promise.resolve(onLogout(id)).catch(() => {})
    } catch {
      /* Cleanup cannot invalidate a response. */
    }
  }
  const remove = (id) => {
    if (sessions.delete(id)) notify(id)
  }
  const cleanup = () => {
    const time = now()
    for (const [id, session] of sessions) if (session.expiresAt <= time) remove(id)
    for (const [key, attempt] of attempts) if (attempt.expiresAt <= time) attempts.delete(key)
  }
  const expiryTimer = setInterval(cleanup, 60_000)
  expiryTimer.unref?.()
  const getSession = (req) => {
    if (disposed) return null
    const cookies =
      typeof req.headers.cookie === 'string' && req.headers.cookie.length <= 8192
        ? req.headers.cookie
            .split(';')
            .map((value) => value.trim())
            .filter((value) => value.startsWith(cookieName + '='))
        : []
    if (cookies.length !== 1) return null
    const token = cookies[0].slice(cookieName.length + 1)
    if (!hashPattern.test(token)) return null
    const key = digest(token),
      session = sessions.get(key)
    if (!session) return null
    if (session.expiresAt <= now()) {
      remove(key)
      return null
    }
    return { id: key, ...session }
  }
  const json = (res, status, value, headers = {}) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    })
    res.end(value === undefined ? undefined : JSON.stringify(value))
  }
  const limited = () =>
    fail(429, 'MEMBER_RATE_LIMITED', '请求过于频繁，请稍后重试', { 'Retry-After': '60' })
  const reserveAttempt = (kind, ip) => {
    cleanup()
    const key = kind + ':' + digest(ip)
    const max = kind === 'register' ? 5 : 10
    const ttl = kind === 'register' ? 10 * 60_000 : 15 * 60_000
    let entry = attempts.get(key)
    if (!entry) {
      if (attempts.size >= 2000) limited()
      entry = { count: 0, expiresAt: now() + ttl }
      attempts.set(key, entry)
    }
    if (entry.count >= max)
      fail(429, 'MEMBER_RATE_LIMITED', '请求过于频繁，请稍后重试', {
        'Retry-After': String(Math.max(1, Math.ceil((entry.expiresAt - now()) / 1000))),
      })
    entry.count++
  }
  const sessionFor = (user, previous) => {
    cleanup()
    const own = [...sessions].filter(([, session]) => session.userId === user.id)
    if (previous) remove(previous.id)
    for (const [id] of own.slice(0, Math.max(0, own.length - 4))) remove(id)
    if (sessions.size >= 2000) limited()
    const token = randomBytes(32).toString('hex'),
      key = digest(token)
    const session = { userId: user.id, username: user.username, expiresAt: now() + sessionTtl }
    sessions.set(key, session)
    return { token, result: { id: user.id, username: user.username, expiresAt: session.expiresAt } }
  }
  return {
    getSession,
    async handle(req, res, { path, url, ip } = {}) {
      path ||= url?.pathname || new URL(req.url, origin).pathname
      if (!path.startsWith('/api/member/')) return false
      try {
        if (disposed) fail(503, 'MEMBER_UNAVAILABLE', '会员服务暂时不可用')
        if (
          ![
            '/api/member/session',
            '/api/member/login',
            '/api/member/register',
            '/api/member/logout',
          ].includes(path)
        )
          fail(404, 'NOT_FOUND', '接口不存在')
        const expectedMethod = path.endsWith('/session') ? 'GET' : 'POST'
        if (req.method !== expectedMethod)
          fail(405, 'METHOD_NOT_ALLOWED', '请求方式不支持', { Allow: expectedMethod })
        if (req.method === 'POST' && req.headers.origin !== origin)
          fail(403, 'ORIGIN_DENIED', '请求来源不匹配，请刷新后重试')
        const previous = getSession(req)
        if (path.endsWith('/session')) {
          if (!previous) fail(401, 'MEMBER_LOGIN_REQUIRED', '请先登录网站会员')
          json(res, 200, {
            id: previous.userId,
            username: previous.username,
            expiresAt: previous.expiresAt,
          })
          return true
        }
        if (path.endsWith('/logout')) {
          if (previous) remove(previous.id)
          json(res, 204, undefined, { 'Set-Cookie': cookie('', 0) })
          return true
        }
        const forwarded =
          trustProxy && typeof req.headers['x-forwarded-for'] === 'string'
            ? req.headers['x-forwarded-for'].split(',').at(-1).trim()
            : ''
        const address = isIP(ip || '')
          ? ip
          : isIP(forwarded)
            ? forwarded
            : req.socket?.remoteAddress || 'unknown'
        const kind = path.endsWith('/register') ? 'register' : 'login'
        reserveAttempt(kind, address)
        if (bodies >= 32 || hashing >= 2 || sessions.size >= 2000) limited()
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
          fail(415, 'MEMBER_INVALID_BODY', '请使用JSON格式提交')
        const length = Number(req.headers['content-length'])
        if (Number.isFinite(length) && length > 2048)
          fail(413, 'MEMBER_INVALID_BODY', '请求内容过长', { Connection: 'close' })
        bodies++
        let body
        try {
          body = await readBody(req)
        } finally {
          bodies--
        }
        // Slow bodies cannot all cross an earlier admission check and start hashing together.
        if (disposed) fail(503, 'MEMBER_UNAVAILABLE', '会员服务暂时不可用')
        if (hashing >= 2 || sessions.size >= 2000) limited()
        hashing++
        let user
        try {
          user = await store[kind === 'register' ? 'register' : 'authenticate'](body)
        } finally {
          hashing--
        }
        if (disposed) fail(503, 'MEMBER_UNAVAILABLE', '会员服务暂时不可用')
        const signed = sessionFor(user, previous)
        json(res, 200, signed.result, { 'Set-Cookie': cookie(signed.token, sessionTtl / 1000) })
      } catch (error) {
        const safe =
          error instanceof MemberError
            ? error
            : new MemberError(503, 'MEMBER_UNAVAILABLE', '会员服务暂时不可用，请稍后重试')
        if (!res.headersSent && !res.destroyed)
          json(
            res,
            safe.status,
            { error: { code: safe.code, message: safe.message } },
            safe.headers,
          )
      }
      return true
    },
    dispose() {
      disposed = true
      clearInterval(expiryTimer)
      for (const id of [...sessions.keys()]) remove(id)
      attempts.clear()
    },
  }
}
