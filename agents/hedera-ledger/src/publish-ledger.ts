import {
  AccountId,
  Client,
  PrivateKey,
  TopicId,
  TopicMessageSubmitTransaction,
} from '@hashgraph/sdk'
import pg from 'pg'

function requiredEnv(name: string): string {
  const val = process.env[name]?.trim()
  if (!val) throw new Error(`Missing required environment variable ${name}`)
  return val
}

interface UnsyncedPayment {
  id: number
  route: string
  rail: string
  network: string
  amount_raw: string
  amount_usd: number
  payer: string | null
  tx_hash: string | null
  is_counterparty: boolean
  settled_at: Date
}

/**
 * Publishes unsynced x402 counterparty revenue receipts and real operating costs
 * (including the real Hedera HCS submission fee paid by the agent account) to
 * the public HCS Revenue & Cost Ledger topic for HashScan auditability.
 */
async function main() {
  const network = (process.env.HEDERA_NETWORK || 'testnet').trim().toLowerCase()
  const accountId = AccountId.fromString(requiredEnv('HEDERA_AGENT_ACCOUNT_ID'))
  const privateKey = PrivateKey.fromStringDer(requiredEnv('HEDERA_AGENT_PRIVATE_KEY'))
  const topicId = TopicId.fromString(requiredEnv('HEDERA_LEDGER_TOPIC_ID'))
  const dbUrl =
    process.env.DATABASE_URL ||
    'postgres://stocks:stocks_dev_password@localhost:5439/tokenized_stocks'
  const hbarUsdRate = Number(process.env.X402_HBAR_USD_RATE || '0.20')

  const pool = new pg.Pool({ connectionString: dbUrl })
  const client = network === 'mainnet' ? Client.forMainnet() : Client.forTestnet()
  client.setOperator(accountId, privateKey)

  try {
    const { rows: payments } = await pool.query<UnsyncedPayment>(
      `SELECT id, route, rail, network, amount_raw, amount_usd, payer, tx_hash, is_counterparty, settled_at
       FROM x402_payments
       WHERE hcs_sequence_number IS NULL
       ORDER BY id ASC
       LIMIT 50`,
    )

    let publishedRevenue = 0
    for (const p of payments) {
      const message = JSON.stringify({
        kind: 'revenue',
        route: p.route,
        rail: p.rail,
        network: p.network,
        amount_raw: p.amount_raw,
        amount_usd: p.amount_usd,
        payer: p.payer,
        is_counterparty: p.is_counterparty,
        tx_hash: p.tx_hash,
        settled_at: p.settled_at.toISOString(),
      })

      const tx = await new TopicMessageSubmitTransaction({
        topicId,
        message,
      }).execute(client)
      const record = await tx.getRecord(client)
      const seq = Number(record.receipt.topicSequenceNumber?.toString() || '0')
      const feeTinybars = record.transactionFee.toTinybars().toNumber()
      const feeUsd = (feeTinybars / 100_000_000) * hbarUsdRate

      await pool.query('UPDATE x402_payments SET hcs_sequence_number = $1 WHERE id = $2', [
        seq,
        p.id,
      ])

      // Record the real Hedera HCS fee paid by this service agent account
      await pool.query(
        `INSERT INTO agent_operating_costs
           (category, network, asset, amount_raw, amount_usd, tx_hash, memo, hcs_sequence_number)
         VALUES ('hcs_fee', $1, '0.0.0', $2, $3, $4, $5, $6)`,
        [
          network === 'mainnet' ? 'hedera:mainnet' : 'hedera:testnet',
          String(feeTinybars),
          feeUsd,
          tx.transactionId.toString(),
          `HCS ledger publish fee for x402 payment #${p.id}`,
          seq,
        ],
      )
      publishedRevenue++
    }

    // Also allow recording an explicit external operating cost (e.g. LLM inference / upstream data)
    const manualCostUsd = Number(process.env.RECORD_COST_USD || '0')
    if (Number.isFinite(manualCostUsd) && manualCostUsd > 0) {
      const category = process.env.RECORD_COST_CATEGORY || 'inference'
      const memo = process.env.RECORD_COST_MEMO || 'Model inference / data input expense'
      const costTxHash = process.env.RECORD_COST_TX_HASH || null
      const msg = JSON.stringify({
        kind: 'cost',
        category,
        amount_usd: manualCostUsd,
        tx_hash: costTxHash,
        memo,
        recorded_at: new Date().toISOString(),
      })
      const tx = await new TopicMessageSubmitTransaction({ topicId, message: msg }).execute(client)
      const receipt = await tx.getReceipt(client)
      const seq = Number(receipt.topicSequenceNumber?.toString() || '0')
      await pool.query(
        `INSERT INTO agent_operating_costs
           (category, network, asset, amount_raw, amount_usd, tx_hash, memo, hcs_sequence_number)
         VALUES ($1, $2, 'USD', $3, $4, $5, $6, $7)`,
        [
          category,
          network === 'mainnet' ? 'hedera:mainnet' : 'hedera:testnet',
          String(Math.round(manualCostUsd * 1_000_000)),
          manualCostUsd,
          costTxHash || tx.transactionId.toString(),
          memo,
          seq,
        ],
      )
    }

    // Print live P&L summary
    const { rows: summary } = await pool.query(
      `SELECT
         COALESCE((SELECT SUM(amount_usd) FROM x402_payments WHERE is_counterparty), 0)::double precision AS counterparty_revenue_usd,
         COALESCE((SELECT SUM(amount_usd) FROM agent_operating_costs), 0)::double precision AS operating_costs_usd`,
    )
    const rev = Number(summary[0]?.counterparty_revenue_usd || 0)
    const cost = Number(summary[0]?.operating_costs_usd || 0)
    const hashscanBase = `https://hashscan.io/${network === 'mainnet' ? 'mainnet' : 'testnet'}`

    console.log(
      JSON.stringify(
        {
          network,
          published_revenue_entries: publishedRevenue,
          counterparty_revenue_usd: rev,
          operating_costs_usd: cost,
          net_profit_usd: rev - cost,
          hashscan_topic_url: `${hashscanBase}/topic/${topicId.toString()}`,
        },
        null,
        2,
      ),
    )
  } finally {
    client.close()
    await pool.end()
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
