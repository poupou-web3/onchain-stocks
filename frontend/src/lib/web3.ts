import { createConfig, http, injected } from 'wagmi'
import { base, bsc, mainnet } from 'wagmi/chains'
import { defineChain, erc20Abi, formatUnits, parseUnits } from 'viem'

export {
  NATIVE_TOKEN_ADDRESS,
  PERMIT2_ADDRESS,
  SUPPORTED_EVM_CHAIN_IDS,
  CHAIN_SLUG_TO_EVM_ID,
  EVM_ID_TO_CHAIN_SLUG,
  PAY_TOKENS_BY_CHAIN,
  UNISWAP_CONTRACTS_BY_CHAIN,
  isSupportedEvmChainId,
  isEvmAddress,
  isUniswapDexId,
  explorerTxUrl,
  explorerAddressUrl,
  type EvmAddress,
  type SupportedEvmChainId,
  type QuoteTokenOption,
  type ChainUniswapContracts,
} from './web3Meta'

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
    const [whole, fraction = ''] = str.split('.')
    const grouped = BigInt(whole).toLocaleString('en-US')
    const visible = fraction.slice(0, maxDecimals).replace(/0+$/, '')
    if (val > 0n && whole === '0' && !visible) return '<' + formatUnits(1n, maxDecimals)
    return visible ? grouped + '.' + visible : grouped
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
