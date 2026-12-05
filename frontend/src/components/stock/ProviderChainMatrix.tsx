import { Grid3X3 } from 'lucide-react'
import type { ProviderChainVenue } from '~/lib/types'
import { formatUsd } from '~/lib/format'
import { chainMeta, shortProviderName } from '~/components/chips/Badges'

const CHAIN_ORDER = [
  'base',
  'robinhood',
  'solana',
  'ethereum',
  'bsc',
  'xlayer',
  'ink',
  'hyperevm',
  'ton',
]

export function ProviderChainMatrix({
  ticker,
  venues,
}: {
  ticker: string
  venues: ProviderChainVenue[]
}) {
  if (venues.length === 0) return null

  // Collect chains & providers present for this stock
  const presentChains = Array.from(new Set(venues.map((venue) => venue.chain_id))).sort(
    (a, b) => (CHAIN_ORDER.indexOf(a) === -1 ? 99 : CHAIN_ORDER.indexOf(a)) - (CHAIN_ORDER.indexOf(b) === -1 ? 99 : CHAIN_ORDER.indexOf(b)),
  )

  const providers = new Map<
    string,
    {
      issuerId: string
      issuerName: string
      totalTvl: number
      cells: Map<string, ProviderChainVenue>
    }
  >()

  const best = venues[0]
  for (const venue of venues) {
    let prov = providers.get(venue.issuer_id)
    if (!prov) {
      prov = {
        issuerId: venue.issuer_id,
        issuerName: shortProviderName(venue.issuer_id, venue.issuer_name),
        totalTvl: 0,
        cells: new Map(),
      }
      providers.set(venue.issuer_id, prov)
    }
    prov.cells.set(venue.chain_id, venue)
    prov.totalTvl += venue.all_tvl_usd
  }

  const sortedProviders = Array.from(providers.values()).sort(
    (a, b) => b.totalTvl - a.totalTvl || a.issuerName.localeCompare(b.issuerName),
  )

  return (
    <section className="rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-sky-400">
            <Grid3X3 className="h-3.5 w-3.5" />
            Provider × Chain Liquidity Matrix
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Non-blended TVL per single provider on each chain for {ticker} — shows where a multi-chain provider’s liquidity actually concentrates vs fragments.
          </p>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
              <th className="py-2.5 pr-3">Provider</th>
              {presentChains.map((cid) => {
                const m = chainMeta(cid)
                return (
                  <th key={cid} className="px-3 py-2.5 text-right">
                    <span className="inline-flex items-center gap-1.5">
                      <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                      {m.short}
                    </span>
                  </th>
                )
              })}
              <th className="pl-3 py-2.5 text-right">Home Chain Share</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {sortedProviders.map((prov) => {
              const topCell = prov.cells.values().next().value
              const share = topCell?.provider_chain_share
              const topSharePct = share == null ? null : share * 100

              return (
                <tr key={prov.issuerId} className="hover:bg-slate-800/25">
                  <td className="py-2.5 pr-3 font-semibold text-white whitespace-nowrap">
                    {prov.issuerName}
                  </td>
                  {presentChains.map((cid) => {
                    const cell = prov.cells.get(cid)
                    const isBest = cell === best && best.all_tvl_usd > 0
                    if (!cell) {
                      return (
                        <td key={cid} className="px-3 py-2.5 text-right font-mono text-slate-700">
                          —
                        </td>
                      )
                    }
                    return (
                      <td key={cid} className="px-3 py-2.5 text-right font-mono tabular-nums">
                        <div
                          className={`inline-block rounded-lg px-2 py-1 text-right ${
                            isBest
                              ? 'border border-emerald-500/40 bg-emerald-500/15'
                              : ''
                          }`}
                        >
                          <div
                            className={
                              isBest
                                ? 'font-bold text-emerald-200'
                                : cell.all_tvl_usd > 0
                                  ? 'font-semibold text-slate-100'
                                  : 'text-slate-500'
                            }
                          >
                            {cell.all_tvl_usd > 0 ? formatUsd(cell.all_tvl_usd) : 'Catalog'}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {cell.observed_pool_count > 0
                              ? `${formatUsd(cell.all_volume_24h_usd)} vol · ${cell.observed_pool_count}p`
                              : cell.token_symbol}
                          </div>
                        </div>
                      </td>
                    )
                  })}
                  <td className="pl-3 py-2.5 text-right font-mono text-[11px] whitespace-nowrap">
                    {topSharePct !== null && topCell ? (
                      <span
                        className={
                          topSharePct >= 80
                            ? 'text-emerald-300'
                            : topSharePct >= 50
                              ? 'text-amber-300'
                              : 'text-orange-300'
                        }
                      >
                      {topSharePct.toFixed(0)}% {chainMeta(topCell.chain_id).short}
                      </span>
                    ) : (
                      <span className="text-slate-500">Mint / Catalog</span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
