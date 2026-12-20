import { describe, expect, it } from 'vitest'
import { SOLANA_USDC_MINT, externalTradeUrl, jupiterUrl, type TradeVenue } from './venues'

const MINT = 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp'

function makeVenue(overrides: Partial<TradeVenue> = {}): TradeVenue {
  return {
    id: 1,
    issuer: 'xstocks',
    issuerName: 'xStocks',
    chain: 'solana',
    symbol: 'AAPLx',
    address: MINT,
    price: 230,
    mult: 1,
    tvl: 100_000,
    vol: 50_000,
    pools: 1,
    routeDepthUsd: 100_000,
    poolFee: 0.0025,
    outsideRouteUsd: 0,
    bestPool: null,
    deepestPool: null,
    wrapped: false,
    deployment: { largest_pool_pair_url: null } as TradeVenue['deployment'],
    ...overrides,
  }
}

describe('Jupiter and external trade URLs', () => {
  it('builds query-parameter Jupiter swap URLs for buy and sell', () => {
    const buy = jupiterUrl({ address: MINT }, 'buy')
    expect(buy).toBe(`https://jup.ag/swap?sell=${SOLANA_USDC_MINT}&buy=${MINT}`)
    expect(buy).not.toContain(`/swap/${SOLANA_USDC_MINT}-`)

    const sell = jupiterUrl({ address: `  ${MINT}  ` }, 'sell')
    expect(sell).toBe(`https://jup.ag/swap?sell=${MINT}&buy=${SOLANA_USDC_MINT}`)
    expect(sell).not.toContain(`/swap/${MINT}-`)
  })

  it('uses Jupiter URL for Solana venues and returns null for blank mint addresses', () => {
    expect(externalTradeUrl(makeVenue(), 'buy')).toBe(
      `https://jup.ag/swap?sell=${SOLANA_USDC_MINT}&buy=${MINT}`,
    )
    expect(externalTradeUrl(makeVenue({ address: '   ' }), 'buy')).toBeNull()
  })
})
