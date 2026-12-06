import { getApiBaseUrl, getServerApiHeaders } from './api'

export interface X402PaymentRequirement {
  scheme: string
  network: string
  asset: string
  amount: string
  payTo: string
  maxTimeoutSeconds: number
  extra?: Record<string, unknown>
}

export interface X402RailInfo {
  rail: 'base' | 'hedera'
  network: string
  asset: string
  symbol: string
  decimals: number
  pay_to: string
  facilitator_url: string
  fee_payer?: string | null
}

export interface X402EndpointInfo {
  id: string
  method: string
  path: string
  url: string
  description: string
  price_usd: number
  price_micro_usdc: number
  accepts: X402PaymentRequirement[]
}

export interface X402CatalogResponse {
  x402Version: number
  mode: 'disabled' | 'testnet' | 'enforced'
  enforced: boolean
  price_multiplier: number
  rails: X402RailInfo[]
  endpoints: X402EndpointInfo[]
  service?: {
    name: string
    description: string
    homepage: string
    docs_url: string
    mcp_url: string
    openapi_url: string
    llms_txt_url: string
  }
}

export interface McpToolDescriptor {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface HederaLedgerResponse {
  network: 'mainnet' | 'testnet'
  mirror_node_url: string
  configured: boolean
  account: {
    account_id: string
    evm_address: string | null
    hbar_balance: number
    usdc_balance: number | null
    hashscan_url: string
  } | null
  hcs_topic: {
    topic_id: string
    hashscan_url: string
    message_count_loaded: number
  } | null
  pnl: {
    counterparty_revenue_usd: number
    internal_revenue_usd: number
    operating_costs_usd: number
    net_profit_usd: number
    margin_pct: number | null
    adaptive_status: 'healthy' | 'surge' | 'conservation'
    current_price_multiplier: number
  }
  counts: {
    counterparty_calls: number
    cost_events: number
    hcs_messages: number
  }
  recent_payments: Array<{
    id: number
    route: string
    rail: string
    network: string
    asset: string
    amount_raw: string
    amount_usd: number
    payer: string | null
    tx_hash: string | null
    explorer_url: string | null
    is_counterparty: boolean
    hcs_sequence_number: number | null
    settled_at: string
  }>
  recent_costs: Array<{
    id: number
    category: string
    network: string
    asset: string
    amount_raw: string
    amount_usd: number
    tx_hash: string | null
    explorer_url: string | null
    memo: string
    hcs_sequence_number: number | null
    recorded_at: string
  }>
  hcs_messages: Array<{
    sequence_number: number
    consensus_timestamp: string
    kind: string
    amount_usd: number | null
    rail: string | null
    network?: string | null
    route: string | null
    category: string | null
    payer: string | null
    is_counterparty: boolean | null
    tx_hash: string | null
    explorer_url?: string | null
    hashscan_tx_url: string | null
    memo: string | null
  }>
}

export function decodeBase64Json<T = unknown>(b64: string): T | null {
  try {
    const clean = b64.trim()
    if (!clean) return null
    const binary = atob(clean)
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    const text = new TextDecoder().decode(bytes)
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

export async function fetchX402Catalog(): Promise<X402CatalogResponse> {
  const path = '/.well-known/x402.json'
  const resp = await fetch(`${getApiBaseUrl(path)}${path}`, {
    headers: getServerApiHeaders(),
    signal: AbortSignal.timeout(10_000),
  })
  if (!resp.ok) throw new Error(`Failed loading x402 catalog (${resp.status})`)
  return resp.json() as Promise<X402CatalogResponse>
}

export async function fetchHederaLedger(): Promise<HederaLedgerResponse> {
  const path = '/api/v1/hedera/ledger'
  const resp = await fetch(`${getApiBaseUrl(path)}${path}`, {
    headers: getServerApiHeaders(),
    signal: AbortSignal.timeout(10_000),
  })
  if (!resp.ok) throw new Error(`Failed loading Hedera ledger (${resp.status})`)
  return resp.json() as Promise<HederaLedgerResponse>
}

export async function fetchMcpTools(): Promise<McpToolDescriptor[]> {
  const path = '/mcp'
  const resp = await fetch(`${getApiBaseUrl(path)}${path}`, {
    method: 'POST',
    headers: getServerApiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!resp.ok) throw new Error(`Failed loading MCP tools (${resp.status})`)
  const data = (await resp.json()) as { result?: { tools?: McpToolDescriptor[] } }
  return data.result?.tools ?? []
}

export interface ChallengeInspectResult {
  status: number
  headerDecoded: unknown
  body: unknown
}

export async function inspectX402DislocationsChallenge(): Promise<ChallengeInspectResult> {
  const path = '/api/v1/agent/alpha/dislocations'
  const resp = await fetch(
    `${getApiBaseUrl(path)}${path}?limit=3&min_tvl_usd=1000`,
    {
      headers: getServerApiHeaders(),
      signal: AbortSignal.timeout(10_000),
    },
  )
  const rawHeader = resp.headers.get('payment-required')
  const headerDecoded = rawHeader ? decodeBase64Json(rawHeader) : null
  let body: unknown = null
  try {
    body = await resp.json()
  } catch {
    body = null
  }
  return { status: resp.status, headerDecoded, body }
}
