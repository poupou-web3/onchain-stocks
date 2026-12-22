import { useMemo, useState } from 'react'
import { createFileRoute, Link, notFound } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ApiHttpError, fetchStockDetail, fetchStockHistory } from '~/lib/api'
import type { DexPoolView, StockDetailResponse } from '~/lib/types'
import { useFavorites } from '~/lib/favorites'
import { formatPrice, formatRelativeTime, formatUsd, plural } from '~/lib/format'
import { absoluteUrl, buildSeoHead, faqJsonLd, seoUsd } from '~/lib/seo'
import { chain, sortChainIds } from '~/lib/chains'
import { issuerName, issuerRank } from '~/lib/issuers'
import { cleanStockName } from '~/lib/market'
import { rankVenues } from '~/lib/estimate'
import { CHAIN_SLUG_TO_EVM_ID, PAY_TOKENS_BY_CHAIN } from '~/lib/web3Meta'
import {
  buildTradeVenues,
  LIQUID_VENUE_USD,
  priceSummary,
  venueQuoteInput,
  type PriceSummary,
  type TradeVenue,
} from '~/lib/venues'
import { StockAvatar } from '~/components/chips/Badges'
import { InfoTip, Kpi, listJoin, Segmented, StarIcon } from '~/components/ui/primitives'
import { buildPriceSeries, PRICE_RANGES, PriceChart, pointsInRange, type PriceRange } from '~/components/stock/PriceChart'
import { WhereToTrade } from '~/components/stock/WhereToTrade'
import { AllPairsTable } from '~/components/stock/AllPairsTable'
import { DividendSimulator } from '~/components/stock/DividendSimulator'
import { IssuerRules, TokenContracts } from '~/components/stock/IssuerRules'
import { TrendChart } from '~/components/stock/TrendChart'
import { TradePanel } from '~/components/trade/TradePanel'

type DetailTab = 'pools' | 'dividends' | 'rules' | 'contracts' | 'history'

/* ------------------------------------------------------------------ */
/* Facts: one source for the visible summary, the FAQ and the JSON-LD   */
/* ------------------------------------------------------------------ */

interface StockFacts {
  ticker: string
  name: string
  tokens: number
  issuers: string[]
  chains: string[]
  liveVenues: number
  tvl: number
  vol: number
  pools: number
  summary: PriceSummary
  top: TradeVenue | null
  topShare: number
  faq: Array<{ q: string; a: string }>
}

function dividendSentence(detail: StockDetailResponse): string {
  const reinvest = new Set<string>()
  const cash = new Set<string>()
  for (const d of detail.deployments) {
    if (d.status === 'terminated') continue
    const name = issuerName(d.issuer_id, d.issuer_name)
    if (d.dividend_mode === 'cash_stablecoin_kyc') cash.add(name)
    else if (d.dividend_mode !== 'terminated') reinvest.add(name)
  }
  const parts: string[] = []
  if (reinvest.size) parts.push(`${listJoin([...reinvest])} reinvest dividends into the token, so each token tracks slightly more than one share over time`)
  if (cash.size) parts.push(`${listJoin([...cash])} pays dividends in cash (USD+) to wallets linked to a KYC-approved account`)
  return parts.length ? `${parts.join('. ')}.` : 'No issuer of this stock publishes a dividend treatment yet.'
}

function stockFacts(detail: StockDetailResponse, venues: TradeVenue[]): StockFacts {
  const ticker = detail.underlying.ticker
  const name = cleanStockName(detail.underlying.name)
  const active = detail.deployments.filter((d) => d.status !== 'terminated')
  const issuers = [...new Set(active.map((d) => d.issuer_id))].sort((a, b) => issuerRank(a) - issuerRank(b))
  const chains = sortChainIds(active.map((d) => d.chain_id))
  const tvl = venues.reduce((s, v) => s + v.tvl, 0)
  const vol = venues.reduce((s, v) => s + v.vol, 0)
  const summary = priceSummary(venues)
  const top = venues[0] && venues[0].tvl > 0 ? venues[0] : null
  const topShare = top && tvl > 0 ? top.tvl / tvl : 0
  const liveVenues = venues.filter((v) => v.pools > 0).length
  const issuerNames = issuers.map((i) => issuerName(i))
  const chainNames = chains.map((c) => chain(c).name)

  const faq: Array<{ q: string; a: string }> = []
  if (top) {
    const second = venues[1] && venues[1].tvl > 0 ? venues[1] : null
    faq.push({
      q: `Where is tokenized ${ticker} most liquid?`,
      a:
        `${issuerName(top.issuer, top.issuerName)}'s ${top.symbol} on ${chain(top.chain).name} holds ${seoUsd(top.tvl)} across ${plural(top.pools, 'pool')}, ` +
        `${Math.round(topShare * 100)}% of all on-chain ${ticker} liquidity.` +
        (second ? ` Next is ${issuerName(second.issuer, second.issuerName)} on ${chain(second.chain).name} with ${seoUsd(second.tvl)}.` : ''),
    })
  }
  faq.push({
    q: `How many tokenized versions of ${ticker} exist?`,
    a: `${plural(active.length, 'token')} from ${plural(issuers.length, 'issuer')} (${listJoin(issuerNames)}) on ${listJoin(chainNames)}. ${liveVenues} of them trade${liveVenues === 1 ? 's' : ''} in at least one DEX pool.`,
  })
  if (summary.spreadBps != null && summary.min != null && summary.max != null) {
    faq.push({
      q: `Do ${ticker} tokens trade at the same price on every chain?`,
      a: `Not exactly. Across the ${summary.liquid.length} venues with at least ${seoUsd(LIQUID_VENUE_USD)} of liquidity, one share trades between ${formatPrice(summary.min)} and ${formatPrice(summary.max)}, a spread of ${Math.round(summary.spreadBps)} bps. Prices drift most while the US market is closed.`,
    })
  }
  faq.push({ q: `Do tokenized ${ticker} tokens pay dividends?`, a: dividendSentence(detail) })
  faq.push({
    q: `Where do these ${ticker} numbers come from?`,
    a: `Pool liquidity, 24h volume and prices come from DEX Screener for every pool holding a ${ticker} token, refreshed every few minutes. Token supply and dividend multipliers are read on-chain about every 15 minutes. Issuer terms come from each issuer's documentation.`,
  })

  return { ticker, name, tokens: active.length, issuers, chains, liveVenues, tvl, vol, pools: detail.pools.length, summary, top, topShare, faq }
}

/* ------------------------------------------------------------------ */
/* Route                                                               */
/* ------------------------------------------------------------------ */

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
    const ticker = loaderData?.underlying.ticker ?? params.ticker.toUpperCase()
    if (!loaderData) {
      return buildSeoHead({
        title: `${ticker} tokenized stock`,
        description: `On-chain liquidity, prices and venues for tokenized ${ticker}.`,
        path: `/stocks/${ticker}`,
        noindex: true,
      })
    }
    const venues = buildTradeVenues(loaderData)
    const f = stockFacts(loaderData, venues)
    const where = f.top ? ` Deepest: ${issuerName(f.top.issuer, f.top.issuerName)} on ${chain(f.top.chain).name}.` : ''
    const hasLiquidity = f.tvl > 0
    const title = hasLiquidity
      ? `${ticker} tokenized stock: price & liquidity`
      : `${ticker} tokenized stock: contracts & issuers`
    const description = hasLiquidity
      ? `${f.name} (${ticker}) tokenized stock: ${seoUsd(f.tvl)} DEX liquidity, ${seoUsd(f.vol)} 24h vol${f.summary.ref ? `, ${formatPrice(f.summary.ref)}` : ''} across ${plural(f.tokens, 'token')} on ${plural(f.chains.length, 'chain')}.${where}`
      : `${f.name} (${ticker}) has ${plural(f.tokens, 'tokenized contract')} (${listJoin(f.issuers.map((i) => issuerName(i)))} on ${listJoin(f.chains.map((c) => chain(c).short))}), with no active DEX liquidity yet. View contracts and issuer terms.`
    const path = `/stocks/${ticker}`
    return buildSeoHead({
      title,
      description,
      path,
      breadcrumbs: [{ name: ticker, path }],
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'FinancialProduct',
          '@id': `${absoluteUrl(path)}#product`,
          name: `Tokenized ${f.name} (${ticker})`,
          alternateName: venues.map((v) => v.symbol).filter((s, i, a) => a.indexOf(s) === i),
          description,
          url: absoluteUrl(path),
          category: 'Tokenized equity',
          ...(loaderData.underlying.isin
            ? { identifier: { '@type': 'PropertyValue', propertyID: 'ISIN', value: loaderData.underlying.isin } }
            : {}),
          provider: f.issuers.map((i) => {
            const issuerRecord = loaderData.issuers.find((x) => x.id === i)
            const issuerUrl = issuerRecord?.source_links[0]?.url ?? absoluteUrl(`/issuers/${i}`)
            return {
              '@type': 'Organization',
              name: issuerRecord?.name ?? issuerName(i),
              url: issuerUrl,
              contactPoint: {
                '@type': 'ContactPoint',
                contactType: 'issuer documentation',
                url: issuerUrl,
              },
            }
          }),
          ...(f.summary.ref ? { offers: { '@type': 'Offer', price: f.summary.ref.toFixed(2), priceCurrency: 'USD' } } : {}),
        },
        faqJsonLd(f.faq),
      ],
    })
  },
  component: StockPage,
})

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

function StockPage() {
  const detail = Route.useLoaderData()
  const { underlying, deployments, pools, issuers } = detail
  const ticker = underlying.ticker

  const venues = useMemo(() => buildTradeVenues(detail), [detail])
  const facts = useMemo(() => stockFacts(detail, venues), [detail, venues])
  const { summary } = facts

  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [usd, setUsd] = useState(10_000)
  const [chosenId, setChosenId] = useState<number | null>(null)
  const [pinned, setPinned] = useState<{ poolId?: string | null; quoteAddress?: string | null } | null>(null)
  const [range, setRange] = useState<PriceRange>('7D')
  const [tab, setTab] = useState<DetailTab>('pools')

  const ranked = useMemo(
    () => rankVenues(venues, venueQuoteInput, side, usd, summary.ref ?? 0),
    [venues, side, usd, summary.ref],
  )
  const selected =
    venues.find((v) => v.id === chosenId) ?? (ranked[0] && ranked[0].est.out > 0 ? ranked[0].item : venues[0]) ?? null

  const history = useQuery({
    queryKey: ['stock-history', ticker],
    queryFn: () => fetchStockHistory(ticker),
    enabled: typeof window !== 'undefined',
    staleTime: 30 * 60_000,
  })
  const series = useMemo(() => buildPriceSeries(history.data ?? []), [history.data])
  const chartPoints = useMemo(() => pointsInRange(series, range), [series, range])

  const { isFavorite, toggleFavorite } = useFavorites()
  const watched = isFavorite(ticker)

  const pick = (id: number) => {
    setChosenId(id)
    setPinned(null)
  }

  const swapFromPool = (pool: DexPoolView) => {
    const depId = pool.matched_deployment_ids[0]
    if (!depId) return
    const evm = CHAIN_SLUG_TO_EVM_ID[pool.chain_id]
    const quote = evm
      ? PAY_TOKENS_BY_CHAIN[evm].find(
          (t) =>
            t.address.toLowerCase() === pool.quote_token_address.toLowerCase() ||
            t.address.toLowerCase() === pool.base_token_address.toLowerCase(),
        )
      : undefined
    setChosenId(depId)
    // Pin the pool only when its quote token is one the swap can pay with.
    setPinned(quote ? { poolId: pool.pair_address, quoteAddress: quote.address } : { poolId: null })
    document.getElementById('swap-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const tabs: Array<{ id: DetailTab; label: string; n?: number }> = [
    { id: 'pools', label: 'Pools', n: pools.length },
    { id: 'dividends', label: 'Dividends' },
    { id: 'rules', label: 'Issuer rules', n: facts.issuers.length },
    { id: 'contracts', label: 'Contracts', n: deployments.length },
    { id: 'history', label: 'History' },
  ]

  const lastSync = deployments.map((d) => d.dex_synced_at).filter(Boolean).sort().pop() ?? null

  return (
    <div className="pb-10">
      <nav aria-label="Breadcrumb" className="mb-4 text-[13px] text-muted">
        <ol className="m-0 flex list-none gap-1.5 p-0">
          <li>
            <Link to="/" className="text-dim no-underline hover:text-ink">
              Explorer
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page">{ticker}</li>
        </ol>
      </nav>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-6">
        {/* Header */}
        <header className="flex flex-wrap items-center gap-3.5 lg:col-start-1">
          <StockAvatar ticker={ticker} logoUrl={underlying.logo_url} size="lg" />
          <div className="min-w-0 flex-1">
            <h1 className="m-0 flex flex-wrap items-baseline gap-x-2.5 text-[26px] font-semibold leading-tight tracking-[-0.02em]">
              <span>{ticker}</span>{' '}
              <span className="font-medium text-dim">{facts.name}</span>
            </h1>
            <p className="m-0 mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted">
              <span>{underlying.instrument_type || 'Stock'}</span>
              {underlying.isin && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{underlying.isin}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>
                {facts.tokens} token{facts.tokens === 1 ? '' : 's'} from {facts.issuers.length} issuer
                {facts.issuers.length === 1 ? '' : 's'} on {facts.chains.length} chain{facts.chains.length === 1 ? '' : 's'}
              </span>
            </p>
          </div>
          <button
            type="button"
            aria-pressed={watched}
            onClick={() => toggleFavorite(ticker)}
            className="flex h-[34px] items-center gap-1.5 rounded-lg border border-strong bg-surface px-3 text-[13px] text-ink hover:border-focus"
          >
            <StarIcon filled={watched} size={14} />
            {watched ? 'Watching' : 'Watch'}
          </button>
        </header>

        {/* Price */}
        <section aria-labelledby="price-h" className="rounded-xl border border-line bg-surface px-4 py-5 sm:px-6 lg:col-start-1">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 id="price-h" className="m-0 text-xs font-medium text-muted">
                Reference price · deepest venue
              </h2>
              <div className="num mt-0.5 text-[34px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[40px]">
                {formatPrice(summary.ref)}
              </div>
              {summary.min != null && summary.max != null && summary.liquid.length > 1 && (
                <p className="num m-0 mt-1 flex flex-wrap gap-1.5 text-[13px] text-dim">
                  <span>
                    Venues range {formatPrice(summary.min)} – {formatPrice(summary.max)}
                  </span>
                  {summary.spreadBps != null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-ink">{Math.round(summary.spreadBps)} bps spread</span>
                    </>
                  )}
                  {summary.outliers.length > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        className="text-warn-soft"
                        title={summary.outliers.map((v) => `${issuerName(v.issuer, v.issuerName)} on ${chain(v.chain).name} at ${formatPrice(v.price)}`).join(', ')}
                      >
                        {summary.outliers.length} price outlier{summary.outliers.length === 1 ? '' : 's'} left out
                      </span>
                    </>
                  )}
                </p>
              )}
            </div>
            <Segmented
              label="Chart range"
              size="sm"
              value={range}
              onChange={setRange}
              options={PRICE_RANGES.map((r) => ({ value: r, label: r }))}
            />
          </div>

          <PriceChart points={chartPoints} range={range} ticker={ticker} loading={history.isPending} />

          <dl className="m-0 mt-[18px] flex flex-wrap items-center gap-x-8 gap-y-4 border-t border-row pt-4">
            <Kpi
              size="sm"
              label="Total liquidity"
              value={formatUsd(facts.tvl)}
              tip={
                <InfoTip label="About total liquidity" title="Total liquidity">
                  <span>Pool liquidity in USD from DEX Screener, summed over every {ticker} pool on every chain.</span>
                </InfoTip>
              }
            />
            <Kpi
              size="sm"
              label="24h volume"
              value={formatUsd(facts.vol)}
              tip={
                <InfoTip label="About 24h volume" title="24h volume">
                  <span>
                    DEX Screener’s rolling 24-hour USD volume, added up over every pool holding a {ticker} token, on every chain. A
                    stock-for-stock pool counts for both stocks.
                  </span>
                </InfoTip>
              }
            />
            <Kpi size="sm" label="Live venues" value={`${facts.liveVenues} of ${facts.tokens}`} />
            <Kpi size="sm" label="Pools" value={facts.pools} />
            <div className="flex items-center gap-2 text-xs text-dim">
              <span aria-hidden="true" className="h-2.5 w-3.5 border border-[#262D39] bg-row" />
              US market closed. DEX prices can drift from the underlying.
            </div>
          </dl>
        </section>

        {/* Where to trade */}
        <div className="min-w-0 lg:col-start-1">
          <WhereToTrade
            ticker={ticker}
            ranked={ranked}
            summary={summary}
            side={side}
            onSideChange={setSide}
            usd={usd}
            onUsdChange={setUsd}
            selectedId={selected?.id ?? null}
            onSelect={pick}
          />
        </div>

        {/* Swap */}
        <div id="swap-panel" className="scroll-mt-20 lg:sticky lg:top-[76px] lg:col-start-2 lg:row-span-5 lg:row-start-1 lg:self-start">
          <TradePanel
            ticker={ticker}
            stockName={facts.name}
            detail={detail}
            ranked={ranked}
            selected={selected}
            side={side}
            usd={usd}
            refPrice={summary.ref}
            onSideChange={setSide}
            onUsdChange={setUsd}
            onSelect={pick}
            pinned={pinned}
            onClearPinned={() => setPinned(null)}
          />
        </div>

        {/* Details */}
        <section aria-label="Details" className="min-w-0 overflow-hidden rounded-xl border border-line bg-surface lg:col-start-1">
          <div role="tablist" aria-label="Details" className="no-scrollbar flex gap-6 overflow-x-auto border-b border-row px-4 sm:px-6">
            {tabs.map((t) => {
              const on = tab === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  id={`tab-${t.id}`}
                  aria-selected={on}
                  aria-controls={`panel-${t.id}`}
                  onClick={() => setTab(t.id)}
                  className={`flex h-[46px] shrink-0 items-center gap-1.5 border-0 border-b-2 bg-transparent p-0 text-[13px] font-medium ${
                    on ? 'border-ink text-ink' : 'border-transparent text-dim hover:text-ink'
                  }`}
                >
                  {t.label}
                  {t.n != null && <span className="num text-muted">{t.n}</span>}
                </button>
              )
            })}
          </div>
          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="px-4 py-4 sm:px-6">
            {tab === 'pools' && <AllPairsTable pools={pools} orderSizeUsd={usd} onSwapPool={swapFromPool} />}
            {tab === 'dividends' && (
              <DividendSimulator ticker={ticker} deployments={deployments} issuers={issuers} referencePrice={summary.ref} />
            )}
            {tab === 'rules' && <IssuerRules issuers={issuers} deployments={deployments} />}
            {tab === 'contracts' && <TokenContracts deployments={deployments} />}
            {tab === 'history' &&
              (history.data ? (
                <TrendChart snapshots={history.data} />
              ) : (
                <p className="m-0 text-[13px] text-dim">{history.isError ? 'History is unavailable right now.' : 'Loading history…'}</p>
              ))}
          </div>
        </section>

        {/* Facts for readers and answer engines */}
        <section aria-labelledby="facts-h" className="min-w-0 rounded-xl border border-line bg-surface px-4 py-5 sm:px-6 lg:col-start-1">
          <h2 id="facts-h" className="m-0 text-base font-semibold">
            Tokenized {ticker}: quick facts
          </h2>
          <dl className="m-0 mt-4 grid gap-4 md:grid-cols-2">
            {facts.faq.map((item) => (
              <div key={item.q}>
                <dt className="text-[13px] font-semibold text-ink">{item.q}</dt>
                <dd className="m-0 mt-1 text-[13px] leading-relaxed text-dim">{item.a}</dd>
              </div>
            ))}
          </dl>
          <p className="m-0 mt-4 text-xs text-muted">
            {lastSync && <span suppressHydrationWarning>Pool data updated {formatRelativeTime(lastSync)}. </span>}
            <Link to="/methodology" className="text-dim hover:text-ink">
              How we measure liquidity and rank venues
            </Link>
          </p>
        </section>
      </div>
    </div>
  )
}
