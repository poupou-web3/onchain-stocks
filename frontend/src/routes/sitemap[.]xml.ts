import { createFileRoute } from '@tanstack/react-router'
import { getSiteUrlFromRequest } from '~/lib/seo'
import { sitemapIndexEntry } from '~/lib/sitemap'

export const Route = createFileRoute('/sitemap.xml')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const site = getSiteUrlFromRequest(request)
        const xml = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
          sitemapIndexEntry(`${site}/sitemap-core.xml`),
          sitemapIndexEntry(`${site}/sitemap-catalog.xml`),
          '</sitemapindex>',
        ].join('\n')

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
