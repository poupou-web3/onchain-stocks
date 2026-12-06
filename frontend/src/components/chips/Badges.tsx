import { useState } from 'react'
import { AlertTriangle, Coins, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react'
import { formatMultiplier, formatMultiplierDeltaPct } from '~/lib/format'

export const CHAIN_META: Record<
  string,
  {
    name: string
    short: string
    stable: string
    dot: string
    bar: string
    pill: string
    text: string
  }
> = {
  base: {
    name: 'Base',
    short: 'Base',
    stable: 'USDC',
    dot: 'bg-sky-400',
    bar: 'bg-sky-400',
    pill: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    text: 'text-sky-300',
  },
  robinhood: {
    name: 'Robinhood Chain',
    short: 'Robinhood',
    stable: 'USDG',
    dot: 'bg-emerald-400',
    bar: 'bg-emerald-400',
    pill: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    text: 'text-emerald-300',
  },
  solana: {
    name: 'Solana',
    short: 'Solana',
    stable: 'USDC',
    dot: 'bg-violet-400',
    bar: 'bg-violet-400',
    pill: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
    text: 'text-violet-300',
  },
  ethereum: {
    name: 'Ethereum',
    short: 'Ethereum',
    stable: 'USDC',
    dot: 'bg-indigo-400',
    bar: 'bg-indigo-400',
    pill: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
    text: 'text-indigo-300',
  },
  bsc: {
    name: 'BNB Smart Chain',
    short: 'BSC',
    stable: 'USDT',
    dot: 'bg-amber-400',
    bar: 'bg-amber-400',
    pill: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    text: 'text-amber-300',
  },
  xlayer: {
    name: 'X Layer (OKX)',
    short: 'X Layer',
    stable: 'USDG',
    dot: 'bg-cyan-400',
    bar: 'bg-cyan-400',
    pill: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    text: 'text-cyan-300',
  },
  ink: {
    name: 'Ink (Kraken)',
    short: 'Ink',
    stable: 'USDG',
    dot: 'bg-fuchsia-400',
    bar: 'bg-fuchsia-400',
    pill: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30',
    text: 'text-fuchsia-300',
  },
  hyperevm: {
    name: 'HyperEVM',
    short: 'HyperEVM',
    stable: 'USDC',
    dot: 'bg-teal-400',
    bar: 'bg-teal-400',
    pill: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
    text: 'text-teal-300',
  },
  ton: {
    name: 'TON',
    short: 'TON',
    stable: 'USDT',
    dot: 'bg-blue-400',
    bar: 'bg-blue-400',
    pill: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
    text: 'text-blue-300',
  },
  hedera: {
    name: 'Hedera',
    short: 'Hedera',
    stable: 'USDC',
    dot: 'bg-lime-400',
    bar: 'bg-lime-400',
    pill: 'bg-lime-500/15 text-lime-300 border-lime-500/30',
    text: 'text-lime-300',
  },
}

export const PROVIDER_SHORT_NAMES: Record<string, string> = {
  coinbase: 'Coinbase',
  robinhood: 'Robinhood',
  dinari: 'Dinari',
  xstocks: 'xStocks',
  ondo: 'Ondo',
  backpack: 'Backpack',
  sodax: 'SODAX',
  swarmx: 'SwarmX',
}

export function shortProviderName(issuerId: string, fallback?: string): string {
  return PROVIDER_SHORT_NAMES[issuerId] || fallback || issuerId
}

export function chainMeta(chainId: string) {
  return (
    CHAIN_META[chainId] || {
      name: chainId,
      short: chainId,
      stable: 'USD',
      dot: 'bg-slate-400',
      bar: 'bg-slate-400',
      pill: 'bg-slate-700/50 text-slate-300 border-slate-600',
      text: 'text-slate-300',
    }
  )
}

export function ChainBadge({ chainId, compact = false }: { chainId: string; compact?: boolean }) {
  const m = chainMeta(chainId)
  const label = compact ? m.short : `${m.name} · ${m.stable}`
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${m.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
      {label}
    </span>
  )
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

  if (mode === 'cash_stablecoin_kyc') {
    return (
      <span
        title="Standard Dinari dShares pay dividends in USD+ to wallets linked to a KYC-approved Dinari account before the record cutoff. Holding in an unregistered DeFi wallet does not qualify."
        className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-300 whitespace-nowrap"
      >
        <Coins className="h-3 w-3 shrink-0" />
        {compact ? 'Paid in USD+ (KYC)' : label || 'Paid in USD+ · KYC Required'}
      </span>
    )
  }

  if (mode === 'auto_reinvest_wrapper') {
    return (
      <span
        title="Wrapped dShares reinvest net dividends inside the wrapper exchange rate automatically."
        className="inline-flex items-center gap-1 rounded-full border border-cyan-500/35 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-medium text-cyan-300 whitespace-nowrap"
      >
        <Sparkles className="h-3 w-3 shrink-0" />
        {compact ? 'Auto-Reinvest (Wrapper)' : label || 'Auto-Reinvested · Wrapper'}
      </span>
    )
  }

  if (mode === 'terminated') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-300 whitespace-nowrap">
        <ShieldAlert className="h-3 w-3 shrink-0" />
        {label || 'Programme Terminated'}
      </span>
    )
  }

  return (
    <span
      title={
        multiplier
          ? `Dividends are automatically reinvested after withholding/fees. Live on-chain multiplier: ${formatMultiplier(multiplier)} shares per token.`
          : 'Dividends are reflected via reinvestment/backing rather than a separate cash payout.'
      }
      className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 whitespace-nowrap"
    >
      <RefreshCw className="h-3 w-3 shrink-0" />
      <span>{compact ? 'Auto-Reinvested' : label || 'Auto-Reinvested · Multiplier'}</span>
      {!compact && delta && (
        <span className="ml-0.5 rounded bg-emerald-500/20 px-1 font-mono text-[10px] text-emerald-200">
          {delta}
        </span>
      )}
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
  switch (category) {
    case 'canonical_stable':
      return (
        <span className="inline-flex items-center rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
          Canonical {stableSymbol || 'Stable'}
        </span>
      )
    case 'other_stable':
      return (
        <span className="inline-flex items-center rounded-md border border-teal-500/30 bg-teal-500/15 px-2 py-0.5 text-[11px] font-medium text-teal-300">
          Stablecoin{stableSymbol ? ` (${stableSymbol})` : ''}
        </span>
      )
    case 'crypto':
      return (
        <span className="inline-flex items-center rounded-md border border-violet-500/30 bg-violet-500/15 px-2 py-0.5 text-[11px] font-medium text-violet-300">
          Crypto Pair
        </span>
      )
    case 'stock_pair':
      return (
        <span className="inline-flex items-center rounded-md border border-sky-500/30 bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
          Stock / Stock
        </span>
      )
    default:
      return (
        <span className="inline-flex items-center rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
          Other Pair
        </span>
      )
  }
}

export function DepthBadge({ rating }: { rating: string }) {
  const styles: Record<string, string> = {
    comfortable: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
    moderate: 'border-amber-500/35 bg-amber-500/15 text-amber-300',
    thin: 'border-orange-500/35 bg-orange-500/15 text-orange-300',
    no_pool: 'border-slate-700 bg-slate-800/80 text-slate-400',
  }
  const labels: Record<string, string> = {
    comfortable: 'Low Order / TVL',
    moderate: 'Moderate Order / TVL',
    thin: 'High Order / TVL',
    no_pool: 'No Observed Pool',
    stale: 'Stale Pool Data',
  }
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles[rating] || styles.no_pool}`}
    >
      {labels[rating] || rating}
    </span>
  )
}

export function TruncationNotice({ compact = false }: { compact?: boolean }) {
  return (
    <span
      title="Upstream DEX API returned its per-token pool cap (30 on DEX Screener / 20 on GeckoTerminal). Additional on-chain pools may exist."
      className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
    >
      <AlertTriangle className="h-3 w-3 shrink-0" />
      {compact ? '30+ cap' : '30-pool upstream API ceiling'}
    </span>
  )
}

const MONOGRAM_PALETTES = [
  'bg-sky-500/12 text-sky-300 border-sky-500/25',
  'bg-emerald-500/12 text-emerald-300 border-emerald-500/25',
  'bg-violet-500/12 text-violet-300 border-violet-500/25',
  'bg-amber-500/12 text-amber-300 border-amber-500/25',
  'bg-cyan-500/12 text-cyan-300 border-cyan-500/25',
  'bg-rose-500/12 text-rose-300 border-rose-500/25',
]

function paletteForTicker(ticker: string): string {
  let hash = 0
  for (let i = 0; i < ticker.length; i++) {
    hash = (hash * 31 + ticker.charCodeAt(i)) >>> 0
  }
  return MONOGRAM_PALETTES[hash % MONOGRAM_PALETTES.length]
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
  const dims =
    size === 'lg' ? 'h-12 w-12 text-sm' : size === 'sm' ? 'h-7 w-7 text-[10px]' : 'h-8 w-8 text-[11px]'

  const isGenericRobinhoodIcon = logoUrl?.includes('cdn.robinhood.com/ncw_assets/logos/')

  if (logoUrl && !isGenericRobinhoodIcon && !failed) {
    return (
      <img
        src={logoUrl}
        alt={`${ticker} logo`}
        loading="lazy"
        onError={() => setFailed(true)}
        className={`${dims} shrink-0 rounded-lg border border-slate-800 bg-white/95 object-contain p-0.5`}
      />
    )
  }

  return (
    <div
      className={`${dims} flex shrink-0 items-center justify-center rounded-lg border font-mono font-bold tracking-tight ${paletteForTicker(ticker)}`}
    >
      {ticker.slice(0, 4)}
    </div>
  )
}
