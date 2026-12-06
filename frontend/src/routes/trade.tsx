import { useEffect, useMemo, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Search,
  ShieldCheck,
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
import {
  UniswapSwapWidget,
  type SwapSelectionOverride,
} from '~/components/trade/UniswapSwapWidget'

interface TradeSearch {
  ticker?: string
  deploymentId?: number
  poolId?: string
  quote?: string
}

export const Route = createFileRoute('/trade')({
  validateSearch: (search: Record<string, unknown>): TradeSearch => {
    const depRaw = Number(search.deploymentId)
    return {
      ticker:
        typeof search.ticker === 'string' && search.ticker.trim()
          ? search.ticker.trim().toUpperCase()
          : undefined,
      deploymentId: Number.isInteger(depRaw) && depRaw > 0 ? depRaw : undefined,
      poolId:
        typeof search.poolId === 'string' && search.poolId.trim()
          ? search.poolId.trim()
          : undefined,
      quote:
        typeof search.quote === 'string' && search.quote.trim()
          ? search.quote.trim()
          : undefined,
    }
  },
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
  const searchParams = Route.useSearch()
  const [selectedTicker, setSelectedTicker] = useState(initialTicker)
  const [search, setSearch] = useState('')
  const [chainFilter, setChainFilter] = useState<string>('')
  const [contractsOpen, setContractsOpen] = useState(false)
  const [selectionOverride, setSelectionOverride] = useState<SwapSelectionOverride | null>(() =>
    searchParams.deploymentId || searchParams.poolId || searchParams.quote
      ? {
          deploymentId: searchParams.deploymentId ?? null,
          poolId: searchParams.poolId ?? null,
          quoteAddress: searchParams.quote ?? null,
          side: 'buy',
        }
      : null,
  )

  useEffect(() => {
    setSelectedTicker(initialTicker)
    setSelectionOverride(
      searchParams.deploymentId || searchParams.poolId || searchParams.quote
        ? {
            deploymentId: searchParams.deploymentId ?? null,
            poolId: searchParams.poolId ?? null,
            quoteAddress: searchParams.quote ?? null,
            side: 'buy',
          }
        : null,
    )
  }, [initialTicker, searchParams.deploymentId, searchParams.poolId, searchParams.quote])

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
    <div className="space-y-4">
      {/* Compact Page Header */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <h1 className="text-lg font-semibold tracking-tight text-white sm:text-xl">Trade</h1>
          <span className="text-xs text-slate-500">
            Non-custodial Uniswap v4/v3/v2 swaps on Base, Robinhood, Ethereum &amp; BSC
          </span>
        </div>

        {detail && (
          <Link
            to="/stocks/$ticker"
            params={{ ticker: detail.underlying.ticker }}
            className="inline-flex items-center gap-1 text-xs font-medium text-sky-300 transition hover:text-sky-200 hover:underline"
          >
            {detail.underlying.ticker} Research
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>

      {/* Main Two-Column Trade Layout */}
      <div className="grid items-start gap-5 lg:grid-cols-12">
        {/* Left Column: Searchable EVM Stock Selector */}
        <section className="flex flex-col rounded-2xl border border-slate-800/80 bg-[#101822] p-3.5 lg:col-span-5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${evmCatalog.length} EVM stocks (AAPL, NVDA, 0x…)`}
              className="w-full rounded-xl border border-slate-800 bg-[#0b1117] py-1.5 pl-8 pr-3 text-xs text-white placeholder-slate-500 outline-none focus:border-slate-600"
            />
          </div>

          {/* Compact Chain Filter Pills */}
          <div className="mt-2 flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => setChainFilter('')}
              className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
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
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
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
          <div className="mt-2.5 max-h-[500px] flex-1 space-y-1 overflow-y-auto pr-1">
            {evmCatalog.map((item) => {
              const isSelected = item.ticker === selectedTicker
              const evmVenues = item.venues.filter((v) => v.chain_id in CHAIN_SLUG_TO_EVM_ID)
              const topVenue = evmVenues[0]
              return (
                <button
                  key={item.ticker}
                  type="button"
                  onClick={() => {
                    setSelectedTicker(item.ticker)
                    setSelectionOverride(null)
                  }}
                  className={`flex w-full items-center justify-between gap-2.5 rounded-xl border px-2.5 py-2 text-left transition ${
                    isSelected
                      ? 'border-emerald-500/45 bg-emerald-500/12'
                      : 'border-transparent bg-[#0b1117]/70 hover:border-slate-800 hover:bg-[#0b1117]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <StockAvatar ticker={item.ticker} logoUrl={item.logo_url} size="sm" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-bold text-white">
                          {item.ticker}
                        </span>
                        <span className="truncate text-[11px] text-slate-400">{item.name}</span>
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
                    <div className="text-[10px] text-slate-500">
                      {topVenue && topVenue.all_tvl_usd > 0
                        ? formatUsd(topVenue.all_tvl_usd)
                        : `${evmVenues.length}v`}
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

        {/* Right Column: Live Swap Panel + Collapsible Verified Contracts */}
        <div className="space-y-3 lg:col-span-7">
          {detail ? (
            <UniswapSwapWidget
              ticker={detail.underlying.ticker}
              stockName={detail.underlying.name}
              deployments={detail.deployments}
              pools={detail.pools}
              referencePriceUsd={refPrice}
              selectionOverride={selectionOverride}
              onClearForcedPool={() =>
                setSelectionOverride((prev) => (prev ? { ...prev, poolId: null } : null))
              }
            />
          ) : (
            <div className="rounded-2xl border border-slate-800/80 bg-[#101822] p-8 text-center text-xs text-slate-400">
              {detailLoading
                ? `Loading ${selectedTicker}…`
                : 'Select a tokenized stock on the left to quote and swap.'}
            </div>
          )}

          {/* Collapsible Verified Uniswap Protocol Contracts */}
          <section className="rounded-2xl border border-slate-800/80 bg-[#101822]">
            <button
              type="button"
              onClick={() => setContractsOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs"
            >
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-300">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                Verified Official Uniswap Contracts (Universal Router v2.1.2 · Permit2 · v4)
              </span>
              {contractsOpen ? (
                <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              )}
            </button>

            {contractsOpen && (
              <div className="border-t border-slate-800/70 px-4 pb-3.5 pt-2.5 overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider text-slate-500">
                      <th className="py-1.5 pr-3">Chain</th>
                      <th className="px-2 py-1.5">UniversalRouter</th>
                      <th className="px-2 py-1.5">V4 PoolManager</th>
                      <th className="pl-2 py-1.5">V4 Quoter</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 font-mono">
                    {SUPPORTED_EVM_CHAINS.map((c) => {
                      const slug = EVM_ID_TO_CHAIN_SLUG[c.id]
                      const m = chainMeta(slug)
                      const contracts = UNISWAP_CONTRACTS_BY_CHAIN[c.id]
                      return (
                        <tr key={c.id}>
                          <td className="py-2 pr-3 font-sans">
                            <span className="inline-flex items-center gap-1.5 font-medium text-white">
                              <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                              {m.short}
                              <span className="font-mono text-[10px] text-slate-500">{c.id}</span>
                            </span>
                          </td>
                          <td className="px-2 py-2">
                            <a
                              href={explorerAddressUrl(c.id, contracts.universalRouter)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                            >
                              {shortenAddress(contracts.universalRouter)}
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          </td>
                          <td className="px-2 py-2">
                            <a
                              href={explorerAddressUrl(c.id, contracts.v4PoolManager)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                            >
                              {shortenAddress(contracts.v4PoolManager)}
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          </td>
                          <td className="pl-2 py-2">
                            <a
                              href={explorerAddressUrl(c.id, contracts.v4Quoter)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                            >
                              {shortenAddress(contracts.v4Quoter)}
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
