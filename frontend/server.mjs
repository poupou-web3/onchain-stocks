import { AsyncLocalStorage } from 'node:async_hooks'
import { fileURLToPath } from 'node:url'
import { serve } from 'srvx'
import { staticMiddleware } from 'srvx/static'

const ssrVisitorStorage = new AsyncLocalStorage()
globalThis.__STOCKCHAIN_GET_SSR_VISITOR__ = () => ssrVisitorStorage.getStore()

process.env.NODE_ENV ??= 'production'
const { default: app } = await import('./dist/server/server.js')
const serveStatic = staticMiddleware({
  dir: fileURLToPath(new URL('./dist/client/', import.meta.url)),
})
const apiBase = (process.env.API_INTERNAL_URL || process.env.VITE_API_URL || 'http://127.0.0.1:8080')
  .replace(/\/$/, '')
const configuredSiteUrl = (process.env.VITE_SITE_URL || process.env.SITE_URL || '').trim()
if (process.env.NODE_ENV === 'production' && (!configuredSiteUrl || configuredSiteUrl.includes('localhost'))) {
  console.warn(
    '[stockchain] WARNING: VITE_SITE_URL / SITE_URL is unset or points to localhost in production. Canonical and OG share-image URLs will default to localhost until VITE_SITE_URL is configured.',
  )
}

const MAX_PROXY_BODY_BYTES = 256 * 1024 // 256 KiB cap against POST body OOM DoS
const trustUpstreamProxy = process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1'

const PROXY_REQ_HEADERS = [
  'accept',
  'content-type',
  'cookie',
  'origin',
  'access-control-request-method',
  'access-control-request-headers',
  'payment-signature',
  'x-payment',
  'x-api-key',
  'x-turnstile-session',
  'x-turnstile-token',
  'mcp-session-id',
  'mcp-protocol-version',
]

const PROXY_RES_HEADERS = [
  'content-type',
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-expose-headers',
  'access-control-max-age',
  'vary',
  'retry-after',
  'payment-required',
  'payment-response',
  'set-cookie',
  'x-payment-response',
  'x-x402-bypass',
  'mcp-session-id',
  'mcp-protocol-version',
  'cache-control',
]

async function readBoundedBody(request, maxBytes) {
  const cl = Number(request.headers.get('content-length') || '0')
  if (Number.isFinite(cl) && cl > maxBytes) {
    return { tooLarge: true, body: undefined }
  }
  if (!request.body) {
    return { tooLarge: false, body: '' }
  }
  const reader = request.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return { tooLarge: true, body: undefined }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    merged.set(c, offset)
    offset += c.byteLength
  }
  return { tooLarge: false, body: merged }
}

function isBackendPath(pathname) {
  return (
    pathname.startsWith('/api/v1/') ||
    pathname === '/mcp' ||
    pathname === '/openapi.json' ||
    pathname === '/.well-known/x402.json' ||
    pathname === '/.well-known/agent-card.json'
  )
}

await serve({
  fetch: (request) => {
    const socketIp = request.runtime?.node?.req?.socket?.remoteAddress
    const ip =
      (trustUpstreamProxy
        ? request.headers.get('cf-connecting-ip')?.trim() ||
          request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
        : undefined) || socketIp
    const rawCountry = request.headers.get('cf-ipcountry')?.trim().toUpperCase()
    const country =
      rawCountry && rawCountry.length === 2 && rawCountry !== 'XX' ? rawCountry : undefined
    const userAgent = request.headers.get('user-agent')?.trim() || undefined
    return ssrVisitorStorage.run({ ip, country, userAgent }, () => app.fetch(request))
  },
  middleware: [
    async (request, next) => {
      const { pathname, search } = new URL(request.url)
      if (isBackendPath(pathname)) {
        if (pathname.startsWith('/api/v1/admin/')) {
          return new Response(null, { status: 404 })
        }
        const isAllowedPost =
          request.method === 'POST' &&
          (pathname.startsWith('/api/v1/uniswap/') ||
            pathname.startsWith('/api/v1/turnstile/') ||
            pathname.startsWith('/api/v1/agent/') ||
            pathname === '/mcp')
        const isAllowedDelete = request.method === 'DELETE' && pathname === '/mcp'
        const isOptions = request.method === 'OPTIONS'
        if (
          request.method !== 'GET' &&
          request.method !== 'HEAD' &&
          !isOptions &&
          !isAllowedPost &&
          !isAllowedDelete
        ) {
          return new Response(null, {
            status: 405,
            headers: { Allow: 'GET, HEAD, OPTIONS, POST, DELETE' },
          })
        }
        try {
          const headers = { Accept: 'application/json' }
          for (const key of PROXY_REQ_HEADERS) {
            const val = request.headers.get(key)
            if (val) headers[key] = val
          }
          // Only attach x-forwarded-for from the real socket peer (or append if behind a trusted proxy)
          const socketIp = request.runtime?.node?.req?.socket?.remoteAddress
          if (trustUpstreamProxy) {
            const incomingXff = request.headers.get('x-forwarded-for')
            if (incomingXff && socketIp) {
              headers['x-forwarded-for'] = `${incomingXff}, ${socketIp}`
            } else if (incomingXff) {
              headers['x-forwarded-for'] = incomingXff
            } else if (socketIp) {
              headers['x-forwarded-for'] = socketIp
            }
          } else if (socketIp) {
            headers['x-forwarded-for'] = socketIp
          }

          let body
          if (isAllowedPost) {
            const bounded = await readBoundedBody(request, MAX_PROXY_BODY_BYTES)
            if (bounded.tooLarge) {
              return Response.json(
                { error: `Request body exceeds ${MAX_PROXY_BODY_BYTES} byte limit` },
                { status: 413 },
              )
            }
            body = bounded.body
          }

          const upstream = await fetch(`${apiBase}${pathname}${search}`, {
            method: request.method,
            headers,
            body,
            redirect: 'error',
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]),
          })
          const outHeaders = new Headers()
          for (const key of PROXY_RES_HEADERS) {
            const val = upstream.headers.get(key)
            if (val) outHeaders.set(key, val)
          }
          if (!isOptions && !outHeaders.has('content-type')) {
            outHeaders.set('content-type', 'application/json')
          }
          return new Response(upstream.body, {
            status: upstream.status,
            headers: outHeaders,
          })
        } catch {
          return Response.json({ error: 'API unavailable' }, { status: 502 })
        }
      }
      const response = await serveStatic(request, next)
      if (
        response.headers.get('Content-Type') === 'application/octet-stream' &&
        pathname === '/manifest.webmanifest'
      ) {
        response.headers.set('Content-Type', 'application/manifest+json')
      }
      return response
    },
  ],
}).ready()
