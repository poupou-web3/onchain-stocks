import { AsyncLocalStorage } from 'node:async_hooks'
import handler from '@tanstack/react-start/server-entry'

export interface WorkerEnv {
  API_INTERNAL_URL?: string
  TRADE_API_URL?: string
  AGENT_API_URL?: string
  ORIGIN_SHARED_SECRET?: string
  SITE_URL?: string
  VITE_SITE_URL?: string
}

interface SsrVisitorContext {
  ip?: string
  country?: string
  userAgent?: string
}

type CfRequest = Request & { cf?: { country?: unknown } }

const ssrVisitorStorage = new AsyncLocalStorage<SsrVisitorContext>()
;(globalThis as Record<string, unknown>).__STOCKCHAIN_GET_SSR_VISITOR__ = () =>
  ssrVisitorStorage.getStore()

function extractCountry(request: Request): string | undefined {
  const fromHeader = request.headers.get('cf-ipcountry')?.trim().toUpperCase()
  if (fromHeader && fromHeader.length === 2 && fromHeader !== 'XX') {
    return fromHeader
  }
  const cfCountry = (request as CfRequest).cf?.country
  if (typeof cfCountry === 'string') {
    const normalized = cfCountry.trim().toUpperCase()
    if (normalized.length === 2 && normalized !== 'XX') {
      return normalized
    }
  }
  return undefined
}

function extractVisitorContext(request: Request): SsrVisitorContext {
  const ip =
    request.headers.get('cf-connecting-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    undefined
  const country = extractCountry(request)
  const userAgent = request.headers.get('user-agent')?.trim() || undefined
  return { ip, country, userAgent }
}

const MAX_PROXY_BODY_BYTES = 256 * 1024

const PROXY_REQ_HEADERS = [
  'accept',
  'content-type',
  'cookie',
  'origin',
  'referer',
  'access-control-request-method',
  'access-control-request-headers',
  'payment-signature',
  'x-payment',
  'x-api-key',
  'x-turnstile-session',
  'x-turnstile-token',
  'mcp-session-id',
  'mcp-protocol-version',
  'cf-connecting-ip',
  'cf-ipcountry',
  'x-forwarded-for',
  'user-agent',
]

const PROXY_RES_HEADERS = [
  'content-type',
  'cache-control',
  'link',
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-expose-headers',
  'access-control-max-age',
  'vary',
  'retry-after',
  'payment-required',
  'payment-response',
  'x-payment-response',
  'x-x402-bypass',
  'mcp-session-id',
  'mcp-protocol-version',
]

function isBackendPath(pathname: string): boolean {
  return (
    pathname.startsWith('/api/v1/') ||
    pathname === '/mcp' ||
    pathname === '/openapi.json' ||
    pathname.startsWith('/.well-known/') ||
    pathname === '/readyz' ||
    pathname === '/livez'
  )
}

function selectUpstreamBase(pathname: string, env: WorkerEnv): string | null {
  const apiBase = env.API_INTERNAL_URL?.trim().replace(/\/$/, '') || ''
  const tradeBase = env.TRADE_API_URL?.trim().replace(/\/$/, '') || apiBase
  const agentBase = env.AGENT_API_URL?.trim().replace(/\/$/, '') || apiBase

  if (pathname.startsWith('/api/v1/uniswap/') || pathname.startsWith('/api/v1/turnstile/')) {
    return tradeBase || null
  }
  if (
    pathname === '/mcp' ||
    pathname.startsWith('/api/v1/agent/') ||
    pathname.startsWith('/api/v1/hedera/')
  ) {
    return agentBase || null
  }
  return apiBase || null
}

function syncProcessEnv(env: WorkerEnv): void {
  const keys: Array<keyof WorkerEnv> = [
    'API_INTERNAL_URL',
    'TRADE_API_URL',
    'AGENT_API_URL',
    'ORIGIN_SHARED_SECRET',
    'SITE_URL',
    'VITE_SITE_URL',
  ]
  for (const key of keys) {
    const val = env[key]
    if (typeof val === 'string' && val.length > 0) {
      process.env[key] = val
    }
  }
}

async function proxyToBackend(request: Request, env: WorkerEnv): Promise<Response> {
  const { pathname, search } = new URL(request.url)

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
  const isAllowedOptions = request.method === 'OPTIONS'

  if (
    request.method !== 'GET' &&
    request.method !== 'HEAD' &&
    !isAllowedPost &&
    !isAllowedDelete &&
    !isAllowedOptions
  ) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST, OPTIONS' } })
  }

  const upstreamBase = selectUpstreamBase(pathname, env)
  if (!upstreamBase) {
    return Response.json({ error: 'Upstream API not configured' }, { status: 503 })
  }

  const headers = new Headers({ Accept: 'application/json' })
  for (const key of PROXY_REQ_HEADERS) {
    const val = request.headers.get(key)
    if (val) headers.set(key, val)
  }

  const cfIp = request.headers.get('cf-connecting-ip')
  if (cfIp) {
    headers.set('x-forwarded-for', cfIp)
  }
  const country = extractCountry(request)
  if (country) {
    headers.set('cf-ipcountry', country)
    headers.set('x-visitor-country', country)
  } else {
    headers.delete('x-visitor-country')
  }
  if (env.ORIGIN_SHARED_SECRET) {
    headers.set('x-origin-secret', env.ORIGIN_SHARED_SECRET)
  }
  if (request.headers.has('origin') || request.headers.has('referer')) {
    headers.set('x-stockchain-caller', 'web_browser')
  } else {
    headers.set('x-stockchain-caller', 'direct_api')
  }

  try {
    let body: ArrayBuffer | undefined
    if (isAllowedPost) {
      const contentLen = Number(request.headers.get('content-length') || 0)
      if (contentLen > MAX_PROXY_BODY_BYTES) {
        return Response.json({ error: 'Request body too large' }, { status: 413 })
      }
      body = await request.arrayBuffer()
      if (body.byteLength > MAX_PROXY_BODY_BYTES) {
        return Response.json({ error: 'Request body too large' }, { status: 413 })
      }
    }
    const upstream = await fetch(`${upstreamBase}${pathname}${search}`, {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(25_000),
    })

    if (upstream.status >= 300 && upstream.status < 400) {
      return Response.json({ error: 'Unexpected upstream redirect' }, { status: 502 })
    }

    const outHeaders = new Headers()
    for (const key of PROXY_RES_HEADERS) {
      const val = upstream.headers.get(key)
      if (val) outHeaders.set(key, val)
    }

    const setCookies =
      typeof upstream.headers.getSetCookie === 'function'
        ? upstream.headers.getSetCookie()
        : []
    for (const cookie of setCookies) {
      outHeaders.append('set-cookie', cookie)
    }
    if (setCookies.length === 0) {
      const singleCookie = upstream.headers.get('set-cookie')
      if (singleCookie) outHeaders.append('set-cookie', singleCookie)
    }

    if (!outHeaders.has('content-type') && upstream.status !== 204) {
      outHeaders.set('content-type', 'application/json')
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    })
  } catch (err) {
    console.error('[stockchain-worker] proxy error', pathname, err)
    return Response.json({ error: 'API unavailable' }, { status: 502 })
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    syncProcessEnv(env)
    const { pathname } = new URL(request.url)

    if (isBackendPath(pathname)) {
      return proxyToBackend(request, env)
    }

    const visitor = extractVisitorContext(request)
    return ssrVisitorStorage.run(visitor, () => handler.fetch(request))
  },
}
