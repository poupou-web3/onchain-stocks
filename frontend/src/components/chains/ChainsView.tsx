import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { chain, swapStatusLabel } from '~/lib/chains'
import { formatFeePips, formatUsd, plural } from '~/lib/format'
import { issuerName, issuerRank } from '~/lib/issuers'
import { activeChains, tvlByChain, type MarketIndex, type MarketStock } from '~/lib/market'
import type { ChainProfile } from '~/lib/chainProfile'
import { StockAvatar } from '~/components/chips/Badges'
import {
  ArrowUpRightIcon,
  ChainBars,
  ChainSlotDots,
  CompareIcon,
  InfoIcon,
  listJoin,
  PageHeader,
  pct,
  StatusPill,
} from '~/components/ui/primitives'

const PAGE = 25

export interface ChainFacts {
  slug: string
  name: string
  tvl: number
  vol: number
  pools: number
  rank: number
  chainCount: number
  totalTvl: number
  totalVol: number
  totalPools: number
  issuers: Array<{ id: string; tvl: number; vol: number; symbol: string; stocks: number }>
  stocks: Array<{ stock: MarketStock; here: number; total: number; rank: number; chainsWith: number }>
  deepestFor: number
  faq: Array<{ q: string; a: string }>
}

export function chainFacts(index: MarketIndex, slug: string): ChainFacts | null {
  const chains = activeChains(index)
  const c = chains.find((x) => x.id === slug) ?? index.chains.find((x) => x.id === slug)
  if (!c) return null
  const m = chain(slug)
  const totalTvl = chains.reduce((s, x) => s + x.tvl, 0)
  const totalVol = chains.reduce((s, x) => s + x.vol, 0)
  const totalPools = chains.reduce((s, x) => s + x.pools, 0)
  const byTvl = [...chains].sort((a, b) => b.tvl - a.tvl)
  const rank = byTvl.findIndex((x) => x.id === slug) + 1 || chains.length + 1

  const iss = new Map<string, { id: string; tvl: number; vol: number; symbol: string; best: number; stocks: number }>()
  const stocks: ChainFacts['stocks'] = []
  for (const s of index.stocks) {
    const by = tvlByChain(s)
    const here = by[slug] ?? 0
    for (const v of s.venues) {
      if (v.chain !== slug || !(v.tvl > 0)) continue
      const e = iss.get(v.issuer) ?? { id: v.issuer, tvl: 0, vol: 0, symbol: v.symbol, best: 0, stocks: 0 }
      e.tvl += v.tvl
      e.vol += v.vol
      e.stocks += 1
      if (v.tvl > e.best) {
        e.best = v.tvl
        e.symbol = v.symbol
      }
      iss.set(v.issuer, e)
    }
    if (here > 0) {
      const values = Object.values(by).filter((x) => x > 0)
      stocks.push({
        stock: s,
        here,
        total: values.reduce((a, b) => a + b, 0),
        rank: 1 + values.filter((x) => x > here).length,
        chainsWith: values.length,
      })
    }
  }
  stocks.sort((a, b) => b.here - a.here)
  const issuers = [...iss.values()].sort((a, b) => b.tvl - a.tvl || issuerRank(a.id) - issuerRank(b.id))
  const deepestFor = stocks.filter((s) => s.rank === 1).length

  const faq: ChainFacts['faq'] = [
    {
      q: `How much tokenized stock liquidity is on ${m.name}?`,
      a: `${formatUsd(c.tvl)} across ${c.pools.toLocaleString('en-US')} pools, ${pct(c.tvl, totalTvl)} of the tokenized-stock liquidity StockChain tracks. That ranks ${m.name} #${rank} of ${chains.length} chains. Its pools traded ${formatUsd(c.vol)} in the last 24 hours.`,
    },
  ]
  if (issuers.length > 0) {
    faq.push({
      q: `Which issuers have tokenized stocks on ${m.name}?`,
      a: `${listJoin(issuers.map((i) => issuerName(i.id)))} have tokens with DEX pools on ${m.name}. ${issuerName(issuers[0].id)} holds the most liquidity there (${formatUsd(issuers[0].tvl)}).`,
    })
  }
  if (stocks.length > 0) {
    faq.push({
      q: `Which tokenized stocks are most liquid on ${m.name}?`,
      a: `${listJoin(stocks.slice(0, 3).map((s) => `${s.stock.ticker} (${formatUsd(s.here)})`))}. ${m.name} is the deepest chain for ${deepestFor} of the ${stocks.length} stocks it lists with pools.`,
    })
  }
  faq.push({
    q: `How do I trade tokenized stocks on ${m.name}?`,
    a:
      m.swap === 'uniswap'
        ? `Connect any EVM wallet. StockChain quotes Uniswap v4, v3 and v2 pools and you sign the swap through the official Universal Router, paying in ${m.stable} or another listed token.`
        : m.swap === 'jupiter'
          ? `Use ${m.wallet}. StockChain ranks every Solana venue and opens Jupiter with the pair selected; Jupiter routes across all Solana pools.`
          : `StockChain lists ${m.name} for research. Trade through ${m.route} in ${m.wallet}.`,
  })

  return {
    slug,
    name: m.name,
    tvl: c.tvl,
    vol: c.vol,
    pools: c.pools,
    rank,
    chainCount: chains.length,
    totalTvl,
    totalVol,
    totalPools,
    issuers,
    stocks,
    deepestFor,
    faq,
  }
}

function ShareStrip({ field, chains, selected, total }: { field: 'tvl' | 'vol'; chains: MarketIndex['chains']; selected: string; total: number }) {
  return (
    <span className="flex h-3 gap-0.5 overflow-hidden rounded-[3px]">
      {chains.map((c) => (
        <span
          key={c.id}
          title={`${chain(c.id).short} · ${formatUsd(c[field])} · ${pct(c[field], total)}`}
          className="block h-3 min-w-[3px]"
          style={{ flex: `${c[field]} 1 0`, background: chain(c.id).color, opacity: c.id === selected ? 1 : 0.3 }}
        />
      ))}
    </span>
  )
}

export function ChainsView({ index, slug, profile }: { index: MarketIndex; slug: string; profile: ChainProfile | null }) {
  const [shown, setShown] = useState(PAGE)
  const chains = activeChains(index)
  const facts = chainFacts(index, slug)
  const m = chain(slug)
  if (!facts) return null

  const chainIds = chains.map((c) => c.id)
  const status = swapStatusLabel(slug)
  const issMax = Math.max(1, ...facts.issuers.map((i) => i.tvl))
  const issTotal = facts.issuers.reduce((s, i) => s + i.tvl, 0)
  const top = Math.max(1, facts.stocks[0]?.here ?? 1)
  const other = [...chains].sort((a, b) => b.tvl - a.tvl).find((c) => c.id !== slug)?.id
  // Issuers active here whose tokens have no pool on this chain (e.g. Dinari on Base).
  const poolless = index.issuers.filter((i) => i.chains.includes(slug) && !facts.issuers.some((x) => x.id === i.id) && i.deployments > 0)

  const kpis = [
    { l: 'TVL', v: formatUsd(facts.tvl), s: `${pct(facts.tvl, facts.totalTvl)} of all chains` },
    { l: '24h volume', v: formatUsd(facts.vol), s: `${pct(facts.vol, facts.totalVol)} of all chains` },
    { l: 'Turnover', v: facts.tvl > 0 ? `${(facts.vol / facts.tvl).toFixed(2)}×` : '—', s: '24h volume ÷ TVL' },
    { l: 'Pools', v: facts.pools.toLocaleString('en-US'), s: `${pct(facts.pools, facts.totalPools)} of all pools` },
    { l: 'Issuers with pools', v: String(facts.issuers.length), s: facts.issuers.map((i) => issuerName(i.id)).join(', ') || 'None yet' },
  ]

  const statusNote =
    m.swap === 'uniswap'
      ? 'Swaps go through the official Uniswap contracts (Universal Router 2.1.2). Your wallet signs every trade.'
      : m.swap === 'jupiter'
        ? 'StockChain ranks Solana venues and opens Jupiter with the pair selected. You sign in your Solana wallet; StockChain does not sign Solana swaps yet.'
        : `StockChain tracks liquidity on ${m.name} for research. Trade through ${m.route}.`

  return (
    <div className="flex flex-col gap-5 pb-10">
      <PageHeader
        title="Chains"
        intro="Where tokenized-stock liquidity sits. Pick a chain to see its issuers, its stocks and how to trade there."
      >
        <Link
          to="/compare"
          className="flex h-9 items-center gap-2 rounded-lg border border-strong bg-surface px-3.5 text-[13px] font-medium text-ink no-underline hover:border-focus"
        >
          <CompareIcon size={15} />
          Compare chains side by side
        </Link>
      </PageHeader>

      {/* Share of all chains */}
      <section aria-labelledby="share-h" className="flex flex-col gap-3.5 rounded-xl border border-line bg-surface p-4 sm:px-5 sm:py-[18px]">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="share-h" className="m-0 text-sm font-semibold">
            Share of all chains
          </h2>
          <span className="num text-xs text-muted">
            {formatUsd(facts.totalTvl)} TVL · {formatUsd(facts.totalVol)} 24h volume · {facts.totalPools.toLocaleString('en-US')} pools · DEX
            Screener
          </span>
        </div>
        <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-xs text-muted">
          <span>TVL</span>
          <ShareStrip field="tvl" chains={chains} selected={slug} total={facts.totalTvl} />
          <span>24h volume</span>
          <ShareStrip field="vol" chains={chains} selected={slug} total={facts.totalVol} />
        </div>
        <nav aria-label="Chains" className="grid grid-cols-2 gap-2.5 sm:grid-cols-[repeat(auto-fill,minmax(170px,1fr))]">
          {chains.map((c) => {
            const on = c.id === slug
            const cm = chain(c.id)
            return (
              <Link
                key={c.id}
                to="/chains/$slug"
                params={{ slug: c.id }}
                aria-current={on ? 'page' : undefined}
                resetScroll={false}
                className="rounded-[10px] border px-3.5 py-3 text-left text-ink no-underline transition-colors hover:border-focus"
                style={{ borderColor: on ? cm.color : '#1E242E', background: on ? '#141922' : '#0A0C10' }}
              >
                <span className="flex items-center gap-2 text-[13px] font-medium">
                  <span className="h-[9px] w-[9px] rounded-full" style={{ background: cm.color }} />
                  {cm.short}
                  <span className="ml-auto text-[11px] font-medium text-muted">{cm.vm}</span>
                </span>
                <span className="num mt-1.5 block text-lg font-semibold tracking-[-0.01em]">{formatUsd(c.tvl)}</span>
                <span className="num block text-xs text-dim">
                  {pct(c.tvl, facts.totalTvl)} of TVL · {pct(c.vol, facts.totalVol)} of volume
                </span>
              </Link>
            )
          })}
        </nav>
      </section>

      {/* Selected chain */}
      <section aria-labelledby="chain-h" className="overflow-hidden rounded-xl border border-line bg-surface">
        <div className="flex flex-wrap items-center gap-3.5 border-b border-row px-4 py-5 sm:px-6">
          <span
            aria-hidden="true"
            className="grid h-[42px] w-[42px] shrink-0 place-items-center rounded-[10px] border"
            style={{ background: m.tint, borderColor: m.tintLine }}
          >
            <span className="h-3.5 w-3.5 rounded-full" style={{ background: m.color }} />
          </span>
          <div className="min-w-0 flex-[1_1_260px]">
            <h2 id="chain-h" className="m-0 text-[22px] font-semibold leading-tight tracking-[-0.01em]">
              {m.name}
            </h2>
            <p className="m-0 mt-1 flex flex-wrap gap-2 text-xs text-muted">
              <span>{m.vm === 'SVM' ? 'Solana Virtual Machine' : m.vm === 'TVM' ? 'TON Virtual Machine' : 'EVM chain'}</span>
              <span aria-hidden="true">·</span>
              <span>Quotes in {m.stable}</span>
              <span aria-hidden="true">·</span>
              <span>
                #{facts.rank} of {facts.chainCount} chains by TVL
              </span>
            </p>
          </div>
          <Link
            to="/compare"
            search={{ chains: other ? `${slug},${other}` : slug }}
            className="flex h-9 items-center rounded-lg border border-strong px-3.5 text-[13px] font-medium text-ink no-underline hover:border-focus"
          >
            Compare with other chains
          </Link>
          <Link
            to="/trade"
            search={{ chain: slug }}
            className="flex h-9 items-center rounded-lg bg-ink px-4 text-[13px] font-semibold text-canvas no-underline hover:bg-white"
          >
            Trade on {m.short}
          </Link>
        </div>

        <dl className="m-0 grid grid-cols-2 border-b border-row sm:grid-cols-[repeat(auto-fit,minmax(170px,1fr))]">
          {kpis.map((k, i) => (
            <div key={k.l} className={`px-4 py-4 sm:px-6 ${i > 0 ? 'sm:shadow-[inset_1px_0_0_#1A1F28]' : ''}`}>
              <dt className="text-xs text-muted">{k.l}</dt>
              <dd className="num m-0 mt-0.5 text-[22px] font-semibold tracking-[-0.01em]">{k.v}</dd>
              <dd className="num m-0 mt-0.5 text-xs text-dim">{k.s}</dd>
            </div>
          ))}
        </dl>

        <div className="flex flex-wrap">
          <div className="min-w-0 flex-[999_1_560px] px-4 py-5 sm:px-6">
            <h3 className="m-0 mb-2.5 text-sm font-semibold">Issuers on {m.short}</h3>
            {facts.issuers.length === 0 ? (
              <p className="m-0 text-[13px] text-dim">No issuer has a pooled token here yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[13px] sm:min-w-[520px]">
                  <thead>
                    <tr className="text-xs text-muted">
                      <th scope="col" className="py-2 pr-3 font-medium">Issuer</th>
                      <th scope="col" className="hidden px-3 py-2 font-medium sm:table-cell">Largest token</th>
                      <th scope="col" className="px-3 py-2 font-medium">TVL on {m.short}</th>
                      <th scope="col" className="hidden px-3 py-2 text-right font-medium sm:table-cell">24h vol</th>
                      <th scope="col" className="py-2 pl-3 text-right font-medium">Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {facts.issuers.map((i) => (
                      <tr key={i.id} className="border-t border-row">
                        <th scope="row" className="py-[11px] pr-3 text-left font-normal">
                          <Link to="/issuers/$id" params={{ id: i.id }} className="font-semibold text-ink no-underline hover:underline">
                            {issuerName(i.id)}
                          </Link>
                          <span className="block text-xs text-muted sm:ml-2 sm:inline">{plural(i.stocks, 'stock')}</span>
                        </th>
                        <td className="hidden px-3 py-[11px] font-mono text-xs text-dim sm:table-cell">{i.symbol}</td>
                        <td className="px-3 py-[11px]">
                          <span className="flex items-center gap-2.5">
                            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-row">
                              <span className="block h-full" style={{ width: `${(i.tvl / issMax) * 100}%`, background: m.color }} />
                            </span>
                            <span className="num w-16 text-right">{formatUsd(i.tvl)}</span>
                          </span>
                        </td>
                        <td className="num hidden px-3 py-[11px] text-right text-dim sm:table-cell">{formatUsd(i.vol)}</td>
                        <td className="num py-[11px] pl-3 text-right text-dim">{pct(i.tvl, issTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {poolless.map((i) => (
              <p key={i.id} className="m-0 mt-2.5 flex items-start gap-2.5 rounded-lg border border-dashed border-strong px-3.5 py-3 text-[13px] text-dim">
                <span className="mt-0.5 shrink-0">
                  <InfoIcon size={15} />
                </span>
                <span>
                  <Link to="/issuers/$id" params={{ id: i.id }} className="font-medium text-ink no-underline hover:underline">
                    {issuerName(i.id, i.name)}
                  </Link>{' '}
                  also issues {i.deployments.toLocaleString('en-US')} tokens
                  {i.chains.length > 1 ? ` across ${i.chains.length} chains, including ${m.short}` : ` on ${m.short}`}. They have no DEX pools
                  here: you mint and redeem through {issuerName(i.id, i.name)} directly
                  {i.dividendMode === 'cash_stablecoin_kyc' ? ', with KYC' : ''}.
                </span>
              </p>
            ))}
          </div>

          <aside aria-labelledby="how-h" className="flex-[1_1_300px] px-4 py-5 shadow-[inset_0_1px_0_#1A1F28] sm:px-6 lg:shadow-[inset_1px_0_0_#1A1F28]">
            <h3 id="how-h" className="m-0 mb-3 text-sm font-semibold">
              How to trade on {m.short}
            </h3>
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 text-[13px]">
              <dt className="text-muted">Wallet</dt>
              <dd className="m-0 text-right">{m.wallet}</dd>
              <dt className="text-muted">Route</dt>
              <dd className="m-0 text-right">{m.route}</dd>
              <dt className="text-muted">Quote asset</dt>
              <dd className="m-0 text-right">{m.stable}</dd>
              <dt className="text-muted">On StockChain</dt>
              <dd className="m-0 text-right">
                <StatusPill tone={status.tone}>{status.label}</StatusPill>
              </dd>
            </dl>
            <p className="m-0 mt-3.5 text-xs leading-normal text-muted">{statusNote}</p>
          </aside>
        </div>
      </section>

      {/* Stocks on this chain */}
      <section aria-labelledby="stocks-h" className="overflow-hidden rounded-xl border border-line bg-surface">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pb-1.5 pt-[18px] sm:px-6">
          <h2 id="stocks-h" className="m-0 text-base font-semibold">
            Stocks on {m.short}
          </h2>
          <span className="text-xs text-muted">
            Sorted by TVL on {m.short} · the small chart shows each stock on all {chains.length} chains
          </span>
        </div>

        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[900px] border-collapse text-left">
            <thead>
              <tr className="text-xs text-muted">
                <th scope="col" className="py-3 pl-6 pr-3 font-medium">Stock</th>
                <th scope="col" className="px-3 py-3 font-medium text-ink">TVL on {m.short} ↓</th>
                <th scope="col" className="px-3 py-3 font-medium" title="This chain’s TVL divided by the stock’s TVL on every chain">
                  Share of stock’s TVL
                </th>
                <th scope="col" className="px-3 py-3 font-medium">Rank among chains</th>
                <th scope="col" className="px-3 py-3 font-medium">
                  <span className="mb-1 block">All chains</span>
                  <ChainSlotDots chainIds={chainIds} highlight={[slug]} />
                </th>
                <th scope="col" className="py-3 pl-3 pr-6 text-right font-medium">Total TVL</th>
              </tr>
            </thead>
            <tbody>
              {facts.stocks.slice(0, shown).map((r) => {
                const by = tvlByChain(r.stock)
                const share = r.total > 0 ? r.here / r.total : 0
                return (
                  <tr key={r.stock.ticker} className="border-t border-row hover:bg-hover">
                    <th scope="row" className="py-[11px] pl-6 pr-3 text-left font-normal">
                      <span className="flex min-w-0 items-center gap-3">
                        <StockAvatar ticker={r.stock.ticker} logoUrl={r.stock.logo} />
                        <span className="min-w-0">
                          <Link to="/stocks/$ticker" params={{ ticker: r.stock.ticker }} className="block font-semibold text-ink no-underline hover:underline">
                            {r.stock.ticker}
                          </Link>
                          <span className="block max-w-[220px] truncate text-[13px] text-muted">{r.stock.name}</span>
                        </span>
                      </span>
                    </th>
                    <td className="px-3 py-[11px]">
                      <span className="flex items-center gap-2.5">
                        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-row">
                          <span className="block h-full" style={{ width: `${(r.here / top) * 100}%`, background: m.color }} />
                        </span>
                        <span className="num w-16 text-right font-medium">{formatUsd(r.here)}</span>
                      </span>
                    </td>
                    <td className="px-3 py-[11px]">
                      <span className="flex items-center gap-2">
                        <span className="num w-10 text-[13px]">{Math.round(share * 100)}%</span>
                        <span className="h-1 w-14 overflow-hidden rounded-sm bg-line">
                          <span className="block h-full bg-dim" style={{ width: `${share * 100}%` }} />
                        </span>
                      </span>
                    </td>
                    <td className="px-3 py-[11px]">
                      {r.rank === 1 ? (
                        <span
                          className="inline-flex h-[22px] items-center rounded-full border px-2 text-xs font-medium"
                          style={{ borderColor: m.tintLine, background: m.tint, color: m.light }}
                        >
                          Deepest chain
                        </span>
                      ) : (
                        <span className="num text-[13px] text-dim">
                          #{r.rank} of {r.chainsWith}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-[11px]">
                      <ChainBars
                        chainIds={chainIds}
                        values={by}
                        total={r.total}
                        highlight={[slug]}
                        label={`${r.stock.ticker} TVL by chain: ${chainIds
                          .filter((id) => (by[id] ?? 0) > 0)
                          .map((id) => `${chain(id).short} ${formatUsd(by[id])}`)
                          .join(', ')}`}
                      />
                    </td>
                    <td className="num py-[11px] pl-3 pr-6 text-right text-dim">{formatUsd(r.total)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <ul className="m-0 list-none p-0 md:hidden">
          {facts.stocks.slice(0, shown).map((r) => (
            <li key={r.stock.ticker} className="border-t border-row">
              <Link
                to="/stocks/$ticker"
                params={{ ticker: r.stock.ticker }}
                className="flex items-center gap-3 px-4 py-3 text-ink no-underline"
              >
                <StockAvatar ticker={r.stock.ticker} logoUrl={r.stock.logo} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{r.stock.ticker}</span>
                  <span className="block truncate text-xs text-muted">{r.rank === 1 ? 'Deepest chain' : `#${r.rank} of ${r.chainsWith} chains`}</span>
                </span>
                <span className="text-right">
                  <span className="num block font-medium">{formatUsd(r.here)}</span>
                  <span className="num block text-xs text-muted">{pct(r.here, r.total, 0)} of its TVL</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-row px-4 py-3 text-[13px] text-muted sm:px-6">
          <span className="num">
            {Math.min(shown, facts.stocks.length)} of {facts.stocks.length} stocks shown · {m.short} is the deepest chain for {facts.deepestFor} of them
          </span>
          <span className="flex items-center gap-4">
            {shown < facts.stocks.length && (
              <button
                type="button"
                onClick={() => setShown((n) => n + PAGE)}
                className="border-0 bg-transparent p-0 text-[13px] font-medium text-ink"
              >
                Show {Math.min(PAGE, facts.stocks.length - shown)} more
              </button>
            )}
            <Link to="/" search={{ chain: slug }} className="font-medium text-ink no-underline hover:underline">
              Open in Explorer, filtered to {m.short} →
            </Link>
          </span>
        </div>
      </section>

      {/* About the chain */}
      <section aria-labelledby="about-h" className="rounded-xl border border-line bg-surface px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="about-h" className="m-0 text-base font-semibold">
            Tokenized stocks on {m.name}: facts
          </h2>
          {profile && (
            <span className="flex gap-4 text-xs">
              {profile.explorerUrl && (
                <a href={profile.explorerUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-dim no-underline hover:text-ink">
                  Block explorer <ArrowUpRightIcon size={11} />
                </a>
              )}
              {profile.docsUrl && (
                <a href={profile.docsUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-dim no-underline hover:text-ink">
                  Docs <ArrowUpRightIcon size={11} />
                </a>
              )}
            </span>
          )}
        </div>
        <dl className="m-0 mt-4 grid gap-4 md:grid-cols-2">
          {facts.faq.map((f) => (
            <div key={f.q}>
              <dt className="text-[13px] font-semibold">{f.q}</dt>
              <dd className="m-0 mt-1 text-[13px] leading-relaxed text-dim">{f.a}</dd>
            </div>
          ))}
          {profile &&
            (
              [
                ['Token standard', profile.tokenStandard],
                ['Sequencing and MEV', profile.sequencing],
                ['Governance', profile.governance],
                ['Bridging and settlement', profile.bridging],
              ] as const
            )
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k}>
                  <dt className="text-[13px] font-semibold">{k}</dt>
                  <dd className="m-0 mt-1 text-[13px] leading-relaxed text-dim">{v}</dd>
                </div>
              ))}
        </dl>
        {profile && (
          <p className="num m-0 mt-4 text-xs text-muted">
            {profile.catalogEntries.toLocaleString('en-US')} tokens listed for {profile.uniqueUnderlyings.toLocaleString('en-US')} underlyings ·{' '}
            {profile.tokensWithPools} with pools · {profile.stocksOver100k} stocks over $100k in stablecoin pools, {profile.stocksOver1m} over $1M
            {profile.top5VolumeShare != null ? ` · top 5 pools carry ${Math.round(profile.top5VolumeShare * 100)}% of volume` : ''}
          </p>
        )}

        {profile && profile.topPools.length > 0 && (
          <div className="mt-5 overflow-x-auto">
            <h3 className="m-0 mb-2 text-sm font-semibold">Deepest pools on {m.short}</h3>
            <table className="w-full min-w-[560px] border-collapse text-left text-[13px]">
              <thead>
                <tr className="text-xs text-muted">
                  <th scope="col" className="py-2 pr-3 font-medium">Pool</th>
                  <th scope="col" className="px-3 py-2 font-medium">DEX</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Fee</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Liquidity</th>
                  <th scope="col" className="py-2 pl-3 text-right font-medium">24h volume</th>
                </tr>
              </thead>
              <tbody>
                {profile.topPools.map((p) => (
                  <tr key={p.pair} className="border-t border-row">
                    <th scope="row" className="py-2.5 pr-3 text-left font-normal">
                      <a href={p.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-ink no-underline hover:underline">
                        {p.base} / {p.quote}
                        <ArrowUpRightIcon size={11} />
                      </a>
                    </th>
                    <td className="px-3 py-2.5 capitalize text-dim">{p.dex}</td>
                    <td className="num px-3 py-2.5 text-right text-dim">{formatFeePips(p.feePips)}</td>
                    <td className="num px-3 py-2.5 text-right">{formatUsd(p.tvl)}</td>
                    <td className="num py-2.5 pl-3 text-right text-dim">{formatUsd(p.vol)}</td>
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
