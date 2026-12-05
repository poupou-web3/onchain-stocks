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
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
        }
        try {
          const upstream = await fetch(`${apiBase}${pathname}${search}`, {
            method: request.method,
            headers: { Accept: 'application/json' },
            redirect: 'error',
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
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
