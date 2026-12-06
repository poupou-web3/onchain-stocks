import { useMemo, useState } from 'react'
import { Calculator, ChevronDown, ChevronUp, Coins, RefreshCw } from 'lucide-react'
import type { IssuerRecord, TokenDeploymentView } from '~/lib/types'
import { formatMultiplier, formatUsd, simulateDividend } from '~/lib/format'
import { chainMeta, DividendChip, shortProviderName } from '~/components/chips/Badges'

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
  const [sharesInput, setSharesInput] = useState('100')
  const [dividendInput, setDividendInput] = useState(ticker === 'NKE' ? '0.41' : '0.25')
  const [withholdingPct, setWithholdingPct] = useState(30)
  const [reinvestmentPrice, setReinvestmentPrice] = useState(referencePrice?.toString() ?? '')

  const shares =
    sharesInput.trim() !== '' && Number.isFinite(Number(sharesInput))
      ? Math.max(0, Number(sharesInput))
      : 0
  const dividendPerShare =
    dividendInput.trim() !== '' && Number.isFinite(Number(dividendInput))
      ? Math.max(0, Number(dividendInput))
      : 0

  const sim = simulateDividend({
    shares,
    dividendPerShare,
    sharePriceUsd: reinvestmentPrice.trim() ? Number(reinvestmentPrice) : null,
    withholdingPct,
  })

  // Deduplicate by (issuer_id, is_wrapped) so multi-chain issuers don't repeat identical rules 3-4×
  const uniquePolicies = useMemo(() => {
    const issuerMap = new Map(issuers.map((i) => [i.id, i]))
    const grouped = new Map<
      string,
      {
        key: string
        issuerId: string
        issuerName: string
        isWrapped: boolean
        dividendMode: string
        dividendLabel: string
        symbols: string[]
        chains: string[]
        multiplier: number
        issuer?: IssuerRecord
      }
    >()

    for (const dep of deployments) {
      const key = `${dep.issuer_id}:${dep.is_wrapped ? 'wrapped' : 'std'}`
      const existing = grouped.get(key)
      if (!existing) {
        grouped.set(key, {
          key,
          issuerId: dep.issuer_id,
          issuerName: shortProviderName(dep.issuer_id, dep.issuer_name),
          isWrapped: dep.is_wrapped,
          dividendMode: dep.dividend_mode,
          dividendLabel: dep.dividend_chip_label,
          symbols: [dep.token_symbol],
          chains: [dep.chain_id],
          multiplier: dep.ui_multiplier,
          issuer: issuerMap.get(dep.issuer_id),
        })
      } else {
        if (!existing.symbols.includes(dep.token_symbol)) existing.symbols.push(dep.token_symbol)
        if (!existing.chains.includes(dep.chain_id)) existing.chains.push(dep.chain_id)
        if (Math.abs(dep.ui_multiplier - 1) > Math.abs(existing.multiplier - 1)) {
          existing.multiplier = dep.ui_multiplier
        }
      }
    }
    return Array.from(grouped.values())
  }, [deployments, issuers])

  return (
    <div className="space-y-3">
      {/* Deduplicated per-issuer dividend policies */}
      <div className="divide-y divide-slate-800/60 rounded-xl border border-slate-800/80 bg-[#0b1117]">
        {uniquePolicies.map((pol) => {
          const isDinariStandard = pol.dividendMode === 'cash_stablecoin_kyc'
          return (
            <div key={pol.key} className="p-3.5 text-xs space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-white">
                    {pol.issuerName}
                    {pol.isWrapped ? ' (Wrapped)' : ''}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {pol.symbols.join(', ')}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    ({pol.chains.map((c) => chainMeta(c).short).join(', ')})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <DividendChip
                    mode={pol.dividendMode}
                    label={pol.dividendLabel}
                    multiplier={pol.multiplier}
                    compact
                  />
                  {Math.abs(pol.multiplier - 1) > 0.0001 && (
                    <span className="font-mono text-[11px] text-emerald-300">
                      {formatMultiplier(pol.multiplier)}
                    </span>
                  )}
                </div>
              </div>

              <p className="leading-relaxed text-slate-300">
                {pol.isWrapped
                  ? 'Wrapped dShares automatically reinvest net dividends inside the wrapper share rate rather than paying cash.'
                  : pol.issuer?.dividend_details}
              </p>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400">
                <span>
                  Payout:{' '}
                  <strong className="text-slate-200">
                    {isDinariStandard ? 'USD+ cash (KYC wallet only)' : 'Auto-reinvested'}
                  </strong>
                </span>
                {pol.issuer && (
                  <span>
                    {pol.issuer.dividend_withholding_note} {pol.issuer.dividend_fee_note}
                  </span>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {/* Collapsible "What If" Calculator */}
      <div>
        <button
          type="button"
          onClick={() => setOpenCalc((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0b1117] px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-emerald-500/40 hover:text-white"
        >
          <Calculator className="h-3.5 w-3.5 text-emerald-400" />
          {openCalc ? 'Hide' : 'Open'} Dividend What-If Calculator
          {openCalc ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {openCalc && (
          <div className="mt-2.5 rounded-xl border border-slate-800/80 bg-[#0b1117] p-3.5 space-y-3">
            <div className="grid gap-2.5 sm:grid-cols-3">
              <div>
                <label className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                  Shares Held
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={sharesInput}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/,/g, '')
                    if (raw === '' || /^\d*\.?\d*$/.test(raw)) setSharesInput(raw)
                  }}
                  onBlur={() => {
                    if (sharesInput.trim() === '') setSharesInput('0')
                  }}
                  placeholder="0"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                  Dividend / Share ($)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={dividendInput}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/,/g, '')
                    if (raw === '' || /^\d*\.?\d*$/.test(raw)) setDividendInput(raw)
                  }}
                  onBlur={() => {
                    if (dividendInput.trim() === '') setDividendInput('0')
                  }}
                  placeholder="0"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                  US Withholding
                </label>
                <div className="mt-1 flex gap-1">
                  {[0, 15, 30].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => setWithholdingPct(rate)}
                      className={`flex-1 rounded-lg border py-1.5 font-mono text-xs transition ${
                        withholdingPct === rate
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                          : 'border-slate-800 bg-slate-900 text-slate-400'
                      }`}
                    >
                      {rate}%
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="rounded-lg border border-amber-500/20 bg-amber-500/[0.04] p-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                  <Coins className="h-3.5 w-3.5" />
                  Cash USD+ (Dinari Standard)
                </div>
                <div className="mt-2 space-y-1 font-mono text-xs text-slate-300">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Gross</span>
                    <span>{formatUsd(sim.grossUsd, false)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Withholding ({withholdingPct}%)</span>
                    <span>-{formatUsd(sim.withholdingUsd, false)}</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-800 pt-1 font-bold text-white">
                    <span>Net payout</span>
                    <span>{formatUsd(sim.netCashUsd, false)}</span>
                  </div>
                </div>
                {!sim.dinariEligiblePayout && (
                  <p className="mt-1.5 text-[11px] text-amber-300">
                    Below Dinari’s $0.10 minimum distribution threshold.
                  </p>
                )}
              </div>

              <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/[0.04] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                    <RefreshCw className="h-3.5 w-3.5" />
                    Auto-Reinvested Multiplier
                  </span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    value={reinvestmentPrice}
                    onChange={(e) => setReinvestmentPrice(e.target.value)}
                    placeholder="Price $"
                    title="Share price for reinvestment ($)"
                    className="w-20 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-white outline-none"
                  />
                </div>
                <div className="mt-2 space-y-1 font-mono text-xs text-slate-300">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Added exposure</span>
                    <span className="text-emerald-300">
                      {sim.reinvestedExtraShares === null
                        ? '—'
                        : `+${sim.reinvestedExtraShares.toFixed(4)} sh`}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-slate-800 pt-1 font-bold text-white">
                    <span>New share backing</span>
                    <span>
                      {sim.newEffectiveShares === null
                        ? '—'
                        : `${sim.newEffectiveShares.toFixed(4)} sh`}
                    </span>
                  </div>
                </div>
                <p className="mt-1.5 text-[10px] text-slate-400">
                  Coinbase terms also deduct a 5% gross dividend fee (net ≈{' '}
                  {formatUsd(sim.coinbaseNetAfterFeeUsd, false)}).
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
