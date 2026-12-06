export interface SourceLink {
  label: string
  url: string
}

export interface ChainSummary {
  id: string
  evm_chain_id: number | null
  name: string
  short_name: string
  architecture: string
  dexscreener_chain_id: string
  canonical_stablecoin_symbol: string
  canonical_stablecoin_address: string
  canonical_stablecoin_decimals: number
  explorer_base_url: string
  docs_url: string
  rpc_public_url: string
  sequencing_summary: string
  bridge_summary: string
  governance_summary: string
  token_standard_summary: string
  is_active: boolean
  display_order: number
  catalog_entries: number
  unique_underlyings: number
  tokens_with_pools: number
  tokens_with_stable_pools: number
  unique_pairs: number
  stable_pairs: number
  all_tvl_usd: number
  stable_tvl_usd: number
  all_volume_24h_usd: number
  stable_volume_24h_usd: number
  stocks_pool_100k: number
  stocks_stable_100k: number
  stocks_stable_1m: number
  truncated_tokens: number
  top5_volume_share: number | null
  last_synced_at: string | null
}

export interface IssuerRecord {
  id: string
  name: string
  legal_entity: string
  status: 'active' | 'terminated'
  termination_notice: string | null
  dividend_mode:
    | 'auto_reinvest_multiplier'
    | 'cash_stablecoin_kyc'
    | 'auto_reinvest_wrapper'
    | 'auto_reinvest_rebase'
    | 'auto_reinvest_backing'
    | 'terminated'
  dividend_chip_label: string
  dividend_details: string
  dividend_withholding_note: string
  dividend_fee_note: string
  buying_minting_summary: string
  selling_redemption_summary: string
  primary_access_type: string
  primary_min_usd: number | null
  creation_fee_bps: number | null
  redemption_fee_bps: number | null
  trading_hours_summary: string
  legal_claim_type: string
  voting_rights?: string
  custodian: string
  security_agent: string | null
  share_lending_policy: string
  geographic_restrictions: string
  material_limitations: string
  source_links: SourceLink[]
  display_order: number
  active_deployments_count: number
  chains_active: string[]
}

export interface DividendChipInfo {
  issuer_id: string
  issuer_name: string
  chain_id: string
  token_symbol: string
  mode: string
  label: string
  ui_multiplier: number
}

export interface ProviderChainVenue {
  issuer_id: string
  issuer_name: string
  chain_id: string
  chain_name: string
  token_symbol: string
  contract_address: string
  observed_pool_count: number
  stable_pool_count: number
  all_tvl_usd: number
  stable_tvl_usd: number
  largest_pool_tvl_usd: number | null
  largest_stable_tvl_usd: number | null
  all_volume_24h_usd: number
  stable_volume_24h_usd: number
  best_price_usd: number | null
  ui_multiplier: number
  implied_market_cap_usd: number | null
  is_dex_truncated: boolean
  provider_chain_share: number | null
}

export interface ChainStockMetrics {
  chain_id: string
  chain_name: string
  issuers: string[]
  token_symbols: string[]
  deployment_count: number
  observed_pool_count: number
  stable_pool_count: number
  best_provider_id: string
  best_provider_name: string
  best_provider_symbol: string
  best_provider_tvl_usd: number
  best_provider_volume_24h_usd: number
  best_provider_pools: number
  best_provider_largest_pool_tvl_usd: number | null
  all_tvl_usd: number
  stable_tvl_usd: number
  largest_pool_tvl_usd: number | null
  largest_stable_tvl_usd: number | null
  all_volume_24h_usd: number
  stable_volume_24h_usd: number
  primary_mint_burn_usd_24h: number | null
  implied_market_cap_usd: number | null
  best_price_usd: number | null
  ui_multiplier: number | null
  is_dex_truncated: boolean
}

export interface StockListItem {
  ticker: string
  isin: string | null
  name: string
  instrument_type: string
  logo_url: string | null
  total_all_tvl_usd: number
  total_stable_tvl_usd: number
  total_all_volume_24h_usd: number
  total_stable_volume_24h_usd: number
  total_observed_pools: number
  best_venue: ProviderChainVenue | null
  venues: ProviderChainVenue[]
  best_chain_id: string | null
  best_chain_tvl_usd: number | null
  reference_price_usd: number | null
  chains_count: number
  providers_count: number
  deployments_count: number
  by_chain: Record<string, ChainStockMetrics>
  dividend_chips: DividendChipInfo[]
}

export interface StocksListResponse {
  total: number
  page: number
  limit: number
  items: StockListItem[]
}

export interface UnderlyingRecord {
  id: number
  ticker: string
  isin: string | null
  name: string
  instrument_type: string
  description: string | null
  logo_url: string | null
  sector: string | null
}

export interface TokenDeploymentView {
  id: number
  underlying_id: number
  ticker: string
  chain_id: string
  chain_name: string
  chain_explorer_base_url: string
  canonical_stablecoin_symbol: string
  issuer_id: string
  issuer_name: string
  contract_address: string
  wrapper_address: string | null
  is_wrapped: boolean
  token_symbol: string
  token_name: string
  decimals: number
  dividend_mode: string
  dividend_chip_label: string
  status: string
  redeem_paused: boolean | null
  is_trading_halted: boolean | null
  trading_capabilities: Record<string, unknown> | null
  first_mint_date: string | null
  catalog_source_url: string
  raw_total_supply: number | null
  ui_multiplier: number
  pending_multiplier: number | null
  multiplier_effective_at: string | null
  onchain_synced_at: string | null
  nav_price_usd: number | null
  nav_updated_at: string | null
  underlying_bid_usd: number | null
  underlying_ask_usd: number | null
  token_bid_usd: number | null
  token_ask_usd: number | null
  underlying_daily_volume_shares: number | null
  primary_mint_burn_usd_24h: number | null
  primary_mint_burn_tokens_24h: number | null
  reference_price_updated_at: string | null
  observed_pool_count: number
  stable_pool_count: number
  is_dex_truncated: boolean
  all_tvl_usd: number
  stable_tvl_usd: number
  all_volume_24h_usd: number
  stable_volume_24h_usd: number
  largest_pool_tvl_usd: number | null
  largest_pool_volume_24h_usd: number | null
  largest_pool_dex: string | null
  largest_pool_quote: string | null
  largest_pool_price_usd: number | null
  largest_pool_pair_url: string | null
  largest_stable_tvl_usd: number | null
  largest_stable_volume_24h_usd: number | null
  largest_stable_dex: string | null
  largest_stable_quote: string | null
  largest_stable_price_usd: number | null
  largest_stable_pair_url: string | null
  dex_synced_at: string | null
  reference_token_price_usd: number | null
  implied_market_cap_usd: number | null
  price_vs_reference_bps: number | null
}

export interface DexPoolView {
  id: number
  chain_id: string
  chain_name: string
  pair_address: string
  dex_id: string
  labels: string[]
  base_token_address: string
  base_token_symbol: string
  base_token_name: string
  quote_token_address: string
  quote_token_symbol: string
  quote_token_name: string
  pair_category: 'canonical_stable' | 'other_stable' | 'crypto' | 'stock_pair' | 'other'
  is_canonical_stable_pair: boolean
  stablecoin_symbol: string | null
  price_native: number | null
  price_usd: number | null
  tvl_usd: number
  base_reserve: number | null
  quote_reserve: number | null
  volume_24h_usd: number
  volume_6h_usd: number | null
  volume_1h_usd: number | null
  txns_24h_buys: number
  txns_24h_sells: number
  price_change_24h_pct: number | null
  pair_url: string
  fee_pips: number | null
  fee_is_dynamic: boolean
  pair_created_at: string | null
  synced_at: string
  matched_deployment_ids: number[]
  matched_issuers: string[]
  matched_token_symbols: string[]
}

export interface MarketSnapshotPoint {
  deployment_id: number
  chain_id: string
  issuer_id: string
  token_symbol: string
  captured_at: string
  all_tvl_usd: number
  stable_tvl_usd: number
  all_volume_24h_usd: number
  stable_volume_24h_usd: number
  observed_pool_count: number
  spot_price_usd: number | null
  nav_price_usd: number | null
  raw_total_supply: number | null
  ui_multiplier: number
}

export interface RouteEvaluation {
  deployment_id: number
  chain_id: string
  chain_name: string
  issuer_id: string
  issuer_name: string
  token_symbol: string
  contract_address: string
  is_wrapped: boolean
  score: number
  recommended_channel: 'dex_swap' | 'primary_mint' | 'caution_thin_liquidity' | 'unavailable'
  depth_rating: 'comfortable' | 'moderate' | 'thin' | 'no_pool' | 'stale'
  order_to_best_pool_pct: number | null
  order_to_best_stable_pool_pct: number | null
  best_pool_tvl_usd: number | null
  best_pool_quote: string | null
  best_pool_dex: string | null
  best_pool_url: string | null
  pool_observed_at: string | null
  best_stable_pool_tvl_usd: number | null
  best_stable_pool_quote: string | null
  observed_pool_count: number
  all_tvl_usd: number
  all_volume_24h_usd: number
  price_vs_reference_bps: number | null
  dividend_mode: string
  dividend_chip_label: string
  ui_multiplier: number
  implied_market_cap_usd: number | null
  highlights: string[]
  warnings: string[]
}

export interface DecisionResult {
  ticker: string
  order_size_usd: number
  prefer_no_kyc: boolean
  dividend_pref: string
  jurisdiction: string
  top_recommendation: RouteEvaluation | null
  routes: RouteEvaluation[]
  global_notes: string[]
}

export interface StockDetailResponse {
  underlying: UnderlyingRecord
  deployments: TokenDeploymentView[]
  venues: ProviderChainVenue[]
  pools: DexPoolView[]
  issuers: IssuerRecord[]
  snapshots: MarketSnapshotPoint[]
  default_decision: DecisionResult
}

export interface ChainDetailResponse {
  chain: ChainSummary
  deployments: TokenDeploymentView[]
  top_pools: DexPoolView[]
}

export interface BasketChainSummary {
  chain_name: string
  covered_count: number
  with_dex_liquidity_count: number
  total_tvl_usd: number
  total_volume_24h_usd: number
  weakest_largest_pool_tvl_usd: number | null
}

export interface CompareResponse {
  requested_tickers: string[]
  missing_tickers: string[]
  order_size_usd: number
  equal_weight_per_stock_usd: number
  unallocated_order_usd: number
  basket_summary: Record<string, BasketChainSummary>
  items: StockListItem[]
}

export interface RpcChainStatus {
  chain_id: number
  healthy: boolean
  latency_ms: number
  via_erpc: boolean
  error: string | null
}

export interface HealthResponse {
  status: string
  database_ok: boolean
  rpc: Record<string, RpcChainStatus>
  sync_runs: Array<{
    id: number
    adapter_name: string
    status: string
    items_processed: number
    duration_ms: number
    error_message: string | null
    started_at: string
    finished_at: string | null
  }>
}
