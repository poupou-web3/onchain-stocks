/**
 * Search and answer-engine metadata.
 *
 * Every route builds its <head> through `buildSeoHead`, which emits a unique title,
 * a factual description, canonical URL, Open Graph / Twitter cards and JSON-LD.
 * Descriptions state numbers plainly so search snippets and AI answers can quote them.
 */

export const SITE_NAME = 'Stocks 0nchain'
export const SITE_TAGLINE = 'Tokenized stocks, on every chain'
export const OG_IMAGE_PATH = '/og/cover.png'

export function getSiteUrl(): string {
  if (typeof window !== 'undefined') return window.location.origin
  const envUrl = (process.env.VITE_SITE_URL || process.env.SITE_URL || '').trim()
  return (envUrl || 'http://localhost:3000').replace(/\/$/, '')
}

/**
 * Resolves the canonical origin for server endpoints (/robots.txt, /sitemap.xml, /llms.txt).
 * Prefers explicit VITE_SITE_URL / SITE_URL, falling back to the incoming request's Host
 * when deployed without env config so crawlers never receive localhost links.
 */
export function getSiteUrlFromRequest(request?: Request): string {
  const envUrl = (process.env.VITE_SITE_URL || process.env.SITE_URL || '').trim().replace(/\/$/, '')
  if (envUrl && !envUrl.includes('localhost')) return envUrl
  if (request) {
    try {
      const url = new URL(request.url)
      const fwdHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
      const host = (fwdHost || request.headers.get('host') || url.host).trim()
      if (host && /^[a-z0-9.-]+(?::\d+)?$/i.test(host)) {
        const fwdProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
        const proto = fwdProto === 'http' || fwdProto === 'https' ? fwdProto : url.protocol.replace(/:$/, '')
        if (proto === 'http' || proto === 'https') {
          return `${proto}://${host}`
        }
      }
    } catch {
      // Fall through to envUrl / default
    }
  }
  return envUrl || 'http://localhost:3000'
}

export function absoluteUrl(path: string): string {
  return `${getSiteUrl()}${path.startsWith('/') ? path : `/${path}`}`
}

type JsonLd = Record<string, unknown>

/** Collapse whitespace and cap meta descriptions cleanly at a sentence or word boundary. */
export function truncateMeta(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const slice = clean.slice(0, max - 1)
  const sentenceEnd = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '))
  if (sentenceEnd >= Math.floor(max * 0.65)) {
    return slice.slice(0, sentenceEnd + 1)
  }
  const wordEnd = slice.lastIndexOf(' ')
  const cut = wordEnd >= Math.floor(max * 0.5) ? slice.slice(0, wordEnd) : slice
  return `${cut.replace(/[,;:–—-]+$/, '').trimEnd()}…`
}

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
  const description = truncateMeta(opts.description, 160)
  const image = absoluteUrl(OG_IMAGE_PATH)

  const schemas: JsonLd[] = opts.jsonLd ? (Array.isArray(opts.jsonLd) ? [...opts.jsonLd] : [opts.jsonLd]) : []
  if (opts.breadcrumbs && opts.breadcrumbs.length > 0) {
    schemas.push(breadcrumbJsonLd(opts.breadcrumbs))
  }

  return {
    meta: [
      { title: fullTitle },
      { name: 'description', content: description },
      { name: 'robots', content: opts.noindex ? 'noindex, follow' : 'index, follow, max-image-preview:large, max-snippet:-1' },
      { property: 'og:site_name', content: SITE_NAME },
      { property: 'og:type', content: opts.ogType ?? 'website' },
      { property: 'og:title', content: fullTitle },
      { property: 'og:description', content: description },
      { property: 'og:url', content: canonical },
      { property: 'og:image', content: image },
      { property: 'og:image:width', content: '1280' },
      { property: 'og:image:height', content: '720' },
      { property: 'og:image:alt', content: `${SITE_NAME}: ${SITE_TAGLINE}` },
      { property: 'og:locale', content: 'en_US' },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:title', content: fullTitle },
      { name: 'twitter:description', content: description },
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
      description:
        'Live liquidity, 24h volume and prices for tokenized stocks from every issuer on every chain, with routes to the deepest venue.',
      url,
      logo: absoluteUrl('/icons/icon-512.png'),
      sameAs: ['https://github.com/poupou-web3/onchain-stocks'],
      contactPoint: {
        '@type': 'ContactPoint',
        contactType: 'technical support',
        url: `${url}/agents`,
      },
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
        target: { '@type': 'EntryPoint', urlTemplate: `${url}/?q={search_term_string}` },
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
