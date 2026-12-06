import { useEffect, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Plus, Star, X } from 'lucide-react'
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
  'hedera',
] as const
const BASKET_LIMIT = 25
const DEFAULT_TICKERS = ['AAPL', 'NVDA', 'META', 'TSLA', 'NKE']

function basketTickers(value: string) {
  return [...new Set(value.trim().toUpperCase().split(/[\s,]+/).filter(Boolean))]
}

const PRESETS = [
  { label: 'Mag 7', tickers: ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA'] },
  { label: 'Dividends', tickers: ['AAPL', 'NKE', 'MSFT', 'JNJ', 'XOM', 'KO'] },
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
      title: 'Compare Stock Baskets Across 10 Chains',
      description:
        'Compare multi-stock baskets across Base, Robinhood Chain, Solana, Ethereum, BNB Chain, X Layer, Ink, HyperEVM, TON, and Hedera: non-blended single-provider TVL, 24h DEX volume, weakest-link liquidity bottleneck, and dividend mechanics.',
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
  const [limitHit, setLimitHit] = useState(
    () => basketTickers(search.tickers ?? '').length > BASKET_LIMIT,
  )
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

  const active: CompareResponse = tickers.length
    ? (data ?? initial)
    : {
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
    <div className="space-y-4">
      {/* Compact Header */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <h1 className="text-lg font-semibold tracking-tight text-white sm:text-xl">
            Compare Basket
          </h1>
          <span className="text-xs text-slate-500">
            Non-blended single-provider liquidity &amp; weakest pool across 10 chains
          </span>
        </div>
      </div>

      {/* Compact Controls */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#101822] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {favCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setLimitHit(favorites.length > BASKET_LIMIT)
                setTickers(favorites.slice(0, BASKET_LIMIT))
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
            >
              <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
              Favorites ({favCount})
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
              className="rounded-lg border border-slate-800 bg-[#0b1117] px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:text-white"
            >
              {p.label}
            </button>
          ))}
          {tickers.length > 0 && (
            <button
              type="button"
              onClick={() => setFavorites(tickers)}
              className="ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0b1117] px-2.5 py-1 text-xs text-slate-400 transition hover:border-amber-500/40 hover:text-amber-200"
            >
              <Star className="h-3 w-3" /> Save as Favorites
            </button>
          )}
        </div>

        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="flex gap-2 sm:col-span-2">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addTicker()
                }
              }}
              placeholder="Add tickers (e.g. MSFT, SPY, PLTR)…"
              className="w-full rounded-xl border border-slate-800 bg-[#0b1117] px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-500 sm:text-sm"
            />
            <button
              type="button"
              onClick={addTicker}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
            >
              <Plus className="h-3.5 w-3.5" /> Add
            </button>
          </div>

          <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#0b1117] px-3 py-1.5">
            <span className="shrink-0 text-[11px] text-slate-500">Basket $</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label="Total Basket Investment ($)"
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
              className="w-full bg-transparent text-right font-mono text-xs text-white outline-none sm:text-sm"
            />
          </div>
        </div>

        {tickers.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {tickers.map((t) => (
              <span
                key={t}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0b1117] px-2.5 py-0.5 font-mono text-xs font-semibold text-white"
              >
                {t}
                <button
                  type="button"
                  onClick={() => {
                    setLimitHit(false)
                    setTickers((prev) => prev.filter((x) => x !== t))
                  }}
                  className="text-slate-500 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        {limitHit && (
          <p className="text-xs text-amber-300">Showing the first {BASKET_LIMIT} distinct tickers.</p>
        )}
      </section>

      {/* Single Unified 9-Chain Scoreboard */}
      {verdict && (
        <WatchlistVerdictCard
          verdict={verdict}
          favorites={tickers}
          hideCompareLink
          perStockUsd={active.equal_weight_per_stock_usd}
          onClear={() => {
            setLimitHit(false)
            setTickers([])
          }}
        />
      )}

      {active.missing_tickers.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Not found: <span className="font-mono font-bold">{active.missing_tickers.join(', ')}</span>
          {' · '}
          {formatUsd(active.unallocated_order_usd)} unallocated
        </div>
      )}

      {/* Constituent Comparison Table */}
      {active.items.length > 0 && (
        <section className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#101822]">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 bg-[#0d141c] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-2.5">Stock</th>
                  <th className="px-3 py-2.5">Best Venue</th>
                  {COMPARE_CHAINS.map((cid) => (
                    <th key={cid} className={`px-3 py-2.5 text-right ${chainMeta(cid).text}`}>
                      {chainMeta(cid).short}
                    </th>
                  ))}
                  <th className="px-4 py-2.5">Dividends</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {active.items.map((item) => {
                  const rec = recommendVenueForStock(item)
                  return (
                    <tr key={item.ticker} className="hover:bg-slate-800/25">
                      <td className="px-4 py-2.5">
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
                            <div className="max-w-[150px] truncate text-[11px] text-slate-400">
                              {item.name}
                            </div>
                          </div>
                        </Link>
                      </td>
                      <td className="px-3 py-2.5">
                        {rec.winnerChainId ? (
                          <div>
                            <div className="flex items-center gap-1.5">
                              <ChainBadge chainId={rec.winnerChainId} compact />
                              <span className="text-[11px] font-medium text-slate-200">
                                {rec.winnerProviderName}
                              </span>
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-slate-500">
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
                          <td key={cid} className="px-3 py-2.5 text-right font-mono tabular-nums">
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
                      <td className="px-4 py-2.5">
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
      )}
    </div>
  )
}
