import { Client, AccountId, PrivateKey, TopicCreateTransaction } from '@hashgraph/sdk'

function requiredEnv(name: string): string {
  const val = process.env[name]?.trim()
  if (!val) {
    throw new Error(`Missing required environment variable ${name}`)
  }
  return val
}

async function main() {
  const network = (process.env.HEDERA_NETWORK || 'testnet').trim().toLowerCase()
  const accountId = AccountId.fromString(requiredEnv('HEDERA_AGENT_ACCOUNT_ID'))
  const privateKey = PrivateKey.fromStringDer(requiredEnv('HEDERA_AGENT_PRIVATE_KEY'))

  const client = network === 'mainnet' ? Client.forMainnet() : Client.forTestnet()
  client.setOperator(accountId, privateKey)

  try {
    const tx = await new TopicCreateTransaction()
      .setTopicMemo('Stocks 0nchain x402 Service Agent Revenue & Cost Ledger')
      .setSubmitKey(privateKey.publicKey)
      .execute(client)

    const receipt = await tx.getReceipt(client)
    const topicId = receipt.topicId?.toString()
    if (!topicId) {
      throw new Error('Topic creation succeeded without a topicId')
    }

    const hashscanBase = `https://hashscan.io/${network === 'mainnet' ? 'mainnet' : 'testnet'}`
    console.log(
      JSON.stringify(
        {
          network,
          account_id: accountId.toString(),
          topic_id: topicId,
          transaction_id: tx.transactionId.toString(),
          hashscan_topic_url: `${hashscanBase}/topic/${topicId}`,
          hashscan_tx_url: `${hashscanBase}/transaction/${tx.transactionId.toString()}`,
          next_step: `Set HEDERA_LEDGER_TOPIC_ID=${topicId} in .env`,
        },
        null,
        2,
      ),
    )
  } finally {
    client.close()
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
