import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { chain } from '~/lib/chains'
import { activeChains, marketQuery, type MarketIndex } from '~/lib/market'
import { chainProfileQuery } from '~/lib/chainProfile'
import { buildSeoHead, faqJsonLd, seoUsd } from '~/lib/seo'
import { listJoin, pct } from '~/components/ui/primitives'
import { ChainsView } from '~/components/chains/ChainsView'

function deepestChainId(index: MarketIndex): string | null {
  const chains = activeChains(index)
  return [...chains].sort((a, b) => b.tvl - a.tvl)[0]?.id ?? null
}

function overviewFaq(index: MarketIndex) {
  const chains = [...activeChains(index)].sort((a, b) => b.tvl - a.tvl)
  const tvl = chains.reduce((s, c) => s + c.tvl, 0)
  const vol = chains.reduce((s, c) => s + c.vol, 0)
  const byVol = [...chains].sort((a, b) => b.vol - a.vol)
  return [
    {
      q: 'Which blockchain has the most tokenized stock liquidity?',
      a: `${chain(chains[0]?.id ?? '').name} holds ${seoUsd(chains[0]?.tvl ?? 0)}, ${pct(chains[0]?.tvl ?? 0, tvl)} of the ${seoUsd(tvl)} Stocks 0nchain tracks across ${chains.length} chains. Next: ${listJoin(chains.slice(1, 4).map((c) => `${chain(c.id).name} (${seoUsd(c.tvl)})`))}.`,
    },
    {
      q: 'Which blockchain trades the most tokenized stocks?',
      a: `${chain(byVol[0]?.id ?? '').name} pools traded ${seoUsd(byVol[0]?.vol ?? 0)} in the last 24 hours, ${pct(byVol[0]?.vol ?? 0, vol)} of all tokenized-stock DEX volume.`,
    },
  ]
}

export const Route = createFileRoute('/chains/')({
  loader: async ({ context }) => {
    const index = await context.queryClient.ensureQueryData(marketQuery)
    const slug = deepestChainId(index)
    if (slug) await context.queryClient.ensureQueryData(chainProfileQuery(slug)).catch(() => null)
    return { slug }
  },
  head: ({ match }) => {
    const index = match.context.queryClient.getQueryData(marketQuery.queryKey)
    const chains = index ? activeChains(index) : []
    const tvl = chains.reduce((s, c) => s + c.tvl, 0)
    return buildSeoHead({
      title: 'Tokenized stocks by blockchain: liquidity on every chain',
      description: index
        ? `${seoUsd(tvl)} of tokenized-stock liquidity across ${listJoin(chains.map((c) => chain(c.id).name))}. See each chain's share of TVL and volume, its issuers, its most liquid stocks and how to trade there.`
        : 'Tokenized-stock liquidity on every chain: share of TVL and volume, issuers, stocks and how to trade.',
      path: '/chains',
      breadcrumbs: [{ name: 'Chains', path: '/chains' }],
      jsonLd: index ? [faqJsonLd(overviewFaq(index))] : undefined,
    })
  },
  component: ChainsIndexPage,
})

function ChainsIndexPage() {
  const { slug } = Route.useLoaderData()
  const { data: index } = useQuery(marketQuery)
  const { data: profile } = useQuery({ ...chainProfileQuery(slug ?? ''), enabled: Boolean(slug) })
  if (!index || !slug) return <p className="text-dim">No chain has pools yet.</p>
  return <ChainsView index={index} slug={slug} profile={profile ?? null} />
}
