import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, createPasswordRecord, readerAssets } from './app.mjs'
import { createPostsStore, createPostsHandler } from './posts.mjs'

const sample = (id, published = true, extra = {}) => ({
  id,
  title: `文章 ${id}`,
  excerpt: '摘要',
  content: '正文 **段落**',
  category: '生活随笔',
  date: '2026-10-18',
  image: '/images/water.jpg',
  published,
  ...extra,
})

async function fixture(t, seed = []) {
  const root = await mkdtemp(join(tmpdir(), 'ripple-posts-test-'))
  const file = join(root, 'private/posts.json')
  const seedFile = join(root, 'seed.json')
  await writeFile(seedFile, JSON.stringify(seed))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await createPostsStore({ file, seedFile })
  return { root, file, seedFile, store }
}

test('posts persist updates and deletion across restart; imports cannot restore deleted posts or overwrite saved posts', async (t) => {
  const { file, seedFile, store } = await fixture(t, [sample('seed')])
  assert.equal((await store.get('seed')).revision, 0)
  assert.deepEqual(
    await store.import([sample('seed', true, { title: '非旧本地内容', revision: 2 })]),
    { imported: 0 },
  )
  assert.equal((await store.get('seed')).title, '文章 seed')
  assert.deepEqual(
    await store.import([sample('seed', false, { title: '本机已有修改' }), sample('local')]),
    { imported: 2 },
  )
  assert.equal((await store.get('seed')).title, '本机已有修改')
  assert.equal((await store.get('seed')).revision, 1)
  assert.deepEqual(await store.import([sample('seed'), sample('local')]), { imported: 0 })
  const updated = await store.put('local', sample('local', false), '1')
  assert.equal(updated.revision, 2)
  await assert.rejects(() => store.put('local', sample('local'), '1'), { status: 412 })
  await assert.rejects(() => store.delete('local', '1'), { status: 412 })
  await store.delete('local', '2')
  await store.delete('local', '2')
  await store.delete('local')
  const restarted = await createPostsStore({ file, seedFile })
  assert.equal(await restarted.get('local'), null)
  assert.deepEqual(await restarted.import([sample('local')]), { imported: 0 })
  assert.equal((await restarted.get('seed')).title, '本机已有修改')
  assert.equal((await restarted.list({ publishedOnly: true })).items.length, 0)
  assert.equal((await restarted.list()).items.length, 1)
})

test('writes serialize, pagination is bounded, and corrupt existing stores are never overwritten', async (t) => {
  const { file, seedFile, store } = await fixture(t)
  await Promise.all(
    Array.from({ length: 12 }, (_, index) => store.put(`post-${index}`, sample(`post-${index}`))),
  )
  const page = await store.list({ offset: 0, limit: 5 })
  assert.equal(page.items.length, 5)
  assert.equal(page.hasMore, true)
  assert.equal(page.nextOffset, 5)
  assert.equal(
    (await createPostsStore({ file, seedFile }).then((next) => next.list())).items.length,
    12,
  )
  await writeFile(file, '')
  await assert.rejects(() => createPostsStore({ file, seedFile }))
  assert.equal(await readFile(file, 'utf8'), '')
  await writeFile(file, '{"version":1,"posts":[],"deleted":"bad"}')
  await assert.rejects(() => createPostsStore({ file, seedFile }))
  assert.equal(await readFile(file, 'utf8'), '{"version":1,"posts":[],"deleted":"bad"}')
})

test('conditional article creation never overwrites a concurrently created ID', async (t) => {
  const { store } = await fixture(t)
  const first = await store.put('new', sample('new'), undefined, { createOnly: true })
  assert.equal(first.revision, 1)
  await assert.rejects(
    () =>
      store.put('new', sample('new', true, { title: '不得覆盖原文章' }), undefined, {
        createOnly: true,
      }),
    { status: 412 },
  )
  assert.equal((await store.get('new')).title, first.title)
  assert.equal((await store.get('new')).revision, 1)
})

test('private visibility persists across restart and cannot be overridden by an older client', async (t) => {
  const { file, seedFile, store } = await fixture(t, [sample('legacy')])
  assert.equal((await store.get('legacy', { publishedOnly: true })).visibility, 'public')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 1)
  const privatePost = sample('legacy', true, { visibility: 'private' })
  const saved = await store.put(privatePost.id, privatePost, '0')
  assert.equal(saved.visibility, 'private')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 2)

  const restored = await createPostsStore({ file, seedFile })
  assert.deepEqual(await restored.get(privatePost.id), saved)
  assert.equal(await restored.get(privatePost.id, { publishedOnly: true }), null)
  assert.equal((await restored.list({ publishedOnly: true })).items.length, 0)
  const legacyEdit = await restored.put(privatePost.id, sample(privatePost.id), '1')
  assert.equal(legacyEdit.visibility, 'private')
  assert.throws(() => restored.put(privatePost.id, { ...privatePost, visibility: 'unknown' }), {
    code: 'INVALID_POST',
  })
  const publicEdit = await restored.put(
    privatePost.id,
    { ...privatePost, visibility: 'public' },
    '2',
  )
  assert.deepEqual(await restored.get(privatePost.id, { publishedOnly: true }), publicEdit)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 2)
})

test('cover framing persists through imports, updates and restart while public responses keep only the chosen raster', async (t) => {
  const { file, seedFile, store } = await fixture(t, [sample('legacy')])
  const coverOriginal = 'data:image/png;base64,aW1hZ2U='
  const image = 'data:image/webp;base64,Y3JvcA=='
  const coverCrop = { x: 0, y: 1, zoom: 2.5 }
  const framed = sample('framed', true, { image, coverOriginal, coverCrop })
  const saved = await store.put('framed', framed)
  assert.deepEqual(saved.coverCrop, coverCrop)
  assert.equal(saved.coverOriginal, coverOriginal)
  assert.equal((await store.get('legacy')).coverCrop, undefined)
  const restarted = await createPostsStore({ file, seedFile })
  assert.deepEqual(await restarted.get('framed'), saved)
  const published = await restarted.get('framed', { publishedOnly: true })
  assert.equal(published.image, image)
  assert.equal('coverOriginal' in published, false)
  assert.deepEqual(published.coverCrop, coverCrop)
  const publicList = await restarted.list({ publishedOnly: true })
  assert.ok(publicList.items.every((post) => !('coverOriginal' in post)))
  assert.deepEqual(publicList.items.find((post) => post.id === 'framed').coverCrop, coverCrop)
  assert.equal(
    (await restarted.list()).items.find((post) => post.id === 'framed').coverOriginal,
    coverOriginal,
  )
  assert.deepEqual(await restarted.import([{ ...framed, id: 'imported' }]), { imported: 1 })
  assert.deepEqual((await restarted.get('imported')).coverCrop, coverCrop)
  const removed = await restarted.put('framed', sample('framed'), '1')
  assert.equal('coverOriginal' in removed, false)
  assert.equal('coverCrop' in removed, false)
})

test('cover framing rejects unsafe, oversized or unpaired sources and invalid coordinates without changing an article', async (t) => {
  const { store } = await fixture(t, [sample('safe')])
  const image = 'data:image/webp;base64,Y3JvcA=='
  const coverOriginal = 'data:image/png;base64,aW1hZ2U='
  const coverCrop = { x: 0.5, y: 0.5, zoom: 1 }
  const valid = { image, coverOriginal, coverCrop }
  const invalid = [
    { coverCrop: undefined },
    { coverOriginal: undefined },
    { coverOriginal: null },
    { coverCrop: null },
    { coverOriginal: 'https://example.test/original.png' },
    { coverOriginal: 'data:image/svg+xml;base64,PHN2Zz4=' },
    { coverOriginal: 'data:image/png;base64,' + 'A'.repeat(300_407) },
    { image: '/images/forest.jpg' },
    ...[-0.01, 1.01, NaN, Infinity, '0.5'].map((x) => ({ coverCrop: { ...coverCrop, x } })),
    ...[-0.01, 1.01, NaN, Infinity, null].map((y) => ({ coverCrop: { ...coverCrop, y } })),
    ...[0.99, 4.01, NaN, Infinity, '2'].map((zoom) => ({ coverCrop: { ...coverCrop, zoom } })),
  ]
  for (const change of invalid) {
    assert.throws(() => store.put('safe', sample('safe', true, { ...valid, ...change })), {
      status: 400,
    })
  }
  assert.equal((await store.get('safe')).revision, 0)
  assert.equal((await store.get('safe')).image, '/images/water.jpg')
  const edge = await store.put(
    'safe',
    sample('safe', true, {
      ...valid,
      coverCrop: { x: 1, y: 0, zoom: 4, ignored: 'not persisted' },
    }),
  )
  assert.deepEqual(edge.coverCrop, { x: 1, y: 0, zoom: 4 })
})

test('public host is read only, serves only reader assets, and ignores valid admin cookies', async (t) => {
  const { root, store } = await fixture(t, [sample('published'), sample('draft', false)])
  await mkdir(join(root, 'reader'))
  await mkdir(join(root, 'login'))
  await mkdir(join(root, 'assets'))
  await writeFile(join(root, 'index.html'), 'PRIVATE ADMIN')
  await writeFile(join(root, 'reader/index.html'), 'PUBLIC READER')
  await writeFile(join(root, 'login/index.html'), 'LOGIN')
  for (const name of ['reader.js', 'markdown.js', 'editor.js', 'music.js', 'login.js'])
    await writeFile(join(root, 'assets', name), name)
  const account = await createPasswordRecord('fixture-user', 'fixture-only-password')
  const origin = 'http://admin.example'
  const publicOrigin = 'http://reader.example'
  let musicCalls = 0
  const app = createApp({
    root,
    account,
    origin,
    publicOrigin,
    secureCookies: false,
    publicAssetsReader: new Set(['/assets/reader.js', '/assets/markdown.js']),
    postsHandler: createPostsHandler({ store }),
    musicHandler: (_req, res) => {
      musicCalls++
      res.end('music')
    },
    audit: () => {},
  })
  const server = createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = (host, path, options = {}) =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        base + path,
        { method: options.method || 'GET', headers: { Host: host, ...options.headers } },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('error', reject)
          res.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8')
            const headers = new Headers()
            for (const [key, value] of Object.entries(res.headers))
              if (value !== undefined)
                headers.set(key, Array.isArray(value) ? value.join(', ') : value)
            resolve({
              status: res.statusCode,
              headers,
              text: async () => body,
              json: async () => JSON.parse(body),
            })
          })
        },
      )
      req.on('error', reject)
      req.end(options.body)
    })
  const admin = (path, options) => request('admin.example', path, options)
  const publicRequest = (path, options) => request('reader.example', path, options)
  assert.equal((await request('unrecognized.example', '/')).status, 404)
  assert.equal((await request('127.0.0.1', '/healthz')).status, 200)
  assert.equal((await publicRequest('/api/site').then((r) => r.json())).mode, 'public')
  assert.equal((await admin('/api/site').then((r) => r.json())).mode, 'admin')
  assert.equal((await admin('/api/posts')).status, 401)
  const readerPage = await publicRequest('/')
  assert.equal(await readerPage.text(), 'PUBLIC READER')
  const publicSource = 'https://*.music.126.net'
  assert.ok(
    readerPage.headers
      .get('content-security-policy')
      .split(';')
      .find((directive) => directive.trim().startsWith('media-src '))
      .split(' ')
      .includes(publicSource),
  )
  assert.equal(await (await publicRequest('/post/published')).text(), 'PUBLIC READER')
  for (const path of [
    '/login',
    '/write',
    '/write/published',
    '/reader/index.html',
    '/index.html',
    '/assets/editor.js',
    '/assets/music.js',
    '/assets/login.js',
    '/api/auth/session',
    '/api/music/status',
    '/private/posts.json',
    '/.vite/manifest.json',
  ])
    assert.equal((await publicRequest(path)).status, 404, path)
  assert.equal((await publicRequest('/assets/markdown.js')).status, 200)
  const published = await publicRequest('/api/posts?offset=0&limit=1').then((r) => r.json())
  assert.deepEqual(
    published.items.map((post) => post.id),
    ['published'],
  )
  assert.equal(published.hasMore, false)
  assert.equal((await publicRequest('/api/posts/draft')).status, 404)
  assert.equal((await publicRequest('/api/posts?limit=101')).status, 400)
  assert.equal((await publicRequest('/api/posts?offset=-1')).status, 400)
  const login = await admin('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ username: 'fixture-user', password: 'fixture-only-password' }),
  })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const auth = { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }
  const editorPage = await admin('/write', { headers: auth })
  assert.equal(editorPage.status, 200)
  assert.match(editorPage.headers.get('content-security-policy'), /(?:^|; )media-src 'self'(?: |;)/)
  assert.equal((await admin('/api/posts', { headers: auth }).then((r) => r.json())).items.length, 2)
  for (const path of ['/api/auth/session', '/api/music/status', '/api/posts/draft'])
    assert.equal((await publicRequest(path, { headers: auth })).status, 404, path)
  assert.equal(
    (await publicRequest('/api/posts/published', { method: 'DELETE', headers: auth })).status,
    404,
  )
  assert.equal(
    (
      await publicRequest('/api/posts/new', {
        method: 'PUT',
        headers: auth,
        body: JSON.stringify(sample('new')),
      })
    ).status,
    404,
  )
  assert.equal(musicCalls, 0)
  assert.equal(
    (
      await admin('/api/posts/new', {
        method: 'PUT',
        headers: { ...auth, Origin: publicOrigin },
        body: JSON.stringify(sample('new')),
      })
    ).status,
    403,
  )
  assert.equal(
    (
      await admin('/api/posts/new', {
        method: 'PUT',
        headers: { ...auth, 'If-None-Match': '*' },
        body: JSON.stringify(sample('new', false)),
      })
    ).status,
    200,
  )
  assert.equal(
    (
      await admin('/api/posts/new', {
        method: 'PUT',
        headers: { ...auth, 'If-None-Match': '*' },
        body: JSON.stringify(sample('new', true, { title: '不得覆盖原文章' })),
      })
    ).status,
    412,
  )
  const unchanged = await admin('/api/posts/new', { headers: auth }).then((r) => r.json())
  assert.equal(unchanged.post.title, '文章 new')
  assert.equal(unchanged.post.revision, 1)
  assert.equal(
    (
      await admin('/api/posts/new', {
        method: 'PUT',
        headers: { ...auth, 'If-None-Match': '"1"' },
        body: JSON.stringify(sample('new')),
      })
    ).status,
    400,
  )
  assert.equal(
    (
      await admin('/api/posts/new', {
        method: 'PUT',
        headers: { ...auth, 'If-None-Match': '*', 'If-Match': '"1"' },
        body: JSON.stringify(sample('new')),
      })
    ).status,
    400,
  )
  assert.equal((await publicRequest('/api/posts/new')).status, 404)
  assert.equal(
    (
      await admin('/api/posts/new', {
        method: 'PUT',
        headers: { ...auth, 'If-Match': '"0"' },
        body: JSON.stringify(sample('new')),
      })
    ).status,
    412,
  )
  const saved = await admin('/api/posts/new', {
    method: 'PUT',
    headers: { ...auth, 'If-Match': '"1"' },
    body: JSON.stringify(sample('new')),
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.headers.get('etag'), '"2"')
  assert.equal((await publicRequest('/api/posts/new')).status, 200)
  assert.equal((await admin('/api/posts/new', { method: 'DELETE', headers: auth })).status, 204)
  assert.equal((await admin('/api/posts/new', { method: 'DELETE', headers: auth })).status, 204)
  assert.equal((await publicRequest('/api/posts/new')).status, 404)
  assert.deepEqual(
    await admin('/api/posts/import', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ posts: [sample('new')] }),
    }).then((r) => r.json()),
    { imported: 0 },
  )
  assert.equal(
    (
      await admin('/api/posts/bad', {
        method: 'PUT',
        headers: auth,
        body: JSON.stringify(sample('bad', true, { image: 'javascript:alert(1)' })),
      })
    ).status,
    400,
  )
  assert.equal(
    (
      await admin('/api/posts/bad', {
        method: 'PUT',
        headers: auth,
        body: JSON.stringify(sample('bad', true, { date: '2026-02-30' })),
      })
    ).status,
    400,
  )
})

test('reader asset graph allows music but excludes editor, member administration and login entries', async (t) => {
  const { root } = await fixture(t)
  await mkdir(join(root, '.vite'))
  await writeFile(
    join(root, '.vite/manifest.json'),
    JSON.stringify({
      'reader/index.html': {
        file: 'assets/reader.js',
        imports: ['shared'],
        dynamicImports: [
          'editor',
          'src/components/MusicPlayer.tsx',
          'src/components/Markdown.tsx',
          'src/components/MembersAdmin.tsx',
        ],
      },
      shared: {
        file: 'assets/shared.js',
        css: ['assets/shared.css'],
        assets: ['assets/font.woff2'],
        dynamicImports: ['editor'],
      },
      'src/components/Markdown.tsx': {
        file: 'assets/markdown.js',
        imports: ['shared'],
        dynamicImports: ['markdown-helper'],
      },
      'markdown-helper': { file: 'assets/markdown-helper.js' },
      editor: { file: 'assets/editor.js' },
      'src/components/MusicPlayer.tsx': {
        file: 'assets/music.js',
        dynamicImports: ['member-form'],
      },
      'member-form': { file: 'assets/member-form.js' },
      'src/components/MembersAdmin.tsx': { file: 'assets/members-admin.js' },
      'login/index.html': { file: 'assets/login.js' },
    }),
  )
  const assets = await readerAssets(root)
  for (const path of [
    'reader.js',
    'shared.js',
    'shared.css',
    'font.woff2',
    'markdown.js',
    'markdown-helper.js',
    'music.js',
    'member-form.js',
  ])
    assert.ok(assets.has('/assets/' + path), path)
  for (const path of ['editor.js', 'members-admin.js', 'login.js'])
    assert.ok(!assets.has('/assets/' + path), path)
})
