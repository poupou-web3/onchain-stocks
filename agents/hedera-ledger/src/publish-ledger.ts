import {
  AccountId,
  Client,
  PrivateKey,
  TopicId,
  TopicMessageSubmitTransaction,
} from '@hashgraph/sdk'
import pg from 'pg'

const ALLOWED_COST_CATEGORIES = new Set(['hcs_fee', 'inference', 'rpc_data', 'other'])
const PUBLISHER_ADVISORY_LOCK_ID = 88402001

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
  if (!Number.isFinite(hbarUsdRate) || hbarUsdRate <= 0) {
    throw new Error(`Invalid X402_HBAR_USD_RATE: ${process.env.X402_HBAR_USD_RATE}`)
  }

  // Validate manual cost inputs BEFORE performing any on-chain HCS transaction
  const manualCostUsd = Number(process.env.RECORD_COST_USD || '0')
  const manualCategory = (process.env.RECORD_COST_CATEGORY || 'inference').trim()
  if (Number.isFinite(manualCostUsd) && manualCostUsd > 0) {
    if (!ALLOWED_COST_CATEGORIES.has(manualCategory)) {
      throw new Error(
        `Invalid RECORD_COST_CATEGORY '${manualCategory}'. Must be one of: ${Array.from(ALLOWED_COST_CATEGORIES).join(', ')}`,
      )
    }
  }

  const pool = new pg.Pool({ connectionString: dbUrl })
  const dbClient = await pool.connect()
  const hederaClient = network === 'mainnet' ? Client.forMainnet() : Client.forTestnet()
  hederaClient.setOperator(accountId, privateKey)
  let lockAcquired = false

  try {
    // Prevent concurrent publisher runs from double-submitting the same payments to HCS
    const lockRes = await dbClient.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [PUBLISHER_ADVISORY_LOCK_ID],
    )
    if (!lockRes.rows[0]?.locked) {
      throw new Error('Another publish-ledger run is already in progress; aborting to avoid duplicate HCS entries.')
    }
    lockAcquired = true

    const { rows: payments } = await dbClient.query<UnsyncedPayment>(
      `SELECT id, route, rail, network, amount_raw, amount_usd, payer, tx_hash, is_counterparty, settled_at
       FROM x402_payments
       WHERE hcs_sequence_number IS NULL
       ORDER BY id ASC
       LIMIT 50`,
    )

    let publishedRevenue = 0
    let batchHcsFeeTinybars = 0n
    const batchFeeCostIds: number[] = []
    let lastFeeTxId: string | null = null
    const hederaCaip2 = network === 'mainnet' ? 'hedera:mainnet' : 'hedera:testnet'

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
      }).execute(hederaClient)
      const record = await tx.getRecord(hederaClient)
      const seq = Number(record.receipt.topicSequenceNumber?.toString() || '0')
      const feeTinybars = BigInt(record.transactionFee.toTinybars().toString())
      const feeUsd = (Number(feeTinybars) / 100_000_000) * hbarUsdRate
      const txIdStr = tx.transactionId.toString()

      try {
        await dbClient.query('BEGIN')
        await dbClient.query('UPDATE x402_payments SET hcs_sequence_number = $1 WHERE id = $2', [
          seq,
          p.id,
        ])
        const insertedCost = await dbClient.query<{ id: number }>(
          `INSERT INTO agent_operating_costs
             (category, network, asset, amount_raw, amount_usd, tx_hash, memo, hcs_sequence_number)
           VALUES ('hcs_fee', $1, '0.0.0', $2, $3, $4, $5, NULL)
           RETURNING id`,
          [
            hederaCaip2,
            feeTinybars.toString(),
            feeUsd,
            txIdStr,
            `HCS ledger publish fee for x402 payment #${p.id}`,
          ],
        )
        await dbClient.query('COMMIT')
        if (insertedCost.rows[0]?.id) {
          batchFeeCostIds.push(insertedCost.rows[0].id)
        }
      } catch (dbErr) {
        await dbClient.query('ROLLBACK').catch(() => {})
        console.error(
          `CRITICAL: HCS revenue message submitted (seq=${seq}, tx=${txIdStr}) for payment #${p.id} but DB update failed:`,
          dbErr,
        )
        throw dbErr
      }

      batchHcsFeeTinybars += feeTinybars
      lastFeeTxId = txIdStr
      publishedRevenue++
    }

    // Publish one batched `kind: 'cost'` HCS entry covering the real HCS fees paid for this batch
    // so Mirror-Node-only readers see both revenue and real operating outlays without infinite fee recursion.
    if (batchHcsFeeTinybars > 0n && batchFeeCostIds.length > 0) {
      const batchFeeUsd = (Number(batchHcsFeeTinybars) / 100_000_000) * hbarUsdRate
      const feeMsg = JSON.stringify({
        kind: 'cost',
        category: 'hcs_fee',
        network: hederaCaip2,
        amount_raw: batchHcsFeeTinybars.toString(),
        amount_usd: batchFeeUsd,
        tx_hash: lastFeeTxId,
        memo: `Batch HCS ledger publish fees (${batchFeeCostIds.length} revenue entries)`,
        recorded_at: new Date().toISOString(),
      })
      const feeTx = await new TopicMessageSubmitTransaction({
        topicId,
        message: feeMsg,
      }).execute(hederaClient)
      const feeReceipt = await feeTx.getReceipt(hederaClient)
      const feeSeq = Number(feeReceipt.topicSequenceNumber?.toString() || '0')
      await dbClient.query(
        'UPDATE agent_operating_costs SET hcs_sequence_number = $1 WHERE id = ANY($2::bigint[])',
        [feeSeq, batchFeeCostIds],
      )
    }

    // Also allow recording an explicit external operating cost (e.g. LLM inference / upstream data)
    if (Number.isFinite(manualCostUsd) && manualCostUsd > 0) {
      const memo = process.env.RECORD_COST_MEMO || 'Model inference / data input expense'
      const costTxHash = process.env.RECORD_COST_TX_HASH || null
      const msg = JSON.stringify({
        kind: 'cost',
        category: manualCategory,
        network: hederaCaip2,
        amount_usd: manualCostUsd,
        tx_hash: costTxHash,
        memo,
        recorded_at: new Date().toISOString(),
      })
      const tx = await new TopicMessageSubmitTransaction({ topicId, message: msg }).execute(
        hederaClient,
      )
      const receipt = await tx.getReceipt(hederaClient)
      const seq = Number(receipt.topicSequenceNumber?.toString() || '0')
      await dbClient.query(
        `INSERT INTO agent_operating_costs
           (category, network, asset, amount_raw, amount_usd, tx_hash, memo, hcs_sequence_number)
         VALUES ($1, $2, 'USD', $3, $4, $5, $6, $7)`,
        [
          manualCategory,
          hederaCaip2,
          String(Math.round(manualCostUsd * 1_000_000)),
          manualCostUsd,
          costTxHash || tx.transactionId.toString(),
          memo,
          seq,
        ],
      )
    }

    // Print live P&L summary
    const { rows: summary } = await dbClient.query(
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
    if (lockAcquired) {
      await dbClient.query('SELECT pg_advisory_unlock($1)', [PUBLISHER_ADVISORY_LOCK_ID]).catch(() => {})
    }
    dbClient.release()
    hederaClient.close()
    await pool.end()
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
