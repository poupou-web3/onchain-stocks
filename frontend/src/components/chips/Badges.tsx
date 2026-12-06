import { useState } from 'react'
import { chain, CHAINS } from '~/lib/chains'
import { issuerName } from '~/lib/issuers'
import { formatMultiplier, formatMultiplierDeltaPct } from '~/lib/format'
import { ChainPill, Monogram, WarnIcon } from '~/components/ui/primitives'

/** @deprecated Prefer `chain()` from ~/lib/chains. Kept for older call sites. */
export const CHAIN_META = Object.fromEntries(
  Object.values(CHAINS).map((m) => [m.id, { name: m.name, short: m.short, stable: m.stable }]),
)

export function chainMeta(chainId: string) {
  return chain(chainId)
}

export function shortProviderName(issuerId: string, fallback?: string): string {
  return issuerName(issuerId, fallback)
}

export function ChainBadge({ chainId, compact = false }: { chainId: string; compact?: boolean }) {
  const m = chain(chainId)
  return <ChainPill id={chainId}>{compact ? m.short : `${m.name} · ${m.stable}`}</ChainPill>
}

export function DividendChip({
  mode,
  label,
  multiplier,
  compact = false,
}: {
  mode: string
  label?: string
  multiplier?: number | null
  compact?: boolean
}) {
  const delta = formatMultiplierDeltaPct(multiplier)
  const base =
    'inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium'

  if (mode === 'cash_stablecoin_kyc') {
    return (
      <span
        title="Standard Dinari dShares pay dividends in USD+ to wallets linked to a KYC-approved Dinari account before the record date. Holding in an unregistered wallet does not qualify."
        className={`${base} border-warn-line bg-warn-bg text-warn-soft`}
      >
        {compact ? 'Cash in USD+, KYC' : label || 'Paid in USD+ · KYC required'}
      </span>
    )
  }
  if (mode === 'terminated') {
    return <span className={`${base} border-[#4A1E22] bg-down-bg text-down`}>{label || 'Programme terminated'}</span>
  }
  return (
    <span
      title={
        multiplier
          ? `Dividends are reinvested after withholding and fees. On-chain multiplier: ${formatMultiplier(multiplier)} shares per token.`
          : 'Dividends are reinvested through the backing rather than paid out in cash.'
      }
      className={`${base} border-strong bg-transparent text-dim`}
    >
      {compact ? 'Reinvested' : label || 'Reinvested · multiplier'}
      {!compact && delta && <span className="num ml-0.5 text-ink">{delta}</span>}
    </span>
  )
}

export function PairCategoryBadge({
  category,
  stableSymbol,
}: {
  category: string
  stableSymbol?: string | null
}) {
  const label =
    category === 'canonical_stable'
      ? stableSymbol || 'Stablecoin'
      : category === 'other_stable'
        ? `Stable${stableSymbol ? ` · ${stableSymbol}` : ''}`
        : category === 'crypto'
          ? 'Crypto'
          : category === 'stock_pair'
            ? 'Stock / stock'
            : 'Other'
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded-md border border-strong px-1.5 py-px text-xs text-dim">
      {label}
    </span>
  )
}

export function TruncationNotice({ compact = false }: { compact?: boolean }) {
  return (
    <span
      title="DEX Screener returns at most 30 pools per token. More pools may exist on-chain, so totals for this token are a floor."
      className="inline-flex items-center gap-1 rounded-md border border-warn-line bg-warn-bg px-1.5 py-px text-xs font-medium text-warn"
    >
      <WarnIcon size={12} />
      {compact ? '30+ pools' : 'At the 30-pool data cap'}
    </span>
  )
}

export function StockAvatar({
  ticker,
  logoUrl,
  size = 'md',
}: {
  ticker: string
  logoUrl?: string | null
  size?: 'sm' | 'md' | 'lg'
}) {
  const [failed, setFailed] = useState(false)
  const px = size === 'lg' ? 44 : size === 'sm' ? 30 : 32
  const isGenericRobinhoodIcon = logoUrl?.includes('cdn.robinhood.com/ncw_assets/logos/')

  if (logoUrl && !isGenericRobinhoodIcon && !failed) {
    return (
      <img
        src={logoUrl}
        alt=""
        width={px}
        height={px}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="shrink-0 rounded-lg border border-[#262D39] bg-white object-contain p-0.5"
        style={{ width: px, height: px }}
      />
    )
  }
  return <Monogram text={ticker.slice(0, 2)} size={px} />
}
