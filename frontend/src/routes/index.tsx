import { useMemo, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpDown, ChevronDown, ChevronRight, Search, Star } from 'lucide-react'
import { fetchChains, fetchStocks, type StocksFilterParams } from '~/lib/api'
import { formatPrice, formatUsd } from '~/lib/format'
import { buildSeoHead } from '~/lib/seo'
import {
  computeWatchlistVerdict,
  useFavorites,
  type StockVenueRecommendation,
} from '~/lib/favorites'
import { chainMeta, shortProviderName, StockAvatar } from '~/components/chips/Badges'
import { WatchlistVerdictCard } from '~/components/explorer/WatchlistVerdictCard'
import type { ChainSummary, ProviderChainVenue, StockListItem } from '~/lib/types'

const PROVIDERS = [
  { id: '', label: 'All Providers' },
  { id: 'robinhood', label: 'Robinhood' },
  { id: 'coinbase', label: 'Coinbase' },
  { id: 'backpack', label: 'Backpack' },
  { id: 'xstocks', label: 'xStocks' },
  { id: 'ondo', label: 'Ondo' },
  { id: 'dinari', label: 'Dinari' },
]

export const Route = createFileRoute('/')({
  loader: async () => {
    const [chains, stocks] = await Promise.all([
      fetchChains(false),
      fetchStocks({ sort: 'tvl', order: 'desc', limit: 60 }),
    ])
    return { chains, stocks }
  },
  head: () =>
    buildSeoHead({
      title: 'Tokenized Stocks Explorer — Base, Robinhood, Solana, X Layer, Ink & More',
      description:
        'Compare tokenized stocks per Provider × Chain venue across Base, Robinhood Chain, Solana, Ethereum, BSC, X Layer (OKX), Ink (Kraken), HyperEVM, and TON: non-blended TVL, 24h DEX volume, all trading pairs, pool fees, and dividend rules.',
      path: '/',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'Dataset',
        name: 'Multi-Chain Tokenized Stocks Liquidity & Dividend Dataset',
        description:
          'Live Provider × Chain liquidity, on-chain supply, ERC-8056, ERC-4626 & Token-2022 multipliers, and all observed DEX pairs across Base, Robinhood Chain, Solana, Ethereum, BSC, X Layer, Ink, HyperEVM, and TON.',
      },
    }),
  component: ExplorerPage,
})

function ExplorerPage() {
  const initial = Route.useLoaderData()
  const { favorites, count: favCount, isFavorite, toggleFavorite, setFavorites, clearFavorites } =
    useFavorites()

  const [search, setSearch] = useState('')
  const [chainFilter, setChainFilter] = useState<string>('')
  const [issuerFilter, setIssuerFilter] = useState<string>('')
  const [onlyFavorites, setOnlyFavorites] = useState(false)
  const [onlyLiquid, setOnlyLiquid] = useState(false)
  const [sort, setSort] = useState<string>('tvl')
  const [order, setOrder] = useState<'desc' | 'asc'>('desc')
  const [page, setPage] = useState(1)

  const favoritesParam = onlyFavorites && favorites.length > 0 ? favorites.join(',') : undefined

  const filterParams: StocksFilterParams = {
    q: search || undefined,
    tickers: favoritesParam,
    chain: chainFilter || undefined,
    issuer: issuerFilter || undefined,
    only_with_liquidity: onlyLiquid || undefined,
    sort,
    order,
    page: onlyFavorites ? 1 : page,
    limit: onlyFavorites ? 200 : 60,
  }

  const isInitialState =
    !search &&
    !onlyFavorites &&
    !chainFilter &&
    !issuerFilter &&
    !onlyLiquid &&
    sort === 'tvl' &&
    order === 'desc' &&
    page === 1

  const { data: stocksData, isFetching } = useQuery({
    queryKey: ['stocks', filterParams],
    queryFn: () => fetchStocks(filterParams),
    enabled: !onlyFavorites || favorites.length > 0,
    initialData: isInitialState ? initial.stocks : undefined,
    placeholderData: (prev) => prev ?? initial.stocks,
  })

  const emptyFavoritesList = onlyFavorites && favorites.length === 0
  const stocks = emptyFavoritesList
    ? { total: 0, page: 1, limit: 60, items: [] as StockListItem[] }
    : (stocksData ?? initial.stocks)
  const chains = initial.chains

  const verdict = useMemo(
    () => (onlyFavorites && stocks.items.length > 0 ? computeWatchlistVerdict(stocks.items) : null),
    [onlyFavorites, stocks.items],
  )

  const toggleSort = (col: string) => {
    setPage(1)
    if (sort === col) {
      setOrder((o) => (o === 'desc' ? 'asc' : 'desc'))
    } else {
      setSort(col)
      setOrder('desc')
    }
  }

  return (
    <div className="space-y-5">
      {/* Clean Page Header */}
      <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-white sm:text-2xl">
            Tokenized Stocks
          </h1>
          <p className="mt-0.5 text-xs text-slate-400 sm:text-sm">
            Non-blended liquidity per <span className="text-slate-200">Provider × Chain</span> across Base, Robinhood Chain, Solana, Ethereum, BSC, X Layer, Ink, HyperEVM, and TON.
          </p>
        </div>
        <div className="font-mono text-xs text-slate-500">
          {stocks.total} stocks{isFetching ? ' · refreshing…' : ''}
        </div>
      </div>

      {/* Watchlist Advantage Verdict OR 5-Chain Overview Strip */}
      {onlyFavorites && verdict ? (
        <WatchlistVerdictCard
          verdict={verdict}
          favorites={favorites}
          onClear={() => clearFavorites()}
        />
      ) : (
        <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          {chains.map((c) => (
            <ChainSummaryStrip key={c.id} chain={c} />
          ))}
        </section>
      )}

      {/* Filter Toolbar */}
      <section className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
            }}
            placeholder="Search ticker, company, ISIN, or address…"
            className="w-full rounded-xl border border-slate-800 bg-[#101822] py-2 pl-9 pr-3 text-sm text-white placeholder-slate-500 outline-none transition focus:border-slate-600"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Favorites Filter Pill */}
          <button
            type="button"
            onClick={() => {
              setOnlyFavorites((v) => !v)
              setPage(1)
            }}
            className={`inline-flex h-[34px] items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition ${
              onlyFavorites
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                : 'border-slate-800 bg-[#101822] text-slate-300 hover:border-slate-700 hover:text-white'
            }`}
          >
            <Star
              className={`h-3.5 w-3.5 ${
                onlyFavorites || favCount > 0 ? 'fill-amber-400 text-amber-400' : 'text-slate-500'
              }`}
            />
            <span>Favorites</span>
            {favCount > 0 && (
              <span className="rounded-md bg-slate-800/90 px-1.5 py-0.2 font-mono text-[11px] text-amber-300">
                {favCount}
              </span>
            )}
          </button>

          {/* Chain Segmented Pills */}
          <div className="inline-flex flex-wrap rounded-xl border border-slate-800 bg-[#101822] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setChainFilter('')
                setPage(1)
              }}
              className={`rounded-lg px-2.5 py-1.5 font-medium transition ${
                chainFilter === ''
                  ? 'bg-slate-800 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              All
            </button>
            {chains.map((c) => {
              const m = chainMeta(c.id)
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setChainFilter(c.id)
                    setPage(1)
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 font-medium transition ${
                    chainFilter === c.id
                      ? 'bg-slate-800 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                  {m.short}
                </button>
              )
            })}
          </div>

          {/* Provider Filter */}
          <div className="relative">
            <select
              aria-label="Filter by provider"
              value={issuerFilter}
              onChange={(e) => {
                setIssuerFilter(e.target.value)
                setPage(1)
              }}
              className="h-[34px] appearance-none rounded-xl border border-slate-800 bg-[#101822] pl-3 pr-8 text-xs font-medium text-slate-200 outline-none transition hover:border-slate-700 focus:border-slate-600"
            >
              {PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          </div>

          <button
            type="button"
            onClick={() => {
              setOnlyLiquid((v) => !v)
              setPage(1)
            }}
            className={`h-[34px] rounded-xl border px-3 text-xs font-medium transition ${
              onlyLiquid
                ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300'
                : 'border-slate-800 bg-[#101822] text-slate-400 hover:border-slate-700 hover:text-slate-200'
            }`}
          >
            Liquid Only
          </button>
        </div>
      </section>

      {/* Empty Favorites Helper */}
      {emptyFavoritesList ? (
        <section className="rounded-2xl border border-dashed border-slate-800 bg-[#101822]/70 p-8 text-center">
          <Star className="mx-auto h-7 w-7 text-amber-400/80" />
          <h2 className="mt-3 text-base font-semibold text-white">No favorite stocks saved yet</h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">
            Star stocks to build your watchlist and compare every chain using each chain’s deepest single provider per stock.
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setFavorites(['AAPL', 'NVDA', 'TSLA', 'SPY', 'NKE'])}
              className="rounded-xl border border-amber-500/35 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
            >
              Try Sample List (AAPL, NVDA, TSLA, SPY, NKE)
            </button>
            <button
              type="button"
              onClick={() => setOnlyFavorites(false)}
              className="rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white"
            >
              Browse All Stocks
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* Clean Multi-Chain Provider x Chain Desktop Table */}
          <section className="hidden overflow-hidden rounded-2xl border border-slate-800/90 bg-[#101822] md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-slate-800 bg-[#0d141c] text-[11px] font-medium uppercase tracking-wider text-slate-400">
                    <th className="w-10 pl-3 pr-1 py-3 text-center" aria-label="Favorite">
                      <Star className="mx-auto h-3.5 w-3.5 text-slate-600" />
                    </th>
                    <th className="px-3 py-3">
                      <SortButton
                        label="Stock"
                        active={sort === 'ticker'}
                        onClick={() => toggleSort('ticker')}
                      />
                    </th>
                    <th className="px-3 py-3 text-right">Price</th>
                    <th className="px-3 py-3">
                      <SortButton
                        label={
                          chainFilter || issuerFilter
                            ? 'Matching Venue (TVL)'
                            : 'Best Venue (Provider · Chain)'
                        }
                        active={sort === 'tvl'}
                        onClick={() => toggleSort('tvl')}
                      />
                    </th>
                    <th className="px-3 py-3">Other Venues (Per Chain & Provider)</th>
                    <th className="px-3 py-3 text-right">
                      <SortButton
                        label="24h DEX Vol"
                        active={sort === 'volume'}
                        onClick={() => toggleSort('volume')}
                      />
                    </th>
                    {onlyFavorites && <th className="px-4 py-3 text-right">Best Chain</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50 text-sm">
                  {stocks.items.map((item) => (
                    <DesktopStockRow
                      key={item.ticker}
                      item={item}
                      chainFilter={chainFilter}
                      issuerFilter={issuerFilter}
                      starred={isFavorite(item.ticker)}
                      onToggleStar={() => toggleFavorite(item.ticker)}
                      recommendation={verdict?.perStock[item.ticker]}
                    />
                  ))}
                  {stocks.items.length === 0 && (
                    <tr>
                      <td
                        colSpan={onlyFavorites ? 7 : 6}
                        className="px-4 py-12 text-center text-sm text-slate-400"
                      >
                        No tokenized stocks match your filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Clean Mobile Card List */}
          <section className="space-y-2 md:hidden">
            {stocks.items.map((item) => (
              <MobileStockCard
                key={item.ticker}
                item={item}
                chainFilter={chainFilter}
                issuerFilter={issuerFilter}
                starred={isFavorite(item.ticker)}
                onToggleStar={() => toggleFavorite(item.ticker)}
                recommendation={verdict?.perStock[item.ticker]}
              />
            ))}
            {stocks.items.length === 0 && (
              <div className="rounded-2xl border border-slate-800 bg-[#101822] p-8 text-center text-sm text-slate-400">
                No tokenized stocks match your filter.
              </div>
            )}
          </section>
        </>
      )}

      {/* Pagination */}
      {!onlyFavorites && stocks.total > stocks.limit && (
        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="rounded-xl border border-slate-800 bg-[#101822] px-4 py-2 text-xs font-medium text-slate-200 disabled:opacity-40"
          >
            Previous
          </button>
          <span className="font-mono text-xs text-slate-500">
            Page {page} / {Math.ceil(stocks.total / stocks.limit)}
          </span>
          <button
            type="button"
            disabled={page * stocks.limit >= stocks.total}
            onClick={() => setPage((p) => p + 1)}
            className="rounded-xl border border-slate-800 bg-[#101822] px-4 py-2 text-xs font-medium text-slate-200 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      )}
    </div>
  )
}

function ChainSummaryStrip({ chain }: { chain: ChainSummary }) {
  const m = chainMeta(chain.id)
  return (
    <Link
      to="/chains/$slug"
      params={{ slug: chain.id }}
      className="group rounded-2xl border border-slate-800/90 bg-[#101822] px-3.5 py-3 transition hover:border-slate-700"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className={`h-2 w-2 rounded-full ${m.dot}`} />
          <span className="text-xs font-semibold text-white">{m.short}</span>
        </div>
        <ChevronRight className="h-3.5 w-3.5 text-slate-600 transition group-hover:translate-x-0.5 group-hover:text-slate-300" />
      </div>

      <div className="mt-2 font-mono text-base font-bold tabular-nums text-white">
        {formatUsd(chain.all_tvl_usd)}
      </div>
      <div className="mt-0.5 flex items-center justify-between font-mono text-[11px] tabular-nums text-slate-500">
        <span>Vol {formatUsd(chain.all_volume_24h_usd)}</span>
        <span>{chain.unique_pairs}p</span>
      </div>
    </Link>
  )
}

function pickScopedVenues(
  item: StockListItem,
  chainFilter: string,
  issuerFilter: string,
): { primary: ProviderChainVenue | null; others: ProviderChainVenue[] } {
  const matching = item.venues.filter(
    (v) =>
      (!chainFilter || v.chain_id === chainFilter) &&
      (!issuerFilter || v.issuer_id === issuerFilter),
  )
  const list = matching.length > 0 ? matching : item.venues
  return {
    primary: list[0] ?? null,
    others: list.slice(1),
  }
}

function RecommendationPill({ rec }: { rec: StockVenueRecommendation }) {
  if (!rec.winnerChainId) {
    return <span className="text-[11px] text-slate-500">{rec.reason}</span>
  }
  const m = chainMeta(rec.winnerChainId)
  return (
    <div className="text-right">
      <span
        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${m.pill}`}
      >
        {m.short} · {rec.winnerProviderName}
      </span>
      <div className="mt-0.5 text-[10px] text-slate-400">{rec.reason}</div>
    </div>
  )
}

function DesktopStockRow({
  item,
  chainFilter,
  issuerFilter,
  starred,
  onToggleStar,
  recommendation,
}: {
  item: StockListItem
  chainFilter: string
  issuerFilter: string
  starred: boolean
  onToggleStar: () => void
  recommendation?: StockVenueRecommendation
}) {
  const { primary, others } = pickScopedVenues(item, chainFilter, issuerFilter)
  const primaryMeta = primary ? chainMeta(primary.chain_id) : null
  const activeOthers = others.filter((v) => v.all_tvl_usd > 0)
  const catalogOthersCount = others.length - activeOthers.length

  const displayVol =
    chainFilter || issuerFilter
      ? (primary?.all_volume_24h_usd ?? 0)
      : item.total_all_volume_24h_usd

  return (
    <tr className="group transition hover:bg-slate-800/35">
      <td className="pl-3 pr-1 py-3 text-center">
        <button
          type="button"
          onClick={onToggleStar}
          aria-label={
            starred ? `Remove ${item.ticker} from favorites` : `Add ${item.ticker} to favorites`
          }
          className="rounded-lg p-1.5 text-slate-600 transition hover:bg-slate-800 hover:text-amber-300"
        >
          <Star className={`h-4 w-4 ${starred ? 'fill-amber-400 text-amber-400' : ''}`} />
        </button>
      </td>

      <td className="px-3 py-3">
        <Link
          to="/stocks/$ticker"
          params={{ ticker: item.ticker }}
          className="flex items-center gap-3"
        >
          <StockAvatar ticker={item.ticker} logoUrl={item.logo_url} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-sm font-semibold text-white group-hover:text-emerald-300">
                {item.ticker}
              </span>
              {item.instrument_type === 'ETF' && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
                  ETF
                </span>
              )}
            </div>
            <div className="max-w-[200px] truncate text-xs text-slate-400">{item.name}</div>
          </div>
        </Link>
      </td>

      <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-slate-300">
        {formatPrice(item.reference_price_usd)}
      </td>

      {/* Best Single (Provider x Chain) Venue */}
      <td className="px-3 py-3">
        {primary && primaryMeta ? (
          <Link to="/stocks/$ticker" params={{ ticker: item.ticker }} className="block">
            <div className="flex items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${primaryMeta.dot}`} />
              <span className="text-xs font-semibold text-white">
                {shortProviderName(primary.issuer_id, primary.issuer_name)}
              </span>
              <span className={`text-[11px] ${primaryMeta.text}`}>{primaryMeta.short}</span>
              <span className="font-mono text-xs font-bold tabular-nums text-white">
                {primary.all_tvl_usd > 0 ? formatUsd(primary.all_tvl_usd) : 'Catalog'}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-2 pl-4 font-mono text-[11px] text-slate-500">
              <span>
                {primary.observed_pool_count > 0
                  ? `${formatUsd(primary.all_volume_24h_usd)} vol · ${primary.observed_pool_count}${primary.is_dex_truncated ? '+' : ''}p`
                  : primary.token_symbol}
              </span>
              {primary.provider_chain_share !== null && primary.provider_chain_share < 0.99 && (
                <span
                  title={`${shortProviderName(primary.issuer_id)} liquidity is spread across multiple chains; ${(primary.provider_chain_share * 100).toFixed(0)}% sits on ${primaryMeta.short}.`}
                  className="rounded bg-slate-800 px-1 text-[10px] text-amber-300/90"
                >
                  {(primary.provider_chain_share * 100).toFixed(0)}% of {shortProviderName(primary.issuer_id)}
                </span>
              )}
            </div>
          </Link>
        ) : (
          <span className="text-slate-600">—</span>
        )}
      </td>

      {/* Other Non-Blended (Provider x Chain) Venues */}
      <td className="px-3 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {activeOthers.slice(0, 3).map((v) => {
            const vm = chainMeta(v.chain_id)
            return (
              <span
                key={`${v.issuer_id}-${v.chain_id}`}
                title={`${v.issuer_name} (${v.token_symbol}) on ${v.chain_name}: ${formatUsd(v.all_tvl_usd)} TVL, ${formatUsd(v.all_volume_24h_usd)} 24h vol, ${v.observed_pool_count} pairs`}
                className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-[#0b1117] px-2 py-0.5 font-mono text-[11px] text-slate-300"
              >
                <span className={`h-1.5 w-1.5 rounded-full ${vm.dot}`} />
                <span className="font-sans text-[11px] text-slate-400">
                  {shortProviderName(v.issuer_id)}·{vm.short}
                </span>
                <span className="font-semibold text-slate-200">{formatUsd(v.all_tvl_usd)}</span>
              </span>
            )
          })}
          {activeOthers.length > 3 && (
            <span className="font-mono text-[11px] text-slate-500">
              +{activeOthers.length - 3} liquid
            </span>
          )}
          {activeOthers.length === 0 && catalogOthersCount > 0 && (
            <span className="text-[11px] text-slate-500">
              +{catalogOthersCount} catalog venue{catalogOthersCount === 1 ? '' : 's'}
            </span>
          )}
          {others.length === 0 && <span className="text-[11px] text-slate-600">Single venue</span>}
        </div>
      </td>

      <td className="px-3 py-3 text-right font-mono text-xs tabular-nums">
        <div className="text-slate-200">{displayVol > 0 ? formatUsd(displayVol) : '—'}</div>
        <div className="text-[11px] text-slate-500">
          {item.total_observed_pools > 0 ? `${item.total_observed_pools} pairs` : 'No pairs'}
        </div>
      </td>

      {recommendation && (
        <td className="px-4 py-3 text-right">
          <RecommendationPill rec={recommendation} />
        </td>
      )}
    </tr>
  )
}

function MobileStockCard({
  item,
  chainFilter,
  issuerFilter,
  starred,
  onToggleStar,
  recommendation,
}: {
  item: StockListItem
  chainFilter: string
  issuerFilter: string
  starred: boolean
  onToggleStar: () => void
  recommendation?: StockVenueRecommendation
}) {
  const { primary, others } = pickScopedVenues(item, chainFilter, issuerFilter)
  const pm = primary ? chainMeta(primary.chain_id) : null

  return (
    <div className="rounded-2xl border border-slate-800/90 bg-[#101822] p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onToggleStar}
            aria-label={
              starred ? `Remove ${item.ticker} from favorites` : `Add ${item.ticker} to favorites`
            }
            className="rounded-lg p-1 text-slate-600 hover:text-amber-300"
          >
            <Star className={`h-4 w-4 ${starred ? 'fill-amber-400 text-amber-400' : ''}`} />
          </button>

          <Link
            to="/stocks/$ticker"
            params={{ ticker: item.ticker }}
            className="flex min-w-0 items-center gap-2.5"
          >
            <StockAvatar ticker={item.ticker} logoUrl={item.logo_url} size="sm" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-sm font-semibold text-white">{item.ticker}</span>
                {item.reference_price_usd && (
                  <span className="font-mono text-xs text-slate-400">
                    {formatPrice(item.reference_price_usd)}
                  </span>
                )}
              </div>
              <div className="truncate text-xs text-slate-400">{item.name}</div>
            </div>
          </Link>
        </div>

        <Link
          to="/stocks/$ticker"
          params={{ ticker: item.ticker }}
          className="text-right font-mono tabular-nums"
        >
          <div className="text-sm font-semibold text-white">
            {primary && primary.all_tvl_usd > 0 ? formatUsd(primary.all_tvl_usd) : '—'}
          </div>
          <div className="text-[11px] text-slate-500">
            {primary && pm
              ? `${shortProviderName(primary.issuer_id)} · ${pm.short}`
              : 'No venue'}
          </div>
        </Link>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap gap-1">
          {others
            .filter((v) => v.all_tvl_usd > 0)
            .slice(0, 2)
            .map((v) => {
              const vm = chainMeta(v.chain_id)
              return (
                <span
                  key={`${v.issuer_id}-${v.chain_id}`}
                  className="inline-flex items-center gap-1 rounded bg-[#0b1117] px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${vm.dot}`} />
                  {shortProviderName(v.issuer_id)}·{vm.short} {formatUsd(v.all_tvl_usd)}
                </span>
              )
            })}
        </div>

        {recommendation && recommendation.winnerChainId ? (
          <span className={`font-semibold ${chainMeta(recommendation.winnerChainId).text}`}>
            {chainMeta(recommendation.winnerChainId).short} · {recommendation.reason}
          </span>
        ) : (
          <span className="font-mono text-slate-500">{item.total_observed_pools}p</span>
        )}
      </div>
    </div>
  )
}

function SortButton({
  label,
  active,
  onClick,
}: {
  label: string
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1 transition ${
        active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
      }`}
    >
      {label}
      <ArrowUpDown className="h-3 w-3" />
    </button>
  )
}
