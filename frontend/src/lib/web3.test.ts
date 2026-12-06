import { describe, expect, it } from 'vitest'
import {
  CHAIN_SLUG_TO_EVM_ID,
  PAY_TOKENS_BY_CHAIN,
  PERMIT2_ADDRESS,
  SUPPORTED_EVM_CHAINS,
  UNISWAP_CONTRACTS_BY_CHAIN,
  explorerTxUrl,
  formatTokenUnits,
  isEvmAddress,
  isUniswapDexId,
  robinhoodChain,
  safeParseUnits,
} from './web3'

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
    }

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
})
