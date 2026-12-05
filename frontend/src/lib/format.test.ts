import { describe, expect, it } from 'vitest'
import { formatBps, formatFeePips, formatMultiplier, formatUsd, simulateDividend } from './format'
import { buildSeoHead } from './seo'

describe('formatters & dividend simulation', () => {
  it('formats compact USD and bps accurately', () => {
    expect(formatUsd(1_640_000)).toBe('$1.64M')
    expect(formatUsd(85_200)).toBe('$85.2k')
    expect(formatUsd(null)).toBe('—')
    expect(formatBps(12.4)).toBe('+12 bps')
    expect(formatBps(-35.2)).toBe('-35 bps')
    expect(formatMultiplier(1.00109)).toBe('1.00109×')
    expect(formatFeePips(500)).toBe('0.05%')
    expect(formatFeePips(250)).toBe('0.025%')
    expect(formatFeePips(338)).toBe('0.0338%')
    expect(formatFeePips(3000)).toBe('0.3%')
    expect(formatFeePips(10000)).toBe('1%')
    expect(formatFeePips(null, true)).toBe('Dynamic')
    expect(formatFeePips(500, true)).toBe('Dynamic · 0.05%')
    expect(formatFeePips(null, false)).toBe('—')
  })

  it('reproduces the Nike 100-share $0.41 dividend & 30% withholding calculation', () => {
    const sim = simulateDividend({
      shares: 100,
      dividendPerShare: 0.41,
      sharePriceUsd: 80,
      withholdingPct: 30,
    })
    expect(sim.grossUsd).toBeCloseTo(41.0, 2)
    expect(sim.withholdingUsd).toBeCloseTo(12.3, 2)
    expect(sim.netCashUsd).toBeCloseTo(28.7, 2)
    expect(sim.dinariEligiblePayout).toBe(true)
    expect(sim.newEffectiveShares).toBeCloseTo(100 + 28.7 / 80, 5)
  })

  it('flags Dinari payouts under the $0.10 minimum distribution', () => {
    const sim = simulateDividend({
      shares: 0.2,
      dividendPerShare: 0.41,
      sharePriceUsd: 80,
      withholdingPct: 30,
    })
    expect(sim.netCashUsd).toBeLessThan(0.1)
    expect(sim.dinariEligiblePayout).toBe(false)
  })

  it('calculates cash without assuming a reinvestment price', () => {
    const sim = simulateDividend({ shares: 100, dividendPerShare: 1, sharePriceUsd: null, withholdingPct: 30 })
    expect(sim.netCashUsd).toBe(70)
    expect(sim.newEffectiveShares).toBeNull()
  })

  it('builds canonical SEO head tags with JSON-LD', () => {
    const head = buildSeoHead({
      title: 'AAPL Tokenized Stock',
      description: 'Compare AAPL on Base vs Robinhood Chain',
      path: '/stocks/AAPL',
      jsonLd: { '@context': 'https://schema.org', '@type': 'FinancialProduct', name: 'AAPL' },
    })
    expect(head.meta.find((m) => 'title' in m)?.title).toContain('AAPL Tokenized Stock')
    expect(head.links[0].href).toContain('/stocks/AAPL')
    expect(head.scripts).toHaveLength(1)
  })
})
