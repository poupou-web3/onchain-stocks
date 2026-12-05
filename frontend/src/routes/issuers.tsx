import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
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
        'Side-by-side comparison of Coinbase (Base), Robinhood Chain, Dinari, xStocks (Backed), Ondo Global Markets, Backpack Securities, and SwarmX (terminated) covering trading vs minting, redemption, dividends, legal claim, and custody.',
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
    <div className="space-y-6">
      <div>
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-400">
          <BookOpen className="h-4 w-4" /> Permanent Reference Matrix
        </div>
        <h1 className="mt-1 text-2xl font-bold text-white sm:text-3xl">
          Issuers, Trading vs Minting, Dividends & Backing
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-400">
          Every structural rule across Coinbase (Base), Robinhood Chain, Dinari, xStocks, Ondo, Backpack Securities, and terminated programmes—so you can evaluate legal claim, dividend delivery, and redemption eligibility before buying.
        </p>
      </div>

      {/* Trading vs Minting Explainer Banner */}
      <section className="grid gap-3 rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:grid-cols-2 sm:p-5">
        <div className="rounded-xl border border-slate-800/80 bg-[#0b1117] p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <ArrowLeftRight className="h-4 w-4 text-sky-400" />
            Secondary Trading (DEX / Wallet Swap)
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
            You buy existing tokens from another holder or AMM liquidity pool. Payment goes to the seller/LP and <strong className="text-slate-200">no new tokens or backing shares are minted</strong>. 24/7 token trading does not guarantee tight spreads or 24/7 issuer redemption.
          </p>
        </div>
        <div className="rounded-xl border border-slate-800/80 bg-[#0b1117] p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            Primary Minting & Redemption (Issuer / AP)
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
            Newly issued tokens are created against newly sourced underlying shares via an issuer or Authorized Participant (AP). Redemption reverses that flow, burning tokens and returning stablecoins less fees/costs—always subject to KYC, minimums, and jurisdiction eligibility.
          </p>
        </div>
      </section>

      {/* Custody concentration alert */}
      <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/[0.07] p-4 text-xs text-amber-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        <div>
          <strong className="text-amber-100">Shared Custodian Warning:</strong> Public materials for{' '}
          <strong>Coinbase</strong>, <strong>Robinhood</strong>, and <strong>Dinari</strong> all identify{' '}
          <strong>Alpaca Securities LLC</strong> as an underlying brokerage/custody provider. Diversifying across issuers alone does not automatically diversify custody risk.
        </div>
      </div>

      {/* Category Tabs */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            { key: 'mechanics', label: 'Buying, Minting & Redemption', icon: ArrowLeftRight },
            { key: 'dividends', label: 'Dividends & Withholding', icon: Coins },
            { key: 'backing', label: 'Legal Claim, Custody & Lending', icon: ShieldCheck },
            { key: 'geo', label: 'Geographic Access & Limits', icon: Globe },
          ] as const
        ).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
              tab === key
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                : 'border-slate-800 bg-[#101822] text-slate-400 hover:text-white'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* Active Issuers Cards */}
      <section className="space-y-4">
        {activeIssuers.map((iss) => (
          <article
            key={iss.id}
            className="rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-bold text-white">{iss.name}</h2>
                  <DividendChip mode={iss.dividend_mode} label={iss.dividend_chip_label} />
                </div>
                <div className="mt-0.5 text-xs text-slate-400">{iss.legal_entity}</div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {iss.active_deployments_count > 0 ? (
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-emerald-300">
                    {iss.active_deployments_count} live tokens indexed ({iss.chains_active.join(', ')})
                  </span>
                ) : (
                  <span className="rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-0.5 text-slate-300">
                    Reference Issuer (Solana / Ethereum)
                  </span>
                )}
              </div>
            </div>

            {tab === 'mechanics' && (
              <div className="mt-4 grid gap-3 md:grid-cols-3 text-xs">
                <InfoCol title="Buying & Minting" text={iss.buying_minting_summary} />
                <InfoCol title="Selling & Redemption" text={iss.selling_redemption_summary} />
                <div className="rounded-xl border border-slate-800/80 bg-[#0b1117] p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Fees, Minimums & Windows
                  </div>
                  <div className="mt-1.5 space-y-1 font-mono text-[11px] text-slate-300">
                    <div>
                      Primary Min:{' '}
                      <span className="text-white">
                        {iss.primary_min_usd ? formatUsd(iss.primary_min_usd, false) : 'See AP / terms'}
                      </span>
                    </div>
                    <div>
                      Creation / Redeem Fees:{' '}
                      <span className="text-white">
                        {iss.creation_fee_bps !== null ? `${iss.creation_fee_bps} bps` : 'Varies'} /{' '}
                        {iss.redemption_fee_bps !== null ? `${iss.redemption_fee_bps} bps` : 'Varies'}
                      </span>
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-slate-400">{iss.trading_hours_summary}</p>
                </div>
              </div>
            )}

            {tab === 'dividends' && (
              <div className="mt-4 grid gap-3 md:grid-cols-3 text-xs">
                <InfoCol title="How Dividends Reach Holders" text={iss.dividend_details} />
                <InfoCol title="Withholding Tax Policy" text={iss.dividend_withholding_note} />
                <InfoCol title="Fees & Minimum Thresholds" text={iss.dividend_fee_note} />
              </div>
            )}

            {tab === 'backing' && (
              <div className="mt-4 grid gap-3 md:grid-cols-3 text-xs">
                <InfoCol title="Legal Claim Structure" text={iss.legal_claim_type} />
                <InfoCol
                  title="Custody & Security Agent"
                  text={`Custodian: ${iss.custodian}${iss.security_agent ? `. Security Agent: ${iss.security_agent}.` : '.'}`}
                />
                <InfoCol title="Share Lending & Limitations" text={`${iss.share_lending_policy} ${iss.material_limitations}`} />
              </div>
            )}

            {tab === 'geo' && (
              <div className="mt-4 grid gap-3 md:grid-cols-2 text-xs">
                <InfoCol title="Geographic Eligibility" text={iss.geographic_restrictions} />
                <InfoCol title="Key Operational Caveats" text={iss.material_limitations} />
              </div>
            )}

            {iss.source_links.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-3 border-t border-slate-800/70 pt-3">
                {iss.source_links.map((s) => (
                  <a
                    key={s.url}
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-300 hover:underline"
                  >
                    {s.label} <ExternalLink className="h-3 w-3" />
                  </a>
                ))}
              </div>
            )}
          </article>
        ))}
      </section>

      {/* Terminated Programmes Notice (SwarmX) */}
      {terminatedIssuers.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-rose-400">
            Terminated / Discontinued Programmes
          </h2>
          {terminatedIssuers.map((iss) => (
            <div
              key={iss.id}
              className="rounded-2xl border border-rose-500/35 bg-rose-500/[0.07] p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-rose-100">{iss.name}</h3>
                <DividendChip mode="terminated" label={iss.dividend_chip_label} />
              </div>
              <p className="mt-2 text-xs leading-relaxed text-rose-200/90">
                {iss.termination_notice}
              </p>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}

function InfoCol({ title, text }: { title: string; text: string }) {
  return (
    <div className="rounded-xl border border-slate-800/80 bg-[#0b1117] p-3">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        {title}
      </div>
      <p className="mt-1.5 leading-relaxed text-slate-300">{text}</p>
    </div>
  )
}
