import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createServer as createViteServer } from 'vite'
import { createApp } from './app.mjs'
import { createMusicProvider } from './music-provider.mjs'
import { createMusicHandler } from './music.mjs'
import { createPostsStore, createPostsHandler } from './posts.mjs'
import { createViewsStore, createViewsHandler } from './views.mjs'
import { createImagesStore, createImagesHandler } from './images.mjs'
import { randomBytes } from 'node:crypto'
import { createMemberStore } from './members.mjs'
import { createPublicMusicApp } from './public-music.mjs'
import { createMemberInvitesProxy } from './member-invites-proxy.mjs'

const port = Number(process.env.PORT || 5173)
const origin = `http://localhost:${port}`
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
    secureCookies: false,
  })
} catch {
  console.error(JSON.stringify({ event: 'views_unavailable', code: 'STORE_UNREADABLE' }))
}
// Local development has a private ephemeral bridge; production uses an isolated container.
const adminKey = randomBytes(32).toString('hex')
const publicMusicHandler = publicOrigin
  ? createPublicMusicApp({
      origin: publicOrigin,
      adminKey,
      secureCookies: false,
      memberStore: await createMemberStore({
        file: process.env.MEMBERS_FILE || '.local/members.json',
      }),
    })
  : undefined
const memberServer = publicMusicHandler ? createServer(publicMusicHandler) : undefined
if (memberServer) await new Promise((resolve) => memberServer.listen(0, '127.0.0.1', resolve))
const memberInvitesHandler = memberServer
  ? createMemberInvitesProxy({
      serviceUrl: `http://127.0.0.1:${memberServer.address().port}`,
      adminKey,
    })
  : undefined
const account = JSON.parse(
  await readFile(process.env.ACCOUNT_FILE || '.local/account.json', 'utf8'),
)
const vite = await createViteServer({
  server: {
    middlewareMode: true,
    hmr: { port: port + 1 },
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local/**'] },
  },
  appType: 'mpa',
})
const handler = createApp({
  root: process.cwd(),
  account,
  origin,
  publicOrigin,
  publicMusicHandler,
  memberInvitesHandler,
  secureCookies: false,
  development: true,
  musicHandler: createMusicHandler({
    provider: createMusicProvider({ sessionFile: process.env.MUSIC_SESSION_FILE }),
  }),
  postsHandler: createPostsHandler({
    store: postsStore,
  }),
  viewsHandler,
  imagesHandler,
  fallback: async (req, res, context) => {
    if (context?.isPublic && context.status === 404) {
      const file = '/reader/index.html'
      const template = await readFile(join(process.cwd(), file), 'utf8')
      const html = await vite.transformIndexHtml(file, template)
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(req.method === 'HEAD' ? undefined : html)
    }
    if (
      !context?.isPublic &&
      !req.url.startsWith('/login') &&
      !/\.[a-z0-9]+(?:\?|$)/i.test(req.url) &&
      !req.url.startsWith('/@')
    )
      req.url = '/index.html'
    vite.middlewares(req, res)
  },
})
createServer(handler).listen(port, '127.0.0.1', () => console.log(`Ripple development: ${origin}`))
