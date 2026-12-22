import { createServerFn } from '@tanstack/react-start'
import { queryOptions } from '@tanstack/react-query'
import { fetchChains, fetchIssuers, fetchStocks } from './api'
import type { ChainSummary, IssuerRecord, StockListItem } from './types'
import { sortChainIds } from './chains'
import { issuerRank } from './issuers'
import { LIQUID_VENUE_USD } from './venues'

/**
 * A compact snapshot of every stock that has at least one DEX pool.
 *
 * The full /stocks payload is ~10 kB per stock. The explorer, chains, issuers and
 * compare pages need every liquid stock at once (multi-select filters with live
 * counts, per-chain ranks), so the server trims it to what those pages show.
 */

export interface MarketVenue {
  issuer: string
  chain: string
  symbol: string
  /** Token price in USD from its deepest pool. */
  price?: number | null
  /** Shares per token (dividend multiplier), omitted when 1. Divide price by it to compare venues. */
  mult?: number
  tvl: number
  vol: number
  pools: number
}

export interface MarketStock {
  ticker: string
  name: string
  type: string
  logo: string | null
  price: number | null
  tvl: number
  vol: number
  pools: number
  /** Live venues with at least one observed DEX pool, deepest first. */
  venues: MarketVenue[]
}

export interface TradePickerStock {
  ticker: string
  name: string
  logo: string | null
  price: number | null
  tvl: number
  chains: string[]
  symbols: string[]
}

export interface TradePickerIndex {
  chains: string[]
  totalTvl: number
  stocks: TradePickerStock[]
}

export interface MarketChain {
  id: string
  name: string
  vm: string
  tvl: number
  vol: number
  pools: number
  tokensWithPools: number
  lastSyncedAt: string | null
}

export interface MarketIssuer {
  id: string
  name: string
  status: string
  dividendMode: string
  deployments: number
  chains: string[]
}

export interface MarketIndex {
  generatedAt: string
  /** Every catalogued underlying, with or without pools. */
  totalStocks: number
  chains: MarketChain[]
  issuers: MarketIssuer[]
  stocks: MarketStock[]
}

const round = (n: number) => (n >= 100 ? Math.round(n) : Math.round(n * 100) / 100)
const roundPrice = (n: number | null | undefined) =>
  n != null && Number.isFinite(n) && n > 0 ? Math.round(n * 10_000) / 10_000 : null

export function cleanStockName(name: string): string {
  return name
    .replace(/^\[DEPRECATED\]\s*/i, '')
    .replace(/\s+xStock$/i, '')
    .replace(/\s+(Class [A-Z] )?Common Stock$/i, (_m, cls?: string) => (cls ? ` ${cls.trim()}` : ''))
    .trim()
}

function compactStock(item: StockListItem): MarketStock {
  return {
    ticker: item.ticker,
    name: cleanStockName(item.name),
    type: item.instrument_type,
    logo: item.logo_url,
    price: roundPrice(item.reference_price_usd),
    tvl: round(item.total_all_tvl_usd),
    vol: round(item.total_all_volume_24h_usd),
    pools: item.total_observed_pools,
    venues: item.venues
      .filter((v) => v.observed_pool_count > 0 || v.all_tvl_usd > 0)
      .map((v): MarketVenue => {
        const price = roundPrice(v.best_price_usd)
        const mult = v.ui_multiplier && v.ui_multiplier !== 1 ? Math.round(v.ui_multiplier * 1e6) / 1e6 : undefined
        return {
          issuer: v.issuer_id,
          chain: v.chain_id,
          symbol: v.token_symbol,
          ...(price != null ? { price } : {}),
          ...(mult != null ? { mult } : {}),
          tvl: round(v.all_tvl_usd),
          vol: round(v.all_volume_24h_usd),
          pools: v.observed_pool_count,
        }
      })
      .sort((a, b) => b.tvl - a.tvl),
  }
}

function compactChain(c: ChainSummary): MarketChain {
  return {
    id: c.id,
    name: c.name,
    vm: c.architecture.toUpperCase(),
    tvl: round(c.all_tvl_usd),
    vol: round(c.all_volume_24h_usd),
    pools: c.unique_pairs,
    tokensWithPools: c.tokens_with_pools,
    lastSyncedAt: c.last_synced_at,
  }
}

function compactIssuer(i: IssuerRecord): MarketIssuer {
  return {
    id: i.id,
    name: i.name,
    status: i.status,
    dividendMode: i.dividend_mode,
    deployments: i.active_deployments_count,
    chains: i.chains_active,
  }
}

async function loadAllLiquidStocks(): Promise<StockListItem[]> {
  const limit = 500
  const first = await fetchStocks({ only_with_liquidity: true, sort: 'tvl', order: 'desc', limit, page: 1 })
  const items = [...first.items]
  const pages = Math.min(10, Math.ceil(first.total / limit))
  for (let page = 2; page <= pages; page++) {
    const next = await fetchStocks({ only_with_liquidity: true, sort: 'tvl', order: 'desc', limit, page })
    items.push(...next.items)
  }
  return items
}

let cache: { at: number; value: MarketIndex } | null = null
let inflight: Promise<MarketIndex> | null = null
const TTL_MS = 60_000

async function buildMarketIndex(): Promise<MarketIndex> {
  const [chains, issuers, stocks, catalog] = await Promise.all([
    fetchChains(false),
    fetchIssuers(),
    loadAllLiquidStocks(),
    fetchStocks({ limit: 1 }),
  ])
  return {
    generatedAt: new Date().toISOString(),
    totalStocks: catalog.total,
    chains: chains.map(compactChain),
    issuers: issuers.map(compactIssuer).sort((a, b) => issuerRank(a.id) - issuerRank(b.id)),
    stocks: stocks.map(compactStock),
  }
}

async function getCachedMarketIndex(): Promise<MarketIndex> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value
  if (!inflight) {
    inflight = buildMarketIndex()
      .then((value) => {
        cache = { at: Date.now(), value }
        return value
      })
      .finally(() => {
        inflight = null
      })
  }
  try {
    return await inflight
  } catch (error) {
    // Serve the last good snapshot if the API hiccups.
    if (cache) return cache.value
    throw error
  }
}

export const getMarketIndex = createServerFn({ method: 'GET' }).handler(async (): Promise<MarketIndex> => {
  return getCachedMarketIndex()
})

export const getTradePickerIndex = createServerFn({ method: 'GET' }).handler(async (): Promise<TradePickerIndex> => {
  const index = await getCachedMarketIndex()
  const liveChains = activeChains(index)
  return {
    chains: liveChains.map((c) => c.id),
    totalTvl: liveChains.reduce((sum, c) => sum + c.tvl, 0),
    stocks: index.stocks.map((s) => ({
      ticker: s.ticker,
      name: s.name,
      logo: s.logo,
      price: s.price,
      tvl: s.tvl,
      chains: [...new Set(s.venues.filter((v) => v.tvl > 0).map((v) => v.chain))],
      symbols: [...new Set(s.venues.map((v) => v.symbol))],
    })),
  }
})

/** Shared across explorer, chains, issuers and compare so navigation reuses one fetch. */
export const marketQuery = queryOptions({
  queryKey: ['market-index'],
  queryFn: () => getMarketIndex(),
  staleTime: 5 * 60_000,
})

/** Lightweight stock picker index for /trade (~90% smaller SSR payload than marketQuery). */
export const tradePickerQuery = queryOptions({
  queryKey: ['trade-picker'],
  queryFn: () => getTradePickerIndex(),
  staleTime: 5 * 60_000,
})

/** Returns true if a search string looks like an EVM 0x address or Solana mint address. */
export function looksLikeTokenAddress(q: string): boolean {
  const s = q.trim()
  return /^0x[a-f0-9]{6,}$/i.test(s) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)
}

/* ------------------------------------------------------------------ */
/* Derived figures, shared by every page that reads the index.         */
/* ------------------------------------------------------------------ */

export { LIQUID_VENUE_USD }

/** Chains that hold at least one pool, in canonical order. */
export function activeChains(index: Pick<MarketIndex, 'chains'>): MarketChain[] {
  const live = index.chains.filter((c) => c.pools > 0 || c.tvl > 0)
  const order = sortChainIds(live.map((c) => c.id))
  return order.map((id) => live.find((c) => c.id === id)!)
}

export function tvlByChain(stock: MarketStock): Record<string, number> {
  const out: Record<string, number> = {}
  for (const v of stock.venues) out[v.chain] = (out[v.chain] ?? 0) + v.tvl
  return out
}

export function volByChain(stock: MarketStock): Record<string, number> {
  const out: Record<string, number> = {}
  for (const v of stock.venues) out[v.chain] = (out[v.chain] ?? 0) + v.vol
  return out
}

export interface SpreadInfo {
  /** Max minus min per-share price across liquid venues, over the reference, in bps. */
  bps: number | null
  /** One liquid venue reports a price far from the others. */
  outlier: boolean
  venues: number
}

/** Cross-venue price spread over venues with at least $50k liquidity. */
export function venueSpread(stock: MarketStock): SpreadInfo {
  const prices = stock.venues
    .filter((v) => v.tvl >= LIQUID_VENUE_USD && v.price && v.price > 0)
    .map((v) => (v.price as number) / (v.mult || 1))
  if (prices.length < 2) return { bps: null, outlier: false, venues: prices.length }
  const sorted = [...prices].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2

  // With only 2 venues, treat >20% divergence symmetrically rather than guessing which is right.
  if (sorted.length === 2) {
    if (Math.abs(sorted[1] / sorted[0] - 1) > 0.2) {
      return { bps: null, outlier: true, venues: prices.length }
    }
    const ref = stock.price && stock.price > 0 ? stock.price : median
    return { bps: ((sorted[1] - sorted[0]) / ref) * 10_000, outlier: false, venues: prices.length }
  }

  const outlier = sorted.some((p) => Math.abs(p / median - 1) > 0.2)
  const kept = outlier ? sorted.filter((p) => Math.abs(p / median - 1) <= 0.2) : sorted
  if (kept.length < 2) return { bps: null, outlier, venues: prices.length }
  const ref = stock.price && stock.price > 0 ? stock.price : median
  const bps = ((kept[kept.length - 1] - kept[0]) / ref) * 10_000
  return { bps, outlier, venues: prices.length }
}

export interface IssuerTotals {
  id: string
  tvl: number
  vol: number
  byChain: Record<string, { tvl: number; vol: number }>
  /** Stocks with at least one pool from this issuer. */
  liveStocks: number
  /** Stocks listed for this issuer, with or without pools. */
  listedStocks: number
}

/**
 * Per-issuer totals summed over each issuer's tokens. A pool that pairs two stock
 * tokens (NVDAon/TSLAon) counts for both, so totals can overlap slightly.
 */
export function issuerTotals(stocks: MarketStock[]): Record<string, IssuerTotals> {
  const out: Record<string, IssuerTotals> = {}
  for (const s of stocks) {
    const seenLive = new Set<string>()
    const seenListed = new Set<string>()
    for (const v of s.venues) {
      const t = (out[v.issuer] ??= { id: v.issuer, tvl: 0, vol: 0, byChain: {}, liveStocks: 0, listedStocks: 0 })
      t.tvl += v.tvl
      t.vol += v.vol
      const c = (t.byChain[v.chain] ??= { tvl: 0, vol: 0 })
      c.tvl += v.tvl
      c.vol += v.vol
      if (!seenListed.has(v.issuer)) {
        seenListed.add(v.issuer)
        t.listedStocks++
      }
      if (v.pools > 0 && !seenLive.has(v.issuer)) {
        seenLive.add(v.issuer)
        t.liveStocks++
      }
    }
  }
  return out
}

/** Sum of a stock's TVL on each of the given chains, and which chain leads. */
export function deepestChain(stock: MarketStock, chainIds: string[]) {
  const by = tvlByChain(stock)
  const vals = chainIds.map((id) => ({ id, tvl: by[id] ?? 0 })).sort((a, b) => b.tvl - a.tvl)
  const best = vals[0]
  const second = vals[1]
  return {
    by,
    best: best && best.tvl > 0 ? best.id : null,
    lead: best && best.tvl > 0 ? (second && second.tvl > 0 ? best.tvl / second.tvl : null) : null,
  }
}
