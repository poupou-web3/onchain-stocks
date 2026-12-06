import { describe, expect, it } from 'vitest'
import { estimateVenue, rankVenues, UNISWAP_INTERFACE_FEE } from './estimate'
import { venueSpread, cleanStockName, type MarketStock } from './market'

describe('estimateVenue', () => {
  it('charges pool fee, gas and the interface fee on a Uniswap buy', () => {
    const e = estimateVenue({ chain: 'base', price: 100, mult: 1, depthUsd: 2_000_000 }, 'buy', 1_000, 100)
    const net = 1_000 * (1 - UNISWAP_INTERFACE_FEE) - 0.02
    expect(e.poolFee).toBe(0.003)
    expect(e.feesUsd).toBeCloseTo(1_000 * UNISWAP_INTERFACE_FEE + 0.02 + net * 0.003, 6)
    // $1k into a $1M-a-side pool moves the price by about 0.1%
    expect(e.impact).toBeGreaterThan(0.0009)
    expect(e.impact).toBeLessThan(0.0011)
    expect(e.out).toBeLessThan(10)
    expect(e.out).toBeGreaterThan(9.9)
  })

  it('has no interface fee on Solana and uses the Solana default pool fee', () => {
    const e = estimateVenue({ chain: 'solana', price: 100, mult: 1, depthUsd: 2_000_000 }, 'buy', 1_000, 100)
    expect(e.interfaceFee).toBe(0)
    expect(e.poolFee).toBe(0.0025)
  })

  it('values buys in shares, so a token with a dividend multiplier ranks by what it represents', () => {
    const plain = estimateVenue({ chain: 'base', price: 100, mult: 1, depthUsd: 5e6 }, 'buy', 1_000, 100)
    const grown = estimateVenue({ chain: 'base', price: 105, mult: 1.05, depthUsd: 5e6 }, 'buy', 1_000, 100)
    expect(grown.value).toBeCloseTo(plain.value, 3)
  })

  it('returns zero when gas exceeds the trade', () => {
    const e = estimateVenue({ chain: 'ethereum', price: 100, mult: 1, depthUsd: 1e6 }, 'buy', 1, 100)
    expect(e.out).toBe(0)
  })

  it('sells the reference-price amount of shares into the pool', () => {
    const e = estimateVenue({ chain: 'robinhood', price: 100, mult: 1, depthUsd: 2e6 }, 'sell', 1_000, 100)
    expect(e.out).toBeGreaterThan(990)
    expect(e.out).toBeLessThan(1_000)
  })
})

describe('rankVenues', () => {
  it('puts the deep pool ahead of a cheaper but thin one at size', () => {
    const venues = [
      { id: 'thin', chain: 'base', price: 99, depth: 50_000 },
      { id: 'deep', chain: 'robinhood', price: 100, depth: 10_000_000 },
    ]
    const ranked = rankVenues(venues, (v) => ({ chain: v.chain, price: v.price, mult: 1, depthUsd: v.depth }), 'buy', 100_000, 100)
    expect(ranked[0].item.id).toBe('deep')
    expect(ranked[0].isBest).toBe(true)
    expect(ranked[1].vsBest).toBeLessThan(0)
  })
})

describe('venueSpread', () => {
  const stock = (prices: Array<[number, number]>): MarketStock => ({
    ticker: 'T',
    name: 'T',
    type: 'Stock',
    logo: null,
    price: 100,
    tvl: 0,
    vol: 0,
    pools: 0,
    venues: prices.map(([price, tvl], i) => ({
      issuer: `i${i}`,
      chain: 'base',
      symbol: 'T',
      price,
      mult: 1,
      tvl,
      vol: 0,
      pools: 1,
    })),
  })

  it('measures max minus min over liquid venues only', () => {
    const s = venueSpread(stock([[100, 1e6], [101, 1e6], [150, 10_000]]))
    expect(s.outlier).toBe(false)
    expect(s.bps).toBeCloseTo(100, 5)
  })

  it('flags a venue far from the median as an outlier', () => {
    const s = venueSpread(stock([[100, 1e6], [101, 1e6], [1600, 1e6]]))
    expect(s.outlier).toBe(true)
  })

  it('needs two liquid venues', () => {
    expect(venueSpread(stock([[100, 1e6]])).bps).toBeNull()
  })

  it('flags 2-venue divergence over 20% symmetrically and averages even-length medians', () => {
    const diverged = venueSpread(stock([[100, 1e6], [130, 1e6]]))
    expect(diverged.outlier).toBe(true)
    expect(diverged.bps).toBeNull()

    // 4 venues: median is (100 + 102) / 2 = 101; 150 is >20% from 101 so it is dropped
    const four = venueSpread(stock([[99, 1e6], [100, 1e6], [102, 1e6], [150, 1e6]]))
    expect(four.outlier).toBe(true)
    expect(four.bps).toBeCloseTo(300, 5)
  })
})

describe('cleanStockName', () => {
  it('drops issuer suffixes', () => {
    expect(cleanStockName('Tesla xStock')).toBe('Tesla')
    expect(cleanStockName('[DEPRECATED] Palantir Technologies Inc. Class A Common Stock')).toBe(
      'Palantir Technologies Inc. Class A',
    )
    expect(cleanStockName('Broadcom Inc. Common Stock')).toBe('Broadcom Inc.')
  })
})
