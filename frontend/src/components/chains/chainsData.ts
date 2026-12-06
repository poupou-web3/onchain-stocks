import { chain } from '~/lib/chains'
import { formatUsd } from '~/lib/format'
import { issuerName, issuerRank } from '~/lib/issuers'
import { activeChains, tvlByChain, type MarketIndex, type MarketStock } from '~/lib/market'
import { listJoin, pct } from '~/components/ui/primitives'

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
      a: `${formatUsd(c.tvl)} across ${c.pools.toLocaleString('en-US')} pools, ${pct(c.tvl, totalTvl)} of the tokenized-stock liquidity Stocks 0nchain tracks. That ranks ${m.name} #${rank} of ${chains.length} chains. Its pools traded ${formatUsd(c.vol)} in the last 24 hours.`,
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
        ? `Connect any EVM wallet. Stocks 0nchain quotes Uniswap v4, v3 and v2 pools and you sign the swap through the official Universal Router, paying in ${m.stable} or another listed token.`
        : m.swap === 'jupiter'
          ? `Use ${m.wallet}. Stocks 0nchain ranks every Solana venue and opens Jupiter with the pair selected; Jupiter routes across all Solana pools.`
          : `Stocks 0nchain lists ${m.name} for research. Trade through ${m.route} in ${m.wallet}.`,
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
