import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createViewsStore, createViewsHandler } from './views.mjs'

const windowMs = 30 * 60_000

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ripple-views-test-'))
  const file = join(root, 'private/views.json')
  let time = Date.UTC(2026, 9, 20)
  const now = () => time
  const store = await createViewsStore({ file, now })
  const checks = []
  const posts = {
    async get(id, query) {
      checks.push([id, query])
      return id === 'article' || id === 'another' ? { id, published: true } : null
    },
  }
  const handler = createViewsHandler({
    store,
    posts,
    publicOrigin: 'https://reader.example',
    now,
    trustProxy: true,
    ...options,
  })
  const server = createServer((req, res) =>
    handler(req, res, {
      path: new URL(req.url, 'http://local').pathname,
      isPublic: req.headers.host === 'reader.example',
    }),
  )
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  const request = (path = '/api/posts/article/views', options = {}) =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: server.address().port,
          path,
          method: options.method || 'GET',
          headers: { Host: 'reader.example', Origin: 'https://reader.example', ...options.headers },
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('error', reject)
          res.on('end', () =>
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
              cookie: res.headers['set-cookie']?.[0]?.split(';')[0],
            }),
          )
        },
      )
      req.on('error', reject)
      req.end(options.body)
    })
  return {
    store,
    file,
    request,
    checks,
    now,
    advance: (ms) => {
      time += ms
    },
  }
}

test('only published public page POSTs count; GET and admin requests are read only', async (t) => {
  const f = await fixture(t)
  assert.deepEqual((await f.request()).body, { views: 0 })
  assert.equal((await f.request('/api/posts/draft/views', { method: 'POST' })).status, 404)
  assert.equal((await f.request('/api/posts/missing/views')).status, 404)
  const admin = await f.request(undefined, { method: 'POST', headers: { Host: 'admin.example' } })
  assert.deepEqual(admin.body, { views: 0, counted: false })
  assert.equal(admin.cookie, undefined)
  const first = await f.request(undefined, { method: 'POST' })
  assert.deepEqual(first.body, { views: 0, counted: false, needsConfirmation: true })
  assert.match(
    first.headers['set-cookie'][0],
    /^__Host-ripple-visitor=.+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/,
  )
  assert.deepEqual(
    (await f.request(undefined, { method: 'POST', headers: { Cookie: first.cookie } })).body,
    { views: 1, counted: true },
  )
  assert.deepEqual((await f.request()).body, { views: 1 })
  assert.equal((await f.request('/api/posts/article/views', { method: 'DELETE' })).status, 405)
  assert.ok(f.checks.every(([, query]) => query.publishedOnly === true))
})

test('a signed first-party visitor deduplicates per article for a fixed 30 minutes across restart', async (t) => {
  const f = await fixture(t)
  const first = await f.request(undefined, { method: 'POST' })
  const headers = { Cookie: first.cookie }
  assert.deepEqual((await f.request(undefined, { method: 'POST', headers })).body, {
    views: 1,
    counted: true,
  })
  const beforeDuplicate = await readFile(f.file, 'utf8')
  assert.deepEqual((await f.request(undefined, { method: 'POST', headers })).body, {
    views: 1,
    counted: false,
  })
  assert.equal(await readFile(f.file, 'utf8'), beforeDuplicate)
  assert.deepEqual(
    (await f.request('/api/posts/another/views', { method: 'POST', headers })).body,
    { views: 1, counted: true },
  )
  f.advance(windowMs - 1)
  assert.deepEqual((await f.request(undefined, { method: 'POST', headers })).body, {
    views: 1,
    counted: false,
  })
  const restored = await createViewsStore({ file: f.file, now: f.now })
  const value = first.cookie.slice(first.cookie.indexOf('=') + 1)
  const visitor = restored.verifyVisitor(value)
  assert.ok(visitor)
  assert.deepEqual(await restored.record('article', restored.pseudonym(visitor)), {
    views: 1,
    counted: false,
  })
  f.advance(1)
  assert.deepEqual(await restored.record('article', restored.pseudonym(visitor)), {
    views: 2,
    counted: true,
  })
  assert.equal(await restored.get('another'), 1)
  const state = JSON.parse(await readFile(f.file, 'utf8'))
  assert.equal(state.dedup.length, 1)
  assert.ok(!JSON.stringify(state).includes(visitor))
  assert.ok(
    state.dedup.every((entry) => Object.keys(entry).sort().join(',') === 'id,until,visitor'),
  )
})

test('concurrent events serialize without lost totals; corrupt stores are never replaced', async (t) => {
  const f = await fixture(t)
  const visitors = Array.from({ length: 20 }, (_, i) => f.store.pseudonym(`visitor-${i}`))
  const values = await Promise.all(
    visitors.flatMap((visitor) => [
      f.store.record('article', visitor),
      f.store.record('article', visitor),
    ]),
  )
  assert.equal(values.filter((value) => value.counted).length, 20)
  assert.equal(await f.store.get('article'), 20)
  assert.equal(await (await createViewsStore({ file: f.file, now: f.now })).get('article'), 20)
  for (const invalid of ['', '{"version":1,"secret":"bad","totals":[],"dedup":[]}']) {
    await writeFile(f.file, invalid)
    await assert.rejects(() => createViewsStore({ file: f.file, now: f.now }))
    assert.equal(await readFile(f.file, 'utf8'), invalid)
  }
})

test('origin, speculative loads, bots and signed-cookie tampering cannot submit normal views', async (t) => {
  const f = await fixture(t)
  for (const headers of [
    { Origin: 'https://evil.example' },
    { Origin: '' },
    { 'Sec-Fetch-Site': 'cross-site' },
  ]) {
    const response = await f.request(undefined, { method: 'POST', headers })
    assert.equal(response.status, 403)
    assert.equal(response.cookie, undefined)
  }
  for (const headers of [
    { Purpose: 'prefetch' },
    { 'Sec-Purpose': 'prefetch;prerender' },
    { 'User-Agent': 'Googlebot/2.1' },
    { 'User-Agent': 'facebookexternalhit/1.1' },
  ]) {
    const response = await f.request(undefined, { method: 'POST', headers })
    assert.deepEqual(response.body, { views: 0, counted: false })
    assert.equal(response.cookie, undefined)
  }
  const token = 'a'.repeat(64)
  const value = f.store.signVisitor(token, f.now())
  assert.equal(f.store.verifyVisitor(value), token)
  assert.equal(f.store.verifyVisitor(value.replace(/^a/, 'b')), null)
  assert.equal(f.store.verifyVisitor(value + 'extra'), null)
  assert.equal(f.store.verifyVisitor(f.store.signVisitor(token, f.now() + 1)), null)
  const tampered = await f.request(undefined, {
    method: 'POST',
    headers: { Cookie: '__Host-ripple-visitor=' + value.replace(/^a/, 'b') },
  })
  assert.deepEqual(tampered.body, { views: 0, counted: false, needsConfirmation: true })
  f.advance(30 * 24 * 60 * 60_000)
  assert.equal(f.store.verifyVisitor(value), null)
  const expired = await f.request(undefined, {
    method: 'POST',
    headers: { Cookie: '__Host-ripple-visitor=' + value },
  })
  assert.deepEqual(expired.body, { views: 0, counted: false, needsConfirmation: true })
  assert.ok(expired.cookie)
  assert.equal(await f.store.get('article'), 0)
})

test('in-memory rate limits use the last trusted proxy IP, expire, and do not persist IPs', async (t) => {
  const f = await fixture(t)
  const headers = { 'X-Forwarded-For': 'spoofed, 203.0.113.20' }
  const first = await f.request(undefined, { method: 'POST', headers })
  headers.Cookie = first.cookie
  for (let index = 1; index < 60; index++) {
    headers['X-Forwarded-For'] = `spoofed-${index}, 203.0.113.20`
    assert.equal((await f.request(undefined, { method: 'POST', headers })).status, 200)
  }
  const limited = await f.request(undefined, { method: 'POST', headers })
  assert.equal(limited.status, 429)
  assert.equal(limited.body.error.code, 'VIEW_RATE_LIMITED')
  assert.equal(limited.headers['retry-after'], '60')
  assert.equal(
    (await f.request(undefined, { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.21' } }))
      .status,
    200,
  )
  f.advance(60_000)
  assert.equal((await f.request(undefined, { method: 'POST', headers })).status, 200)
  assert.ok(!(await readFile(f.file, 'utf8')).includes('203.0.113.'))
})

test('development visitor cookie is host only and does not require HTTPS', async (t) => {
  const f = await fixture(t, { secureCookies: false })
  const result = await f.request(undefined, { method: 'POST' })
  assert.match(result.headers['set-cookie'][0], /^ripple_visitor=/)
  assert.doesNotMatch(result.headers['set-cookie'][0], /Secure|Domain=/)
})

test('bodyless view events reject fixed-size and chunked uploads without counting', async (t) => {
  const f = await fixture(t)
  for (const headers of [{ 'Content-Length': '4' }, { 'Transfer-Encoding': 'chunked' }]) {
    const response = await f.request(undefined, { method: 'POST', headers, body: 'data' })
    assert.equal(response.status, 413)
    assert.equal(response.body.error.code, 'BODY_NOT_ALLOWED')
    assert.equal(response.headers.connection, 'close')
    assert.equal(response.cookie, undefined)
  }
  assert.deepEqual((await f.request()).body, { views: 0 })
  assert.equal(
    (await f.request(undefined, { method: 'POST', headers: { 'Content-Length': '0' } })).status,
    200,
  )
})

test('restart prunes expired pseudonyms while retaining durable totals and signing keys', async (t) => {
  const f = await fixture(t)
  const first = await f.request(undefined, { method: 'POST' })
  await f.request(undefined, { method: 'POST', headers: { Cookie: first.cookie } })
  f.advance(windowMs)
  const restarted = await createViewsStore({ file: f.file, now: f.now })
  assert.equal(await restarted.get('article'), 1)
  assert.equal(JSON.parse(await readFile(f.file, 'utf8')).dedup.length, 0)
  assert.ok(restarted.verifyVisitor(first.cookie.slice(first.cookie.indexOf('=') + 1)))
})

test('parallel unconfirmed initializations and an abandoned cookie response never count views', async (t) => {
  const f = await fixture(t)
  const initializations = await Promise.all(
    Array.from({ length: 10 }, () => f.request(undefined, { method: 'POST' })),
  )
  assert.ok(
    initializations.every(
      (response) =>
        response.body.views === 0 &&
        response.body.counted === false &&
        response.body.needsConfirmation === true,
    ),
  )
  assert.equal(await f.store.get('article'), 0)
  const cookie = initializations.at(-1).cookie
  const confirmed = await Promise.all(
    Array.from({ length: 10 }, () =>
      f.request(undefined, { method: 'POST', headers: { Cookie: cookie } }),
    ),
  )
  assert.equal(confirmed.filter((response) => response.body.counted).length, 1)
  const get = await f.request()
  assert.deepEqual(get.body, { views: 1 })
  assert.equal(get.cookie, undefined)
})

test('a bounded mutation queue rejects overload and recovers after the pending writes', async (t) => {
  const f = await fixture(t)
  const writes = Array.from({ length: 128 }, (_, index) =>
    f.store.record('article', f.store.pseudonym(`visitor-${index}`)),
  )
  assert.throws(() => f.store.record('article', f.store.pseudonym('overload')), { status: 503 })
  await Promise.all(writes)
  assert.deepEqual(await f.store.record('article', f.store.pseudonym('recovered')), {
    views: 129,
    counted: true,
  })
})

test('untrusted forwarded addresses cannot bypass the direct-connection rate limit', async (t) => {
  const f = await fixture(t, { trustProxy: false })
  let cookie
  for (let index = 0; index < 60; index++) {
    const response = await f.request(undefined, {
      method: 'POST',
      headers: { 'X-Forwarded-For': `203.0.113.${index}`, ...(cookie ? { Cookie: cookie } : {}) },
    })
    assert.equal(response.status, 200)
    cookie ||= response.cookie
  }
  assert.equal(
    (
      await f.request(undefined, {
        method: 'POST',
        headers: { 'X-Forwarded-For': '203.0.113.200' },
      })
    ).status,
    429,
  )
})
