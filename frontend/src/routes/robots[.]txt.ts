import { createFileRoute } from '@tanstack/react-router'
import { getSiteUrlFromRequest } from '~/lib/seo'

/** Search and answer-engine crawlers are welcome; server-function and admin endpoints are not pages. */
const DISALLOW = ['Disallow: /_serverFn/', 'Disallow: /api/v1/admin/']
const AI_CRAWLERS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended']

export const Route = createFileRoute('/robots.txt')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const site = getSiteUrlFromRequest(request)
        const body = [
          'User-agent: *',
          'Allow: /',
          ...DISALLOW,
          '',
          ...AI_CRAWLERS.flatMap((ua) => [`User-agent: ${ua}`, 'Allow: /', ...DISALLOW, '']),
          `Sitemap: ${site}/sitemap.xml`,
          '',
          '# LLM & AI agent discovery',
          `# LLMs: ${site}/llms.txt`,
          `# MCP: ${site}/mcp`,
          `# OpenAPI: ${site}/openapi.json`,
          `# x402: ${site}/.well-known/x402.json`,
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
