import {
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  TokenId,
  TransactionId,
  TransferTransaction,
} from '@hashgraph/sdk'

interface PaymentRequirement {
  scheme: string
  network: string
  asset: string
  amount: string
  payTo: string
  maxTimeoutSeconds: number
  extra?: {
    feePayer?: string
    symbol?: string
    decimals?: number
    rail?: string
    facilitator?: string
  }
}

interface PaymentRequired {
  x402Version: number
  error?: string
  resource: { url: string; description: string; mimeType: string }
  accepts: PaymentRequirement[]
}

/**
 * End-to-end x402 + MCP client demo:
 * 1. Discovers Stocks 0nchain's MCP tools via POST /mcp
 * 2. Calls GET /api/v1/agent/alpha/dislocations and decodes the 402 PAYMENT-REQUIRED header
 * 3. If PAYER_HEDERA_ACCOUNT_ID + PAYER_HEDERA_PRIVATE_KEY are set and a Hedera rail is
 *    offered with a Blocky402 feePayer, signs a gasless Hedera TransferTransaction locally
 *    and retries with PAYMENT-SIGNATURE to settle via Blocky402!
 */
async function main() {
  const baseUrl = (process.env.STOCKCHAIN_URL || 'http://localhost:3000').replace(/\/$/, '')

  // 1. Verify Streamable HTTP MCP endpoint
  const mcpResp = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  const mcpBody = (await mcpResp.json()) as { result?: { tools?: Array<{ name: string }> } }
  console.log(
    'MCP tools discovered:',
    (mcpBody.result?.tools || []).map((t) => t.name).join(', '),
  )

  // 2. Hit paid x402 endpoint
  const targetUrl = `${baseUrl}/api/v1/agent/alpha/dislocations?limit=5`
  const initial = await fetch(targetUrl, { headers: { Accept: 'application/json' } })
  console.log(`Initial ${targetUrl} -> HTTP ${initial.status}`)

  if (initial.status === 200) {
    const data = await initial.json()
    console.log('x402 is currently in disabled mode; received data directly:', {
      count: (data as { count?: number }).count,
    })
    return
  }

  if (initial.status !== 402) {
    throw new Error(`Unexpected status ${initial.status}: ${await initial.text()}`)
  }

  const headerB64 = initial.headers.get('payment-required')
  const challenge: PaymentRequired = headerB64
    ? JSON.parse(Buffer.from(headerB64, 'base64').toString('utf8'))
    : ((await initial.json()) as PaymentRequired)

  console.log('Decoded 402 PAYMENT-REQUIRED challenge:', JSON.stringify(challenge, null, 2))

  // 3. Optional live Hedera Blocky402 payment retry if counterparty wallet env vars are provided
  const payerIdRaw = process.env.PAYER_HEDERA_ACCOUNT_ID?.trim()
  const payerKeyRaw = process.env.PAYER_HEDERA_PRIVATE_KEY?.trim()
  const hederaRail = challenge.accepts.find((r) => r.network.startsWith('hedera:'))

  if (!payerIdRaw || !payerKeyRaw || !hederaRail?.extra?.feePayer) {
    console.log(
      'Tip: set PAYER_HEDERA_ACCOUNT_ID and PAYER_HEDERA_PRIVATE_KEY (different from X402_HEDERA_PAY_TO) to execute a live Hedera Blocky402 payment retry.',
    )
    return
  }

  const payerId = AccountId.fromString(payerIdRaw)
  const payerKey = PrivateKey.fromStringDer(payerKeyRaw)
  const feePayerId = AccountId.fromString(hederaRail.extra.feePayer)
  const payToId = AccountId.fromString(hederaRail.payTo)
  if (!/^\d+$/.test(hederaRail.amount.trim())) {
    throw new Error(`Refusing non-integer x402 payment amount: '${hederaRail.amount}'`)
  }
  const amount = BigInt(hederaRail.amount.trim())
  if (amount <= 0n) {
    throw new Error(`Refusing non-positive x402 payment amount: ${amount.toString()}`)
  }

  // Mandatory client-side spend caps so a malicious/MITM'd 402 response cannot drain the payer wallet
  const expectedPayTo = process.env.EXPECTED_PAY_TO?.trim()
  if (expectedPayTo && payToId.toString() !== expectedPayTo) {
    throw new Error(
      `Refusing payment: server payTo (${payToId.toString()}) does not match EXPECTED_PAY_TO (${expectedPayTo})`,
    )
  }
  if (payerId.toString() === payToId.toString() && process.env.ALLOW_SELF_PAY !== '1') {
    throw new Error(
      `Refusing self-payment (payer ${payerId.toString()} == payTo). Use an external counterparty account or set ALLOW_SELF_PAY=1.`,
    )
  }

  if (hederaRail.asset === '0.0.0') {
    const maxTinybars = BigInt(process.env.MAX_PAYMENT_TINYBARS || '50000000') // default 0.50 HBAR
    if (amount > maxTinybars) {
      throw new Error(
        `Refusing HBAR payment of ${amount.toString()} tinybars: exceeds client cap MAX_PAYMENT_TINYBARS=${maxTinybars.toString()}`,
      )
    }
  } else {
    const maxTokenRaw = BigInt(process.env.MAX_PAYMENT_TOKEN_RAW || '100000') // default $0.10 (6 dec)
    if (amount > maxTokenRaw) {
      throw new Error(
        `Refusing HTS token payment of ${amount.toString()} raw units: exceeds client cap MAX_PAYMENT_TOKEN_RAW=${maxTokenRaw.toString()}`,
      )
    }
  }

  const client = hederaRail.network.includes('mainnet') ? Client.forMainnet() : Client.forTestnet()
  try {
    const tx = new TransferTransaction().setTransactionId(TransactionId.generate(feePayerId))
    if (hederaRail.asset === '0.0.0') {
      tx.addHbarTransfer(payerId, Hbar.fromTinybars(`-${amount.toString()}`))
      tx.addHbarTransfer(payToId, Hbar.fromTinybars(amount.toString()))
    } else {
      const tokenId = TokenId.fromString(hederaRail.asset)
      // @hashgraph/sdk Long-compatible signed string/number check
      if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error(`HTS token payment amount ${amount.toString()} exceeds safe integer limit`)
      }
      tx.addTokenTransfer(tokenId, payerId, -Number(amount))
      tx.addTokenTransfer(tokenId, payToId, Number(amount))
    }

    const frozen = tx.freezeWith(client)
    const signed = await frozen.sign(payerKey)
    const signedBytes = Buffer.from(signed.toBytes()).toString('base64')

    const paymentPayload = {
      x402Version: 2,
      accepted: hederaRail,
      resource: challenge.resource,
      payload: {
        transaction: signedBytes,
      },
    }
    const sigHeader = Buffer.from(JSON.stringify(paymentPayload), 'utf8').toString('base64')

    const paidResp = await fetch(targetUrl, {
      headers: {
        Accept: 'application/json',
        'PAYMENT-SIGNATURE': sigHeader,
      },
    })
    console.log(`Paid retry -> HTTP ${paidResp.status}`)
    const receiptHeader = paidResp.headers.get('payment-response')
    if (receiptHeader) {
      console.log(
        'Decoded PAYMENT-RESPONSE:',
        JSON.parse(Buffer.from(receiptHeader, 'base64').toString('utf8')),
      )
    }
    console.log('Response body:', await paidResp.text())
  } finally {
    client.close()
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
