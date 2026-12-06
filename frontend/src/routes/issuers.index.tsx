import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { marketQuery } from '~/lib/market'
import { issuersQuery } from '~/lib/stockQuery'
import { buildSeoHead, faqJsonLd, seoUsd } from '~/lib/seo'
import { listJoin } from '~/components/ui/primitives'
import { issuerRows, issuersFaq } from '~/components/issuers/issuersData'
import { FaqSection, IssuersView } from '~/components/issuers/IssuersView'

export const Route = createFileRoute('/issuers/')({
  loader: async ({ context }) => {
    await Promise.all([context.queryClient.ensureQueryData(marketQuery), context.queryClient.ensureQueryData(issuersQuery)])
  },
  head: ({ match }) => {
    const index = match.context.queryClient.getQueryData(marketQuery.queryKey)
    const records = match.context.queryClient.getQueryData(issuersQuery.queryKey) ?? []
    const rows = index ? issuerRows(index, records) : []
    const live = rows.filter((r) => r.tvl > 0)
    return buildSeoHead({
      title: 'Tokenized stock issuers compared: Robinhood, xStocks, Ondo, Coinbase and more',
      description: rows.length
        ? `${rows.length} issuers make tokenized stocks: ${listJoin(rows.map((r) => r.name))}. Compare their DEX liquidity (${live[0] ? `${live[0].name} leads with ${seoUsd(live[0].tvl)}` : 'live'}), chains, dividends, legal claim and who can mint.`
        : 'Compare tokenized stock issuers: liquidity, chains, dividends, legal claim and who can mint.',
      path: '/issuers',
      breadcrumbs: [{ name: 'Issuers', path: '/issuers' }],
      jsonLd: rows.length ? [faqJsonLd(issuersFaq(rows))] : undefined,
    })
  },
  component: IssuersIndexPage,
})

function IssuersIndexPage() {
  const { data: index } = useQuery(marketQuery)
  const { data: records = [] } = useQuery(issuersQuery)
  if (!index) return null
  const rows = issuerRows(index, records)
  return (
    <>
      <IssuersView index={index} records={records} id={rows[0]?.id ?? ''} />
      <FaqSection title="Tokenized stock issuers: quick answers" items={issuersFaq(rows)} />
    </>
  )
}
