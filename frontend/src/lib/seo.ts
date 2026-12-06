/**
 * Search and answer-engine metadata.
 *
 * Every route builds its <head> through `buildSeoHead`, which emits a unique title,
 * a factual description, canonical URL, Open Graph / Twitter cards and JSON-LD.
 * Descriptions state numbers plainly so search snippets and AI answers can quote them.
 */

export const SITE_NAME = 'StockChain'
export const SITE_TAGLINE = 'Tokenized stocks, on every chain'
export const OG_IMAGE_PATH = '/og/cover.png'

export function getSiteUrl(): string {
  if (typeof window !== 'undefined') return window.location.origin
  return (process.env.VITE_SITE_URL || 'http://localhost:3000').replace(/\/$/, '')
}

export function absoluteUrl(path: string): string {
  return `${getSiteUrl()}${path.startsWith('/') ? path : `/${path}`}`
}

type JsonLd = Record<string, unknown>

export function buildSeoHead(opts: {
  title: string
  description: string
  path: string
  jsonLd?: JsonLd | JsonLd[]
  /** Breadcrumb trail after Home, e.g. [{ name: 'Chains', path: '/chains' }, …]. */
  breadcrumbs?: Array<{ name: string; path: string }>
  noindex?: boolean
  ogType?: 'website' | 'article'
}) {
  const canonical = absoluteUrl(opts.path)
  const fullTitle = opts.title.includes(SITE_NAME) ? opts.title : `${opts.title} · ${SITE_NAME}`
  const image = absoluteUrl(OG_IMAGE_PATH)

  const schemas: JsonLd[] = opts.jsonLd ? (Array.isArray(opts.jsonLd) ? [...opts.jsonLd] : [opts.jsonLd]) : []
  if (opts.breadcrumbs && opts.breadcrumbs.length > 0) {
    schemas.push(breadcrumbJsonLd(opts.breadcrumbs))
  }

  return {
    meta: [
      { title: fullTitle },
      { name: 'description', content: opts.description },
      { name: 'robots', content: opts.noindex ? 'noindex, follow' : 'index, follow, max-image-preview:large, max-snippet:-1' },
      { property: 'og:site_name', content: SITE_NAME },
      { property: 'og:type', content: opts.ogType ?? 'website' },
      { property: 'og:title', content: fullTitle },
      { property: 'og:description', content: opts.description },
      { property: 'og:url', content: canonical },
      { property: 'og:image', content: image },
      { property: 'og:image:width', content: '1280' },
      { property: 'og:image:height', content: '720' },
      { property: 'og:image:alt', content: `${SITE_NAME}: ${SITE_TAGLINE}` },
      { property: 'og:locale', content: 'en_US' },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:title', content: fullTitle },
      { name: 'twitter:description', content: opts.description },
      { name: 'twitter:image', content: image },
    ],
    links: [{ rel: 'canonical', href: canonical }],
    scripts: schemas.map((schema) => ({
      type: 'application/ld+json',
      children: JSON.stringify(schema).replace(/</g, '\\u003c'),
    })),
  }
}

export function breadcrumbJsonLd(trail: Array<{ name: string; path: string }>): JsonLd {
  const items = [{ name: 'Explorer', path: '/' }, ...trail]
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: absoluteUrl(item.path),
    })),
  }
}

/** Site-wide identity, emitted once from the root route. */
export function siteJsonLd(): JsonLd[] {
  const url = getSiteUrl()
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      '@id': `${url}/#organization`,
      name: SITE_NAME,
      url,
      logo: absoluteUrl('/icons/icon.svg'),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      '@id': `${url}/#website`,
      name: SITE_NAME,
      description:
        'Live liquidity, 24h volume and prices for tokenized stocks from every issuer on every chain, with routes to the deepest venue.',
      url,
      publisher: { '@id': `${url}/#organization` },
      potentialAction: {
        '@type': 'SearchAction',
        target: { '@type': 'EntryPoint', urlTemplate: `${url}/stocks/{search_term_string}` },
        'query-input': 'required name=search_term_string',
      },
    },
  ]
}

export function faqJsonLd(items: Array<{ q: string; a: string }>): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a },
    })),
  }
}

/** Compact USD for meta descriptions, e.g. "$176.2M". */
export function seoUsd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '$0'
  if (value >= 1e9) return `$${(value / 1e9).toFixed(1)}B`
  if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`
  if (value >= 1e3) return `$${(value / 1e3).toFixed(0)}k`
  return `$${value.toFixed(0)}`
}
