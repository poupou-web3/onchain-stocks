import { getApiBaseUrl, getServerApiHeaders } from './api'
import { ensureTurnstileSession, isTurnstileEnabled } from './turnstile'

export interface UniswapChainConfigResponse {
  chain_id: number
  chain_slug: string
  chain_name: string
  native_symbol: string
  explorer_base_url: string
  permit2: string
  universal_router: string
  universal_router_version: string
  v4_pool_manager: string
  v4_position_manager: string
  v4_state_view: string
  v4_quoter: string
  v3_factory: string
  v3_quoter_v2: string
  v3_swap_router_02: string
  v2_factory: string
  v2_router_02: string
  wrapped_native: string
  canonical_stable_symbol: string
  canonical_stable_address: string
  canonical_stable_decimals: number
}

export interface UniswapConfigResponse {
  trading_api_enabled: boolean
  universal_router_version: string
  permit2: string
  interface_fee_bps: number
  interface_fee_active: boolean
  interface_fee_recipient: string | null
  chains: UniswapChainConfigResponse[]
}

export interface InterfaceFeeInfo {
  bps: number
  active: boolean
  side: 'input' | 'output'
  token: string
  amount_raw: string
  amount_human: number
  recipient: string | null
}

export interface ApprovalTxData {
  to: string
  data: string
  value: string
  chain_id: number
}

export interface PermitTypedData {
  domain: {
    name?: string
    version?: string
    chainId?: number
    verifyingContract?: `0x${string}`
  }
  types: Record<string, Array<{ name: string; type: string }>>
  primaryType?: string
  values: Record<string, unknown>
}

export interface OnchainApprovalState {
  chain_id: number
  token_in: string
  is_native: boolean
  balance_raw: string
  erc20_allowance_permit2_raw: string
  needs_erc20_approval: boolean
  erc20_approval_tx: ApprovalTxData | null
  permit2_allowance_raw: string
  permit2_expiration: number
  permit2_nonce: number
  needs_permit2_signature: boolean
  permit_data: PermitTypedData | null
  permit2: string
  universal_router: string
}

export interface V4PoolKeyDto {
  currency0: string
  currency1: string
  fee: number
  tick_spacing: number
  hooks: string
}

export type DirectRouteSpec =
  | {
      kind: 'v4_single'
      pool_id: string
      pool_key: V4PoolKeyDto
      zero_for_one: boolean
      lp_fee_pips: number
      fee_is_dynamic: boolean
      wrap_input: boolean
      unwrap_output: boolean
    }
  | {
      kind: 'v3_path'
      path_tokens: string[]
      path_fees: number[]
      wrap_input: boolean
      unwrap_output: boolean
    }
  | {
      kind: 'v2_path'
      path_tokens: string[]
      wrap_input: boolean
      unwrap_output: boolean
    }

export interface QuoteCandidate {
  protocol: string
  route_label: string
  amount_out_raw: string
  gas_estimate: number | null
  fee_pips: number | null
  fee_is_dynamic: boolean
  pool_id: string | null
  hooks: string | null
  direct_route: DirectRouteSpec
}

export interface UniswapQuoteRequest {
  chain_id: number
  token_in: string
  token_out: string
  token_in_decimals: number
  token_out_decimals: number
  amount_in_raw: string
  slippage_bps: number
  wallet_address?: string
  routing_mode?: 'auto' | 'trading_api' | 'onchain_direct'
  pool_id?: string
}

export interface UniswapQuoteResponse {
  source: string
  routing: string
  route_label: string
  chain_id: number
  token_in: string
  token_out: string
  amount_in_raw: string
  amount_out_raw: string
  min_amount_out_raw: string
  amount_in_human: number
  amount_out_human: number
  execution_price_usd: number | null
  reference_price_usd: number | null
  price_vs_reference_bps: number | null
  slippage_bps: number
  interface_fee: InterfaceFeeInfo
  gas_estimate: number | null
  gas_fee_usd: number | null
  price_impact_pct: number | null
  fee_pips: number | null
  fee_is_dynamic: boolean
  pool_id: string | null
  hooks: string | null
  universal_router: string
  universal_router_version: string
  permit2: string
  trading_api_enabled: boolean
  fallback_reason: string | null
  approval: OnchainApprovalState | null
  permit_data: PermitTypedData | null
  candidates: QuoteCandidate[]
  direct_route: DirectRouteSpec | null
  trading_api_swap?: EncodedSwapTxResponse | null
  trading_api_quote: Record<string, unknown> | null
}

export interface PermitSingleSignedPayload {
  token: string
  amount: string
  expiration: number
  nonce: number
  spender: string
  sig_deadline: number
  signature: string
}

export type BuildSwapRequest =
  | {
      source: 'trading_api'
      chain_id: number
      quote: Record<string, unknown>
      permit_data?: PermitTypedData | null
      signature?: string
    }
  | {
      source: 'onchain_direct'
      chain_id: number
      token_in: string
      token_out: string
      direct_route: DirectRouteSpec
      amount_in_raw: string
      min_amount_out_raw: string
      deadline_secs?: number
      permit2_signed?: PermitSingleSignedPayload
    }

export interface EncodedSwapTxResponse {
  to: `0x${string}`
  data: `0x${string}`
  value: string
  chain_id: number
  gas_limit: string | null
  commands_hex: string
  protocol_label: string
  universal_router_version: string
}

async function apiPost<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
  retriedTurnstile = false,
): Promise<T> {
  const extraHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
  }

  if (isTurnstileEnabled()) {
    const sessionToken = await ensureTurnstileSession(retriedTurnstile)
    if (sessionToken) {
      extraHeaders['x-turnstile-session'] = sessionToken
    }
  }

  const resp = await fetch(`${getApiBaseUrl(path)}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: getServerApiHeaders(extraHeaders),
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(15_000),
  })
  const text = await resp.text()
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!resp.ok) {
    const errCode =
      parsed && typeof parsed === 'object' && 'code' in parsed && typeof (parsed as { code: unknown }).code === 'string'
        ? (parsed as { code: string }).code
        : null
    if (resp.status === 403 && errCode === 'turnstile_required' && !retriedTurnstile && isTurnstileEnabled()) {
      return apiPost<T>(path, body, signal, true)
    }
    const errMsg =
      (parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : null) || `Request failed (${resp.status})`
    throw new Error(errMsg)
  }
  return parsed as T
}

export async function fetchUniswapConfig(): Promise<UniswapConfigResponse> {
  const path = '/api/v1/uniswap/config'
  const resp = await fetch(`${getApiBaseUrl(path)}${path}`, {
    headers: getServerApiHeaders(),
    signal: AbortSignal.timeout(10_000),
  })
  if (!resp.ok) throw new Error(`Failed to fetch Uniswap config (${resp.status})`)
  return resp.json() as Promise<UniswapConfigResponse>
}

export async function checkUniswapApproval(req: {
  chain_id: number
  wallet_address: string
  token_in: string
  amount_in_raw: string
  token_out?: string
}): Promise<OnchainApprovalState> {
  return apiPost<OnchainApprovalState>('/api/v1/uniswap/check-approval', req)
}

export async function fetchUniswapQuote(
  req: UniswapQuoteRequest,
  signal?: AbortSignal,
): Promise<UniswapQuoteResponse> {
  return apiPost<UniswapQuoteResponse>('/api/v1/uniswap/quote', req, signal)
}

export async function buildUniswapSwap(req: BuildSwapRequest): Promise<EncodedSwapTxResponse> {
  return apiPost<EncodedSwapTxResponse>('/api/v1/uniswap/swap', req)
}

export async function submitUniswapOrder(req: {
  quote: Record<string, unknown>
  signature: string
  routing?: string
}): Promise<Record<string, unknown>> {
  return apiPost<Record<string, unknown>>('/api/v1/uniswap/order', req)
}
