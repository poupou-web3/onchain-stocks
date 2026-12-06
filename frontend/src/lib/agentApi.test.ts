import { describe, expect, it } from 'vitest'
import { decodeBase64Json } from './agentApi'

describe('agentApi helpers', () => {
  it('decodes base64 PAYMENT-REQUIRED x402 v2 payloads cleanly', () => {
    const sample = {
      x402Version: 2,
      accepts: [
        { scheme: 'exact', network: 'eip155:8453', amount: '5000' },
        { scheme: 'exact', network: 'hedera:mainnet', amount: '2500000' },
      ],
    }
    const encoded = btoa(JSON.stringify(sample))
    expect(decodeBase64Json(encoded)).toEqual(sample)
  })

  it('returns null for empty or invalid base64 payloads', () => {
    expect(decodeBase64Json('')).toBeNull()
    expect(decodeBase64Json('not-valid-base64!!!')).toBeNull()
  })
})
