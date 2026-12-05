import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createApp, loginAssets, readerAssets } from './app.mjs'
import { createMusicProvider } from './music-provider.mjs'
import { createMusicHandler } from './music.mjs'
import { createPostsStore, createPostsHandler } from './posts.mjs'
import { createViewsStore, createViewsHandler } from './views.mjs'
import { createImagesStore, createImagesHandler } from './images.mjs'
import { createMemberInvitesProxy } from './member-invites-proxy.mjs'

const root = process.env.SITE_ROOT || fileURLToPath(new URL('../dist', import.meta.url))
const account = JSON.parse(
  await readFile(process.env.ACCOUNT_FILE || '.local/account.json', 'utf8'),
)
const origin = process.env.APP_ORIGIN || `http://localhost:${process.env.PORT || 3000}`
const publicOrigin = process.env.PUBLIC_ORIGIN || undefined
const postsStore = await createPostsStore({ file: process.env.POSTS_FILE })
let imagesHandler
try {
  imagesHandler = createImagesHandler({
    store: await createImagesStore({
      directory:
        process.env.IMAGE_DIRECTORY ||
        join(dirname(process.env.POSTS_FILE || '.local/posts.json'), 'media'),
    }),
  })
} catch {
  console.error(JSON.stringify({ event: 'images_unavailable', code: 'STORE_UNREADABLE' }))
}
let viewsHandler
try {
  viewsHandler = createViewsHandler({
    store: await createViewsStore({
      file:
        process.env.VIEWS_FILE ||
        join(dirname(process.env.POSTS_FILE || '.local/posts.json'), 'views.json'),
    }),
    posts: postsStore,
    publicOrigin,
    secureCookies: origin.startsWith('https:'),
    trustProxy: process.env.TRUST_PROXY === 'true',
  })
} catch {
  // Keep existing statistics untouched and the blog readable if its optional store fails.
  console.error(JSON.stringify({ event: 'views_unavailable', code: 'STORE_UNREADABLE' }))
}
const memberInvitesHandler =
  process.env.MEMBER_SERVICE_URL && process.env.MEMBER_ADMIN_KEY_FILE
    ? createMemberInvitesProxy({
        serviceUrl: process.env.MEMBER_SERVICE_URL,
        adminKey: (await readFile(process.env.MEMBER_ADMIN_KEY_FILE, 'utf8')).trim(),
      })
    : undefined
const server = createServer(
  createApp({
    root,
    account,
    origin,
    publicOrigin,
    additionalOrigins: (process.env.ADDITIONAL_ORIGINS || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    secureCookies: origin.startsWith('https:'),
    trustProxy: process.env.TRUST_PROXY === 'true',
    publicAssets: await loginAssets(root),
    publicAssetsReader: publicOrigin ? await readerAssets(root) : new Set(),
    postsHandler: createPostsHandler({ store: postsStore }),
    viewsHandler,
    imagesHandler,
    memberInvitesHandler,
    musicHandler: createMusicHandler({
      provider: createMusicProvider({ sessionFile: process.env.MUSIC_SESSION_FILE }),
    }),
  }),
)
server.requestTimeout = 15_000
server.headersTimeout = 10_000
server.listen(Number(process.env.PORT || 3000), '0.0.0.0', () =>
  console.log(JSON.stringify({ event: 'listening', port: Number(process.env.PORT || 3000) })),
)
process.on('SIGTERM', () => server.close(() => process.exit(0)))
