import type { IssuerRecord } from '~/lib/types'
import { chain, sortChainIds } from '~/lib/chains'
import { formatUsd, plural } from '~/lib/format'
import { accessLabel, issuerName, issuerRank } from '~/lib/issuers'
import { issuerTotals, type MarketIndex, type MarketStock } from '~/lib/market'
import { listJoin, pct } from '~/components/ui/primitives'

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
