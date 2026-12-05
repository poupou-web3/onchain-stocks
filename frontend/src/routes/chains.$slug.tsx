import { useState } from 'react'
import { createFileRoute, Link, notFound } from '@tanstack/react-router'
import { ExternalLink, Layers, Shield, Zap } from 'lucide-react'
import { ApiHttpError, fetchChainDetail } from '~/lib/api'
import { formatFeePips, formatMultiplier, formatPct, formatPrice, formatUsd } from '~/lib/format'
import { buildSeoHead } from '~/lib/seo'
import { ChainBadge, DividendChip, PairCategoryBadge } from '~/components/chips/Badges'

export const Route = createFileRoute('/chains/$slug')({
  loader: async ({ params }) => {
    try {
      return await fetchChainDetail(params.slug)
    } catch (error) {
      if (error instanceof ApiHttpError && error.status === 404) throw notFound()
      throw error
    }
  },
  head: ({ loaderData, params }) => {
    const name = loaderData?.chain.name || params.slug
    return buildSeoHead({
      title: `${name} Tokenized Stocks — Liquidity, Pools & Architecture`,
      description: `Live tokenized stocks directory on ${name}: ${loaderData?.chain.unique_pairs ?? 0} observed pairs, ${formatUsd(loaderData?.chain.all_tvl_usd ?? 0)} TVL, sequencing, bridging, and token standard breakdown.`,
      path: `/chains/${params.slug}`,
    })
  },
  component: ChainDetailPage,
})

function ChainDetailPage() {
  const { chain, deployments, top_pools } = Route.useLoaderData()
  const [tab, setTab] = useState<'tokens' | 'pools'>('tokens')
  const [onlyLiquid, setOnlyLiquid] = useState(true)

  const filteredTokens = onlyLiquid
    ? deployments.filter((d) => d.observed_pool_count > 0 || (d.raw_total_supply ?? 0) > 0)
    : deployments

  return (
    <div className="space-y-6">
      {/* Chain Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { slug: 'base', label: 'Base (8453)' },
              { slug: 'robinhood', label: 'Robinhood (4663)' },
              { slug: 'solana', label: 'Solana' },
              { slug: 'ethereum', label: 'Ethereum (1)' },
              { slug: 'bsc', label: 'BNB Chain (56)' },
              { slug: 'xlayer', label: 'X Layer (196)' },
              { slug: 'ink', label: 'Ink (57073)' },
              { slug: 'hyperevm', label: 'HyperEVM (999)' },
              { slug: 'ton', label: 'TON' },
            ] as const
          ).map((c) => (
            <Link
              key={c.slug}
              to="/chains/$slug"
              params={{ slug: c.slug }}
              className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                chain.id === c.slug
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-800 bg-[#101822] text-slate-400 hover:text-white'
              }`}
            >
              {c.label}
            </Link>
          ))}
        </div>

        <div className="flex items-center gap-3 text-xs">
          <a
            href={chain.explorer_base_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-sky-300 hover:underline"
          >
            Explorer <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <a
            href={chain.docs_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-emerald-300 hover:underline"
          >
            Official Docs <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {/* Hero Stats */}
      <section className="rounded-2xl border border-slate-800 bg-[#101822] p-5">
        <div className="flex flex-wrap items-center gap-3">
          <ChainBadge chainId={chain.id} />
          <h1 className="text-2xl font-bold text-white">{chain.name}</h1>
          {chain.evm_chain_id && (
            <span className="font-mono text-xs text-slate-400">EVM Chain ID {chain.evm_chain_id}</span>
          )}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Kpi label="All-Pool TVL" value={formatUsd(chain.all_tvl_usd)} />
          <Kpi
            label={`${chain.canonical_stablecoin_symbol} Stable TVL`}
            value={formatUsd(chain.stable_tvl_usd)}
          />
          <Kpi label="24h DEX Vol" value={formatUsd(chain.all_volume_24h_usd)} />
          <Kpi label="Observed Pairs" value={String(chain.unique_pairs)} />
          <Kpi
            label="Active / Catalog"
            value={`${chain.tokens_with_pools} / ${chain.catalog_entries}`}
          />
          <Kpi label="Top-5 Vol Share" value={formatPct(chain.top5_volume_share, 1)} />
        </div>

        {/* Architecture cards */}
        <div className="mt-5 grid gap-3 md:grid-cols-2 lg:grid-cols-4">
          <ArchCard icon={Layers} title="Token Standard" body={chain.token_standard_summary} />
          <ArchCard icon={Zap} title="Sequencing & MEV" body={chain.sequencing_summary} />
          <ArchCard icon={Shield} title="Governance" body={chain.governance_summary} />
          <ArchCard icon={ExternalLink} title="Bridging & Settlement" body={chain.bridge_summary} />
        </div>
      </section>

      {/* Tabs: Tokens vs Top Pools */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setTab('tokens')}
              className={`rounded-xl border px-4 py-2 text-xs font-semibold ${
                tab === 'tokens'
                  ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                  : 'border-slate-800 bg-[#101822] text-slate-400'
              }`}
            >
              Token Deployments ({filteredTokens.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('pools')}
              className={`rounded-xl border px-4 py-2 text-xs font-semibold ${
                tab === 'pools'
                  ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                  : 'border-slate-800 bg-[#101822] text-slate-400'
              }`}
            >
              Top Observed Pools ({top_pools.length})
            </button>
          </div>

          {tab === 'tokens' && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                checked={onlyLiquid}
                onChange={(e) => setOnlyLiquid(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900"
              />
              Hide zero-supply & zero-pool catalog entries
            </label>
          )}
        </div>

        {tab === 'tokens' ? (
          <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#101822]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-[#0d141c] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3">Token</th>
                  <th className="px-3 py-3">Issuer</th>
                  <th className="px-3 py-3">Dividends</th>
                  <th className="px-3 py-3 text-right">Multiplier</th>
                  <th className="px-3 py-3 text-right">All-Pool TVL</th>
                  <th className="px-3 py-3 text-right">24h DEX Vol</th>
                  <th className="px-3 py-3 text-right">Pairs</th>
                  <th className="px-4 py-3 text-right">Implied MCap</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredTokens.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-800/30">
                    <td className="px-4 py-2.5">
                      <Link
                        to="/stocks/$ticker"
                        params={{ ticker: d.ticker }}
                        className="font-mono font-bold text-white hover:text-emerald-300"
                      >
                        {d.token_symbol}
                      </Link>
                      <div className="max-w-[200px] truncate text-[11px] text-slate-400">
                        {d.token_name}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-slate-300">{d.issuer_name}</td>
                    <td className="px-3 py-2.5">
                      <DividendChip mode={d.dividend_mode} label={d.dividend_chip_label} compact />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-300">
                      {formatMultiplier(d.ui_multiplier)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-white">
                      {formatUsd(d.all_tvl_usd)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200">
                      {formatUsd(d.all_volume_24h_usd)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-400">
                      {d.observed_pool_count}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-300">
                      {formatUsd(d.implied_market_cap_usd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#101822]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-[#0d141c] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3">Pair</th>
                  <th className="px-3 py-3">Venue</th>
                  <th className="px-3 py-3">Category</th>
                  <th className="px-3 py-3 text-right" title="Observed pool fee. Get a quote for execution cost.">Pool Fee</th>
                  <th className="px-3 py-3 text-right">Spot Price</th>
                  <th className="px-3 py-3 text-right">TVL</th>
                  <th className="px-3 py-3 text-right">24h Vol</th>
                  <th className="px-4 py-3 text-right">Link</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {top_pools.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-800/30">
                    <td className="px-4 py-2.5 font-mono font-bold text-white">
                      {p.base_token_symbol} / {p.quote_token_symbol}
                    </td>
                    <td className="px-3 py-2.5 capitalize text-slate-300">
                      {p.dex_id} {p.labels.join(' ')}
                    </td>
                    <td className="px-3 py-2.5">
                      <PairCategoryBadge
                        category={p.pair_category}
                        stableSymbol={p.stablecoin_symbol}
                      />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-300">
                      {formatFeePips(p.fee_pips, p.fee_is_dynamic)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200">
                      {formatPrice(p.price_usd)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-white">
                      {formatUsd(p.tvl_usd)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200">
                      {formatUsd(p.volume_24h_usd)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <a
                        href={p.pair_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sky-300 hover:underline"
                      >
                        {p.pair_url.includes('geckoterminal.com')
                          ? 'GeckoTerminal'
                          : 'DEX Screener'}
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-800/80 bg-[#0b1117] px-3 py-2.5">
      <div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div>
      <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-white">{value}</div>
    </div>
  )
}

function ArchCard({
  icon: Icon,
  title,
  body,
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  body: string
}) {
  return (
    <div className="rounded-xl border border-slate-800/80 bg-[#0b1117] p-3.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
        <Icon className="h-3.5 w-3.5 text-emerald-400" />
        {title}
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{body}</p>
    </div>
  )
}
