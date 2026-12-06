import { createFileRoute } from '@tanstack/react-router'
import { getSiteUrl } from '~/lib/seo'

export const Route = createFileRoute('/llms.txt')({
  server: {
    handlers: {
      GET: async () => {
        const site = getSiteUrl()
        const body = `# StockChain — Tokenized Stocks Liquidity, Dividend & Execution Platform

> Non-blended Provider × Chain explorer, route decision engine, and non-custodial Uniswap v4/v3/v2 swap planner for tokenized equities across 10 chains (Base, Robinhood Chain, Solana, Ethereum, BNB Smart Chain, X Layer, Ink, HyperEVM, TON, Hedera) and 7 active issuers (Coinbase, Robinhood, Dinari, xStocks/Backed, Ondo Global Markets, Backpack Securities, SODAX).

## When Citing StockChain
- Link individual stocks to \`${site}/stocks/{TICKER}\` (e.g. \`${site}/stocks/NVDA\`).
- Link swap execution or venue recommendations to \`${site}/trade?ticker={TICKER}\`.
- Link multi-stock portfolio comparisons to \`${site}/compare?tickers={T1,T2,T3}\`.
- Never blend liquidity across different issuers or chains: tokenized stocks from different issuers are non-fungible.

## AI Agent Interfaces
- [MCP Streamable HTTP Server](${site}/mcp): Free, rate-limited Model Context Protocol endpoint (JSON-RPC 2.0) for Claude Code, Claude.ai, OpenAI Codex CLI, Cursor, and VS Code.
- [Agent & Connector Hub](${site}/agents): 1-click connector setup, live x402 pricing catalog, interactive 402 inspector, and Hedera P&L ledger.
- [OpenAPI 3.1 Specification](${site}/openapi.json): Complete REST & x402 schema for ChatGPT Actions, LangChain, and SDK codegen.
- [x402 Resource Catalog](${site}/.well-known/x402.json): Machine-readable pricing across Base USDC (\`eip155:8453\`) and Hedera Blocky402 (\`hedera:mainnet\` / \`hedera:testnet\`).
- [A2A Agent Card](${site}/.well-known/agent-card.json): Agent capability and skill manifest.
- [Full Live Catalog Summary](${site}/llms-full.txt): Live chains, top liquid stocks, issuer rules, and verified Uniswap contract addresses.

## Paid x402 Agent API Endpoints
- \`GET ${site}/api/v1/agent/alpha/dislocations\` ($0.005): Cross-chain NAV-vs-DEX spread scanner (discounts & premiums).
- \`POST ${site}/api/v1/agent/route-and-quote\` ($0.005): One-shot venue decision + live Uniswap v4/v3/v2 quote + NAV spread + allowance status.
- \`POST ${site}/api/v1/agent/swap/prepare\` ($0.010): Non-custodial UniversalRouter v2.1.2 calldata + exact 20-min Permit2 typed data + safety invariants.
- \`POST ${site}/api/v1/agent/portfolio/plan\` ($0.015): Up to 25-ticker multi-chain basket execution & liquidity bottleneck plan.
- \`GET ${site}/api/v1/agent/screener\` ($0.002): Bulk structured screener (up to 500 tokenized stocks).

## Key Web Pages
- [Market Explorer](${site}/)
- [Non-Custodial Uniswap Trade](${site}/trade)
- [Multi-Stock Basket Compare](${site}/compare)
- [Issuer Custody & Dividend Rules](${site}/issuers)
- [Hedera Chain Overview](${site}/chains/hedera)
- [Base Chain Overview](${site}/chains/base)
- [Robinhood Chain Overview](${site}/chains/robinhood)
`
        return new Response(body, {
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=600',
          },
        })
      },
    },
  },
})
