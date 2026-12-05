import { parentPort } from 'node:worker_threads'

const allowedMethods = new Set([
  'login_qr_key',
  'login_qr_create',
  'login_qr_check',
  'login_status',
  'user_playlist',
  'playlist_track_all',
  'song_url_v1',
  'logout',
])

// These are worker-local settings. Never put account credentials in worker argv/env.
process.env.ENABLE_GENERAL_UNBLOCK = 'false'
process.env.ENABLE_PROXY = 'false'
process.env.ENABLE_RANDOM_CN_IP = 'false'
let apiPromise

parentPort.on('message', async (message) => {
  const { id, method, params } = message || {}
  if (!Number.isSafeInteger(id)) return
  if (
    !allowedMethods.has(method) ||
    !params ||
    typeof params !== 'object' ||
    Array.isArray(params)
  ) {
    parentPort.postMessage({
      id,
      ok: false,
      error: { status: 400, code: 'MUSIC_INVALID_OPERATION' },
    })
    return
  }
  try {
    apiPromise ||= import('@neteasecloudmusicapienhanced/api').then(
      (module) => module.default || module,
    )
    const api = await apiPromise
    const response = await api[method]({
      ...params,
      crypto: method === 'song_url_v1' ? 'eapi' : 'weapi',
      domain: 'https://music.163.com',
      unblock: 'false',
      proxy: '',
      realIP: '',
      randomCNIP: false,
    })
    parentPort.postMessage({ id, ok: true, response })
  } catch (error) {
    const unauthorized = Number(error?.body?.code) === 301 || error?.status === 401
    // Do not serialize upstream Error objects, bodies, stack traces or cookies.
    parentPort.postMessage({
      id,
      ok: false,
      error: {
        status: unauthorized ? 401 : 502,
        code: unauthorized ? 'MUSIC_LOGIN_REQUIRED' : 'MUSIC_UPSTREAM_FAILED',
      },
    })
  }
})
