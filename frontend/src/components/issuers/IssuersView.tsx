import { Link } from '@tanstack/react-router'
import type { IssuerRecord } from '~/lib/types'
import { chain, sortChainIds } from '~/lib/chains'
import { formatPrice, formatUsd, plural } from '~/lib/format'
import { accessLabel, dividendShort, issuerName, issuerRank } from '~/lib/issuers'
import { issuerTotals, type MarketIndex, type MarketStock } from '~/lib/market'
import { ArrowUpRightIcon, ChainDot, ChainLabel, listJoin, Monogram, pct, SegmentStrip } from '~/components/ui/primitives'

/* ------------------------------------------------------------------ */
/* Facts shared by the page, its FAQ and its JSON-LD                   */
/* ------------------------------------------------------------------ */

export interface IssuerRow {
  id: string
  name: string
  record: IssuerRecord | null
  tvl: number
  vol: number
  byChain: Array<{ id: string; tvl: number; vol: number }>
  liveStocks: number
  deployments: number
  chainsListed: string[]
  example: string | null
  dividendMode: string
  terminated: boolean
}

function exampleSymbol(stocks: MarketStock[], issuer: string): string | null {
  const tsla = stocks.find((s) => s.ticker === 'TSLA')?.venues.find((v) => v.issuer === issuer)
  if (tsla) return tsla.symbol
  let best: { symbol: string; tvl: number } | null = null
  for (const s of stocks) for (const v of s.venues) if (v.issuer === issuer && (!best || v.tvl > best.tvl)) best = v
  return best?.symbol ?? null
}

export function issuerRows(index: MarketIndex, records: IssuerRecord[]): IssuerRow[] {
  const totals = issuerTotals(index.stocks)
  const ids = new Set([...index.issuers.map((i) => i.id), ...Object.keys(totals)])
  return [...ids]
    .map((id): IssuerRow => {
      const t = totals[id]
      const mi = index.issuers.find((i) => i.id === id)
      const record = records.find((r) => r.id === id) ?? null
      return {
        id,
        name: issuerName(id, record?.name ?? mi?.name),
        record,
        tvl: t?.tvl ?? 0,
        vol: t?.vol ?? 0,
        byChain: sortChainIds(Object.keys(t?.byChain ?? {}))
          .map((c) => ({ id: c, ...t!.byChain[c] }))
          .filter((c) => c.tvl > 0)
          .sort((a, b) => b.tvl - a.tvl),
        liveStocks: t?.liveStocks ?? 0,
        deployments: mi?.deployments ?? record?.active_deployments_count ?? 0,
        chainsListed: sortChainIds(mi?.chains ?? record?.chains_active ?? []),
        example: exampleSymbol(index.stocks, id),
        dividendMode: mi?.dividendMode ?? record?.dividend_mode ?? '',
        terminated: (mi?.status ?? record?.status) === 'terminated',
      }
    })
    .filter((r) => !r.terminated || r.tvl > 0)
    .sort((a, b) => b.tvl - a.tvl || issuerRank(a.id) - issuerRank(b.id))
}

export function issuersFaq(rows: IssuerRow[]): Array<{ q: string; a: string }> {
  const live = rows.filter((r) => r.tvl > 0)
  const reinvest = rows.filter((r) => r.dividendMode && r.dividendMode !== 'cash_stablecoin_kyc' && r.dividendMode !== 'terminated')
  const cash = rows.filter((r) => r.dividendMode === 'cash_stablecoin_kyc')
  const total = live.reduce((s, r) => s + r.tvl, 0)
  return [
    {
      q: 'Who issues tokenized stocks?',
      a: `${rows.length} issuers: ${listJoin(rows.map((r) => r.name))}. ${live[0] ? `${live[0].name} has the most DEX liquidity, ${formatUsd(live[0].tvl)} (${pct(live[0].tvl, total, 0)} of the total).` : ''}`,
    },
    {
      q: 'Do tokenized stocks pay dividends?',
      a: `${reinvest.length ? `${listJoin(reinvest.map((r) => r.name))} reinvest dividends: a balance multiplier grows each holding, so the token tracks total return.` : ''}${cash.length ? ` ${listJoin(cash.map((r) => r.name))} pays dividends in cash, in USD+, to KYC-approved wallets.` : ''}`.trim(),
    },
    {
      q: 'Do I need KYC to buy tokenized stocks?',
      a: 'Not to swap in a DEX pool: that needs only a wallet. Minting and redeeming with the issuer usually needs KYC, and issuers exclude some countries, the US included for several of them. Each issuer’s terms say who is eligible.',
    },
    {
      q: 'Are two tokens of the same stock interchangeable?',
      a: 'No. Each issuer’s token is a separate asset with its own legal claim, custody and pools. TSLAon (Ondo) and TSLAx (xStocks) both track Tesla but trade in different pools at slightly different prices.',
    },
  ]
}

export function issuerFaq(row: IssuerRow): Array<{ q: string; a: string }> {
  const r = row.record
  const out: Array<{ q: string; a: string }> = []
  if (r?.legal_claim_type) out.push({ q: `What do ${row.name} token holders own?`, a: `${r.legal_claim_type}.${r.custodian ? ` Custody: ${r.custodian}.` : ''}`.replace('..', '.') })
  if (r) {
    out.push({
      q: `Who can mint and redeem ${row.name} tokens?`,
      a: `${accessLabel(r.primary_access_type)}${r.primary_min_usd != null ? `, minimum ${formatUsd(r.primary_min_usd, false)}` : ''}. ${r.buying_minting_summary || ''}`.trim(),
    })
  }
  if (r?.dividend_details) out.push({ q: `How does ${row.name} handle dividends?`, a: r.dividend_details })
  out.push({
    q: `Where do ${row.name} tokens trade?`,
    a: row.byChain.length
      ? `In DEX pools on ${listJoin(row.byChain.map((c) => chain(c.id).name))}, holding ${formatUsd(row.tvl)} of liquidity across ${plural(row.liveStocks, 'stock')}.`
      : `${row.name} tokens have no DEX pools. You mint and redeem through ${row.name} directly.`,
  })
  return out
}

/* ------------------------------------------------------------------ */
/* View                                                                */
/* ------------------------------------------------------------------ */

const EXPLAINERS = [
  {
    t: 'An issuer wraps a real share',
    d: 'The issuer holds the stock, or a claim on it, and mints a token that follows its price. Each issuer’s token is a separate asset: TSLAon and TSLAx both track Tesla but trade in different pools.',
  },
  {
    t: 'Mint and redeem hold the price',
    d: 'Eligible holders can create new tokens or cash them in through the issuer. That arbitrage pulls pool prices back to the stock. While US markets are closed it pauses, so pool prices can drift.',
  },
  {
    t: 'Dividends become more tokens',
    d: 'Most issuers reinvest dividends: a balance multiplier grows your holding, so the token tracks total return. Dinari pays dividends in cash, in USD+.',
  },
  {
    t: 'Trading needs a wallet, minting needs KYC',
    d: 'Swapping in a DEX pool needs a wallet, not an account. Minting and redeeming with the issuer usually needs KYC, and issuers exclude some countries. Each issuer’s terms say who is eligible.',
  },
]

function bps(v: number | null | undefined) {
  if (v == null) return null
  return v === 0 ? 'None' : `${(v / 100).toFixed(2)}%`
}

export function IssuersView({ index, records, id }: { index: MarketIndex; records: IssuerRecord[]; id: string }) {
  const rows = issuerRows(index, records)
  const sel = rows.find((r) => r.id === id) ?? rows[0]
  if (!sel) return null
  const scale = Math.max(1, ...rows.flatMap((r) => r.byChain.map((c) => c.tvl)))
  const totalTvl = rows.reduce((s, r) => s + r.tvl, 0)
  const totalVol = rows.reduce((s, r) => s + r.vol, 0)

  const showcase = index.stocks.find((s) => s.ticker === 'TSLA') ?? [...index.stocks].sort((a, b) => b.tvl - a.tvl)[0]
  const showcaseVenues = (showcase?.venues ?? []).filter((v) => v.tvl > 0).slice(0, 6)
  const issuersInShowcase = new Set(showcaseVenues.map((v) => v.issuer)).size

  const top10 = [...index.stocks].sort((a, b) => b.tvl - a.tvl).slice(0, 10)
  const issues = (s: MarketStock) => s.venues.some((v) => v.issuer === sel.id)
  const deepestFor = top10.filter((s) => s.venues[0]?.issuer === sel.id)
  const r = sel.record
  const hasPools = sel.byChain.length > 0
  const maxChain = Math.max(1, ...sel.byChain.map((c) => c.tvl))
  const docs = r?.source_links[0]

  const standards = (() => {
    const chains = hasPools ? sel.byChain.map((c) => c.id) : sel.chainsListed
    const evm = chains.filter((c) => chain(c).vm === 'EVM').map((c) => chain(c).short)
    const parts: string[] = []
    if (evm.length) parts.push(`ERC-20 on ${listJoin(evm)}`)
    if (chains.includes('solana')) parts.push('SPL token on Solana')
    if (chains.includes('hedera') && !evm.includes('Hedera')) parts.push('HTS token on Hedera')
    return parts.join(' · ') || null
  })()

  const facts: Array<[string, string | null, boolean?]> = [
    ['Token format', sel.example ? `${sel.example}${showcase && sel.example.startsWith(showcase.ticker) ? ` for ${showcase.name}` : ''}` : null, true],
    ['Token standard', standards],
    ['What you hold', r?.legal_claim_type ?? null],
    ['Backing and custody', r?.custodian ?? null],
    ['Dividends', r?.dividend_chip_label || (sel.dividendMode ? dividendShort(sel.dividendMode) : null)],
    ['Mint and redeem', r ? `${accessLabel(r.primary_access_type)}${r.primary_min_usd != null ? `, minimum ${formatUsd(r.primary_min_usd, false)}` : ''}` : null],
    ['Issuer fees', r && (r.creation_fee_bps != null || r.redemption_fee_bps != null) ? `Mint ${bps(r.creation_fee_bps) ?? 'not published'} · redeem ${bps(r.redemption_fee_bps) ?? 'not published'}` : null],
    ['Who can hold', r?.geographic_restrictions ?? null],
    ['Trading hours', r?.trading_hours_summary ?? null],
    ['Share lending', r?.share_lending_policy ?? null],
    ['Where it trades', hasPools ? `DEX pools on ${listJoin(sel.byChain.map((c) => chain(c.id).name))}` : 'No DEX pools'],
    ['Limitations', r?.material_limitations ?? null],
  ]

  const kpis = hasPools
    ? [
        { l: 'TVL', v: formatUsd(sel.tvl), s: `${pct(sel.tvl, totalTvl)} of all issuers` },
        { l: '24h volume', v: formatUsd(sel.vol), s: `${pct(sel.vol, totalVol)} of all issuers` },
        { l: 'Turnover', v: sel.tvl > 0 ? `${(sel.vol / sel.tvl).toFixed(2)}×` : '—', s: '24h volume ÷ TVL' },
        { l: 'Chains with pools', v: String(sel.byChain.length), s: sel.byChain.map((c) => chain(c.id).short).join(', ') },
        { l: 'Stocks with liquidity', v: String(sel.liveStocks), s: 'At least one DEX pool' },
      ]
    : [
        { l: 'TVL', v: '—', s: 'No DEX pools' },
        { l: '24h volume', v: '—', s: 'No DEX pools' },
        { l: sel.chainsListed.length === 1 ? 'Chain' : 'Chains', v: sel.chainsListed.map((c) => chain(c).short).join(', ') || '—', s: 'Where tokens live' },
        { l: 'Tokens', v: sel.deployments.toLocaleString('en-US'), s: 'Mint and redeem only' },
      ]

  return (
    <div className="flex flex-col gap-5 pb-10">
      <div>
        <h1 className="m-0 text-[26px] font-semibold leading-tight tracking-[-0.02em] sm:text-[28px]">Issuers</h1>
        <p className="m-0 mt-1.5 max-w-[760px] text-dim">
          A tokenized stock is a token an issuer creates to track a real share. {rows.length} issuers make them today, each with its own token,
          rules and pools. Here is what that means, and how they differ.
        </p>
      </div>

      <section aria-label="How tokenized stocks work" className="flex flex-wrap items-stretch gap-4">
        <ol className="m-0 grid min-w-0 flex-[999_1_640px] list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2">
          {EXPLAINERS.map((e, i) => (
            <li key={e.t} className="rounded-xl border border-line bg-surface px-[18px] py-4">
              <div className="flex items-center gap-2.5">
                <span aria-hidden="true" className="grid h-[26px] w-[26px] place-items-center rounded-[7px] border border-[#262D39] bg-[#1A1F29] text-xs font-semibold text-mono">
                  {i + 1}
                </span>
                <h2 className="m-0 text-[15px] font-semibold">{e.t}</h2>
              </div>
              <p className="m-0 mt-2.5 text-[13px] leading-[1.55] text-dim">{e.d}</p>
            </li>
          ))}
        </ol>

        {showcase && showcaseVenues.length > 0 && (
          <div className="min-w-0 flex-[1_1_360px] rounded-xl border border-line bg-surface px-[18px] py-4">
            <h2 className="m-0 text-[15px] font-semibold">
              {showcase.name.split(/[ ,]/)[0]}, {issuersInShowcase} {issuersInShowcase === 1 ? 'way' : 'ways'}
            </h2>
            <p className="m-0 mb-2.5 mt-1 text-[13px] text-dim">
              Same stock, {showcaseVenues.length} separate tokens. Price and depth differ by issuer and chain.
            </p>
            <table className="w-full border-collapse text-[13px]">
              <caption className="sr-only">{showcase.ticker} tokens by issuer and chain</caption>
              <tbody>
                {showcaseVenues.map((v) => (
                  <tr key={`${v.issuer}-${v.chain}-${v.address}`} className="border-t border-row">
                    <th scope="row" className="w-[84px] py-2 pr-2 text-left font-mono text-xs font-normal text-ink">
                      {v.symbol}
                    </th>
                    <td className="py-2 pr-2">
                      <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                        <span className="font-medium">{issuerName(v.issuer)}</span>
                        <ChainDot id={v.chain} size={6} />
                        <span style={{ color: chain(v.chain).light }}>{chain(v.chain).short}</span>
                      </span>
                    </td>
                    <td className="num py-2 pr-2 text-right">{formatPrice(v.price)}</td>
                    <td className="num py-2 text-right text-dim">{formatUsd(v.tvl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Link to="/stocks/$ticker" params={{ ticker: showcase.ticker }} className="mt-2.5 inline-block text-[13px] font-medium text-ink no-underline hover:underline">
              See where to trade {showcase.ticker} →
            </Link>
          </div>
        )}
      </section>

      {/* All issuers */}
      <section aria-labelledby="all-h" className="overflow-hidden rounded-xl border border-line bg-surface">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pb-2 pt-4 sm:px-5">
          <h2 id="all-h" className="m-0 text-base font-semibold">
            All issuers
          </h2>
          <span className="text-xs text-muted">Pick one to see its details</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-t border-row text-xs text-muted">
                <th scope="col" className="py-2.5 pl-5 pr-3 font-medium">Issuer</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Chains with pools</th>
                <th scope="col" className="px-3 py-2.5 font-medium">TVL by chain · shared scale</th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium text-ink">TVL ↓</th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">24h volume</th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">Stocks with liquidity</th>
                <th scope="col" className="py-2.5 pl-3 pr-5 font-medium">Dividends</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const on = row.id === sel.id
                const pools = row.byChain.length > 0
                return (
                  <tr
                    key={row.id}
                    className={`border-t border-row ${on ? 'bg-selected' : 'hover:bg-hover'}`}
                    style={on ? { boxShadow: 'inset 2px 0 0 #E8ECF1' } : undefined}
                  >
                    <th scope="row" className="py-3 pl-5 pr-3 text-left font-normal">
                      <Link
                        to="/issuers/$id"
                        params={{ id: row.id }}
                        aria-current={on ? 'page' : undefined}
                        resetScroll={false}
                        className="flex min-w-0 items-center gap-2.5 text-ink no-underline"
                      >
                        <Monogram text={row.name.slice(0, 2).toUpperCase()} size={32} />
                        <span className="min-w-0">
                          <span className="block font-semibold hover:underline">{row.name}</span>
                          <span className="block font-mono text-xs text-muted">{pools && row.example ? `e.g. ${row.example}` : 'No DEX token'}</span>
                        </span>
                      </Link>
                    </th>
                    <td className="px-3 py-3">
                      <span className="flex flex-wrap gap-x-2.5 gap-y-1 text-xs">
                        {(pools ? row.byChain.map((c) => c.id) : row.chainsListed).map((c) => (
                          <ChainLabel key={c} id={c} />
                        ))}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      {pools ? (
                        <SegmentStrip segments={row.byChain.map((c) => ({ id: c.id, value: c.tvl }))} scale={scale} height={8} />
                      ) : (
                        <span className="text-xs text-muted">No DEX pools · mint and redeem only</span>
                      )}
                    </td>
                    <td className="num px-3 py-3 text-right font-medium">{pools ? formatUsd(row.tvl) : '—'}</td>
                    <td className="num px-3 py-3 text-right text-dim">{pools ? formatUsd(row.vol) : '—'}</td>
                    <td className="num px-3 py-3 text-right text-dim">
                      {pools ? row.liveStocks : `${row.deployments.toLocaleString('en-US')} tokens`}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-[13px] text-dim">{row.dividendMode ? dividendShort(row.dividendMode) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="m-0 border-t border-row px-4 py-3 text-xs text-muted sm:px-5">
          The scale is shared, so strips compare across issuers. A pool pairing two stock tokens counts for both issuers.
        </p>
      </section>

      {/* Selected issuer */}
      <section aria-labelledby="issuer-h" className="overflow-hidden rounded-xl border border-line bg-surface">
        <div className="flex flex-wrap items-center gap-3.5 border-b border-row px-4 py-5 sm:px-6">
          <Monogram text={sel.name.slice(0, 2).toUpperCase()} size={48} />
          <div className="min-w-0 flex-[1_1_260px]">
            <h2 id="issuer-h" className="m-0 text-[22px] font-semibold leading-tight tracking-[-0.01em]">
              {sel.name}
            </h2>
            <p className="m-0 mt-1 flex flex-wrap gap-2 text-xs text-muted">
              {r?.legal_entity && <span>{r.legal_entity}</span>}
              {r?.legal_entity && <span aria-hidden="true">·</span>}
              <span>
                {hasPools
                  ? `${sel.byChain.length} ${sel.byChain.length === 1 ? 'chain' : 'chains'} · ${plural(sel.liveStocks, 'stock')} with liquidity`
                  : `${sel.deployments.toLocaleString('en-US')} tokens · mint and redeem only`}
              </span>
            </p>
          </div>
          {docs && (
            <a
              href={docs.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-9 items-center gap-1.5 rounded-lg border border-strong px-3.5 text-[13px] font-medium text-ink no-underline hover:border-focus"
            >
              {sel.name} docs
              <ArrowUpRightIcon />
            </a>
          )}
          <Link
            to="/"
            search={{ issuer: sel.id }}
            className="flex h-9 items-center rounded-lg bg-ink px-4 text-[13px] font-semibold text-canvas no-underline hover:bg-white"
          >
            See {sel.name} tokens in Explorer
          </Link>
        </div>

        {r?.status === 'terminated' && r.termination_notice && (
          <p className="m-0 border-b border-row bg-warn-bg px-6 py-3 text-[13px] text-warn-soft">{r.termination_notice}</p>
        )}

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
          <div className="min-w-0 flex-[1_1_520px] px-4 py-5 sm:px-6">
            <h3 className="m-0 mb-1 text-sm font-semibold">Token facts</h3>
            <p className="m-0 mb-3 text-xs text-muted">From {sel.name}’s own documentation. Check the source before you rely on it.</p>
            <dl className="m-0 grid grid-cols-[minmax(110px,170px)_minmax(0,1fr)] text-[13px]">
              {facts
                .filter(([, v]) => v)
                .map(([k, v, mono]) => (
                  <div key={k} className="contents">
                    <dt className="border-t border-row py-[9px] pr-3 text-muted">{k}</dt>
                    <dd className={`m-0 border-t border-row py-[9px] ${mono ? 'font-mono text-xs' : ''}`}>{v}</dd>
                  </div>
                ))}
            </dl>
            {r && r.source_links.length > 0 && (
              <p className="m-0 mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                <span className="text-muted">Sources:</span>
                {r.source_links.map((s) => (
                  <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-dim no-underline hover:text-ink">
                    {s.label}
                    <ArrowUpRightIcon size={11} />
                  </a>
                ))}
              </p>
            )}
          </div>

          <div className="min-w-0 flex-[1_1_420px] px-4 py-5 shadow-[inset_0_1px_0_#1A1F28] sm:px-6 lg:shadow-[inset_1px_0_0_#1A1F28]">
            <h3 className="m-0 mb-2.5 text-sm font-semibold">By chain</h3>
            {hasPools ? (
              <table className="w-full border-collapse text-left text-[13px]">
                <thead>
                  <tr className="text-xs text-muted">
                    <th scope="col" className="py-1.5 pr-3 font-medium">Chain</th>
                    <th scope="col" className="px-3 py-1.5 font-medium">TVL</th>
                    <th scope="col" className="px-3 py-1.5 text-right font-medium">24h vol</th>
                    <th scope="col" className="py-1.5 pl-3 text-right font-medium">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {sel.byChain.map((c) => (
                    <tr key={c.id} className="border-t border-row">
                      <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                        <Link to="/chains/$slug" params={{ slug: c.id }} className="flex items-center gap-2 text-ink no-underline hover:underline">
                          <ChainDot id={c.id} size={8} />
                          {chain(c.id).short}
                        </Link>
                      </th>
                      <td className="px-3 py-2.5">
                        <span className="flex items-center gap-2">
                          <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-row">
                            <span className="block h-full" style={{ width: `${(c.tvl / maxChain) * 100}%`, background: chain(c.id).color }} />
                          </span>
                          <span className="num w-[60px] text-right">{formatUsd(c.tvl)}</span>
                        </span>
                      </td>
                      <td className="num px-3 py-2.5 text-right text-dim">{formatUsd(c.vol)}</td>
                      <td className="num py-2.5 pl-3 text-right text-dim">{pct(c.tvl, sel.tvl)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="m-0 flex items-start gap-2.5 rounded-lg border border-dashed border-strong px-4 py-3.5 text-[13px] text-dim">
                {sel.chainsListed[0] && <span className="mt-1.5 shrink-0"><ChainDot id={sel.chainsListed[0]} size={8} /></span>}
                <span>
                  {sel.deployments.toLocaleString('en-US')} tokens
                  {sel.chainsListed.length ? ` on ${listJoin(sel.chainsListed.map((c) => chain(c).short))}` : ''}, no DEX pools. You mint and
                  redeem through {sel.name} only{sel.dividendMode === 'cash_stablecoin_kyc' ? ', after KYC' : ''}, so there is no on-chain price
                  to compare or route to.
                </span>
              </p>
            )}

            <h3 className="m-0 mb-2.5 mt-[22px] text-sm font-semibold">Among the 10 largest stocks</h3>
            <p className="num m-0 mb-2.5 text-xs text-dim">
              {hasPools
                ? `Issues ${top10.filter(issues).length} of 10 · deepest venue for ${deepestFor.length ? listJoin(deepestFor.map((s) => s.ticker)) : 'none of them'}`
                : 'No DEX pools, so none of them trade here'}
            </p>
            <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
              {top10.map((s) => {
                const has = issues(s)
                const best = s.venues[0]?.issuer === sel.id
                return (
                  <li key={s.ticker}>
                    <Link
                      to="/stocks/$ticker"
                      params={{ ticker: s.ticker }}
                      title={best ? `${sel.name} has the most liquidity for ${s.ticker}` : has ? `${sel.name} issues ${s.ticker}` : `${sel.name} does not issue ${s.ticker}`}
                      className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] border px-[9px] text-xs font-semibold no-underline ${
                        best ? 'border-focus bg-chip text-ink' : has ? 'border-strong text-ink' : 'border-dashed border-strong text-muted'
                      }`}
                    >
                      {s.ticker}
                      {best && <span className="text-[11px] font-medium text-dim">deepest</span>}
                      <span className="sr-only">{best ? '(deepest venue)' : has ? '(issued)' : '(not issued)'}</span>
                    </Link>
                  </li>
                )
              })}
            </ul>
            <div aria-hidden="true" className="mt-2.5 flex flex-wrap gap-3.5 text-xs text-muted">
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-3.5 rounded-[3px] border border-focus bg-chip" />
                Deepest venue
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-3.5 rounded-[3px] border border-strong" />
                Issued
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-3.5 rounded-[3px] border border-dashed border-strong" />
                Not issued
              </span>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}

export function FaqSection({ title, items }: { title: string; items: Array<{ q: string; a: string }> }) {
  return (
    <section aria-labelledby="faq-h" className="mb-10 rounded-xl border border-line bg-surface px-4 py-5 sm:px-6">
      <h2 id="faq-h" className="m-0 text-base font-semibold">
        {title}
      </h2>
      <dl className="m-0 mt-4 grid gap-4 md:grid-cols-2">
        {items.map((f) => (
          <div key={f.q}>
            <dt className="text-[13px] font-semibold">{f.q}</dt>
            <dd className="m-0 mt-1 text-[13px] leading-relaxed text-dim">{f.a}</dd>
          </div>
        ))}
      </dl>
      <p className="m-0 mt-4 text-xs text-muted">
        <Link to="/methodology" className="text-dim hover:text-ink">
          How StockChain collects and checks these numbers
        </Link>
      </p>
    </section>
  )
}
