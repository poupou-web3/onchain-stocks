import type { ReactNode } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { absoluteUrl, buildSeoHead, faqJsonLd, getSiteUrl, OG_IMAGE_PATH } from '~/lib/seo'
import { CHAIN_ORDER, chain } from '~/lib/chains'
import { UNISWAP_INTERFACE_FEE } from '~/lib/estimate'
import { LIQUID_VENUE_USD, THIN_VENUE_USD } from '~/lib/venues'
import { formatUsd } from '~/lib/format'
import { ChainLabel } from '~/components/ui/primitives'

const FAQ = [
  {
    q: 'Where does Stocks 0nchain get its liquidity and volume numbers?',
    a: 'From DEX Screener, for every pool that holds a tokenized stock, refreshed every few minutes. Token supply and dividend multipliers are read on-chain, and issuer terms come from each issuer’s own documentation.',
  },
  {
    q: 'What does TVL mean for a tokenized stock?',
    a: 'The USD value of the assets sitting in its DEX pools, as DEX Screener reports it. It is liquidity you can trade against, not the number of tokens issued or the market value of the shares behind them.',
  },
  {
    q: 'How does Stocks 0nchain rank venues?',
    a: `It estimates what a trade of the size you enter would return at each venue, after the pool fee, a typical network fee, the ${(UNISWAP_INTERFACE_FEE * 100).toFixed(2)}% interface fee on in-app Uniswap swaps, and price impact, using only the liquidity that venue’s swap route can reach. The swap panel then fetches a live quote before you sign.`,
  },
  {
    q: 'Why can the same stock trade at different prices?',
    a: 'Each issuer’s token is a separate asset in separate pools. Issuer mint and redeem keeps them near the share price while US markets are open; when markets are closed that arbitrage pauses, so pool prices can drift apart.',
  },
]

export const Route = createFileRoute('/methodology')({
  head: () =>
    buildSeoHead({
      title: 'Methodology: tokenized stock liquidity',
      description:
        'Data sources, refresh cadence and definitions behind Stocks 0nchain: pool liquidity (TVL), 24h volume, reference price, venue spread, and how trade estimates rank venues.',
      path: '/methodology',
      ogType: 'article',
      breadcrumbs: [{ name: 'Methodology', path: '/methodology' }],
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'TechArticle',
          headline: 'How Stocks 0nchain measures tokenized stock liquidity',
          url: absoluteUrl('/methodology'),
          mainEntityOfPage: absoluteUrl('/methodology'),
          image: absoluteUrl(OG_IMAGE_PATH),
          datePublished: '2026-04-01T00:00:00Z',
          author: { '@id': `${getSiteUrl()}/#organization` },
          about: ['Tokenized stocks', 'Decentralized exchange liquidity', 'Trade cost estimation'],
          publisher: { '@id': `${getSiteUrl()}/#organization` },
        },
        faqJsonLd(FAQ),
      ],
    }),
  component: MethodologyPage,
})

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-xl border border-line bg-surface px-4 py-5 sm:px-6">
      <h2 id={id} className="m-0 text-lg font-semibold">
        {title}
      </h2>
      <div className="mt-3 flex flex-col gap-3 text-[14px] leading-relaxed text-dim [&_strong]:font-semibold [&_strong]:text-ink">{children}</div>
    </section>
  )
}

function Term({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="border-t border-row py-3 first:border-t-0 first:pt-0">
      <dt className="font-semibold text-ink">{name}</dt>
      <dd className="m-0 mt-1">{children}</dd>
    </div>
  )
}

function MethodologyPage() {
  return (
    <article className="mx-auto flex max-w-[880px] flex-col gap-5 pb-10">
      <header>
        <h1 className="m-0 text-[26px] font-semibold leading-tight tracking-[-0.02em] sm:text-[28px]">Methodology</h1>
        <p className="m-0 mt-1.5 text-dim">
          Where every number on Stocks 0nchain comes from, how often it changes, and what it does and does not tell you.
        </p>
      </header>

      <Section id="sources" title="Data sources">
        <p className="m-0">
          <strong>Pools, liquidity, volume and prices</strong> come from DEX Screener for every pool that holds a tokenized stock, on every chain
          Stocks 0nchain tracks. DEX Screener returns at most 30 pools per token; tokens that hit that cap are flagged, and their liquidity may be
          understated.
        </p>
        <p className="m-0">
          <strong>Token supply and dividend multipliers</strong> are read directly from each token contract through public RPC endpoints.
        </p>
        <p className="m-0">
          <strong>Issuer terms</strong> (who can mint and redeem, minimums, fees, legal claim, custody, restricted countries) come from each
          issuer’s documentation, linked on its page under <Link to="/issuers" className="text-ink">Issuers</Link>.
        </p>
      </Section>

      <Section id="cadence" title="How fresh it is">
        <p className="m-0">
          Pool data refreshes every few minutes. Issuer catalogs and on-chain supply refresh about every 15 minutes. Each refresh is stored, and
          price history is kept as one point per hour for 30 days. Every page shows when its pool data last changed.
        </p>
      </Section>

      <Section id="terms" title="Definitions">
        <dl className="m-0">
          <Term name="Venue">One issuer’s token on one chain, for example Ondo’s TSLAon on Ethereum. Two venues for the same stock are separate assets.</Term>
          <Term name="TVL (pool liquidity)">
            The USD value of the assets in a token’s DEX pools, as DEX Screener reports it. When a pool’s price contradicts the token’s other pools
            and its recent price, the pool is revalued at that price instead. An unknown token never counts for more than the asset it is paired
            with. A pool that drops out of the feed keeps its last known value for up to three days. A pool that pairs two stock tokens counts for
            both, so per-issuer totals can overlap slightly.
          </Term>
          <Term name="24h volume">DEX Screener’s rolling 24-hour USD volume over the same pools. Stock-for-stock pools count for both stocks.</Term>
          <Term name="Turnover">24h volume divided by TVL. Above 1× means the pools traded more than they hold.</Term>
          <Term name="Reference price">The share price at the venue with the most liquidity: its token price divided by its dividend multiplier.</Term>
          <Term name="Venue spread">
            The gap between the highest and lowest share price across venues with at least {formatUsd(LIQUID_VENUE_USD)} of liquidity, in basis
            points of the reference price. When one venue sits more than 20% from the median it is flagged as a price outlier and left out.
          </Term>
          <Term name="Dividend multiplier">
            Shares backing each token. Issuers that reinvest dividends raise it over time, so one token tracks slightly more than one share.
          </Term>
          <Term name="Thin liquidity">A venue whose reachable stablecoin pools hold less than {formatUsd(THIN_VENUE_USD)}.</Term>
        </dl>
      </Section>

      <Section id="ranking" title="How venues are ranked">
        <p className="m-0">
          For the trade size you enter, Stocks 0nchain estimates what each venue returns. Each venue is modelled as one constant-product pool holding
          half its reachable liquidity in USD and half in the token. The estimate subtracts the pool fee (the liquidity-weighted fee of the
          reachable pools, or 0.30% on EVM and 0.25% on Solana when unreported), a typical network fee and, for in-app Uniswap swaps, the{' '}
          {(UNISWAP_INTERFACE_FEE * 100).toFixed(2)}% interface fee, then applies price impact. Buys compare shares received, so dividend
          multipliers count; sells compare USD received.
        </p>
        <p className="m-0">
          <strong>Only reachable liquidity counts.</strong> In-app EVM swaps go through Uniswap, so only Uniswap pools count there; a venue whose
          liquidity sits mostly in other pools is labelled. Solana venues count every pool, because Jupiter routes across all of them.
        </p>
        <p className="m-0">
          The model is conservative for concentrated-liquidity pools and ignores multi-hop routes. It is a guide to where to look: the swap panel
          always fetches a live route quote before you sign.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[420px] border-collapse text-left text-[13px]">
            <caption className="mb-2 text-left text-xs text-muted">Typical network fee used in estimates</caption>
            <thead>
              <tr className="text-xs text-muted">
                <th scope="col" className="py-1.5 pr-3 font-medium">Chain</th>
                <th scope="col" className="px-3 py-1.5 font-medium">Swap route</th>
                <th scope="col" className="py-1.5 pl-3 text-right font-medium">Network fee</th>
              </tr>
            </thead>
            <tbody>
              {CHAIN_ORDER.slice(0, 6).map((id) => (
                <tr key={id} className="border-t border-row">
                  <th scope="row" className="py-2 pr-3 text-left font-normal">
                    <ChainLabel id={id} short={false} />
                  </th>
                  <td className="px-3 py-2 text-dim">{chain(id).route}</td>
                  <td className="num py-2 pl-3 text-right">${chain(id).gasUsd.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="swaps" title="How swaps work">
        <p className="m-0">
          Stocks 0nchain never holds funds. On Base, Robinhood Chain, Ethereum and BNB Smart Chain your wallet signs a swap through the official
          Uniswap Universal Router; token approvals go through Permit2 for the exact amount and expire after 20 minutes. On Solana, Stocks 0nchain
          opens Jupiter with the pair selected and you sign in your Solana wallet. Other chains are listed for research only.
        </p>
      </Section>

      <Section id="limits" title="Limits">
        <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5">
          <li>Pool prices can drift from the share price while US markets are closed. Charts shade the regular session (9:30–16:00 New York time, weekdays); holidays are not shaded.</li>
          <li>Swapping in a pool needs only a wallet, but holding a token does not always carry the same rights as the share. Read each issuer’s terms.</li>
          <li>Estimates are not quotes, and nothing on Stocks 0nchain is investment advice.</li>
        </ul>
      </Section>

      <Section id="faq" title="Quick answers">
        <dl className="m-0">
          {FAQ.map((f) => (
            <Term key={f.q} name={f.q}>
              {f.a}
            </Term>
          ))}
        </dl>
      </Section>
    </article>
  )
}
