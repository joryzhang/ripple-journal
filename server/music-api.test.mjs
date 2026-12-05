import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { createMusicApi } from './music-api.mjs'
import { createMusicProvider } from './music-provider.mjs'

const execFileAsync = promisify(execFile)
const deferred = () => {
  let resolve
  const promise = new Promise((accept) => {
    resolve = accept
  })
  return { promise, resolve }
}

class FakeWorker extends EventEmitter {
  constructor(respond) {
    super()
    this.respond = respond
    this.messages = []
    this.refs = 0
    this.unrefs = 0
    this.terminations = 0
    this.outputResumes = 0
    this.stdout = {
      resume: () => {
        this.outputResumes++
      },
    }
    this.stderr = {
      resume: () => {
        this.outputResumes++
      },
    }
  }
  ref() {
    this.refs++
  }
  unref() {
    this.unrefs++
  }
  terminate() {
    this.terminations++
    return Promise.resolve(0)
  }
  postMessage(message) {
    this.messages.push(message)
    this.respond?.(message, this)
  }
}

test('RPC creates its worker lazily, drains both output streams, and sends credentials only in messages', async () => {
  const workers = []
  let options
  const api = createMusicApi({
    workerFactory: (url, config) => {
      options = config
      assert.equal(url.pathname.endsWith('/server/music-worker.mjs'), true)
      const worker = new FakeWorker(({ id }, instance) =>
        queueMicrotask(() => {
          instance.emit('message', { id, ok: true, response: { status: 200, body: { code: 200 } } })
        }),
      )
      workers.push(worker)
      return worker
    },
  })
  assert.equal(workers.length, 0)
  const response = await api.login_status({ cookie: 'MUSIC_U=secret-rpc-cookie' })
  assert.equal(response.body.code, 200)
  assert.equal(workers.length, 1)
  assert.deepEqual(options, { stdout: true, stderr: true, execArgv: [] })
  assert.doesNotMatch(JSON.stringify(options), /secret-rpc-cookie/)
  assert.equal(workers[0].outputResumes, 2)
  assert.equal(workers[0].messages[0].params.cookie, 'MUSIC_U=secret-rpc-cookie')
  assert.equal(workers[0].refs, 1)
  assert.ok(workers[0].unrefs >= 2)
  assert.equal(api.song_url_match, undefined)
  assert.equal(api.api, undefined)
  await api.dispose()
})

test('RPC timeout terminates one worker, safely rejects all pending calls, and permits rebuilding', async () => {
  const workers = []
  const api = createMusicApi({
    requestTimeoutMs: 10,
    workerFactory: () => {
      const worker = new FakeWorker(
        workers.length
          ? ({ id }, instance) =>
              queueMicrotask(() => {
                instance.emit('message', {
                  id,
                  ok: true,
                  response: { status: 200, body: { code: 200 } },
                })
              })
          : undefined,
      )
      workers.push(worker)
      return worker
    },
  })
  const results = await Promise.allSettled([
    api.login_status({}),
    api.user_playlist({ uid: '123' }),
  ])
  for (const result of results) {
    assert.equal(result.status, 'rejected')
    assert.equal(result.reason.status, 504)
    assert.equal(result.reason.code, 'MUSIC_UPSTREAM_TIMEOUT')
  }
  assert.equal(workers[0].terminations, 1)
  // A new request is admitted only after the previous worker has fully exited.
  await new Promise(setImmediate)
  assert.equal((await api.login_status({})).status, 200)
  assert.equal(workers.length, 2)
  await api.dispose()
})

test('concurrent out-of-order responses remain correlated and sequential calls rebuild idle workers', async () => {
  const workers = []
  const api = createMusicApi({
    workerFactory: () => {
      const worker = new FakeWorker()
      workers.push(worker)
      return worker
    },
  })
  const first = api.login_status({ marker: 'first' })
  const second = api.user_playlist({ marker: 'second' })
  assert.equal(workers.length, 1)
  const worker = workers[0]
  worker.emit('message', { id: worker.messages[1].id, ok: true, response: { marker: 'second' } })
  assert.equal(worker.terminations, 0)
  worker.emit('message', { id: worker.messages[0].id, ok: true, response: { marker: 'first' } })
  assert.deepEqual(await Promise.all([first, second]), [{ marker: 'first' }, { marker: 'second' }])
  assert.equal(worker.terminations, 1)
  const third = api.login_status({ marker: 'third' })
  assert.equal(workers.length, 2)
  workers[1].emit('message', {
    id: workers[1].messages[0].id,
    ok: true,
    response: { marker: 'third' },
  })
  assert.deepEqual(await third, { marker: 'third' })
  assert.equal(workers[1].terminations, 1)
  await api.dispose()
})

test('RPC never forwards upstream error text, worker exception details or serialized cookie fields', async () => {
  const workers = []
  const api = createMusicApi({
    workerFactory: () => {
      const worker = new FakeWorker(({ id }, instance) =>
        queueMicrotask(() => {
          if (workers.length === 1)
            instance.emit('message', {
              id,
              ok: false,
              error: {
                status: 500,
                code: 'PRIVATE_ERROR',
                message: 'MUSIC_U=secret-value',
                cookie: 'secret-value',
              },
            })
          else instance.emit('error', new Error('MUSIC_U=secret-value'))
        }),
      )
      workers.push(worker)
      return worker
    },
  })
  const safeError = (error) => {
    assert.equal(error.status, 502)
    assert.equal(error.code, 'MUSIC_UPSTREAM_FAILED')
    assert.doesNotMatch(error.message + JSON.stringify(error), /secret-value|PRIVATE_ERROR/)
    return true
  }
  await assert.rejects(api.login_status({}), safeError)
  workers[0].emit('exit', 1)
  await assert.rejects(api.login_status({}), safeError)
  await api.dispose()
})

test('RPC preserves only a safe unauthorized status and rejects in-flight work on disposal', async () => {
  const worker = new FakeWorker(({ id, params }, instance) => {
    if (params.respond)
      queueMicrotask(() =>
        instance.emit('message', {
          id,
          ok: false,
          error: { status: 401, code: 'MUSIC_LOGIN_REQUIRED', body: { cookie: 'secret' } },
        }),
      )
  })
  const api = createMusicApi({ workerFactory: () => worker })
  await assert.rejects(api.login_status({ respond: true }), {
    status: 401,
    code: 'MUSIC_LOGIN_REQUIRED',
  })
  const pending = Promise.allSettled([api.login_status({}), api.user_playlist({})])
  await api.dispose()
  for (const result of await pending) {
    assert.equal(result.status, 'rejected')
    assert.equal(result.reason.code, 'MUSIC_PROVIDER_UNAVAILABLE')
  }
  await assert.rejects(api.login_status({}), { status: 503, code: 'MUSIC_PROVIDER_UNAVAILABLE' })
})

test('actual worker output is absent from parent stdout/stderr and an idle worker permits process exit', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ripple-music-api-'))
  assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))
  assert.ok(basename(directory).startsWith('ripple-music-api-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const harness = join(directory, 'worker.mjs')
  await writeFile(
    harness,
    `
    import { parentPort } from 'node:worker_threads'
    console.log('MUSIC_U=private-stdout-cookie')
    console.error('MUSIC_U=private-stderr-cookie')
    parentPort.on('message', ({ id }) => {
      console.log('Set-Cookie=private-request-cookie')
      parentPort.postMessage({ id, ok: true, response: { status: 200, body: { code: 200 } } })
    })
  `,
  )
  const script = `
    import { Worker } from 'node:worker_threads'
    import { createMusicApi } from ${JSON.stringify(new URL('./music-api.mjs', import.meta.url).href)}
    const api = createMusicApi({workerFactory: (_, options) => new Worker(new URL(${JSON.stringify(pathToFileURL(harness).href)}), options)})
    const result = await api.login_status({cookie:'secret-in-memory-only'})
    if(result.body.code !== 200) throw new Error('Invalid response')
    console.log('RPC_OK')
  `
  const output = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    timeout: 5000,
    windowsHide: true,
  })
  assert.equal(output.stdout.trim(), 'RPC_OK')
  assert.equal(output.stderr, '')
  const warmScript = script
    .replace(
      'createMusicApi({workerFactory:',
      'createMusicApi({idleTimeoutMs: 30000, maxPending: 4, workerFactory:',
    )
    .replace("console.log('RPC_OK')", "await api.dispose(); console.log('RPC_OK')")
  const warmOutput = await execFileAsync(
    process.execPath,
    ['--input-type=module', '-e', warmScript],
    {
      timeout: 5000,
      windowsHide: true,
    },
  )
  assert.equal(warmOutput.stdout.trim(), 'RPC_OK')
  assert.equal(warmOutput.stderr, '')
})

test('RPC maxPending bounds upstream work and returns a safe 429 without posting extra calls', async () => {
  const worker = new FakeWorker()
  const api = createMusicApi({ maxPending: 4, idleTimeoutMs: 30_000, workerFactory: () => worker })
  const requests = Array.from({ length: 4 }, () => api.login_status({}))
  await assert.rejects(api.login_status({ cookie: 'private-extra-cookie' }), (error) => {
    assert.equal(error.status, 429)
    assert.equal(error.code, 'MUSIC_BUSY')
    assert.doesNotMatch(JSON.stringify(error), /private-extra-cookie/)
    return true
  })
  assert.equal(worker.messages.length, 4)
  for (const { id } of worker.messages)
    worker.emit('message', { id, ok: true, response: { status: 200 } })
  await Promise.all(requests)
  assert.equal(worker.terminations, 0)
  await api.dispose()
  assert.equal(worker.terminations, 1)
})

test('warm RPC reuses a worker, resets the fixed idle deadline, then retires it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const workers = []
  const api = createMusicApi({
    idleTimeoutMs: 30_000,
    workerFactory: () => {
      const worker = new FakeWorker(({ id }, instance) => {
        queueMicrotask(() => instance.emit('message', { id, ok: true, response: { status: 200 } }))
      })
      workers.push(worker)
      return worker
    },
  })
  await api.login_status({})
  t.mock.timers.tick(3000)
  await api.login_qr_check({ key: 'anonymous-test-key' })
  assert.equal(workers.length, 1)
  assert.equal(workers[0].terminations, 0)
  t.mock.timers.tick(29_999)
  assert.equal(workers[0].terminations, 0)
  t.mock.timers.tick(1)
  assert.equal(workers[0].terminations, 1)
  await api.dispose()
})

test('retiring workers block replacement until termination completes and stale events cannot stop successors', async () => {
  const terminated = deferred()
  const workers = []
  const api = createMusicApi({
    maxPending: 1,
    workerFactory: () => {
      const worker = new FakeWorker()
      if (!workers.length)
        worker.terminate = () => {
          worker.terminations++
          return terminated.promise
        }
      workers.push(worker)
      return worker
    },
  })
  const first = api.login_status({})
  workers[0].emit('message', { id: workers[0].messages[0].id, ok: true, response: { status: 200 } })
  for (let index = 0; index < 20; index++)
    await assert.rejects(api.login_status({}), { status: 429, code: 'MUSIC_BUSY' })
  assert.equal(workers.length, 1)
  terminated.resolve(0)
  await first
  const second = api.login_status({})
  assert.equal(workers.length, 2)
  workers[0].emit('exit', 0)
  workers[0].emit('error', new Error('private stale error'))
  workers[1].emit('message', { id: workers[1].messages[0].id, ok: true, response: { status: 200 } })
  assert.equal((await second).status, 200)
  assert.equal(workers[1].terminations, 1)
  await api.dispose()
})

test('disposing a warm RPC clears its idle timer and safely cancels all in-flight calls', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const worker = new FakeWorker()
  const api = createMusicApi({ idleTimeoutMs: 30_000, maxPending: 4, workerFactory: () => worker })
  const warm = api.login_status({})
  worker.emit('message', { id: worker.messages[0].id, ok: true, response: { status: 200 } })
  await warm
  const requests = Promise.allSettled([api.user_playlist({}), api.song_url_v1({})])
  await api.dispose()
  for (const result of await requests) {
    assert.equal(result.status, 'rejected')
    assert.equal(result.reason.code, 'MUSIC_PROVIDER_UNAVAILABLE')
  }
  t.mock.timers.tick(60_000)
  assert.equal(worker.terminations, 1)
  await assert.rejects(api.login_status({}), { status: 503, code: 'MUSIC_PROVIDER_UNAVAILABLE' })
})

test('failed worker termination fails closed instead of spawning unbounded replacements', async () => {
  for (const synchronous of [false, true]) {
    let created = 0
    const worker = new FakeWorker()
    worker.terminate = () => {
      if (synchronous) throw new Error('private termination failure')
      return Promise.reject(new Error('private termination failure'))
    }
    const api = createMusicApi({
      workerFactory: () => {
        created++
        return worker
      },
    })
    const result = api.login_status({})
    const failed = assert.rejects(result, { status: 503, code: 'MUSIC_PROVIDER_UNAVAILABLE' })
    worker.emit('message', { id: worker.messages[0].id, ok: true, response: { status: 200 } })
    await failed
    for (let index = 0; index < 5; index++)
      await assert.rejects(api.login_status({}), { status: 429, code: 'MUSIC_BUSY' })
    assert.equal(created, 1)
    await api.dispose()
  }
})

test('default sequential QR calls wait for actual worker retirement without transient busy errors', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ripple-music-api-sequential-'))
  assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const harness = join(directory, 'worker.mjs')
  await writeFile(
    harness,
    `
    import { parentPort } from 'node:worker_threads'
    parentPort.on('message', ({ id, method }) => {
      const data = method === 'login_qr_key'
        ? { unikey: 'isolated-real-worker-key' }
        : { qrimg: 'data:image/png;base64,aGVsbG8=' }
      parentPort.postMessage({ id, ok: true, response: { status: 200, body: { code: 200, data } } })
    })
  `,
  )
  let active = 0,
    maximum = 0,
    created = 0
  const api = createMusicApi({
    maxPending: 1,
    workerFactory: (_, options) => {
      const worker = new Worker(pathToFileURL(harness), options)
      created++
      maximum = Math.max(maximum, ++active)
      worker.on('exit', () => {
        active--
      })
      return worker
    },
  })
  t.after(() => api.dispose())
  const provider = createMusicProvider({ api, sessionFile: null })
  const login = await provider.startLogin()
  assert.match(login.qrImage, /^data:image\/png;base64,/)
  assert.equal(created, 2)
  assert.equal(maximum, 1)
  assert.equal(active, 0)
})

test('a stalled retirement preserves request deadlines, capacity and bounded disposal', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const terminated = deferred()
  const worker = new FakeWorker()
  worker.terminate = () => {
    worker.terminations++
    return terminated.promise
  }
  let created = 0
  const api = createMusicApi({
    requestTimeoutMs: 100,
    maxPending: 1,
    workerFactory: () => {
      created++
      return worker
    },
  })
  const result = api.login_status({})
  const timedOut = assert.rejects(result, { status: 504, code: 'MUSIC_UPSTREAM_TIMEOUT' })
  worker.emit('message', { id: worker.messages[0].id, ok: true, response: { status: 200 } })
  await assert.rejects(api.login_status({}), { status: 429, code: 'MUSIC_BUSY' })
  t.mock.timers.tick(100)
  await timedOut
  await assert.rejects(api.login_status({}), { status: 429, code: 'MUSIC_BUSY' })
  const disposed = api.dispose()
  t.mock.timers.tick(100)
  await disposed
  assert.equal(created, 1)
  assert.equal(worker.terminations, 1)
  terminated.resolve(0)
})

test('disposal rejects a response waiting for retirement before delivering any upstream data', async () => {
  const terminated = deferred()
  const worker = new FakeWorker()
  worker.terminate = () => terminated.promise
  const api = createMusicApi({ workerFactory: () => worker })
  const result = api.login_status({})
  const cancelled = assert.rejects(result, { status: 503, code: 'MUSIC_PROVIDER_UNAVAILABLE' })
  worker.emit('message', {
    id: worker.messages[0].id,
    ok: true,
    response: { private: 'must-not-deliver' },
  })
  const disposed = api.dispose()
  await cancelled
  terminated.resolve(0)
  await disposed
})
