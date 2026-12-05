import { useMemo, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowUpRight,
  ExternalLink,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { fetchStockDetail, fetchStocks } from '~/lib/api'
import { formatPrice, formatUsd, shortenAddress } from '~/lib/format'
import { buildSeoHead } from '~/lib/seo'
import {
  CHAIN_SLUG_TO_EVM_ID,
  EVM_ID_TO_CHAIN_SLUG,
  SUPPORTED_EVM_CHAINS,
  UNISWAP_CONTRACTS_BY_CHAIN,
  explorerAddressUrl,
} from '~/lib/web3'
import { chainMeta, StockAvatar } from '~/components/chips/Badges'
import { UniswapSwapWidget } from '~/components/trade/UniswapSwapWidget'

interface TradeSearch {
  ticker?: string
}

export const Route = createFileRoute('/trade')({
  validateSearch: (search: Record<string, unknown>): TradeSearch => ({
    ticker:
      typeof search.ticker === 'string' && search.ticker.trim()
        ? search.ticker.trim().toUpperCase()
        : undefined,
  }),
  loaderDeps: ({ search }) => ({ ticker: search.ticker }),
  loader: async ({ deps }) => {
    const stocks = await fetchStocks({
      sort: 'tvl',
      order: 'desc',
      only_with_liquidity: true,
      limit: 80,
    })
    const evmStocks = stocks.items.filter((item) =>
      item.venues.some((v) => v.chain_id in CHAIN_SLUG_TO_EVM_ID),
    )
    const initialTicker = deps.ticker || evmStocks[0]?.ticker || stocks.items[0]?.ticker || 'NVDA'
    let initialDetail = null
    try {
      initialDetail = await fetchStockDetail(initialTicker)
    } catch {
      initialDetail = null
    }
    return { stocks, initialTicker, initialDetail }
  },
  head: () =>
    buildSeoHead({
      title: 'Trade Tokenized Stocks on Uniswap — Base, Robinhood Chain, Ethereum & BSC',
      description:
        'Connect your EVM wallet and swap tokenized stocks across Base, Robinhood Chain, Ethereum, and BNB Smart Chain via Uniswap v4, v3, v2, Universal Router v2.1.2, Permit2, and Uniswap Trading API.',
      path: '/trade',
    }),
  component: TradePage,
})

function TradePage() {
  const { stocks: initialStocks, initialTicker, initialDetail } = Route.useLoaderData()
  const [selectedTicker, setSelectedTicker] = useState(initialTicker)
  const [search, setSearch] = useState('')
  const [chainFilter, setChainFilter] = useState<string>('')

  const { data: catalogData } = useQuery({
    queryKey: ['trade-catalog', search, chainFilter],
    queryFn: () =>
      fetchStocks({
        q: search || undefined,
        chain: chainFilter || undefined,
        only_with_liquidity: !search,
        sort: 'tvl',
        order: 'desc',
        limit: 80,
      }),
    initialData: !search && !chainFilter ? initialStocks : undefined,
    placeholderData: (prev) => prev ?? initialStocks,
  })

  const evmCatalog = useMemo(() => {
    const items = catalogData?.items ?? initialStocks.items
    return items.filter((item) =>
      item.venues.some((v) => v.chain_id in CHAIN_SLUG_TO_EVM_ID),
    )
  }, [catalogData, initialStocks.items])

  const { data: detail, isFetching: detailLoading } = useQuery({
    queryKey: ['trade-stock-detail', selectedTicker],
    queryFn: () => fetchStockDetail(selectedTicker),
    initialData:
      initialDetail && initialDetail.underlying.ticker === selectedTicker
        ? initialDetail
        : undefined,
    enabled: Boolean(selectedTicker),
  })

  const refPrice = useMemo(() => {
    if (!detail) return null
    const depRef = detail.deployments.find(
      (d) => Number.isFinite(d.reference_token_price_usd) && (d.reference_token_price_usd ?? 0) > 0,
    )
    return depRef?.reference_token_price_usd ?? detail.pools[0]?.price_usd ?? null
  }, [detail])

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-pink-500/35 bg-pink-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-pink-200">
            <Sparkles className="h-3 w-3" />
            Uniswap v4 · v3 · v2 · Trading API
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-white">
            Swap Tokenized Stocks On-Chain
          </h1>
          <p className="mt-1 text-xs text-slate-400 sm:text-sm">
            Non-custodial trading routed via official Uniswap Universal Router v2.1.2 &amp; Permit2
            across Base (8453), Robinhood Chain (4663), Ethereum (1), and BNB Smart Chain (56).
            Includes a transparent <span className="font-mono text-slate-200">0.01% (1 bps)</span>{' '}
            interface fee on swaps.
          </p>
        </div>

        {detail && (
          <Link
            to="/stocks/$ticker"
            params={{ ticker: detail.underlying.ticker }}
            className="inline-flex items-center gap-1.5 self-start rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-sky-300 transition hover:border-sky-500/50 hover:text-sky-200 sm:self-auto"
          >
            Full {detail.underlying.ticker} Liquidity Research
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>

      {/* Main Two-Column Trade Layout */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left Column: Searchable EVM Tokenized Stock Selector */}
        <section className="lg:col-span-5 rounded-2xl border border-slate-800 bg-[#101822] p-4 flex flex-col">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Select EVM Tokenized Stock ({evmCatalog.length})
            </h2>
          </div>

          <div className="relative mt-3">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search AAPL, NVDA, TSLA, SPY, 0x…"
              className="w-full rounded-xl border border-slate-800 bg-[#0b1117] py-2 pl-9 pr-3 text-xs text-white placeholder-slate-500 outline-none focus:border-slate-600"
            />
          </div>

          {/* EVM Chain Filter Pills */}
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setChainFilter('')}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                chainFilter === ''
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-800 bg-[#0b1117] text-slate-400 hover:text-white'
              }`}
            >
              All EVM
            </button>
            {SUPPORTED_EVM_CHAINS.map((c) => {
              const slug = EVM_ID_TO_CHAIN_SLUG[c.id]
              const m = chainMeta(slug)
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setChainFilter(slug)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                    chainFilter === slug
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-[#0b1117] text-slate-400 hover:text-white'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                  {m.short}
                </button>
              )
            })}
          </div>

          {/* Scrollable Stock List */}
          <div className="mt-3 max-h-[540px] flex-1 space-y-1.5 overflow-y-auto pr-1">
            {evmCatalog.map((item) => {
              const isSelected = item.ticker === selectedTicker
              const evmVenues = item.venues.filter((v) => v.chain_id in CHAIN_SLUG_TO_EVM_ID)
              const topVenue = evmVenues[0]
              return (
                <button
                  key={item.ticker}
                  type="button"
                  onClick={() => setSelectedTicker(item.ticker)}
                  className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                    isSelected
                      ? 'border-emerald-500/45 bg-emerald-500/12'
                      : 'border-slate-800/80 bg-[#0b1117] hover:border-slate-700'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <StockAvatar ticker={item.ticker} logoUrl={item.logo_url} size="sm" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-sm font-bold text-white">
                          {item.ticker}
                        </span>
                        <span className="truncate text-xs text-slate-400">{item.name}</span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                        {Array.from(new Set(evmVenues.map((v) => v.chain_id))).map((cid) => (
                          <span key={cid} className={chainMeta(cid).text}>
                            {chainMeta(cid).short}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 text-right font-mono text-xs tabular-nums">
                    <div className="font-semibold text-white">
                      {formatPrice(item.reference_price_usd)}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {topVenue && topVenue.all_tvl_usd > 0
                        ? `${formatUsd(topVenue.all_tvl_usd)} TVL`
                        : `${evmVenues.length} venue${evmVenues.length === 1 ? '' : 's'}`}
                    </div>
                  </div>
                </button>
              )
            })}

            {evmCatalog.length === 0 && (
              <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
                No EVM tokenized stocks match your filter.
              </div>
            )}
          </div>
        </section>

        {/* Right Column: Live Uniswap Swap Panel + Verified Contracts */}
        <div className="lg:col-span-7 space-y-4">
          {detail ? (
            <UniswapSwapWidget
              ticker={detail.underlying.ticker}
              stockName={detail.underlying.name}
              deployments={detail.deployments}
              pools={detail.pools}
              referencePriceUsd={refPrice}
            />
          ) : (
            <div className="rounded-2xl border border-slate-800 bg-[#101822] p-8 text-center text-sm text-slate-400">
              {detailLoading
                ? `Loading ${selectedTicker} deployments & Uniswap pools…`
                : 'Select a tokenized stock on the left to quote and swap on Uniswap.'}
            </div>
          )}

          {/* Verified Uniswap Protocol Contracts Card */}
          <section className="rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:p-5">
            <div className="flex items-center gap-2 text-emerald-400">
              <ShieldCheck className="h-4 w-4" />
              <span className="text-xs font-semibold uppercase tracking-wider">
                Verified Official Uniswap Protocol Contracts
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Every swap executes directly through canonical Uniswap Universal Router v2.1.2,
              Permit2, V4 PoolManager/Quoter/StateView, and V3 QuoterV2 deployments. A transparent{' '}
              <span className="font-mono text-slate-200">0.01% (1 bps)</span> interface fee is
              settled atomically inside Universal Router (using native{' '}
              <span className="font-mono text-slate-300">TAKE_PORTION</span> /{' '}
              <span className="font-mono text-slate-300">PAY_PORTION</span> /{' '}
              <span className="font-mono text-slate-300">PERMIT2_TRANSFER_FROM</span>) with zero
              custom smart contracts.
            </p>
            <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
              {SUPPORTED_EVM_CHAINS.map((c) => {
                const slug = EVM_ID_TO_CHAIN_SLUG[c.id]
                const m = chainMeta(slug)
                const contracts = UNISWAP_CONTRACTS_BY_CHAIN[c.id]
                return (
                  <div
                    key={c.id}
                    className="rounded-xl border border-slate-800/80 bg-[#0b1117] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                        <span className={`h-2 w-2 rounded-full ${m.dot}`} />
                        {m.name}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">Chain {c.id}</span>
                    </div>
                    <div className="mt-2 space-y-1 font-mono text-[11px] text-slate-400">
                      <div className="flex items-center justify-between gap-2">
                        <span>UniversalRouter</span>
                        <a
                          href={explorerAddressUrl(c.id, contracts.universalRouter)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                        >
                          {shortenAddress(contracts.universalRouter)}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>V4 PoolManager</span>
                        <a
                          href={explorerAddressUrl(c.id, contracts.v4PoolManager)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                        >
                          {shortenAddress(contracts.v4PoolManager)}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>V4 Quoter</span>
                        <a
                          href={explorerAddressUrl(c.id, contracts.v4Quoter)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                        >
                          {shortenAddress(contracts.v4Quoter)}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
