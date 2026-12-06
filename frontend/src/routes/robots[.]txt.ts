import { createFileRoute } from '@tanstack/react-router'
import { getSiteUrl } from '~/lib/seo'

/** Search and answer-engine crawlers are welcome; server-function endpoints are not pages. */
const AI_CRAWLERS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended']

export const Route = createFileRoute('/robots.txt')({
  server: {
    handlers: {
      GET: async () => {
        const site = getSiteUrl()
        const body = [
          'User-agent: *',
          'Allow: /',
          'Disallow: /_serverFn/',
          '',
          ...AI_CRAWLERS.flatMap((ua) => [`User-agent: ${ua}`, 'Allow: /', 'Disallow: /_serverFn/', '']),
          `Sitemap: ${site}/sitemap.xml`,
          '',
        ].join('\n')
        return new Response(body, {
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        })
      },
    },
  },
})
