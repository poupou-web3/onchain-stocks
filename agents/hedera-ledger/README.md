# Stocks 0nchain Hedera Service-Agent Ledger (`agents/hedera-ledger`)

Lightweight, **non-trading** Hedera Consensus Service (HCS) publisher and x402 Blocky402 client for Stocks 0nchain's Service Agent:

- **Zero trading / zero hot-wallet DeFi execution:** Stocks 0nchain earns x402 data/planning fees on Base USDC and Hedera (via Blocky402), pays real operating outlays (HCS topic fees + optional inference/data expenses), and logs a transparent P&L ledger to HCS verifiable on HashScan.
- **Honest counterparty books:** Builder/internal wallets listed in `X402_INTERNAL_PAYERS` are automatically excluded from external counterparty revenue.

## Usage

```bash
cd agents/hedera-ledger
pnpm install

# 1. Create the public HCS Revenue & Cost Ledger Topic (once)
HEDERA_NETWORK=testnet \
HEDERA_AGENT_ACCOUNT_ID=0.0.xxxxxx \
HEDERA_AGENT_PRIVATE_KEY=302e... \
pnpm setup-topic

# 2. Publish settled x402 revenue receipts & real HCS fee outlays to the HCS topic
HEDERA_NETWORK=testnet \
HEDERA_AGENT_ACCOUNT_ID=0.0.xxxxxx \
HEDERA_AGENT_PRIVATE_KEY=302e... \
HEDERA_LEDGER_TOPIC_ID=0.0.yyyyyy \
pnpm publish-ledger

# 3. Inspect live MCP tools & 402 challenge (or execute a live Blocky402 counterparty payment)
STOCKCHAIN_URL=http://localhost:3000 pnpm demo-x402
```
