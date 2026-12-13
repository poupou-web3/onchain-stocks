/**
 * Browser WebMCP tool registration (navigator.modelContext).
 *
 * Exposes read-only tokenized-stock lookup tools to WebMCP-capable browsers
 * and AI agents with statically resolvable JSON Schema inputs.
 */

interface WebMcpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  execute: (args: Record<string, unknown>) => Promise<unknown>
}

interface NavigatorModelContext {
  registerTool: (tool: WebMcpToolDefinition) => void
}

declare global {
  interface Navigator {
    modelContext?: NavigatorModelContext
  }
}

let registered = false

export function registerWebMcpTools(): void {
  if (registered || typeof navigator === 'undefined') return
  if (!navigator.modelContext || typeof navigator.modelContext.registerTool !== 'function') return

  registered = true

  navigator.modelContext.registerTool({
    name: 'search_tokenized_stocks',
    description:
      'Search tokenized stocks on Stocks 0nchain with non-blended DEX liquidity, 24h volume, chains, and issuers.',
    inputSchema: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          description: 'Ticker symbol, stock name, or token address to search for.',
        },
        chain: {
          type: 'string',
          description: 'Optional chain ID filter (e.g. base, solana, ethereum, arbitrum, robinhood, bsc, hedera).',
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of stocks to return (1-100).',
        },
      },
      required: [],
    },
    execute: async (args) => {
      const params = new URLSearchParams()
      if (typeof args.q === 'string' && args.q.trim()) params.set('q', args.q.trim())
      if (typeof args.chain === 'string' && args.chain.trim()) params.set('chain', args.chain.trim())
      if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
        params.set('limit', String(Math.max(1, Math.min(100, Math.round(args.limit)))))
      }
      const query = params.toString()
      const res = await fetch(query ? `/api/v1/stocks?${query}` : '/api/v1/stocks')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    },
  })

  navigator.modelContext.registerTool({
    name: 'get_stock_detail',
    description:
      'Fetch full non-blended Provider x Chain venues, pools, dividend multipliers, and issuer metadata for a tokenized stock ticker.',
    inputSchema: {
      type: 'object',
      properties: {
        ticker: {
          type: 'string',
          description: 'Underlying equity ticker symbol (e.g. NVDA, TSLA, AAPL).',
        },
      },
      required: ['ticker'],
    },
    execute: async (args) => {
      const ticker = typeof args.ticker === 'string' ? args.ticker.trim().toUpperCase() : ''
      if (!ticker) throw new Error('ticker is required')
      const res = await fetch(`/api/v1/stocks/${encodeURIComponent(ticker)}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    },
  })

  navigator.modelContext.registerTool({
    name: 'get_stock_decision',
    description:
      'Rank tokenized stock execution venues for a ticker and USD trade size by estimated net proceeds after fees and price impact.',
    inputSchema: {
      type: 'object',
      properties: {
        ticker: {
          type: 'string',
          description: 'Underlying equity ticker symbol (e.g. NVDA, TSLA).',
        },
        size_usd: {
          type: 'number',
          description: 'Notional trade size in USD (defaults to 10000).',
        },
        side: {
          type: 'string',
          enum: ['buy', 'sell'],
          description: 'Trade direction: buy or sell.',
        },
      },
      required: ['ticker'],
    },
    execute: async (args) => {
      const ticker = typeof args.ticker === 'string' ? args.ticker.trim().toUpperCase() : ''
      if (!ticker) throw new Error('ticker is required')
      const params = new URLSearchParams()
      if (typeof args.size_usd === 'number' && Number.isFinite(args.size_usd) && args.size_usd > 0) {
        params.set('size_usd', String(args.size_usd))
      }
      if (args.side === 'buy' || args.side === 'sell') {
        params.set('side', args.side)
      }
      const query = params.toString()
      const url = query
        ? `/api/v1/stocks/${encodeURIComponent(ticker)}/decision?${query}`
        : `/api/v1/stocks/${encodeURIComponent(ticker)}/decision`
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    },
  })
}
