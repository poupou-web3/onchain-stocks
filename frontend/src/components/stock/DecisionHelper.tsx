import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Compass, ExternalLink, Info, Sparkles } from 'lucide-react'
import { fetchStockDecision } from '~/lib/api'
import type { DecisionResult } from '~/lib/types'
import { formatBps, formatMultiplier, formatUsd } from '~/lib/format'
import { CHAIN_SLUG_TO_EVM_ID } from '~/lib/web3'
import { ChainBadge, DepthBadge, DividendChip } from '~/components/chips/Badges'

const ORDER_PRESETS = [500, 5_000, 25_000, 100_000, 500_000]

export function DecisionHelper({
  ticker,
  initialDecision,
  orderSize,
  onOrderSizeChange,
  preferNoKyc,
  onPreferNoKycChange,
  dividendPref,
  onDividendPrefChange,
  jurisdiction,
  onJurisdictionChange,
  onTradeRoute,
}: {
  ticker: string
  initialDecision: DecisionResult
  orderSize: number
  onOrderSizeChange: (v: number) => void
  preferNoKyc: boolean
  onPreferNoKycChange: (v: boolean) => void
  dividendPref: string
  onDividendPrefChange: (v: string) => void
  jurisdiction: string
  onJurisdictionChange: (v: string) => void
  onTradeRoute?: (deploymentId: number) => void
}) {
  const [orderSizeInput, setOrderSizeInput] = useState(String(orderSize))

  useEffect(() => {
    setOrderSizeInput((prev) => {
      const parsed = Number(prev)
      if (prev.trim() !== '' && Number.isFinite(parsed) && parsed === orderSize) {
        return prev
      }
      return String(orderSize)
    })
  }, [orderSize])

  const isDefault =
    orderSize === 5_000 && !preferNoKyc && dividendPref === 'any' && jurisdiction === 'non_us'

  const { data: decision } = useQuery({
    queryKey: ['decision', ticker, orderSize, preferNoKyc, dividendPref, jurisdiction],
    queryFn: () =>
      fetchStockDecision(ticker, {
        order_size_usd: orderSize,
        prefer_no_kyc: preferNoKyc,
        dividend_pref: dividendPref,
        jurisdiction,
      }),
    initialData: isDefault ? initialDecision : undefined,
    placeholderData: (prev) => prev ?? initialDecision,
  })

  const active = decision ?? initialDecision
  const top = active.top_recommendation

  return (
    <section className="rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-emerald-400">
            <Compass className="h-4 w-4" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Where should I buy {ticker}?
            </span>
          </div>
          <h2 className="mt-1 text-lg font-bold text-white sm:text-xl">
            Interactive Route & Execution Decision Helper
          </h2>
          <p className="mt-1 text-xs text-slate-400 sm:text-sm">
            Evaluates every deployment and all observed trading pairs for {ticker} based on your order size, KYC preference, dividend preference, and jurisdiction.
          </p>
        </div>
      </div>

      {/* Interactive Controls */}
      <div className="mt-4 grid gap-3 rounded-xl border border-slate-800/80 bg-[#0b1117] p-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {/* Order size */}
        <div>
          <label className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Order Size (USD)
          </label>
          <div className="mt-1.5 flex items-center gap-1.5">
            <input
              type="text"
              inputMode="decimal"
              value={orderSizeInput}
              onChange={(e) => {
                const raw = e.target.value.replace(/,/g, '')
                if (raw === '' || /^\d*\.?\d*$/.test(raw)) {
                  setOrderSizeInput(raw)
                  if (raw !== '' && Number.isFinite(Number(raw))) {
                    onOrderSizeChange(Math.max(0, Number(raw)))
                  }
                }
              }}
              onBlur={() => {
                if (orderSizeInput.trim() === '') {
                  setOrderSizeInput('0')
                  onOrderSizeChange(0)
                }
              }}
              placeholder="0"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
            />
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {ORDER_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onOrderSizeChange(preset)}
                className={`rounded-md px-2 py-0.5 font-mono text-[11px] transition ${
                  orderSize === preset
                    ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                    : 'bg-slate-800/80 text-slate-400 hover:text-slate-200'
                }`}
              >
                {formatUsd(preset)}
              </button>
            ))}
          </div>
        </div>

        {/* Access / KYC preference */}
        <div>
          <label className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Execution Route
          </label>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onPreferNoKycChange(false)}
              className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                !preferNoKyc
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
              }`}
            >
              DEX or KYC Mint
            </button>
            <button
              type="button"
              onClick={() => onPreferNoKycChange(true)}
              className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                preferNoKyc
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
              }`}
            >
              No-KYC DEX Only
            </button>
          </div>
        </div>

        {/* Dividend preference */}
        <div>
          <label className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Dividend Style
          </label>
          <select
            value={dividendPref}
            onChange={(e) => onDividendPrefChange(e.target.value)}
            className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white outline-none focus:border-emerald-500"
          >
            <option value="any">No preference</option>
            <option value="auto_reinvest">Auto-Reinvested (Multiplier / Wrapper)</option>
            <option value="cash_usd">Paid in USD+ Cash (KYC Wallet)</option>
          </select>
        </div>

        {/* Jurisdiction */}
        <div>
          <label className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Jurisdiction Context
          </label>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onJurisdictionChange('non_us')}
              className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                jurisdiction === 'non_us'
                  ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                  : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
              }`}
            >
              Non-US / Global
            </button>
            <button
              type="button"
              onClick={() => onJurisdictionChange('us')}
              className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                jurisdiction === 'us'
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                  : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
              }`}
            >
              US Person
            </button>
          </div>
        </div>
      </div>

      {/* Top Recommendation Highlight */}
      {top && (
        <div className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-emerald-500 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-950">
                {top.recommended_channel === 'unavailable' ? 'No Eligible Route' : 'Top Ranked Route'}
              </span>
              <ChainBadge chainId={top.chain_id} compact />
              <span className="font-semibold text-white">
                {top.issuer_name} ({top.token_symbol})
              </span>
              <DividendChip
                mode={top.dividend_mode}
                label={top.dividend_chip_label}
                multiplier={top.ui_multiplier}
                compact
              />
            </div>
            <div className="flex items-center gap-2">
              <DepthBadge rating={top.depth_rating} />
              <span className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-xs font-bold text-emerald-300">
                Score {top.score}/100
              </span>
            </div>
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-4">
            <MetricBox
              label="All-Pool TVL"
              value={formatUsd(top.all_tvl_usd)}
              sub={`${top.observed_pool_count} observed pair${top.observed_pool_count === 1 ? '' : 's'}`}
            />
            <MetricBox
              label="Deepest Pool Share"
              value={
                top.order_to_best_pool_pct !== null
                  ? `${top.order_to_best_pool_pct.toFixed(2)}%`
                  : 'No pool'
              }
              sub={
                top.best_pool_tvl_usd
                  ? `${formatUsd(top.best_pool_tvl_usd)} (${top.best_pool_dex || 'DEX'} · ${top.best_pool_quote || ''})`
                  : undefined
              }
            />
            <MetricBox
              label="24h DEX Volume"
              value={formatUsd(top.all_volume_24h_usd)}
              sub={top.price_vs_reference_bps !== null ? `Spot vs ref: ${formatBps(top.price_vs_reference_bps)}` : 'Reference N/A'}
            />
            <MetricBox
              label="Suggested Channel"
              value={
                top.recommended_channel === 'dex_swap'
                  ? 'Check DEX Quote'
                  : top.recommended_channel === 'primary_mint'
                    ? 'Issuer Mint (KYC)'
                    : top.recommended_channel === 'unavailable'
                      ? 'Halted / Unavailable'
                      : 'Thin DEX (Use Limits)'
              }
              sub={top.pool_observed_at
                ? `Pool observed ${top.pool_observed_at.replace('T', ' ').slice(0, 16)} UTC`
                : `Multiplier: ${formatMultiplier(top.ui_multiplier)}`}
            />
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {top.highlights.length > 0 && (
              <ul className="space-y-1 text-xs text-emerald-200/90">
                {top.highlights.map((h, i) => (
                  <li key={i} className="flex items-start gap-1.5">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
            )}
            {top.warnings.length > 0 && (
              <ul className="space-y-1 text-xs text-amber-200/90">
                {top.warnings.map((w, i) => (
                  <li key={i} className="flex items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                    <span>{w}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            {onTradeRoute && top.chain_id in CHAIN_SLUG_TO_EVM_ID && (
              <button
                type="button"
                onClick={() => onTradeRoute(top.deployment_id)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Swap {top.token_symbol} on Uniswap
              </button>
            )}
            {top.best_pool_url && (
              <a
                href={top.best_pool_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300 hover:underline"
              >
                Inspect deepest pool on{' '}
                {top.best_pool_url.includes('geckoterminal.com') ? 'GeckoTerminal' : 'DEX Screener'}{' '}
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>
      )}

      {/* Ranked Alternatives */}
      {active.routes.length > 1 && (
        <div className="mt-3 space-y-2">
          <div className="text-xs font-medium uppercase tracking-wider text-slate-400">
            All Ranked Deployments ({active.routes.length})
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            {active.routes.slice(1).map((r) => (
              <div
                key={r.deployment_id}
                className="rounded-xl border border-slate-800 bg-[#0d141c] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <ChainBadge chainId={r.chain_id} compact />
                    <span className="text-sm font-semibold text-white">
                      {r.issuer_name} · <span className="font-mono">{r.token_symbol}</span>
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <DepthBadge rating={r.depth_rating} />
                    <span className="font-mono text-xs text-slate-300">{r.score}/100</span>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-slate-400">
                  <span>TVL: {formatUsd(r.all_tvl_usd)}</span>
                  <span>24h Vol: {formatUsd(r.all_volume_24h_usd)}</span>
                  <span>{r.observed_pool_count} pairs</span>
                </div>
                {r.warnings[0] && (
                  <p className="mt-1.5 text-xs text-amber-300/90">{r.warnings[0]}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Global research guardrails */}
      <div className="mt-4 flex flex-col gap-1 rounded-xl border border-slate-800/70 bg-slate-900/40 p-3 text-xs text-slate-400">
        {active.global_notes.map((note, idx) => (
          <div key={idx} className="flex items-start gap-2">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
            <span>{note}</span>
          </div>
        ))}
      </div>
    </section>
  )
}

function MetricBox({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-slate-800/80 bg-[#0b1117]/80 px-3 py-2">
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className="mt-0.5 font-mono text-sm font-bold text-white tabular-nums">{value}</div>
      {sub && <div className="truncate text-[11px] text-slate-500">{sub}</div>}
    </div>
  )
}
