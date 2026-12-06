import { useMemo, useState } from 'react'
import type { IssuerRecord, TokenDeploymentView } from '~/lib/types'
import { formatMultiplier, formatUsd, simulateDividend } from '~/lib/format'
import { issuerName, issuerRank } from '~/lib/issuers'
import { sortChainIds } from '~/lib/chains'
import { DividendChip } from '~/components/chips/Badges'
import { ChainPill } from '~/components/ui/primitives'

interface Policy {
  key: string
  issuerId: string
  name: string
  wrapped: boolean
  mode: string
  label: string
  symbols: string[]
  chains: string[]
  multiplier: number
  issuer?: IssuerRecord
}

function numInput(raw: string, set: (v: string) => void) {
  const v = raw.replace(/,/g, '')
  if (v === '' || /^\d*\.?\d*$/.test(v)) set(v)
}

const inputCls =
  'num mt-1 h-9 w-full rounded-lg border border-edge bg-canvas px-2.5 text-[13px] text-ink outline-none focus-visible:border-focus'

export function DividendSimulator({
  ticker,
  deployments,
  issuers,
  referencePrice,
}: {
  ticker: string
  deployments: TokenDeploymentView[]
  issuers: IssuerRecord[]
  referencePrice: number | null
}) {
  const [openCalc, setOpenCalc] = useState(false)
  const [sharesText, setSharesText] = useState('100')
  const [dpsText, setDpsText] = useState('0.25')
  const [withholding, setWithholding] = useState(30)
  const [priceText, setPriceText] = useState(referencePrice ? referencePrice.toFixed(2) : '')

  const sim = simulateDividend({
    shares: Number(sharesText) || 0,
    dividendPerShare: Number(dpsText) || 0,
    sharePriceUsd: priceText.trim() ? Number(priceText) : null,
    withholdingPct: withholding,
  })

  // One row per issuer (and wrapper), so multi-chain issuers don't repeat identical rules.
  const policies = useMemo(() => {
    const byId = new Map(issuers.map((i) => [i.id, i]))
    const grouped = new Map<string, Policy>()
    for (const d of deployments) {
      if (d.status === 'terminated') continue
      const key = `${d.issuer_id}:${d.is_wrapped ? 'w' : 's'}`
      const g = grouped.get(key)
      if (!g) {
        grouped.set(key, {
          key,
          issuerId: d.issuer_id,
          name: issuerName(d.issuer_id, d.issuer_name),
          wrapped: d.is_wrapped,
          mode: d.dividend_mode,
          label: d.dividend_chip_label,
          symbols: [d.token_symbol],
          chains: [d.chain_id],
          multiplier: d.ui_multiplier,
          issuer: byId.get(d.issuer_id),
        })
      } else {
        if (!g.symbols.includes(d.token_symbol)) g.symbols.push(d.token_symbol)
        if (!g.chains.includes(d.chain_id)) g.chains.push(d.chain_id)
        if (Math.abs(d.ui_multiplier - 1) > Math.abs(g.multiplier - 1)) g.multiplier = d.ui_multiplier
      }
    }
    return [...grouped.values()].sort((a, b) => issuerRank(a.issuerId) - issuerRank(b.issuerId))
  }, [deployments, issuers])

  return (
    <div className="flex flex-col gap-4">
      <ul className="m-0 list-none divide-y divide-row p-0">
        {policies.map((p) => (
          <li key={p.key} className="flex flex-col gap-1.5 py-3 first:pt-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-ink">
                  {p.name}
                  {p.wrapped ? ' (wrapped)' : ''}
                </span>
                <span className="font-mono text-xs text-muted">{p.symbols.join(', ')}</span>
                {sortChainIds(p.chains).map((c) => (
                  <ChainPill key={c} id={c} size="sm" />
                ))}
              </div>
              <span className="flex items-center gap-2">
                <DividendChip mode={p.mode} label={p.label} multiplier={p.multiplier} compact />
                {Math.abs(p.multiplier - 1) > 0.0001 && (
                  <span className="num text-xs text-dim" title="Shares backing each token today">
                    {formatMultiplier(p.multiplier)} per token
                  </span>
                )}
              </span>
            </div>
            <p className="m-0 text-[13px] leading-relaxed text-dim">
              {p.wrapped
                ? 'Wrapped dShares reinvest net dividends inside the wrapper share rate instead of paying cash.'
                : p.issuer?.dividend_details}
            </p>
            {p.issuer && (p.issuer.dividend_withholding_note || p.issuer.dividend_fee_note) && (
              <p className="m-0 text-xs text-muted">
                {[p.issuer.dividend_withholding_note, p.issuer.dividend_fee_note].filter(Boolean).join(' ')}
              </p>
            )}
          </li>
        ))}
      </ul>

      <div>
        <button
          type="button"
          aria-expanded={openCalc}
          onClick={() => setOpenCalc((v) => !v)}
          className="h-8 rounded-lg border border-strong bg-transparent px-3 text-xs font-medium text-ink hover:border-focus"
        >
          {openCalc ? 'Hide' : 'Open'} the dividend calculator
        </button>

        {openCalc && (
          <div className="mt-3 flex flex-col gap-3 rounded-lg border border-line bg-canvas p-4">
            <p className="m-0 text-xs text-muted">
              What one {ticker} dividend looks like under each treatment. Enter your own figures; nothing here is fetched.
            </p>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block text-xs text-muted">
                Shares held
                <input className={inputCls} inputMode="decimal" value={sharesText} onChange={(e) => numInput(e.target.value, setSharesText)} />
              </label>
              <label className="block text-xs text-muted">
                Dividend per share ($)
                <input className={inputCls} inputMode="decimal" value={dpsText} onChange={(e) => numInput(e.target.value, setDpsText)} />
              </label>
              <div className="text-xs text-muted">
                <span id="wh-label">US withholding</span>
                <div role="group" aria-labelledby="wh-label" className="mt-1 flex gap-1">
                  {[0, 15, 30].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      aria-pressed={withholding === rate}
                      onClick={() => setWithholding(rate)}
                      className={`num h-9 flex-1 rounded-lg border text-[13px] ${
                        withholding === rate ? 'border-focus bg-chip text-ink' : 'border-edge bg-transparent text-dim'
                      }`}
                    >
                      {rate}%
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-line bg-surface p-3.5">
                <div className="text-[13px] font-semibold">Paid in cash (Dinari dShares)</div>
                <dl className="num m-0 mt-2 grid grid-cols-[1fr_auto] gap-y-1 text-[13px]">
                  <dt className="text-muted">Gross</dt>
                  <dd className="m-0 text-right">{formatUsd(sim.grossUsd, false)}</dd>
                  <dt className="text-muted">Withholding ({withholding}%)</dt>
                  <dd className="m-0 text-right">−{formatUsd(sim.withholdingUsd, false)}</dd>
                  <dt className="border-t border-row pt-1 font-semibold">Net in USD+</dt>
                  <dd className="m-0 border-t border-row pt-1 text-right font-semibold">{formatUsd(sim.netCashUsd, false)}</dd>
                </dl>
                {!sim.dinariEligiblePayout && (
                  <p className="m-0 mt-2 text-xs text-warn-soft">Below Dinari’s $0.10 minimum distribution.</p>
                )}
              </div>
              <div className="rounded-lg border border-line bg-surface p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold">Reinvested (multiplier)</span>
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    Price $
                    <input
                      className="num h-7 w-20 rounded-md border border-edge bg-canvas px-2 text-xs text-ink outline-none focus-visible:border-focus"
                      inputMode="decimal"
                      value={priceText}
                      onChange={(e) => numInput(e.target.value, setPriceText)}
                      aria-label="Share price used for reinvestment"
                    />
                  </label>
                </div>
                <dl className="num m-0 mt-2 grid grid-cols-[1fr_auto] gap-y-1 text-[13px]">
                  <dt className="text-muted">Added shares</dt>
                  <dd className="m-0 text-right text-up">
                    {sim.reinvestedExtraShares === null ? '—' : `+${sim.reinvestedExtraShares.toFixed(4)}`}
                  </dd>
                  <dt className="border-t border-row pt-1 font-semibold">New backing</dt>
                  <dd className="m-0 border-t border-row pt-1 text-right font-semibold">
                    {sim.newEffectiveShares === null ? '—' : `${sim.newEffectiveShares.toFixed(4)} sh`}
                  </dd>
                </dl>
                <p className="m-0 mt-2 text-xs text-muted">
                  Coinbase terms also deduct a 5% fee on gross dividends (net ≈ {formatUsd(sim.coinbaseNetAfterFeeUsd, false)}).
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
