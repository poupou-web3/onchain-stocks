export function formatUsd(value: number | null | undefined, compact = true): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  if (value === 0) return '$0'
  const abs = Math.abs(value)
  if (compact) {
    if (abs >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`
    if (abs >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`
    if (abs >= 1_000) return `$${(value / 1_000).toFixed(1)}k`
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: abs < 10 ? 4 : 2,
  }).format(value)
}

export function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value) || value <= 0) return '—'
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: value < 1 ? 4 : 2,
  }).format(value)
}

export function formatNumber(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: digits,
  }).format(value)
}

export function formatMultiplier(mult: number | null | undefined): string {
  if (mult === null || mult === undefined || Number.isNaN(mult)) return '1.0000×'
  return `${mult.toFixed(5)}×`
}

export function formatMultiplierDeltaPct(mult: number | null | undefined): string | null {
  if (!mult || mult <= 1.000001) return null
  return `+${((mult - 1) * 100).toFixed(3)}%`
}

export function formatBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || Number.isNaN(bps)) return '—'
  const sign = bps >= 0 ? '+' : ''
  return `${sign}${bps.toFixed(0)} bps`
}

export function formatFeePips(
  feePips: number | null | undefined,
  isDynamic = false,
): string {
  if (isDynamic) return feePips == null ? 'Dynamic' : `Dynamic · ${formatFeePips(feePips)}`
  if (feePips === null || feePips === undefined || Number.isNaN(feePips)) return '—'
  if (feePips === 0) return '0%'
  const pct = feePips / 10_000
  if (pct >= 1) return `${pct.toFixed(2).replace(/\.?0+$/, '')}%`
  if (pct >= 0.01) return `${pct.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}%`
  return `${pct.toFixed(4)}%`
}

export function formatPct(ratio: number | null | undefined, digits = 1): string {
  if (ratio === null || ratio === undefined || Number.isNaN(ratio)) return '—'
  return `${(ratio * 100).toFixed(digits)}%`
}

export function shortenAddress(addr: string): string {
  if (!addr || addr.length < 12) return addr
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
  if (diffSec < 60) return `${diffSec}s ago`
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`
  return `${Math.floor(diffSec / 86400)}d ago`
}

export interface DividendSimulation {
  grossUsd: number
  withholdingUsd: number
  netCashUsd: number
  dinariEligiblePayout: boolean
  reinvestedExtraShares: number | null
  newEffectiveShares: number | null
  coinbaseNetAfterFeeUsd: number
}

export function simulateDividend(params: {
  shares: number
  dividendPerShare: number
  sharePriceUsd: number | null
  withholdingPct: number
}): DividendSimulation {
  const shares = Math.max(0, params.shares)
  const dps = Math.max(0, params.dividendPerShare)
  const price = params.sharePriceUsd
  const wh = Math.min(100, Math.max(0, params.withholdingPct)) / 100

  const grossUsd = shares * dps
  const withholdingUsd = grossUsd * wh
  const netCashUsd = grossUsd - withholdingUsd
  const dinariEligiblePayout = netCashUsd >= 0.1
  const reinvestedExtraShares = price !== null && Number.isFinite(price) && price > 0
    ? netCashUsd / price
    : null
  const newEffectiveShares = reinvestedExtraShares === null ? null : shares + reinvestedExtraShares
  // Sampled Coinbase AAPL prospectus notes 5% fee on gross distributions in addition to withholding
  const coinbaseNetAfterFeeUsd = Math.max(0, netCashUsd - grossUsd * 0.05)

  return {
    grossUsd,
    withholdingUsd,
    netCashUsd,
    dinariEligiblePayout,
    reinvestedExtraShares,
    newEffectiveShares,
    coinbaseNetAfterFeeUsd,
  }
}

/** "1 stock", "3 stocks". */
export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? word : many}`
}
