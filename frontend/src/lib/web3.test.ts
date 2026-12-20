// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Config } from 'wagmi'
import { WagmiIslandProvider } from '~/components/wallet/WagmiIslandProvider'
import {
  ADD_CHAIN_PARAMETERS,
  CHAIN_SLUG_TO_EVM_ID,
  PAY_TOKENS_BY_CHAIN,
  PERMIT2_ADDRESS,
  SUPPORTED_EVM_CHAINS,
  UNISWAP_CONTRACTS_BY_CHAIN,
  createWagmiConfig,
  ensureWagmiReconnected,
  explorerTxUrl,
  formatSwitchChainError,
  formatTokenUnits,
  isEvmAddress,
  isUniswapDexId,
  isUnrecognizedChainError,
  robinhoodChain,
  safeParseUnits,
  switchEvmChain,
} from './web3'

afterEach(() => {
  vi.unstubAllGlobals()
})

function makeMockConfig(
  initialChainId: number,
  provider: { request: ReturnType<typeof vi.fn> },
  initialGetChainId?: () => Promise<number>,
) {
  const emitter = { emit: vi.fn() }
  const uid = 'conn-1'
  const connector = {
    id: 'mock-wallet',
    uid,
    name: 'Mock Wallet',
    type: 'injected',
    emitter,
    getProvider: vi.fn(async () => provider),
    getChainId: initialGetChainId ?? vi.fn(async () => initialChainId),
  }
  const state = {
    chainId: initialChainId,
    current: uid,
    status: 'connected' as const,
    connections: new Map([
      [
        uid,
        {
          accounts: ['0x1111111111111111111111111111111111111111' as const],
          chainId: initialChainId,
          connector,
        },
      ],
    ]),
  }
  const config = {
    chains: SUPPORTED_EVM_CHAINS,
    connectors: [connector],
    get state() {
      return state
    },
    setState(updater: (prev: typeof state) => typeof state) {
      const next = updater(state)
      Object.assign(state, next)
    },
  } as unknown as Config
  return { config, state, emitter, connector }
}

describe('web3 & Uniswap chain helpers', () => {
  it('configures all 4 Uniswap EVM chains including Robinhood Chain (4663)', () => {
    expect(SUPPORTED_EVM_CHAINS.map((c) => c.id)).toEqual([8453, 4663, 1, 56])
    expect(robinhoodChain.id).toBe(4663)
    expect(CHAIN_SLUG_TO_EVM_ID.robinhood).toBe(4663)

    for (const cid of [8453, 4663, 1, 56] as const) {
      const contracts = UNISWAP_CONTRACTS_BY_CHAIN[cid]
      expect(contracts.permit2).toBe(PERMIT2_ADDRESS)
      expect(isEvmAddress(contracts.universalRouter)).toBe(true)
      expect(isEvmAddress(contracts.v4PoolManager)).toBe(true)
      expect(isEvmAddress(contracts.v4Quoter)).toBe(true)
      expect(isEvmAddress(contracts.v4StateView)).toBe(true)
      expect(isEvmAddress(contracts.v3QuoterV2)).toBe(true)
      expect(PAY_TOKENS_BY_CHAIN[cid].length).toBeGreaterThanOrEqual(3)

      const addParams = ADD_CHAIN_PARAMETERS[cid]
      expect(addParams.chainName.length).toBeGreaterThan(0)
      expect(addParams.rpcUrls.length).toBeGreaterThan(0)
      expect(addParams.blockExplorerUrls?.length).toBeGreaterThan(0)
    }

    expect(ADD_CHAIN_PARAMETERS[56].rpcUrls[0]).toBe('https://bsc-dataseed.binance.org')
    expect(explorerTxUrl(4663, '0xabc')).toBe('https://robinhoodchain.blockscout.com/tx/0xabc')
  })

  it('parses and formats token units safely across 6 and 18 decimals', () => {
    expect(safeParseUnits('100', 6)).toBe(100_000_000n)
    expect(safeParseUnits('1.23456789', 6)).toBe(1_234_567n)
    expect(safeParseUnits('0', 18)).toBeNull()
    expect(safeParseUnits('', 18)).toBeNull()
    expect(safeParseUnits('abc', 18)).toBeNull()

    expect(formatTokenUnits('900719925474099312345678', 6, 6)).toBe('900,719,925,474,099,312.345678')
    expect(formatTokenUnits(100_500_000n, 6, 4)).toBe('100.5')
    expect(formatTokenUnits('1000000000000000000', 18, 4)).toBe('1')
  })

  it('recognizes uniswap dex ids accurately', () => {
    expect(isUniswapDexId('uniswap')).toBe(true)
    expect(isUniswapDexId('uniswap-v4')).toBe(true)
    expect(isUniswapDexId('Uniswap_V3')).toBe(true)
    expect(isUniswapDexId('aerodrome')).toBe(false)
  })

  it('detects unrecognized chain errors across wallet wrapper shapes', () => {
    expect(isUnrecognizedChainError({ code: 4902 })).toBe(true)
    expect(isUnrecognizedChainError({ cause: { code: 4902 } })).toBe(true)
    expect(isUnrecognizedChainError({ data: { originalError: { code: 4902 } } })).toBe(true)
    expect(
      isUnrecognizedChainError({
        code: -32603,
        message: 'Unrecognized chain ID "0x1237". Try adding the chain using wallet_addEthereumChain first.',
      }),
    ).toBe(true)
    expect(isUnrecognizedChainError({ code: 4001, message: 'User rejected the request.' })).toBe(false)
  })

  it('switches chain via wallet_switchEthereumChain and syncs state even without chainChanged', async () => {
    let currentHex = '0x1'
    const provider = {
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'wallet_switchEthereumChain') {
          currentHex = '0x2105'
          return null
        }
        if (method === 'eth_chainId') return currentHex
        return null
      }),
    }
    const { config, state, emitter } = makeMockConfig(1, provider)

    await switchEvmChain(config, 8453)

    expect(provider.request).toHaveBeenCalledWith({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: '0x2105' }],
    })
    expect(emitter.emit).toHaveBeenCalledWith('change', { chainId: 8453 })
    expect(state.chainId).toBe(8453)
    expect(state.connections.get('conn-1')?.chainId).toBe(8453)
  })

  it('falls back to wallet_addEthereumChain on wrapped 4902 error', async () => {
    let currentHex = '0x1'
    const provider = {
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'wallet_switchEthereumChain') {
          throw { cause: { code: 4902, message: 'Unknown chain' } }
        }
        if (method === 'wallet_addEthereumChain') {
          currentHex = '0x1237'
          return null
        }
        if (method === 'eth_chainId') return currentHex
        return null
      }),
    }
    const { config, state } = makeMockConfig(1, provider)

    await switchEvmChain(config, 4663)

    expect(provider.request).toHaveBeenCalledWith({
      method: 'wallet_addEthereumChain',
      params: [ADD_CHAIN_PARAMETERS[4663]],
    })
    expect(state.chainId).toBe(4663)
    expect(state.connections.get('conn-1')?.chainId).toBe(4663)
  })

  it('throws on user rejection (4001) without disconnecting the wallet', async () => {
    const provider = {
      request: vi.fn(async () => {
        throw { code: 4001, message: 'User rejected the request.' }
      }),
    }
    const { config, state } = makeMockConfig(1, provider)

    await expect(switchEvmChain(config, 8453)).rejects.toMatchObject({ code: 4001 })
    expect(formatSwitchChainError({ code: 4001 })).toBe('Network switch rejected in wallet.')
    expect(state.connections.size).toBe(1)
    expect(state.status).toBe('connected')
  })

  it('preserves active connections across repeated WagmiIslandProvider mounts', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const config = createWagmiConfig()
    const uid = 'persisted-conn'
    const connector = config.connectors[0]
    config.setState((prev) => ({
      ...prev,
      current: uid,
      status: 'connected',
      connections: new Map([
        [
          uid,
          {
            accounts: ['0x1111111111111111111111111111111111111111' as const],
            chainId: 8453,
            connector,
          },
        ],
      ]),
    }))

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(
          createElement(WagmiIslandProvider, {
            config,
            children: createElement(WagmiIslandProvider, {
              config,
              children: createElement('span', null, 'ok'),
            }),
          }),
        )
      })
      ensureWagmiReconnected(config)
      expect(config.state.connections.size).toBe(1)
      expect(config.state.current).toBe(uid)
      expect(config.state.status).toBe('connected')
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  })
})
