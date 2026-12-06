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
  'hedera',
]

export function ProviderChainMatrix({
  venues,
  onSelectVenue,
}: {
  venues: ProviderChainVenue[]
  onSelectVenue?: (venue: ProviderChainVenue) => void
}) {
  if (venues.length === 0) return null

  const presentChains = Array.from(new Set(venues.map((venue) => venue.chain_id))).sort(
    (a, b) =>
      (CHAIN_ORDER.indexOf(a) === -1 ? 99 : CHAIN_ORDER.indexOf(a)) -
      (CHAIN_ORDER.indexOf(b) === -1 ? 99 : CHAIN_ORDER.indexOf(b)),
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
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-400">
            <th className="py-2 pr-3">Provider</th>
            {presentChains.map((cid) => {
              const m = chainMeta(cid)
              return (
                <th key={cid} className="px-2.5 py-2 text-right">
                  <span className="inline-flex items-center gap-1.5">
                    <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                    {m.short}
                  </span>
                </th>
              )
            })}
            <th className="pl-3 py-2 text-right">Home Share</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/50">
          {sortedProviders.map((prov) => {
            const topCell = prov.cells.values().next().value
            const share = topCell?.provider_chain_share
            const topSharePct = share == null ? null : share * 100

            return (
              <tr key={prov.issuerId} className="hover:bg-slate-800/20">
                <td className="py-2.5 pr-3 font-medium text-white whitespace-nowrap">
                  {prov.issuerName}
                </td>
                {presentChains.map((cid) => {
                  const cell = prov.cells.get(cid)
                  const isBest = cell === best && best.all_tvl_usd > 0
                  if (!cell) {
                    return (
                      <td key={cid} className="px-2.5 py-2.5 text-right font-mono text-slate-700">
                        —
                      </td>
                    )
                  }
                  return (
                    <td key={cid} className="px-2.5 py-2 text-right font-mono tabular-nums">
                      <button
                        type="button"
                        onClick={() => onSelectVenue?.(cell)}
                        disabled={!onSelectVenue}
                        className={`inline-block rounded-lg px-2 py-1 text-right transition ${
                          isBest
                            ? 'border border-emerald-500/35 bg-emerald-500/12'
                            : onSelectVenue
                              ? 'hover:bg-slate-800/60'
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
                        <div className="text-[10px] text-slate-500">
                          {cell.observed_pool_count > 0
                            ? `${cell.observed_pool_count}p · ${formatUsd(cell.all_volume_24h_usd)}`
                            : cell.token_symbol}
                        </div>
                      </button>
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
                    <span className="text-slate-500">Catalog</span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
