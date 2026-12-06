import { useMemo, useState } from 'react'
import type { DexPoolView } from '~/lib/types'
import { formatFeePips, formatNumber, formatPrice, formatUsd, shortenAddress } from '~/lib/format'
import { CHAIN_SLUG_TO_EVM_ID, isUniswapDexId } from '~/lib/web3Meta'
import { chain, sortChainIds } from '~/lib/chains'
import { ArrowUpRightIcon, ChainDot } from '~/components/ui/primitives'

type PairFilter = 'all' | 'stable' | 'crypto' | 'stock_pair' | 'other'
type SortBy = 'tvl' | 'volume' | 'txns' | 'fee'

const PAGE_STEP = 20

const CATEGORY_LABEL: Record<PairFilter, string> = {
  all: 'All',
  stable: 'Stablecoin',
  crypto: 'Crypto',
  stock_pair: 'Stock / stock',
  other: 'Other',
}

function categoryOf(p: DexPoolView): Exclude<PairFilter, 'all'> {
  if (p.pair_category === 'canonical_stable' || p.pair_category === 'other_stable') return 'stable'
  return p.pair_category
}

function dexName(p: DexPoolView) {
  const name = p.dex_id.replace(/[-_]/g, ' ')
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}${p.labels.length ? ` ${p.labels.join(' ')}` : ''}`
}

const selectCls =
  'h-8 appearance-none rounded-lg border border-edge bg-canvas pl-2.5 pr-7 text-xs text-ink outline-none hover:border-strong focus-visible:border-focus'

function Chevron() {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted"
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  )
}

export function AllPairsTable({
  pools,
  orderSizeUsd,
  onSwapPool,
}: {
  pools: DexPoolView[]
  orderSizeUsd: number
  onSwapPool?: (pool: DexPoolView) => void
}) {
  const [category, setCategory] = useState<PairFilter>('all')
  const [chainFilter, setChainFilter] = useState<string>('all')
  const [sortBy, setSortBy] = useState<SortBy>('tvl')
  const [visible, setVisible] = useState(PAGE_STEP)

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: pools.length }
    for (const p of pools) map[categoryOf(p)] = (map[categoryOf(p)] || 0) + 1
    return map
  }, [pools])

  const chains = useMemo(() => sortChainIds(pools.map((p) => p.chain_id)), [pools])

  const filtered = useMemo(
    () =>
      pools
        .filter((p) => (category === 'all' || categoryOf(p) === category) && (chainFilter === 'all' || p.chain_id === chainFilter))
        .sort((a, b) => {
          if (sortBy === 'volume') return b.volume_24h_usd - a.volume_24h_usd
          if (sortBy === 'txns') return b.txns_24h_buys + b.txns_24h_sells - (a.txns_24h_buys + a.txns_24h_sells)
          if (sortBy === 'fee') {
            const fa = a.fee_pips ?? Number.POSITIVE_INFINITY
            const fb = b.fee_pips ?? Number.POSITIVE_INFINITY
            return fa !== fb ? fa - fb : b.tvl_usd - a.tvl_usd
          }
          return b.tvl_usd - a.tvl_usd
        }),
    [pools, category, chainFilter, sortBy],
  )

  const rows = filtered.slice(0, visible)
  const remaining = filtered.length - rows.length
  const categories = (Object.keys(CATEGORY_LABEL) as PairFilter[]).filter((k) => k === 'all' || (counts[k] || 0) > 0)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Quote asset" className="flex flex-wrap gap-1.5">
          {categories.map((k) => {
            const on = category === k
            return (
              <button
                key={k}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  setCategory(k)
                  setVisible(PAGE_STEP)
                }}
                className={`flex h-[30px] items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                  on ? 'border-focus bg-chip text-ink' : 'border-edge bg-transparent text-dim hover:text-ink'
                }`}
              >
                {CATEGORY_LABEL[k]}
                <span className="num opacity-70">{counts[k] || 0}</span>
              </button>
            )
          })}
        </div>
        <div className="flex items-center gap-2">
          {chains.length > 1 && (
            <span className="relative">
              <select
                aria-label="Filter pools by chain"
                value={chainFilter}
                onChange={(e) => {
                  setChainFilter(e.target.value)
                  setVisible(PAGE_STEP)
                }}
                className={selectCls}
              >
                <option value="all">All chains</option>
                {chains.map((c) => (
                  <option key={c} value={c}>
                    {chain(c).name}
                  </option>
                ))}
              </select>
              <Chevron />
            </span>
          )}
          <span className="relative">
            <select aria-label="Sort pools" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)} className={selectCls}>
              <option value="tvl">Sort: liquidity</option>
              <option value="volume">Sort: 24h volume</option>
              <option value="fee">Sort: lowest fee</option>
              <option value="txns">Sort: 24h trades</option>
            </select>
            <Chevron />
          </span>
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="m-0 rounded-lg border border-dashed border-strong p-6 text-center text-[13px] text-dim">
          No pool matches these filters.
        </p>
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[760px] border-collapse text-left text-[13px]">
              <thead>
                <tr className="text-xs text-muted">
                  <th scope="col" className="py-2 pr-3 font-medium">Pool</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Fee</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Price</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Liquidity</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">24h volume</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">24h trades</th>
                  <th scope="col" className="py-2 pl-3 text-right font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const m = chain(p.chain_id)
                  const share = p.tvl_usd > 0 && orderSizeUsd > 0 ? orderSizeUsd / p.tvl_usd : null
                  const canSwap = Boolean(onSwapPool) && p.chain_id in CHAIN_SLUG_TO_EVM_ID && isUniswapDexId(p.dex_id)
                  return (
                    <tr key={p.id} className="border-t border-row hover:bg-hover">
                      <th scope="row" className="py-2.5 pr-3 text-left font-normal">
                        <span className="flex items-center gap-2">
                          <ChainDot id={p.chain_id} />
                          <span className="font-medium text-ink">
                            {p.base_token_symbol} / {p.quote_token_symbol}
                          </span>
                          <span className="text-xs" style={{ color: m.light }}>
                            {m.short}
                          </span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-1.5 pl-[15px] text-xs text-muted">
                          <span>{dexName(p)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{shortenAddress(p.pair_address)}</span>
                        </span>
                      </th>
                      <td className={`num px-3 py-2.5 text-right ${(p.fee_pips ?? 0) > 3000 ? 'text-warn-soft' : 'text-dim'}`}>
                        {formatFeePips(p.fee_pips, p.fee_is_dynamic)}
                      </td>
                      <td className="num px-3 py-2.5 text-right">{formatPrice(p.price_usd)}</td>
                      <td className="px-3 py-2.5 text-right">
                        <span className="num block font-medium">{formatUsd(p.tvl_usd)}</span>
                        {share !== null && (
                          <span
                            className={`num block text-[11px] ${share > 0.1 ? 'text-warn' : share > 0.02 ? 'text-warn-soft' : 'text-muted'}`}
                            title={`A ${formatUsd(orderSizeUsd)} trade is this share of the pool`}
                          >
                            {share < 0.0001 ? '<0.01%' : `${(share * 100).toFixed(share < 0.01 ? 2 : 1)}%`} of pool
                          </span>
                        )}
                      </td>
                      <td className="num px-3 py-2.5 text-right text-dim">{formatUsd(p.volume_24h_usd)}</td>
                      <td className="num px-3 py-2.5 text-right text-dim">{formatNumber(p.txns_24h_buys + p.txns_24h_sells, 0)}</td>
                      <td className="py-2.5 pl-3 text-right">
                        <span className="inline-flex items-center gap-1.5">
                          {canSwap && (
                            <button
                              type="button"
                              onClick={() => onSwapPool?.(p)}
                              className="h-7 rounded-md border border-strong bg-transparent px-2.5 text-xs font-semibold text-ink hover:border-focus"
                            >
                              Swap
                            </button>
                          )}
                          <a
                            href={p.pair_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Open ${p.base_token_symbol}/${p.quote_token_symbol} on DEX Screener`}
                            className="inline-grid h-7 w-7 place-items-center rounded-md border border-edge text-dim hover:border-strong hover:text-ink"
                          >
                            <ArrowUpRightIcon size={12} />
                          </a>
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <ul className="m-0 flex list-none flex-col gap-2 p-0 md:hidden">
            {rows.map((p) => {
              const m = chain(p.chain_id)
              const canSwap = Boolean(onSwapPool) && p.chain_id in CHAIN_SLUG_TO_EVM_ID && isUniswapDexId(p.dex_id)
              return (
                <li key={p.id} className="rounded-lg border border-line bg-canvas p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 font-medium">
                        <ChainDot id={p.chain_id} />
                        {p.base_token_symbol} / {p.quote_token_symbol}
                      </div>
                      <div className="mt-0.5 text-xs text-muted">
                        <span style={{ color: m.light }}>{m.short}</span> · {dexName(p)} · {formatFeePips(p.fee_pips, p.fee_is_dynamic)}
                      </div>
                    </div>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {canSwap && (
                        <button
                          type="button"
                          onClick={() => onSwapPool?.(p)}
                          className="h-7 rounded-md border border-strong bg-transparent px-2.5 text-xs font-semibold text-ink"
                        >
                          Swap
                        </button>
                      )}
                      <a
                        href={p.pair_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Open on DEX Screener"
                        className="inline-grid h-7 w-7 place-items-center rounded-md border border-edge text-dim"
                      >
                        <ArrowUpRightIcon size={12} />
                      </a>
                    </span>
                  </div>
                  <div className="num mt-2 flex justify-between text-xs text-dim">
                    <span>
                      <span className="font-medium text-ink">{formatUsd(p.tvl_usd)}</span> liquidity
                    </span>
                    <span>{formatUsd(p.volume_24h_usd)} 24h</span>
                    <span>{formatPrice(p.price_usd)}</span>
                  </div>
                </li>
              )
            })}
          </ul>

          {remaining > 0 && (
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setVisible((n) => n + 25)}
                className="h-8 rounded-lg border border-strong bg-transparent px-3 text-xs font-medium text-ink hover:border-focus"
              >
                Show {Math.min(25, remaining)} more
              </button>
              {remaining > 25 && (
                <button
                  type="button"
                  onClick={() => setVisible(filtered.length)}
                  className="border-0 bg-transparent p-0 text-xs text-dim hover:text-ink"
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
