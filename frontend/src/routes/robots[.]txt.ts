import { createFileRoute } from '@tanstack/react-router'
import { getSiteUrl } from '~/lib/seo'

export const Route = createFileRoute('/robots.txt')({
  server: {
    handlers: {
      GET: async () => {
        const site = getSiteUrl()
        const body = [
          'User-agent: *',
          'Allow: /',
          'Disallow: /api/v1/admin/',
          '',
          `Sitemap: ${site}/sitemap.xml`,
          `# LLM & AI Agent Discovery`,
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
