import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, createPasswordRecord } from './app.mjs'

test('server enforces login, session expiry, origin, revocation and attempt limits', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ripple-auth-test-'))
  await mkdir(join(root, 'login'), { recursive: true })
  await writeFile(join(root, 'index.html'), 'PRIVATE JOURNAL')
  await writeFile(join(root, 'login/index.html'), 'LOGIN PAGE')
  const account = await createPasswordRecord('test-user', 'test-password-only')
  let now = Date.now()
  const app = createApp({
    root,
    account,
    origin: 'http://localhost',
    secureCookies: false,
    now: () => now,
    sessionTtl: 60_000,
    audit: () => {},
  })
  const server = createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(root, { recursive: true })
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = (path, options) => fetch(base + path, { redirect: 'manual', ...options })
  const login = (password = 'test-password-only', origin = 'http://localhost', cookie = '') =>
    request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
      body: JSON.stringify({ username: 'test-user', password }),
    })
  const blocked = await request('/write?draft=1')
  assert.equal(blocked.status, 303)
  assert.equal(blocked.headers.get('location'), '/login?next=%2Fwrite%3Fdraft%3D1')
  assert.equal((await request('/assets/private.js')).status, 303)
  assert.equal(await blocked.text(), '')
  assert.equal((await request('/login')).status, 200)
  assert.equal((await request('/api/auth/session')).status, 401)
  assert.equal(
    (await request('/api/auth/session', { headers: { Cookie: 'ripple_session=forged' } })).status,
    401,
  )
  assert.equal((await login('wrong')).status, 401)
  assert.equal((await login('test-password-only', 'https://attacker.example')).status, 403)
  assert.equal((await login('x'.repeat(3000))).status, 413)
  const signedIn = await login()
  assert.equal(signedIn.status, 200)
  const setCookie = signedIn.headers.get('set-cookie')
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Strict/)
  assert.doesNotMatch(JSON.stringify(await signedIn.json()), /token|password|hash/i)
  let cookie = setCookie.split(';')[0]
  assert.equal(
    await (await request('/write', { headers: { Cookie: cookie } })).text(),
    'PRIVATE JOURNAL',
  )
  assert.equal((await request('/api/auth/session', { headers: { Cookie: cookie } })).status, 200)
  const rotated = await login('test-password-only', 'http://localhost', cookie)
  assert.equal((await request('/api/auth/session', { headers: { Cookie: cookie } })).status, 401)
  cookie = rotated.headers.get('set-cookie').split(';')[0]
  assert.equal(
    (
      await request('/api/auth/logout', {
        method: 'POST',
        headers: { Cookie: cookie, Origin: 'https://attacker.example' },
      })
    ).status,
    403,
  )
  assert.equal(
    (
      await request('/api/auth/logout', {
        method: 'POST',
        headers: { Cookie: cookie, Origin: 'http://localhost' },
      })
    ).status,
    204,
  )
  assert.equal((await request('/api/auth/session', { headers: { Cookie: cookie } })).status, 401)
  cookie = (await login()).headers.get('set-cookie').split(';')[0]
  now += 60_001
  assert.equal((await request('/api/auth/session', { headers: { Cookie: cookie } })).status, 401)
  for (let i = 0; i < 10; i++) await login('wrong')
  const limited = await login('wrong')
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
  now += 15 * 60_000
  assert.equal((await login()).status, 200)
  // All eight bodies stay open until every request has crossed the first check.
  let arrivals = 0,
    releaseBarrier
  const barrier = new Promise((resolve) => {
    releaseBarrier = resolve
  })
  const track = (req) => {
    if (req.url === '/api/auth/login' && ++arrivals === 8) releaseBarrier()
  }
  server.on('request', track)
  const pending = []
  const results = Array.from(
    { length: 8 },
    () =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          base + '/api/auth/login',
          {
            method: 'POST',
            headers: {
              Origin: 'http://localhost',
              'Content-Type': 'application/json',
              'Transfer-Encoding': 'chunked',
            },
          },
          (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode))
          },
        )
        req.on('error', reject)
        req.write('{"username":"test-user",')
        pending.push(req)
      }),
  )
  await barrier
  for (const req of pending) req.end('"password":"test-password-only"}')
  const statuses = await Promise.all(results)
  server.removeListener('request', track)
  assert.equal(statuses.filter((x) => x === 200).length, 4)
  assert.equal(statuses.filter((x) => x === 429).length, 4)
})

test('production login issues host-only secure cookies and blocks hidden files and traversal', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ripple-production-test-'))
  await writeFile(join(root, 'index.html'), 'PRIVATE CONTENT')
  const account = await createPasswordRecord('test-user', 'test-password-only')
  const server = createServer(
    createApp({ root, account, origin: 'https://journal.example', audit: () => {} }),
  )
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(root, { recursive: true })
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const result = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { Origin: 'https://journal.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'test-user', password: 'test-password-only' }),
  })
  const header = result.headers.get('set-cookie')
  assert.match(header, /^__Host-ripple=[a-f0-9]{64}; Path=\//)
  assert.match(header, /; Secure$/)
  assert.match(header, /Max-Age=28800/)
  assert.doesNotMatch(header, /Domain=/i)
  const cookie = header.split(';')[0]
  const request = (path) => fetch(base + path, { redirect: 'manual', headers: { Cookie: cookie } })
  assert.equal((await request('/.vite/manifest.json')).status, 404)
  assert.equal((await request('/fonts/..%2findex.html')).status, 404)
  assert.equal((await request('/fonts/..%5cindex.html')).status, 404)
  const home = await request('/')
  assert.equal(home.status, 200)
  assert.equal(home.headers.get('cache-control'), 'no-store')
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/)
})

test('domain and explicit IP alias can authenticate while other origins stay blocked', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ripple-origin-test-'))
  await writeFile(join(root, 'index.html'), 'PRIVATE CONTENT')
  const account = await createPasswordRecord('test-user', 'test-password-only')
  const primary = 'https://wave.journal.test'
  const alias = 'https://192.0.2.10'
  for (const invalid of ['https://trusted.example/path', '*', 'http://insecure.example']) {
    assert.throws(
      () => createApp({ root, account, origin: primary, additionalOrigins: [invalid] }),
      /Invalid origin configuration/,
    )
  }
  const server = createServer(
    createApp({ root, account, origin: primary, additionalOrigins: [alias], audit: () => {} }),
  )
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(root, { recursive: true })
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const login = (origin) =>
    fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
      body: JSON.stringify({ username: 'test-user', password: 'test-password-only' }),
    })
  for (const origin of [primary, alias]) {
    const result = await login(origin)
    assert.equal(result.status, 200)
    const header = result.headers.get('set-cookie')
    assert.match(header, /^__Host-ripple=[a-f0-9]{64}; Path=\//)
    assert.doesNotMatch(header, /Domain=/i)
    const cookie = header.split(';')[0]
    const logout = await fetch(base + '/api/auth/logout', {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie },
    })
    assert.equal(logout.status, 204)
    assert.equal(
      (await fetch(base + '/api/auth/session', { headers: { Cookie: cookie } })).status,
      401,
    )
  }
  for (const origin of [
    undefined,
    'null',
    'http://wave.journal.test',
    'https://evil.journal.test',
    'https://wave.journal.test.attacker.example',
  ]) {
    const result = await login(origin)
    assert.equal(result.status, 403)
    assert.equal((await result.json()).error.code, 'ORIGIN_DENIED')
    assert.equal(result.headers.get('set-cookie'), null)
  }
})
