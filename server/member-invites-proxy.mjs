// Only the authenticated blog backend calls this internal service. No browser
// cookie, user-supplied URL or upstream error body crosses the service boundary.
export function createMemberInvitesProxy({ serviceUrl, adminKey, fetchInternal = fetch }) {
  const base = new URL(serviceUrl)
  if (base.protocol !== 'http:' || base.username || base.password || base.search || base.hash)
    throw new Error('Invalid member service URL')
  if (!/^[a-f0-9]{64}$/.test(adminKey)) throw new Error('Invalid member service key')
  return async (req, res, { path }) => {
    const id = path.match(/^\/api\/member-invites\/([a-f0-9]{32})$/)?.[1]
    const method = req.method
    const valid = id
      ? method === 'DELETE'
      : path === '/api/member-invites' && ['GET', 'POST'].includes(method)
    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    if (!valid) return json(404, { error: { code: 'NOT_FOUND', message: '接口不存在' } })
    // These commands have no input body. Drain at most a small, valid empty JSON object.
    if (method === 'POST') {
      let length = 0
      const chunks = []
      for await (const chunk of req) {
        length += chunk.length
        if (length > 2048)
          return json(413, { error: { code: 'BODY_TOO_LARGE', message: '请求内容过长' } })
        chunks.push(chunk)
      }
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)
          throw new Error()
      } catch {
        return json(400, { error: { code: 'INVALID_BODY', message: '请求格式不正确' } })
      }
    }
    try {
      const response = await fetchInternal(
        new URL('/internal/invites' + (id ? '/' + id : ''), base),
        {
          method,
          headers: { 'X-Ripple-Admin-Key': adminKey },
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        },
      )
      const data = await response.json()
      if (!response.ok)
        return json(response.status === 429 ? 429 : 503, {
          error: { code: 'MEMBERS_UNAVAILABLE', message: '访客服务暂时不可用，请稍后重试' },
        })
      // The private service returns a purpose-built invitation DTO, never credentials.
      return json(200, data)
    } catch {
      return json(503, {
        error: { code: 'MEMBERS_UNAVAILABLE', message: '访客服务暂时不可用，请稍后重试' },
      })
    }
  }
}
