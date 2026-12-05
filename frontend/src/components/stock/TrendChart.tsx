import { Activity } from 'lucide-react'
import type { MarketSnapshotPoint } from '~/lib/types'
import { formatMultiplier, formatUsd } from '~/lib/format'

export function TrendChart({ snapshots }: { snapshots: MarketSnapshotPoint[] }) {
  if (snapshots.length === 0) return null

  const grouped = new Map<number, MarketSnapshotPoint[]>()
  for (const s of snapshots) {
    const key = s.deployment_id
    const arr = grouped.get(key) || []
    arr.push(s)
    grouped.set(key, arr)
  }

  return (
    <section className="rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:p-6">
      <div className="flex items-center gap-2 text-slate-400">
        <Activity className="h-4 w-4 text-emerald-400" />
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
          30-Day Market History
        </h2>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[...grouped.entries()].map(([key, pts]) => {
          const latest = pts[pts.length - 1]
          const maxTvl = Math.max(...pts.map((p) => p.all_tvl_usd), 1)
          const minTvl = Math.min(...pts.map((p) => p.all_tvl_usd))
          const span = Math.max(maxTvl - minTvl, 1)
          const firstAt = Date.parse(pts[0].captured_at)
          const timeSpan = Math.max(Date.parse(latest.captured_at) - firstAt, 1)

          const svgPoints =
            pts.length > 1
              ? pts
                  .map((p) => {
                    const x = ((Date.parse(p.captured_at) - firstAt) / timeSpan) * 220
                    const y = 44 - ((p.all_tvl_usd - minTvl) / span) * 36
                    return `${x.toFixed(1)},${y.toFixed(1)}`
                  })
                  .join(' ')
              : '0,24 220,24'

          const stroke = latest.chain_id === 'base' ? '#38bdf8' : '#10b981'

          return (
            <div key={key} className="rounded-xl border border-slate-800 bg-[#0d141c] p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono font-bold text-white">
                  {latest.token_symbol}{' '}
                  <span className="font-sans font-normal capitalize text-slate-400">
                    ({latest.chain_id})
                  </span>
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  {pts.length} snapshot{pts.length === 1 ? '' : 's'}
                </span>
              </div>

              <svg viewBox="0 0 220 48" className="mt-2 h-12 w-full overflow-visible">
                <polyline
                  fill="none"
                  stroke={stroke}
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={svgPoints}
                />
              </svg>

              <div className="mt-2 flex items-center justify-between font-mono text-[11px] text-slate-400">
                <span>TVL {formatUsd(latest.all_tvl_usd)}</span>
                <span>Vol {formatUsd(latest.all_volume_24h_usd)}</span>
                <span>{formatMultiplier(latest.ui_multiplier)}</span>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
