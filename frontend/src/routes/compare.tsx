import { useEffect, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { GitCompareArrows, Plus, Star, X } from 'lucide-react'
import { fetchCompare } from '~/lib/api'
import type { CompareResponse } from '~/lib/types'
import { formatUsd } from '~/lib/format'
import { buildSeoHead } from '~/lib/seo'
import { computeWatchlistVerdict, recommendVenueForStock, useFavorites } from '~/lib/favorites'
import {
  ChainBadge,
  chainMeta,
  DividendChip,
  shortProviderName,
  StockAvatar,
} from '~/components/chips/Badges'
import { WatchlistVerdictCard } from '~/components/explorer/WatchlistVerdictCard'

const COMPARE_CHAINS = [
  'base',
  'robinhood',
  'solana',
  'ethereum',
  'bsc',
  'xlayer',
  'ink',
  'hyperevm',
  'ton',
] as const
const BASKET_LIMIT = 25
const DEFAULT_TICKERS = ['AAPL', 'NVDA', 'META', 'TSLA', 'NKE']

function basketTickers(value: string) {
  return [...new Set(value.trim().toUpperCase().split(/[\s,]+/).filter(Boolean))]
}

const PRESETS = [
  { label: 'Magnificent 7', tickers: ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA'] },
  { label: 'Dividend Blue Chips', tickers: ['AAPL', 'NKE', 'MSFT', 'JNJ', 'XOM', 'KO'] },
  { label: 'Crypto & ETFs', tickers: ['MSTR', 'COIN', 'CRCL', 'SPY', 'QQQ'] },
]

export const Route = createFileRoute('/compare')({
  validateSearch: (search: Record<string, unknown>) => ({
    tickers: typeof search.tickers === 'string' ? search.tickers : undefined,
  }),
  loaderDeps: ({ search }) => ({ tickers: search.tickers }),
  loader: async ({ deps }) => {
    const parsed = basketTickers(deps.tickers ?? '')
    return fetchCompare((parsed.length ? parsed : DEFAULT_TICKERS).slice(0, BASKET_LIMIT), 25_000)
  },
  head: () =>
    buildSeoHead({
      title: 'Compare Stock Baskets Across 9 Chains',
      description:
        'Compare multi-stock baskets across Base, Robinhood Chain, Solana, Ethereum, BNB Chain, X Layer, Ink, HyperEVM, and TON: non-blended single-provider TVL, 24h DEX volume, weakest-link liquidity bottleneck, and dividend mechanics.',
      path: '/compare',
    }),
  component: ComparePage,
})

function ComparePage() {
  const initial = Route.useLoaderData()
  const search = Route.useSearch()
  const { favorites, count: favCount, setFavorites } = useFavorites()
  const [tickers, setTickers] = useState(initial.requested_tickers)
  const [input, setInput] = useState('')
  const [limitHit, setLimitHit] = useState(() => basketTickers(search.tickers ?? '').length > BASKET_LIMIT)
  const [orderSizeInput, setOrderSizeInput] = useState('25000')
  const parsedOrderSize = Number(orderSizeInput)
  const orderSize =
    orderSizeInput.trim() !== '' && Number.isFinite(parsedOrderSize) && parsedOrderSize >= 0
      ? parsedOrderSize
      : 0

  useEffect(() => {
    setTickers(initial.requested_tickers)
    setLimitHit(basketTickers(search.tickers ?? '').length > BASKET_LIMIT)
  }, [initial.requested_tickers, search.tickers])

  const { data } = useQuery({
    queryKey: ['compare', tickers.join(','), orderSize],
    queryFn: () => fetchCompare(tickers, orderSize),
    initialData:
      tickers.join(',') === initial.requested_tickers.join(',') && orderSize === 25_000
        ? initial
        : undefined,
    placeholderData: (prev) => prev ?? initial,
    enabled: tickers.length > 0,
  })

  const active: CompareResponse = tickers.length ? data ?? initial : {
    requested_tickers: [],
    missing_tickers: [],
    order_size_usd: orderSize,
    equal_weight_per_stock_usd: 0,
    unallocated_order_usd: orderSize,
    basket_summary: {},
    items: [],
  }
  const verdict = active.items.length > 0 ? computeWatchlistVerdict(active.items) : null

  const addTicker = () => {
    const next = basketTickers([...tickers, input].join(','))
    setLimitHit(next.length > BASKET_LIMIT)
    setTickers(next.slice(0, BASKET_LIMIT))
    setInput('')
  }

  return (
    <div className="space-y-6">
      <div>
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-400">
          <GitCompareArrows className="h-4 w-4" /> Basket & Constituent Comparator
        </div>
        <h1 className="mt-1 text-2xl font-bold text-white sm:text-3xl">
          Compare Stocks Across 9 Chains
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Test a single stock or multi-stock basket to see coverage, non-blended single-provider liquidity, and the weakest constituent pool on each chain.
        </p>
      </div>

      {/* Controls */}
      <section className="rounded-2xl border border-slate-800 bg-[#101822] p-4 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-400">Presets:</span>
          {favCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setLimitHit(favorites.length > BASKET_LIMIT)
                setTickers(favorites.slice(0, BASKET_LIMIT))
              }}
              className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
            >
              <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
              My Favorites ({favCount})
            </button>
          )}
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                setLimitHit(false)
                setTickers(p.tickers)
              }}
              className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-medium text-slate-200 hover:border-emerald-500/40"
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setFavorites(tickers)}
            className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-medium text-slate-300 hover:border-amber-500/40 hover:text-amber-200"
          >
            <Star className="h-3 w-3" /> Save Basket as Favorites
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="text-[11px] uppercase tracking-wider text-slate-400">
              Add Ticker(s)
            </label>
            <div className="mt-1 flex gap-2">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addTicker()
                  }
                }}
                placeholder="e.g. MSFT, SPY, PLTR..."
                className="w-full rounded-xl border border-slate-700 bg-[#0b1117] px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={addTicker}
                className="inline-flex items-center gap-1 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
              >
                <Plus className="h-4 w-4" /> Add
              </button>
            </div>
          </div>

          <div>
            <label className="text-[11px] uppercase tracking-wider text-slate-400">
              Total Basket Investment ($)
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={orderSizeInput}
              onChange={(e) => {
                const raw = e.target.value.replace(/,/g, '')
                if (raw === '' || /^\d*\.?\d*$/.test(raw)) {
                  setOrderSizeInput(raw)
                }
              }}
              onBlur={() => {
                if (orderSizeInput.trim() === '') {
                  setOrderSizeInput('0')
                }
              }}
              placeholder="0"
              className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b1117] px-3 py-2 font-mono text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {tickers.map((t) => (
            <span
              key={t}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-3 py-1 font-mono text-xs font-semibold text-white"
            >
              {t}
              <button
                type="button"
                onClick={() => {
                  setLimitHit(false)
                  setTickers((prev) => prev.filter((x) => x !== t))
                }}
                className="text-slate-400 hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
        {limitHit && <p className="text-xs text-amber-300">Showing the first {BASKET_LIMIT} distinct tickers.</p>}
      </section>

      {/* Overall Advantage Verdict */}
      {verdict && (
        <WatchlistVerdictCard
          verdict={verdict}
          favorites={tickers}
          onClear={() => {
            setLimitHit(false)
            setTickers([])
          }}
        />
      )}

      {/* Chain Basket Summary Cards */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {COMPARE_CHAINS.filter((cid) => active.basket_summary[cid]).map((cid) => {
          const sum = active.basket_summary[cid]
          return (
            <div key={cid} className="rounded-2xl border border-slate-800 bg-[#101822] p-4">
              <div className="flex items-center justify-between gap-2">
                <ChainBadge chainId={cid} compact />
                <span className="font-mono text-[10px] text-slate-500">
                  {formatUsd(active.equal_weight_per_stock_usd)}/ea
                </span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <div>
                  <div className="text-[10px] text-slate-400">Covered</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-white">
                    {sum.covered_count}/{active.requested_tickers.length}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">With DEX</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-white">
                    {sum.with_dex_liquidity_count}/{active.requested_tickers.length}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">Best-Venue TVL</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-white">
                    {formatUsd(sum.total_tvl_usd)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">Weakest Pool</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-amber-300">
                    {formatUsd(sum.weakest_largest_pool_tvl_usd)}
                  </div>
                </div>
              </div>
            </div>
          )
        })}
      </section>

      {active.missing_tickers.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          Not found in any active chain catalog:{' '}
          <span className="font-mono font-bold">{active.missing_tickers.join(', ')}</span>
          {' · '}{formatUsd(active.unallocated_order_usd)} unallocated
        </div>
      )}

      {/* Constituent Comparison Table */}
      <section className="overflow-hidden rounded-2xl border border-slate-800 bg-[#101822]">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-[#0d141c] text-[11px] uppercase tracking-wider text-slate-400">
                <th className="px-4 py-3">Stock</th>
                <th className="px-3 py-3">Best Venue</th>
                {COMPARE_CHAINS.map((cid) => (
                  <th key={cid} className={`px-3 py-3 text-right ${chainMeta(cid).text}`}>
                    {chainMeta(cid).short}
                  </th>
                ))}
                <th className="px-4 py-3">Dividends</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {active.items.map((item) => {
                const rec = recommendVenueForStock(item)
                return (
                  <tr key={item.ticker} className="hover:bg-slate-800/30">
                    <td className="px-4 py-3">
                      <Link
                        to="/stocks/$ticker"
                        params={{ ticker: item.ticker }}
                        className="flex items-center gap-2.5"
                      >
                        <StockAvatar ticker={item.ticker} logoUrl={item.logo_url} size="sm" />
                        <div>
                          <div className="font-mono font-bold text-white hover:text-emerald-300">
                            {item.ticker}
                          </div>
                          <div className="max-w-[160px] truncate text-[11px] text-slate-400">
                            {item.name}
                          </div>
                        </div>
                      </Link>
                    </td>
                    <td className="px-3 py-3">
                      {rec.winnerChainId ? (
                        <div>
                          <div className="flex items-center gap-1.5">
                            <ChainBadge chainId={rec.winnerChainId} compact />
                            <span className="text-[11px] font-medium text-slate-200">
                              {rec.winnerProviderName}
                            </span>
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                            {rec.reason}
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                    {COMPARE_CHAINS.map((cid) => {
                      const m = item.by_chain[cid]
                      return (
                        <td key={cid} className="px-3 py-3 text-right font-mono tabular-nums">
                          {m ? (
                            <div>
                              <div className="font-semibold text-slate-100">
                                {formatUsd(m.best_provider_tvl_usd)}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {m.best_provider_id
                                  ? `${shortProviderName(m.best_provider_id)} · `
                                  : ''}
                                {m.observed_pool_count}p
                              </div>
                            </div>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                      )
                    })}
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {Array.from(
                          new Map(item.dividend_chips.map((c) => [c.mode, c])).values(),
                        ).map((c) => (
                          <DividendChip key={c.mode} mode={c.mode} label={c.label} compact />
                        ))}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
