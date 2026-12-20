import type { ReactNode } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { chain } from '~/lib/chains'
import { formatNumber, formatUsd, plural } from '~/lib/format'
import { issuerName } from '~/lib/issuers'
import { activeChains, marketQuery, type MarketIndex } from '~/lib/market'
import { absoluteUrl, buildSeoHead, faqJsonLd, getSiteUrl, OG_IMAGE_PATH, seoUsd } from '~/lib/seo'
import { ChainDot, listJoin, pct } from '~/components/ui/primitives'

const GUIDE_PATH = '/guides/how-to-trade-stocks-on-chain'

const STEPS = [
  {
    name: 'Confirm eligibility and issuer terms first',
    text: 'Many tokenized stock issuers restrict specific jurisdictions—including US residents on several platforms and certain products in the EU/EEA. Check whether a token is a debt security, a depositary receipt, or a 1:1 backed claim, plus how it handles dividends and redemptions.',
  },
  {
    name: 'Fund a compatible self-custody wallet',
    text: 'Load a stablecoin used on your target network (such as USDC, USDG, or USDT) plus a small balance of the native gas token (ETH on Ethereum, Base, Arbitrum, or Robinhood Chain; SOL on Solana; BNB on BNB Smart Chain; HBAR on Hedera).',
  },
  {
    name: 'Verify the exact contract or mint address',
    text: 'Tickers are not unique on-chain, and different issuers launch separate tokens for the same share (for example, Ondo and xStocks contracts are distinct assets). Search by ticker, ISIN, or contract address on Stocks 0nchain before swapping.',
  },
  {
    name: 'Route the swap through a DEX or aggregator',
    text: 'Use an aggregator or official router—such as Uniswap Universal Router on EVM chains or Jupiter on Solana—to avoid extra built-in wallet swap markups. Set a conservative slippage limit on liquid pairs and review the live quote before signing.',
  },
  {
    name: 'Check reachable pool depth before sizing up',
    text: 'A stock token’s total supply or market cap can be far larger than the liquidity sitting in its tradable DEX pools. Compare venues at your exact trade size so slippage and fees do not eat into your execution.',
  },
]

function guideFacts(index: MarketIndex) {
  const chains = activeChains(index)
  const tvl = chains.reduce((s, c) => s + c.tvl, 0)
  const vol = chains.reduce((s, c) => s + c.vol, 0)
  const pools = chains.reduce((s, c) => s + c.pools, 0)
  const issuers = index.issuers.filter((i) => i.status === 'active' && i.deployments > 0)
  const topChain = [...chains].sort((a, b) => b.tvl - a.tvl)[0]
  const topStocks = [...index.stocks]
    .filter((s) => s.venues.some((v) => v.tvl > 0))
    .sort((a, b) => b.tvl - a.tvl)
    .slice(0, 6)

  const faq = [
    {
      q: 'How can I trade stocks on-chain?',
      a: `Either buy tokenized stocks—blockchain tokens issued to track real shares and ETFs—via DEXs/aggregators (like Uniswap or Jupiter), wallet swaps, L2 apps, centralized exchanges, or issuer mint/redeem flows, or trade synthetic equity perpetual futures with no underlying share backing. Stocks 0nchain currently tracks ${seoUsd(tvl)} in spot DEX liquidity across ${chains.length} chains and ${issuers.length} active issuers.`,
    },
    {
      q: 'Do I need KYC to trade tokenized stocks?',
      a: 'Swapping existing tokens in a permissionless DEX pool requires only a self-custody wallet, not an account. Primary-market minting and redeeming directly with the issuer, as well as buying on centralized exchanges or broker apps, usually requires KYC and excludes restricted jurisdictions.',
    },
    {
      q: 'Are tokenized stocks from different issuers interchangeable?',
      a: 'No. Each issuer’s token is a separate smart contract with its own legal claim, custody setup, dividend handling, and liquidity pools. For example, Ondo and xStocks tokens tracking the same company cannot be swapped 1:1 inside the same pool and can trade at slightly different prices.',
    },
    {
      q: 'Why can on-chain stock prices differ from the stock market?',
      a: 'Issuer mint and redeem arbitrage keeps pool prices anchored near the underlying share while US markets are open (9:30–16:00 ET, weekdays). Overnight and on weekends, that arbitrage pauses, so 24/7 DEX pools can drift above or below the last official close.',
    },
    {
      q: 'Which blockchain has the deepest liquidity for tokenized stocks?',
      a: topChain
        ? `${chain(topChain.id).name} leads today with ${seoUsd(topChain.tvl)} (${pct(topChain.tvl, tvl)} of the ${seoUsd(tvl)} tracked across ${chains.length} chains). Liquidity varies stock by stock, so compare venues for the exact ticker and trade size you want.`
        : 'Liquidity shifts across chains over time; check the Chains page for live totals.',
    },
  ]

  return { chains, tvl, vol, pools, issuers, topChain, topStocks, faq }
}

export const Route = createFileRoute('/guides/how-to-trade-stocks-on-chain')({
  loader: async ({ context }) => {
    await context.queryClient.ensureQueryData(marketQuery).catch(() => undefined)
  },
  head: ({ match }) => {
    const index = match.context.queryClient.getQueryData(marketQuery.queryKey)
    const d = index ? guideFacts(index) : null
    const description = d
      ? `Quick guide to trading tokenized stocks on-chain: compare DEXs, wallet swaps, L2 apps, CEXs, and perps; follow a 5-step self-custody checklist; and check live liquidity (${seoUsd(d.tvl)} across ${d.chains.length} chains and ${d.issuers.length} issuers).`
      : 'Quick guide to trading tokenized stocks on-chain: compare DEXs, wallet swaps, L2 apps, CEXs, and perps, follow a 5-step self-custody checklist, and avoid thin-liquidity slippage.'

    const schemas: Array<Record<string, unknown>> = [
      {
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: 'How to trade stocks on-chain: a quick guide',
        description,
        url: absoluteUrl(GUIDE_PATH),
        mainEntityOfPage: absoluteUrl(GUIDE_PATH),
        image: absoluteUrl(OG_IMAGE_PATH),
        datePublished: '2026-04-01T00:00:00Z',
        ...(index?.generatedAt ? { dateModified: index.generatedAt } : {}),
        author: { '@id': `${getSiteUrl()}/#organization` },
        about: ['Tokenized stocks', 'On-chain equities', 'DEX liquidity', 'Self-custody trading'],
        publisher: { '@id': `${getSiteUrl()}/#organization` },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'HowTo',
        name: 'How to buy a tokenized stock in a self-custodial wallet',
        description:
          'Five steps to verify eligibility, fund a wallet, check contract addresses, route a swap, and confirm pool depth before trading tokenized stocks on-chain.',
        step: STEPS.map((s, i) => ({
          '@type': 'HowToStep',
          position: i + 1,
          name: s.name,
          text: s.text,
        })),
      },
    ]
    if (d) {
      schemas.push(faqJsonLd(d.faq))
    }

    return buildSeoHead({
      title: 'How to trade stocks on-chain: quick guide',
      description,
      path: GUIDE_PATH,
      ogType: 'article',
      breadcrumbs: [{ name: 'How to trade stocks on-chain', path: GUIDE_PATH }],
      jsonLd: schemas,
    })
  },
  component: GuidePage,
})

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-xl border border-line bg-surface px-4 py-5 sm:px-6">
      <h2 id={id} className="m-0 text-lg font-semibold">
        {title}
      </h2>
      <div className="mt-3 flex flex-col gap-3 text-[14px] leading-relaxed text-dim [&_strong]:font-semibold [&_strong]:text-ink">
        {children}
      </div>
    </section>
  )
}

function GuidePage() {
  const { data: index } = useQuery(marketQuery)
  const facts = index ? guideFacts(index) : null

  return (
    <article className="mx-auto flex max-w-[920px] flex-col gap-5 pb-10">
      <nav aria-label="Breadcrumb" className="text-[13px] text-muted">
        <ol className="m-0 flex list-none gap-1.5 p-0">
          <li>
            <Link to="/" className="text-dim no-underline hover:text-ink">
              Explorer
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page">How to trade stocks on-chain</li>
        </ol>
      </nav>

      <header className="flex flex-col gap-3">
        <h1 className="m-0 text-[26px] font-semibold leading-tight tracking-[-0.02em] sm:text-[30px]">
          How to trade stocks on-chain
        </h1>
        <p className="m-0 max-w-[780px] text-[15px] leading-relaxed text-dim">
          You can trade stocks on-chain in two main ways: by buying <strong className="font-semibold text-ink">tokenized stocks</strong>
          —blockchain tokens that represent or track real shares and ETFs (such as NVDA, TSLA, AAPL, or SPY)—or by trading{' '}
          <strong className="font-semibold text-ink">synthetic equity perpetual futures</strong> that track a stock’s price without holding underlying shares.
        </p>
        {facts && (
          <dl className="m-0 mt-1 flex flex-wrap gap-x-8 gap-y-3 rounded-xl border border-line bg-surface px-4 py-3.5 sm:px-5">
            <div>
              <dt className="text-xs text-muted">Tracked DEX TVL</dt>
              <dd className="num m-0 mt-0.5 text-lg font-semibold text-ink">{formatUsd(facts.tvl)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">24h volume</dt>
              <dd className="num m-0 mt-0.5 text-lg font-semibold text-ink">{formatUsd(facts.vol)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Active chains</dt>
              <dd className="num m-0 mt-0.5 text-lg font-semibold text-ink">{facts.chains.length}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Active issuers</dt>
              <dd className="num m-0 mt-0.5 text-lg font-semibold text-ink">{facts.issuers.length}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Stocks with pools</dt>
              <dd className="num m-0 mt-0.5 text-lg font-semibold text-ink">{formatNumber(index!.stocks.length, 0)}</dd>
            </div>
          </dl>
        )}
      </header>

      <Section id="routes" title="Main ways to trade stocks on-chain">
        <p className="m-0">
          Your available route depends on whether you want self-custody or a regulated account, your trade size, and your country’s eligibility rules.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="text-xs text-muted">
                <th scope="col" className="py-2 pr-3 font-medium">Route</th>
                <th scope="col" className="px-3 py-2 font-medium">Examples</th>
                <th scope="col" className="px-3 py-2 font-medium">Typical fees</th>
                <th scope="col" className="px-3 py-2 font-medium">Hours</th>
                <th scope="col" className="py-2 pl-3 font-medium">Key trade-off</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-row align-top">
                <th scope="row" className="py-3 pr-3 font-medium text-ink">DEXs &amp; aggregators (self-custody)</th>
                <td className="px-3 py-3">Uniswap (Ethereum, Base, Robinhood Chain, BSC), Jupiter (Solana), SaucerSwap (Hedera)</td>
                <td className="px-3 py-3">Pool fee + network gas (plus optional aggregator/interface fee)</td>
                <td className="px-3 py-3 whitespace-nowrap">24/7</td>
                <td className="py-3 pl-3">No account needed to swap; always check reachable pool depth before large orders</td>
              </tr>
              <tr className="border-t border-row align-top">
                <th scope="row" className="py-3 pr-3 font-medium text-ink">Issuer mint &amp; redeem</th>
                <td className="px-3 py-3">Ondo Global Markets, xStocks / Backed, Dinari, Backpack</td>
                <td className="px-3 py-3">Varies by issuer (creation / redemption bps + FX)</td>
                <td className="px-3 py-3 whitespace-nowrap">Usually 24/5</td>
                <td className="py-3 pl-3">Best for large size near share price, but requires KYC, minimums, and eligible residency</td>
              </tr>
              <tr className="border-t border-row align-top">
                <th scope="row" className="py-3 pr-3 font-medium text-ink">App / L2 &amp; built-in wallet swaps</th>
                <td className="px-3 py-3">Broker apps, Robinhood Chain ecosystem, in-wallet swap tabs</td>
                <td className="px-3 py-3">Gas + FX or built-in wallet swap markup</td>
                <td className="px-3 py-3 whitespace-nowrap">24/5 or 24/7</td>
                <td className="py-3 pl-3">Simplest onboarding, though wallet swap fees can cost more than routing directly</td>
              </tr>
              <tr className="border-t border-row align-top">
                <th scope="row" className="py-3 pr-3 font-medium text-ink">Centralized exchanges (CEXs)</th>
                <td className="px-3 py-3">Regulated exchanges offering tokenized equities or wrappers</td>
                <td className="px-3 py-3">Exchange trading fee + spread</td>
                <td className="px-3 py-3 whitespace-nowrap">24/5 or 24/7</td>
                <td className="py-3 pl-3">Deep order books where available, but custodial and heavily geo-restricted</td>
              </tr>
              <tr className="border-t border-row align-top">
                <th scope="row" className="py-3 pr-3 font-medium text-ink">Synthetic equity perpetuals</th>
                <td className="px-3 py-3">On-chain perp venues (not counted in spot TVL here)</td>
                <td className="px-3 py-3">Trading fee + funding rate</td>
                <td className="px-3 py-3 whitespace-nowrap">24/7</td>
                <td className="py-3 pl-3">Leveraged price exposure with no underlying share backing and liquidation risk</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="m-0 text-xs text-muted">
          Compare live spot liquidity by network on{' '}
          <Link to="/chains" className="text-ink underline-offset-2 hover:underline">
            Chains
          </Link>{' '}
          or read each issuer’s custody, fees, and restrictions on{' '}
          <Link to="/issuers" className="text-ink underline-offset-2 hover:underline">
            Issuers
          </Link>
          .
        </p>
      </Section>

      <Section id="steps" title="Step-by-step: buying a tokenized stock in a self-custodial wallet">
        <ol className="m-0 flex list-none flex-col gap-3 p-0">
          {STEPS.map((step, i) => (
            <li key={step.name} className="flex gap-3 border-t border-row pt-3 first:border-t-0 first:pt-0">
              <span
                aria-hidden="true"
                className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md border border-[#262D39] bg-[#1A1F29] text-xs font-semibold text-mono"
              >
                {i + 1}
              </span>
              <div>
                <h3 className="m-0 text-[14px] font-semibold text-ink">{step.name}</h3>
                <p className="m-0 mt-1 text-[13px] leading-relaxed text-dim">{step.text}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="mt-1 flex flex-wrap gap-3">
          <Link
            to="/trade"
            className="inline-flex h-9 items-center rounded-lg bg-ink px-4 text-[13px] font-semibold text-canvas no-underline hover:bg-white"
          >
            Compare venues &amp; swap
          </Link>
          <Link
            to="/"
            className="inline-flex h-9 items-center rounded-lg border border-strong bg-canvas px-4 text-[13px] font-medium text-ink no-underline hover:border-focus"
          >
            Browse all tokenized stocks
          </Link>
        </div>
      </Section>

      {facts && facts.topStocks.length > 0 && (
        <Section id="liquidity-check" title="Why pool depth matters more than ticker hype">
          <p className="m-0">
            Tokenized stocks for the same company are split across separate issuers and chains, and liquidity is rarely spread evenly. Below is a{' '}
            <strong>live snapshot</strong> of the largest tokenized stocks showing how much of each stock’s DEX liquidity sits in its single deepest venue:
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[580px] border-collapse text-left text-[13px]">
              <thead>
                <tr className="text-xs text-muted">
                  <th scope="col" className="py-2 pr-3 font-medium">Stock</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Total DEX TVL</th>
                  <th scope="col" className="px-3 py-2 font-medium">Deepest venue</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Venue TVL</th>
                  <th scope="col" className="py-2 pl-3 text-right font-medium">Share</th>
                </tr>
              </thead>
              <tbody>
                {facts.topStocks.map((s) => {
                  const best = s.venues[0]
                  return (
                    <tr key={s.ticker} className="border-t border-row">
                      <th scope="row" className="py-2.5 pr-3 text-left font-normal">
                        <Link
                          to="/stocks/$ticker"
                          params={{ ticker: s.ticker }}
                          className="font-semibold text-ink no-underline hover:underline"
                        >
                          {s.ticker}
                        </Link>
                        <span className="ml-2 text-xs text-muted">{s.name}</span>
                      </th>
                      <td className="num px-3 py-2.5 text-right">{formatUsd(s.tvl)}</td>
                      <td className="px-3 py-2.5">
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                          <ChainDot id={best.chain} />
                          <span className="text-ink">{issuerName(best.issuer)}</span>
                          <span className="font-mono text-xs text-muted">{best.symbol}</span>
                          <span className="text-xs" style={{ color: chain(best.chain).light }}>
                            {chain(best.chain).short}
                          </span>
                        </span>
                      </td>
                      <td className="num px-3 py-2.5 text-right">{formatUsd(best.tvl)}</td>
                      <td className="num py-2.5 pl-3 text-right text-dim">{pct(best.tvl, s.tvl, 0)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="m-0 text-xs text-muted">
            Because different issuers’ contracts are non-fungible, Stocks 0nchain never blends liquidity across issuers or chains. On EVM chains, in-app
            swaps sign through the official Uniswap Universal Router (using exact-amount, 20-minute Permit2 approvals); on Solana, routes open directly in
            Jupiter.
          </p>
        </Section>
      )}

      <Section id="risks" title="Key risks, rights, and regulation to know">
        <ul className="m-0 flex list-disc flex-col gap-2 pl-5">
          <li>
            <strong>Economic exposure vs. shareholder rights:</strong> Most tokenized stocks are backed claims or debt derivatives without voting rights.
            Dividend handling differs by issuer—some adjust a balance multiplier to reinvest dividends, while others pay cash stablecoins to KYC-linked
            wallets.
          </li>
          <li>
            <strong>Off-hours price drift:</strong> Outside regular US trading hours (9:30–16:00 ET, weekdays), issuer mint/redeem arbitrage pauses and
            24/7 DEX pools can trade above or below the last closing price.
          </li>
          <li>
            <strong>Separate contracts per issuer:</strong> Two tokens tracking the same ticker (from different issuers or chains) carry different
            liquidity, fees, and legal terms—always verify the contract address before buying.
          </li>
          <li>
            <strong>Jurisdiction, regulation, and taxes:</strong> Eligibility varies by country (for example, US exclusions on several issuers and
            EU/EEA MiCA / financial-instrument rules). Tax treatment also depends on your country and whether a token is legally classified as a
            crypto-asset, security, or derivative. Verify each issuer’s prospectus and local tax rules before trading.
          </li>
          <li>
            <strong>Issuer and smart-contract risk:</strong> Spot tokenized stocks rely on the issuer and custodian maintaining 1:1 backing, as well as
            the security of the token and DEX contracts.
          </li>
        </ul>
        <p className="m-0 text-xs text-muted">
          Information only—nothing on Stocks 0nchain is financial, legal, or tax advice.{' '}
          <Link to="/methodology" className="text-dim underline-offset-2 hover:text-ink hover:underline">
            Read our methodology
          </Link>
          .
        </p>
      </Section>

      {facts && (
        <Section id="faq" title="Quick answers">
          <dl className="m-0">
            {facts.faq.map((f) => (
              <div key={f.q} className="border-t border-row py-3 first:border-t-0 first:pt-0">
                <dt className="font-semibold text-ink">{f.q}</dt>
                <dd className="m-0 mt-1">{f.a}</dd>
              </div>
            ))}
          </dl>
          <p className="m-0 text-xs text-muted">
            Live data across {listJoin(facts.chains.slice(0, 6).map((c) => chain(c.id).name))}
            {facts.chains.length > 6 ? ` and ${plural(facts.chains.length - 6, 'more chain')}` : ''}, refreshed continuously.
          </p>
        </Section>
      )}
    </article>
  )
}
