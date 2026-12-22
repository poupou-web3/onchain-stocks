import { useEffect, useMemo, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { fetchStocks } from '~/lib/api'
import { chain } from '~/lib/chains'
import { formatPrice, formatUsd } from '~/lib/format'
import { buildSeoHead } from '~/lib/seo'
import { looksLikeTokenAddress, tradePickerQuery, type TradePickerStock } from '~/lib/market'
import { stockDetailQuery } from '~/lib/stockQuery'
import { rankVenues } from '~/lib/estimate'
import { buildTradeVenues, priceSummary, venueQuoteInput } from '~/lib/venues'
import { StockAvatar } from '~/components/chips/Badges'
import { ArrowUpRightIcon, ChainDot, SearchIcon } from '~/components/ui/primitives'
import { VenueCardList } from '~/components/trade/VenueList'
import { TradePanel } from '~/components/trade/TradePanel'
import { UniswapContracts } from '~/components/trade/UniswapContracts'

interface TradeSearch {
  ticker?: string
  chain?: string
  deploymentId?: number
  poolId?: string
  quote?: string
}

const LIST_STEP = 40

function str(v: unknown, max = 128): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined
}

export const Route = createFileRoute('/trade')({
  validateSearch: (s: Record<string, unknown>): TradeSearch => {
    const dep = Number(s.deploymentId)
    const ticker = str(s.ticker, 24)
    const chainId = str(s.chain, 24)?.toLowerCase()
    return {
      ticker: ticker && /^[A-Za-z0-9.\-]+$/.test(ticker) ? ticker.toUpperCase() : undefined,
      chain: chainId && /^[a-z0-9-]+$/.test(chainId) ? chainId : undefined,
      deploymentId: Number.isInteger(dep) && dep > 0 ? dep : undefined,
      poolId: str(s.poolId),
      quote: str(s.quote, 64),
    }
  },
  loaderDeps: ({ search }) => ({ ticker: search.ticker }),
  loader: async ({ context, deps }) => {
    const picker = await context.queryClient.ensureQueryData(tradePickerQuery)
    const ticker = deps.ticker ?? picker.stocks[0]?.ticker
    if (ticker) {
      await context.queryClient.ensureQueryData(stockDetailQuery(ticker)).catch(() => undefined)
    }
    return { ticker: ticker ?? null }
  },
  head: () =>
    buildSeoHead({
      title: 'Trade tokenized stocks: best DEX venues',
      description:
        'Pick a stock, see every venue ranked by what you would receive after fees and price impact, then swap. EVM trades sign in your wallet through the official Uniswap contracts; Solana trades open in Jupiter.',
      path: '/trade',
      breadcrumbs: [{ name: 'Trade', path: '/trade' }],
    }),
  component: TradePage,
})

function matches(s: TradePickerStock, q: string, addressTickers?: Set<string>): boolean {
  if (!q) return true
  if (addressTickers?.has(s.ticker)) return true
  const needle = q.toLowerCase()
  return (
    s.ticker.toLowerCase().includes(needle) ||
    s.name.toLowerCase().includes(needle) ||
    s.symbols.some((sym) => sym.toLowerCase().includes(needle))
  )
}

function TradePage() {
  const search = Route.useSearch()
  const { ticker } = Route.useLoaderData()
  const { data: picker } = useQuery(tradePickerQuery)
  const detailQuery = useQuery({ ...stockDetailQuery(ticker ?? ''), enabled: Boolean(ticker) })
  const detail = detailQuery.data

  const chainFilter = search.chain ?? 'all'
  const [q, setQ] = useState('')
  const [limit, setLimit] = useState(LIST_STEP)
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [usd, setUsd] = useState(10_000)
  const [chosenId, setChosenId] = useState<number | null>(search.deploymentId ?? null)
  const [pinned, setPinned] = useState<{ poolId?: string | null; quoteAddress?: string | null } | null>(
    search.poolId || search.quote ? { poolId: search.poolId ?? null, quoteAddress: search.quote ?? null } : null,
  )

  const trimmedQ = q.trim()
  const isAddressSearch = looksLikeTokenAddress(trimmedQ)
  const { data: addressHits } = useQuery({
    queryKey: ['trade-addr-search', trimmedQ],
    queryFn: () => fetchStocks({ q: trimmedQ, limit: 15 }),
    enabled: isAddressSearch,
    staleTime: 2 * 60_000,
  })
  const addressTickers = useMemo(
    () => (addressHits ? new Set(addressHits.items.map((i) => i.ticker)) : undefined),
    [addressHits],
  )

  // A new stock, chain filter, or deep link resets the venue choice.
  useEffect(() => {
    setChosenId(search.deploymentId ?? null)
    setPinned(search.poolId || search.quote ? { poolId: search.poolId ?? null, quoteAddress: search.quote ?? null } : null)
  }, [ticker, search.chain, search.deploymentId, search.poolId, search.quote])

  const chains = picker?.chains ?? []
  const stocks = picker?.stocks ?? []
  const chipCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const s of stocks) for (const c of s.chains) counts[c] = (counts[c] ?? 0) + 1
    return counts
  }, [stocks])

  const list = useMemo(
    () =>
      stocks.filter(
        (s) => (chainFilter === 'all' || s.chains.includes(chainFilter)) && matches(s, trimmedQ, addressTickers),
      ),
    [stocks, chainFilter, trimmedQ, addressTickers],
  )

  const venues = useMemo(() => (detail ? buildTradeVenues(detail) : []), [detail])
  const summary = useMemo(() => priceSummary(venues), [venues])
  const scoped = useMemo(
    () => venues.filter((v) => v.pools > 0 && (chainFilter === 'all' || v.chain === chainFilter)),
    [venues, chainFilter],
  )
  const ranked = useMemo(
    () => rankVenues(scoped, venueQuoteInput, side, usd, summary.ref ?? 0),
    [scoped, side, usd, summary.ref],
  )
  const selectable = chainFilter === 'all' ? venues : scoped
  const selected =
    selectable.find((v) => v.id === chosenId) ?? (ranked[0] && ranked[0].est.out > 0 ? ranked[0].item : scoped[0]) ?? null
  const maxTvl = Math.max(1, ...scoped.map((v) => v.tvl))
  const noPool = venues.filter((v) => v.pools === 0 && (chainFilter === 'all' || v.chain === chainFilter)).length

  const chipCls = (on: boolean) =>
    `flex h-[34px] shrink-0 items-center gap-[7px] rounded-full border px-3 text-[13px] font-medium no-underline transition-colors ${
      on ? '' : 'border-edge bg-transparent text-ink hover:border-focus'
    }`

  return (
    <div className="pb-10">
      <h1 className="m-0 text-[26px] font-semibold tracking-[-0.02em] sm:text-[28px]">Trade</h1>
      <p className="m-0 mb-5 mt-1.5 max-w-[760px] text-dim">
        Swap tokenized stocks on every chain. Non-custodial: your wallet signs every trade. Venues are ranked by what you receive after fees and
        price impact.{' '}
        <Link to="/guides/how-to-trade-stocks-on-chain" className="whitespace-nowrap text-ink underline-offset-2 hover:underline">
          New? Read the quick guide →
        </Link>
      </p>

      <nav aria-label="Filter by chain" className="no-scrollbar -mx-4 mb-[18px] flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
        <Link
          to="/trade"
          search={(prev) => ({ ...prev, chain: undefined, deploymentId: undefined, poolId: undefined, quote: undefined })}
          aria-current={chainFilter === 'all' ? 'true' : undefined}
          className={chipCls(chainFilter === 'all')}
          style={chainFilter === 'all' ? { background: '#1E242E', borderColor: '#4A5466', color: '#E8ECF1' } : undefined}
          resetScroll={false}
        >
          All chains <span className="num opacity-70">{stocks.length}</span>
        </Link>
        {chains.map((cid) => {
          const m = chain(cid)
          const on = chainFilter === cid
          return (
            <Link
              key={cid}
              to="/trade"
              search={(prev) => ({ ...prev, chain: cid, deploymentId: undefined, poolId: undefined, quote: undefined })}
              aria-current={on ? 'true' : undefined}
              className={chipCls(on)}
              style={on ? { background: m.tint, borderColor: m.tintLine, color: m.light } : undefined}
              resetScroll={false}
            >
              <ChainDot id={cid} />
              {m.short}
              <span className="num opacity-70">{chipCounts[cid] ?? 0}</span>
            </Link>
          )
        })}
      </nav>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[260px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)_370px]">
        {/* Stock list */}
        <section aria-label="Stocks" className="overflow-hidden rounded-xl border border-line bg-surface lg:row-span-2 xl:row-span-1">
          <label className="m-3 flex h-9 items-center gap-2 rounded-lg border border-edge bg-canvas px-2.5 text-muted focus-within:border-focus">
            <SearchIcon size={14} />
            <span className="sr-only">Search stocks</span>
            <input
              type="search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value)
                setLimit(LIST_STEP)
              }}
              placeholder="Search ticker or 0x / mint address"
              className="min-w-0 flex-1 border-0 bg-transparent text-[13px] text-ink outline-none placeholder:text-faint"
            />
          </label>
          <ul className="m-0 max-h-[360px] list-none overflow-y-auto p-0 lg:max-h-[calc(100vh-260px)]">
            {list.slice(0, limit).map((s) => {
              const on = s.ticker === ticker
              const cs = s.chains
              return (
                <li key={s.ticker}>
                  <Link
                    to="/trade"
                    search={(prev) => ({ ...prev, ticker: s.ticker, deploymentId: undefined, poolId: undefined, quote: undefined })}
                    resetScroll={false}
                    aria-current={on ? 'true' : undefined}
                    className={`flex items-center gap-2.5 border-t border-row px-3.5 py-2.5 text-ink no-underline ${on ? 'bg-selected' : 'hover:bg-hover'}`}
                  >
                    <StockAvatar ticker={s.ticker} logoUrl={s.logo} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="flex justify-between gap-2">
                        <span className="font-semibold">{s.ticker}</span>
                        <span className="num font-medium">{formatPrice(s.price)}</span>
                      </span>
                      <span className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-xs">
                        {cs.slice(0, 3).map((c) => (
                          <span key={c} style={{ color: chain(c).light }}>
                            {chain(c).short}
                          </span>
                        ))}
                        {cs.length > 3 && <span className="text-muted">+{cs.length - 3}</span>}
                      </span>
                    </span>
                  </Link>
                </li>
              )
            })}
            {list.length === 0 && <li className="border-t border-row px-3.5 py-6 text-center text-[13px] text-dim">No stock matches.</li>}
          </ul>
          {list.length > limit && (
            <button
              type="button"
              onClick={() => setLimit((n) => n + LIST_STEP)}
              className="w-full border-0 border-t border-row bg-transparent py-2.5 text-[13px] font-medium text-ink hover:bg-hover"
            >
              Show {Math.min(LIST_STEP, list.length - limit)} more of {list.length - limit}
            </button>
          )}
        </section>

        {/* Venues */}
        <section aria-labelledby="venues-h" className="min-w-0 overflow-hidden rounded-xl border border-line bg-surface">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-[18px] pb-2.5 pt-4">
            <h2 id="venues-h" className="m-0 text-base font-semibold">
              {ticker ? `${ticker} venues` : 'Venues'}
            </h2>
            {ticker && (
              <span className="flex items-baseline gap-3 text-xs text-muted">
                <span className="num">
                  {ranked.length} venue{ranked.length === 1 ? '' : 's'} · ranked for ${usd.toLocaleString('en-US')}
                </span>
                <Link to="/stocks/$ticker" params={{ ticker }} className="inline-flex items-center gap-1 text-dim no-underline hover:text-ink">
                  Research
                  <ArrowUpRightIcon size={11} />
                </Link>
              </span>
            )}
          </div>
          {detailQuery.isLoading ? (
            <p className="m-0 border-t border-row px-[18px] py-8 text-center text-[13px] text-dim">Loading {ticker}…</p>
          ) : !detail ? (
            <p className="m-0 border-t border-row px-[18px] py-8 text-center text-[13px] text-dim">
              {ticker ? `No data for ${ticker}.` : 'Pick a stock to see its venues.'}
            </p>
          ) : ranked.length === 0 ? (
            <p className="m-0 border-t border-row px-[18px] py-8 text-center text-[13px] text-dim">
              {chainFilter === 'all' ? `${ticker} has no pool yet.` : `${ticker} has no pool on ${chain(chainFilter).name}.`}
            </p>
          ) : (
            <VenueCardList ranked={ranked} side={side} selectedId={selected?.id ?? null} onSelect={(id) => (setChosenId(id), setPinned(null))} maxTvl={maxTvl} />
          )}
          <p className="m-0 border-t border-row px-[18px] py-3 text-xs text-muted">
            Estimates from the liquidity each route can reach, the pool fee and a typical network fee. The swap panel shows the live quote.
            {noPool > 0 && ` ${noPool} more token${noPool === 1 ? ' has' : 's have'} no pool yet.`}
          </p>
        </section>

        {/* Swap */}
        <div className="flex flex-col gap-3 lg:col-start-2 xl:sticky xl:top-[76px] xl:col-start-3 xl:row-start-1">
          {detail && ticker ? (
            <TradePanel
              ticker={ticker}
              stockName={picker?.stocks.find((s) => s.ticker === ticker)?.name ?? detail.underlying.name}
              detail={detail}
              ranked={ranked}
              selected={selected}
              side={side}
              usd={usd}
              refPrice={summary.ref}
              onSideChange={setSide}
              onUsdChange={setUsd}
              onSelect={(id) => (setChosenId(id), setPinned(null))}
              pinned={pinned}
              onClearPinned={() => setPinned(null)}
            />
          ) : (
            <div className="rounded-[14px] border border-line bg-surface p-4 text-[13px] text-dim">Pick a stock to quote a swap.</div>
          )}
          <UniswapContracts />
          {picker && (
            <p className="m-0 px-1 text-xs text-muted">
              {formatUsd(picker.totalTvl)} of pool liquidity across {chains.length} chains.{' '}
              <Link to="/methodology" className="text-dim hover:text-ink">
                How venues are ranked
              </Link>
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
