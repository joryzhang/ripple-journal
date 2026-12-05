import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createMemberStore } from './members.mjs'
import { createPublicMusicApp } from './public-music.mjs'

const origin = process.env.APP_ORIGIN
const adminKey = (await readFile(process.env.MEMBER_ADMIN_KEY_FILE, 'utf8')).trim()
const memberStore = await createMemberStore({ file: process.env.MEMBERS_FILE })
const app = createPublicMusicApp({
  origin,
  adminKey,
  memberStore,
  trustProxy: process.env.TRUST_PROXY === 'true',
})
const server = createServer(app)
server.requestTimeout = 15_000
server.headersTimeout = 10_000
server.maxHeadersCount = 32
server.listen(Number(process.env.PORT || 3000), '0.0.0.0', () =>
  console.log(
    JSON.stringify({ event: 'public_music_listening', port: Number(process.env.PORT || 3000) }),
  ),
)
process.on('SIGTERM', () => {
  server.close(() => process.exit(0))
  void app.dispose()
})
