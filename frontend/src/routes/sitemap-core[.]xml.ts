import { createFileRoute } from '@tanstack/react-router'
import { getSiteUrlFromRequest } from '~/lib/seo'
import { formatLastmod, loadSitemapPartition, sitemapUrlEntry } from '~/lib/sitemap'

export const Route = createFileRoute('/sitemap-core.xml')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const site = getSiteUrlFromRequest(request)
        const { chains, issuers, liquidTickers } = await loadSitemapPartition()

        const urls: string[] = [
          sitemapUrlEntry(`${site}/`, 'hourly', '1.0'),
          sitemapUrlEntry(`${site}/trade`, 'hourly', '0.95'),
          sitemapUrlEntry(`${site}/guides/how-to-trade-stocks-on-chain`, 'daily', '0.9'),
          sitemapUrlEntry(`${site}/agents`, 'daily', '0.9'),
          sitemapUrlEntry(`${site}/chains`, 'hourly', '0.9'),
          sitemapUrlEntry(`${site}/compare`, 'daily', '0.7'),
          sitemapUrlEntry(`${site}/issuers`, 'weekly', '0.9'),
          sitemapUrlEntry(`${site}/methodology`, 'monthly', '0.6'),
          ...chains.map((c) => sitemapUrlEntry(`${site}/chains/${encodeURIComponent(c)}`, 'hourly', '0.8')),
          ...issuers.map((i) => sitemapUrlEntry(`${site}/issuers/${encodeURIComponent(i)}`, 'weekly', '0.7')),
          ...liquidTickers.map((t) =>
            sitemapUrlEntry(
              `${site}/stocks/${encodeURIComponent(t.ticker)}`,
              'hourly',
              '0.85',
              formatLastmod(t.updated_at),
            ),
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
