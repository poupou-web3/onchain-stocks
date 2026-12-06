import { useMemo, useRef, useState } from 'react'
import type { MarketSnapshotPoint } from '~/lib/types'
import { formatPrice } from '~/lib/format'

export type PriceRange = '1D' | '7D' | '30D'

export const PRICE_RANGES: PriceRange[] = ['1D', '7D', '30D']

const RANGE_MS: Record<PriceRange, number> = {
  '1D': 24 * 3600_000,
  '7D': 7 * 24 * 3600_000,
  '30D': 30 * 24 * 3600_000,
}

export interface PricePoint {
  t: number
  price: number
}

const LIQUID_USD = 50_000

/**
 * One price per snapshot time: the liquidity-weighted share price across venues
 * holding at least $50k (or every priced venue when none does).
 */
export function buildPriceSeries(snapshots: MarketSnapshotPoint[]): PricePoint[] {
  const buckets = new Map<number, MarketSnapshotPoint[]>()
  for (const s of snapshots) {
    const t = Date.parse(s.captured_at)
    if (!Number.isFinite(t)) continue
    // Snapshots of one sync run share a timestamp to the minute.
    const key = Math.round(t / 60_000) * 60_000
    const list = buckets.get(key)
    if (list) list.push(s)
    else buckets.set(key, [s])
  }
  const out: PricePoint[] = []
  for (const [t, list] of buckets) {
    const priced = list.filter((s) => s.spot_price_usd != null && s.spot_price_usd > 0)
    const liquid = priced.filter((s) => s.all_tvl_usd >= LIQUID_USD)
    const use = liquid.length > 0 ? liquid : priced
    let w = 0
    let sum = 0
    for (const s of use) {
      const weight = Math.max(s.all_tvl_usd, 1)
      sum += weight * (s.spot_price_usd! / (s.ui_multiplier > 0 ? s.ui_multiplier : 1))
      w += weight
    }
    if (w > 0) out.push({ t, price: sum / w })
  }
  return out.sort((a, b) => a.t - b.t)
}

export function pointsInRange(series: PricePoint[], range: PriceRange): PricePoint[] {
  if (series.length === 0) return series
  const end = series[series.length - 1].t
  return series.filter((p) => p.t >= end - RANGE_MS[range])
}

const NY_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** Regular NYSE session, Monday to Friday 9:30–16:00 New York time. Holidays are not modelled. */
function usMarketOpen(t: number): boolean {
  let weekday = ''
  let hour = 0
  let minute = 0
  for (const part of NY_PARTS.formatToParts(t)) {
    if (part.type === 'weekday') weekday = part.value
    else if (part.type === 'hour') hour = Number(part.value)
    else if (part.type === 'minute') minute = Number(part.value)
  }
  if (weekday === 'Sat' || weekday === 'Sun') return false
  const m = hour * 60 + minute
  return m >= 9 * 60 + 30 && m < 16 * 60
}

function closedIntervals(t0: number, t1: number): Array<[number, number]> {
  const step = 15 * 60_000
  const out: Array<[number, number]> = []
  let start: number | null = null
  for (let t = t0; t <= t1; t += step) {
    const closed = !usMarketOpen(t)
    if (closed && start === null) start = t
    if (!closed && start !== null) {
      out.push([start, t])
      start = null
    }
  }
  if (start !== null) out.push([start, t1])
  return out
}

const W = 760
const H = 200
const PLOT_H = 180

function axisLabel(t: number, range: PriceRange) {
  const d = new Date(t)
  return range === '1D'
    ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function PriceChart({
  points,
  range,
  ticker,
  loading = false,
}: {
  points: PricePoint[]
  range: PriceRange
  ticker: string
  loading?: boolean
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [hover, setHover] = useState<number | null>(null)

  const geometry = useMemo(() => {
    if (points.length < 3) return null
    const t0 = points[0].t
    const t1 = points[points.length - 1].t
    const span = Math.max(t1 - t0, 1)
    const prices = points.map((p) => p.price)
    const lo = Math.min(...prices)
    const hi = Math.max(...prices)
    const pad = Math.max((hi - lo) * 0.12, hi * 0.002)
    const yMin = lo - pad
    const yMax = hi + pad
    const x = (t: number) => ((t - t0) / span) * W
    const y = (p: number) => PLOT_H - ((p - yMin) / (yMax - yMin)) * (PLOT_H - 12) - 6
    const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.price).toFixed(1)}`).join(' ')
    const area = `${line} L${W},${PLOT_H} L0,${PLOT_H} Z`
    const closed = closedIntervals(t0, t1).map(([a, b]) => [x(a), Math.max(1, x(b) - x(a))] as const)
    const ticks = [0, 1, 2, 3].map((i) => t0 + (span * i) / 3)
    return { x, y, line, area, closed, ticks, t0, span }
  }, [points])

  if (!geometry) {
    return (
      <div className="mt-[18px] grid h-[200px] place-items-center rounded-lg border border-dashed border-strong px-6 text-center text-[13px] text-dim">
        {loading ? (
          <span>Loading price history…</span>
        ) : (
          <span>
            Price history is still building
            {points.length > 0 ? `: ${points.length} snapshot${points.length === 1 ? '' : 's'} in this range` : ''}.
            <br />
            <span className="text-muted">The chart fills in as hourly snapshots arrive. Try a longer range.</span>
          </span>
        )}
      </div>
    )
  }

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0) return
    const t = geometry.t0 + ((e.clientX - rect.left) / rect.width) * geometry.span
    let best = 0
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(points[i].t - t) < Math.abs(points[best].t - t)) best = i
    }
    setHover(best)
  }

  const hp = hover != null ? points[hover] : null
  const first = points[0].price
  const last = points[points.length - 1].price
  const change = first > 0 ? (last / first - 1) * 100 : 0

  return (
    <figure className="m-0 mt-[18px]">
      <div className="relative">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`${ticker} price over the last ${range === '1D' ? 'day' : range === '7D' ? '7 days' : '30 days'}: from ${formatPrice(first)} to ${formatPrice(last)} (${change >= 0 ? '+' : ''}${change.toFixed(2)}%). US market closed hours are shaded.`}
          className="block h-[200px] w-full touch-none"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          <g fill="#141820">
            {geometry.closed.map(([x, w], i) => (
              <rect key={i} x={x} y={0} width={w} height={PLOT_H} />
            ))}
          </g>
          <path d={geometry.area} fill="#E8ECF1" fillOpacity={0.05} />
          <path d={geometry.line} fill="none" stroke="#E8ECF1" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
          <line x1={0} y1={PLOT_H} x2={W} y2={PLOT_H} stroke="#232A35" vectorEffect="non-scaling-stroke" />
          {hp && (
            <line
              x1={geometry.x(hp.t)}
              x2={geometry.x(hp.t)}
              y1={0}
              y2={PLOT_H}
              stroke="#4A5466"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {hp && (
          <div
            className="pointer-events-none absolute top-1 z-10 -translate-x-1/2 whitespace-nowrap rounded-lg border border-pop-line bg-pop px-2.5 py-1.5 text-xs shadow-[0_8px_24px_rgba(0,0,0,0.5)]"
            style={{ left: `${Math.min(92, Math.max(8, (geometry.x(hp.t) / W) * 100))}%` }}
          >
            <span className="num font-semibold text-ink">{formatPrice(hp.price)}</span>
            <span className="ml-2 text-muted">
              {new Date(hp.t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
            </span>
          </div>
        )}
      </div>
      <figcaption className="num mt-1.5 flex justify-between text-[11px] text-muted">
        {geometry.ticks.map((t, i) => (
          <span key={i}>{axisLabel(t, range)}</span>
        ))}
      </figcaption>
    </figure>
  )
}
