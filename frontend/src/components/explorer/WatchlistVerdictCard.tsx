import { Link } from '@tanstack/react-router'
import { ArrowRight, Star, Trash2, Trophy } from 'lucide-react'
import type { WatchlistVerdict } from '~/lib/favorites'
import { formatUsd } from '~/lib/format'
import { chainMeta } from '~/components/chips/Badges'

export function WatchlistVerdictCard({
  verdict,
  favorites,
  onClear,
  hideCompareLink = false,
  perStockUsd,
}: {
  verdict: WatchlistVerdict
  favorites: string[]
  onClear?: () => void
  hideCompareLink?: boolean
  perStockUsd?: number
}) {
  const totalUsableTvl = verdict.chainsRanked.reduce((s, c) => s + c.usableTvlUsd, 0)
  const winnerMeta = verdict.overallWinnerChainId ? chainMeta(verdict.overallWinnerChainId) : null

  return (
    <section className="rounded-2xl border border-emerald-500/25 bg-[#101822] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider ${
                verdict.isSplit || !winnerMeta
                  ? 'bg-amber-400 text-slate-950'
                  : 'bg-emerald-500 text-slate-950'
              }`}
            >
              <Trophy className="h-3 w-3" />
              {verdict.headline}
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-slate-400">
              <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
              {verdict.totalStocks} {verdict.totalStocks === 1 ? 'stock' : 'stocks'}
            </span>
            {perStockUsd !== undefined && perStockUsd > 0 && (
              <span className="font-mono text-[11px] text-slate-400">
                · {formatUsd(perStockUsd)}/stock
              </span>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-300">{verdict.summary}</p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!hideCompareLink && (
            <Link
              to="/compare"
              search={{ tickers: favorites.join(',') }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-[#0b1117] px-2.5 py-1 text-xs font-medium text-white transition hover:border-slate-500"
            >
              Compare <ArrowRight className="h-3 w-3" />
            </Link>
          )}
          {onClear && (
            <button
              type="button"
              onClick={onClear}
              title="Clear list"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0b1117] px-2 py-1 text-xs text-slate-400 transition hover:border-rose-500/40 hover:text-rose-300"
            >
              <Trash2 className="h-3 w-3" />
              <span className="hidden sm:inline">Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* Unified 5-Chain Non-Blended Scoreboard */}
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {verdict.chainsRanked.map((c, idx) => {
          const m = chainMeta(c.chainId)
          const isLeader = idx === 0 && !verdict.isSplit
          return (
            <div
              key={c.chainId}
              className={`rounded-xl border px-3 py-2.5 ${
                isLeader
                  ? 'border-emerald-500/35 bg-emerald-500/[0.06]'
                  : 'border-slate-800/80 bg-[#0b1117]/75'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5">
                  <span className={`h-2 w-2 rounded-full ${m.dot}`} />
                  <span className="text-xs font-semibold text-white">{m.short}</span>
                </div>
                <span className={`font-mono text-[10px] font-semibold ${m.text}`}>
                  {c.wins}/{verdict.totalStocks}
                </span>
              </div>

              <div className="mt-1.5 font-mono text-sm font-bold tabular-nums text-white">
                {formatUsd(c.usableTvlUsd)}
              </div>

              <div className="mt-0.5 flex items-center justify-between font-mono text-[10px] tabular-nums text-slate-400">
                <span>
                  {c.covered}/{verdict.totalStocks} cov ({c.liquid} liq)
                </span>
                {c.weakestPoolTvlUsd !== null && (
                  <span title="Weakest constituent largest pool TVL">
                    Min {formatUsd(c.weakestPoolTvlUsd)}
                  </span>
                )}
              </div>

              {c.exclusiveTickers.length > 0 && (
                <div className={`mt-1 truncate text-[10px] ${m.text}`}>
                  Only: <span className="font-mono font-semibold">{c.exclusiveTickers.join(', ')}</span>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* Slim TVL Share Bar */}
      {totalUsableTvl > 0 && (
        <div className="mt-3">
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            {verdict.chainsRanked
              .filter((c) => c.usableTvlUsd > 0)
              .map((c) => {
                const pct = (c.usableTvlUsd / totalUsableTvl) * 100
                return (
                  <div
                    key={c.chainId}
                    title={`${chainMeta(c.chainId).short}: ${pct.toFixed(0)}%`}
                    className={chainMeta(c.chainId).bar}
                    style={{ width: `${pct}%` }}
                  />
                )
              })}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-slate-500">
            <span>Single-provider usable TVL split</span>
            <div className="flex flex-wrap gap-2.5">
              {verdict.chainsRanked
                .filter((c) => c.usableTvlUsd > 0)
                .map((c) => {
                  const pct = (c.usableTvlUsd / totalUsableTvl) * 100
                  const m = chainMeta(c.chainId)
                  return (
                    <span key={c.chainId} className="inline-flex items-center gap-1">
                      <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                      {m.short} {pct.toFixed(0)}%
                    </span>
                  )
                })}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
