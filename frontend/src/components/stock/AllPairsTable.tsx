import { useMemo, useState } from 'react'
import { ChevronDown, ExternalLink, Sparkles } from 'lucide-react'
import type { DexPoolView } from '~/lib/types'
import { formatFeePips, formatNumber, formatPrice, formatUsd, shortenAddress } from '~/lib/format'
import { CHAIN_SLUG_TO_EVM_ID, isUniswapDexId } from '~/lib/web3'
import { ChainBadge, chainMeta, PairCategoryBadge } from '~/components/chips/Badges'

type PairFilter = 'all' | 'canonical_stable' | 'other_stable' | 'crypto' | 'stock_pair' | 'other'
type SortBy = 'tvl' | 'volume' | 'txns' | 'fee'

const PAGE_STEP = 20

export function AllPairsTable({
  pools,
  orderSizeUsd,
  onSwapPool,
}: {
  pools: DexPoolView[]
  orderSizeUsd: number
  onSwapPool?: (pool: DexPoolView) => void
}) {
  const [categoryFilter, setCategoryFilter] = useState<PairFilter>('all')
  const [chainFilter, setChainFilter] = useState<string>('all')
  const [sortBy, setSortBy] = useState<SortBy>('tvl')
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_STEP)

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

  const visible = filtered.slice(0, visibleCount)
  const remaining = filtered.length - visible.length

  const rawFilterButtons: Array<{ key: PairFilter; label: string }> = [
    { key: 'all', label: `All (${counts.all || 0})` },
    { key: 'canonical_stable', label: `Canonical (${counts.canonical_stable || 0})` },
    { key: 'other_stable', label: `Stable (${counts.other_stable || 0})` },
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
    <div className="space-y-3">
      {/* Compact Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          {filterButtons.map((btn) => (
            <button
              key={btn.key}
              type="button"
              onClick={() => {
                setCategoryFilter(btn.key)
                setVisibleCount(PAGE_STEP)
              }}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                categoryFilter === btn.key
                  ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                  : 'border-slate-800/90 bg-[#0b1117] text-slate-400 hover:text-slate-200'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          {availableChains.length > 1 && (
            <div className="relative">
              <select
                aria-label="Filter pairs by chain"
                value={chainFilter}
                onChange={(e) => {
                  setChainFilter(e.target.value)
                  setVisibleCount(PAGE_STEP)
                }}
                className="h-7 appearance-none rounded-lg border border-slate-800 bg-[#0b1117] pl-2.5 pr-6 text-[11px] text-slate-200 outline-none hover:border-slate-700"
              >
                <option value="all">All Chains ({availableChains.length})</option>
                {availableChains.map((cid) => (
                  <option key={cid} value={cid}>
                    {chainMeta(cid).short}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
            </div>
          )}

          <div className="relative">
            <select
              aria-label="Sort trading pairs"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortBy)}
              className="h-7 appearance-none rounded-lg border border-slate-800 bg-[#0b1117] pl-2.5 pr-6 text-[11px] text-slate-200 outline-none hover:border-slate-700"
            >
              <option value="tvl">TVL</option>
              <option value="volume">24h Vol</option>
              <option value="fee">Lowest Fee</option>
              <option value="txns">24h Txns</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
          No observed DEX pools match the current filter.
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-2">Pair & Venue</th>
                  <th className="px-2 py-2 text-right" title="Observed pool fee">Fee</th>
                  <th className="px-2 py-2 text-right">Spot</th>
                  <th className="px-2 py-2 text-right">TVL</th>
                  <th className="px-2 py-2 text-right">24h Vol</th>
                  <th className="px-2 py-2 text-right">Txns</th>
                  <th className="pl-2 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {visible.map((p) => {
                  const sharePct = p.tvl_usd > 0 ? (orderSizeUsd / p.tvl_usd) * 100 : null
                  const totalTxns = p.txns_24h_buys + p.txns_24h_sells
                  const m = chainMeta(p.chain_id)
                  const canSwap =
                    Boolean(onSwapPool) &&
                    p.chain_id in CHAIN_SLUG_TO_EVM_ID &&
                    isUniswapDexId(p.dex_id)
                  return (
                    <tr key={p.id} className="transition hover:bg-slate-800/25">
                      <td className="py-2.5 pr-2">
                        <div className="flex items-center gap-1.5">
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${m.dot}`} />
                          <span className="font-mono font-semibold text-white">
                            {p.base_token_symbol}/{p.quote_token_symbol}
                          </span>
                          <span className={`text-[10px] ${m.text}`}>{m.short}</span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 pl-3 text-[10px] text-slate-500">
                          <span className="capitalize text-slate-400">
                            {p.dex_id}
                            {p.labels.length > 0 ? ` ${p.labels.join(' ')}` : ''}
                          </span>
                          <span>·</span>
                          <span className="font-mono">{shortenAddress(p.pair_address)}</span>
                        </div>
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono tabular-nums">
                        <PoolFeePill feePips={p.fee_pips} isDynamic={p.fee_is_dynamic} />
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono tabular-nums text-slate-300">
                        {formatPrice(p.price_usd)}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono tabular-nums">
                        <div className="font-semibold text-white">{formatUsd(p.tvl_usd)}</div>
                        {sharePct !== null && orderSizeUsd > 0 && (
                          <div
                            title={`Your ${formatUsd(orderSizeUsd)} order vs pool TVL`}
                            className={`text-[10px] ${
                              sharePct <= 2
                                ? 'text-emerald-400/80'
                                : sharePct <= 10
                                  ? 'text-amber-300/85'
                                  : 'text-orange-400/90'
                            }`}
                          >
                            {sharePct < 0.01 ? '<0.01%' : `${sharePct.toFixed(1)}%`} ord
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono tabular-nums text-slate-300">
                        {formatUsd(p.volume_24h_usd)}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono tabular-nums text-slate-400">
                        {formatNumber(totalTxns, 0)}
                      </td>
                      <td className="pl-2 py-2.5 text-right">
                        <div className="inline-flex items-center justify-end gap-1">
                          {canSwap && (
                            <button
                              type="button"
                              onClick={() => onSwapPool?.(p)}
                              className="inline-flex items-center gap-1 rounded-md border border-pink-500/35 bg-pink-500/12 px-2 py-1 text-[11px] font-semibold text-pink-200 transition hover:bg-pink-500/22"
                            >
                              <Sparkles className="h-2.5 w-2.5" /> Swap
                            </button>
                          )}
                          <a
                            href={p.pair_url}
                            target="_blank"
                            rel="noreferrer"
                            title="Open pool on DEX Screener"
                            className="inline-flex items-center rounded-md border border-slate-800 bg-[#0b1117] p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-sky-300"
                          >
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile compact list */}
          <div className="space-y-2 md:hidden">
            {visible.map((p) => {
              const canSwap =
                Boolean(onSwapPool) &&
                p.chain_id in CHAIN_SLUG_TO_EVM_ID &&
                isUniswapDexId(p.dex_id)
              return (
                <div
                  key={p.id}
                  className="rounded-xl border border-slate-800/80 bg-[#0b1117] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-xs font-bold text-white">
                        {p.base_token_symbol} / {p.quote_token_symbol}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <ChainBadge chainId={p.chain_id} compact />
                        <PairCategoryBadge
                          category={p.pair_category}
                          stableSymbol={p.stablecoin_symbol}
                        />
                        <PoolFeePill feePips={p.fee_pips} isDynamic={p.fee_is_dynamic} />
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {canSwap && (
                        <button
                          type="button"
                          onClick={() => onSwapPool?.(p)}
                          className="inline-flex items-center gap-1 rounded-md border border-pink-500/35 bg-pink-500/12 px-2 py-1 text-[11px] font-semibold text-pink-200"
                        >
                          <Sparkles className="h-2.5 w-2.5" /> Swap
                        </button>
                      )}
                      <a
                        href={p.pair_url}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-md border border-slate-800 bg-slate-900 p-1.5 text-sky-300"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>
                  <div className="mt-2 flex items-center justify-between font-mono text-[11px] tabular-nums text-slate-400">
                    <span>
                      TVL <strong className="text-white">{formatUsd(p.tvl_usd)}</strong>
                    </span>
                    <span>Vol {formatUsd(p.volume_24h_usd)}</span>
                    <span>{formatPrice(p.price_usd)}</span>
                  </div>
                </div>
              )
            })}
          </div>

          {remaining > 0 && (
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setVisibleCount((n) => n + 25)}
                className="rounded-lg border border-slate-800 bg-[#0b1117] px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:text-white"
              >
                Show {Math.min(25, remaining)} more ({remaining} left)
              </button>
              {remaining > 25 && (
                <button
                  type="button"
                  onClick={() => setVisibleCount(filtered.length)}
                  className="text-xs text-slate-500 hover:text-slate-300"
                >
                  Show all {filtered.length}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function PoolFeePill({ feePips, isDynamic }: { feePips: number | null; isDynamic: boolean }) {
  const label = formatFeePips(feePips, isDynamic)
  if (label === '—') return <span className="text-slate-600">—</span>
  if (isDynamic) {
    return (
      <span className="inline-flex rounded border border-violet-500/30 bg-violet-500/12 px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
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
    <span className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium ${color}`}>
      {label}
    </span>
  )
}
