import type { MarketSnapshotPoint } from '~/lib/types'
import { formatMultiplier, formatUsd } from '~/lib/format'
import { chain } from '~/lib/chains'
import { issuerName } from '~/lib/issuers'
import { ChainDot } from '~/components/ui/primitives'

/** Liquidity over time, one small chart per venue (deepest first). */
export function TrendChart({ snapshots }: { snapshots: MarketSnapshotPoint[] }) {
  if (snapshots.length === 0) {
    return <p className="m-0 text-[13px] text-dim">No snapshots recorded for this stock yet.</p>
  }

  const grouped = new Map<number, MarketSnapshotPoint[]>()
  for (const s of snapshots) {
    const list = grouped.get(s.deployment_id)
    if (list) list.push(s)
    else grouped.set(s.deployment_id, [s])
  }
  const series = [...grouped.values()]
    .map((pts) => pts.sort((a, b) => Date.parse(a.captured_at) - Date.parse(b.captured_at)))
    .sort((a, b) => b[b.length - 1].all_tvl_usd - a[a.length - 1].all_tvl_usd)

  return (
    <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2">
      {series.map((pts) => {
        const latest = pts[pts.length - 1]
        const first = pts[0]
        const values = pts.map((p) => p.all_tvl_usd)
        const lo = Math.min(...values)
        const hi = Math.max(...values, 1)
        const span = Math.max(hi - lo, 1)
        const t0 = Date.parse(first.captured_at)
        const tSpan = Math.max(Date.parse(latest.captured_at) - t0, 1)
        const line =
          pts.length > 1
            ? pts
                .map((p) => {
                  const x = ((Date.parse(p.captured_at) - t0) / tSpan) * 220
                  const y = 44 - ((p.all_tvl_usd - lo) / span) * 36
                  return `${x.toFixed(1)},${y.toFixed(1)}`
                })
                .join(' ')
            : '0,24 220,24'
        const m = chain(latest.chain_id)
        const change = first.all_tvl_usd > 0 ? (latest.all_tvl_usd / first.all_tvl_usd - 1) * 100 : null
        return (
          <li key={latest.deployment_id} className="rounded-lg border border-line bg-canvas p-3">
            <div className="flex items-center justify-between gap-2 text-[13px]">
              <span className="flex min-w-0 items-center gap-2">
                <ChainDot id={latest.chain_id} />
                <span className="font-medium">{issuerName(latest.issuer_id)}</span>
                <span className="truncate font-mono text-xs text-muted">{latest.token_symbol}</span>
                <span className="text-xs" style={{ color: m.light }}>
                  {m.short}
                </span>
              </span>
              <span className="num shrink-0 text-[11px] text-muted">
                {pts.length} snapshot{pts.length === 1 ? '' : 's'}
              </span>
            </div>
            <svg
              viewBox="0 0 220 48"
              preserveAspectRatio="none"
              role="img"
              aria-label={`${latest.token_symbol} on ${m.name}: liquidity ${formatUsd(first.all_tvl_usd)} to ${formatUsd(latest.all_tvl_usd)}`}
              className="mt-2 block h-10 w-full overflow-visible"
            >
              <polyline
                fill="none"
                stroke={m.color}
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                points={line}
              />
            </svg>
            <div className="num mt-2 flex items-center justify-between text-xs text-dim">
              <span>
                Liquidity <span className="text-ink">{formatUsd(latest.all_tvl_usd)}</span>
                {change !== null && pts.length > 1 && (
                  <span className={change >= 0 ? 'ml-1 text-up' : 'ml-1 text-down'}>
                    {change >= 0 ? '+' : '−'}
                    {Math.abs(change).toFixed(1)}%
                  </span>
                )}
              </span>
              <span>Vol {formatUsd(latest.all_volume_24h_usd)}</span>
              {Math.abs(latest.ui_multiplier - 1) > 0.0001 && <span>{formatMultiplier(latest.ui_multiplier)}</span>}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
