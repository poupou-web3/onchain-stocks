import type { DexPoolView, StockDetailResponse, TokenDeploymentView } from './types'
import { chain } from './chains'
import type { VenueQuoteInput } from './estimate'

/**
 * A venue is one issuer's token on one chain. This module turns a stock's detail
 * response into venues the trade ranking can compare, using only the liquidity the
 * venue's swap route can actually reach:
 *
 * - In-app EVM swaps go through Uniswap, so only Uniswap pools count.
 * - Solana swaps go through Jupiter, which routes across every Solana pool.
 * - Research-only chains use every stablecoin pool.
 */

export const LIQUID_VENUE_USD = 50_000
export const THIN_VENUE_USD = 100_000

export const SOLANA_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

export interface TradeVenue {
  /** Deployment id. */
  id: number
  issuer: string
  issuerName: string
  chain: string
  symbol: string
  address: string
  /** Token price in USD at this venue. */
  price: number | null
  /** Shares per token. */
  mult: number
  /** Every pool holding the token, in USD. */
  tvl: number
  vol: number
  pools: number
  /** Stablecoin-paired liquidity the venue's route can reach. */
  routeDepthUsd: number
  /** TVL-weighted pool fee over the reachable pools, as a fraction. Null when unreported. */
  poolFee: number | null
  /** Stablecoin liquidity the in-app route cannot reach (e.g. non-Uniswap pools on an EVM chain). */
  outsideRouteUsd: number
  /** Deepest reachable pool, used for "Open pool" links and pinned swaps. */
  bestPool: DexPoolView | null
  /** Deepest pool of any kind, for research-only chains. */
  deepestPool: DexPoolView | null
  wrapped: boolean
  deployment: TokenDeploymentView
}

function isStablePool(p: DexPoolView) {
  return p.pair_category === 'canonical_stable' || p.pair_category === 'other_stable'
}

function isUniswapDex(dexId: string) {
  const lower = dexId.toLowerCase()
  return lower === 'uniswap' || lower.startsWith('uniswap-') || lower.startsWith('uniswap_')
}

function deepest(pools: DexPoolView[]): DexPoolView | null {
  let best: DexPoolView | null = null
  for (const p of pools) if (!best || p.tvl_usd > best.tvl_usd) best = p
  return best
}

function weightedFee(pools: DexPoolView[]): number | null {
  let weight = 0
  let sum = 0
  for (const p of pools) {
    if (p.fee_pips == null || !(p.tvl_usd > 0)) continue
    weight += p.tvl_usd
    sum += p.tvl_usd * (p.fee_pips / 1_000_000)
  }
  return weight > 0 ? sum / weight : null
}

function sumTvl(pools: DexPoolView[]) {
  return pools.reduce((acc, p) => acc + (p.tvl_usd > 0 ? p.tvl_usd : 0), 0)
}

export function buildTradeVenues(detail: Pick<StockDetailResponse, 'deployments' | 'pools'>): TradeVenue[] {
  const byDeployment = new Map<number, DexPoolView[]>()
  for (const p of detail.pools) {
    for (const id of p.matched_deployment_ids) {
      const list = byDeployment.get(id)
      if (list) list.push(p)
      else byDeployment.set(id, [p])
    }
  }

  return detail.deployments
    .filter((d) => d.status !== 'terminated')
    .map((d): TradeVenue => {
      const pools = byDeployment.get(d.id) ?? []
      const stable = pools.filter(isStablePool)
      const swap = chain(d.chain_id).swap
      const reachable =
        swap === 'uniswap' ? stable.filter((p) => isUniswapDex(p.dex_id)) : stable.length > 0 ? stable : pools
      const routeDepthUsd = sumTvl(reachable)
      const stableDepth = Math.max(d.stable_tvl_usd || 0, sumTvl(stable))
      return {
        id: d.id,
        issuer: d.issuer_id,
        issuerName: d.issuer_name,
        chain: d.chain_id,
        symbol: d.token_symbol,
        address: d.contract_address,
        price: d.largest_stable_price_usd ?? d.largest_pool_price_usd ?? d.reference_token_price_usd ?? null,
        mult: d.ui_multiplier > 0 ? d.ui_multiplier : 1,
        tvl: d.all_tvl_usd,
        vol: d.all_volume_24h_usd,
        pools: d.observed_pool_count,
        routeDepthUsd,
        poolFee: weightedFee(reachable),
        outsideRouteUsd: swap === 'uniswap' ? Math.max(0, stableDepth - routeDepthUsd) : 0,
        bestPool: deepest(reachable),
        deepestPool: deepest(pools),
        wrapped: d.is_wrapped,
        deployment: d,
      }
    })
    .sort((a, b) => b.tvl - a.tvl)
}

export function venueQuoteInput(v: TradeVenue): VenueQuoteInput {
  return {
    chain: v.chain,
    price: v.price ?? 0,
    mult: v.mult,
    depthUsd: v.routeDepthUsd,
    poolFee: v.poolFee,
  }
}

/** Price of one underlying share at this venue (token price ÷ multiplier). */
export function sharePrice(v: Pick<TradeVenue, 'price' | 'mult'>): number | null {
  return v.price != null && v.price > 0 ? v.price / (v.mult > 0 ? v.mult : 1) : null
}

export interface PriceSummary {
  /** Share price at the deepest venue with a price. */
  ref: number | null
  refVenue: TradeVenue | null
  min: number | null
  max: number | null
  median: number | null
  spreadBps: number | null
  /** Venues with ≥ $50k and a price, used for the range (outliers removed). */
  liquid: TradeVenue[]
  /** Liquid venues priced more than 20% from the median, left out of the range. */
  outliers: TradeVenue[]
}

export function priceSummary(venues: TradeVenue[]): PriceSummary {
  const priced = venues.filter((v) => sharePrice(v) != null)
  const refVenue = priced.reduce<TradeVenue | null>((best, v) => (!best || v.tvl > best.tvl ? v : best), null)
  const ref = refVenue ? sharePrice(refVenue) : null
  const candidates = priced.filter((v) => v.tvl >= LIQUID_VENUE_USD)
  const medianOf = (xs: number[]) => {
    const mid = Math.floor(xs.length / 2)
    return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2
  }
  const all = candidates.map((v) => sharePrice(v)!).sort((a, b) => a - b)
  const rawMedian = all.length ? medianOf(all) : 0
  // Same rule as the explorer: a venue more than 20% from the median is an outlier;
  // with exactly 2 liquid venues diverging by >20%, omit the spread symmetrically.
  const twoVenueDivergence = all.length === 2 && Math.abs(all[1] / all[0] - 1) > 0.2
  const isOutlier = (v: TradeVenue) =>
    twoVenueDivergence || (all.length > 2 && Math.abs(sharePrice(v)! / rawMedian - 1) > 0.2)
  const liquid = candidates.filter((v) => !isOutlier(v))
  const outliers = candidates.filter(isOutlier)
  const prices = liquid.map((v) => sharePrice(v)!).sort((a, b) => a - b)
  if (prices.length === 0) {
    return { ref, refVenue, min: null, max: null, median: null, spreadBps: null, liquid, outliers }
  }
  const median = medianOf(prices)
  const min = prices[0]
  const max = prices[prices.length - 1]
  const spreadBps = prices.length > 1 && ref ? ((max - min) / ref) * 10_000 : null
  return { ref, refVenue, min, max, median, spreadBps, liquid, outliers }
}

/** Jupiter swap link for a Solana venue: USDC in for a buy, the token in for a sell. */
export function jupiterUrl(v: Pick<TradeVenue, 'address'>, side: 'buy' | 'sell'): string {
  const mint = v.address.trim()
  const sell = side === 'buy' ? SOLANA_USDC_MINT : mint
  const buy = side === 'buy' ? mint : SOLANA_USDC_MINT
  const params = new URLSearchParams({ sell, buy })
  return `https://jup.ag/swap?${params.toString()}`
}

/** Where to send someone who wants to trade a venue Stocks 0nchain does not sign. */
export function externalTradeUrl(v: TradeVenue, side: 'buy' | 'sell'): string | null {
  if (chain(v.chain).swap === 'jupiter') return v.address.trim() ? jupiterUrl(v, side) : null
  return v.bestPool?.pair_url ?? v.deepestPool?.pair_url ?? v.deployment.largest_pool_pair_url ?? null
}
