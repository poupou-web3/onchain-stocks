import { describe, expect, it } from 'vitest'
import { computeWatchlistVerdict } from './favorites'
import type { ChainStockMetrics, ProviderChainVenue, StockListItem } from './types'

function mockVenue(
  issuer_id: string,
  chain_id: string,
  tvl: number,
  vol = 0,
  share = 1.0,
): ProviderChainVenue {
  return {
    issuer_id,
    issuer_name: issuer_id,
    chain_id,
    chain_name: chain_id,
    token_symbol: issuer_id.toUpperCase(),
    contract_address: '0x1',
    observed_pool_count: tvl > 0 ? 3 : 0,
    stable_pool_count: tvl > 0 ? 1 : 0,
    all_tvl_usd: tvl,
    stable_tvl_usd: tvl,
    largest_pool_tvl_usd: tvl > 0 ? tvl : null,
    largest_stable_tvl_usd: tvl > 0 ? tvl : null,
    all_volume_24h_usd: vol,
    stable_volume_24h_usd: vol,
    best_price_usd: 150,
    ui_multiplier: 1.0,
    implied_market_cap_usd: 100_000,
    is_dex_truncated: false,
    provider_chain_share: share,
  }
}

function mockStock(ticker: string, venues: ProviderChainVenue[]): StockListItem {
  const sorted = [...venues].sort((a, b) => b.all_tvl_usd - a.all_tvl_usd)
  const by_chain: Record<string, ChainStockMetrics> = {}
  for (const v of sorted) {
    if (!by_chain[v.chain_id]) {
      by_chain[v.chain_id] = {
        chain_id: v.chain_id,
        chain_name: v.chain_name,
        issuers: [v.issuer_name],
        token_symbols: [v.token_symbol],
        deployment_count: 1,
        observed_pool_count: v.observed_pool_count,
        stable_pool_count: v.stable_pool_count,
        best_provider_id: v.issuer_id,
        best_provider_name: v.issuer_name,
        best_provider_symbol: v.token_symbol,
        best_provider_tvl_usd: v.all_tvl_usd,
        best_provider_volume_24h_usd: v.all_volume_24h_usd,
        best_provider_pools: v.observed_pool_count,
        best_provider_largest_pool_tvl_usd: v.largest_pool_tvl_usd,
        all_tvl_usd: v.all_tvl_usd,
        stable_tvl_usd: v.stable_tvl_usd,
        largest_pool_tvl_usd: v.largest_pool_tvl_usd,
        largest_stable_tvl_usd: v.largest_stable_tvl_usd,
        all_volume_24h_usd: v.all_volume_24h_usd,
        stable_volume_24h_usd: v.stable_volume_24h_usd,
        primary_mint_burn_usd_24h: null,
        implied_market_cap_usd: 100_000,
        best_price_usd: 150,
        ui_multiplier: 1.0,
        is_dex_truncated: false,
      }
    } else {
      by_chain[v.chain_id].all_tvl_usd += v.all_tvl_usd
      by_chain[v.chain_id].issuers.push(v.issuer_name)
    }
  }

  return {
    ticker,
    isin: null,
    name: `${ticker} Corp`,
    instrument_type: 'Stock',
    logo_url: null,
    total_all_tvl_usd: sorted.reduce((s, v) => s + v.all_tvl_usd, 0),
    total_stable_tvl_usd: sorted.reduce((s, v) => s + v.stable_tvl_usd, 0),
    total_all_volume_24h_usd: sorted.reduce((s, v) => s + v.all_volume_24h_usd, 0),
    total_stable_volume_24h_usd: sorted.reduce((s, v) => s + v.stable_volume_24h_usd, 0),
    total_observed_pools: sorted.reduce((s, v) => s + v.observed_pool_count, 0),
    best_venue: sorted[0] ?? null,
    venues: sorted,
    best_chain_id: sorted[0]?.chain_id ?? null,
    best_chain_tvl_usd: sorted[0]?.all_tvl_usd ?? null,
    reference_price_usd: 150,
    chains_count: Object.keys(by_chain).length,
    providers_count: new Set(sorted.map((v) => v.issuer_id)).size,
    deployments_count: sorted.length,
    by_chain,
    dividend_chips: [],
  }
}

describe('multi-chain Provider x Chain watchlist verdict', () => {
  it('uses deepest single provider per chain rather than summing non-fungible tokens', () => {
    // On Solana, Backpack ($1.2M) + xStocks ($1.1M) + Ondo ($0.9M) sum to $3.2M,
    // but Robinhood ($2.0M single token) is deeper for a single swap!
    const nvda = mockStock('NVDA', [
      mockVenue('robinhood', 'robinhood', 2_000_000, 3_000_000),
      { ...mockVenue('backpack', 'solana', 1_200_000, 1_500_000), largest_pool_tvl_usd: 800_000 },
      mockVenue('xstocks', 'solana', 1_100_000, 1_400_000),
      mockVenue('ondo', 'solana', 900_000, 800_000),
    ])
    const verdict = computeWatchlistVerdict([nvda])
    expect(verdict.perStock.NVDA.winnerChainId).toBe('robinhood')
    expect(verdict.perStock.NVDA.winnerIssuerId).toBe('robinhood')
    const solScore = verdict.chainsRanked.find((c) => c.chainId === 'solana')!
    // Solana usable TVL is max(1.2M, 1.1M, 0.9M) = 1.2M, NOT 3.2M!
    expect(solScore.usableTvlUsd).toBe(1_200_000)
    expect(solScore.weakestPoolTvlUsd).toBe(800_000)
    expect(verdict.overallWinnerChainId).toBe('robinhood')
  })

  it('picks Advantage Solana when Solana providers lead across watchlist', () => {
    const verdict = computeWatchlistVerdict([
      mockStock('AAPL', [
        mockVenue('backpack', 'solana', 3_000_000, 4_000_000),
        mockVenue('coinbase', 'base', 800_000, 900_000),
      ]),
      mockStock('TSLA', [
        mockVenue('xstocks', 'solana', 2_500_000, 3_500_000),
        mockVenue('robinhood', 'robinhood', 900_000, 1_000_000),
      ]),
      mockStock('NKE', [mockVenue('dinari', 'base', 0, 0)]),
    ])

    expect(verdict.overallWinnerChainId).toBe('solana')
    expect(verdict.perStock.NKE.winnerChainId).toBe('base')
    expect(verdict.perStock.NKE.exclusive).toBe(true)
  })
})
