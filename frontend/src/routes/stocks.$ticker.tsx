import { useState } from 'react'
import { createFileRoute, Link, notFound } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowLeftRight,
  Copy,
  Check,
  ExternalLink,
  ShieldCheck,
  Sparkles,
  Star,
} from 'lucide-react'
import { ApiHttpError, fetchStockDetail, fetchStockHistory } from '~/lib/api'
import type { DexPoolView } from '~/lib/types'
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
  ChainBadge,
  DividendChip,
  StockAvatar,
  TruncationNotice,
} from '~/components/chips/Badges'
import { DecisionHelper } from '~/components/stock/DecisionHelper'
import { ProviderChainMatrix } from '~/components/stock/ProviderChainMatrix'
import { AllPairsTable } from '~/components/stock/AllPairsTable'
import { DividendSimulator } from '~/components/stock/DividendSimulator'
import { TrendChart } from '~/components/stock/TrendChart'
import {
  UniswapSwapWidget,
  type SwapSelectionOverride,
} from '~/components/trade/UniswapSwapWidget'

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
      title: `${ticker} (${name}) Tokenized Stock — Base vs Robinhood Chain`,
      description: `Compare ${ticker} tokenized stock across Base and Robinhood Chain: ${poolCount} live trading pairs (${formatUsd(totalTvl)} TVL), 24h DEX volume, dividend treatment, and minting/redemption rules.`,
      path: `/stocks/${ticker}`,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'FinancialProduct',
          name: `${name} (${ticker}) Tokenized Stock`,
          tickerSymbol: ticker,
          description: `Cross-chain tokenized stock comparison for ${name} across Base and Robinhood Chain.`,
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

  const [orderSize, setOrderSize] = useState(5_000)
  const [preferNoKyc, setPreferNoKyc] = useState(false)
  const [dividendPref, setDividendPref] = useState('any')
  const [jurisdiction, setJurisdiction] = useState('non_us')
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null)
  const [swapOverride, setSwapOverride] = useState<SwapSelectionOverride | null>(null)

  const scrollToSwap = (override: SwapSelectionOverride) => {
    setSwapOverride({ ...override })
    requestAnimationFrame(() => {
      document.getElementById('uniswap-swap-panel')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      })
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
    scrollToSwap({
      deploymentId: depId,
      poolId: pool.pair_address,
      quoteAddress: matchedQuote?.address ?? null,
      side: 'buy',
    })
  }

  const hasEvmDeployment = deployments.some((d) => d.chain_id in CHAIN_SLUG_TO_EVM_ID)

  const totalTvl = pools.reduce((sum, pool) => sum + pool.tvl_usd, 0)
  const totalVol = pools.reduce((sum, pool) => sum + pool.volume_24h_usd, 0)
  const issuerReference = deployments.find((d) =>
    Number.isFinite(d.reference_token_price_usd) && (d.reference_token_price_usd ?? 0) > 0,
  )
  const usesNav = issuerReference && !(issuerReference.token_bid_usd && issuerReference.token_ask_usd)
    && (issuerReference.nav_price_usd ?? 0) > 0
  const spot = pools.find((pool) =>
    Number.isFinite(pool.price_usd) && (pool.price_usd ?? 0) > 0 &&
    deployments.some((dep) => {
      if (dep.chain_id !== pool.chain_id) return false
      return dep.chain_id === 'solana'
        ? dep.contract_address === pool.base_token_address
        : dep.contract_address.toLowerCase() === pool.base_token_address.toLowerCase()
    }),
  )
  const refPrice = issuerReference?.reference_token_price_usd ?? spot?.price_usd ?? null
  const priceLabel = issuerReference
    ? `${issuerReference.issuer_name} ${usesNav ? 'NAV' : 'quote'}`
    : spot ? `${spot.dex_id} DEX spot` : 'Reference Price'
  const priceObservedAt = issuerReference
    ? usesNav ? issuerReference.nav_updated_at : issuerReference.reference_price_updated_at
    : spot?.synced_at

  const copyAddr = (addr: string) => {
    navigator.clipboard?.writeText(addr)
    setCopiedAddr(addr)
    setTimeout(() => setCopiedAddr(null), 1500)
  }

  return (
    <div className="space-y-6">
      {/* Breadcrumb & Header */}
      <div>
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Explorer
        </Link>

        <div className="mt-3 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3.5">
            <StockAvatar ticker={underlying.ticker} logoUrl={underlying.logo_url} size="lg" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-mono text-2xl font-bold text-white sm:text-3xl">
                  {underlying.ticker}
                </h1>
                <button
                  type="button"
                  onClick={() => toggleFavorite(underlying.ticker)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-medium transition ${
                    starred
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-white'
                  }`}
                >
                  <Star className={`h-3.5 w-3.5 ${starred ? 'fill-amber-400 text-amber-400' : ''}`} />
                  {starred ? 'Favorited' : 'Save'}
                </button>
                {hasEvmDeployment && (
                  <button
                    type="button"
                    onClick={() => scrollToSwap({ side: 'buy', poolId: null })}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-pink-500/40 bg-pink-500/15 px-3 py-1 text-xs font-semibold text-pink-200 transition hover:bg-pink-500/25"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Trade on Uniswap
                  </button>
                )}
                <span className="rounded-md border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-xs text-slate-300">
                  {underlying.instrument_type}
                </span>
                {underlying.isin && (
                  <span className="font-mono text-xs text-slate-500">ISIN {underlying.isin}</span>
                )}
              </div>
              <p className="mt-0.5 text-sm text-slate-300">{underlying.name}</p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5 sm:text-right">
            <div className="rounded-xl border border-slate-800 bg-[#101822] px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">{priceLabel}</div>
              <div className="font-mono text-base font-bold text-white tabular-nums">
                {refPrice === null ? 'Price unavailable' : formatPrice(refPrice)}
              </div>
              {refPrice !== null && (
                <div className="text-[10px] text-slate-400">
                  {priceObservedAt ? `${priceObservedAt.replace('T', ' ').slice(0, 16)} UTC` : 'Time unavailable'}
                </div>
              )}
            </div>
            <div className="rounded-xl border border-slate-800 bg-[#101822] px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Combined TVL</div>
              <div className="font-mono text-base font-bold text-white tabular-nums">
                {formatUsd(totalTvl)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-[#101822] px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">24h DEX Vol</div>
              <div className="font-mono text-base font-bold text-emerald-300 tabular-nums">
                {formatUsd(totalVol)}
              </div>
            </div>
          </div>
        </div>

        {underlying.description && (
          <p className="mt-3 max-w-4xl text-xs leading-relaxed text-slate-400">
            {underlying.description}
          </p>
        )}
      </div>

      {/* 1. Provider x Chain Liquidity Matrix (Non-blended per chain & provider) */}
      <ProviderChainMatrix ticker={underlying.ticker} venues={venues} />

      {/* 1b. Live Uniswap Swap Panel (Uniswap v4 / v3 / v2 / Trading API + Permit2) */}
      <UniswapSwapWidget
        ticker={underlying.ticker}
        stockName={underlying.name}
        deployments={deployments}
        pools={pools}
        referencePriceUsd={refPrice}
        selectionOverride={swapOverride}
        onClearForcedPool={() => setSwapOverride((prev) => (prev ? { ...prev, poolId: null } : null))}
      />

      {/* 2. Interactive Decision Helper */}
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
        onTradeRoute={(deploymentId) => scrollToSwap({ deploymentId, poolId: null, side: 'buy' })}
      />

      {/* 2. Side-by-Side Chain & Issuer Deployments */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
          Verified On-Chain Deployments ({deployments.length})
        </h2>

        <div className="grid gap-4 lg:grid-cols-2">
          {deployments.map((dep) => (
            <div
              key={dep.id}
              className="rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ChainBadge chainId={dep.chain_id} compact />
                    <span className="font-mono text-base font-bold text-white">
                      {dep.token_symbol}
                    </span>
                    <span className="text-xs text-slate-400">{dep.issuer_name}</span>
                    {dep.is_wrapped && (
                      <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300">
                        Wrapped
                      </span>
                    )}
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <DividendChip
                      mode={dep.dividend_mode}
                      label={dep.dividend_chip_label}
                      multiplier={dep.ui_multiplier}
                    />
                    {dep.is_dex_truncated && <TruncationNotice />}
                  </div>
                </div>

                <div className="text-right font-mono text-xs">
                  <div className="text-slate-400">On-Chain Multiplier</div>
                  <div className="text-sm font-bold text-emerald-300">
                    {formatMultiplier(dep.ui_multiplier)}
                  </div>
                </div>
              </div>

              {/* Key metrics grid */}
              <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                <StatCell
                  label="All-Pool TVL"
                  value={formatUsd(dep.all_tvl_usd)}
                  sub={`${dep.observed_pool_count} pairs (${dep.stable_pool_count} ${dep.canonical_stablecoin_symbol})`}
                />
                <StatCell
                  label={`Canonical ${dep.canonical_stablecoin_symbol} TVL`}
                  value={formatUsd(dep.stable_tvl_usd)}
                  sub={
                    dep.largest_stable_tvl_usd
                      ? `Top: ${formatUsd(dep.largest_stable_tvl_usd)}`
                      : 'No canonical pool'
                  }
                />
                <StatCell
                  label="24h DEX Volume"
                  value={formatUsd(dep.all_volume_24h_usd)}
                  sub={
                    dep.primary_mint_burn_usd_24h !== null
                      ? `Primary M/B: ${formatUsd(dep.primary_mint_burn_usd_24h)}`
                      : `${dep.canonical_stablecoin_symbol}: ${formatUsd(dep.stable_volume_24h_usd)}`
                  }
                />
                <StatCell
                  label="On-Chain Supply"
                  value={
                    dep.raw_total_supply !== null
                      ? `${formatNumber(dep.raw_total_supply, 2)}`
                      : '—'
                  }
                  sub={
                    dep.implied_market_cap_usd
                      ? `Implied MCap: ${formatUsd(dep.implied_market_cap_usd)}`
                      : 'Existing issuance'
                  }
                />
                <StatCell
                  label="DEX Spot vs Ref"
                  value={formatPrice(dep.largest_stable_price_usd ?? dep.largest_pool_price_usd)}
                  sub={
                    dep.price_vs_reference_bps !== null
                      ? `Ref ${formatPrice(dep.reference_token_price_usd)} (${formatBps(dep.price_vs_reference_bps)})`
                      : `Ref: ${formatPrice(dep.reference_token_price_usd)}`
                  }
                />
                <StatCell
                  label="Status / Sync"
                  value={
                    dep.is_trading_halted
                      ? 'Halted'
                      : dep.redeem_paused
                        ? 'Redeem Paused'
                        : 'Active'
                  }
                  sub={`RPC ${formatRelativeTime(dep.onchain_synced_at)}`}
                />
              </div>

              {/* Underlying equity volume separation note (Robinhood) */}
              {dep.underlying_daily_volume_shares !== null && (
                <div className="mt-3 rounded-lg border border-slate-800/80 bg-[#0b1117] px-3 py-2 text-[11px] text-slate-400">
                  Underlying TradFi daily equity volume reported by issuer:{' '}
                  <span className="font-mono text-slate-200">
                    {formatNumber(dep.underlying_daily_volume_shares, 0)} shares
                  </span>{' '}
                  (strictly separated from on-chain DEX volume above).
                </div>
              )}

              {/* Contract & Explorer Footer */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-3 text-xs">
                <div className="flex items-center gap-1.5 font-mono text-slate-400">
                  <span>{shortenAddress(dep.contract_address)}</span>
                  <button
                    type="button"
                    onClick={() => copyAddr(dep.contract_address)}
                    className="rounded p-1 hover:bg-slate-800 hover:text-white"
                    title="Copy contract address"
                  >
                    {copiedAddr === dep.contract_address ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>

                <div className="flex items-center gap-3">
                  {dep.chain_id in CHAIN_SLUG_TO_EVM_ID && (
                    <button
                      type="button"
                      onClick={() => scrollToSwap({ deploymentId: dep.id, poolId: null, side: 'buy' })}
                      className="inline-flex items-center gap-1 rounded-md border border-pink-500/40 bg-pink-500/15 px-2 py-0.5 text-[11px] font-semibold text-pink-200 transition hover:bg-pink-500/25"
                    >
                      <Sparkles className="h-3 w-3" /> Swap
                    </button>
                  )}
                  <a
                    href={
                      dep.chain_id === 'solana'
                        ? `${dep.chain_explorer_base_url}/token/${dep.contract_address}`
                        : dep.chain_id === 'ton'
                          ? `${dep.chain_explorer_base_url}/${dep.contract_address}`
                          : `${dep.chain_explorer_base_url}/address/${dep.contract_address}`
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                  >
                    Explorer <ExternalLink className="h-3 w-3" />
                  </a>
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
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 3. ALL Observed Trading Pairs (Unrestricted — No Limit!) */}
      <AllPairsTable
        pools={pools}
        orderSizeUsd={orderSize}
        ticker={underlying.ticker}
        onSwapPool={handleSwapFromPool}
      />

      {/* 4. Dividend Mechanics & Optional What-If Calculator */}
      <DividendSimulator
        ticker={underlying.ticker}
        deployments={deployments}
        issuers={issuers}
        referencePrice={refPrice}
      />

      {/* 5. Trading vs Buying/Minting & Redemption Breakdown */}
      <section className="rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:p-6">
        <div className="flex items-center gap-2 text-sky-400">
          <ArrowLeftRight className="h-4 w-4" />
          <span className="text-xs font-semibold uppercase tracking-wider">
            Secondary Trading vs Primary Minting & Redemption
          </span>
        </div>
        <h2 className="mt-1 text-lg font-bold text-white sm:text-xl">
          How Buying, Minting & Selling Works for {underlying.ticker}
        </h2>

        <div className="mt-3 grid gap-3 rounded-xl border border-slate-800/80 bg-[#0b1117] p-3.5 sm:grid-cols-2 text-xs text-slate-300">
          <div>
            <div className="font-semibold text-white">Secondary Trading (DEX Swap)</div>
            <p className="mt-1 leading-relaxed text-slate-400">
              Buy existing tokens from another holder or AMM liquidity pool. Funds go to the seller/LP; no new backing shares are created. Available 24/7 on-chain, but liquidity and spreads depend entirely on pool depth and market makers.
            </p>
          </div>
          <div>
            <div className="font-semibold text-white">Primary Minting & Redemption</div>
            <p className="mt-1 leading-relaxed text-slate-400">
              Acquire newly issued tokens through the issuer or an Authorized Participant (AP), backed by newly purchased underlying shares. Redemption burns tokens and returns stablecoins less fees/costs. Requires issuer onboarding/KYC or AP intermediation.
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-3">
          {issuers.map((iss) => (
            <div
              key={iss.id}
              className="rounded-xl border border-slate-800 bg-[#0d141c] p-4 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-sm font-bold text-white">{iss.name}</span>
                  <span className="ml-2 text-slate-400">{iss.legal_entity}</span>
                </div>
                <div className="flex items-center gap-1.5 text-slate-400">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Custodian: {iss.custodian}</span>
                </div>
              </div>

              <div className="mt-3 grid gap-3 md:grid-cols-3">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Buying / Minting
                  </div>
                  <p className="mt-1 leading-relaxed text-slate-300">{iss.buying_minting_summary}</p>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Selling / Redemption
                  </div>
                  <p className="mt-1 leading-relaxed text-slate-300">
                    {iss.selling_redemption_summary}
                  </p>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Backing, Lending & Geo Rules
                  </div>
                  <p className="mt-1 leading-relaxed text-slate-300">{iss.legal_claim_type}</p>
                  <p className="mt-1 text-amber-300/90">{iss.geographic_restrictions}</p>
                </div>
              </div>

              {iss.source_links.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-3 border-t border-slate-800/70 pt-2.5">
                  {iss.source_links.map((l) => (
                    <a
                      key={l.url}
                      href={l.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-sky-300 hover:underline"
                    >
                      {l.label} <ExternalLink className="h-3 w-3" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 6. Historical PostgreSQL Snapshots */}
      <TrendChart snapshots={snapshots} />
    </div>
  )
}

function StatCell({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-slate-800/80 bg-[#0b1117] px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div>
      <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-white">{value}</div>
      <div className="truncate text-[10px] text-slate-400">{sub}</div>
    </div>
  )
}
