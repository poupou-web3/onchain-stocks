import { Link } from '@tanstack/react-router'
import { ArrowRight, Star, Trash2, Trophy } from 'lucide-react'
import type { WatchlistVerdict } from '~/lib/favorites'
import { formatUsd } from '~/lib/format'
import { chainMeta } from '~/components/chips/Badges'

export function WatchlistVerdictCard({
  verdict,
  favorites,
  onClear,
}: {
  verdict: WatchlistVerdict
  favorites: string[]
  onClear: () => void
}) {
  const totalUsableTvl = verdict.chainsRanked.reduce((s, c) => s + c.usableTvlUsd, 0)
  const winnerMeta = verdict.overallWinnerChainId ? chainMeta(verdict.overallWinnerChainId) : null

  return (
    <section className="rounded-2xl border border-emerald-500/30 bg-[#101822] p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${
                verdict.isSplit || !winnerMeta
                  ? 'bg-amber-400 text-slate-950'
                  : 'bg-emerald-500 text-slate-950'
              }`}
            >
              <Trophy className="h-3 w-3" />
              {verdict.headline}
            </span>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-300">
              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
              {verdict.totalStocks} favorite{verdict.totalStocks === 1 ? '' : 's'}
            </span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-300 sm:text-sm">
            {verdict.summary}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to="/compare"
            search={{ tickers: favorites.join(',') }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0b1117]/80 px-3 py-1.5 text-xs font-medium text-white transition hover:border-slate-500"
          >
            Basket Compare <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          <button
            type="button"
            onClick={onClear}
            title="Clear saved favorites"
            className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-[#0b1117]/70 px-2.5 py-1.5 text-xs text-slate-400 transition hover:border-rose-500/40 hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Clear</span>
          </button>
        </div>
      </div>

      {/* Multi-Chain Single-Provider Scoreboard */}
      <div className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {verdict.chainsRanked.map((c, idx) => {
          const m = chainMeta(c.chainId)
          const isLeader = idx === 0 && !verdict.isSplit
          return (
            <div
              key={c.chainId}
              className={`rounded-xl border p-3 ${
                isLeader
                  ? 'border-emerald-500/40 bg-emerald-500/[0.06]'
                  : 'border-slate-800/90 bg-[#0b1117]/85'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className={`h-2 w-2 rounded-full ${m.dot}`} />
                  <span className="text-xs font-semibold text-white">{m.short}</span>
                </div>
                <span className={`rounded-full border px-2 py-0.2 font-mono text-[10px] font-semibold ${m.pill}`}>
                  {c.wins}/{verdict.totalStocks} won
                </span>
              </div>

              <div className="mt-2.5 grid grid-cols-2 gap-2 font-mono text-xs tabular-nums">
                <div>
                  <div className="font-sans text-[10px] text-slate-500">Usable TVL</div>
                  <div className="font-semibold text-white">{formatUsd(c.usableTvlUsd)}</div>
                </div>
                <div>
                  <div className="font-sans text-[10px] text-slate-500">24h Vol</div>
                  <div className="text-slate-300">{formatUsd(c.usableVolume24hUsd)}</div>
                </div>
              </div>

              <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500">
                <span>
                  Covered {c.covered}/{verdict.totalStocks} ({c.liquid} liq)
                </span>
                {c.weakestPoolTvlUsd !== null && (
                  <span className="font-mono">Min {formatUsd(c.weakestPoolTvlUsd)}</span>
                )}
              </div>

              {c.exclusiveTickers.length > 0 && (
                <div className={`mt-1.5 truncate text-[10px] ${m.text}`}>
                  Only here: <span className="font-mono font-semibold">{c.exclusiveTickers.join(', ')}</span>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* Multi-chain Usable TVL Share Bar */}
      {totalUsableTvl > 0 && (
        <div className="mt-3.5">
          <div className="flex flex-wrap justify-between gap-2 font-mono text-[11px] text-slate-400">
            <span>Single-provider usable TVL split across chains (non-blended)</span>
            <div className="flex flex-wrap gap-3">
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
          <div className="mt-1.5 flex h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            {verdict.chainsRanked
              .filter((c) => c.usableTvlUsd > 0)
              .map((c) => {
                const pct = (c.usableTvlUsd / totalUsableTvl) * 100
                return (
                  <div
                    key={c.chainId}
                    className={chainMeta(c.chainId).bar}
                    style={{ width: `${pct}%` }}
                  />
                )
              })}
          </div>
        </div>
      )}
    </section>
  )
}
