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

await serve({
  fetch: app.fetch,
  middleware: [
    async (request, next) => {
      const { pathname, search } = new URL(request.url)
      if (pathname.startsWith('/api/v1/')) {
        if (pathname.startsWith('/api/v1/admin/')) {
          return new Response(null, { status: 404 })
        }
        const isUniswapPost =
          pathname.startsWith('/api/v1/uniswap/') && request.method === 'POST'
        if (request.method !== 'GET' && request.method !== 'HEAD' && !isUniswapPost) {
          return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
        }
        try {
          const headers = { Accept: 'application/json' }
          let body = undefined
          if (isUniswapPost) {
            headers['Content-Type'] = 'application/json'
            body = await request.text()
          }
          const upstream = await fetch(`${apiBase}${pathname}${search}`, {
            method: request.method,
            headers,
            body,
            redirect: 'error',
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
          })
          return new Response(upstream.body, {
            status: upstream.status,
            headers: { 'Content-Type': upstream.headers.get('Content-Type') || 'application/json' },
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
