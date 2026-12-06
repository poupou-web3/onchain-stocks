import { useMemo, useState } from 'react'
import { createFileRoute, Link, notFound } from '@tanstack/react-router'
import { ExternalLink, Layers, Search, Shield, Zap } from 'lucide-react'
import { ApiHttpError, fetchChainDetail } from '~/lib/api'
import { formatFeePips, formatMultiplier, formatPct, formatPrice, formatUsd } from '~/lib/format'
import { buildSeoHead } from '~/lib/seo'
import { chainMeta, DividendChip, PairCategoryBadge, shortProviderName } from '~/components/chips/Badges'

const CHAIN_SLUGS = [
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
] as const
const PAGE_STEP = 50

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
  const [tab, setTab] = useState<'tokens' | 'pools' | 'architecture'>('tokens')
  const [onlyLiquid, setOnlyLiquid] = useState(true)
  const [query, setQuery] = useState('')
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP)

  const m = chainMeta(chain.id)

  const filteredTokens = useMemo(() => {
    const q = query.trim().toLowerCase()
    return deployments.filter((d) => {
      if (onlyLiquid && d.observed_pool_count === 0 && (d.raw_total_supply ?? 0) <= 0) {
        return false
      }
      if (!q) return true
      return (
        d.ticker.toLowerCase().includes(q) ||
        d.token_symbol.toLowerCase().includes(q) ||
        d.token_name.toLowerCase().includes(q) ||
        d.issuer_name.toLowerCase().includes(q)
      )
    })
  }, [deployments, onlyLiquid, query])

  const filteredPools = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return top_pools
    return top_pools.filter(
      (p) =>
        p.base_token_symbol.toLowerCase().includes(q) ||
        p.quote_token_symbol.toLowerCase().includes(q) ||
        p.dex_id.toLowerCase().includes(q),
    )
  }, [top_pools, query])

  const visibleTokens = filteredTokens.slice(0, visibleCount)
  const visiblePools = filteredPools.slice(0, visibleCount)

  return (
    <div className="space-y-4">
      {/* Chain Switcher + External Links */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {CHAIN_SLUGS.map((slug) => {
            const cm = chainMeta(slug)
            const active = chain.id === slug
            return (
              <Link
                key={slug}
                to="/chains/$slug"
                params={{ slug }}
                onClick={() => {
                  setQuery('')
                  setVisibleCount(PAGE_STEP)
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                    : 'border-slate-800/80 bg-[#101822] text-slate-400 hover:border-slate-700 hover:text-white'
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${cm.dot}`} />
                {cm.short}
              </Link>
            )
          })}
        </div>

        <div className="flex items-center gap-3 text-xs">
          <a
            href={chain.explorer_base_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-sky-300 hover:underline"
          >
            Explorer <ExternalLink className="h-3 w-3" />
          </a>
          <a
            href={chain.docs_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-slate-400 hover:text-white hover:underline"
          >
            Docs <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>

      {/* Compact Chain Summary Strip (no duplicate chain badge + no 4-card wall above the fold) */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#101822] p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`h-2.5 w-2.5 rounded-full ${m.dot}`} />
            <h1 className="text-lg font-bold text-white sm:text-xl">{chain.name}</h1>
            <span className="font-mono text-xs text-slate-400">
              {chain.canonical_stablecoin_symbol}
              {chain.evm_chain_id ? ` · Chain ${chain.evm_chain_id}` : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-xs tabular-nums">
            <StatInline label="TVL" value={formatUsd(chain.all_tvl_usd)} />
            <StatInline
              label={`${chain.canonical_stablecoin_symbol} TVL`}
              value={formatUsd(chain.stable_tvl_usd)}
            />
            <StatInline label="24h Vol" value={formatUsd(chain.all_volume_24h_usd)} accent />
            <StatInline label="Pairs" value={String(chain.unique_pairs)} />
            <StatInline
              label="Active"
              value={`${chain.tokens_with_pools}/${chain.catalog_entries}`}
            />
            <StatInline label="Top-5 Vol" value={formatPct(chain.top5_volume_share, 0)} />
          </div>
        </div>
      </section>

      {/* Tabbed Directory: Tokens · Top Pools · Architecture */}
      <section className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#101822]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 pt-2">
          <div className="flex items-center gap-1">
            {(
              [
                { key: 'tokens', label: `Tokens (${filteredTokens.length})` },
                { key: 'pools', label: `Top Pools (${filteredPools.length})` },
                { key: 'architecture', label: 'Architecture' },
              ] as const
            ).map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => {
                  setTab(t.key)
                  setVisibleCount(PAGE_STEP)
                }}
                className={`border-b-2 px-3 py-2 text-xs font-medium transition ${
                  tab === t.key
                    ? 'border-emerald-400 text-white'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab !== 'architecture' && (
            <div className="flex flex-wrap items-center gap-2 pb-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setVisibleCount(PAGE_STEP)
                  }}
                  placeholder="Filter…"
                  className="h-7 w-40 rounded-lg border border-slate-800 bg-[#0b1117] pl-7 pr-2.5 text-xs text-white placeholder-slate-500 outline-none focus:border-slate-600"
                />
              </div>
              {tab === 'tokens' && (
                <button
                  type="button"
                  onClick={() => {
                    setOnlyLiquid((v) => !v)
                    setVisibleCount(PAGE_STEP)
                  }}
                  className={`h-7 rounded-lg border px-2.5 text-[11px] font-medium transition ${
                    onlyLiquid
                      ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300'
                      : 'border-slate-800 bg-[#0b1117] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Active Only
                </button>
              )}
            </div>
          )}
        </div>

        {tab === 'tokens' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/70 bg-[#0d141c] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-2.5">Token</th>
                  <th className="px-3 py-2.5">Provider</th>
                  <th className="px-3 py-2.5">Dividends</th>
                  <th className="px-3 py-2.5 text-right">Mult</th>
                  <th className="px-3 py-2.5 text-right">TVL</th>
                  <th className="px-3 py-2.5 text-right">24h Vol</th>
                  <th className="px-3 py-2.5 text-right">Pools</th>
                  <th className="px-4 py-2.5 text-right">MCap</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {visibleTokens.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-800/25">
                    <td className="px-4 py-2.5">
                      <Link
                        to="/stocks/$ticker"
                        params={{ ticker: d.ticker }}
                        className="font-mono font-bold text-white hover:text-emerald-300"
                      >
                        {d.token_symbol}
                      </Link>
                      <div className="max-w-[180px] truncate text-[11px] text-slate-500">
                        {d.token_name}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-slate-300">
                      {shortProviderName(d.issuer_id, d.issuer_name)}
                    </td>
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
            {filteredTokens.length > visibleTokens.length && (
              <div className="border-t border-slate-800/60 p-3 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleCount((n) => n + PAGE_STEP)}
                  className="rounded-lg border border-slate-800 bg-[#0b1117] px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white"
                >
                  Show more ({filteredTokens.length - visibleTokens.length} remaining)
                </button>
              </div>
            )}
          </div>
        )}

        {tab === 'pools' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/70 bg-[#0d141c] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-2.5">Pair</th>
                  <th className="px-3 py-2.5">Venue</th>
                  <th className="px-3 py-2.5">Category</th>
                  <th className="px-3 py-2.5 text-right">Fee</th>
                  <th className="px-3 py-2.5 text-right">Spot</th>
                  <th className="px-3 py-2.5 text-right">TVL</th>
                  <th className="px-3 py-2.5 text-right">24h Vol</th>
                  <th className="px-4 py-2.5 text-right">Link</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {visiblePools.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-800/25">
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
                        className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                      >
                        {p.pair_url.includes('geckoterminal.com')
                          ? 'GeckoTerminal'
                          : p.pair_url.includes('hashscan.io')
                            ? 'HashScan'
                            : 'DEX Screener'}{' '}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredPools.length > visiblePools.length && (
              <div className="border-t border-slate-800/60 p-3 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleCount((n) => n + PAGE_STEP)}
                  className="rounded-lg border border-slate-800 bg-[#0b1117] px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white"
                >
                  Show more ({filteredPools.length - visiblePools.length} remaining)
                </button>
              </div>
            )}
          </div>
        )}

        {tab === 'architecture' && (
          <div className="grid divide-y divide-slate-800/60 md:grid-cols-2 md:divide-y-0 md:divide-x">
            <div className="divide-y divide-slate-800/60">
              <ArchRow icon={Layers} title="Token Standard" body={chain.token_standard_summary} />
              <ArchRow icon={Zap} title="Sequencing & MEV" body={chain.sequencing_summary} />
            </div>
            <div className="divide-y divide-slate-800/60">
              <ArchRow icon={Shield} title="Governance" body={chain.governance_summary} />
              <ArchRow icon={ExternalLink} title="Bridging & Settlement" body={chain.bridge_summary} />
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

function StatInline({
  label,
  value,
  accent = false,
}: {
  label: string
  value: string
  accent?: boolean
}) {
  return (
    <div>
      <span className="font-sans text-[10px] uppercase tracking-wider text-slate-500 mr-1.5">
        {label}
      </span>
      <span className={`font-semibold ${accent ? 'text-emerald-300' : 'text-white'}`}>{value}</span>
    </div>
  )
}

function ArchRow({
  icon: Icon,
  title,
  body,
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  body: string
}) {
  return (
    <div className="p-4">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
        <Icon className="h-3.5 w-3.5 text-emerald-400" />
        {title}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-slate-400">{body}</p>
    </div>
  )
}
