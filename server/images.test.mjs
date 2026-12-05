import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createApp, createPasswordRecord } from './app.mjs'
import { createImagesStore, createImagesHandler } from './images.mjs'
import { createPostsStore, createPostsHandler } from './posts.mjs'

const origin = 'http://admin.example'
const publicOrigin = 'http://reader.example'
const password = 'temporary-image-test-password'
const accountPromise = createPasswordRecord('image-test', password)
const pngPromise = sharp({ create: { width: 96, height: 64, channels: 4, background: '#82b3a9' } })
  .png()
  .toBuffer()

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ripple-images-test-'))
  const directory = join(root, 'media')
  const store = await createImagesStore({ directory, ...options.storeOptions })
  const seedFile = join(root, 'seed.json')
  await writeFile(seedFile, '[]')
  const posts = await createPostsStore({ file: join(root, 'posts.json'), seedFile })
  const imagesHandler = options.unavailable
    ? undefined
    : createImagesHandler({ store: options.wrapStore?.(store) || store, ...options.handlerOptions })
  const app = createApp({
    root,
    origin,
    publicOrigin,
    account: await accountPromise,
    secureCookies: false,
    imagesHandler,
    postsHandler: createPostsHandler({ store: posts }),
    audit: () => {},
  })
  const server = createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(root, { force: true, recursive: true })
  })
  const request = (path, options = {}) =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: server.address().port,
          path,
          method: options.method || 'GET',
          headers: { Host: 'admin.example', ...options.headers },
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('error', reject)
          res.on('end', () => {
            const buffer = Buffer.concat(chunks)
            resolve({
              status: res.statusCode,
              headers: res.headers,
              buffer,
              json: () => JSON.parse(buffer.toString('utf8')),
            })
          })
        },
      )
      req.on('error', reject)
      if (options.chunked) req.write(options.body)
      req.end(options.chunked ? undefined : options.body)
    })
  const login = await request('/api/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'image-test', password }),
  })
  assert.equal(login.status, 200)
  const headers = {
    Cookie: login.headers['set-cookie'][0].split(';')[0],
    Origin: origin,
    'Content-Type': 'image/png',
  }
  const upload = async (body, extraHeaders = {}) =>
    request('/api/images', {
      method: 'POST',
      headers: { ...headers, ...extraHeaders },
      body: body === undefined ? await pngPromise : body,
    })
  return { directory, store, posts, request, headers, upload }
}

test('uploads require an admin session and exact origin; public host exposes no mutation surface', async (t) => {
  const { request, headers, upload } = await fixture(t)
  assert.equal(
    (
      await request('/api/images', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'image/png' },
        body: await pngPromise,
      })
    ).status,
    401,
  )
  assert.equal((await upload(await pngPromise, { Origin: 'http://attacker.example' })).status, 403)
  assert.equal((await upload(await pngPromise, { Origin: publicOrigin })).status, 403)
  assert.equal((await upload(await pngPromise, { Origin: '' })).status, 403)
  for (const method of ['POST', 'GET', 'HEAD', 'PUT', 'DELETE']) {
    assert.equal(
      (
        await request('/api/images', {
          method,
          headers: { ...headers, Host: 'reader.example' },
          ...(method === 'POST' ? { body: await pngPromise } : {}),
        })
      ).status,
      404,
    )
  }
  const method = await request('/api/images', { headers })
  assert.equal(method.status, 405)
  assert.equal(method.headers.allow, 'POST')
})

test('only published public references grant anonymous image access on both hosts', async (t) => {
  const { directory, headers, posts, request, upload } = await fixture(t)
  const created = await upload()
  assert.equal(created.status, 201)
  const { url } = created.json()
  assert.match(url, /^\/media\/[a-f0-9]{48}\.webp$/)
  assert.equal(created.headers.location, url)
  assert.equal(created.headers['cache-control'], 'no-store')
  const ownerImage = await request(url, { headers })
  assert.equal(ownerImage.status, 200)
  assert.equal(ownerImage.headers['cache-control'], 'private, no-store')
  assert.equal((await request(url)).status, 404)
  const reader = { Host: 'reader.example' }
  const readerWithOwnerCookie = { ...headers, ...reader }
  assert.equal((await request(url, { headers: readerWithOwnerCookie })).status, 404)
  const article = {
    id: 'image-access',
    title: 'Image access',
    excerpt: '',
    content: `![Image](${publicOrigin}${url})`,
    image: '',
    category: '生活随笔',
    date: '2026-10-18',
    published: true,
  }
  await posts.put(article.id, { ...article, visibility: 'private' })
  assert.equal((await request(url, { headers: reader })).status, 404)
  await posts.put(article.id, { ...article, visibility: 'public' })
  for (const host of ['admin.example', 'reader.example']) {
    const image = await request(url, { headers: { Host: host } })
    assert.equal(image.status, 200)
    assert.equal(image.headers['content-type'], 'image/webp')
    assert.equal(image.headers['x-content-type-options'], 'nosniff')
    assert.equal(image.headers['cache-control'], 'public, no-cache')
    assert.equal(image.buffer.length, Number(image.headers['content-length']))
    const metadata = await sharp(image.buffer).metadata()
    assert.equal(metadata.width, 96)
    assert.equal(metadata.height, 64)
    const head = await request(url, { method: 'HEAD', headers: { Host: host } })
    assert.equal(head.status, 200)
    assert.equal(head.buffer.length, 0)
    assert.equal(head.headers.etag, image.headers.etag)
    const cached = await request(url, {
      headers: { Host: host, 'If-None-Match': image.headers.etag },
    })
    assert.equal(cached.status, 304)
    assert.equal(cached.buffer.length, 0)
  }
  const shared = { ...article, id: 'shared-image', image: url, content: '' }
  await posts.put(shared.id, shared)
  await posts.put(article.id, { ...article, visibility: 'private' })
  assert.equal((await request(url, { headers: reader })).status, 200)
  await posts.delete(shared.id)
  const revoked = await request(url, {
    method: 'HEAD',
    headers: { ...readerWithOwnerCookie, 'If-None-Match': ownerImage.headers.etag },
  })
  assert.equal(revoked.status, 404)
  assert.equal(revoked.headers.etag, undefined)
  assert.equal((await request(url, { headers })).status, 200)
  const restored = await createImagesStore({ directory })
  const image = await restored.get(url.split('/').at(-1))
  assert.equal(image.buffer, undefined)
  const storedBytes = await readFile(image.path)
  assert.equal(storedBytes.toString('ascii', 8, 12), 'WEBP')
  assert.equal((await upload()).json().url, url)
  assert.equal(await restored.put(storedBytes), url)
  assert.equal((await readdir(directory)).length, 1)
})

test('all supported rasters decode; metadata is stripped, orientation applied and large images resized', async (t) => {
  const { upload, request, headers } = await fixture(t)
  for (const [type, method] of [
    ['image/jpeg', 'jpeg'],
    ['image/webp', 'webp'],
    ['image/gif', 'gif'],
    ['image/avif', 'avif'],
  ]) {
    const bytes = await sharp(await pngPromise)
      [method]()
      .toBuffer()
    const response = await upload(bytes, { 'Content-Type': type })
    assert.equal(response.status, 201, JSON.stringify(response.json()))
  }
  const original = await sharp({
    create: { width: 3000, height: 1600, channels: 3, background: '#89b3c1' },
  })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer()
  const response = await upload(original, { 'Content-Type': 'image/jpeg' })
  assert.equal(response.status, 201)
  const image = await request(response.json().url, { headers })
  const metadata = await sharp(image.buffer).metadata()
  assert.equal(metadata.height, 2560)
  assert.ok(metadata.width < 2560)
  assert.equal(metadata.orientation, undefined)
  assert.equal(metadata.exif, undefined)
  assert.equal(metadata.icc, undefined)
})

test('HEAD and conditional requests never open an image body, even when GET streams are at capacity', async (t) => {
  let bodyAccesses = 0
  const { upload, request, headers } = await fixture(t, {
    handlerOptions: { maxReads: 0 },
    wrapStore: (store) => ({
      ...store,
      get: async (name) => {
        const image = await store.get(name)
        if (!image) return null
        return {
          ...image,
          get path() {
            bodyAccesses++
            throw new Error('Body must not be opened')
          },
        }
      },
    }),
  })
  const { url } = (await upload()).json()
  const head = await request(url, { method: 'HEAD', headers })
  assert.equal(head.status, 200)
  const cached = await request(url, { headers: { ...headers, 'If-None-Match': head.headers.etag } })
  assert.equal(cached.status, 304)
  const busy = await request(url, { headers })
  assert.equal(busy.status, 503)
  assert.equal(busy.headers['retry-after'], '2')
  assert.equal(bodyAccesses, 0)
})

test('rejects SVG, MIME spoofing, corrupt images, huge declared/chunked bodies and traversal', async (t) => {
  const { upload, request, headers, directory } = await fixture(t)
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  assert.equal((await upload(svg, { 'Content-Type': 'image/svg+xml' })).status, 415)
  assert.equal((await upload(svg)).status, 400)
  assert.equal((await upload(Buffer.from('not an image'))).status, 400)
  assert.equal((await upload(Buffer.alloc(0))).status, 400)
  assert.equal((await upload(await pngPromise, { 'Content-Type': 'image/jpeg' })).status, 400)
  assert.equal((await upload(await pngPromise, { 'Content-Encoding': 'gzip' })).status, 415)
  assert.equal(
    (
      await upload(Buffer.alloc(15 * 1024 * 1024 + 1), {
        'Content-Length': String(15 * 1024 * 1024 + 1),
      })
    ).status,
    413,
  )
  const huge = await request('/api/images', {
    method: 'POST',
    headers,
    body: Buffer.alloc(15 * 1024 * 1024 + 1),
    chunked: true,
  })
  assert.equal(huge.status, 413)
  for (const path of [
    '/media/',
    '/media/not-a-file.webp',
    '/media/' + 'a'.repeat(48) + '.webp',
    '/media/%2e%2e%2fpackage.json',
    '/media/' + 'a'.repeat(48) + '.webp%2f..%2faccount.json',
    '/media/%5c..%5caccount.json',
  ]) {
    assert.equal((await request(path)).status, 404, path)
  }
  assert.equal(
    (await request('/media/' + 'a'.repeat(48) + '.webp', { method: 'POST', headers })).status,
    405,
  )
  assert.deepEqual(await readdir(directory), [])
})

test('image dimensions are bounded before decode', async (t) => {
  const { upload } = await fixture(t)
  const huge = Buffer.from(await pngPromise)
  huge.writeUInt32BE(8000, 16)
  huge.writeUInt32BE(6000, 20)
  let crc = 0xffffffff
  for (const byte of huge.subarray(12, 29)) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  huge.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 29)
  const response = await upload(huge)
  assert.equal(response.status, 400)
  assert.equal(response.json().error.code, 'INVALID_IMAGE')
})

test('rate limit resets on a fixed window; concurrent processing is bounded', async (t) => {
  let now = 0
  const { upload } = await fixture(t, { handlerOptions: { now: () => now, uploadsPerMinute: 2 } })
  assert.equal((await upload()).status, 201)
  assert.equal((await upload()).status, 201)
  const limited = await upload()
  assert.equal(limited.status, 429)
  assert.equal(limited.headers['retry-after'], '60')
  now = 60_000
  assert.equal((await upload()).status, 201)
  let entered
  let release
  const enteredPromise = new Promise((resolve) => {
    entered = resolve
  })
  const barrier = new Promise((resolve) => {
    release = resolve
  })
  const slow = await fixture(t, {
    wrapStore: (store) => ({
      ...store,
      put: async (bytes) => {
        entered()
        await barrier
        return store.put(bytes)
      },
    }),
  })
  const first = slow.upload()
  await enteredPromise
  const busy = await slow.upload()
  assert.equal(busy.status, 503)
  assert.equal(busy.headers['retry-after'], '2')
  release()
  assert.equal((await first).status, 201)
})

test('storage quotas serialize writes; unavailable image service leaves the blog healthy', async (t) => {
  const full = await fixture(t, { storeOptions: { maxBytes: 1 } })
  const response = await full.upload()
  assert.equal(response.status, 507)
  assert.equal(response.json().error.code, 'IMAGES_STORAGE_FULL')
  assert.deepEqual(await readdir(full.directory), [])
  const { directory, store } = await fixture(t, { storeOptions: { maxFiles: 1 } })
  const red = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
    .webp()
    .toBuffer()
  const blue = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } })
    .webp()
    .toBuffer()
  const outcomes = await Promise.allSettled([store.put(red), store.put(blue)])
  assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1)
  assert.equal(outcomes.find((outcome) => outcome.status === 'rejected').reason.status, 507)
  assert.equal((await readdir(directory)).length, 1)
  const unavailable = await fixture(t, { unavailable: true })
  assert.equal((await unavailable.request('/healthz')).status, 200)
  assert.equal((await unavailable.upload()).status, 503)
  assert.equal((await unavailable.request('/api/site')).status, 200)
})

test('storage reload rejects corrupt assets without overwriting them', async (t) => {
  const { directory } = await fixture(t)
  const name = 'f'.repeat(48) + '.webp'
  await writeFile(join(directory, name), 'private corrupted file')
  await assert.rejects(() => createImagesStore({ directory }))
  assert.equal(await readFile(join(directory, name), 'utf8'), 'private corrupted file')
})
