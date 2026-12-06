import type { Ranked } from '~/lib/estimate'
import { chain } from '~/lib/chains'
import { formatUsd } from '~/lib/format'
import { issuerName } from '~/lib/issuers'
import { THIN_VENUE_USD, type TradeVenue } from '~/lib/venues'
import { ChainPill } from '~/components/ui/primitives'

export interface VenueTag {
  label: string
  tone: 'warn' | 'neutral'
  title: string
}

/** One short caveat per venue, most important first. */
export function venueTag(v: TradeVenue): VenueTag | null {
  const m = chain(v.chain)
  if (m.swap === 'uniswap' && v.outsideRouteUsd > v.routeDepthUsd && v.outsideRouteUsd >= 10_000) {
    return {
      label: 'Mostly outside Uniswap',
      tone: 'warn',
      title: `${formatUsd(v.outsideRouteUsd)} of this token's stablecoin liquidity sits in pools the in-app Uniswap swap cannot reach. The estimate uses the ${formatUsd(v.routeDepthUsd)} in Uniswap pools.`,
    }
  }
  if (v.routeDepthUsd > 0 && v.routeDepthUsd < THIN_VENUE_USD) {
    return {
      label: 'Thin liquidity',
      tone: 'warn',
      title: `Under ${formatUsd(THIN_VENUE_USD)} of reachable stablecoin liquidity: larger trades move the price a lot.`,
    }
  }
  if (m.swap === 'external') {
    return { label: 'Research only', tone: 'neutral', title: `Trade it through ${m.route}.` }
  }
  return null
}

export function TagChip({ tag, wrap = false }: { tag: VenueTag; wrap?: boolean }) {
  return (
    <span
      title={tag.title}
      className={`${wrap ? 'inline-block' : 'whitespace-nowrap'} rounded border px-[5px] text-[11px] font-medium leading-[17px] ${
        tag.tone === 'warn' ? 'border-warn-line text-warn' : 'border-strong text-dim'
      }`}
    >
      {tag.label}
    </span>
  )
}

export function BestChip() {
  return <span className="rounded bg-ink px-1.5 py-px text-[11px] font-semibold text-canvas">Best</span>
}

export function fmtReceive(r: Ranked<TradeVenue>, side: 'buy' | 'sell', withStable = false): string {
  if (!(r.est.out > 0)) return 'No route'
  if (side === 'buy') {
    const n = r.est.out
    return `${n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toFixed(4)} ${r.item.symbol}`
  }
  const usd = `$${r.est.out.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return withStable ? `${usd} ${chain(r.item.chain).stable}` : usd
}

export function fmtVsBest(r: Ranked<TradeVenue>): string {
  if (!(r.est.out > 0)) return '—'
  return `${(r.vsBest * 100).toFixed(2).replace('-', '−')}%`
}

/** Button rows, one per venue: chain, issuer, what you get, liquidity bar. */
export function VenueCardList({
  ranked,
  side,
  selectedId,
  onSelect,
  maxTvl,
}: {
  ranked: Ranked<TradeVenue>[]
  side: 'buy' | 'sell'
  selectedId: number | null
  onSelect: (id: number) => void
  maxTvl: number
}) {
  return (
    <ul className="m-0 list-none p-0">
      {ranked.map((r) => {
        const v = r.item
        const m = chain(v.chain)
        const on = v.id === selectedId
        const tag = venueTag(v)
        return (
          <li key={v.id}>
            <button
              type="button"
              aria-pressed={on}
              onClick={() => onSelect(v.id)}
              className={`grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3.5 gap-y-1.5 border-0 border-t border-row px-[18px] py-3 text-left text-ink transition-colors ${
                on ? 'bg-selected' : 'bg-transparent hover:bg-hover'
              }`}
              style={on ? { boxShadow: `inset 0 0 0 1px ${m.tintLine}` } : undefined}
            >
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <ChainPill id={v.chain} />
                <span className="font-semibold">{issuerName(v.issuer, v.issuerName)}</span>
                <span className="font-mono text-xs text-muted">{v.symbol}</span>
                {r.isBest && <BestChip />}
                {tag && <TagChip tag={tag} />}
              </span>
              <span
                className={`num whitespace-nowrap text-right text-[15px] font-semibold ${r.est.out > 0 ? '' : 'text-faint'}`}
              >
                {fmtReceive(r, side, true)}
              </span>
              <span className="col-span-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="flex min-w-[150px] flex-1 items-center gap-2.5">
                  <span className="h-[5px] max-w-[180px] flex-1 overflow-hidden rounded-full bg-row">
                    <span
                      className="block h-full"
                      style={{ width: `${maxTvl > 0 ? Math.max(1, (v.tvl / maxTvl) * 100) : 0}%`, background: m.color }}
                    />
                  </span>
                  <span className="num whitespace-nowrap text-xs text-dim">
                    {m.swap === 'uniswap' && v.outsideRouteUsd > v.routeDepthUsd && v.outsideRouteUsd >= 10_000
                      ? `${formatUsd(v.routeDepthUsd)} Uniswap · ${formatUsd(v.tvl)} total`
                      : `${formatUsd(v.tvl)} liquidity`}
                  </span>
                </span>
                <span className={`num text-xs ${r.est.impact > 0.05 ? 'text-warn' : 'text-muted'}`}>
                  {r.est.out > 0
                    ? `${r.isBest ? 'Best' : `${fmtVsBest(r)} vs best`} · impact ${(r.est.impact * 100).toFixed(2)}% · fees $${r.est.feesUsd.toFixed(2)}`
                    : 'No reachable stablecoin pool'}
                </span>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
