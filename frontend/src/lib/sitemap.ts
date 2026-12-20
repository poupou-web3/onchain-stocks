import { fetchIssuers, fetchSitemapData, fetchStocks } from './api'

export const FALLBACK_CHAINS = [
  'base',
  'robinhood',
  'solana',
  'ethereum',
  'bsc',
  'hedera',
  'xlayer',
  'ink',
  'hyperevm',
  'ton',
]

export interface SitemapTicker {
  ticker: string
  updated_at: string
  has_liquidity?: boolean
}

export interface SitemapPartition {
  chains: string[]
  issuers: string[]
  liquidTickers: SitemapTicker[]
  catalogTickers: SitemapTicker[]
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function formatLastmod(iso: string): string | undefined {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

export function sitemapUrlEntry(
  loc: string,
  changefreq: string,
  priority: string,
  lastmod?: string,
): string {
  return `<url><loc>${escapeXml(loc)}</loc>${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ''}<changefreq>${escapeXml(changefreq)}</changefreq><priority>${escapeXml(priority)}</priority></url>`
}

export function sitemapIndexEntry(loc: string, lastmod?: string): string {
  return `<sitemap><loc>${escapeXml(loc)}</loc>${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ''}</sitemap>`
}

export async function loadSitemapPartition(): Promise<SitemapPartition> {
  let chains = FALLBACK_CHAINS
  let tickers: SitemapTicker[] = []
  let issuers: string[] = []

  const [sitemap, issuerList] = await Promise.allSettled([fetchSitemapData(), fetchIssuers()])
  if (sitemap.status === 'fulfilled') {
    chains = sitemap.value.chains
    tickers = sitemap.value.tickers
  }
  if (issuerList.status === 'fulfilled') {
    issuers = issuerList.value.filter((i) => i.status !== 'terminated').map((i) => i.id)
  }

  const hasFlag = tickers.length > 0 && tickers.every((t) => typeof t.has_liquidity === 'boolean')
  if (hasFlag) {
    return {
      chains,
      issuers,
      liquidTickers: tickers.filter((t) => t.has_liquidity),
      catalogTickers: tickers.filter((t) => !t.has_liquidity),
    }
  }

  // Fallback before the backend deploys the additive `has_liquidity` field.
  const liquidSet = new Set<string>()
  try {
    const res = await fetchStocks({ only_with_liquidity: true, limit: 500 })
    for (const item of res.items) {
      if (item.total_all_tvl_usd > 0) liquidSet.add(item.ticker.toUpperCase())
    }
  } catch {
    // If the fallback call fails, treat all tickers as catalog to avoid dropping URLs.
  }

  return {
    chains,
    issuers,
    liquidTickers: tickers.filter((t) => liquidSet.has(t.ticker.toUpperCase())),
    catalogTickers: tickers.filter((t) => !liquidSet.has(t.ticker.toUpperCase())),
  }
}
