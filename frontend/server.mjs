import { fileURLToPath } from 'node:url'
import { serve } from 'srvx'
import { staticMiddleware } from 'srvx/static'

process.env.NODE_ENV ??= 'production'
const { default: app } = await import('./dist/server/server.js')
const serveStatic = staticMiddleware({
  dir: fileURLToPath(new URL('./dist/client/', import.meta.url)),
})
const apiBase = (process.env.API_INTERNAL_URL || process.env.VITE_API_URL || 'http://127.0.0.1:8080')
  .replace(/\/$/, '')

const PROXY_REQ_HEADERS = [
  'accept',
  'content-type',
  'payment-signature',
  'x-payment',
  'x-api-key',
  'mcp-session-id',
  'mcp-protocol-version',
  'x-forwarded-for',
]

const PROXY_RES_HEADERS = [
  'content-type',
  'payment-required',
  'payment-response',
  'x-payment-response',
  'x-x402-bypass',
  'mcp-session-id',
  'mcp-protocol-version',
  'cache-control',
]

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
  fetch: app.fetch,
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
            pathname.startsWith('/api/v1/agent/') ||
            pathname === '/mcp')
        const isAllowedDelete = request.method === 'DELETE' && pathname === '/mcp'
        if (
          request.method !== 'GET' &&
          request.method !== 'HEAD' &&
          !isAllowedPost &&
          !isAllowedDelete
        ) {
          return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST' } })
        }
        try {
          const headers = { Accept: 'application/json' }
          for (const key of PROXY_REQ_HEADERS) {
            const val = request.headers.get(key)
            if (val) headers[key] = val
          }
          const body = isAllowedPost ? await request.text() : undefined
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
          if (!outHeaders.has('content-type')) {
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
