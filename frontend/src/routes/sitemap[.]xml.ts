import { createFileRoute } from '@tanstack/react-router'
import { fetchIssuers, fetchSitemapData } from '~/lib/api'
import { getSiteUrlFromRequest } from '~/lib/seo'

const FALLBACK_CHAINS = ['base', 'robinhood', 'solana', 'ethereum', 'bsc', 'hedera', 'xlayer', 'ink', 'hyperevm', 'ton']

function url(loc: string, changefreq: string, priority: string, lastmod?: string) {
  return `<url><loc>${loc}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}<changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`
}

export const Route = createFileRoute('/sitemap.xml')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const site = getSiteUrlFromRequest(request)
        let chains = FALLBACK_CHAINS
        let tickers: Array<{ ticker: string; updated_at: string }> = []
        let issuers: string[] = []
        const [sitemap, issuerList] = await Promise.allSettled([fetchSitemapData(), fetchIssuers()])
        if (sitemap.status === 'fulfilled') {
          chains = sitemap.value.chains
          tickers = sitemap.value.tickers
        }
        if (issuerList.status === 'fulfilled') {
          issuers = issuerList.value.filter((i) => i.status !== 'terminated').map((i) => i.id)
        }

        const lastmod = (iso: string) => {
          const d = new Date(iso)
          return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
        }

        const urls: string[] = [
          url(`${site}/`, 'hourly', '1.0'),
          url(`${site}/trade`, 'hourly', '0.95'),
          url(`${site}/guides/how-to-trade-stocks-on-chain`, 'daily', '0.9'),
          url(`${site}/agents`, 'daily', '0.9'),
          url(`${site}/chains`, 'hourly', '0.9'),
          url(`${site}/compare`, 'daily', '0.7'),
          url(`${site}/issuers`, 'weekly', '0.9'),
          url(`${site}/methodology`, 'monthly', '0.6'),
          ...chains.map((c) => url(`${site}/chains/${encodeURIComponent(c)}`, 'hourly', '0.8')),
          ...issuers.map((i) => url(`${site}/issuers/${encodeURIComponent(i)}`, 'weekly', '0.7')),
          ...tickers.map((t) => url(`${site}/stocks/${encodeURIComponent(t.ticker)}`, 'hourly', '0.85', lastmod(t.updated_at))),
        ]

        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`
        return new Response(xml, {
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, max-age=300',
          },
        })
      },
    },
  },
})
