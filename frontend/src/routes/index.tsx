import { useMemo, useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { fetchStocks } from '~/lib/api'
import { chain } from '~/lib/chains'
import { issuerName } from '~/lib/issuers'
import { formatNumber, formatUsd, plural } from '~/lib/format'
import { buildSeoHead, faqJsonLd, absoluteUrl, seoUsd } from '~/lib/seo'
import { useFavorites } from '~/lib/favorites'
import {
  activeChains,
  issuerTotals,
  LIQUID_VENUE_USD,
  looksLikeTokenAddress,
  marketQuery,
  type MarketIndex,
  type MarketVenue,
} from '~/lib/market'
import { buildRow, StockTable, type SortKey } from '~/components/explorer/StockTable'
import {
  ArrowUpRightIcon,
  ChainDot,
  CompareIcon,
  InfoIcon,
  InfoTip,
  listJoin,
  Meter,
  PageHeader,
  pct,
  SearchIcon,
  Segmented,
  SegmentStrip,
  Switch,
} from '~/components/ui/primitives'

interface ExplorerSearch {
  chain?: string
  issuer?: string
  sort?: SortKey
  q?: string
  tab?: 'watch'
}

const PAGE = 25

function splitList(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const parts = v
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[a-z0-9-]+$/.test(s))
  return parts.length ? [...new Set(parts)].join(',') : undefined
}

export const Route = createFileRoute('/')({
  validateSearch: (s: Record<string, unknown>): ExplorerSearch => ({
    chain: splitList(s.chain),
    issuer: splitList(s.issuer),
    sort: s.sort === 'vol' || s.sort === 'spread' ? s.sort : undefined,
    q: typeof s.q === 'string' && s.q.trim() ? s.q.trim().slice(0, 64) : undefined,
    tab: s.tab === 'watch' ? 'watch' : undefined,
  }),
  // The index travels to the client once, in the dehydrated query cache (see router.tsx).
  loader: async ({ context }) => {
    await context.queryClient.ensureQueryData(marketQuery)
  },
  head: ({ match }) => {
    const index = match.context.queryClient.getQueryData(marketQuery.queryKey)
    const d = index ? explorerFacts(index) : null
    return buildSeoHead({
      title: 'Tokenized stocks: liquidity and prices on every chain',
      description: d
        ? `${formatNumber(d.totalStocks, 0)} tokenized stocks from ${d.issuerCount} issuers on ${d.chainCount} chains. ${seoUsd(d.tvl)} in DEX liquidity and ${seoUsd(d.vol)} traded in 24 hours. Deepest chain: ${d.topChain.name} (${pct(d.topChain.tvl, d.tvl)} of TVL). Compare venues and trade at the deepest one.`
        : 'Live liquidity, 24h volume and prices for tokenized stocks from every issuer on every chain.',
      path: '/',
      jsonLd: d
        ? [
            {
              '@context': 'https://schema.org',
              '@type': 'Dataset',
              name: 'Tokenized stock liquidity by issuer and chain',
              description:
                'Pool liquidity (TVL), rolling 24-hour volume, prices and pool counts for tokenized stocks, counted per issuer and chain. Refreshed continuously from DEX Screener and on-chain reads.',
              url: absoluteUrl('/'),
              creator: { '@type': 'Organization', name: 'StockChain' },
              isAccessibleForFree: true,
              dateModified: index!.generatedAt,
              variableMeasured: ['TVL (USD)', '24h volume (USD)', 'Pool count', 'Venue price (USD)', 'Venue spread (bps)'],
              spatialCoverage: d.chains.map((c) => c.name).join(', '),
            },
            {
              '@context': 'https://schema.org',
              '@type': 'ItemList',
              name: 'Tokenized stocks by liquidity',
              itemListElement: index!.stocks.slice(0, 25).map((s, i) => ({
                '@type': 'ListItem',
                position: i + 1,
                url: absoluteUrl(`/stocks/${s.ticker}`),
                name: `${s.ticker} · ${s.name}`,
              })),
            },
            faqJsonLd(d.faq),
          ]
        : undefined,
    })
  },
  component: ExplorerPage,
})

/** Plain facts reused by the meta description, the FAQ block and JSON-LD. */
function explorerFacts(index: MarketIndex) {
  const chains = activeChains(index)
  const tvl = chains.reduce((a, c) => a + c.tvl, 0)
  const vol = chains.reduce((a, c) => a + c.vol, 0)
  const pools = chains.reduce((a, c) => a + c.pools, 0)
  const topChain = [...chains].sort((a, b) => b.tvl - a.tvl)[0]
  const topVolChain = [...chains].sort((a, b) => b.vol - a.vol)[0]
  const totals = issuerTotals(index.stocks)
  const issuers = index.issuers.filter((i) => i.status === 'active' && i.deployments > 0)
  const topIssuer = [...issuers].sort((a, b) => (totals[b.id]?.tvl ?? 0) - (totals[a.id]?.tvl ?? 0))[0]
  const topStock = index.stocks[0]
  const faq = [
    {
      q: 'Which chain has the most tokenized stock liquidity?',
      a: `${topChain.name}, with ${seoUsd(topChain.tvl)} of the ${seoUsd(tvl)} in tokenized-stock DEX pools (${pct(topChain.tvl, tvl)}). ${topVolChain.name} has the most 24-hour volume: ${seoUsd(topVolChain.vol)}.`,
    },
    {
      q: 'Which tokenized stock is the most liquid?',
      a: topStock
        ? `${topStock.ticker} (${topStock.name}) has ${seoUsd(topStock.tvl)} of pool liquidity across ${topStock.venues.filter((v) => v.pools > 0).length} issuer and chain venues. Its deepest venue is ${issuerName(topStock.venues[0].issuer)} on ${chain(topStock.venues[0].chain).name}, with ${seoUsd(topStock.venues[0].tvl)}.`
        : 'No stock has pools yet.',
    },
    {
      q: 'Who issues tokenized stocks?',
      a: `${listJoin(issuers.map((i) => issuerName(i.id)))}. Each issuer’s token is a separate asset with its own pools, so liquidity is counted per issuer and chain. ${topIssuer ? `${issuerName(topIssuer.id)} has the most liquidity today.` : ''}`,
    },
    {
      q: 'Where do these numbers come from?',
      a: 'TVL is pool liquidity in USD as reported by DEX Screener for every pool that holds a stock token. 24h volume is DEX Screener’s rolling 24-hour USD volume for those pools. Prices come from each token’s deepest pool.',
    },
  ]
  return {
    chains,
    tvl,
    vol,
    pools,
    topChain,
    totalStocks: index.totalStocks,
    issuerCount: issuers.length,
    chainCount: chains.length,
    faq,
  }
}

function ExplorerPage() {
  const { data } = useSuspenseQuery(marketQuery)
  const search = Route.useSearch()
  const navigate = useNavigate({ from: '/' })
  const { favorites, count: favCount, isFavorite, toggleFavorite } = useFavorites()
  const [hideSmall, setHideSmall] = useState(true)
  const [shown, setShown] = useState(PAGE)
  const [q, setQ] = useState(search.q ?? '')

  const facts = useMemo(() => explorerFacts(data), [data])
  const chainIds = facts.chains.map((c) => c.id)
  const totals = useMemo(() => issuerTotals(data.stocks), [data.stocks])

  const selC = (search.chain?.split(',') ?? []).filter((c) => chainIds.includes(c))
  const issuerIds = useMemo(() => {
    const withVenues = new Set(data.stocks.flatMap((s) => s.venues.map((v) => v.issuer)))
    return data.issuers
      .filter((i) => i.status === 'active' && (withVenues.has(i.id) || i.deployments > 0))
      .map((i) => i.id)
  }, [data])
  const selI = (search.issuer?.split(',') ?? []).filter((i) => issuerIds.includes(i))
  const sort: SortKey = search.sort ?? 'tvl'
  const tab = search.tab ?? 'all'
  const filtered = selC.length > 0 || selI.length > 0

  const setSearch = (patch: Partial<ExplorerSearch>) => {
    setShown(PAGE)
    void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true, resetScroll: false })
  }
  const toggleIn = (list: string[], id: string) => {
    const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
    return next.length ? next.join(',') : undefined
  }

  const okC = (c: string) => selC.length === 0 || selC.includes(c)
  const okI = (i: string) => selI.length === 0 || selI.includes(i)
  const sizeOk = (v: MarketVenue) => !hideSmall || v.tvl >= LIQUID_VENUE_USD

  const needle = (search.q ?? '').trim().toLowerCase()
  const isAddressNeedle = looksLikeTokenAddress(needle)
  const { data: addressMatches } = useQuery({
    queryKey: ['explorer-addr-search', needle],
    queryFn: () => fetchStocks({ q: needle, limit: 20 }),
    enabled: isAddressNeedle,
    staleTime: 60_000,
  })
  const addressTickers = useMemo(
    () => (addressMatches ? new Set(addressMatches.items.map((i) => i.ticker)) : null),
    [addressMatches],
  )

  const base = useMemo(() => {
    const fav = new Set(favorites)
    return data.stocks.filter((s) => {
      if (tab === 'watch' && !fav.has(s.ticker)) return false
      if (!needle) return true
      if (addressTickers?.has(s.ticker)) return true
      return (
        s.ticker.toLowerCase().includes(needle) ||
        s.name.toLowerCase().includes(needle) ||
        s.venues.some((v) => v.symbol.toLowerCase().includes(needle))
      )
    })
  }, [data.stocks, favorites, tab, needle, addressTickers])

  const countWith = (fc: (c: string) => boolean, fi: (i: string) => boolean) =>
    base.filter((s) => s.venues.some((v) => sizeOk(v) && fc(v.chain) && fi(v.issuer))).length

  const rows = useMemo(() => {
    let out = base.map((s) => buildRow(s, (v) => sizeOk(v) && okC(v.chain) && okI(v.issuer)))
    if (filtered) out = out.filter((r) => r.match.length > 0)
    const key = (r: (typeof out)[number]) =>
      sort === 'vol' ? r.stock.vol : sort === 'spread' ? (r.spread.outlier || r.spread.bps === null ? -1 : r.spread.bps) : filtered ? r.tvlInFilter : r.stock.tvl
    return out.sort((a, b) => key(b) - key(a))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, hideSmall, search.chain, search.issuer, sort])

  const cNames = selC.map((c) => chain(c).short)
  const iNames = selI.map((i) => issuerName(i))
  const n = rows.length
  const noun = n === 1 ? 'stock has' : 'stocks have'
  let summary = 'All venues on all chains. Pick chains and issuers to narrow down where to trade.'
  if (selC.length && selI.length) summary = `${n} ${noun} a token from ${listJoin(iNames, 'or')} on ${listJoin(cNames, 'or')}.`
  else if (selC.length) summary = `${n} ${noun} a venue on ${listJoin(cNames, 'or')}.`
  else if (selI.length) summary = `${n} ${noun} a token from ${listJoin(iNames, 'or')}.`

  const empty =
    rows.length > 0
      ? null
      : selI.length === 1 && selI[0] === 'dinari'
        ? 'Dinari tokens have no DEX pools. You mint and redeem them through Dinari, after KYC.'
        : tab === 'watch'
          ? 'No watched stocks match. Star a stock to add it to your watchlist.'
          : needle
            ? `No stock with pools matches “${search.q}”. Try the search in the header for the full catalogue.`
            : 'No stock has a venue for this mix of chains and issuers.'

  const maxChainTvl = Math.max(...facts.chains.map((c) => c.tvl))
  const maxChainVol = Math.max(...facts.chains.map((c) => c.vol))
  const issuerCards = issuerIds
    .map((id) => ({ id, meta: data.issuers.find((i) => i.id === id)!, t: totals[id] }))
    .sort((a, b) => (b.t?.tvl ?? 0) - (a.t?.tvl ?? 0))
  const maxIssuerTvl = Math.max(0, ...issuerCards.map((c) => c.t?.tvl ?? 0))

  return (
    <div className="flex flex-col gap-[18px]">
      <PageHeader
        title="Tokenized stocks"
        intro={`${formatNumber(facts.totalStocks, 0)} stocks from ${facts.issuerCount} issuers on ${facts.chainCount} chains. Liquidity is counted per issuer and chain, never blended.`}
      >
        <dl className="m-0 flex flex-wrap gap-8">
          <HeaderStat label="Total TVL" value={formatUsd(facts.tvl)} />
          <HeaderStat label="24h volume" value={formatUsd(facts.vol)} />
          <HeaderStat label="Pools" value={formatNumber(facts.pools, 0)} />
        </dl>
      </PageHeader>

      {/* By chain */}
      <section aria-labelledby="by-chain">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-3">
          <h2 id="by-chain" className="m-0 text-[13px] font-semibold text-dim">
            By chain
          </h2>
          <div className="flex flex-wrap items-center gap-[18px] text-xs">
            <InfoTip
              label="Where these numbers come from"
              title="TVL and 24h volume"
              align="right"
              width={380}
              trigger={
                <span className="flex items-center gap-1.5 py-1 text-xs text-dim hover:text-ink">
                  <InfoIcon size={14} />
                  Where these numbers come from
                </span>
              }
            >
              <span>
                <span className="font-medium text-ink">TVL</span> is pool liquidity in USD, as reported by DEX Screener for
                every pool we track.
              </span>
              <span>
                <span className="font-medium text-ink">24h volume</span> is DEX Screener’s rolling 24-hour USD volume for
                those pools. On chain cards each pool counts once.
              </span>
            </InfoTip>
            <Link to="/compare" className="flex items-center gap-1.5 font-medium text-ink hover:text-white">
              <CompareIcon />
              Compare chains
            </Link>
            <Link to="/chains" className="font-medium text-ink hover:text-white">
              All chains →
            </Link>
          </div>
        </div>
        <div className="no-scrollbar -mx-4 flex gap-2.5 overflow-x-auto px-4 sm:mx-0 sm:grid sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] sm:gap-3 sm:overflow-visible sm:px-0">
          {facts.chains.map((c) => {
            const m = chain(c.id)
            return (
              <Link
                key={c.id}
                to="/chains/$slug"
                params={{ slug: c.id }}
                aria-label={`${m.name}: open the chain page`}
                className="block w-[168px] shrink-0 rounded-xl border border-line bg-surface px-3.5 py-3 hover:border-strong sm:w-auto"
              >
                <span className="flex items-center gap-2 text-[13px] font-medium">
                  <ChainDot id={c.id} size={9} />
                  {m.short}
                  <ArrowUpRightIcon className="ml-auto text-muted" />
                </span>
                <span className="mt-1 flex items-baseline gap-1.5">
                  <span className="num text-xl font-semibold tracking-[-0.01em]">{formatUsd(c.tvl)}</span>
                  <span className="num text-xs text-muted">{pct(c.tvl, facts.tvl)}</span>
                </span>
                <span className="mt-2 flex items-center gap-2 text-[11px] text-muted">
                  <span className="w-6">TVL</span>
                  <Meter value={c.tvl} max={maxChainTvl} color={m.color} className="flex-1" />
                </span>
                <span className="mt-[5px] flex items-center gap-2 text-[11px] text-muted">
                  <span className="w-6">Vol</span>
                  <Meter value={c.vol} max={maxChainVol} color={m.color} opacity={0.45} className="flex-1" />
                </span>
                <span className="num mt-2 flex justify-between gap-2 text-xs text-dim">
                  <span>{formatUsd(c.vol)} 24h vol</span>
                  <span className="text-muted">{formatNumber(c.pools, 0)} pools</span>
                </span>
              </Link>
            )
          })}
        </div>
      </section>

      {/* By issuer */}
      <section aria-labelledby="by-issuer">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-3">
          <h2 id="by-issuer" className="m-0 text-[13px] font-semibold text-dim">
            By issuer <span className="font-normal text-muted">· TVL bars split by chain</span>
          </h2>
          <Link to="/issuers" className="text-xs font-medium text-ink hover:text-white">
            All issuers →
          </Link>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))]">
          {issuerCards.map(({ id, meta, t }) => {
            const hasPools = (t?.tvl ?? 0) > 0
            const chainsHere = hasPools
              ? Object.entries(t!.byChain)
                  .filter(([, v]) => v.tvl > 0)
                  .sort((a, b) => b[1].tvl - a[1].tvl)
                  .map(([c]) => c)
              : meta.chains
            return (
              <Link
                key={id}
                to="/issuers/$id"
                params={{ id }}
                className="block rounded-[10px] border border-line bg-surface px-3 py-2.5 hover:border-strong"
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-[13px] font-semibold">{issuerName(id, meta.name)}</span>
                  <span className="num text-sm font-semibold">{hasPools ? formatUsd(t!.tvl) : '—'}</span>
                </span>
                <span className="mt-2 block">
                  <SegmentStrip
                    scale={maxIssuerTvl}
                    segments={chainsHere.map((c) => ({ id: c, value: t?.byChain[c]?.tvl ?? 0 }))}
                  />
                </span>
                <span className="num mt-2 flex items-center justify-between gap-1.5 text-xs text-muted">
                  <span>
                    {hasPools
                      ? plural(t!.liveStocks, 'stock')
                      : `${formatNumber(meta.deployments, 0)} tokens · no pools${id === 'dinari' ? ', KYC' : ''}`}
                  </span>
                  <span className="flex items-center gap-[3px]">
                    {chainsHere.map((c) => (
                      <span key={c} title={chain(c).short}>
                        <ChainDot id={c} />
                      </span>
                    ))}
                  </span>
                </span>
              </Link>
            )
          })}
        </div>
      </section>

      {/* Stocks */}
      <section aria-labelledby="stocks-heading" className="relative mt-1.5 rounded-xl border border-line bg-surface">
        <h2 id="stocks-heading" className="sr-only">
          Stocks
        </h2>
        <div className="flex flex-col gap-3 border-b border-row px-4 py-4 sm:px-5">
          <div className="flex flex-wrap items-center gap-2.5">
            <Segmented
              label="Show"
              value={tab}
              onChange={(v) => setSearch({ tab: v === 'watch' ? 'watch' : undefined })}
              options={[
                { value: 'all', label: 'All stocks' },
                { value: 'watch', label: `Watchlist · ${favCount}` },
              ]}
            />
            <label className="flex h-9 min-w-0 flex-[1_1_220px] items-center gap-2 rounded-lg border border-edge bg-canvas px-2.5 text-muted focus-within:border-strong">
              <SearchIcon size={14} />
              <span className="sr-only">Filter stocks</span>
              <input
                type="text"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value)
                  setSearch({ q: e.target.value.trim() || undefined })
                }}
                placeholder="Filter by ticker, name or token"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-muted"
              />
            </label>
            <Switch on={hideSmall} onChange={(v) => { setHideSmall(v); setShown(PAGE) }}>
              Hide venues under $50k
            </Switch>
            <Segmented
              label="Sort"
              prefix="Sort"
              size="sm"
              value={sort}
              onChange={(v) => setSearch({ sort: v === 'tvl' ? undefined : v })}
              options={[
                { value: 'tvl', label: 'TVL' },
                { value: 'vol', label: '24h volume' },
                { value: 'spread', label: 'Spread' },
              ]}
            />
          </div>

          <div className="grid grid-cols-[56px_minmax(0,1fr)] items-center gap-y-2.5 sm:grid-cols-[64px_minmax(0,1fr)]">
            <span className="text-xs font-medium text-muted">Chain</span>
            <div className="flex flex-wrap gap-1.5">
              {chainIds.map((c) => {
                const on = selC.includes(c)
                const m = chain(c)
                const count = countWith((x) => x === c, okI)
                return (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setSearch({ chain: toggleIn(selC, c) })}
                    className="inline-flex h-[30px] items-center gap-[7px] rounded-full border px-[11px] text-[13px] font-medium"
                    style={{
                      background: on ? m.tint : 'transparent',
                      borderColor: on ? m.tintLine : '#232A35',
                      color: on ? m.light : '#C9D1DB',
                      opacity: count === 0 && !on ? 0.45 : 1,
                    }}
                  >
                    <ChainDot id={c} />
                    {m.short}
                    <span className="num text-xs" style={{ color: on ? m.light : '#7D8796' }}>
                      {count}
                    </span>
                  </button>
                )
              })}
            </div>
            <span className="text-xs font-medium text-muted">Issuer</span>
            <div className="flex flex-wrap gap-1.5">
              {issuerIds.map((i) => {
                const on = selI.includes(i)
                const count = countWith(okC, (x) => x === i)
                return (
                  <button
                    key={i}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setSearch({ issuer: toggleIn(selI, i) })}
                    className={`inline-flex h-[30px] items-center gap-[7px] rounded-full border px-[11px] text-[13px] font-medium ${
                      on ? 'border-[#6B7585] bg-chip text-white' : 'border-edge bg-transparent text-mono'
                    }`}
                    style={{ opacity: count === 0 && !on ? 0.45 : 1 }}
                  >
                    {issuerName(i)}
                    <span className={`num text-xs ${on ? 'text-mono' : 'text-muted'}`}>{count}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-dim">
            <span aria-live="polite">{summary}</span>
            {filtered && (
              <button
                type="button"
                onClick={() => setSearch({ chain: undefined, issuer: undefined })}
                className="border-0 bg-transparent p-0 text-[13px] font-medium text-ink"
              >
                Clear filters
              </button>
            )}
          </div>
        </div>

        <StockTable
          rows={rows.slice(0, shown)}
          chainIds={chainIds}
          selectedChains={selC}
          filtered={filtered}
          sort={sort}
          onSort={(k) => setSearch({ sort: k === 'tvl' ? undefined : k })}
          isStarred={isFavorite}
          onToggleStar={toggleFavorite}
          empty={empty}
        />
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted">
        <span className="num">
          Showing {Math.min(shown, rows.length)} of {formatNumber(rows.length, 0)}{' '}
          {filtered || tab === 'watch' || needle ? 'matching stocks' : 'stocks with pools'}
        </span>
        {shown < rows.length && (
          <button
            type="button"
            onClick={() => setShown((s) => s + PAGE)}
            className="h-9 rounded-lg border border-strong bg-surface px-4 text-[13px] font-medium text-ink hover:border-focus"
          >
            Load {Math.min(PAGE, rows.length - shown)} more
          </button>
        )}
      </div>

      <section aria-labelledby="faq" className="mt-4 border-t border-row pt-6">
        <h2 id="faq" className="m-0 text-base font-semibold">
          Tokenized stocks in numbers
        </h2>
        <dl className="mt-3 grid gap-x-10 gap-y-4 md:grid-cols-2">
          {facts.faq.map((f) => (
            <div key={f.q}>
              <dt className="text-sm font-medium text-ink">{f.q}</dt>
              <dd className="m-0 mt-1 text-[13px] leading-relaxed text-dim">{f.a}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-xs text-muted">
          Updated {new Date(data.generatedAt).toUTCString().replace(' GMT', ' UTC')}. Method:{' '}
          <Link to="/methodology" className="text-dim underline-offset-2 hover:text-ink hover:underline">
            how StockChain counts liquidity
          </Link>
          .
        </p>
      </section>
    </div>
  )
}

function HeaderStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="num m-0 mt-0.5 text-xl font-semibold tracking-[-0.01em]">{value}</dd>
    </div>
  )
}
