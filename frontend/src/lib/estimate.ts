import { chain } from './chains'

/**
 * Trade-size estimates used to rank venues before a live quote.
 *
 * Each venue is modelled as one constant-product pool holding half its depth in USD
 * and half in the stock token. That is conservative for concentrated-liquidity pools
 * and routers that split across pools, and it ignores multi-hop routes: the live
 * route quote (Uniswap or Jupiter) is always what the swap panel executes.
 */

/** Stocks 0nchain's interface fee on in-app Uniswap swaps (1 bps), charged on the stablecoin side. */
export const UNISWAP_INTERFACE_FEE = 0.0001

export interface VenueQuoteInput {
  chain: string
  /** Token price in USD at this venue. */
  price: number
  /** Shares per token (dividend multiplier). */
  mult: number
  /** USD liquidity of the pool the trade goes through. */
  depthUsd: number
  /** Pool fee as a fraction (0.003 = 0.30%). Falls back to the chain default. */
  poolFee?: number | null
}

export interface VenueEstimate {
  /** Buy: tokens received. Sell: USD received. */
  out: number
  /** What the ranking compares. Buy: shares received (tokens × multiplier). Sell: USD received. */
  value: number
  /** How far the trade moves the pool price, as a fraction. */
  impact: number
  /** Pool fee + network fee + interface fee, in USD. */
  feesUsd: number
  poolFee: number
  gasUsd: number
  interfaceFee: number
}

export function estimateVenue(
  v: VenueQuoteInput,
  side: 'buy' | 'sell',
  usd: number,
  refPrice: number,
): VenueEstimate {
  const m = chain(v.chain)
  const poolFee = v.poolFee != null && v.poolFee >= 0 ? v.poolFee : m.defaultPoolFee
  const gasUsd = m.gasUsd
  const interfaceFee = m.swap === 'uniswap' ? UNISWAP_INTERFACE_FEE : 0
  const amount = Math.max(0, usd || 0)
  const x = Math.max(0, v.depthUsd) / 2
  const empty = { out: 0, value: 0, impact: 0, feesUsd: amount, poolFee, gasUsd, interfaceFee }
  if (!(v.price > 0) || !(x > 0) || amount <= 0) return empty
  const mult = v.mult > 0 ? v.mult : 1

  if (side === 'buy') {
    const net = amount * (1 - interfaceFee) - gasUsd
    if (net <= 0) return empty
    const a = net * (1 - poolFee)
    const impact = a / (x + a)
    const out = (a / v.price) * (1 - impact)
    return {
      out,
      value: out * mult,
      impact,
      feesUsd: amount * interfaceFee + gasUsd + net * poolFee,
      poolFee,
      gasUsd,
      interfaceFee,
    }
  }

  const ref = refPrice > 0 ? refPrice : v.price / mult
  const tokens = amount / ref / mult
  const te = tokens * (1 - poolFee)
  const y = x / v.price
  const impact = te / (y + te)
  const gross = x * impact
  const out = Math.max(0, gross * (1 - interfaceFee) - gasUsd)
  return {
    out,
    value: out,
    impact,
    feesUsd: tokens * poolFee * v.price + gross * interfaceFee + gasUsd,
    poolFee,
    gasUsd,
    interfaceFee,
  }
}

export interface Ranked<T> {
  item: T
  est: VenueEstimate
  /** Relative to the best venue: 0 for the best, -0.012 for 1.2% less. */
  vsBest: number
  isBest: boolean
}

export function rankVenues<T>(
  items: T[],
  toInput: (item: T) => VenueQuoteInput,
  side: 'buy' | 'sell',
  usd: number,
  refPrice: number,
): Ranked<T>[] {
  const scored = items.map((item) => ({ item, est: estimateVenue(toInput(item), side, usd, refPrice) }))
  scored.sort((a, b) => b.est.value - a.est.value)
  const best = scored[0]?.est.value ?? 0
  return scored.map((s, i) => ({
    ...s,
    vsBest: best > 0 ? s.est.value / best - 1 : 0,
    isBest: i === 0 && best > 0,
  }))
}

export const TRADE_PRESETS = [100, 1_000, 10_000, 100_000]

export function presetLabel(usd: number): string {
  return usd >= 1000 ? `$${usd / 1000}k` : `$${usd}`
}

export function parseUsdInput(text: string): number {
  const n = parseFloat(String(text).replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) ? n : 0
}
