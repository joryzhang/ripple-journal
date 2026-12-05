import { createPasswordRecord } from './app.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const password = Buffer.concat(chunks)
  .toString('utf8')
  .replace(/\r?\n$/, '')
if (password.length < 8 || password.length > 256)
  throw new Error('Password must contain 8 to 256 characters')
const record = await createPasswordRecord(process.argv[2] || 'editor', password)
const file = process.argv[3] || '.local/account.json'
await mkdir(dirname(file), { recursive: true })
await writeFile(file, JSON.stringify(record) + '\n', { mode: 0o600 })
console.log('Password hash provisioned; plaintext was not stored.')
