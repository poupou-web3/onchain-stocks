import { createFileRoute } from '@tanstack/react-router'
import { fetchChains, fetchIssuers, fetchStocks } from '~/lib/api'
import { getSiteUrlFromRequest } from '~/lib/seo'
import { PERMIT2_ADDRESS, UNISWAP_CONTRACTS_BY_CHAIN } from '~/lib/web3Meta'

export const Route = createFileRoute('/llms-full.txt')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const site = getSiteUrlFromRequest(request)
        let chainLines: string[] = []
        let issuerLines: string[] = []
        let topStockLines: string[] = []
        let degraded = false

        try {
          const [chains, issuers, stocks] = await Promise.all([
            fetchChains(false),
            fetchIssuers(),
            fetchStocks({ only_with_liquidity: true, sort: 'tvl', order: 'desc', limit: 30 }),
          ])
          chainLines = chains.map(
            (c) =>
              `- **${c.name}** (\`${c.id}\`, ${c.evm_chain_id ? `EVM ${c.evm_chain_id}` : c.architecture}): ${c.unique_underlyings} stocks, ${c.unique_pairs} DEX pairs, $${Math.round(c.all_tvl_usd).toLocaleString()} TVL — ${site}/chains/${c.id}`,
          )
          issuerLines = issuers.map(
            (i) =>
              `- **${i.name}** (\`${i.id}\`): dividend_mode=\`${i.dividend_mode}\`, custodian=${i.custodian}, access=${i.primary_access_type}`,
          )
          topStockLines = stocks.items.map(
            (s) =>
              `- **${s.ticker}** (${s.name}): $${Math.round(s.total_all_tvl_usd).toLocaleString()} TVL, ${s.total_observed_pools} pairs across ${Object.keys(s.by_chain).join(', ')} — ${site}/stocks/${s.ticker}`,
          )
        } catch {
          // Serve core reference text gracefully if API is temporarily unavailable
          degraded = true
        }

        const contracts = Object.entries(UNISWAP_CONTRACTS_BY_CHAIN)
          .map(
            ([cid, c]) =>
              `- Chain ${cid}: UniversalRouter v2.1.2 \`${c.universalRouter}\`, Permit2 \`${PERMIT2_ADDRESS}\`, V4 PoolManager \`${c.v4PoolManager}\`, V4 Quoter \`${c.v4Quoter}\``,
          )
          .join('\n')

        const body = `# StockChain — Full Agent Reference

Canonical Site: ${site}
MCP Streamable HTTP: ${site}/mcp
OpenAPI 3.1: ${site}/openapi.json
x402 Catalog: ${site}/.well-known/x402.json
A2A Agent Card: ${site}/.well-known/agent-card.json
Hedera P&L Ledger: ${site}/api/v1/hedera/ledger

## Active Chains
${chainLines.length ? chainLines.join('\n') : '- Base (8453), Robinhood Chain (4663), Solana, Ethereum (1), BSC (56), X Layer (196), Ink (57073), HyperEVM (999), TON, Hedera (295)'}

## Active Issuers
${issuerLines.length ? issuerLines.join('\n') : '- Coinbase, Robinhood, Dinari, xStocks, Ondo Global Markets, Backpack Securities, SODAX'}

## Top Liquid Tokenized Stocks
${topStockLines.length ? topStockLines.join('\n') : '- Query /api/v1/stocks or MCP search_tokenized_stocks for live rankings.'}

## Verified Official Uniswap Contracts (Non-Custodial Execution)
${contracts}
`
        return new Response(body, {
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': degraded ? 'no-store' : 'public, max-age=300',
          },
        })
      },
    },
  },
})
