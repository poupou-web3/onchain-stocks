/**
 * Chain identity: names, the original chain palette, and how a swap happens there.
 *
 * The palette is deliberately the one the app has always used (Tailwind 400 / 300 / 500
 * shades). Do not recolour chains: users recognise them by these colours.
 */

export type ChainVm = 'EVM' | 'SVM' | 'TVM'

/** How Stocks 0nchain fills a swap on this chain. */
export type SwapSupport =
  /** Signed in-app through the official Uniswap contracts. */
  | 'uniswap'
  /** Quoted here, signed in a Solana wallet through Jupiter. */
  | 'jupiter'
  /** Listed for research only; trade on the chain's own venues. */
  | 'external'

export interface ChainMeta {
  id: string
  name: string
  short: string
  vm: ChainVm
  stable: string
  /** Dot, bar and line colour. */
  color: string
  /** Text on a tinted background. */
  light: string
  /** Tinted pill background and border. */
  tint: string
  tintLine: string
  wallet: string
  route: string
  swap: SwapSupport
  /** Typical network fee for one swap, in USD. Used only for estimates. */
  gasUsd: number
  /** Typical pool fee when the pool does not report one, as a fraction. */
  defaultPoolFee: number
}

function rgba(rgb: string, a: number) {
  return `rgba(${rgb},${a})`
}

function meta(
  id: string,
  name: string,
  short: string,
  vm: ChainVm,
  stable: string,
  color: string,
  light: string,
  rgb500: string,
  extra: Pick<ChainMeta, 'wallet' | 'route' | 'swap' | 'gasUsd' | 'defaultPoolFee'>,
): ChainMeta {
  return {
    id,
    name,
    short,
    vm,
    stable,
    color,
    light,
    tint: rgba(rgb500, 0.15),
    tintLine: rgba(rgb500, 0.35),
    ...extra,
  }
}

const EVM_UNISWAP = {
  wallet: 'Any EVM wallet',
  route: 'Uniswap, best of v4, v3, v2',
  swap: 'uniswap' as const,
  defaultPoolFee: 0.003,
}

export const CHAINS: Record<string, ChainMeta> = {
  base: meta('base', 'Base', 'Base', 'EVM', 'USDC', '#38BDF8', '#7DD3FC', '14,165,233', {
    ...EVM_UNISWAP,
    gasUsd: 0.02,
  }),
  robinhood: meta('robinhood', 'Robinhood Chain', 'Robinhood', 'EVM', 'USDG', '#34D399', '#6EE7B7', '16,185,129', {
    ...EVM_UNISWAP,
    gasUsd: 0.02,
  }),
  solana: meta('solana', 'Solana', 'Solana', 'SVM', 'USDC', '#A78BFA', '#C4B5FD', '139,92,246', {
    wallet: 'Phantom, Backpack or Solflare',
    route: 'Jupiter, best Solana route',
    swap: 'jupiter',
    gasUsd: 0.01,
    defaultPoolFee: 0.0025,
  }),
  ethereum: meta('ethereum', 'Ethereum', 'Ethereum', 'EVM', 'USDC', '#818CF8', '#A5B4FC', '99,102,241', {
    ...EVM_UNISWAP,
    gasUsd: 1.8,
  }),
  bsc: meta('bsc', 'BNB Smart Chain', 'BSC', 'EVM', 'USDT', '#FBBF24', '#FCD34D', '245,158,11', {
    ...EVM_UNISWAP,
    gasUsd: 0.05,
  }),
  arbitrum: meta('arbitrum', 'Arbitrum One', 'Arbitrum', 'EVM', 'USDC', '#3B82F6', '#93C5FD', '59,130,246', {
    wallet: 'Any EVM wallet',
    route: 'Uniswap or Camelot on Arbitrum',
    swap: 'external',
    gasUsd: 0.02,
    defaultPoolFee: 0.003,
  }),
  hedera: meta('hedera', 'Hedera', 'Hedera', 'EVM', 'USDC', '#CBD5E1', '#E2E8F0', '148,163,184', {
    wallet: 'HashPack',
    route: 'SaucerSwap or SODAX in HashPack',
    swap: 'external',
    gasUsd: 0.01,
    defaultPoolFee: 0.003,
  }),
  xlayer: meta('xlayer', 'X Layer (OKX)', 'X Layer', 'EVM', 'USDG', '#22D3EE', '#67E8F9', '6,182,212', {
    wallet: 'Any EVM wallet',
    route: 'Venues on X Layer',
    swap: 'external',
    gasUsd: 0.02,
    defaultPoolFee: 0.003,
  }),
  ink: meta('ink', 'Ink (Kraken)', 'Ink', 'EVM', 'USDG', '#E879F9', '#F0ABFC', '217,70,239', {
    wallet: 'Any EVM wallet',
    route: 'Venues on Ink',
    swap: 'external',
    gasUsd: 0.02,
    defaultPoolFee: 0.003,
  }),
  hyperevm: meta('hyperevm', 'HyperEVM', 'HyperEVM', 'EVM', 'USDC', '#2DD4BF', '#5EEAD4', '20,184,166', {
    wallet: 'Any EVM wallet',
    route: 'Venues on HyperEVM',
    swap: 'external',
    gasUsd: 0.02,
    defaultPoolFee: 0.003,
  }),
  ton: meta('ton', 'TON', 'TON', 'TVM', 'USDT', '#60A5FA', '#93C5FD', '59,130,246', {
    wallet: 'Tonkeeper or another TON wallet',
    route: 'Venues on TON',
    swap: 'external',
    gasUsd: 0.05,
    defaultPoolFee: 0.003,
  }),
}

/** Canonical left-to-right order used by every per-chain bar group. */
export const CHAIN_ORDER = [
  'base',
  'robinhood',
  'solana',
  'ethereum',
  'bsc',
  'arbitrum',
  'hedera',
  'xlayer',
  'ink',
  'hyperevm',
  'ton',
]

export function chain(id: string): ChainMeta {
  return (
    CHAINS[id] ??
    meta(id, id, id, 'EVM', 'USD', '#94A3B8', '#CBD5E1', '148,163,184', {
      wallet: 'Wallet for this chain',
      route: 'Venues on this chain',
      swap: 'external',
      gasUsd: 0.05,
      defaultPoolFee: 0.003,
    })
  )
}

export function sortChainIds(ids: Iterable<string>): string[] {
  const rank = (id: string) => {
    const i = CHAIN_ORDER.indexOf(id)
    return i === -1 ? CHAIN_ORDER.length : i
  }
  return [...new Set(ids)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

export function swapStatusLabel(id: string): { label: string; tone: 'live' | 'new' | 'external' } {
  const s = chain(id).swap
  if (s === 'uniswap') return { label: 'Live', tone: 'live' }
  if (s === 'jupiter') return { label: 'Via Jupiter', tone: 'new' }
  return { label: 'Research only', tone: 'external' }
}
