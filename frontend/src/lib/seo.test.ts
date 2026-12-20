import { describe, expect, it } from 'vitest'
import { buildSeoHead, siteJsonLd, truncateMeta } from './seo'

describe('seo helpers', () => {
  it('leaves short descriptions unchanged and collapses whitespace', () => {
    expect(truncateMeta('  Live   tokenized\nstock liquidity.  ', 160)).toBe('Live tokenized stock liquidity.')
  })

  it('prefers sentence boundary when truncating long meta descriptions', () => {
    const input =
      'NVIDIA Corporation (NVDA) tokenized stock: $26.6M DEX liquidity, $18.2M 24h vol, $135.42 per share across 21 tokens on 11 chains. Deepest: Robinhood on Robinhood Chain. Compare prices and swap.'
    const out = truncateMeta(input, 160)
    expect(out.length).toBeLessThanOrEqual(160)
    expect(out.endsWith('.')).toBe(true)
    expect(out).toBe(
      'NVIDIA Corporation (NVDA) tokenized stock: $26.6M DEX liquidity, $18.2M 24h vol, $135.42 per share across 21 tokens on 11 chains.',
    )
  })

  it('falls back to word boundary with ellipsis when no sentence fits', () => {
    const input =
      'Word '.repeat(50).trim()
    const out = truncateMeta(input, 160)
    expect(out.length).toBeLessThanOrEqual(160)
    expect(out.endsWith('…')).toBe(true)
  })

  it('caps description, og:description, and twitter:description in buildSeoHead', () => {
    const longDesc =
      'Zymeworks (ZYME) has 1 tokenized contract on Arbitrum with no active DEX pool liquidity yet. View verified contract addresses, issuer custody terms, dividend mechanics, and eligibility restrictions.'
    const head = buildSeoHead({
      title: 'ZYME tokenized stock: contracts & issuers',
      description: longDesc,
      path: '/stocks/ZYME',
    })
    const metaDesc = head.meta.find((m) => 'name' in m && m.name === 'description')?.content
    const ogDesc = head.meta.find((m) => 'property' in m && m.property === 'og:description')?.content
    const twDesc = head.meta.find((m) => 'name' in m && m.name === 'twitter:description')?.content
    expect(metaDesc).toBeTruthy()
    expect(metaDesc!.length).toBeLessThanOrEqual(160)
    expect(ogDesc).toBe(metaDesc)
    expect(twDesc).toBe(metaDesc)
  })

  it('points WebSite SearchAction at the working search query route', () => {
    const website = siteJsonLd().find((s) => s['@type'] === 'WebSite')
    const action = website?.potentialAction as { target?: { urlTemplate?: string } } | undefined
    expect(action?.target?.urlTemplate).toMatch(/\/\?q=\{search_term_string\}$/)
  })
})
