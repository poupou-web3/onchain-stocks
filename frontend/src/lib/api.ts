import type {
  ChainDetailResponse,
  ChainSummary,
  CompareResponse,
  DecisionResult,
  HealthResponse,
  IssuerRecord,
  MarketSnapshotPoint,
  StockDetailResponse,
  StocksListResponse,
} from './types'

export function getApiBaseUrl(path = ''): string {
  if (typeof window === 'undefined') {
    const apiBase =
      process.env.API_INTERNAL_URL ||
      process.env.VITE_API_URL ||
      'http://127.0.0.1:8080'
    if (path.startsWith('/api/v1/uniswap/') || path.startsWith('/api/v1/turnstile/')) {
      return (process.env.TRADE_API_URL || apiBase).replace(/\/$/, '')
    }
    if (
      path === '/mcp' ||
      path.startsWith('/api/v1/agent/') ||
      path.startsWith('/api/v1/hedera/')
    ) {
      return (process.env.AGENT_API_URL || apiBase).replace(/\/$/, '')
    }
    return apiBase.replace(/\/$/, '')
  }
  return (
    (import.meta.env.VITE_API_URL as string | undefined) ||
    window.location.origin
  ).replace(/\/$/, '')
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

function getSsrVisitorContext(): SsrVisitorContext | undefined {
  const getter = (
    globalThis as { __STOCKCHAIN_GET_SSR_VISITOR__?: () => SsrVisitorContext | undefined }
  ).__STOCKCHAIN_GET_SSR_VISITOR__
  return typeof getter === 'function' ? getter() : undefined
}

export function getServerApiHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json', ...extra }
  if (typeof window === 'undefined') {
    const secret = process.env.ORIGIN_SHARED_SECRET?.trim()
    if (secret) {
      headers['x-origin-secret'] = secret
    }
    const visitor = getSsrVisitorContext()
    if (visitor?.ip) {
      headers['cf-connecting-ip'] = visitor.ip
      headers['x-forwarded-for'] = visitor.ip
    }
    if (visitor?.country) {
      headers['cf-ipcountry'] = visitor.country
      headers['x-visitor-country'] = visitor.country
    }
    if (visitor?.refererHost) headers['x-visitor-referer-host'] = visitor.refererHost
    if (visitor?.asn) headers['x-visitor-asn'] = visitor.asn
    if (visitor?.asOrg) headers['x-visitor-as-org'] = visitor.asOrg
    if (visitor?.secFetchMode) headers['x-visitor-sec-fetch-mode'] = visitor.secFetchMode
    if (visitor?.secFetchDest) headers['x-visitor-sec-fetch-dest'] = visitor.secFetchDest
    if (visitor?.cfBotScore) headers['x-visitor-bot-score'] = visitor.cfBotScore
    if (visitor?.verifiedBot) headers['x-visitor-verified-bot'] = visitor.verifiedBot
    if (visitor?.utmSource) headers['x-visitor-utm-source'] = visitor.utmSource
    if (visitor?.utmMedium) headers['x-visitor-utm-medium'] = visitor.utmMedium
    if (visitor?.utmCampaign) headers['x-visitor-utm-campaign'] = visitor.utmCampaign
    if (visitor?.userAgent) {
      headers['user-agent'] = visitor.userAgent
    }
    headers['x-stockchain-caller'] = 'web_ssr'
  }
  return headers
}

export class ApiHttpError extends Error {
  constructor(public readonly status: number, path: string) {
    super(`API ${status} for ${path}`)
  }
}

async function apiGet<T>(path: string, params?: Record<string, string | number | boolean | undefined>): Promise<T> {
  const url = new URL(`${getApiBaseUrl(path)}${path}`)
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== '' && value !== false) {
        url.searchParams.set(key, String(value))
      }
    }
  }
  const resp = await fetch(url.toString(), {
    headers: getServerApiHeaders(),
    signal: AbortSignal.timeout(10_000),
  })
  if (!resp.ok) {
    throw new ApiHttpError(resp.status, path)
  }
  return resp.json() as Promise<T>
}

export async function fetchChains(includeInactive = false): Promise<ChainSummary[]> {
  const data = await apiGet<{ chains: ChainSummary[] }>('/api/v1/chains', {
    include_inactive: includeInactive || undefined,
  })
  return data.chains
}

export async function fetchChainDetail(slug: string): Promise<ChainDetailResponse> {
  return apiGet<ChainDetailResponse>(`/api/v1/chains/${encodeURIComponent(slug)}`)
}

export interface StocksFilterParams {
  q?: string
  tickers?: string
  chain?: string
  issuer?: string
  dividend_mode?: string
  only_multi_chain?: boolean
  only_with_liquidity?: boolean
  min_tvl?: number
  sort?: string
  order?: 'asc' | 'desc'
  page?: number
  limit?: number
}

export async function fetchStocks(params: StocksFilterParams = {}): Promise<StocksListResponse> {
  return apiGet<StocksListResponse>('/api/v1/stocks', { ...params })
}

export async function fetchStockDetail(ticker: string): Promise<StockDetailResponse> {
  return apiGet<StockDetailResponse>(`/api/v1/stocks/${encodeURIComponent(ticker.toUpperCase())}`)
}

export async function fetchStockHistory(ticker: string): Promise<MarketSnapshotPoint[]> {
  return apiGet(`/api/v1/stocks/${encodeURIComponent(ticker.toUpperCase())}/history`)
}

export async function fetchStockDecision(
  ticker: string,
  params: {
    order_size_usd: number
    prefer_no_kyc: boolean
    dividend_pref: string
    jurisdiction: string
  },
): Promise<DecisionResult> {
  return apiGet<DecisionResult>(
    `/api/v1/stocks/${encodeURIComponent(ticker.toUpperCase())}/decision`,
    params,
  )
}

export async function fetchCompare(tickers: string[], orderSizeUsd: number): Promise<CompareResponse> {
  return apiGet<CompareResponse>('/api/v1/compare', {
    tickers: tickers.join(','),
    order_size_usd: orderSizeUsd,
  })
}

export async function fetchIssuers(): Promise<IssuerRecord[]> {
  const data = await apiGet<{ issuers: IssuerRecord[] }>('/api/v1/issuers')
  return data.issuers
}

export async function fetchHealth(): Promise<HealthResponse> {
  return apiGet<HealthResponse>('/api/v1/health')
}

export async function fetchSitemapData(): Promise<{
  chains: string[]
  tickers: Array<{ ticker: string; updated_at: string; has_liquidity?: boolean }>
}> {
  return apiGet('/api/v1/sitemap-data')
}
