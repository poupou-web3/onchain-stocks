import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, ExternalLink, Sparkles } from 'lucide-react'
import { fetchStockDecision } from '~/lib/api'
import type { DecisionResult } from '~/lib/types'
import { formatBps, formatUsd } from '~/lib/format'
import { CHAIN_SLUG_TO_EVM_ID } from '~/lib/web3'
import { ChainBadge, DepthBadge, shortProviderName } from '~/components/chips/Badges'

const ORDER_PRESETS = [500, 5_000, 25_000, 100_000]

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
  const runnerUps = active.routes.slice(1, 4)

  return (
    <div className="space-y-3">
      {/* Compact Interactive Controls */}
      <div className="grid gap-2.5 rounded-xl border border-slate-800/80 bg-[#0b1117] p-3 sm:grid-cols-2">
        <div>
          <label className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
            Order Size ($)
          </label>
          <div className="mt-1 flex items-center gap-1.5">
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
              className="w-24 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-white outline-none focus:border-emerald-500"
            />
            <div className="flex flex-wrap gap-1">
              {ORDER_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onOrderSizeChange(preset)}
                  className={`rounded-md px-1.5 py-1 font-mono text-[10px] transition ${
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
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
              Access
            </label>
            <div className="mt-1 grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => onPreferNoKycChange(false)}
                className={`rounded-lg border px-1.5 py-1 text-[11px] font-medium transition ${
                  !preferNoKyc
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                    : 'border-slate-800 bg-slate-900 text-slate-400'
                }`}
              >
                Any
              </button>
              <button
                type="button"
                onClick={() => onPreferNoKycChange(true)}
                className={`rounded-lg border px-1.5 py-1 text-[11px] font-medium transition ${
                  preferNoKyc
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                    : 'border-slate-800 bg-slate-900 text-slate-400'
                }`}
              >
                No-KYC
              </button>
            </div>
          </div>

          <div>
            <label className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
              Region
            </label>
            <div className="mt-1 grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => onJurisdictionChange('non_us')}
                className={`rounded-lg border px-1.5 py-1 text-[11px] font-medium transition ${
                  jurisdiction === 'non_us'
                    ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                    : 'border-slate-800 bg-slate-900 text-slate-400'
                }`}
              >
                Non-US
              </button>
              <button
                type="button"
                onClick={() => onJurisdictionChange('us')}
                className={`rounded-lg border px-1.5 py-1 text-[11px] font-medium transition ${
                  jurisdiction === 'us'
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                    : 'border-slate-800 bg-slate-900 text-slate-400'
                }`}
              >
                US
              </button>
            </div>
          </div>
        </div>

        <div className="sm:col-span-2 flex flex-wrap items-center gap-2 border-t border-slate-800/70 pt-2">
          <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
            Dividends:
          </span>
          {(
            [
              { id: 'any', label: 'Any' },
              { id: 'auto_reinvest', label: 'Auto-Reinvest' },
              { id: 'cash_usd', label: 'Cash USD+ (KYC)' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onDividendPrefChange(opt.id)}
              className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition ${
                dividendPref === opt.id
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Top Ranked Route */}
      {top && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.05] p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded bg-emerald-500 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-950">
                {top.recommended_channel === 'unavailable' ? 'Unavailable' : 'Best Fit'}
              </span>
              <ChainBadge chainId={top.chain_id} compact />
              <span className="text-xs font-semibold text-white">
                {shortProviderName(top.issuer_id, top.issuer_name)}{' '}
                <span className="font-mono text-slate-300">({top.token_symbol})</span>
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <DepthBadge rating={top.depth_rating} />
              <span className="font-mono text-xs font-bold text-emerald-300">{top.score}/100</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-y border-slate-800/70 py-2 font-mono text-xs">
            <div>
              <span className="font-sans text-[10px] text-slate-500 mr-1.5">TVL</span>
              <strong className="text-white">{formatUsd(top.all_tvl_usd)}</strong>
            </div>
            <div>
              <span className="font-sans text-[10px] text-slate-500 mr-1.5">Order/Pool</span>
              <strong className="text-white">
                {top.order_to_best_pool_pct !== null
                  ? `${top.order_to_best_pool_pct.toFixed(2)}%`
                  : '—'}
              </strong>
            </div>
            {top.price_vs_reference_bps !== null && (
              <div>
                <span className="font-sans text-[10px] text-slate-500 mr-1.5">vs Ref</span>
                <strong className="text-slate-200">{formatBps(top.price_vs_reference_bps)}</strong>
              </div>
            )}
            <div>
              <span className="font-sans text-[10px] text-slate-500 mr-1.5">Channel</span>
              <strong className="font-sans text-emerald-200">
                {top.recommended_channel === 'dex_swap'
                  ? 'DEX Swap'
                  : top.recommended_channel === 'primary_mint'
                    ? 'Primary Mint (KYC)'
                    : top.recommended_channel === 'unavailable'
                      ? 'Unavailable'
                      : 'Thin DEX (Use Limits)'}
              </strong>
            </div>
          </div>

          {(top.highlights.length > 0 || top.warnings.length > 0) && (
            <div className="grid gap-2 sm:grid-cols-2 text-xs">
              {top.highlights.length > 0 && (
                <ul className="space-y-1 text-emerald-200/90">
                  {top.highlights.map((h, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              )}
              {top.warnings.length > 0 && (
                <ul className="space-y-1 text-amber-200/90">
                  {top.warnings.map((w, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <span>{w}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            {onTradeRoute && top.chain_id in CHAIN_SLUG_TO_EVM_ID && (
              <button
                type="button"
                onClick={() => onTradeRoute(top.deployment_id)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Trade {top.token_symbol}
              </button>
            )}
            {top.best_pool_url && (
              <a
                href={top.best_pool_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-sky-300 hover:underline"
              >
                {top.best_pool_url.includes('geckoterminal.com')
                  ? 'Deepest pool (GeckoTerminal)'
                  : top.best_pool_url.includes('hashscan.io')
                    ? 'Deepest pool (HashScan)'
                    : 'Deepest pool'}{' '}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>
      )}

      {/* Compact Runner-Up Strip (no duplicate mega-cards) */}
      {runnerUps.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
          <span className="text-slate-500">Runner-ups:</span>
          {runnerUps.map((r) => (
            <button
              key={r.deployment_id}
              type="button"
              disabled={!onTradeRoute || !(r.chain_id in CHAIN_SLUG_TO_EVM_ID)}
              onClick={() => onTradeRoute?.(r.deployment_id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800/80 bg-[#0b1117] px-2 py-1 text-slate-300 transition enabled:hover:border-slate-700 enabled:hover:text-white"
            >
              <span className="font-mono font-semibold text-white">{r.token_symbol}</span>
              <span>{shortProviderName(r.issuer_id)}</span>
              <span className="font-mono text-slate-500">{r.score}/100</span>
            </button>
          ))}
        </div>
      )}

      {active.global_notes.length > 0 && (
        <p className="text-[11px] leading-relaxed text-slate-500">
          {active.global_notes.join(' · ')}
        </p>
      )}
    </div>
  )
}
