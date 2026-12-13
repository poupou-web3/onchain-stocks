import { createFileRoute, notFound } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { chain } from '~/lib/chains'
import { marketQuery } from '~/lib/market'
import { issuersQuery } from '~/lib/stockQuery'
import { absoluteUrl, buildSeoHead, faqJsonLd, seoUsd } from '~/lib/seo'
import { listJoin } from '~/components/ui/primitives'
import { issuerFaq, issuerRows } from '~/components/issuers/issuersData'
import { FaqSection, IssuersView } from '~/components/issuers/IssuersView'
import { plural } from '~/lib/format'

export const Route = createFileRoute('/issuers/$id')({
  loader: async ({ context, params }) => {
    const id = params.id.toLowerCase()
    const [index, records] = await Promise.all([
      context.queryClient.ensureQueryData(marketQuery),
      context.queryClient.ensureQueryData(issuersQuery),
    ])
    if (!records.some((r) => r.id === id) && !index.issuers.some((i) => i.id === id)) throw notFound()
    return { id }
  },
  head: ({ params, match }) => {
    const id = params.id.toLowerCase()
    const index = match.context.queryClient.getQueryData(marketQuery.queryKey)
    const records = match.context.queryClient.getQueryData(issuersQuery.queryKey) ?? []
    const row = index ? issuerRows(index, records).find((r) => r.id === id) : undefined
    const path = `/issuers/${id}`
    if (!row) {
      return buildSeoHead({ title: 'Tokenized stock issuer', description: 'Tokenized stock issuer details.', path, noindex: true })
    }
    const where = row.byChain.length
      ? `${seoUsd(row.tvl)} of DEX liquidity across ${plural(row.liveStocks, 'stock')} on ${listJoin(row.byChain.map((c) => chain(c.id).name))}`
      : `${row.deployments.toLocaleString('en-US')} tokens, minted and redeemed directly (no DEX pools)`
    const description = `${row.name} tokenized stocks${row.example ? ` (e.g. ${row.example})` : ''}: ${where}. ${row.record?.legal_claim_type ? `Holders own ${row.record.legal_claim_type.charAt(0).toLowerCase()}${row.record.legal_claim_type.slice(1)}.` : ''}`.trim()
    return buildSeoHead({
      title: `${row.name} tokenized stocks: tokens, chains, liquidity and terms`,
      description: description.length > 300 ? `${description.slice(0, 297)}…` : description,
      path,
      breadcrumbs: [
        { name: 'Issuers', path: '/issuers' },
        { name: row.name, path },
      ],
      jsonLd: [
        (() => {
          const issuerUrl = row.record?.source_links[0]?.url ?? absoluteUrl(path)
          return {
            '@context': 'https://schema.org',
            '@type': 'Organization',
            '@id': `${absoluteUrl(path)}#issuer`,
            name: row.record?.name ?? row.name,
            ...(row.record?.legal_entity ? { legalName: row.record.legal_entity } : {}),
            url: issuerUrl,
            description: `Issuer of tokenized stocks${row.byChain.length ? ` on ${listJoin(row.byChain.map((c) => chain(c.id).name))}` : ''}.`,
            contactPoint: {
              '@type': 'ContactPoint',
              contactType: 'issuer documentation',
              url: issuerUrl,
            },
            address: 'See issuer documentation',
          }
        })(),
        faqJsonLd(issuerFaq(row)),
      ],
    })
  },
  component: IssuerPage,
})

function IssuerPage() {
  const { id } = Route.useLoaderData()
  const { data: index } = useQuery(marketQuery)
  const { data: records = [] } = useQuery(issuersQuery)
  if (!index) return null
  const row = issuerRows(index, records).find((r) => r.id === id)
  return (
    <>
      <IssuersView index={index} records={records} id={id} />
      {row && <FaqSection title={`${row.name}: quick answers`} items={issuerFaq(row)} />}
    </>
  )
}
