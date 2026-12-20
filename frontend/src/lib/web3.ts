import { createConfig, http, injected, type Config } from 'wagmi'
import { getAccount, reconnect, switchChain as wagmiSwitchChain } from 'wagmi/actions'
import { base, bsc, mainnet } from 'wagmi/chains'
import {
  defineChain,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseUnits,
  type AddEthereumChainParameter,
} from 'viem'

import {
  type SupportedEvmChainId,
} from './web3Meta'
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

export const ADD_CHAIN_PARAMETERS: Record<SupportedEvmChainId, AddEthereumChainParameter> = {
  8453: {
    chainId: numberToHex(8453),
    chainName: base.name,
    nativeCurrency: base.nativeCurrency,
    rpcUrls: ['https://mainnet.base.org'],
    blockExplorerUrls: ['https://basescan.org'],
  },
  4663: {
    chainId: numberToHex(4663),
    chainName: robinhoodChain.name,
    nativeCurrency: robinhoodChain.nativeCurrency,
    rpcUrls: [...robinhoodChain.rpcUrls.default.http],
    blockExplorerUrls: [robinhoodChain.blockExplorers.default.url],
  },
  1: {
    chainId: numberToHex(1),
    chainName: mainnet.name,
    nativeCurrency: mainnet.nativeCurrency,
    rpcUrls: ['https://ethereum-rpc.publicnode.com'],
    blockExplorerUrls: ['https://etherscan.io'],
  },
  56: {
    chainId: numberToHex(56),
    chainName: bsc.name,
    nativeCurrency: bsc.nativeCurrency,
    rpcUrls: ['https://bsc-dataseed.binance.org'],
    blockExplorerUrls: ['https://bscscan.com'],
  },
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
    ssr: typeof window === 'undefined',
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

const reconnectedConfigs = new WeakSet<object>()

export function ensureWagmiReconnected(config: Config) {
  if (typeof window === 'undefined' || reconnectedConfigs.has(config)) return
  reconnectedConfigs.add(config)
  if (config.state.status === 'disconnected') {
    void reconnect(config)
  }
}

function walkErrorChain(err: unknown, maxDepth = 6): Array<Record<string, unknown>> {
  const seen = new Set<unknown>()
  const queue: Array<{ value: unknown; depth: number }> = [{ value: err, depth: 0 }]
  const out: Array<Record<string, unknown>> = []
  while (queue.length > 0) {
    const { value, depth } = queue.shift()!
    if (!value || typeof value !== 'object' || seen.has(value) || depth > maxDepth) continue
    seen.add(value)
    const rec = value as Record<string, unknown>
    out.push(rec)
    if (rec.cause) queue.push({ value: rec.cause, depth: depth + 1 })
    if (rec.data && typeof rec.data === 'object') {
      const data = rec.data as Record<string, unknown>
      queue.push({ value: data, depth: depth + 1 })
      if (data.originalError) queue.push({ value: data.originalError, depth: depth + 1 })
    }
  }
  return out
}

function errorText(rec: Record<string, unknown>): string {
  return [rec.message, rec.shortMessage, rec.details]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' ')
}

export function isUnrecognizedChainError(err: unknown): boolean {
  const nodes = walkErrorChain(err)
  return nodes.some((rec) => {
    if (rec.code === 4902 || rec.code === '4902') return true
    const text = errorText(rec)
    return /\b4902\b|unrecognized chain|unknown chain|try adding the chain|chain .*not .*added|wallet_addEthereumChain/i.test(
      text,
    )
  })
}

export function isUserRejectedError(err: unknown): boolean {
  const nodes = walkErrorChain(err)
  return nodes.some((rec) => {
    if (rec.code === 4001 || rec.name === 'UserRejectedRequestError') return true
    const text = errorText(rec)
    return /user rejected|user denied|rejected the request/i.test(text)
  })
}

export function formatSwitchChainError(err: unknown): string {
  if (isUserRejectedError(err)) {
    return 'Network switch rejected in wallet.'
  }
  const nodes = walkErrorChain(err)
  if (nodes.some((rec) => rec.code === -32002)) {
    return 'A network switch request is already open in your wallet. Check your wallet extension.'
  }
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>
    const msg =
      typeof rec.shortMessage === 'string' && rec.shortMessage.trim()
        ? rec.shortMessage
        : typeof rec.message === 'string' && rec.message.trim()
          ? rec.message
          : null
    if (msg) return msg.split('\n')[0]
  }
  return 'Could not switch network in your wallet.'
}

interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
}

type LiveConnector = {
  id: string
  getProvider?: () => Promise<unknown>
  getChainId?: () => Promise<number>
  emitter?: { emit?: (event: string, data: unknown) => void }
}

async function readChainId(connector: LiveConnector, provider: Eip1193Provider): Promise<number | null> {
  try {
    const raw = await provider.request({ method: 'eth_chainId' })
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  } catch {
    // Fall back to connector.getChainId() below.
  }
  if (typeof connector.getChainId === 'function') {
    try {
      const parsed = Number(await connector.getChainId())
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    } catch {
      return null
    }
  }
  return null
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function switchEvmChain(config: Config, targetChainId: SupportedEvmChainId): Promise<void> {
  if (getAccount(config).chainId === targetChainId) return

  const currentUid = config.state.current
  const conn = currentUid ? config.state.connections.get(currentUid) : undefined
  const connConnector = conn?.connector as LiveConnector | undefined
  const connector: LiveConnector | undefined =
    connConnector && typeof connConnector.getProvider === 'function'
      ? connConnector
      : (config.connectors.find((c) => c.id === connConnector?.id) as LiveConnector | undefined)

  const rawProvider =
    connector && typeof connector.getProvider === 'function'
      ? await connector.getProvider().catch(() => undefined)
      : undefined
  const provider =
    rawProvider && typeof rawProvider === 'object' && typeof (rawProvider as Eip1193Provider).request === 'function'
      ? (rawProvider as Eip1193Provider)
      : undefined

  if (connector && provider) {
    const hexChainId = numberToHex(targetChainId)
    try {
      await provider.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: hexChainId }],
      })
    } catch (err) {
      if (!isUnrecognizedChainError(err)) throw err
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [ADD_CHAIN_PARAMETERS[targetChainId]],
      })
      const afterAdd = await readChainId(connector, provider)
      if (afterAdd !== targetChainId) {
        await provider.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: hexChainId }],
        })
      }
    }

    let actual: number | null = null
    for (const ms of [0, 100, 250, 500, 700]) {
      if (ms > 0) await delay(ms)
      actual = await readChainId(connector, provider)
      if (actual === targetChainId) break
    }

    if (actual === targetChainId) {
      connector.emitter?.emit?.('change', { chainId: targetChainId })
      if (getAccount(config).chainId !== targetChainId && currentUid && config.state.connections.has(currentUid)) {
        config.setState((x) => {
          const existing = x.connections.get(currentUid)
          if (!existing) return x
          const nextConnections = new Map(x.connections)
          nextConnections.set(currentUid, { ...existing, chainId: targetChainId })
          return {
            ...x,
            chainId: targetChainId,
            connections: nextConnections,
          }
        })
      }
      return
    }

    throw new Error('Wallet did not switch to the requested network. Please switch manually in your wallet.')
  }

  await wagmiSwitchChain(config, {
    chainId: targetChainId,
    addEthereumChainParameter: ADD_CHAIN_PARAMETERS[targetChainId],
  })
}

export { erc20Abi }
