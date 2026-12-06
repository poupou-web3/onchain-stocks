import { createFileRoute, notFound } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { chain } from '~/lib/chains'
import { marketQuery } from '~/lib/market'
import { chainProfileQuery } from '~/lib/chainProfile'
import { buildSeoHead, faqJsonLd, seoUsd } from '~/lib/seo'
import { listJoin } from '~/components/ui/primitives'
import { issuerName } from '~/lib/issuers'
import { chainFacts } from '~/components/chains/chainsData'
import { ChainsView } from '~/components/chains/ChainsView'

export const Route = createFileRoute('/chains/$slug')({
  loader: async ({ context, params }) => {
    const slug = params.slug.toLowerCase()
    const index = await context.queryClient.ensureQueryData(marketQuery)
    if (!index.chains.some((c) => c.id === slug)) throw notFound()
    await context.queryClient.ensureQueryData(chainProfileQuery(slug)).catch(() => null)
    return { slug }
  },
  head: ({ params, match }) => {
    const slug = params.slug.toLowerCase()
    const m = chain(slug)
    const index = match.context.queryClient.getQueryData(marketQuery.queryKey)
    const facts = index ? chainFacts(index, slug) : null
    const path = `/chains/${slug}`
    const description = facts
      ? `${seoUsd(facts.tvl)} of tokenized-stock liquidity on ${m.name} (#${facts.rank} of ${facts.chainCount} chains) across ${facts.pools.toLocaleString('en-US')} pools, ${seoUsd(facts.vol)} traded in 24h.` +
        (facts.issuers.length ? ` Issuers: ${listJoin(facts.issuers.map((i) => issuerName(i.id)))}.` : '') +
        (facts.stocks.length ? ` Most liquid: ${listJoin(facts.stocks.slice(0, 3).map((s) => s.stock.ticker))}.` : '')
      : `Tokenized stocks on ${m.name}: liquidity, issuers, stocks and how to trade.`
    return buildSeoHead({
      title: `${m.name} tokenized stocks: liquidity, issuers and how to trade`,
      description,
      path,
      breadcrumbs: [
        { name: 'Chains', path: '/chains' },
        { name: m.name, path },
      ],
      jsonLd: facts ? [faqJsonLd(facts.faq)] : undefined,
    })
  },
  component: ChainPage,
})

function ChainPage() {
  const { slug } = Route.useLoaderData()
  const { data: index } = useQuery(marketQuery)
  const { data: profile } = useQuery(chainProfileQuery(slug))
  if (!index) return null
  return <ChainsView index={index} slug={slug} profile={profile ?? null} />
}
