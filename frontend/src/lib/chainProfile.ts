import { createServerFn } from '@tanstack/react-start'
import { queryOptions } from '@tanstack/react-query'
import { ApiHttpError, fetchChainDetail } from './api'

/**
 * The facts about one chain that its page prints: architecture notes, links and its
 * deepest pools. The full chain payload lists every deployment (~800 kB), so the
 * server keeps only this.
 */
export interface ChainProfile {
  id: string
  name: string
  explorerUrl: string
  docsUrl: string
  stable: string
  catalogEntries: number
  uniqueUnderlyings: number
  tokensWithPools: number
  stablePairs: number
  stocksOver100k: number
  stocksOver1m: number
  top5VolumeShare: number | null
  tokenStandard: string
  sequencing: string
  governance: string
  bridging: string
  topPools: Array<{
    pair: string
    dex: string
    base: string
    quote: string
    tvl: number
    vol: number
    feePips: number | null
    url: string
  }>
}

const cache = new Map<string, { at: number; value: ChainProfile | null }>()
const TTL_MS = 5 * 60_000

type Raw = Awaited<ReturnType<typeof fetchChainDetail>>['chain'] & {
  stocks_stable_100k?: number
  stocks_stable_1m?: number
  top5_volume_share?: number
}

async function load(slug: string): Promise<ChainProfile | null> {
  try {
    const detail = await fetchChainDetail(slug)
    const c = detail.chain as Raw
    return {
      id: c.id,
      name: c.name,
      explorerUrl: c.explorer_base_url,
      docsUrl: c.docs_url,
      stable: c.canonical_stablecoin_symbol,
      catalogEntries: c.catalog_entries,
      uniqueUnderlyings: c.unique_underlyings,
      tokensWithPools: c.tokens_with_pools,
      stablePairs: c.stable_pairs,
      stocksOver100k: c.stocks_stable_100k ?? 0,
      stocksOver1m: c.stocks_stable_1m ?? 0,
      top5VolumeShare: c.top5_volume_share ?? null,
      tokenStandard: c.token_standard_summary,
      sequencing: c.sequencing_summary,
      governance: c.governance_summary,
      bridging: c.bridge_summary,
      topPools: detail.top_pools.slice(0, 8).map((p) => ({
        pair: p.pair_address,
        dex: `${p.dex_id}${p.labels.length ? ` ${p.labels.join(' ')}` : ''}`,
        base: p.base_token_symbol,
        quote: p.quote_token_symbol,
        tvl: Math.round(p.tvl_usd),
        vol: Math.round(p.volume_24h_usd),
        feePips: p.fee_pips,
        url: p.pair_url,
      })),
    }
  } catch (error) {
    if (error instanceof ApiHttpError && error.status === 404) return null
    throw error
  }
}

export const getChainProfile = createServerFn({ method: 'GET' })
  .validator((slug: unknown) => {
    if (typeof slug !== 'string' || !/^[a-z0-9-]{1,32}$/.test(slug)) throw new Error('Invalid chain')
    return slug
  })
  .handler(async ({ data: slug }): Promise<ChainProfile | null> => {
    const hit = cache.get(slug)
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value
    try {
      const value = await load(slug)
      cache.set(slug, { at: Date.now(), value })
      return value
    } catch (error) {
      if (hit) return hit.value
      throw error
    }
  })

export const chainProfileQuery = (slug: string) =>
  queryOptions({
    queryKey: ['chain-profile', slug],
    queryFn: () => getChainProfile({ data: slug }),
    staleTime: 10 * 60_000,
  })
