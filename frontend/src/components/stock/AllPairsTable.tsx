import { useMemo, useState } from 'react'
import { ChevronDown, ExternalLink, Layers, Sparkles } from 'lucide-react'
import type { DexPoolView } from '~/lib/types'
import { formatFeePips, formatNumber, formatPrice, formatUsd, shortenAddress } from '~/lib/format'
import { CHAIN_SLUG_TO_EVM_ID, isUniswapDexId } from '~/lib/web3'
import { ChainBadge, chainMeta, PairCategoryBadge } from '~/components/chips/Badges'

type PairFilter = 'all' | 'canonical_stable' | 'other_stable' | 'crypto' | 'stock_pair' | 'other'
type SortBy = 'tvl' | 'volume' | 'txns' | 'fee'

export function AllPairsTable({
  pools,
  orderSizeUsd,
  ticker,
  onSwapPool,
}: {
  pools: DexPoolView[]
  orderSizeUsd: number
  ticker: string
  onSwapPool?: (pool: DexPoolView) => void
}) {
  const [categoryFilter, setCategoryFilter] = useState<PairFilter>('all')
  const [chainFilter, setChainFilter] = useState<string>('all')
  const [sortBy, setSortBy] = useState<SortBy>('tvl')

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: pools.length }
    for (const p of pools) {
      map[p.pair_category] = (map[p.pair_category] || 0) + 1
    }
    return map
  }, [pools])

  const filtered = useMemo(() => {
    return pools
      .filter((p) => {
        if (categoryFilter !== 'all' && p.pair_category !== categoryFilter) return false
        if (chainFilter !== 'all' && p.chain_id !== chainFilter) return false
        return true
      })
      .sort((a, b) => {
        if (sortBy === 'volume') return b.volume_24h_usd - a.volume_24h_usd
        if (sortBy === 'txns')
          return b.txns_24h_buys + b.txns_24h_sells - (a.txns_24h_buys + a.txns_24h_sells)
        if (sortBy === 'fee') {
          const fa = a.fee_pips ?? Number.POSITIVE_INFINITY
          const fb = b.fee_pips ?? Number.POSITIVE_INFINITY
          return fa !== fb ? fa - fb : b.tvl_usd - a.tvl_usd
        }
        return b.tvl_usd - a.tvl_usd
      })
  }, [pools, categoryFilter, chainFilter, sortBy])

  const rawFilterButtons: Array<{ key: PairFilter; label: string }> = [
    { key: 'all', label: `All Pairs (${counts.all || 0})` },
    { key: 'canonical_stable', label: `Canonical Stable (${counts.canonical_stable || 0})` },
    { key: 'other_stable', label: `Other Stable (${counts.other_stable || 0})` },
    { key: 'crypto', label: `Crypto (${counts.crypto || 0})` },
    { key: 'stock_pair', label: `Stock/Stock (${counts.stock_pair || 0})` },
    { key: 'other', label: `Other (${counts.other || 0})` },
  ]
  const filterButtons = rawFilterButtons.filter((b) => b.key === 'all' || (counts[b.key] || 0) > 0)

  const availableChains = useMemo(
    () => Array.from(new Set(pools.map((p) => p.chain_id))),
    [pools],
  )

  return (
    <section className="rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sky-400">
            <Layers className="h-4 w-4" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Unrestricted Market Depth
            </span>
          </div>
          <h2 className="mt-1 text-lg font-bold text-white sm:text-xl">
            All Observed Trading Pairs for {ticker} ({pools.length})
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Every observed DEX pair across all active chains (all quote assets and venues, no limit applied).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <select
              aria-label="Filter pairs by chain"
              value={chainFilter}
              onChange={(e) => setChainFilter(e.target.value)}
              className="h-8 appearance-none rounded-lg border border-slate-700 bg-slate-900 pl-2.5 pr-7 text-xs text-slate-200 outline-none transition hover:border-slate-600"
            >
              <option value="all">All Chains ({availableChains.length})</option>
              {availableChains.map((cid) => (
                <option key={cid} value={cid}>
                  {chainMeta(cid).name}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          </div>

          <div className="relative">
            <select
              aria-label="Sort trading pairs"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortBy)}
              className="h-8 appearance-none rounded-lg border border-slate-700 bg-slate-900 pl-2.5 pr-7 text-xs text-slate-200 outline-none transition hover:border-slate-600"
            >
              <option value="tvl">Sort: TVL</option>
              <option value="volume">Sort: 24h Volume</option>
              <option value="fee">Sort: Lowest Fee</option>
              <option value="txns">Sort: 24h Txns</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          </div>
        </div>
      </div>

      {/* Category chips */}
      <div className="mt-4 flex flex-wrap gap-1.5">
        {filterButtons.map((btn) => (
          <button
            key={btn.key}
            type="button"
            onClick={() => setCategoryFilter(btn.key)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
              categoryFilter === btn.key
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-200'
            }`}
          >
            {btn.label}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
          No observed DEX pools match the current filter. This does not rule out primary minting or RFQ liquidity.
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="mt-4 hidden overflow-x-auto md:block">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-2.5 pr-3">Chain</th>
                  <th className="py-2.5 pr-3">Pair & Venue</th>
                  <th className="py-2.5 pr-3">Type</th>
                  <th className="py-2.5 pr-3 text-right" title="Observed pool fee. Get a quote for execution cost.">Pool Fee</th>
                  <th className="py-2.5 pr-3 text-right">Spot Price</th>
                  <th className="py-2.5 pr-3 text-right">Pool TVL</th>
                  <th className="py-2.5 pr-3 text-right">Order / TVL</th>
                  <th className="py-2.5 pr-3 text-right">24h Volume</th>
                  <th className="py-2.5 pr-3 text-right">24h Txns</th>
                  <th className="py-2.5 text-right">Pool</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filtered.map((p) => {
                  const sharePct = p.tvl_usd > 0 ? (orderSizeUsd / p.tvl_usd) * 100 : null
                  const totalTxns = p.txns_24h_buys + p.txns_24h_sells
                  return (
                    <tr key={p.id} className="transition hover:bg-slate-800/30">
                      <td className="py-3 pr-3">
                        <ChainBadge chainId={p.chain_id} compact />
                      </td>
                      <td className="py-3 pr-3">
                        <div className="font-mono font-semibold text-white">
                          {p.base_token_symbol} / {p.quote_token_symbol}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                          <span className="capitalize">{p.dex_id}</span>
                          {p.labels.map((l) => (
                            <span
                              key={l}
                              className="rounded bg-slate-800 px-1 py-0.2 font-mono text-[10px] text-slate-300"
                            >
                              {l}
                            </span>
                          ))}
                          <span className="font-mono text-slate-500">
                            {shortenAddress(p.pair_address)}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 pr-3">
                        <PairCategoryBadge
                          category={p.pair_category}
                          stableSymbol={p.stablecoin_symbol}
                        />
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums">
                        <PoolFeePill feePips={p.fee_pips} isDynamic={p.fee_is_dynamic} />
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-200">
                        {formatPrice(p.price_usd)}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono font-semibold tabular-nums text-white">
                        {formatUsd(p.tvl_usd)}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums">
                        {sharePct !== null ? (
                          <span
                            className={
                              sharePct <= 2
                                ? 'text-emerald-400'
                                : sharePct <= 10
                                  ? 'text-amber-300'
                                  : 'text-orange-400'
                            }
                          >
                            {sharePct < 0.01 ? '<0.01%' : `${sharePct.toFixed(2)}%`}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-200">
                        {formatUsd(p.volume_24h_usd)}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-400">
                        {formatNumber(totalTxns, 0)}
                        <span className="ml-1 text-[10px] text-slate-500">
                          ({p.txns_24h_buys}B/{p.txns_24h_sells}S)
                        </span>
                      </td>
                      <td className="py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {onSwapPool &&
                            p.chain_id in CHAIN_SLUG_TO_EVM_ID &&
                            isUniswapDexId(p.dex_id) && (
                              <button
                                type="button"
                                onClick={() => onSwapPool(p)}
                                className="inline-flex items-center gap-1 rounded-md border border-pink-500/40 bg-pink-500/15 px-2 py-1 text-[11px] font-semibold text-pink-200 transition hover:bg-pink-500/25"
                              >
                                <Sparkles className="h-3 w-3" /> Swap
                              </button>
                            )}
                          <a
                            href={p.pair_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-sky-300 hover:border-sky-500/50"
                          >
                            Open <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile card list */}
          <div className="mt-4 space-y-2.5 md:hidden">
            {filtered.map((p) => {
              const sharePct = p.tvl_usd > 0 ? (orderSizeUsd / p.tvl_usd) * 100 : null
              return (
                <div
                  key={p.id}
                  className="rounded-xl border border-slate-800 bg-[#0d141c] p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-sm font-bold text-white">
                        {p.base_token_symbol} / {p.quote_token_symbol}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <ChainBadge chainId={p.chain_id} compact />
                        <PairCategoryBadge
                          category={p.pair_category}
                          stableSymbol={p.stablecoin_symbol}
                        />
                        <PoolFeePill feePips={p.fee_pips} isDynamic={p.fee_is_dynamic} />
                        <span className="text-[11px] capitalize text-slate-400">
                          {p.dex_id} {p.labels.join(' ')}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {onSwapPool &&
                        p.chain_id in CHAIN_SLUG_TO_EVM_ID &&
                        isUniswapDexId(p.dex_id) && (
                          <button
                            type="button"
                            onClick={() => onSwapPool(p)}
                            className="inline-flex items-center gap-1 rounded-lg border border-pink-500/40 bg-pink-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-pink-200"
                          >
                            <Sparkles className="h-3 w-3" /> Swap
                          </button>
                        )}
                      <a
                        href={p.pair_url}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-sky-300"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
                    <div>
                      <div className="text-[10px] text-slate-500">TVL</div>
                      <div className="font-semibold text-white">{formatUsd(p.tvl_usd)}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">24h Vol</div>
                      <div className="text-slate-200">{formatUsd(p.volume_24h_usd)}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">Spot / Share</div>
                      <div className="text-slate-200">
                        {formatPrice(p.price_usd)}{' '}
                        {sharePct !== null && (
                          <span className="text-[10px] text-slate-400">
                            ({sharePct.toFixed(1)}%)
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}
    </section>
  )
}

function PoolFeePill({ feePips, isDynamic }: { feePips: number | null; isDynamic: boolean }) {
  const label = formatFeePips(feePips, isDynamic)
  if (label === '—') return <span className="text-slate-600">—</span>
  if (isDynamic) {
    return (
      <span className="inline-flex rounded-md border border-violet-500/30 bg-violet-500/12 px-1.5 py-0.5 text-[11px] font-medium text-violet-300">
        {label}
      </span>
    )
  }
  const color =
    (feePips ?? 0) <= 500
      ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-300'
      : (feePips ?? 0) <= 3000
        ? 'border-slate-700 bg-slate-800/80 text-slate-200'
        : 'border-amber-500/30 bg-amber-500/12 text-amber-300'
  return (
    <span className={`inline-flex rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${color}`}>
      {label}
    </span>
  )
}
