import { Link } from '@tanstack/react-router'
import { chain } from '~/lib/chains'
import { issuerName } from '~/lib/issuers'
import { formatPrice, formatUsd } from '~/lib/format'
import { tvlByChain, venueSpread, type MarketStock, type MarketVenue } from '~/lib/market'
import { StockAvatar } from '~/components/chips/Badges'
import {
  ChainBars,
  ChainDot,
  ChainSlotDots,
  InfoTip,
  StarIcon,
  WarnIcon,
} from '~/components/ui/primitives'

export type SortKey = 'tvl' | 'vol' | 'spread'

export interface StockRow {
  stock: MarketStock
  /** Venues that pass the chain, issuer and size filters, deepest first. */
  match: MarketVenue[]
  tvlInFilter: number
  byChain: Record<string, number>
  spread: ReturnType<typeof venueSpread>
}

export function buildRow(
  stock: MarketStock,
  okVenue: (v: MarketVenue) => boolean,
): StockRow {
  const match = stock.venues.filter(okVenue)
  return {
    stock,
    match,
    tvlInFilter: match.reduce((a, v) => a + v.tvl, 0),
    byChain: tvlByChain(stock),
    spread: venueSpread(stock),
  }
}

const COLS = (
  <colgroup>
    <col style={{ width: 44 }} />
    <col style={{ width: 230 }} />
    <col style={{ width: 92 }} />
    <col style={{ width: 112 }} />
    <col />
    <col style={{ width: 132 }} />
    <col style={{ width: 118 }} />
    <col style={{ width: 112 }} />
    <col style={{ width: 84 }} />
  </colgroup>
)

export function StockTable({
  rows,
  chainIds,
  selectedChains,
  filtered,
  sort,
  onSort,
  isStarred,
  onToggleStar,
  empty,
}: {
  rows: StockRow[]
  chainIds: string[]
  selectedChains: string[]
  filtered: boolean
  sort: SortKey
  onSort: (k: SortKey) => void
  isStarred: (t: string) => boolean
  onToggleStar: (t: string) => void
  empty: string | null
}) {
  const head = (k: SortKey, label: string, align: 'left' | 'right' = 'left', title?: string) => (
    <button
      type="button"
      onClick={() => onSort(k)}
      aria-pressed={sort === k}
      title={title}
      className={`border-0 bg-transparent p-0 text-xs font-medium ${sort === k ? 'text-ink' : 'text-muted hover:text-dim'} ${align === 'right' ? 'text-right' : ''}`}
    >
      {label}
      {sort === k ? ' ↓' : ''}
    </button>
  )

  return (
    <>
      {/* Desktop and tablet: one row per stock */}
      <div className="scroll-x hidden md:block">
        <table className="w-full min-w-[1180px] table-fixed border-collapse text-left">
          {COLS}
          <thead>
            <tr className="text-xs font-medium text-muted">
              <th scope="col" className="py-3 pl-5 font-medium">
                <span className="sr-only">Watch</span>
              </th>
              <th scope="col" className="px-2 py-3 font-medium">Stock</th>
              <th scope="col" className="px-2 py-3 text-right font-medium">Price</th>
              <th scope="col" className="px-2 py-3 font-medium">
                {head('spread', 'Venue spread', 'left', 'Highest minus lowest price across venues with at least $50k liquidity')}
              </th>
              <th scope="col" className="px-2 py-3 font-medium">
                {filtered ? 'Where to trade · matching venues' : 'Where to trade · deepest venues'}
              </th>
              <th scope="col" className="px-2 py-3 align-bottom font-medium">
                <span className="mb-1 block">TVL by chain</span>
                <ChainSlotDots chainIds={chainIds} highlight={selectedChains} />
              </th>
              <th scope="col" className="px-2 py-3 text-right font-medium">
                {head('tvl', filtered ? 'TVL in filter' : 'Total TVL', 'right')}
              </th>
              <th scope="col" className="px-2 py-3 text-right font-medium">
                <span className="inline-flex items-center justify-end gap-1">
                  {head('vol', '24h volume', 'right')}
                  <InfoTip label="About 24h volume" title="24h volume per stock" align="right" width={340}>
                    <span>
                      DEX Screener’s rolling 24-hour USD volume, added up over every pool that holds one of this stock’s
                      tokens, on every chain. It does not change with the filters.
                    </span>
                    <span className="text-dim">A stock-for-stock pool, such as NVDAon/TSLAon, counts toward both stocks.</span>
                  </InfoTip>
                </span>
              </th>
              <th scope="col" className="py-3 pr-5 font-medium">
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <DesktopRow
                key={r.stock.ticker}
                row={r}
                chainIds={chainIds}
                selectedChains={selectedChains}
                filtered={filtered}
                starred={isStarred(r.stock.ticker)}
                onToggleStar={() => onToggleStar(r.stock.ticker)}
              />
            ))}
          </tbody>
        </table>
        {empty && <div className="border-t border-row px-5 py-10 text-center text-muted">{empty}</div>}
      </div>

      {/* Phones: one card per stock */}
      <ul className="flex flex-col gap-2.5 p-3 md:hidden">
        {rows.map((r) => (
          <MobileCard key={r.stock.ticker} row={r} chainIds={chainIds} />
        ))}
        {empty && <li className="px-2 py-8 text-center text-muted">{empty}</li>}
      </ul>
    </>
  )
}

function SpreadCell({ spread }: { spread: StockRow['spread'] }) {
  if (spread.outlier) {
    return (
      <span
        title="One venue reports a price far from the others. It is left out of the spread until the feed is checked."
        className="inline-flex items-center gap-[5px] rounded-md border border-warn-line bg-warn-bg px-[7px] py-0.5 text-xs font-medium text-warn"
      >
        <WarnIcon size={12} />
        Price outlier
      </span>
    )
  }
  if (spread.bps === null) {
    return (
      <span className="text-[13px] text-muted" title="Needs at least two venues with $50k liquidity">
        —
      </span>
    )
  }
  return (
    <span className="flex items-center gap-2">
      <span className="num w-[54px] text-[13px]">{Math.round(spread.bps)} bps</span>
      <span className="block h-1 w-9 overflow-hidden rounded-sm bg-chip" aria-hidden="true">
        <span className="block h-1 bg-dim" style={{ width: `${Math.min(100, (spread.bps / 200) * 100)}%` }} />
      </span>
    </span>
  )
}

function VenuePill({ v, first }: { v: MarketVenue; first: boolean }) {
  const m = chain(v.chain)
  return (
    <span
      title={`${first ? 'Deepest matching venue: ' : ''}${issuerName(v.issuer)} ${v.symbol} on ${m.name}, ${formatUsd(v.tvl)} liquidity`}
      className={`inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs ${
        first ? 'border-focus bg-[#151A22]' : 'border-edge bg-transparent'
      }`}
    >
      <ChainDot id={v.chain} size={6} />
      <span className="font-medium text-ink">{issuerName(v.issuer)}</span>
      <span style={{ color: m.light }}>{m.short}</span>
      <span className="num text-dim">{formatUsd(v.tvl)}</span>
    </span>
  )
}

function DesktopRow({
  row,
  chainIds,
  selectedChains,
  filtered,
  starred,
  onToggleStar,
}: {
  row: StockRow
  chainIds: string[]
  selectedChains: string[]
  filtered: boolean
  starred: boolean
  onToggleStar: () => void
}) {
  const { stock, match } = row
  const barsLabel =
    'TVL by chain: ' +
    chainIds.map((c) => `${chain(c).short} ${row.byChain[c] ? formatUsd(row.byChain[c]) : 'none'}`).join(', ')
  return (
    <tr className="border-t border-row align-middle hover:bg-hover">
      <td className="py-3 pl-3">
        <button
          type="button"
          onClick={onToggleStar}
          aria-pressed={starred}
          aria-label={`${starred ? 'Remove' : 'Add'} ${stock.ticker} ${starred ? 'from' : 'to'} watchlist`}
          className="grid h-8 w-8 place-items-center rounded-md border-0 bg-transparent hover:bg-chip"
        >
          <StarIcon filled={starred} />
        </button>
      </td>
      <td className="px-2 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <StockAvatar ticker={stock.ticker} logoUrl={stock.logo} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <Link to="/stocks/$ticker" params={{ ticker: stock.ticker }} className="text-sm font-semibold hover:text-white">
                {stock.ticker}
              </Link>
              {stock.type === 'ETF' && (
                <span className="rounded border border-strong px-1 text-[10px] font-semibold leading-[15px] text-dim">ETF</span>
              )}
            </div>
            <div className="truncate text-[13px] text-muted">{stock.name}</div>
          </div>
        </div>
      </td>
      <td className="num px-2 py-3 text-right text-sm font-medium">{formatPrice(stock.price)}</td>
      <td className="px-2 py-3">
        <SpreadCell spread={row.spread} />
      </td>
      <td className="px-2 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {match.slice(0, 2).map((v, i) => (
            <VenuePill key={`${v.issuer}-${v.chain}-${v.symbol}`} v={v} first={i === 0} />
          ))}
          {match.length > 2 && <span className="num text-xs text-muted">+{match.length - 2} more</span>}
          {match.length === 0 && <span className="text-xs text-muted">No venue over $50k</span>}
        </div>
      </td>
      <td className="px-2 py-3">
        <ChainBars chainIds={chainIds} values={row.byChain} total={stock.tvl} highlight={selectedChains} label={barsLabel} />
      </td>
      <td className="px-2 py-3 text-right">
        <div className="num text-sm font-medium">{formatUsd(filtered ? row.tvlInFilter : stock.tvl)}</div>
        {filtered && <div className="num text-[11px] text-muted">of {formatUsd(stock.tvl)}</div>}
      </td>
      <td className="num px-2 py-3 text-right text-sm text-dim">{formatUsd(stock.vol)}</td>
      <td className="py-3 pr-5 text-right">
        <Link
          to="/trade"
          search={{ ticker: stock.ticker }}
          aria-label={`Trade ${stock.ticker}`}
          className="inline-flex h-[30px] items-center rounded-[7px] border border-strong px-[11px] text-xs font-semibold hover:border-focus"
        >
          Trade
        </Link>
      </td>
    </tr>
  )
}

function MobileCard({ row, chainIds }: { row: StockRow; chainIds: string[] }) {
  const { stock } = row
  const best = row.match[0] ?? stock.venues[0]
  const max = Math.max(0, ...chainIds.map((c) => row.byChain[c] ?? 0))
  return (
    <li>
      <Link
        to="/stocks/$ticker"
        params={{ ticker: stock.ticker }}
        className="block rounded-xl border border-line bg-surface px-3.5 py-3"
      >
        <div className="flex items-center gap-3">
          <StockAvatar ticker={stock.ticker} logoUrl={stock.logo} />
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold">{stock.ticker}</span>
            <span className="block truncate text-[13px] text-muted">{stock.name}</span>
          </span>
          <span className="text-right">
            <span className="num block text-[15px] font-semibold">{formatPrice(stock.price)}</span>
            <span className={`num block text-xs ${row.spread.outlier ? 'text-warn' : 'text-muted'}`}>
              {row.spread.outlier
                ? 'Price outlier'
                : row.spread.bps !== null
                  ? `${Math.round(row.spread.bps)} bps spread`
                  : 'One liquid venue'}
            </span>
          </span>
        </div>
        <div className="mt-2.5 flex items-end gap-3">
          <span className="flex h-5 items-end gap-1" aria-hidden="true">
            {chainIds.map((c) => {
              const v = row.byChain[c] ?? 0
              return (
                <span
                  key={c}
                  className="w-2.5 rounded-t-[2px]"
                  style={{
                    height: v > 0 && max > 0 ? Math.max(2, Math.round((v / max) * 20)) : 1,
                    background: v > 0 ? chain(c).color : '#2A3240',
                  }}
                />
              )
            })}
          </span>
          {best && (
            <span className="flex min-w-0 flex-1 gap-[5px] overflow-hidden whitespace-nowrap text-xs text-muted">
              <span>Best: {issuerName(best.issuer)}</span>
              <span style={{ color: chain(best.chain).light }}>{chain(best.chain).short}</span>
              <span className="num text-dim">{formatUsd(best.tvl)}</span>
            </span>
          )}
        </div>
      </Link>
    </li>
  )
}
