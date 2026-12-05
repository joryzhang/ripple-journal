import { randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

let stage = 'initialize'
let temporaryDirectory
let server
let publicMusicServer
let publicMusicHandler
let musicApi
let failure
const checks = []

class PreflightError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

const requireCheck = (condition, code) => {
  if (!condition) throw new PreflightError(code)
}
const exactKeys = (value, keys) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...keys].sort().join(',')

try {
  stage = 'modules'
  const [
    { createApp, createPasswordRecord, loginAssets, readerAssets },
    { createMusicProvider },
    { createMusicHandler },
    { createMusicApi },
    { createPostsStore, createPostsHandler },
    { createViewsStore, createViewsHandler },
    { createPublicMusicApp },
    { createMemberStore },
    { createMemberInvitesProxy },
    { createImagesStore, createImagesHandler },
    { default: sharp },
  ] = await Promise.all([
    import('../server/app.mjs'),
    import('../server/music-provider.mjs'),
    import('../server/music.mjs'),
    import('../server/music-api.mjs'),
    import('../server/posts.mjs'),
    import('../server/views.mjs'),
    import('../server/public-music.mjs'),
    import('../server/members.mjs'),
    import('../server/member-invites-proxy.mjs'),
    import('../server/images.mjs'),
    import('sharp'),
  ])
  const root = resolve(process.env.SITE_ROOT || fileURLToPath(new URL('../dist', import.meta.url)))
  const origin = process.env.APP_ORIGIN || 'https://editor.example.org'
  const publicOrigin = process.env.PUBLIC_ORIGIN || 'https://reader.example.org'
  const adminHost = new URL(origin).host
  const readerHost = new URL(publicOrigin).host

  stage = 'release'
  requireCheck((await stat(join(root, 'index.html'))).isFile(), 'INVALID_RELEASE')
  requireCheck((await stat(join(root, 'login/index.html'))).isFile(), 'INVALID_RELEASE')
  requireCheck((await stat(join(root, 'reader/index.html'))).isFile(), 'INVALID_RELEASE')
  const publicAssets = await loginAssets(root)
  const publicAssetsReader = await readerAssets(root)
  const manifest = JSON.parse(await readFile(join(root, '.vite/manifest.json'), 'utf8'))
  const privateEntries = [
    'index.html',
    'src/Editor.tsx',
    'login/index.html',
    'src/components/MembersAdmin.tsx',
  ]
  const privateScripts = privateEntries.map((key) => '/' + manifest[key]?.file)
  requireCheck(
    privateEntries.every((key) => typeof manifest[key]?.file === 'string'),
    'INVALID_RELEASE',
  )
  requireCheck(publicAssets.size > 0, 'INVALID_RELEASE')
  requireCheck(publicAssetsReader.size > 0, 'INVALID_RELEASE')

  stage = 'temporary-account'
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'ripple-deployment-check-'))
  const sessionFile = join(temporaryDirectory, 'music-session.json')
  const postsFile = join(temporaryDirectory, 'posts.json')
  const viewsFile = join(temporaryDirectory, 'views.json')
  const membersFile = join(temporaryDirectory, 'members.json')
  const password = randomBytes(32).toString('hex')
  const username = 'deployment-check'
  const account = await createPasswordRecord(username, password)
  musicApi = createMusicApi({ requestTimeoutMs: 15_000 })
  const provider = createMusicProvider({ api: musicApi, sessionFile })
  const store = await createPostsStore({
    file: postsFile,
    seedFile: new URL('../server/seed-posts.json', import.meta.url),
  })
  const memberStore = await createMemberStore({ file: membersFile })
  const viewsStore = await createViewsStore({ file: viewsFile })
  const imagesDirectory = join(temporaryDirectory, 'media')
  const imagesStore = await createImagesStore({ directory: imagesDirectory })
  const adminKey = randomBytes(32).toString('hex')
  let musicTime = Date.now()
  let nextProfileId = 1000
  const publicProviderFactory = () => {
    let connected = false
    const profile = { id: String(++nextProfileId), nickname: 'Temporary listener', avatarUrl: '' }
    return {
      status: async () => (connected ? { connected: true, profile } : { connected: false }),
      startLogin: async () => ({
        key: 'temporary-qr-' + profile.id,
        qrImage: 'data:image/png;base64,iVBORw0KGgo=',
        expiresAt: musicTime + 180_000,
      }),
      checkLogin: async () => {
        connected = true
        return { state: 'connected', profile }
      },
      logout: async () => {
        connected = false
      },
      playlists: async () => ({ items: [], hasMore: false, nextOffset: null }),
      tracks: async () => ({ items: [], hasMore: false, nextOffset: null }),
      playback: async () => ({
        url: 'https://m801.music.126.net/preflight.mp3',
        quality: 'exhigh',
        bitrate: 320000,
        format: 'mp3',
        trial: false,
      }),
    }
  }
  publicMusicHandler = createPublicMusicApp({
    origin: publicOrigin,
    memberStore,
    adminKey,
    secureCookies: true,
    providerFactory: publicProviderFactory,
    now: () => musicTime,
    api: {},
  })
  publicMusicServer = createServer(publicMusicHandler)
  publicMusicServer.requestTimeout = 15_000
  publicMusicServer.headersTimeout = 10_000
  await new Promise((resolveListen, reject) => {
    publicMusicServer.once('error', reject)
    publicMusicServer.listen(0, '127.0.0.1', () => {
      publicMusicServer.removeListener('error', reject)
      resolveListen()
    })
  })
  const musicServiceUrl = `http://127.0.0.1:${publicMusicServer.address().port}`
  server = createServer(
    createApp({
      root,
      account,
      origin,
      publicOrigin,
      secureCookies: true,
      publicAssets,
      publicAssetsReader,
      postsHandler: createPostsHandler({ store }),
      viewsHandler: createViewsHandler({ store: viewsStore, posts: store, publicOrigin }),
      imagesHandler: createImagesHandler({ store: imagesStore }),
      musicHandler: createMusicHandler({ provider }),
      publicMusicHandler,
      memberInvitesHandler: createMemberInvitesProxy({ serviceUrl: musicServiceUrl, adminKey }),
      audit: () => {},
    }),
  )
  server.requestTimeout = 15_000
  server.headersTimeout = 10_000

  stage = 'listen'
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolveListen()
    })
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = (path, options = {}) =>
    new Promise((resolveResponse, reject) => {
      const req = httpRequest(
        base + path,
        {
          method: options.method || 'GET',
          headers: { Host: adminHost, ...options.headers },
          signal: AbortSignal.timeout(35_000),
        },
        (res) => {
          const chunks = []
          let length = 0
          res.on('data', (chunk) => {
            length += chunk.length
            if (length > 5 * 1024 * 1024)
              return req.destroy(new PreflightError('RESPONSE_TOO_LARGE'))
            chunks.push(chunk)
          })
          res.on('error', reject)
          res.on('end', () => {
            const bytes = Buffer.concat(chunks)
            const body = bytes.toString('utf8')
            const responseHeaders = new Headers()
            for (const [key, value] of Object.entries(res.headers))
              if (value !== undefined)
                responseHeaders.set(key, Array.isArray(value) ? value.join(', ') : value)
            resolveResponse({
              status: res.statusCode,
              headers: responseHeaders,
              text: async () => body,
              json: async () => JSON.parse(body),
              arrayBuffer: async () => bytes,
            })
          })
        },
      )
      req.on('error', reject)
      req.end(options.body)
    })
  const readerRequest = (path, options = {}) =>
    request(path, { ...options, headers: { ...options.headers, Host: readerHost } })
  const getJson = async (response, expectedStatus, code) => {
    requireCheck(response.status === expectedStatus, code)
    requireCheck(response.headers.get('cache-control') === 'no-store', 'CACHE_POLICY_FAILED')
    return response.json()
  }

  stage = 'health'
  const health = await getJson(await request('/healthz'), 200, 'HEALTH_FAILED')
  requireCheck(health.status === 'ok', 'HEALTH_FAILED')
  checks.push('health')

  stage = 'private-page'
  const privatePage = await request('/write')
  requireCheck(privatePage.status === 303, 'PRIVATE_PAGE_EXPOSED')
  requireCheck(
    privatePage.headers.get('location') === '/login?next=%2Fwrite',
    'LOGIN_REDIRECT_FAILED',
  )
  await privatePage.body?.cancel()
  checks.push('private-page')

  stage = 'music-authentication'
  const unauthenticated = await getJson(
    await request('/api/music/status'),
    401,
    'MUSIC_AUTHENTICATION_FAILED',
  )
  requireCheck(unauthenticated.error?.code === 'UNAUTHENTICATED', 'MUSIC_AUTHENTICATION_FAILED')
  checks.push('music-authentication')

  stage = 'login'
  const loginResponse = await request('/api/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const loggedIn = await getJson(loginResponse, 200, 'LOGIN_FAILED')
  requireCheck(loggedIn.username === username, 'LOGIN_FAILED')
  const setCookie = loginResponse.headers.get('set-cookie') || ''
  requireCheck(
    /^__Host-ripple=[a-f0-9]{64};/.test(setCookie) &&
      /; Path=\//.test(setCookie) &&
      /; HttpOnly(?:;|$)/.test(setCookie) &&
      /; SameSite=Strict(?:;|$)/.test(setCookie) &&
      /; Secure(?:;|$)/.test(setCookie) &&
      !/; Domain=/i.test(setCookie),
    'COOKIE_POLICY_FAILED',
  )
  const cookie = setCookie.split(';')[0]
  const headers = { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }
  checks.push('login-and-cookie')

  stage = 'inline-images'
  const image = await sharp({
    create: { width: 64, height: 48, channels: 4, background: '#89bcb3' },
  })
    .png()
    .toBuffer()
  const uploadHeaders = { Cookie: cookie, Origin: origin, 'Content-Type': 'image/png' }
  await getJson(
    await request('/api/images', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'image/png' },
      body: image,
    }),
    401,
    'IMAGE_UPLOAD_AUTHENTICATION_FAILED',
  )
  await getJson(
    await request('/api/images', {
      method: 'POST',
      headers: { ...uploadHeaders, Origin: publicOrigin },
      body: image,
    }),
    403,
    'IMAGE_UPLOAD_ORIGIN_FAILED',
  )
  await getJson(
    await readerRequest('/api/images', { method: 'POST', headers: uploadHeaders, body: image }),
    404,
    'READER_IMAGE_UPLOAD_EXPOSED',
  )
  const uploaded = await getJson(
    await request('/api/images', { method: 'POST', headers: uploadHeaders, body: image }),
    201,
    'IMAGE_UPLOAD_FAILED',
  )
  requireCheck(/^\/media\/[a-f0-9]{48}\.webp$/.test(uploaded.url), 'IMAGE_URL_INVALID')
  const unlistedImage = await readerRequest(uploaded.url, { headers })
  requireCheck(unlistedImage.status === 404, 'UNPUBLISHED_IMAGE_EXPOSED')
  await unlistedImage.body?.cancel()
  const ownerImage = await request(uploaded.url, { headers })
  requireCheck(
    ownerImage.status === 200 && ownerImage.headers.get('content-type') === 'image/webp',
    'OWNER_IMAGE_UNAVAILABLE',
  )
  const imageMetadata = await sharp(Buffer.from(await ownerImage.arrayBuffer())).metadata()
  requireCheck(imageMetadata.width === 64 && imageMetadata.height === 48, 'IMAGE_REENCODING_FAILED')
  const restoredImages = await createImagesStore({ directory: imagesDirectory })
  requireCheck(
    !!(await restoredImages.get(uploaded.url.split('/').at(-1))),
    'IMAGE_PERSISTENCE_FAILED',
  )
  checks.push('inline-image-authentication-and-persistence')

  stage = 'release-page'
  const authenticatedPage = await request('/', { headers })
  requireCheck(authenticatedPage.status === 200, 'RELEASE_PAGE_FAILED')
  requireCheck(
    authenticatedPage.headers.get('content-type')?.startsWith('text/html'),
    'RELEASE_PAGE_FAILED',
  )
  await authenticatedPage.body?.cancel()
  checks.push('release-page')

  stage = 'reader-pages'
  for (const path of ['/', '/notes', '/about']) {
    const response = await readerRequest(path)
    requireCheck(response.status === 200, 'READER_PAGE_FAILED')
    requireCheck(
      response.headers.get('content-type')?.startsWith('text/html'),
      'READER_PAGE_FAILED',
    )
    await response.body?.cancel()
  }
  for (const path of publicAssetsReader) {
    const response = await readerRequest(path)
    requireCheck(response.status === 200, 'READER_ASSET_FAILED')
    await response.body?.cancel()
  }
  checks.push('reader-pages-and-assets')

  stage = 'reader-boundaries'
  for (const path of [
    '/login',
    '/write',
    '/api/auth/session',
    '/api/member-invites',
    '/internal/invites',
    '/reader/index.html',
    ...privateScripts,
  ]) {
    const response = await readerRequest(path, { headers })
    requireCheck(response.status === 404, 'READER_PRIVATE_SURFACE_EXPOSED')
    await response.body?.cancel()
  }
  for (const [method, path] of [
    ['POST', '/api/auth/login'],
    ['POST', '/api/posts/import'],
    ['PUT', '/api/posts/deployment-check'],
    ['DELETE', '/api/posts/deployment-check'],
  ]) {
    const response = await readerRequest(path, {
      method,
      headers,
      ...(method !== 'DELETE' ? { body: '{}' } : {}),
    })
    requireCheck(response.status === 404, 'READER_MUTATION_EXPOSED')
    await response.body?.cancel()
  }
  const unknownHost = await request('/', { headers: { Host: 'unknown.invalid' } })
  requireCheck(unknownHost.status === 404, 'UNKNOWN_HOST_EXPOSED')
  await unknownHost.body?.cancel()
  checks.push('reader-private-and-write-boundaries')

  stage = 'public-member-authentication'
  for (const path of ['/api/music/status', '/api/member/session']) {
    const anonymous = await getJson(await readerRequest(path), 401, 'MEMBER_AUTHENTICATION_FAILED')
    requireCheck(anonymous.error?.code === 'MEMBER_LOGIN_REQUIRED', 'MEMBER_AUTHENTICATION_FAILED')
    await getJson(await readerRequest(path, { headers }), 401, 'ADMIN_SESSION_CROSSED_TO_MEMBER')
  }
  await getJson(await request('/api/member-invites'), 401, 'INVITE_MANAGEMENT_EXPOSED')
  const inviteOriginDenied = await request('/api/member-invites', {
    method: 'POST',
    headers: { ...headers, Origin: publicOrigin },
    body: '{}',
  })
  requireCheck(inviteOriginDenied.status === 403, 'INVITE_ORIGIN_ALLOWED')
  const internalDenied = await fetch(musicServiceUrl + '/internal/invites')
  requireCheck(internalDenied.status === 404, 'INTERNAL_INVITES_EXPOSED')
  await internalDenied.body?.cancel()
  checks.push('public-member-and-invite-boundaries')

  stage = 'public-member-registration'
  const memberHeaders = { Origin: publicOrigin, 'Content-Type': 'application/json' }
  const register = (name, invite) =>
    readerRequest('/api/member/register', {
      method: 'POST',
      headers: memberHeaders,
      body: JSON.stringify({ username: name, password, ...(invite ? { invite } : {}) }),
    })
  await getJson(await register('deployment-member-invalid'), 400, 'INVITE_NOT_REQUIRED')
  const listeners = []
  for (const name of ['deployment-member-a', 'deployment-member-b']) {
    const created = await getJson(
      await request('/api/member-invites', {
        method: 'POST',
        headers,
        body: '{}',
      }),
      200,
      'INVITE_CREATION_FAILED',
    )
    requireCheck(
      /^rpl_[A-Za-z0-9_-]{43}$/.test(created.invite?.code || ''),
      'INVITE_CREATION_FAILED',
    )
    const registered = await register(name, created.invite.code)
    const user = await getJson(registered, 200, 'MEMBER_REGISTRATION_FAILED')
    requireCheck(
      exactKeys(user, ['id', 'username', 'expiresAt']) && user.username === name,
      'MEMBER_RESPONSE_EXPOSED',
    )
    const memberCookie = registered.headers.get('set-cookie') || ''
    requireCheck(
      /^__Host-ripple-member=[a-f0-9]{64};/.test(memberCookie) &&
        /; Path=\//.test(memberCookie) &&
        /; HttpOnly(?:;|$)/.test(memberCookie) &&
        /; SameSite=Strict(?:;|$)/.test(memberCookie) &&
        /; Secure(?:;|$)/.test(memberCookie) &&
        !/; Domain=/i.test(memberCookie),
      'MEMBER_COOKIE_POLICY_FAILED',
    )
    listeners.push({
      user,
      headers: { ...memberHeaders, Cookie: memberCookie.split(';')[0] },
      invite: created.invite.code,
    })
  }
  await getJson(
    await register('deployment-member-reuse', listeners[0].invite),
    400,
    'INVITE_REUSED',
  )
  const persistedMembers = await createMemberStore({ file: membersFile })
  const persistedMember = await persistedMembers.authenticate({
    username: listeners[0].user.username,
    password,
  })
  requireCheck(persistedMember.id === listeners[0].user.id, 'MEMBER_NOT_PERSISTED')
  checks.push('invite-registration-cookie-and-persistence')

  stage = 'public-music-isolation'
  const musicPost = (path, listener, body = {}) =>
    readerRequest('/api/music' + path, {
      method: 'POST',
      headers: listener.headers,
      body: JSON.stringify(body),
    })
  const qrA = await getJson(
    await musicPost('/login/start', listeners[0]),
    200,
    'PUBLIC_QR_START_FAILED',
  )
  const qrB = await getJson(
    await musicPost('/login/start', listeners[1]),
    200,
    'PUBLIC_QR_START_FAILED',
  )
  requireCheck(qrA.loginId !== qrB.loginId, 'QR_SESSION_COLLISION')
  const crossedQr = await getJson(
    await musicPost('/login/check', listeners[1], { loginId: qrA.loginId }),
    200,
    'QR_ISOLATION_FAILED',
  )
  requireCheck(crossedQr.state === 'expired', 'QR_ISOLATION_FAILED')
  musicTime += 3000
  for (const [index, qr] of [qrA, qrB].entries()) {
    const confirmed = await getJson(
      await musicPost('/login/check', listeners[index], { loginId: qr.loginId }),
      200,
      'PUBLIC_QR_CHECK_FAILED',
    )
    requireCheck(confirmed.state === 'connected', 'PUBLIC_QR_CHECK_FAILED')
  }
  const statuses = []
  for (const listener of listeners)
    statuses.push(
      await getJson(
        await readerRequest('/api/music/status', { headers: listener.headers }),
        200,
        'PUBLIC_MUSIC_STATUS_FAILED',
      ),
    )
  requireCheck(
    statuses.every((value) => value.connected === true) &&
      statuses[0].profile.id !== statuses[1].profile.id,
    'MUSIC_ACCOUNT_CROSSED',
  )
  const directPlayback = await getJson(
    await musicPost('/playback', listeners[0], { id: '123', quality: 'exhigh' }),
    200,
    'DIRECT_PLAYBACK_FAILED',
  )
  requireCheck(
    directPlayback.delivery === 'direct' &&
      directPlayback.url === 'https://m801.music.126.net/preflight.mp3',
    'PUBLIC_AUDIO_PROXY_ENABLED',
  )
  const noAudioProxy = await readerRequest('/api/music/audio/' + 'a'.repeat(48), {
    headers: listeners[0].headers,
  })
  requireCheck(noAudioProxy.status === 404, 'PUBLIC_AUDIO_PROXY_ENABLED')
  await musicPost('/logout', listeners[0])
  const ownDisconnected = await getJson(
    await readerRequest('/api/music/status', { headers: listeners[0].headers }),
    200,
    'PUBLIC_MUSIC_LOGOUT_FAILED',
  )
  const otherConnected = await getJson(
    await readerRequest('/api/music/status', { headers: listeners[1].headers }),
    200,
    'PUBLIC_MUSIC_LOGOUT_FAILED',
  )
  requireCheck(
    ownDisconnected.connected === false && otherConnected.connected === true,
    'MUSIC_LOGOUT_CROSSED_ACCOUNTS',
  )
  checks.push('public-qr-account-logout-isolation-and-direct-audio')

  stage = 'public-member-login-and-logout'
  const memberLogout = await readerRequest('/api/member/logout', {
    method: 'POST',
    headers: listeners[0].headers,
  })
  requireCheck(memberLogout.status === 204, 'MEMBER_LOGOUT_FAILED')
  await getJson(
    await readerRequest('/api/member/session', { headers: listeners[0].headers }),
    401,
    'MEMBER_SESSION_NOT_REVOKED',
  )
  await getJson(
    await readerRequest('/api/member/session', { headers: listeners[1].headers }),
    200,
    'MEMBER_LOGOUT_CROSSED_ACCOUNTS',
  )
  const memberLogin = await readerRequest('/api/member/login', {
    method: 'POST',
    headers: memberHeaders,
    body: JSON.stringify({ username: listeners[0].user.username, password }),
  })
  const loggedMember = await getJson(memberLogin, 200, 'MEMBER_LOGIN_FAILED')
  requireCheck(loggedMember.id === listeners[0].user.id, 'MEMBER_LOGIN_FAILED')
  checks.push('public-member-login-and-logout')

  stage = 'posts-authentication'
  await getJson(await request('/api/posts'), 401, 'POSTS_AUTHENTICATION_FAILED')
  const originDenied = await request('/api/posts/deployment-check', {
    method: 'PUT',
    headers: { ...headers, Origin: publicOrigin },
    body: '{}',
  })
  requireCheck(originDenied.status === 403, 'READER_ORIGIN_ALLOWED_TO_WRITE')
  await originDenied.body?.cancel()
  checks.push('posts-authentication-and-origin')

  stage = 'posts-draft'
  const post = {
    id: 'deployment-check',
    title: 'Deployment check',
    excerpt: 'Temporary deployment check',
    content: 'Temporary deployment check\n\n![Synthetic fixture](' + uploaded.url + ')',
    category: '技术手记',
    date: '2026-10-18',
    image: '/images/water.jpg',
    published: false,
  }
  const draft = await getJson(
    await request('/api/posts/' + post.id, {
      method: 'PUT',
      headers,
      body: JSON.stringify(post),
    }),
    200,
    'DRAFT_SAVE_FAILED',
  )
  requireCheck(draft.post?.published === false && draft.post?.revision === 1, 'DRAFT_SAVE_FAILED')
  await getJson(await readerRequest('/api/posts/' + post.id), 404, 'DRAFT_EXPOSED')
  const beforePublish = await getJson(
    await readerRequest('/api/posts?limit=100'),
    200,
    'PUBLIC_POSTS_FAILED',
  )
  requireCheck(
    Array.isArray(beforePublish.items) &&
      beforePublish.items.every((item) => item.published === true && item.id !== post.id),
    'DRAFT_EXPOSED',
  )
  checks.push('private-draft-not-public')

  stage = 'posts-publication'
  const published = await getJson(
    await request('/api/posts/' + post.id, {
      method: 'PUT',
      headers: { ...headers, 'If-Match': '"1"' },
      body: JSON.stringify({ ...post, published: true }),
    }),
    200,
    'POST_PUBLISH_FAILED',
  )
  requireCheck(
    published.post?.published === true && published.post?.revision === 2,
    'POST_PUBLISH_FAILED',
  )
  const publicPost = await getJson(
    await readerRequest('/api/posts/' + post.id),
    200,
    'PUBLISHED_POST_UNAVAILABLE',
  )
  requireCheck(
    publicPost.post?.content === post.content && publicPost.post?.published === true,
    'PUBLISHED_POST_UNAVAILABLE',
  )
  const articlePage = '/post/' + post.id
  const publicArticlePage = await readerRequest(articlePage)
  requireCheck(
    publicArticlePage.status === 200 &&
      publicArticlePage.headers.get('content-type')?.startsWith('text/html'),
    'READER_PAGE_FAILED',
  )
  await publicArticlePage.body?.cancel()
  const publicImage = await readerRequest(uploaded.url, { method: 'HEAD' })
  requireCheck(publicImage.status === 200, 'PUBLIC_IMAGE_UNAVAILABLE')
  checks.push('publish-shared-with-reader')

  stage = 'post-visibility'
  const postPath = '/api/posts/' + post.id
  const privatePost = await getJson(
    await request(postPath, {
      method: 'PUT',
      headers: { ...headers, 'If-Match': '"2"' },
      body: JSON.stringify({ ...post, published: true, visibility: 'private' }),
    }),
    200,
    'PRIVATE_POST_SAVE_FAILED',
  )
  requireCheck(
    privatePost.post?.visibility === 'private' && privatePost.post?.published === true,
    'PRIVATE_POST_SAVE_FAILED',
  )
  const ownerPost = await getJson(
    await request(postPath, { headers }),
    200,
    'OWNER_POST_UNAVAILABLE',
  )
  requireCheck(ownerPost.post?.visibility === 'private', 'OWNER_POST_UNAVAILABLE')
  for (const path of [postPath, articlePage, postPath + '/views', uploaded.url]) {
    const denied = await readerRequest(path, {
      headers: { ...headers, 'If-None-Match': publicImage.headers.get('etag') },
    })
    requireCheck(denied.status === 404, 'PRIVATE_POST_EXPOSED')
    await denied.body?.cancel()
  }
  const publicList = await getJson(
    await readerRequest('/api/posts?limit=100'),
    200,
    'PUBLIC_POSTS_FAILED',
  )
  requireCheck(
    publicList.items.every((item) => item.id !== post.id),
    'PRIVATE_POST_LISTED',
  )
  await getJson(
    await request(postPath, {
      method: 'PUT',
      headers: { ...headers, 'If-Match': '"3"' },
      body: JSON.stringify({ ...post, published: true, visibility: 'public' }),
    }),
    200,
    'POST_REPUBLISH_FAILED',
  )
  checks.push('post-visibility-restricts-article-views-and-media')

  stage = 'cover-framing'
  const coverOriginal = 'data:image/png;base64,' + image.toString('base64')
  const coverRaster =
    'data:image/webp;base64,' +
    (
      await sharp(image).resize(64, 36, { fit: 'cover', position: 'south' }).webp().toBuffer()
    ).toString('base64')
  const coverCrop = { x: 0, y: 1, zoom: 1 }
  const framedPost = {
    ...post,
    id: 'deployment-cover-check',
    image: coverRaster,
    coverOriginal,
    coverCrop,
    published: true,
  }
  const coverPath = '/api/posts/' + framedPost.id
  const framed = await getJson(
    await request(coverPath, {
      method: 'PUT',
      headers: { ...headers, 'If-None-Match': '*' },
      body: JSON.stringify(framedPost),
    }),
    200,
    'COVER_SAVE_FAILED',
  )
  const matchesFraming = (value) =>
    value?.image === coverRaster &&
    value?.coverCrop?.x === coverCrop.x &&
    value?.coverCrop?.y === coverCrop.y &&
    value?.coverCrop?.zoom === coverCrop.zoom
  requireCheck(
    matchesFraming(framed.post) &&
      framed.post.coverOriginal === coverOriginal &&
      framed.post.revision === 1,
    'COVER_SAVE_FAILED',
  )
  const privateCover = await getJson(
    await request(coverPath, { headers }),
    200,
    'COVER_READ_FAILED',
  )
  requireCheck(
    matchesFraming(privateCover.post) && privateCover.post.coverOriginal === coverOriginal,
    'COVER_READ_FAILED',
  )
  const persistedCover = await createPostsStore({ file: postsFile }).then((restored) =>
    restored.get(framedPost.id),
  )
  requireCheck(
    matchesFraming(persistedCover) && persistedCover.coverOriginal === coverOriginal,
    'COVER_NOT_PERSISTED',
  )
  const readerCover = await getJson(await readerRequest(coverPath), 200, 'PUBLIC_COVER_FAILED')
  requireCheck(
    matchesFraming(readerCover.post) && !Object.hasOwn(readerCover.post, 'coverOriginal'),
    'COVER_ORIGINAL_EXPOSED',
  )
  const readerCovers = await getJson(
    await readerRequest('/api/posts?limit=100'),
    200,
    'PUBLIC_COVER_LIST_FAILED',
  )
  requireCheck(
    readerCovers.items.every((value) => !Object.hasOwn(value, 'coverOriginal')) &&
      matchesFraming(readerCovers.items.find((value) => value.id === framedPost.id)),
    'COVER_ORIGINAL_EXPOSED',
  )
  await getJson(
    await request(coverPath, {
      method: 'PUT',
      headers: { ...headers, 'If-Match': '"1"' },
      body: JSON.stringify({ ...framedPost, coverCrop: { ...coverCrop, x: 2 } }),
    }),
    400,
    'INVALID_COVER_ACCEPTED',
  )
  const unchangedCover = await getJson(
    await request(coverPath, { headers }),
    200,
    'COVER_READ_FAILED',
  )
  requireCheck(
    unchangedCover.post.revision === 1 && matchesFraming(unchangedCover.post),
    'INVALID_COVER_CHANGED_POST',
  )
  const removedCover = await request(coverPath, {
    method: 'DELETE',
    headers: { ...headers, 'If-Match': '"1"' },
  })
  requireCheck(removedCover.status === 204, 'COVER_CLEANUP_FAILED')
  checks.push('cover-framing-persisted-and-original-private')

  stage = 'article-visits'
  const viewPath = '/api/posts/' + post.id + '/views'
  const beforeViews = await getJson(await readerRequest(viewPath), 200, 'VIEWS_GET_FAILED')
  requireCheck(beforeViews.views === 0, 'VIEWS_NOT_INITIAL_ZERO')
  const initializing = await readerRequest(viewPath, {
    method: 'POST',
    headers: { Origin: publicOrigin },
  })
  const visitorCookie = initializing.headers.get('set-cookie')?.split(';')[0]
  const initialized = await getJson(initializing, 200, 'VISITOR_INITIALIZATION_FAILED')
  requireCheck(
    visitorCookie && initialized.views === 0 && initialized.needsConfirmation === true,
    'VISITOR_INITIALIZATION_FAILED',
  )
  const visitHeaders = { Origin: publicOrigin, Cookie: visitorCookie }
  const counted = await getJson(
    await readerRequest(viewPath, { method: 'POST', headers: visitHeaders }),
    200,
    'VIEWS_POST_FAILED',
  )
  requireCheck(counted.views === 1 && counted.counted === true, 'VIEWS_COUNT_FAILED')
  const duplicate = await getJson(
    await readerRequest(viewPath, { method: 'POST', headers: visitHeaders }),
    200,
    'VIEWS_DUPLICATE_FAILED',
  )
  requireCheck(duplicate.views === 1 && duplicate.counted === false, 'VIEWS_DEDUP_FAILED')
  const adminViews = await getJson(
    await request(viewPath, { method: 'POST', headers }),
    200,
    'ADMIN_VIEWS_FAILED',
  )
  requireCheck(adminViews.views === 1 && adminViews.counted === false, 'ADMIN_COUNTED_AS_READER')
  const restoredViews = await createViewsStore({ file: viewsFile })
  requireCheck((await restoredViews.get(post.id)) === 1, 'VIEWS_NOT_PERSISTED')
  checks.push('article-visits-deduplicated-and-persisted')

  stage = 'posts-delete'
  const deleted = await request('/api/posts/' + post.id, {
    method: 'DELETE',
    headers: { ...headers, 'If-Match': '"4"' },
  })
  requireCheck(deleted.status === 204, 'POST_DELETE_FAILED')
  await deleted.body?.cancel()
  await getJson(await readerRequest('/api/posts/' + post.id), 404, 'DELETED_POST_PUBLIC')
  await getJson(await request('/api/posts/' + post.id, { headers }), 404, 'DELETED_POST_PRIVATE')
  const reloaded = await createPostsStore({ file: postsFile })
  requireCheck((await reloaded.get(post.id)) === null, 'POST_DELETE_NOT_PERSISTED')
  checks.push('delete-persisted-and-removed')

  stage = 'music-status'
  const musicStatus = await getJson(
    await request('/api/music/status', { headers }),
    200,
    'MUSIC_STATUS_FAILED',
  )
  requireCheck(
    exactKeys(musicStatus, ['connected']) && musicStatus.connected === false,
    'MUSIC_STATE_NOT_ISOLATED',
  )
  checks.push('music-disconnected')

  stage = 'isolated-music-state'
  requireCheck(
    await stat(sessionFile).then(
      () => false,
      (error) => error.code === 'ENOENT',
    ),
    'MUSIC_STATE_NOT_ISOLATED',
  )
  checks.push('private-music-state-not-created')

  stage = 'hidden-paths'
  for (const path of [
    '/.local/music-session.json',
    '/.vite/manifest.json',
    '/server/.local/account.json',
  ]) {
    const response = await request(path, { headers })
    requireCheck(response.status === 404, 'HIDDEN_PATH_EXPOSED')
    await response.body?.cancel()
    const publicResponse = await readerRequest(path)
    requireCheck(publicResponse.status === 404, 'HIDDEN_PATH_EXPOSED')
    await publicResponse.body?.cancel()
  }
  checks.push('hidden-paths')
} catch (error) {
  failure = {
    ok: false,
    code: error instanceof PreflightError ? error.code : 'PREFLIGHT_FAILED',
    stage,
  }
} finally {
  try {
    await musicApi?.dispose()
    await publicMusicHandler?.dispose()
    if (publicMusicServer?.listening) {
      publicMusicServer.closeAllConnections()
      await new Promise((resolveClose, reject) =>
        publicMusicServer.close((error) => (error ? reject(error) : resolveClose())),
      )
    }
    if (server?.listening) {
      server.closeAllConnections()
      await new Promise((resolveClose, reject) =>
        server.close((error) => (error ? reject(error) : resolveClose())),
      )
    }
    if (temporaryDirectory) {
      requireCheck(
        dirname(resolve(temporaryDirectory)) === resolve(tmpdir()) &&
          basename(temporaryDirectory).startsWith('ripple-deployment-check-'),
        'INVALID_CLEANUP_PATH',
      )
      await rm(temporaryDirectory, { recursive: true, force: true })
    }
  } catch {
    failure ||= { ok: false, code: 'CLEANUP_FAILED', stage: 'cleanup' }
  }
}

process.stdout.write(JSON.stringify(failure || { ok: true, checks }) + '\n')
process.exitCode = failure ? 1 : 0
