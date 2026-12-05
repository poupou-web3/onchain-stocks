import { createConfig, http } from 'wagmi'
import { base, bsc, mainnet } from 'wagmi/chains'
import { injected } from 'wagmi/connectors'
import { defineChain, erc20Abi, formatUnits, parseUnits, type Address } from 'viem'

export const NATIVE_TOKEN_ADDRESS: Address = '0x0000000000000000000000000000000000000000'
export const PERMIT2_ADDRESS: Address = '0x000000000022D473030F116dDEE9F6B43aC78BA3'

/**
 * Custom viem chain definition for Robinhood Chain Mainnet (Chain ID 4663).
 * Arbitrum Nitro L2 with official Uniswap v2/v3/v4, UniversalRouter 2.1.2, and Permit2 deployments.
 */
export const robinhoodChain = defineChain({
  id: 4663,
  name: 'Robinhood Chain',
  nativeCurrency: {
    name: 'Ether',
    symbol: 'ETH',
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood.drpc.org'],
    },
  },
  blockExplorers: {
    default: {
      name: 'Blockscout',
      url: 'https://robinhoodchain.blockscout.com',
    },
  },
})

export const SUPPORTED_EVM_CHAINS = [base, robinhoodChain, mainnet, bsc] as const
export type SupportedEvmChainId = (typeof SUPPORTED_EVM_CHAINS)[number]['id']

export const CHAIN_SLUG_TO_EVM_ID: Record<string, SupportedEvmChainId> = {
  base: 8453,
  robinhood: 4663,
  ethereum: 1,
  bsc: 56,
}

export const EVM_ID_TO_CHAIN_SLUG: Record<number, string> = {
  8453: 'base',
  4663: 'robinhood',
  1: 'ethereum',
  56: 'bsc',
}

export interface QuoteTokenOption {
  symbol: string
  name: string
  address: Address
  decimals: number
  isNative: boolean
  isStable: boolean
}

export const PAY_TOKENS_BY_CHAIN: Record<SupportedEvmChainId, QuoteTokenOption[]> = {
  8453: [
    {
      symbol: 'USDC',
      name: 'USD Coin',
      address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      decimals: 6,
      isNative: false,
      isStable: true,
    },
    {
      symbol: 'ETH',
      name: 'Ether',
      address: NATIVE_TOKEN_ADDRESS,
      decimals: 18,
      isNative: true,
      isStable: false,
    },
    {
      symbol: 'WETH',
      name: 'Wrapped Ether',
      address: '0x4200000000000000000000000000000000000006',
      decimals: 18,
      isNative: false,
      isStable: false,
    },
  ],
  4663: [
    {
      symbol: 'USDG',
      name: 'Global Dollar',
      address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
      decimals: 6,
      isNative: false,
      isStable: true,
    },
    {
      symbol: 'ETH',
      name: 'Ether',
      address: NATIVE_TOKEN_ADDRESS,
      decimals: 18,
      isNative: true,
      isStable: false,
    },
    {
      symbol: 'WETH',
      name: 'Wrapped Ether',
      address: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73',
      decimals: 18,
      isNative: false,
      isStable: false,
    },
  ],
  1: [
    {
      symbol: 'USDC',
      name: 'USD Coin',
      address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      decimals: 6,
      isNative: false,
      isStable: true,
    },
    {
      symbol: 'USDT',
      name: 'Tether USD',
      address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
      decimals: 6,
      isNative: false,
      isStable: true,
    },
    {
      symbol: 'ETH',
      name: 'Ether',
      address: NATIVE_TOKEN_ADDRESS,
      decimals: 18,
      isNative: true,
      isStable: false,
    },
    {
      symbol: 'WETH',
      name: 'Wrapped Ether',
      address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
      decimals: 18,
      isNative: false,
      isStable: false,
    },
  ],
  56: [
    {
      symbol: 'USDT',
      name: 'Tether USD',
      address: '0x55d398326f99059fF775485246999027B3197955',
      decimals: 18,
      isNative: false,
      isStable: true,
    },
    {
      symbol: 'USDC',
      name: 'USD Coin',
      address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d',
      decimals: 18,
      isNative: false,
      isStable: true,
    },
    {
      symbol: 'BNB',
      name: 'BNB',
      address: NATIVE_TOKEN_ADDRESS,
      decimals: 18,
      isNative: true,
      isStable: false,
    },
    {
      symbol: 'WBNB',
      name: 'Wrapped BNB',
      address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
      decimals: 18,
      isNative: false,
      isStable: false,
    },
  ],
}

export interface ChainUniswapContracts {
  universalRouter: Address
  permit2: Address
  v4PoolManager: Address
  v4Quoter: Address
  v4StateView: Address
  v3QuoterV2: Address
  explorerBaseUrl: string
}

export const UNISWAP_CONTRACTS_BY_CHAIN: Record<SupportedEvmChainId, ChainUniswapContracts> = {
  8453: {
    universalRouter: '0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40',
    permit2: PERMIT2_ADDRESS,
    v4PoolManager: '0x498581fF718922c3f8e6A244956aF099B2652b2b',
    v4Quoter: '0xE1A6C5803e3c44368b171BD680c7D32dfc92CA47',
    v4StateView: '0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71',
    v3QuoterV2: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a',
    explorerBaseUrl: 'https://basescan.org',
  },
  4663: {
    universalRouter: '0x204FAca1764B154221e35c0d20aBb3c525710498',
    permit2: PERMIT2_ADDRESS,
    v4PoolManager: '0x8366a39CC670B4001A1121B8F6A443A643e40951',
    v4Quoter: '0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94',
    v4StateView: '0xF3334192D15450CdD385c8B70e03f9A6bD9E673b',
    v3QuoterV2: '0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7',
    explorerBaseUrl: 'https://robinhoodchain.blockscout.com',
  },
  1: {
    universalRouter: '0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85',
    permit2: PERMIT2_ADDRESS,
    v4PoolManager: '0x000000000004444c5dc75cB358380D2e3dE08A90',
    v4Quoter: '0x99bd42B2B22e531f283b7F8a86dFf631EB16A9D1',
    v4StateView: '0x7fFE42C4a5DEeA5b0feC41C94C136Cf115597227',
    v3QuoterV2: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
    explorerBaseUrl: 'https://etherscan.io',
  },
  56: {
    universalRouter: '0xDc264714F68d84CF29BC605589405E78bDBE7C9f',
    permit2: PERMIT2_ADDRESS,
    v4PoolManager: '0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF',
    v4Quoter: '0x95C086d7fE28AdD842ee220fef225a777474d781',
    v4StateView: '0xd13Dd3D6E93f276FAfc9Db9E6BB47C1180aeE0c4',
    v3QuoterV2: '0x78D78E420Da98ad378D7799bE8f4AF69033EB077',
    explorerBaseUrl: 'https://bscscan.com',
  },
}

export function isSupportedEvmChainId(chainId: number | undefined): chainId is SupportedEvmChainId {
  return chainId === 8453 || chainId === 4663 || chainId === 1 || chainId === 56
}

export function isEvmAddress(addr: string | null | undefined): addr is Address {
  return typeof addr === 'string' && /^0x[a-fA-F0-9]{40}$/.test(addr.trim())
}

export function isUniswapDexId(dexId: string): boolean {
  const lower = dexId.toLowerCase()
  return lower === 'uniswap' || lower.startsWith('uniswap-') || lower.startsWith('uniswap_')
}

export function explorerTxUrl(chainId: SupportedEvmChainId, hash: string): string {
  return `${UNISWAP_CONTRACTS_BY_CHAIN[chainId].explorerBaseUrl}/tx/${hash}`
}

export function explorerAddressUrl(chainId: SupportedEvmChainId, address: string): string {
  return `${UNISWAP_CONTRACTS_BY_CHAIN[chainId].explorerBaseUrl}/address/${address}`
}

export function safeParseUnits(value: string, decimals: number): bigint | null {
  const trimmed = value.trim()
  if (!trimmed || !/^\d*(\.\d*)?$/.test(trimmed)) return null
  if (trimmed === '.' || Number(trimmed) <= 0) return null
  try {
    const [whole = '0', frac = ''] = trimmed.split('.')
    const truncated = frac.length > decimals ? `${whole}.${frac.slice(0, decimals)}` : trimmed
    const parsed = parseUnits(truncated, decimals)
    return parsed > 0n ? parsed : null
  } catch {
    return null
  }
}

export function formatTokenUnits(raw: bigint | string | null | undefined, decimals: number, maxDecimals = 6): string {
  if (raw === null || raw === undefined) return '0'
  try {
    const val = typeof raw === 'bigint' ? raw : BigInt(raw)
    const str = formatUnits(val, decimals)
    const num = Number(str)
    if (!Number.isFinite(num)) return str
    if (num === 0) return '0'
    if (num < 0.000001) return '<0.000001'
    const digits = num >= 1000 ? 2 : num >= 1 ? Math.min(4, maxDecimals) : maxDecimals
    return num.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: digits,
    })
  } catch {
    return '0'
  }
}

export function createWagmiConfig() {
  return createConfig({
    chains: SUPPORTED_EVM_CHAINS,
    connectors: [injected()],
    transports: {
      [base.id]: http('https://mainnet.base.org'),
      [robinhoodChain.id]: http('https://rpc.mainnet.chain.robinhood.com'),
      [mainnet.id]: http('https://ethereum-rpc.publicnode.com'),
      [bsc.id]: http('https://bsc-dataseed.binance.org'),
    },
    ssr: true,
  })
}

let browserWagmiConfig: ReturnType<typeof createWagmiConfig> | null = null

export function getWagmiConfig() {
  if (typeof window === 'undefined') {
    return createWagmiConfig()
  }
  if (!browserWagmiConfig) {
    browserWagmiConfig = createWagmiConfig()
  }
  return browserWagmiConfig
}

export { erc20Abi }
