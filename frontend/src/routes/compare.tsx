import { useState, type ReactNode } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { chain, sortChainIds, swapStatusLabel } from '~/lib/chains'
import { formatUsd } from '~/lib/format'
import { issuerName } from '~/lib/issuers'
import { activeChains, deepestChain, marketQuery, type MarketIndex, type MarketStock } from '~/lib/market'
import { buildSeoHead, faqJsonLd, seoUsd } from '~/lib/seo'
import { StockAvatar } from '~/components/chips/Badges'
import { listJoin, pct, StatusPill } from '~/components/ui/primitives'

interface CompareSearch {
  chains?: string
}

const MAX = 5

function parseChains(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const ids = v
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[a-z0-9-]+$/.test(s))
  return ids.length ? [...new Set(ids)].slice(0, MAX).join(',') : undefined
}

function defaultPick(index: MarketIndex): string[] {
  return [...activeChains(index)].sort((a, b) => b.tvl - a.tvl).slice(0, 3).map((c) => c.id)
}

function resolvePick(index: MarketIndex, raw?: string): string[] {
  const live = new Set(activeChains(index).map((c) => c.id))
  const ids = (raw ?? '').split(',').filter((id) => live.has(id))
  return sortChainIds(ids.length >= 2 ? ids : defaultPick(index))
}

function topStocks(index: MarketIndex, n: number): MarketStock[] {
  return [...index.stocks].sort((a, b) => b.tvl - a.tvl).slice(0, n)
}

function compareFaq(index: MarketIndex) {
  const chains = activeChains(index)
  const ids = chains.map((c) => c.id)
  const top = topStocks(index, 10)
  const wins: Record<string, string[]> = {}
  for (const s of top) {
    const d = deepestChain(s, ids)
    if (d.best) (wins[d.best] ??= []).push(s.ticker)
  }
  const ranked = Object.entries(wins).sort((a, b) => b[1].length - a[1].length)
  const tvl = chains.reduce((s, c) => s + c.tvl, 0)
  const byTurnover = [...chains].filter((c) => c.tvl > 0).sort((a, b) => b.vol / b.tvl - a.vol / a.tvl)
  return [
    {
      q: 'Which chain is deepest for the largest tokenized stocks?',
      a: ranked.length
        ? `Of the 10 largest tokenized stocks by liquidity, ${listJoin(ranked.map(([id, t]) => `${chain(id).name} is deepest for ${t.length} (${t.join(', ')})`))}.`
        : 'No chain holds pools for the largest stocks yet.',
    },
    {
      q: 'Which chain has the most active tokenized stock trading?',
      a: byTurnover[0]
        ? `${chain(byTurnover[0].id).name}: its pools traded ${(byTurnover[0].vol / byTurnover[0].tvl).toFixed(2)}× their liquidity in the last 24 hours (${seoUsd(byTurnover[0].vol)} on ${seoUsd(byTurnover[0].tvl)}). Across all ${chains.length} chains, ${seoUsd(tvl)} of liquidity sits in tokenized-stock pools.`
        : 'Not enough data yet.',
    },
  ]
}

export const Route = createFileRoute('/compare')({
  validateSearch: (s: Record<string, unknown>): CompareSearch => ({ chains: parseChains(s.chains) }),
  loader: async ({ context }) => {
    await context.queryClient.ensureQueryData(marketQuery)
  },
  head: ({ match }) => {
    const index = match.context.queryClient.getQueryData(marketQuery.queryKey)
    return buildSeoHead({
      title: 'Compare chains for tokenized stocks: liquidity, volume and issuers',
      description: index
        ? `Put up to five chains side by side: TVL, 24h volume, turnover, pools, issuers and which chain is deepest for each large stock. ${compareFaq(index)[0].a}`
        : 'Put up to five chains side by side: TVL, 24h volume, turnover, pools, issuers and which chain is deepest for each stock.',
      path: '/compare',
      breadcrumbs: [{ name: 'Compare chains', path: '/compare' }],
      jsonLd: index ? [faqJsonLd(compareFaq(index))] : undefined,
    })
  },
  component: ComparePage,
})

function Bar({ value, max, color }: { value: number; max: number; color: string }) {
  return (
    <div className="mt-2 h-[5px] overflow-hidden rounded-full bg-row">
      <div className="h-full" style={{ width: `${max > 0 ? (value / max) * 100 : 0}%`, background: color }} />
    </div>
  )
}

function ComparePage() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: '/compare' })
  const { data: index } = useQuery(marketQuery)
  const [hint, setHint] = useState('')
  if (!index) return null

  const chains = activeChains(index)
  const pick = resolvePick(index, search.chains)
  const n = pick.length
  const set = (ids: string[]) => {
    setHint('')
    void navigate({ search: { chains: sortChainIds(ids).join(',') }, replace: true, resetScroll: false })
  }
  const toggle = (id: string) => {
    const on = pick.includes(id)
    if (on && n <= 2) return setHint('Keep at least two chains to compare.')
    if (!on && n >= MAX) return setHint(`Compare up to ${MAX} chains at once.`)
    set(on ? pick.filter((x) => x !== id) : [...pick, id])
  }

  const byId = Object.fromEntries(chains.map((c) => [c.id, c]))
  const totalTvl = chains.reduce((s, c) => s + c.tvl, 0)
  const totalVol = chains.reduce((s, c) => s + c.vol, 0)
  const totalPools = chains.reduce((s, c) => s + c.pools, 0)

  const top = topStocks(index, 10)
  const deep = top.map((s) => ({ s, d: deepestChain(s, pick) }))
  const deepIn = (id: string) => deep.filter((x) => x.d.best === id).map((x) => x.s.ticker)

  const issuersOn = (id: string) => {
    const m = new Map<string, number>()
    for (const s of index.stocks) for (const v of s.venues) if (v.chain === id && v.tvl > 0) m.set(v.issuer, (m.get(v.issuer) ?? 0) + v.tvl)
    const pooled = [...m.entries()].sort((a, b) => b[1] - a[1])
    const poolless = index.issuers.filter((i) => i.chains.includes(id) && !m.has(i.id) && i.deployments > 0).map((i) => i.id)
    return { pooled, poolless }
  }

  const evm = chains.filter((c) => chain(c.id).vm === 'EVM').map((c) => c.id).slice(0, MAX)
  const presets: Array<[string, string[]]> = [
    ['Top 3 by TVL', defaultPick(index)],
    [chains.length <= MAX ? `All ${chains.length}` : `Top ${MAX}`, [...chains].sort((a, b) => b.tvl - a.tvl).slice(0, MAX).map((c) => c.id)],
    ['EVM only', evm],
  ]

  type Row = { l: string; d: string; cells: ReactNode[] }
  const numRow = (l: string, d: string, get: (id: string) => number, fmt: (v: number) => string, sub: (v: number, id: string) => string): Row => {
    const vals = pick.map(get)
    const max = Math.max(...vals)
    return {
      l,
      d,
      cells: pick.map((id, i) => {
        const v = vals[i]
        const m = chain(id)
        const best = v === max && max > 0
        return (
          <>
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="num text-[17px] font-semibold tracking-[-0.01em]">{fmt(v)}</span>
              {best && (
                <span className="rounded border px-[5px] text-[11px] font-medium leading-[17px]" style={{ color: m.light, borderColor: m.tintLine }}>
                  Highest
                </span>
              )}
            </div>
            <Bar value={v} max={max} color={m.color} />
            <div className="num mt-1.5 truncate text-xs text-muted">{sub(v, id)}</div>
          </>
        )
      }),
    }
  }

  const rows: Row[] = [
    numRow('TVL', 'Pool liquidity in USD', (id) => byId[id]?.tvl ?? 0, (v) => formatUsd(v), (v) => `${pct(v, totalTvl)} of all chains`),
    numRow('24h volume', 'Rolling 24 hours, in USD', (id) => byId[id]?.vol ?? 0, (v) => formatUsd(v), (v) => `${pct(v, totalVol)} of all chains`),
    numRow(
      'Turnover',
      '24h volume ÷ TVL',
      (id) => (byId[id]?.tvl ? byId[id].vol / byId[id].tvl : 0),
      (v) => `${v.toFixed(2)}×`,
      (v) => (v >= 1 ? 'Volume exceeds liquidity' : 'Less volume than liquidity'),
    ),
    numRow('Pools', 'Pools holding a stock token', (id) => byId[id]?.pools ?? 0, (v) => v.toLocaleString('en-US'), (v) => `${pct(v, totalPools)} of all pools`),
    numRow(
      'Deepest chain for',
      'Of the 10 largest stocks, among the chains picked',
      (id) => deepIn(id).length,
      (v) => `${v} ${v === 1 ? 'stock' : 'stocks'}`,
      (v, id) => (v ? deepIn(id).join(', ') : 'None of them'),
    ),
    {
      l: 'Issuers with pools',
      d: 'TVL of each issuer’s tokens',
      cells: pick.map((id) => {
        const { pooled, poolless } = issuersOn(id)
        return (
          <ul className="m-0 list-none p-0">
            {pooled.map(([iss, v]) => (
              <li key={iss} className="flex justify-between gap-2 py-0.5 text-[13px]">
                <Link to="/issuers/$id" params={{ id: iss }} className="text-ink no-underline hover:underline">
                  {issuerName(iss)}
                </Link>
                <span className="num text-dim">{formatUsd(v)}</span>
              </li>
            ))}
            {poolless.map((iss) => (
              <li key={iss} className="flex justify-between gap-2 py-0.5 text-[13px] text-muted">
                <span>{issuerName(iss)}</span>
                <span>No pools</span>
              </li>
            ))}
          </ul>
        )
      }),
    },
    { l: 'Wallet', d: 'What you sign with', cells: pick.map((id) => <span className="text-[13px]">{chain(id).wallet}</span>) },
    { l: 'Trade route', d: 'How a swap is filled', cells: pick.map((id) => <span className="text-[13px]">{chain(id).route}</span>) },
    { l: 'Quote asset', d: 'Stablecoin you pay with', cells: pick.map((id) => <span className="text-[13px]">{chain(id).stable}</span>) },
    {
      l: 'Swaps on Stocks 0nchain',
      d: 'What the Trade page does',
      cells: pick.map((id) => {
        const st = swapStatusLabel(id)
        const m = chain(id)
        return (
          <>
            <StatusPill tone={st.tone}>{st.label}</StatusPill>
            <div className="mt-1.5 text-xs text-muted">
              {m.swap === 'uniswap' ? 'Official Uniswap contracts' : m.swap === 'jupiter' ? 'Estimate here, sign in Jupiter' : 'Listed for research'}
            </div>
          </>
        )
      }),
    },
  ]

  const wins = pick.map((id) => ({ id, count: deepIn(id).length })).sort((a, b) => b.count - a.count)
  const colWidth = `${Math.floor(100 / (n + 1))}%`

  return (
    <div className="flex flex-col gap-5 pb-10">
      <div>
        <h1 className="m-0 text-[26px] font-semibold leading-tight tracking-[-0.02em] sm:text-[28px]">Compare chains</h1>
        <p className="m-0 mt-1.5 text-dim">Put two to five chains side by side: liquidity, activity, issuers, and which chain is deepest for each stock.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Chains to compare" className="flex flex-wrap gap-2">
          {chains.map((c) => {
            const m = chain(c.id)
            const on = pick.includes(c.id)
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(c.id)}
                className="flex h-9 items-center gap-[7px] rounded-full border px-3.5 text-[13px] font-medium"
                style={on ? { background: m.tint, borderColor: m.tintLine, color: m.light } : { borderColor: '#232A35', color: '#A3ADBB' }}
              >
                <span className="h-2 w-2 rounded-full" style={{ background: m.color, opacity: on ? 1 : 0.6 }} />
                {m.short}
              </button>
            )
          })}
        </div>
        <span aria-hidden="true" className="mx-1.5 hidden h-[22px] w-px bg-edge sm:block" />
        <span className="text-xs text-muted">Presets</span>
        {presets.map(([label, ids]) => {
          const on = ids.length === n && ids.every((id) => pick.includes(id))
          return (
            <button
              key={label}
              type="button"
              aria-pressed={on}
              onClick={() => set(ids)}
              className={`h-[30px] rounded-[7px] border bg-transparent px-2.5 text-xs font-medium ${on ? 'border-focus text-ink' : 'border-edge text-dim hover:border-focus'}`}
            >
              {label}
            </button>
          )
        })}
        <span role="status" className="ml-1 text-xs text-warn">
          {hint}
        </span>
      </div>

      <section aria-labelledby="glance-h" className="overflow-hidden rounded-xl border border-line bg-surface">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pb-3 pt-[18px] sm:px-5">
          <h2 id="glance-h" className="m-0 text-base font-semibold">
            At a glance
          </h2>
          <span className="text-xs text-muted">Bars compare the chains picked · TVL and volume from DEX Screener</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] table-fixed border-collapse text-left sm:min-w-[720px]">
            <colgroup>
              <col className="w-[128px] sm:w-[200px]" />
              {pick.map((id) => (
                <col key={id} style={{ width: colWidth }} />
              ))}
            </colgroup>
            <thead>
              <tr className="border-t border-row">
                <th scope="col" className="sticky left-0 z-[1] bg-surface px-3 py-3.5 text-xs font-medium text-muted sm:px-5">
                  Metric
                </th>
                {pick.map((id) => {
                  const m = chain(id)
                  return (
                    <th
                      key={id}
                      scope="col"
                      className="py-3 pl-5 pr-3 font-normal"
                      style={{ boxShadow: `inset 1px 0 0 #1A1F28, inset 0 3px 0 ${m.color}` }}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: m.color }} />
                        <Link to="/chains/$slug" params={{ slug: id }} className="whitespace-nowrap text-[15px] font-semibold text-ink no-underline hover:underline">
                          {m.short}
                        </Link>
                        <span className="text-[11px] text-muted">{m.vm}</span>
                        <button
                          type="button"
                          onClick={() => toggle(id)}
                          aria-label={`Remove ${m.name}`}
                          className="ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-md border-0 bg-transparent text-muted hover:bg-raised hover:text-ink"
                        >
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path d="M6 6l12 12M18 6L6 18" />
                          </svg>
                        </button>
                      </span>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.l} className="border-t border-row align-top hover:bg-hover/40">
                  <th scope="row" className="sticky left-0 z-[1] bg-surface px-3 py-3.5 text-left font-normal sm:px-5">
                    <div className="text-[13px] font-medium text-ink">{r.l}</div>
                    <div className="mt-0.5 text-xs text-muted">{r.d}</div>
                  </th>
                  {r.cells.map((cell, i) => (
                    <td key={pick[i]} className="min-w-0 px-5 py-3.5 shadow-[inset_1px_0_0_#1A1F28]">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="sbs-h" className="overflow-hidden rounded-xl border border-line bg-surface">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pb-1.5 pt-[18px] sm:px-5">
          <h2 id="sbs-h" className="m-0 text-base font-semibold">
            Stock by stock: where is each one deepest?
          </h2>
          <span className="text-xs text-muted">TVL per chain, all issuers added up · 10 largest stocks</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3.5 pt-2 text-[13px] text-dim sm:px-5">
          <span>Deepest for</span>
          {wins.map((w) => {
            const m = chain(w.id)
            return (
              <span
                key={w.id}
                className="inline-flex h-[26px] items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium"
                style={{ background: m.tint, borderColor: m.tintLine, color: m.light }}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: m.color }} />
                {m.short} <span className="num text-ink">{w.count}</span>
              </span>
            )
          })}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left">
            <thead>
              <tr className="border-t border-row text-xs text-muted">
                <th scope="col" className="py-2.5 pl-5 pr-3 font-medium">Stock</th>
                {pick.map((id) => (
                  <th key={id} scope="col" className="px-3 py-2.5 font-medium">
                    <span className="flex items-center gap-1.5">
                      <span className="h-[7px] w-[7px] rounded-full" style={{ background: chain(id).color }} />
                      {chain(id).short}
                    </span>
                  </th>
                ))}
                <th scope="col" className="px-3 py-2.5 font-medium">Deepest</th>
                <th scope="col" className="py-2.5 pl-3 pr-5 text-right font-medium" title="Deepest chain’s TVL divided by the next one">
                  Lead
                </th>
              </tr>
            </thead>
            <tbody>
              {deep.map(({ s, d }) => {
                const vals = pick.map((id) => d.by[id] ?? 0)
                const max = Math.max(...vals)
                const bm = d.best ? chain(d.best) : null
                return (
                  <tr key={s.ticker} className="border-t border-row hover:bg-hover">
                    <th scope="row" className="py-2.5 pl-5 pr-3 text-left font-normal">
                      <span className="flex min-w-0 items-center gap-3">
                        <StockAvatar ticker={s.ticker} logoUrl={s.logo} size="sm" />
                        <span className="min-w-0">
                          <Link to="/stocks/$ticker" params={{ ticker: s.ticker }} className="block font-semibold text-ink no-underline hover:underline">
                            {s.ticker}
                          </Link>
                          <span className="block max-w-[200px] truncate text-xs text-muted">{s.name}</span>
                        </span>
                      </span>
                    </th>
                    {pick.map((id, i) => {
                      const v = vals[i]
                      const best = id === d.best && v > 0
                      const m = chain(id)
                      return (
                        <td key={id} className="px-3 py-2.5">
                          <div className="rounded-md px-2 py-1.5" style={best ? { background: m.tint } : undefined}>
                            <div className={`num text-[13px] ${best ? 'font-semibold' : ''}`} style={{ color: best ? m.light : v > 0 ? '#E8ECF1' : '#5C6675' }}>
                              {v > 0 ? formatUsd(v) : '—'}
                            </div>
                            <div className="mt-[5px] h-1 overflow-hidden rounded-sm bg-row">
                              <div className="h-full" style={{ width: `${max > 0 ? (v / max) * 100 : 0}%`, background: m.color }} />
                            </div>
                          </div>
                        </td>
                      )
                    })}
                    <td className="px-3 py-2.5">
                      {bm ? (
                        <span
                          className="inline-flex h-[22px] items-center gap-1.5 rounded-full border px-2 text-xs font-medium"
                          style={{ background: bm.tint, borderColor: bm.tintLine, color: bm.light }}
                        >
                          <span className="h-1.5 w-1.5 rounded-full" style={{ background: bm.color }} />
                          {bm.short}
                        </span>
                      ) : (
                        <span className="text-xs text-muted">None</span>
                      )}
                    </td>
                    <td className="num py-2.5 pl-3 pr-5 text-right text-[13px] text-dim">
                      {!d.best ? '—' : d.lead ? `${d.lead.toFixed(1)}×` : 'Only one'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="m-0 border-t border-row px-4 py-3 text-xs text-muted sm:px-5">
          Each issuer’s token is a separate asset. A chain’s TVL for a stock adds up every issuer’s pools for that stock on that chain.
        </p>
      </section>

      <section aria-labelledby="cfaq-h" className="rounded-xl border border-line bg-surface px-4 py-5 sm:px-6">
        <h2 id="cfaq-h" className="m-0 text-base font-semibold">
          Chains compared: quick answers
        </h2>
        <dl className="m-0 mt-4 grid gap-4 md:grid-cols-2">
          {compareFaq(index).map((f) => (
            <div key={f.q}>
              <dt className="text-[13px] font-semibold">{f.q}</dt>
              <dd className="m-0 mt-1 text-[13px] leading-relaxed text-dim">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  )
}
