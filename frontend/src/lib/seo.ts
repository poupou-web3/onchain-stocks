export const SITE_NAME = 'StockChain'

export function getSiteUrl(): string {
  if (typeof window !== 'undefined') return window.location.origin
  return (process.env.VITE_SITE_URL || 'http://localhost:3000').replace(/\/$/, '')
}

export function buildSeoHead(opts: {
  title: string
  description: string
  path: string
  jsonLd?: Record<string, unknown> | Array<Record<string, unknown>>
}) {
  const canonical = `${getSiteUrl()}${opts.path.startsWith('/') ? opts.path : `/${opts.path}`}`
  const fullTitle = opts.title.includes(SITE_NAME) ? opts.title : `${opts.title} · ${SITE_NAME}`

  const scripts = opts.jsonLd
    ? (Array.isArray(opts.jsonLd) ? opts.jsonLd : [opts.jsonLd]).map((schema) => ({
        type: 'application/ld+json',
        children: JSON.stringify(schema),
      }))
    : []

  return {
    meta: [
      { title: fullTitle },
      { name: 'description', content: opts.description },
      { property: 'og:site_name', content: SITE_NAME },
      { property: 'og:type', content: 'website' },
      { property: 'og:title', content: fullTitle },
      { property: 'og:description', content: opts.description },
      { property: 'og:url', content: canonical },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:title', content: fullTitle },
      { name: 'twitter:description', content: opts.description },
    ],
    links: [{ rel: 'canonical', href: canonical }],
    scripts,
  }
}
