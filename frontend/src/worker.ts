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
  refererHost?: string
  utmSource?: string
  utmMedium?: string
  utmCampaign?: string
  asn?: string
  asOrg?: string
  secFetchMode?: string
  secFetchDest?: string
  cfBotScore?: string
  verifiedBot?: string
}

type CfRequest = Request & {
  cf?: {
    country?: unknown
    asn?: unknown
    asOrganization?: unknown
    botManagement?: {
      score?: unknown
      verifiedBot?: unknown
    }
  }
}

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

function cleanTag(raw: string | null | undefined, maxLen = 48): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return undefined
  const safe = trimmed.replace(/[^a-z0-9._ -]/g, '').slice(0, maxLen).trim()
  return safe || undefined
}

function extractRefererHost(request: Request): string | undefined {
  const raw = request.headers.get('referer')?.trim()
  if (!raw) return undefined
  try {
    const reqHost = new URL(request.url).hostname.toLowerCase().replace(/^www\./, '')
    const refHost = new URL(raw).hostname.toLowerCase().replace(/^www\./, '')
    if (!refHost || refHost === reqHost) return undefined
    return refHost.slice(0, 80)
  } catch {
    return undefined
  }
}

function extractAsn(request: Request): string | undefined {
  const raw = (request as CfRequest).cf?.asn
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return String(raw)
  if (typeof raw === 'string' && /^\d{1,10}$/.test(raw.trim())) return raw.trim()
  return undefined
}

function extractAsOrg(request: Request): string | undefined {
  const raw = (request as CfRequest).cf?.asOrganization
  if (typeof raw !== 'string') return undefined
  const safe = raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 64)
  return safe || undefined
}

function extractVisitorContext(request: Request): SsrVisitorContext {
  const ip =
    request.headers.get('cf-connecting-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    undefined
  const country = extractCountry(request)
  const userAgent = request.headers.get('user-agent')?.trim() || undefined
  const refererHost = extractRefererHost(request)
  const asn = extractAsn(request)
  const asOrg = extractAsOrg(request)
  const secFetchMode = cleanTag(request.headers.get('sec-fetch-mode'), 24)
  const secFetchDest = cleanTag(request.headers.get('sec-fetch-dest'), 24)
  const bm = (request as CfRequest).cf?.botManagement
  const cfBotScore =
    typeof bm?.score === 'number' && Number.isInteger(bm.score) && bm.score >= 1 && bm.score <= 99
      ? String(bm.score)
      : undefined
  const verifiedBot =
    typeof bm?.verifiedBot === 'boolean' ? (bm.verifiedBot ? 'true' : 'false') : undefined
  let utmSource: string | undefined
  let utmMedium: string | undefined
  let utmCampaign: string | undefined
  try {
    const sp = new URL(request.url).searchParams
    utmSource = cleanTag(sp.get('utm_source'))
    utmMedium = cleanTag(sp.get('utm_medium'))
    utmCampaign = cleanTag(sp.get('utm_campaign'))
  } catch {
    // ignore malformed URL
  }
  return {
    ip,
    country,
    userAgent,
    refererHost,
    utmSource,
    utmMedium,
    utmCampaign,
    asn,
    asOrg,
    secFetchMode,
    secFetchDest,
    cfBotScore,
    verifiedBot,
  }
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
  'x-cache',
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
  const setOrDelete = (name: string, val?: string) => {
    if (val) headers.set(name, val)
    else headers.delete(name)
  }
  const visitor = extractVisitorContext(request)
  if (visitor.country) {
    headers.set('cf-ipcountry', visitor.country)
  }
  setOrDelete('x-visitor-country', visitor.country)
  setOrDelete('x-visitor-referer-host', visitor.refererHost)
  setOrDelete('x-visitor-asn', visitor.asn)
  setOrDelete('x-visitor-as-org', visitor.asOrg)
  setOrDelete('x-visitor-sec-fetch-mode', visitor.secFetchMode)
  setOrDelete('x-visitor-sec-fetch-dest', visitor.secFetchDest)
  setOrDelete('x-visitor-bot-score', visitor.cfBotScore)
  setOrDelete('x-visitor-verified-bot', visitor.verifiedBot)
  setOrDelete('x-visitor-utm-source', visitor.utmSource)
  setOrDelete('x-visitor-utm-medium', visitor.utmMedium)
  setOrDelete('x-visitor-utm-campaign', visitor.utmCampaign)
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

function getWwwRedirectResponse(request: Request, env: WorkerEnv): Response | null {
  const url = new URL(request.url)
  const hostname = url.hostname.toLowerCase()
  if (!hostname.startsWith('www.')) return null

  const configured = (env.SITE_URL || env.VITE_SITE_URL || 'https://stocks.0nchain.dev').trim()
  let canonical: URL
  try {
    canonical = new URL(configured)
  } catch {
    return null
  }
  const canonicalHost = canonical.hostname.toLowerCase()
  if (hostname !== `www.${canonicalHost}`) return null

  const target = new URL(`${url.pathname}${url.search}`, canonical.origin)
  return new Response(null, {
    status: request.method === 'GET' || request.method === 'HEAD' ? 301 : 308,
    headers: {
      Location: target.toString(),
      'Cache-Control': 'public, max-age=3600',
    },
  })
}

interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void
}

interface CfCache {
  match(request: Request): Promise<Response | undefined>
  put(request: Request, response: Response): Promise<void>
}

function getEdgeCache(): CfCache | null {
  const g = globalThis as { caches?: { default?: CfCache } }
  return g.caches?.default ?? null
}

function buildSsrCacheKey(request: Request): Request {
  const url = new URL(request.url)
  for (const key of [...url.searchParams.keys()]) {
    const lower = key.toLowerCase()
    if (lower.startsWith('utm_') || lower === 'fbclid' || lower === 'gclid') {
      url.searchParams.delete(key)
    }
  }
  return new Request(url.toString(), { method: 'GET' })
}

function shouldCheckSsrCache(request: Request, pathname: string): boolean {
  if (request.method !== 'GET') return false
  if (pathname.startsWith('/_serverFn/')) return false
  if (request.headers.has('authorization') || request.headers.has('cookie')) return false
  return true
}

function isCacheableHtmlResponse(response: Response): boolean {
  if (response.status !== 200) return false
  const contentType = (response.headers.get('content-type') || '').toLowerCase()
  if (!contentType.includes('text/html')) return false
  if (response.headers.has('set-cookie')) return false
  const cc = (response.headers.get('cache-control') || '').toLowerCase()
  if (cc.includes('no-store') || cc.includes('private')) return false
  return true
}

function withResponseHeader(response: Response, name: string, value: string): Response {
  const headers = new Headers(response.headers)
  headers.set(name, value)
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function getSsrCacheControl(pathname: string): string {
  if (pathname === '/methodology') {
    return 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800'
  }
  if (
    pathname === '/chains' ||
    pathname === '/issuers' ||
    pathname.startsWith('/issuers/') ||
    pathname.startsWith('/guides/')
  ) {
    return 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600'
  }
  return 'public, max-age=120, s-maxage=300, stale-while-revalidate=900'
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx?: WorkerExecutionContext): Promise<Response> {
    syncProcessEnv(env)
    const redirect = getWwwRedirectResponse(request, env)
    if (redirect) {
      return redirect
    }
    const { pathname } = new URL(request.url)

    if (isBackendPath(pathname)) {
      return proxyToBackend(request, env)
    }

    const edgeCache = getEdgeCache()
    const canCache = Boolean(edgeCache) && shouldCheckSsrCache(request, pathname)
    const cacheKey = canCache ? buildSsrCacheKey(request) : null

    if (edgeCache && cacheKey) {
      try {
        const cached = await edgeCache.match(cacheKey)
        if (cached) {
          return withResponseHeader(cached, 'x-ssr-cache', 'HIT')
        }
      } catch {
        // Fall through to live SSR on cache lookup failure
      }
    }

    const visitor = extractVisitorContext(request)
    const response = await ssrVisitorStorage.run(visitor, () => handler.fetch(request))

    if (response.status === 404) {
      return withResponseHeader(response, 'X-Robots-Tag', 'noindex, nofollow')
    }

    if (edgeCache && cacheKey && isCacheableHtmlResponse(response)) {
      const headers = new Headers(response.headers)
      headers.set('Cache-Control', getSsrCacheControl(pathname))
      headers.set('x-ssr-cache', 'MISS')
      const out = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
      const putPromise = edgeCache.put(cacheKey, out.clone()).catch(() => {})
      if (ctx) ctx.waitUntil(putPromise)
      return out
    }

    return response
  },
}
