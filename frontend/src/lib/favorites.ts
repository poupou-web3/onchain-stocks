import { useCallback, useEffect, useState } from 'react'
import type { StockListItem } from './types'
import { formatUsd } from './format'
import { chainMeta, shortProviderName } from '~/components/chips/Badges'

const STORAGE_KEY = 'stockchain_favorites_v1'
const SYNC_EVENT = 'stockchain:favorites-updated'

function readStoredFavorites(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return Array.from(
      new Set(
        parsed
          .filter((v): v is string => typeof v === 'string')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
      ),
    )
  } catch {
    return []
  }
}

function writeStoredFavorites(tickers: string[]) {
  if (typeof window === 'undefined') return
  const clean = Array.from(
    new Set(tickers.map((s) => s.trim().toUpperCase()).filter(Boolean)),
  )
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean))
    window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: clean }))
  } catch {
    // Ignore storage quota errors
  }
}

export function useFavorites() {
  const [favorites, setFavoritesState] = useState<string[]>([])
  const [hydrated, setHydrated] = useState(false)

  useEffect(() => {
    setFavoritesState(readStoredFavorites())
    setHydrated(true)

    const onCustom = (e: Event) => {
      const detail = (e as CustomEvent<string[]>).detail
      if (Array.isArray(detail)) setFavoritesState(detail)
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setFavoritesState(readStoredFavorites())
      }
    }

    window.addEventListener(SYNC_EVENT, onCustom)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(SYNC_EVENT, onCustom)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const isFavorite = useCallback(
    (ticker: string) => favorites.includes(ticker.toUpperCase()),
    [favorites],
  )

  const toggleFavorite = useCallback((ticker: string) => {
    const norm = ticker.trim().toUpperCase()
    if (!norm) return
    const current = readStoredFavorites()
    const next = current.includes(norm)
      ? current.filter((t) => t !== norm)
      : [...current, norm]
    writeStoredFavorites(next)
    setFavoritesState(next)
  }, [])

  const setFavorites = useCallback((tickers: string[]) => {
    writeStoredFavorites(tickers)
    setFavoritesState(readStoredFavorites())
  }, [])

  const clearFavorites = useCallback(() => {
    writeStoredFavorites([])
    setFavoritesState([])
  }, [])

  return {
    favorites,
    hydrated,
    count: favorites.length,
    isFavorite,
    toggleFavorite,
    setFavorites,
    clearFavorites,
  }
}

export interface StockVenueRecommendation {
  winnerChainId: string | null
  winnerIssuerId: string | null
  winnerProviderName: string
  winnerTokenSymbol: string
  winnerTvlUsd: number
  exclusive: boolean
  reason: string
}

export interface ChainWatchlistScore {
  chainId: string
  chainName: string
  wins: number
  covered: number
  liquid: number
  /** Sum of best SINGLE-provider TVL per stock on this chain (never sums non-fungible tokens!) */
  usableTvlUsd: number
  usableVolume24hUsd: number
  weakestPoolTvlUsd: number | null
  exclusiveTickers: string[]
  points: number
}

export interface WatchlistVerdict {
  totalStocks: number
  overallWinnerChainId: string | null // null = 'split' or 'none'
  isSplit: boolean
  headline: string
  summary: string
  chainsRanked: ChainWatchlistScore[]
  perStock: Record<string, StockVenueRecommendation>
}

/**
 * Picks the single best non-blended (Provider x Chain) venue for a stock.
 */
export function recommendVenueForStock(item: StockListItem): StockVenueRecommendation {
  if (!item.venues || item.venues.length === 0) {
    return {
      winnerChainId: null,
      winnerIssuerId: null,
      winnerProviderName: '',
      winnerTokenSymbol: '',
      winnerTvlUsd: 0,
      exclusive: false,
      reason: 'Unavailable',
    }
  }

  const distinctChains = new Set(item.venues.map((v) => v.chain_id))
  const exclusive = distinctChains.size === 1

  // Score each non-blended (Provider x Chain) venue individually
  const scored = [...item.venues].sort((a, b) => {
    const scoreA = a.all_tvl_usd * 0.65 + a.all_volume_24h_usd * 0.35
    const scoreB = b.all_tvl_usd * 0.65 + b.all_volume_24h_usd * 0.35
    if (scoreB !== scoreA) return scoreB - scoreA
    return (b.implied_market_cap_usd ?? 0) - (a.implied_market_cap_usd ?? 0)
  })

  const top = scored[0]
  const runnerUp = scored.find((v) => v.chain_id !== top.chain_id)

  if (exclusive) {
    return {
      winnerChainId: top.chain_id,
      winnerIssuerId: top.issuer_id,
      winnerProviderName: shortProviderName(top.issuer_id, top.issuer_name),
      winnerTokenSymbol: top.token_symbol,
      winnerTvlUsd: top.all_tvl_usd,
      exclusive: true,
      reason: top.all_tvl_usd > 0 ? `${chainMeta(top.chain_id).short} only` : `${chainMeta(top.chain_id).short} only (mint/catalog)`,
    }
  }

  if (top.all_tvl_usd <= 0) {
    return {
      winnerChainId: top.chain_id,
      winnerIssuerId: top.issuer_id,
      winnerProviderName: shortProviderName(top.issuer_id, top.issuer_name),
      winnerTokenSymbol: top.token_symbol,
      winnerTvlUsd: 0,
      exclusive: false,
      reason: 'No DEX pools yet',
    }
  }

  let reason = 'Deepest venue'
  if (!runnerUp || runnerUp.all_tvl_usd <= 0) {
    reason = 'Only chain with DEX pools'
  } else {
    const tvlRatio = top.all_tvl_usd / runnerUp.all_tvl_usd
    const volRatio = top.all_volume_24h_usd / Math.max(runnerUp.all_volume_24h_usd, 1)
    if (tvlRatio >= 1.25) {
      reason = `${tvlRatio.toFixed(1)}× TVL vs ${chainMeta(runnerUp.chain_id).short}`
    } else if (volRatio >= 1.25) {
      reason = `${volRatio.toFixed(1)}× 24h vol`
    } else {
      reason = 'Slightly deeper'
    }
  }

  return {
    winnerChainId: top.chain_id,
    winnerIssuerId: top.issuer_id,
    winnerProviderName: shortProviderName(top.issuer_id, top.issuer_name),
    winnerTokenSymbol: top.token_symbol,
    winnerTvlUsd: top.all_tvl_usd,
    exclusive: false,
    reason,
  }
}

export function computeWatchlistVerdict(items: StockListItem[]): WatchlistVerdict {
  const perStock: Record<string, StockVenueRecommendation> = {}
  const chainMap = new Map<string, ChainWatchlistScore>()

  const getOrInit = (cid: string, name?: string): ChainWatchlistScore => {
    let entry = chainMap.get(cid)
    if (!entry) {
      entry = {
        chainId: cid,
        chainName: name || chainMeta(cid).name,
        wins: 0,
        covered: 0,
        liquid: 0,
        usableTvlUsd: 0,
        usableVolume24hUsd: 0,
        weakestPoolTvlUsd: null,
        exclusiveTickers: [],
        points: 0,
      }
      chainMap.set(cid, entry)
    }
    return entry
  }

  for (const item of items) {
    const rec = recommendVenueForStock(item)
    perStock[item.ticker] = rec

    const chainIdsForItem = Object.keys(item.by_chain)
    for (const cid of chainIdsForItem) {
      const m = item.by_chain[cid]
      const entry = getOrInit(cid, m.chain_name)
      entry.covered += 1
      // Use BEST SINGLE PROVIDER TVL & volume per stock on this chain (never inflate non-fungible tokens!)
      entry.usableTvlUsd += m.best_provider_tvl_usd
      entry.usableVolume24hUsd += m.best_provider_volume_24h_usd
      if (m.best_provider_pools > 0) {
        entry.liquid += 1
      }
      if (m.best_provider_largest_pool_tvl_usd !== null) {
        entry.weakestPoolTvlUsd =
          entry.weakestPoolTvlUsd === null
            ? m.best_provider_largest_pool_tvl_usd
            : Math.min(entry.weakestPoolTvlUsd, m.best_provider_largest_pool_tvl_usd)
      }
      if (chainIdsForItem.length === 1) {
        entry.exclusiveTickers.push(item.ticker)
      }
    }

    if (rec.winnerChainId) {
      const winEntry = getOrInit(rec.winnerChainId)
      winEntry.wins += 1
    }
  }

  const chainsRanked = Array.from(chainMap.values())
  const maxUsableTvl = Math.max(...chainsRanked.map((c) => c.usableTvlUsd), 0)
  const maxUsableVol = Math.max(...chainsRanked.map((c) => c.usableVolume24hUsd), 0)

  for (const c of chainsRanked) {
    c.points =
      c.wins * 4 +
      c.liquid * 2 +
      c.covered +
      (maxUsableTvl > 0 && c.usableTvlUsd === maxUsableTvl ? 3 : 0) +
      (maxUsableVol > 0 && c.usableVolume24hUsd === maxUsableVol ? 1 : 0)
  }

  chainsRanked.sort(
    (a, b) =>
      b.points - a.points ||
      b.wins - a.wins ||
      b.usableTvlUsd - a.usableTvlUsd,
  )

  if (items.length === 0 || chainsRanked.length === 0) {
    return {
      totalStocks: 0,
      overallWinnerChainId: null,
      isSplit: false,
      headline: 'Add stocks to compare chains',
      summary: 'Star your favorite stocks to compare every chain using each chain’s deepest single provider per stock.',
      chainsRanked: [],
      perStock,
    }
  }

  const top = chainsRanked[0]
  const second = chainsRanked[1]
  const isSplit = Boolean(second && top.points - second.points <= 1 && second.wins > 0)

  const exclusiveNotes = chainsRanked
    .filter((c) => c.chainId !== top.chainId && c.exclusiveTickers.length > 0)
    .map((c) => `${c.exclusiveTickers.join(', ')} only on ${chainMeta(c.chainId).short}`)

  const headline = isSplit
    ? `Split — ${chainMeta(top.chainId).short} & ${chainMeta(second.chainId).short}`
    : `Advantage ${top.chainName}`

  const summary = isSplit
    ? `${top.chainName} (${top.wins} wins · ${formatUsd(top.usableTvlUsd)} single-provider TVL) and ${second.chainName} (${second.wins} wins · ${formatUsd(second.usableTvlUsd)}) are neck-and-neck on your watchlist.`
    : `${top.chainName} leads on ${top.wins} of ${items.length} favorite${items.length === 1 ? '' : 's'} with ${formatUsd(top.usableTvlUsd)} single-provider usable TVL${second ? ` vs ${formatUsd(second.usableTvlUsd)} on ${second.chainName}` : ''}.${exclusiveNotes.length > 0 ? ` Note: ${exclusiveNotes.join('; ')}.` : ''}`

  return {
    totalStocks: items.length,
    overallWinnerChainId: isSplit ? null : top.chainId,
    isSplit,
    headline,
    summary,
    chainsRanked,
    perStock,
  }
}
