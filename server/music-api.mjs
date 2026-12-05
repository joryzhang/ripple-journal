import { Worker } from 'node:worker_threads'

const methods = [
  'login_qr_key',
  'login_qr_create',
  'login_qr_check',
  'login_status',
  'user_playlist',
  'playlist_track_all',
  'song_url_v1',
  'logout',
]
const allowedMethods = new Set(methods)

const apiError = (status = 502, code = 'MUSIC_UPSTREAM_FAILED') => {
  const error = new Error(
    code === 'MUSIC_UPSTREAM_TIMEOUT'
      ? '网易云响应超时，请重试'
      : code === 'MUSIC_BUSY'
        ? '音乐请求较多，请稍后重试'
        : '网易云连接失败，请稍后重试',
  )
  error.status = status
  error.code = code
  return error
}

// The upstream library logs entire error responses (including Set-Cookie). Its output
// is drained inside a private worker; credentials only cross the in-memory RPC channel.
export function createMusicApi({
  requestTimeoutMs = 15_000,
  workerFactory = (url, options) => new Worker(url, options),
  maxPending = Infinity,
  idleTimeoutMs = 0,
} = {}) {
  if (
    (maxPending !== Infinity && (!Number.isSafeInteger(maxPending) || maxPending < 1)) ||
    !Number.isSafeInteger(idleTimeoutMs) ||
    idleTimeoutMs < 0
  )
    throw new TypeError('Invalid music RPC limits')
  let worker = null
  let stopping = null
  let idleTimer = null
  let nextId = 0
  let disposed = false
  const pending = new Map()
  const settling = new Map()

  const clearIdle = () => {
    clearTimeout(idleTimer)
    idleTimer = null
  }

  const idle = (instance) => {
    if (![...pending.values()].some((entry) => entry.worker === instance)) {
      instance.unref()
      clearIdle()
      // A bounded warm period avoids reloading the SDK for every QR poll. Stdio
      // still keeps an idle worker referenced, so always retire it after the limit.
      if (idleTimeoutMs === 0) return stop(instance, apiError())
      else {
        idleTimer = setTimeout(() => {
          idleTimer = null
          if (worker === instance) void stop(instance, apiError())
        }, idleTimeoutMs)
        idleTimer.unref?.()
      }
    }
  }
  const stop = (instance, error) => {
    if (worker !== instance) return Promise.resolve(true)
    clearIdle()
    worker = null
    for (const [id, entry] of pending) {
      if (entry.worker !== instance) continue
      pending.delete(id)
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    instance.unref()
    // Do not create a successor while terminate() is still pending: repeated
    // sequential calls must never accumulate live workers outside the RPC cap.
    let termination
    try {
      termination = instance.terminate()
    } catch {
      termination = Promise.reject(apiError())
    }
    const completed = Promise.resolve(termination).then(
      () => {
        if (stopping === completed) stopping = null
        return true
      },
      // If termination itself fails, retain the barrier until the service is
      // disposed/restarted rather than risk accumulating unconfirmed workers.
      () => false,
    )
    stopping = completed
    return completed
  }
  const getWorker = () => {
    if (disposed) throw apiError(503, 'MUSIC_PROVIDER_UNAVAILABLE')
    if (stopping) throw apiError(429, 'MUSIC_BUSY')
    if (worker) return worker
    let instance
    try {
      instance = workerFactory(new URL('./music-worker.mjs', import.meta.url), {
        stdout: true,
        stderr: true,
        execArgv: [],
      })
    } catch {
      throw apiError(503, 'MUSIC_PROVIDER_UNAVAILABLE')
    }
    worker = instance
    // Never pipe these streams or forward their contents to the main process.
    instance.stdout?.resume()
    instance.stderr?.resume()
    instance.on('message', (message) => {
      if (!message || !Number.isSafeInteger(message.id)) return
      const entry = pending.get(message.id)
      if (!entry || entry.worker !== instance) return
      pending.delete(message.id)
      settling.set(message.id, entry)
      const deliver = (retired = true) => {
        if (!settling.delete(message.id)) return
        clearTimeout(entry.timer)
        if (disposed || !retired) return entry.reject(apiError(503, 'MUSIC_PROVIDER_UNAVAILABLE'))
        if (message.ok === true) entry.resolve(message.response)
        else
          entry.reject(
            message.error?.code === 'MUSIC_LOGIN_REQUIRED'
              ? apiError(401, 'MUSIC_LOGIN_REQUIRED')
              : apiError(),
          )
      }
      // Default callers make sequential RPCs (QR key then QR image). Deliver the
      // final result only after retirement, so their next await cannot race it.
      // Keep the original deadline and capacity reservation while waiting.
      const retirement = idle(instance)
      if (retirement) void retirement.then(deliver)
      else deliver()
    })
    instance.on('error', () => {
      void stop(instance, apiError())
    })
    instance.on('messageerror', () => {
      void stop(instance, apiError())
    })
    instance.on('exit', () => {
      void stop(instance, apiError())
    })
    instance.unref()
    return instance
  }

  const request = (method, params = {}) => {
    if (
      !allowedMethods.has(method) ||
      !params ||
      typeof params !== 'object' ||
      Array.isArray(params)
    )
      return Promise.reject(apiError(400, 'MUSIC_INVALID_OPERATION'))
    if (disposed) return Promise.reject(apiError(503, 'MUSIC_PROVIDER_UNAVAILABLE'))
    if (pending.size + settling.size >= maxPending)
      return Promise.reject(apiError(429, 'MUSIC_BUSY'))
    let instance
    try {
      instance = getWorker()
      clearIdle()
    } catch (error) {
      return Promise.reject(error)
    }
    return new Promise((resolve, reject) => {
      const id = ++nextId
      const timer = setTimeout(() => {
        if (settling.delete(id)) {
          reject(apiError(504, 'MUSIC_UPSTREAM_TIMEOUT'))
          return
        }
        void stop(instance, apiError(504, 'MUSIC_UPSTREAM_TIMEOUT'))
      }, requestTimeoutMs)
      pending.set(id, { worker: instance, timer, resolve, reject })
      instance.ref()
      try {
        instance.postMessage({ id, method, params })
      } catch {
        void stop(instance, apiError())
      }
    })
  }

  return {
    ...Object.fromEntries(methods.map((method) => [method, (params) => request(method, params)])),
    async dispose() {
      disposed = true
      clearIdle()
      for (const entry of settling.values()) {
        clearTimeout(entry.timer)
        entry.reject(apiError(503, 'MUSIC_PROVIDER_UNAVAILABLE'))
      }
      settling.clear()
      const retirement = worker
        ? stop(worker, apiError(503, 'MUSIC_PROVIDER_UNAVAILABLE'))
        : stopping
      if (retirement) {
        let timer
        try {
          await Promise.race([
            retirement,
            new Promise((resolve) => {
              timer = setTimeout(resolve, requestTimeoutMs)
            }),
          ])
        } finally {
          clearTimeout(timer)
        }
      }
    },
  }
}
