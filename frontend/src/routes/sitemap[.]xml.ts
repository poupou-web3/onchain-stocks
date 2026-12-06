import { createFileRoute } from '@tanstack/react-router'
import { fetchSitemapData } from '~/lib/api'
import { getSiteUrl } from '~/lib/seo'

export const Route = createFileRoute('/sitemap.xml')({
  server: {
    handlers: {
      GET: async () => {
        const site = getSiteUrl()
        let chains: string[] = [
          'base',
          'robinhood',
          'solana',
          'ethereum',
          'bsc',
          'xlayer',
          'ink',
          'hyperevm',
          'ton',
          'hedera',
        ]
        let tickers: Array<{ ticker: string; updated_at: string }> = []
        try {
          const data = await fetchSitemapData()
          chains = data.chains
          tickers = data.tickers
        } catch {
          // Graceful fallback if API is warming up
        }

        const urls: string[] = [
          `<url><loc>${site}/</loc><changefreq>hourly</changefreq><priority>1.0</priority></url>`,
          `<url><loc>${site}/trade</loc><changefreq>hourly</changefreq><priority>0.95</priority></url>`,
          `<url><loc>${site}/agents</loc><changefreq>daily</changefreq><priority>0.9</priority></url>`,
          `<url><loc>${site}/compare</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`,
          `<url><loc>${site}/issuers</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>`,
          ...chains.map(
            (c) =>
              `<url><loc>${site}/chains/${encodeURIComponent(c)}</loc><changefreq>hourly</changefreq><priority>0.9</priority></url>`,
          ),
          ...tickers.map(
            (t) =>
              `<url><loc>${site}/stocks/${encodeURIComponent(t.ticker)}</loc><lastmod>${new Date(t.updated_at).toISOString()}</lastmod><changefreq>hourly</changefreq><priority>0.85</priority></url>`,
          ),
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
