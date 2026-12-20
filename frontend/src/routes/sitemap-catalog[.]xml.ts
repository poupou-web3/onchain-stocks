import { createFileRoute } from '@tanstack/react-router'
import { getSiteUrlFromRequest } from '~/lib/seo'
import { loadSitemapPartition, sitemapUrlEntry } from '~/lib/sitemap'

export const Route = createFileRoute('/sitemap-catalog.xml')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const site = getSiteUrlFromRequest(request)
        const { catalogTickers } = await loadSitemapPartition()

        // Intentionally omit <lastmod> so hourly sync ticks don't cause unnecessary recrawls of $0-liquidity pages.
        const urls = catalogTickers.map((t) =>
          sitemapUrlEntry(`${site}/stocks/${encodeURIComponent(t.ticker)}`, 'weekly', '0.4'),
        )

        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`
        return new Response(xml, {
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        })
      },
    },
  },
})
