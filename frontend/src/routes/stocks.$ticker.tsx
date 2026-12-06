import { useMemo, useState } from 'react'
import { createFileRoute, Link, notFound, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Grid3X3,
  List,
  ShieldCheck,
  Sparkles,
  Star,
} from 'lucide-react'
import { ApiHttpError, fetchStockDetail, fetchStockHistory } from '~/lib/api'
import type { DexPoolView, ProviderChainVenue, TokenDeploymentView } from '~/lib/types'
import { useFavorites } from '~/lib/favorites'
import {
  formatBps,
  formatMultiplier,
  formatNumber,
  formatPrice,
  formatRelativeTime,
  formatUsd,
  shortenAddress,
} from '~/lib/format'
import { buildSeoHead } from '~/lib/seo'
import { CHAIN_SLUG_TO_EVM_ID, PAY_TOKENS_BY_CHAIN } from '~/lib/web3'
import {
  chainMeta,
  DividendChip,
  shortProviderName,
  StockAvatar,
  TruncationNotice,
} from '~/components/chips/Badges'
import { DecisionHelper } from '~/components/stock/DecisionHelper'
import { ProviderChainMatrix } from '~/components/stock/ProviderChainMatrix'
import { AllPairsTable } from '~/components/stock/AllPairsTable'
import { DividendSimulator } from '~/components/stock/DividendSimulator'
import { TrendChart } from '~/components/stock/TrendChart'

type DetailTab = 'pools' | 'route' | 'dividends' | 'rules' | 'history'

export const Route = createFileRoute('/stocks/$ticker')({
  loader: async ({ params }) => {
    try {
      return await fetchStockDetail(params.ticker)
    } catch (error) {
      if (error instanceof ApiHttpError && error.status === 404) throw notFound()
      throw error
    }
  },
  head: ({ loaderData, params }) => {
    const ticker = loaderData?.underlying.ticker || params.ticker.toUpperCase()
    const name = loaderData?.underlying.name || ticker
    const poolCount = loaderData?.pools.length ?? 0
    const totalTvl = loaderData?.deployments.reduce((acc, d) => acc + d.all_tvl_usd, 0) ?? 0
    return buildSeoHead({
      title: `${ticker} (${name}) Tokenized Stock — Multi-Chain Liquidity & Swap`,
      description: `Compare ${ticker} tokenized stock across Base, Robinhood Chain, Solana, Ethereum, and BSC: ${poolCount} live trading pairs (${formatUsd(totalTvl)} TVL), 24h DEX volume, dividend treatment, and minting/redemption rules.`,
      path: `/stocks/${ticker}`,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'FinancialProduct',
          name: `${name} (${ticker}) Tokenized Stock`,
          tickerSymbol: ticker,
          description: `Cross-chain tokenized stock comparison for ${name}.`,
        },
        {
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: [
            {
              '@type': 'Question',
              name: `How do dividends work for tokenized ${ticker}?`,
              acceptedAnswer: {
                '@type': 'Answer',
                text: 'Coinbase (*c on Base) and Robinhood (Robinhood Chain) automatically reinvest dividends via an on-chain ERC-8056 multiplier. Standard Dinari dShares on Base pay USD+ cash dividends to KYC-registered wallets, while wrapped Dinari dShares auto-reinvest inside the wrapper.',
              },
            },
          ],
        },
      ],
    })
  },
  component: StockDetailPage,
})

function StockDetailPage() {
  const data = Route.useLoaderData()
  const { underlying, deployments, venues, pools, issuers, default_decision } = data
  const { data: snapshots = [] } = useQuery({
    queryKey: ['stock-history', underlying.ticker],
    queryFn: () => fetchStockHistory(underlying.ticker),
    enabled: typeof window !== 'undefined',
  })
  const { isFavorite, toggleFavorite } = useFavorites()
  const starred = isFavorite(underlying.ticker)

  const [venueView, setVenueView] = useState<'list' | 'matrix'>('list')
  const [showCatalogOnly, setShowCatalogOnly] = useState(false)
  const [expandedDepId, setExpandedDepId] = useState<number | null>(null)
  const [activeTab, setActiveTab] = useState<DetailTab>('pools')
  const [descExpanded, setDescExpanded] = useState(false)

  const [orderSize, setOrderSize] = useState(5_000)
  const [preferNoKyc, setPreferNoKyc] = useState(false)
  const [dividendPref, setDividendPref] = useState('any')
  const [jurisdiction, setJurisdiction] = useState('non_us')
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null)
  const navigate = useNavigate()

  const goToTrade = (opts?: {
    deploymentId?: number | null
    poolId?: string | null
    quote?: string | null
  }) => {
    void navigate({
      to: '/trade',
      search: {
        ticker: underlying.ticker,
        deploymentId: opts?.deploymentId ?? undefined,
        poolId: opts?.poolId ?? undefined,
        quote: opts?.quote ?? undefined,
      },
    })
  }

  const handleSwapFromPool = (pool: DexPoolView) => {
    const depId = pool.matched_deployment_ids[0] ?? null
    const chainEvmId = CHAIN_SLUG_TO_EVM_ID[pool.chain_id]
    const payTokens = chainEvmId ? PAY_TOKENS_BY_CHAIN[chainEvmId] : []
    const matchedQuote = payTokens.find(
      (t) =>
        t.address.toLowerCase() === pool.quote_token_address.toLowerCase() ||
        t.address.toLowerCase() === pool.base_token_address.toLowerCase(),
    )
    goToTrade({
      deploymentId: depId,
      // Only pin the pool when its quote currency is selectable in the swap widget;
      // otherwise navigate unpinned so auto-routing finds a valid path.
      poolId: matchedQuote ? pool.pair_address : null,
      quote: matchedQuote?.address ?? null,
    })
  }

  const handleSelectMatrixVenue = (venue: ProviderChainVenue) => {
    if (!(venue.chain_id in CHAIN_SLUG_TO_EVM_ID)) return
    const match = deployments.find(
      (d) =>
        d.chain_id === venue.chain_id &&
        d.issuer_id === venue.issuer_id &&
        d.contract_address.toLowerCase() === venue.contract_address.toLowerCase(),
    )
    if (match) {
      goToTrade({ deploymentId: match.id })
    }
  }

  const hasEvmDeployment = deployments.some(
    (d) => d.chain_id in CHAIN_SLUG_TO_EVM_ID && d.status !== 'terminated',
  )

  const canShowMatrix = useMemo(() => {
    if (venues.length <= 1) return false
    const chains = new Set(venues.map((v) => v.chain_id))
    const providers = new Set(venues.map((v) => v.issuer_id))
    return chains.size > 1 || providers.size > 1
  }, [venues])

  const { liquidDeps, catalogDeps } = useMemo(() => {
    const liquid: TokenDeploymentView[] = []
    const catalog: TokenDeploymentView[] = []
    for (const d of deployments) {
      if (d.all_tvl_usd > 0 || d.observed_pool_count > 0) liquid.push(d)
      else catalog.push(d)
    }
    return { liquidDeps: liquid, catalogDeps: catalog }
  }, [deployments])

  const visibleDeployments =
    liquidDeps.length > 0 && !showCatalogOnly ? liquidDeps : deployments

  const bestVenue = venues[0] ?? null
  const totalVol = pools.reduce((sum, pool) => sum + pool.volume_24h_usd, 0)
  const issuerReference = deployments.find(
    (d) => Number.isFinite(d.reference_token_price_usd) && (d.reference_token_price_usd ?? 0) > 0,
  )
  const usesNav =
    issuerReference &&
    !(issuerReference.token_bid_usd && issuerReference.token_ask_usd) &&
    (issuerReference.nav_price_usd ?? 0) > 0
  const spot = pools.find(
    (pool) =>
      Number.isFinite(pool.price_usd) &&
      (pool.price_usd ?? 0) > 0 &&
      deployments.some((dep) => {
        if (dep.chain_id !== pool.chain_id) return false
        return dep.chain_id === 'solana'
          ? dep.contract_address === pool.base_token_address
          : dep.contract_address.toLowerCase() === pool.base_token_address.toLowerCase()
      }),
  )
  const refPrice = issuerReference?.reference_token_price_usd ?? spot?.price_usd ?? null
  const priceLabel = issuerReference
    ? `${shortProviderName(issuerReference.issuer_id)} ${usesNav ? 'NAV' : 'Quote'}`
    : spot
      ? `${spot.dex_id} Spot`
      : 'Ref Price'
  const priceObservedAt = issuerReference
    ? usesNav
      ? issuerReference.nav_updated_at
      : issuerReference.reference_price_updated_at
    : spot?.synced_at

  const copyAddr = (addr: string) => {
    navigator.clipboard?.writeText(addr)
    setCopiedAddr(addr)
    setTimeout(() => setCopiedAddr(null), 1500)
  }

  const tabs: Array<{ key: DetailTab; label: string }> = [
    { key: 'pools', label: `Pools (${pools.length})` },
    { key: 'route', label: 'Route Helper' },
    { key: 'dividends', label: 'Dividends' },
    { key: 'rules', label: `Issuer Rules (${issuers.length})` },
    ...(snapshots.length > 0 ? [{ key: 'history' as const, label: 'History' }] : []),
  ]

  return (
    <div className="space-y-4">
      {/* Compact Top Header */}
      <div>
        <Link
          to="/"
          className="inline-flex items-center gap-1 text-xs text-slate-400 transition hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Explorer
        </Link>

        <div className="mt-2 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3 min-w-0">
            <StockAvatar ticker={underlying.ticker} logoUrl={underlying.logo_url} size="md" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-mono text-xl font-bold text-white sm:text-2xl">
                  {underlying.ticker}
                </h1>
                <span className="truncate text-sm text-slate-300">{underlying.name}</span>
                {underlying.instrument_type !== 'Stock' && (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
                    {underlying.instrument_type}
                  </span>
                )}
                {underlying.isin && (
                  <span className="hidden font-mono text-[11px] text-slate-500 md:inline">
                    {underlying.isin}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => toggleFavorite(underlying.ticker)}
                  aria-label={starred ? 'Remove from favorites' : 'Save to favorites'}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium transition ${
                    starred
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                      : 'border-slate-800 bg-[#101822] text-slate-400 hover:border-slate-700 hover:text-white'
                  }`}
                >
                  <Star className={`h-3 w-3 ${starred ? 'fill-amber-400 text-amber-400' : ''}`} />
                  {starred ? 'Saved' : 'Save'}
                </button>
                {hasEvmDeployment && (
                  <Link
                    to="/trade"
                    search={{ ticker: underlying.ticker }}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                  >
                    <Sparkles className="h-3 w-3" /> Trade
                  </Link>
                )}
              </div>

              {underlying.description && (
                <div className="mt-1 flex items-baseline gap-1.5 text-xs text-slate-400">
                  <p className={descExpanded ? 'leading-relaxed' : 'line-clamp-1 max-w-2xl'}>
                    {underlying.description}
                  </p>
                  {underlying.description.length > 110 && (
                    <button
                      type="button"
                      onClick={() => setDescExpanded((v) => !v)}
                      className="shrink-0 text-[11px] text-sky-400 hover:underline"
                    >
                      {descExpanded ? 'Less' : 'More'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Flat Inline Stat Strip (no heavy nested cards) */}
          <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-slate-800/70 pt-2.5 sm:border-t-0 sm:pt-0 sm:text-right">
            <div
              title={
                priceObservedAt
                  ? `${priceLabel} observed ${priceObservedAt.replace('T', ' ').slice(0, 16)} UTC`
                  : priceLabel
              }
            >
              <div className="text-[10px] uppercase tracking-wider text-slate-500">{priceLabel}</div>
              <div className="font-mono text-sm font-bold tabular-nums text-white sm:text-base">
                {refPrice === null ? '—' : formatPrice(refPrice)}
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-500">
                Top Venue TVL
              </div>
              <div className="font-mono text-sm font-bold tabular-nums text-white sm:text-base">
                {bestVenue && bestVenue.all_tvl_usd > 0 ? formatUsd(bestVenue.all_tvl_usd) : '—'}
                {bestVenue && bestVenue.all_tvl_usd > 0 && (
                  <span className={`ml-1 font-sans text-[10px] font-medium ${chainMeta(bestVenue.chain_id).text}`}>
                    {chainMeta(bestVenue.chain_id).short}
                  </span>
                )}
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-500">24h Vol</div>
              <div className="font-mono text-sm font-bold tabular-nums text-emerald-300 sm:text-base">
                {formatUsd(totalVol)}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Full-width Research Workspace */}
      <div className="space-y-4">
          {/* 1. Unified Deployments / Provider × Chain Matrix */}
          <section className="rounded-2xl border border-slate-800/80 bg-[#101822] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/70">
              <div className="flex items-center gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Deployments ({deployments.length})
                </h2>
                {venueView === 'list' && liquidDeps.length > 0 && catalogDeps.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowCatalogOnly((v) => !v)}
                    className="text-[11px] text-slate-400 hover:text-slate-200"
                  >
                    {showCatalogOnly
                      ? 'Hide catalog-only'
                      : `+${catalogDeps.length} catalog`}
                  </button>
                )}
              </div>

              {canShowMatrix && (
                <div className="inline-flex rounded-lg border border-slate-800 bg-[#0b1117] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setVenueView('list')}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition ${
                      venueView === 'list'
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <List className="h-3 w-3" /> List
                  </button>
                  <button
                    type="button"
                    onClick={() => setVenueView('matrix')}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition ${
                      venueView === 'matrix'
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Grid3X3 className="h-3 w-3" /> Matrix
                  </button>
                </div>
              )}
            </div>

            {venueView === 'matrix' && canShowMatrix ? (
              <div className="pt-2">
                <ProviderChainMatrix
                  venues={venues}
                  onSelectVenue={hasEvmDeployment ? handleSelectMatrixVenue : undefined}
                />
              </div>
            ) : (
              <div className="divide-y divide-slate-800/50">
                {visibleDeployments.map((dep) => {
                  const m = chainMeta(dep.chain_id)
                  const isExpanded = expandedDepId === dep.id
                  const isEvm = dep.chain_id in CHAIN_SLUG_TO_EVM_ID && dep.status !== 'terminated'
                  const explorerUrl =
                    dep.chain_id === 'solana' || dep.chain_id === 'hedera'
                      ? `${dep.chain_explorer_base_url}/token/${dep.contract_address}`
                      : dep.chain_id === 'ton'
                        ? `${dep.chain_explorer_base_url}/${dep.contract_address}`
                        : `${dep.chain_explorer_base_url}/address/${dep.contract_address}`

                  return (
                    <div key={dep.id} className="py-2.5 first:pt-2.5 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {/* Left: Token + Provider + Chain */}
                        <button
                          type="button"
                          onClick={() => setExpandedDepId(isExpanded ? null : dep.id)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span className={`h-2 w-2 shrink-0 rounded-full ${m.dot}`} />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-xs font-bold text-white">
                                {dep.token_symbol}
                              </span>
                              <span className="text-xs text-slate-300">
                                {shortProviderName(dep.issuer_id, dep.issuer_name)}
                              </span>
                              <span className={`text-[11px] ${m.text}`}>{m.short}</span>
                              {dep.is_wrapped && (
                                <span className="rounded bg-cyan-500/15 px-1 py-0.5 text-[10px] font-medium text-cyan-300">
                                  Wrapped
                                </span>
                              )}
                              {dep.is_dex_truncated && <TruncationNotice compact />}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                              <span className="font-mono">{shortenAddress(dep.contract_address)}</span>
                              {Math.abs(dep.ui_multiplier - 1) > 0.0001 && (
                                <span className="font-mono text-emerald-300/90">
                                  {formatMultiplier(dep.ui_multiplier)}
                                </span>
                              )}
                              {dep.dividend_mode === 'cash_stablecoin_kyc' && (
                                <span className="text-amber-300/90">USD+ (KYC)</span>
                              )}
                              {dep.is_trading_halted && (
                                <span className="text-rose-400">Halted</span>
                              )}
                            </div>
                          </div>
                        </button>

                        {/* Middle: Key Numbers */}
                        <div className="flex items-center gap-4 font-mono text-xs tabular-nums">
                          <div className="text-right">
                            <div className="font-semibold text-white">
                              {dep.all_tvl_usd > 0 ? formatUsd(dep.all_tvl_usd) : 'Catalog'}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {dep.observed_pool_count > 0
                                ? `${formatUsd(dep.all_volume_24h_usd)} vol · ${dep.observed_pool_count}p`
                                : dep.implied_market_cap_usd
                                  ? `MCap ${formatUsd(dep.implied_market_cap_usd)}`
                                  : 'No pools'}
                            </div>
                          </div>

                          {/* Right: Quick Actions */}
                          <div className="flex items-center gap-1">
                            {isEvm && (
                              <Link
                                to="/trade"
                                search={{ ticker: underlying.ticker, deploymentId: dep.id }}
                                className="inline-flex items-center gap-1 rounded-md border border-pink-500/35 bg-pink-500/12 px-2 py-1 font-sans text-[11px] font-semibold text-pink-200 transition hover:bg-pink-500/22"
                              >
                                <Sparkles className="h-2.5 w-2.5" /> Trade
                              </Link>
                            )}
                            <button
                              type="button"
                              onClick={() => copyAddr(dep.contract_address)}
                              title="Copy contract address"
                              className="rounded-md p-1 text-slate-500 transition hover:bg-slate-800 hover:text-white"
                            >
                              {copiedAddr === dep.contract_address ? (
                                <Check className="h-3.5 w-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <a
                              href={explorerUrl}
                              target="_blank"
                              rel="noreferrer"
                              title="View contract on explorer"
                              className="rounded-md p-1 text-slate-500 transition hover:bg-slate-800 hover:text-sky-300"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                            <button
                              type="button"
                              onClick={() => setExpandedDepId(isExpanded ? null : dep.id)}
                              aria-label="Toggle deployment details"
                              className="rounded-md p-1 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
                            >
                              {isExpanded ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Expandable Secondary Telemetry */}
                      {isExpanded && (
                        <div className="mt-2.5 rounded-xl border border-slate-800/70 bg-[#0b1117] p-3 text-[11px] space-y-2">
                          <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4 font-mono tabular-nums">
                            <div>
                              <div className="font-sans text-[10px] text-slate-500">
                                {dep.canonical_stablecoin_symbol} TVL
                              </div>
                              <div className="text-white">{formatUsd(dep.stable_tvl_usd)}</div>
                            </div>
                            <div>
                              <div className="font-sans text-[10px] text-slate-500">Supply / MCap</div>
                              <div className="text-white">
                                {dep.raw_total_supply !== null
                                  ? formatNumber(dep.raw_total_supply, 1)
                                  : '—'}{' '}
                                {dep.implied_market_cap_usd && (
                                  <span className="text-slate-400">
                                    ({formatUsd(dep.implied_market_cap_usd)})
                                  </span>
                                )}
                              </div>
                            </div>
                            <div>
                              <div className="font-sans text-[10px] text-slate-500">Spot vs Ref</div>
                              <div className="text-white">
                                {formatPrice(
                                  dep.largest_stable_price_usd ?? dep.largest_pool_price_usd,
                                )}
                                {dep.price_vs_reference_bps !== null && (
                                  <span className="ml-1 text-slate-400">
                                    ({formatBps(dep.price_vs_reference_bps)})
                                  </span>
                                )}
                              </div>
                            </div>
                            <div>
                              <div className="font-sans text-[10px] text-slate-500">Multiplier</div>
                              <div className="text-emerald-300">
                                {formatMultiplier(dep.ui_multiplier)}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <DividendChip
                                mode={dep.dividend_mode}
                                label={dep.dividend_chip_label}
                                multiplier={dep.ui_multiplier}
                                compact
                              />
                              <span className="text-slate-500">
                                Status:{' '}
                                <span className="text-slate-300">
                                  {dep.is_trading_halted
                                    ? 'Halted'
                                    : dep.redeem_paused
                                      ? 'Redeem Paused'
                                      : 'Active'}
                                </span>
                                {' · '}RPC {formatRelativeTime(dep.onchain_synced_at)}
                              </span>
                            </div>
                            {dep.largest_pool_pair_url && (
                              <a
                                href={dep.largest_pool_pair_url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-emerald-300 hover:underline"
                              >
                                Top Pool <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>

                          {dep.underlying_daily_volume_shares !== null && (
                            <p className="text-[10px] text-slate-500">
                              Underlying TradFi daily volume:{' '}
                              <span className="font-mono text-slate-300">
                                {formatNumber(dep.underlying_daily_volume_shares, 0)} shares
                              </span>{' '}
                              (separate from DEX volume).
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* 2. Unified Tabbed Deep-Dive Section (Pools · Route Helper · Dividends · Rules · History) */}
          <section className="rounded-2xl border border-slate-800/80 bg-[#101822]">
            <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-800/80 px-3 pt-2">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setActiveTab(t.key)}
                  className={`whitespace-nowrap border-b-2 px-3 py-2 text-xs font-medium transition ${
                    activeTab === t.key
                      ? 'border-emerald-400 text-white'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="p-4">
              {activeTab === 'pools' && (
                <AllPairsTable
                  pools={pools}
                  orderSizeUsd={orderSize}
                  onSwapPool={hasEvmDeployment ? handleSwapFromPool : undefined}
                />
              )}

              {activeTab === 'route' && (
                <DecisionHelper
                  ticker={underlying.ticker}
                  initialDecision={default_decision}
                  orderSize={orderSize}
                  onOrderSizeChange={setOrderSize}
                  preferNoKyc={preferNoKyc}
                  onPreferNoKycChange={setPreferNoKyc}
                  dividendPref={dividendPref}
                  onDividendPrefChange={setDividendPref}
                  jurisdiction={jurisdiction}
                  onJurisdictionChange={setJurisdiction}
                  onTradeRoute={
                    hasEvmDeployment
                      ? (deploymentId) => goToTrade({ deploymentId })
                      : undefined
                  }
                />
              )}

              {activeTab === 'dividends' && (
                <DividendSimulator
                  ticker={underlying.ticker}
                  deployments={deployments}
                  issuers={issuers}
                  referencePrice={refPrice}
                />
              )}

              {activeTab === 'rules' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                    <span>Minting, redemption, custody &amp; geo rules for {underlying.ticker} issuers.</span>
                    <Link
                      to="/issuers"
                      className="inline-flex items-center gap-1 font-medium text-sky-300 hover:underline"
                    >
                      Secondary vs Primary guide <ArrowRight className="h-3 w-3" />
                    </Link>
                  </div>

                  <div className="divide-y divide-slate-800/60 rounded-xl border border-slate-800/80 bg-[#0b1117]">
                    {issuers.map((iss) => (
                      <div key={iss.id} className="p-3.5 text-xs space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="font-semibold text-white">{iss.name}</span>
                            <span className="ml-1.5 text-[11px] text-slate-500">
                              {iss.legal_entity}
                            </span>
                          </div>
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <ShieldCheck className="h-3 w-3 text-emerald-400" />
                            {iss.custodian}
                          </span>
                        </div>

                        <div className="grid gap-2.5 md:grid-cols-3 text-[11px]">
                          <div>
                            <div className="font-medium text-slate-400">Buying / Minting</div>
                            <p className="mt-0.5 leading-relaxed text-slate-300">
                              {iss.buying_minting_summary}
                            </p>
                          </div>
                          <div>
                            <div className="font-medium text-slate-400">Selling / Redemption</div>
                            <p className="mt-0.5 leading-relaxed text-slate-300">
                              {iss.selling_redemption_summary}
                            </p>
                          </div>
                          <div>
                            <div className="font-medium text-slate-400">Backing &amp; Geo</div>
                            <p className="mt-0.5 leading-relaxed text-slate-300">
                              {iss.legal_claim_type}
                            </p>
                            <p className="mt-0.5 text-amber-300/85">{iss.geographic_restrictions}</p>
                          </div>
                        </div>

                        {iss.source_links.length > 0 && (
                          <div className="flex flex-wrap gap-3 pt-1">
                            {iss.source_links.map((l) => (
                              <a
                                key={l.url}
                                href={l.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] text-sky-300 hover:underline"
                              >
                                {l.label} <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeTab === 'history' && <TrendChart snapshots={snapshots} />}
            </div>
          </section>
      </div>
    </div>
  )
}
