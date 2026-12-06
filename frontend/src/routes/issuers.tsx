import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeftRight,
  Coins,
  ExternalLink,
  Globe,
  ShieldCheck,
} from 'lucide-react'
import { fetchIssuers } from '~/lib/api'
import { formatUsd } from '~/lib/format'
import { buildSeoHead } from '~/lib/seo'
import { DividendChip } from '~/components/chips/Badges'

type GuideTab = 'mechanics' | 'dividends' | 'backing' | 'geo'

export const Route = createFileRoute('/issuers')({
  loader: async () => fetchIssuers(),
  head: () =>
    buildSeoHead({
      title: 'Tokenized Stock Issuers: Buying, Minting, Redemption, Dividends & Backing Guide',
      description:
        'Side-by-side comparison of Coinbase (Base), Robinhood Chain, Dinari, xStocks (Backed), Ondo Global Markets, Backpack Securities, SODAX (Hedera spoke), and SwarmX (terminated) covering trading vs minting, redemption, dividends, legal claim, and custody.',
      path: '/issuers',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: [
          {
            '@type': 'Question',
            name: 'How does trading vs buying/minting and redemption work for tokenized stocks?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: 'Secondary trading buys existing tokens from a DEX pool or holder with no new shares created. Primary minting acquires newly issued tokens backed by newly purchased shares via an issuer or Authorized Participant; redemption burns tokens for stablecoins subject to KYC, minimums, and eligibility terms.',
            },
          },
          {
            '@type': 'Question',
            name: 'Are tokenized stock holders entitled to receive dividends?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: 'Yes, depending on issuer: Coinbase (*c on Base), Robinhood Chain tokens, xStocks, Ondo, and wrapped Dinari dShares pass through net dividends via automatic reinvestment (multiplier/rebasing/backing value). Standard Dinari dShares pay USD+ cash dividends only to wallets linked to a KYC-approved Dinari account before the record cutoff.',
            },
          },
        ],
      },
    }),
  component: IssuersGuidePage,
})

function IssuersGuidePage() {
  const issuers = Route.useLoaderData()
  const [tab, setTab] = useState<GuideTab>('mechanics')

  const activeIssuers = issuers.filter((i) => i.status === 'active')
  const terminatedIssuers = issuers.filter((i) => i.status === 'terminated')

  return (
    <div className="space-y-4">
      {/* Compact Header */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <h1 className="text-lg font-semibold tracking-tight text-white sm:text-xl">
            Issuers &amp; Rules
          </h1>
          <span className="text-xs text-slate-500">
            Minting, redemption, dividends, custody &amp; geo eligibility
          </span>
        </div>
      </div>

      {/* Slim Key Concepts Strip */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#101822] divide-y divide-slate-800/70">
        <div className="grid gap-3 p-3.5 sm:grid-cols-2 text-xs">
          <div>
            <span className="font-semibold text-white">Secondary Trading (DEX): </span>
            <span className="text-slate-400">
              Buy existing tokens from a pool or holder—no new backing shares are created; 24/7 availability depends on AMM depth.
            </span>
          </div>
          <div>
            <span className="font-semibold text-white">Primary Mint / Redeem (Issuer/AP): </span>
            <span className="text-slate-400">
              Mint or burn tokens against newly sourced/sold underlying shares via an issuer or AP, subject to KYC, minimums &amp; market hours.
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2 bg-amber-500/[0.04] px-3.5 py-2 text-[11px] text-amber-200/90">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span>
            <strong>Shared Custodian:</strong> Coinbase, Robinhood, and Dinari all reference{' '}
            <strong>Alpaca Securities LLC</strong> as underlying custodian/broker.
          </span>
        </div>
      </section>

      {/* Category Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            { key: 'mechanics', label: 'Minting & Redemption', icon: ArrowLeftRight },
            { key: 'dividends', label: 'Dividends', icon: Coins },
            { key: 'backing', label: 'Custody & Backing', icon: ShieldCheck },
            { key: 'geo', label: 'Geo & Limits', icon: Globe },
          ] as const
        ).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              tab === key
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                : 'border-slate-800/80 bg-[#101822] text-slate-400 hover:border-slate-700 hover:text-white'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* Active Issuers Clean Flat List */}
      <section className="divide-y divide-slate-800/70 rounded-2xl border border-slate-800/80 bg-[#101822]">
        {activeIssuers.map((iss) => (
          <article key={iss.id} className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-white sm:text-base">{iss.name}</h2>
                <DividendChip mode={iss.dividend_mode} label={iss.dividend_chip_label} compact />
                <span className="text-xs text-slate-500">{iss.legal_entity}</span>
              </div>

              <span className="font-mono text-[11px] text-slate-400">
                {iss.active_deployments_count > 0
                  ? `${iss.active_deployments_count} tokens (${iss.chains_active.join(', ')})`
                  : 'Reference issuer'}
              </span>
            </div>

            {tab === 'mechanics' && (
              <div className="grid gap-3 md:grid-cols-3 text-xs">
                <InfoCol title="Buying / Minting" text={iss.buying_minting_summary} />
                <InfoCol title="Selling / Redemption" text={iss.selling_redemption_summary} />
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Fees, Minimums &amp; Hours
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-slate-300">
                    Min:{' '}
                    <span className="text-white">
                      {iss.primary_min_usd ? formatUsd(iss.primary_min_usd, false) : 'Varies'}
                    </span>
                    {' · '}Fees:{' '}
                    <span className="text-white">
                      {iss.creation_fee_bps !== null ? `${iss.creation_fee_bps}bps` : '—'} /{' '}
                      {iss.redemption_fee_bps !== null ? `${iss.redemption_fee_bps}bps` : '—'}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-400">{iss.trading_hours_summary}</p>
                </div>
              </div>
            )}

            {tab === 'dividends' && (
              <div className="grid gap-3 md:grid-cols-3 text-xs">
                <InfoCol title="Delivery" text={iss.dividend_details} />
                <InfoCol title="Withholding" text={iss.dividend_withholding_note} />
                <InfoCol title="Fees & Thresholds" text={iss.dividend_fee_note} />
              </div>
            )}

            {tab === 'backing' && (
              <div className="grid gap-3 md:grid-cols-3 text-xs">
                <InfoCol title="Legal Claim" text={iss.legal_claim_type} />
                <InfoCol
                  title="Custody"
                  text={`${iss.custodian}${iss.security_agent ? ` · Security Agent: ${iss.security_agent}` : ''}`}
                />
                <InfoCol
                  title="Share Lending & Limits"
                  text={`${iss.share_lending_policy} ${iss.material_limitations}`}
                />
              </div>
            )}

            {tab === 'geo' && (
              <div className="grid gap-3 md:grid-cols-2 text-xs">
                <InfoCol title="Geographic Eligibility" text={iss.geographic_restrictions} />
                <InfoCol title="Operational Caveats" text={iss.material_limitations} />
              </div>
            )}

            {iss.source_links.length > 0 && (
              <div className="flex flex-wrap gap-3 pt-1">
                {iss.source_links.map((s) => (
                  <a
                    key={s.url}
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-sky-300 hover:underline"
                  >
                    {s.label} <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                ))}
              </div>
            )}
          </article>
        ))}
      </section>

      {/* Terminated Programmes Notice */}
      {terminatedIssuers.length > 0 && (
        <section className="space-y-2">
          {terminatedIssuers.map((iss) => (
            <div
              key={iss.id}
              className="rounded-xl border border-rose-500/30 bg-rose-500/[0.06] px-4 py-3 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-rose-100">{iss.name}</span>
                <DividendChip mode="terminated" label={iss.dividend_chip_label} compact />
              </div>
              <p className="mt-1 leading-relaxed text-rose-200/85">{iss.termination_notice}</p>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}

function InfoCol({ title, text }: { title: string; text: string }) {
  return (
    <div>
      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
        {title}
      </div>
      <p className="mt-1 leading-relaxed text-slate-300">{text}</p>
    </div>
  )
}
