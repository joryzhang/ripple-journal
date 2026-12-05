import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtemp, writeFile, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createMemberStore, createMemberAuth, MemberError } from './members.mjs'
import { createApp, createPasswordRecord } from './app.mjs'

const secret = 'a-test-password-only'
async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ripple-member-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'members.json')
  const store = await createMemberStore({ file, ...options })
  return { root, file, store }
}
async function httpFixture(
  t,
  {
    store,
    now = Date.now,
    onLogout,
    secureCookies = false,
    app,
    trustProxy = false,
    suppliedIp = '127.0.0.1',
  } = {},
) {
  const origin = secureCookies ? 'https://reader.example' : 'http://reader.example'
  const auth = createMemberAuth({ store, now, onLogout, secureCookies, origin, trustProxy })
  const server = createServer(async (req, res) => {
    if (await auth.handle(req, res, { path: new URL(req.url, origin).pathname, ip: suppliedIp }))
      return
    if (app) return app(req, res)
    res.writeHead(404)
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    auth.dispose()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = (path, { headers, ...options } = {}) =>
    fetch(base + path, {
      redirect: 'manual',
      ...options,
      headers: { Host: 'reader.example', ...headers },
    })
  const post = (path, body = {}, headers = {}) =>
    request('/api/member/' + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  return { auth, server, request, post, base, origin }
}

test('one invitation commits exactly one member under competing registrations; credentials stay private', async (t) => {
  const { store, file, root } = await fixture(t)
  const invitation = await store.createInvite()
  const attempts = await Promise.allSettled([
    store.register({ username: 'Ａlice', password: secret, invite: invitation.invite }),
    store.register({ username: 'Bob', password: secret, invite: invitation.invite }),
  ])
  assert.equal(attempts.filter((entry) => entry.status === 'fulfilled').length, 1)
  const rejected = attempts.find((entry) => entry.status === 'rejected')
  assert.equal(rejected.reason.code, 'MEMBER_INVALID_INVITE')
  const member = attempts.find((entry) => entry.status === 'fulfilled').value
  assert.match(member.id, /^[a-f0-9]{32}$/)
  assert.ok(['alice', 'bob'].includes(member.username))
  assert.deepEqual(Object.keys(member).sort(), ['id', 'username'])
  const text = await readFile(file, 'utf8')
  assert.equal(JSON.parse(text).users.length, 1)
  assert.equal(JSON.parse(text).invites[0].usedAt !== null, true)
  assert.equal(text.includes(secret), false)
  assert.equal(text.includes(invitation.invite), false)
  const listed = await store.listInvites()
  assert.equal(listed[0].used, true)
  assert.doesNotMatch(JSON.stringify(listed), /hash|salt|password|rpl_/)
  const reopened = await createMemberStore({ file })
  assert.deepEqual(
    await reopened.authenticate({ username: member.username.toUpperCase(), password: secret }),
    member,
  )
  for (const username of [member.username, 'unknown'])
    await assert.rejects(reopened.authenticate({ username, password: 'a-different-password' }), {
      code: 'MEMBER_INVALID_CREDENTIALS',
      status: 401,
    })
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.equal((await stat(root)).mode & 0o777, 0o700)
  }
})

test('expired/revoked invitations and invalid member data do not consume another valid invitation', async (t) => {
  let time = Date.now()
  const { store } = await fixture(t, { now: () => time })
  const expired = await store.createInvite()
  time += 7 * 24 * 60 * 60_000
  await assert.rejects(
    store.register({ username: 'alice', password: secret, invite: expired.invite }),
    { code: 'MEMBER_INVALID_INVITE' },
  )
  const revoked = await store.createInvite()
  await store.revokeInvite(revoked.id)
  await assert.rejects(
    store.register({ username: 'alice', password: secret, invite: revoked.invite }),
    { code: 'MEMBER_INVALID_INVITE' },
  )
  const valid = await store.createInvite()
  for (const name of ['ab', 'has space', '<script>', 'a'.repeat(33)])
    await assert.rejects(
      store.register({ username: name, password: secret, invite: valid.invite }),
      { code: 'MEMBER_INVALID_USERNAME' },
    )
  await assert.rejects(
    store.register({ username: 'alice', password: 'short', invite: valid.invite }),
    { code: 'MEMBER_INVALID_PASSWORD' },
  )
  const member = await store.register({
    username: '会员_三',
    password: secret,
    invite: valid.invite,
  })
  assert.equal(member.username, '会员_三')
  assert.equal((await store.listInvites()).find((entry) => entry.id === valid.id).used, true)
  const another = await store.createInvite()
  await assert.rejects(
    store.register({ username: '会员_三', password: secret, invite: another.invite }),
    { code: 'MEMBER_USERNAME_TAKEN' },
  )
  assert.equal((await store.listInvites()).find((entry) => entry.id === another.id).used, false)
})

test('active invitation cap is hard, revocation frees capacity, and corrupt storage is never replaced', async (t) => {
  const { store, file } = await fixture(t)
  const invitations = []
  for (let index = 0; index < 100; index++) invitations.push(await store.createInvite())
  await assert.rejects(store.createInvite(), { code: 'MEMBER_INVITE_LIMIT_REACHED' })
  await store.revokeInvite(invitations[0].id)
  await store.createInvite()
  assert.equal(
    (await store.listInvites()).filter((entry) => !entry.used && !entry.revoked && !entry.expired)
      .length,
    100,
  )
  await writeFile(file, '{corrupt')
  await assert.rejects(createMemberStore({ file }), { code: 'MEMBER_STORAGE_FAILED' })
  assert.equal(await readFile(file, 'utf8'), '{corrupt')
})

test('a full 500-member store rejects registration without consuming its invitation', async (t) => {
  const { store, file } = await fixture(t)
  const invitation = await store.createInvite()
  const state = JSON.parse(await readFile(file, 'utf8'))
  const record = await createPasswordRecord('fixture', secret)
  state.users = Array.from({ length: 500 }, (_, index) => ({
    id: (index + 1).toString(16).padStart(32, '0'),
    username: 'user-' + index,
    salt: record.salt,
    hash: record.hash,
    createdAt: Date.now(),
  }))
  await writeFile(file, JSON.stringify(state))
  const full = await createMemberStore({ file })
  await assert.rejects(
    full.register({ username: 'overflow', password: secret, invite: invitation.invite }),
    {
      status: 503,
      code: 'MEMBER_LIMIT_REACHED',
    },
  )
  assert.equal((await full.listInvites())[0].used, false)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).users.length, 500)
})

test('a member has at most five browser sessions and eviction cleans only that session', async (t) => {
  const cleaned = []
  const store = { authenticate: async () => ({ id: 'b'.repeat(32), username: 'member' }) }
  const { post, request } = await httpFixture(t, { store, onLogout: (id) => cleaned.push(id) })
  const cookies = []
  for (let index = 0; index < 6; index++) {
    const response = await post('login', { username: 'member', password: secret })
    assert.equal(response.status, 200)
    cookies.push(response.headers.get('set-cookie').split(';')[0])
  }
  assert.equal(cleaned.length, 1)
  assert.equal(
    (await request('/api/member/session', { headers: { Cookie: cookies[0] } })).status,
    401,
  )
  for (const Cookie of cookies.slice(1))
    assert.equal((await request('/api/member/session', { headers: { Cookie } })).status, 200)
})

test('member HTTP authentication enforces origins, body limits, secure cookies, rotation, expiry and local logout', async (t) => {
  let time = Date.now()
  const { store } = await fixture(t, { now: () => time })
  const cleaned = []
  const { request, post, auth } = await httpFixture(t, {
    store,
    now: () => time,
    secureCookies: true,
    onLogout: (id) => cleaned.push(id),
  })
  assert.equal((await request('/api/member/session')).status, 401)
  const invitation = await store.createInvite()
  const body = { username: 'Alice', password: secret, invite: invitation.invite }
  assert.equal((await post('register', body, { Origin: 'https://evil.example' })).status, 403)
  assert.equal((await post('register', body, { Origin: '' })).status, 403)
  assert.equal((await post('register', { ...body, padding: 'x'.repeat(2048) })).status, 413)
  const registered = await post('register', body)
  assert.equal(registered.status, 200)
  const header = registered.headers.get('set-cookie')
  assert.match(header, /^__Host-ripple-member=[a-f0-9]{64}; Path=\//)
  assert.match(header, /HttpOnly; SameSite=Strict; Max-Age=28800; Secure/)
  assert.doesNotMatch(header, /Domain=/)
  const result = await registered.json()
  assert.deepEqual(Object.keys(result).sort(), ['expiresAt', 'id', 'username'])
  const firstCookie = header.split(';')[0]
  const first = auth.getSession({ headers: { cookie: firstCookie } })
  assert.equal(first.userId, result.id)
  assert.notEqual(first.id, firstCookie.split('=')[1])
  assert.equal(
    (await request('/api/member/session', { headers: { Cookie: firstCookie } })).status,
    200,
  )
  const second = await post(
    'login',
    { username: 'ALICE', password: secret },
    { Cookie: firstCookie },
  )
  assert.equal(second.status, 200)
  const secondCookie = second.headers.get('set-cookie').split(';')[0]
  assert.equal(
    (await request('/api/member/session', { headers: { Cookie: firstCookie } })).status,
    401,
  )
  assert.deepEqual(cleaned, [first.id])
  const third = await post('login', { username: 'alice', password: secret })
  const thirdCookie = third.headers.get('set-cookie').split(';')[0]
  assert.equal((await post('logout', {}, { Cookie: secondCookie })).status, 204)
  assert.equal(
    (await request('/api/member/session', { headers: { Cookie: thirdCookie } })).status,
    200,
  )
  assert.equal(
    (await request('/api/member/session', { headers: { Cookie: secondCookie } })).status,
    401,
  )
  const thirdSession = auth.getSession({ headers: { cookie: thirdCookie } })
  time += 8 * 60 * 60_000
  assert.equal(
    (await request('/api/member/session', { headers: { Cookie: thirdCookie } })).status,
    401,
  )
  assert.ok(cleaned.includes(thirdSession.id))
  assert.equal((await request('/api/member/login')).status, 405)
  assert.equal((await request('/api/member/unknown')).status, 404)
})

test('IP attempt windows remain bounded and return Retry-After without deliberate delays', async (t) => {
  let time = Date.now()
  let calls = 0
  const store = {
    authenticate: async () => {
      calls++
      throw new MemberError(401, 'MEMBER_INVALID_CREDENTIALS', '用户名或密码不正确')
    },
  }
  const { post } = await httpFixture(t, { store, now: () => time })
  for (let i = 0; i < 10; i++)
    assert.equal((await post('login', { username: 'unknown', password: secret })).status, 401)
  const limited = await post('login', { username: 'unknown', password: secret })
  assert.equal(limited.status, 429)
  assert.equal(Number(limited.headers.get('retry-after')), 900)
  assert.equal(calls, 10)
  time += 15 * 60_000
  assert.equal((await post('login', { username: 'unknown', password: secret })).status, 401)
  assert.equal(calls, 11)
})

test('trusted proxy rate limits use the appended address rather than attacker supplied leftmost values', async (t) => {
  let calls = 0
  const store = {
    authenticate: async () => {
      calls++
      throw new MemberError(401, 'MEMBER_INVALID_CREDENTIALS', '用户名或密码不正确')
    },
  }
  const { post } = await httpFixture(t, { store, trustProxy: true, suppliedIp: null })
  for (let index = 0; index < 10; index++) {
    const response = await post(
      'login',
      { username: 'unknown', password: secret },
      {
        'X-Forwarded-For': `198.51.100.${index + 1}, 203.0.113.10`,
      },
    )
    assert.equal(response.status, 401)
  }
  assert.equal(
    (
      await post(
        'login',
        { username: 'unknown', password: secret },
        {
          'X-Forwarded-For': '198.51.100.200, 203.0.113.10',
        },
      )
    ).status,
    429,
  )
  assert.equal(calls, 10)
})

test('slow request bodies cannot exceed two concurrent password operations', async (t) => {
  let active = 0,
    maximum = 0,
    entered = 0,
    rejected = 0
  let release, twoEntered, fourRejected
  const blocked = new Promise((resolve) => {
    release = resolve
  })
  const entries = new Promise((resolve) => {
    twoEntered = resolve
  })
  const rejections = new Promise((resolve) => {
    fourRejected = resolve
  })
  const store = {
    authenticate: async () => {
      active++
      maximum = Math.max(maximum, active)
      if (++entered === 2) twoEntered()
      try {
        await blocked
        return { id: 'a'.repeat(32), username: 'alice' }
      } finally {
        active--
      }
    },
  }
  const { server, base, origin } = await httpFixture(t, { store })
  let arrivals = 0,
    allArrived
  const arrived = new Promise((resolve) => {
    allArrived = resolve
  })
  const track = () => {
    if (++arrivals === 6) allArrived()
  }
  server.on('request', track)
  const pending = []
  const responses = Array.from(
    { length: 6 },
    () =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          base + '/api/member/login',
          {
            method: 'POST',
            headers: {
              Origin: origin,
              'Content-Type': 'application/json',
              'Transfer-Encoding': 'chunked',
            },
          },
          (res) => {
            res.resume()
            res.on('end', () => {
              if (res.statusCode === 429 && ++rejected === 4) fourRejected()
              resolve(res.statusCode)
            })
          },
        )
        req.on('error', reject)
        req.write('{"username":"alice",')
        pending.push(req)
      }),
  )
  await arrived
  for (const req of pending) req.end('"password":"a-test-password-only"}')
  await Promise.all([entries, rejections])
  assert.equal(maximum, 2)
  release()
  const statuses = await Promise.all(responses)
  server.off('request', track)
  assert.equal(statuses.filter((value) => value === 200).length, 2)
  assert.equal(statuses.filter((value) => value === 429).length, 4)
})

test('member cookies never grant administrator sessions or public article write access', async (t) => {
  const { store, root } = await fixture(t)
  await writeFile(join(root, 'index.html'), 'ADMIN')
  const account = await createPasswordRecord('administrator-test', secret)
  const app = createApp({
    root,
    account,
    origin: 'http://admin.example',
    publicOrigin: 'http://reader.example',
    secureCookies: false,
    audit: () => {},
  })
  const { post, base } = await httpFixture(t, { store, app })
  const invitation = await store.createInvite()
  const registered = await post('register', {
    username: 'reader',
    password: secret,
    invite: invitation.invite,
  })
  const cookie = registered.headers.get('set-cookie').split(';')[0]
  const status = (path, host, method = 'GET') =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        base + path,
        { method, headers: { Host: host, Cookie: cookie, Origin: 'http://' + host } },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode))
        },
      )
      req.on('error', reject)
      req.end()
    })
  assert.equal(await status('/api/posts', 'reader.example', 'POST'), 404)
  assert.equal(await status('/write', 'reader.example'), 404)
  assert.equal(await status('/api/auth/session', 'admin.example'), 401)
  assert.equal(await status('/api/posts', 'admin.example', 'POST'), 401)
  assert.equal(await status('/write', 'admin.example'), 303)
})
