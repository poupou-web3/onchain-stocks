import { useState } from 'react'
import { Calculator, ChevronDown, ChevronUp, Coins, RefreshCw } from 'lucide-react'
import type { IssuerRecord, TokenDeploymentView } from '~/lib/types'
import { formatMultiplier, formatUsd, simulateDividend } from '~/lib/format'
import { ChainBadge, DividendChip } from '~/components/chips/Badges'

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

  const shares = sharesInput.trim() !== '' && Number.isFinite(Number(sharesInput)) ? Math.max(0, Number(sharesInput)) : 0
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

  const issuerMap = new Map(issuers.map((i) => [i.id, i]))

  return (
    <section className="rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-emerald-400">
            <Coins className="h-4 w-4" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Dividend Entitlement & Mechanics
            </span>
          </div>
          <h2 className="mt-1 text-lg font-bold text-white sm:text-xl">
            How Dividends Work for {ticker}
          </h2>
          <p className="mt-1 text-xs text-slate-400 sm:text-sm">
            Dividend delivery differs by issuer: either automatically reinvested via an on-chain multiplier/wrapper, or paid in USD+ stablecoin to KYC-registered wallets.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setOpenCalc((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40"
        >
          <Calculator className="h-3.5 w-3.5 text-emerald-400" />
          {openCalc ? 'Hide' : 'Try'} “What If” Simulator
          {openCalc ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Per-deployment dividend mechanics summary */}
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {deployments.map((dep) => {
          const iss = issuerMap.get(dep.issuer_id)
          const isDinariStandard = dep.dividend_mode === 'cash_stablecoin_kyc'
          return (
            <div
              key={dep.id}
              className="rounded-xl border border-slate-800 bg-[#0d141c] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ChainBadge chainId={dep.chain_id} compact />
                  <span className="font-semibold text-white">
                    {dep.issuer_name}{' '}
                    <span className="font-mono text-slate-300">({dep.token_symbol})</span>
                  </span>
                </div>
                <DividendChip
                  mode={dep.dividend_mode}
                  label={dep.dividend_chip_label}
                  multiplier={dep.ui_multiplier}
                />
              </div>

              <p className="mt-2.5 text-xs leading-relaxed text-slate-300">
                {dep.is_wrapped
                  ? 'Wrapped dShares automatically reinvest net dividends inside the wrapper share rate rather than paying cash to your wallet.'
                  : iss?.dividend_details}
              </p>

              <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-slate-800/80 bg-[#0b1117] p-2.5 text-[11px]">
                <div>
                  <span className="text-slate-500">Cash sent to wallet?</span>
                  <div className="mt-0.5 font-semibold text-white">
                    {isDinariStandard ? 'Yes (USD+, KYC wallet only)' : 'No (Auto-Reinvested)'}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Live On-Chain Multiplier</span>
                  <div className="mt-0.5 font-mono font-semibold text-emerald-300">
                    {formatMultiplier(dep.ui_multiplier)}
                  </div>
                </div>
              </div>

              {iss && (
                <div className="mt-2 text-[11px] text-slate-400">
                  <span className="font-medium text-slate-300">Withholding & Fees:</span>{' '}
                  {iss.dividend_withholding_note} {iss.dividend_fee_note}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* Optional interactive "What If" calculator */}
      {openCalc && (
        <div className="mt-4 rounded-xl border border-slate-800 bg-[#0b1117] p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                Shares / Tokens Held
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
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                Quarterly Dividend / Share ($)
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
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                US Dividend Withholding (%)
              </label>
              <div className="mt-1 flex gap-1.5">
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

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.06] p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                <Coins className="h-3.5 w-3.5" />
                Dinari Standard dShare (Cash USD+ · KYC Wallet)
              </div>
              <div className="mt-2 space-y-1 font-mono text-xs text-slate-300">
                <div className="flex justify-between">
                  <span className="text-slate-400">Gross dividend:</span>
                  <span>{formatUsd(sim.grossUsd, false)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Withholding ({withholdingPct}%):</span>
                  <span>-{formatUsd(sim.withholdingUsd, false)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-800 pt-1 font-bold text-white">
                  <span>Net USD+ payout:</span>
                  <span>{formatUsd(sim.netCashUsd, false)}</span>
                </div>
              </div>
              {!sim.dinariEligiblePayout && (
                <p className="mt-2 text-[11px] text-amber-300">
                  Below Dinari’s $0.10 minimum distribution threshold.
                </p>
              )}
            </div>

            <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                <RefreshCw className="h-3.5 w-3.5" />
                Coinbase / Robinhood (Auto-Reinvested Multiplier)
              </div>
              <label className="mt-2 block text-[11px] text-slate-400">
                Share price for reinvestment ($)
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={reinvestmentPrice}
                  onChange={(e) => setReinvestmentPrice(e.target.value)}
                  placeholder="Enter a share price"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
                />
              </label>
              <div className="mt-2 space-y-1 font-mono text-xs text-slate-300">
                <div className="flex justify-between">
                  <span className="text-slate-400">Raw token count:</span>
                  <span>{shares} tokens (unchanged)</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Added share exposure (~):</span>
                  <span className="text-emerald-300">
                    {sim.reinvestedExtraShares === null ? '—' : `+${sim.reinvestedExtraShares.toFixed(4)} shares`}
                  </span>
                </div>
                <div className="flex justify-between border-t border-slate-800 pt-1 font-bold text-white">
                  <span>New share backing:</span>
                  <span>{sim.newEffectiveShares === null ? '—' : `${sim.newEffectiveShares.toFixed(4)} shares`}</span>
                </div>
              </div>
              <p className="mt-2 text-[11px] text-slate-400">
                Coinbase sampled terms also deduct a 5% gross dividend fee (net ≈ {formatUsd(sim.coinbaseNetAfterFeeUsd, false)} reinvested).
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
