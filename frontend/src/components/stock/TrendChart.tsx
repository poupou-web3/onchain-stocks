import type { MarketSnapshotPoint } from '~/lib/types'
import { formatMultiplier, formatUsd } from '~/lib/format'
import { chainMeta } from '~/components/chips/Badges'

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
    <div className="grid gap-2.5 sm:grid-cols-2">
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

        const m = chainMeta(latest.chain_id)
        const stroke =
          latest.chain_id === 'base'
            ? '#38bdf8'
            : latest.chain_id === 'solana'
              ? '#a78bfa'
              : latest.chain_id === 'ethereum'
                ? '#818cf8'
                : latest.chain_id === 'bsc'
                  ? '#fbbf24'
                  : latest.chain_id === 'xlayer'
                    ? '#22d3ee'
                    : latest.chain_id === 'ink'
                      ? '#e879f9'
                      : latest.chain_id === 'hyperevm'
                        ? '#2dd4bf'
                        : latest.chain_id === 'ton'
                          ? '#60a5fa'
                          : '#10b981'

        return (
          <div key={key} className="rounded-xl border border-slate-800/80 bg-[#0b1117] p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono font-bold text-white">
                {latest.token_symbol}{' '}
                <span className={`font-sans font-normal ${m.text}`}>({m.short})</span>
              </span>
              <span className="font-mono text-[10px] text-slate-500">{pts.length} pts</span>
            </div>

            <svg viewBox="0 0 220 48" className="mt-1.5 h-10 w-full overflow-visible">
              <polyline
                fill="none"
                stroke={stroke}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={svgPoints}
              />
            </svg>

            <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-slate-400">
              <span>TVL {formatUsd(latest.all_tvl_usd)}</span>
              <span>Vol {formatUsd(latest.all_volume_24h_usd)}</span>
              <span>{formatMultiplier(latest.ui_multiplier)}</span>
            </div>
          </div>
        )
      })}
    </div>
  )
}
