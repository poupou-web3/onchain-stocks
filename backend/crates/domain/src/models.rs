use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceLink {
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainRecord {
    pub id: String,
    pub evm_chain_id: Option<i64>,
    pub name: String,
    pub short_name: String,
    pub architecture: String,
    pub dexscreener_chain_id: String,
    pub canonical_stablecoin_symbol: String,
    pub canonical_stablecoin_address: String,
    pub canonical_stablecoin_decimals: i16,
    pub explorer_base_url: String,
    pub docs_url: String,
    pub rpc_public_url: String,
    pub sequencing_summary: String,
    pub bridge_summary: String,
    pub governance_summary: String,
    pub token_standard_summary: String,
    pub is_active: bool,
    pub display_order: i16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainSummary {
    #[serde(flatten)]
    pub chain: ChainRecord,
    pub catalog_entries: i64,
    pub unique_underlyings: i64,
    pub tokens_with_pools: i64,
    pub tokens_with_stable_pools: i64,
    pub unique_pairs: i64,
    pub stable_pairs: i64,
    pub all_tvl_usd: f64,
    pub stable_tvl_usd: f64,
    pub all_volume_24h_usd: f64,
    pub stable_volume_24h_usd: f64,
    pub stocks_pool_100k: i64,
    pub stocks_stable_100k: i64,
    pub stocks_stable_1m: i64,
    pub truncated_tokens: i64,
    pub top5_volume_share: Option<f64>,
    pub last_synced_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IssuerRecord {
    pub id: String,
    pub name: String,
    pub legal_entity: String,
    pub status: String,
    pub termination_notice: Option<String>,
    pub dividend_mode: String,
    pub dividend_chip_label: String,
    pub dividend_details: String,
    pub dividend_withholding_note: String,
    pub dividend_fee_note: String,
    pub buying_minting_summary: String,
    pub selling_redemption_summary: String,
    pub primary_access_type: String,
    pub primary_min_usd: Option<f64>,
    pub creation_fee_bps: Option<f64>,
    pub redemption_fee_bps: Option<f64>,
    pub trading_hours_summary: String,
    pub legal_claim_type: String,
    #[serde(default)]
    pub voting_rights: String,
    pub custodian: String,
    pub security_agent: Option<String>,
    pub share_lending_policy: String,
    pub geographic_restrictions: String,
    pub material_limitations: String,
    pub source_links: Vec<SourceLink>,
    pub display_order: i16,
    #[serde(default)]
    pub active_deployments_count: i64,
    #[serde(default)]
    pub chains_active: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnderlyingRecord {
    pub id: i64,
    pub ticker: String,
    pub isin: Option<String>,
    pub name: String,
    pub instrument_type: String,
    pub description: Option<String>,
    pub logo_url: Option<String>,
    pub sector: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TokenDeploymentView {
    pub id: i64,
    pub underlying_id: i64,
    pub ticker: String,
    pub chain_id: String,
    pub chain_name: String,
    pub chain_explorer_base_url: String,
    pub canonical_stablecoin_symbol: String,
    pub issuer_id: String,
    pub issuer_name: String,
    pub contract_address: String,
    pub wrapper_address: Option<String>,
    pub is_wrapped: bool,
    pub token_symbol: String,
    pub token_name: String,
    pub decimals: i16,
    pub dividend_mode: String,
    pub dividend_chip_label: String,
    pub status: String,
    pub redeem_paused: Option<bool>,
    pub is_trading_halted: Option<bool>,
    pub trading_capabilities: Option<serde_json::Value>,
    pub first_mint_date: Option<DateTime<Utc>>,
    pub catalog_source_url: String,

    // On-chain live state
    pub raw_total_supply: Option<f64>,
    pub ui_multiplier: f64,
    pub pending_multiplier: Option<f64>,
    pub multiplier_effective_at: Option<DateTime<Utc>>,
    pub onchain_synced_at: Option<DateTime<Utc>>,

    // Issuer reference / indicative prices
    pub nav_price_usd: Option<f64>,
    pub nav_updated_at: Option<DateTime<Utc>>,
    pub underlying_bid_usd: Option<f64>,
    pub underlying_ask_usd: Option<f64>,
    pub token_bid_usd: Option<f64>,
    pub token_ask_usd: Option<f64>,
    pub underlying_daily_volume_shares: Option<f64>,
    pub primary_mint_burn_usd_24h: Option<f64>,
    pub primary_mint_burn_tokens_24h: Option<f64>,
    pub reference_price_updated_at: Option<DateTime<Utc>>,

    // DEX rollups (ALL pairs + canonical stablecoin pairs)
    pub observed_pool_count: i32,
    pub stable_pool_count: i32,
    pub is_dex_truncated: bool,
    pub all_tvl_usd: f64,
    pub stable_tvl_usd: f64,
    pub all_volume_24h_usd: f64,
    pub stable_volume_24h_usd: f64,
    pub largest_pool_tvl_usd: Option<f64>,
    pub largest_pool_volume_24h_usd: Option<f64>,
    pub largest_pool_dex: Option<String>,
    pub largest_pool_quote: Option<String>,
    pub largest_pool_price_usd: Option<f64>,
    pub largest_pool_pair_url: Option<String>,
    pub largest_stable_tvl_usd: Option<f64>,
    pub largest_stable_volume_24h_usd: Option<f64>,
    pub largest_stable_dex: Option<String>,
    pub largest_stable_quote: Option<String>,
    pub largest_stable_price_usd: Option<f64>,
    pub largest_stable_pair_url: Option<String>,
    pub dex_synced_at: Option<DateTime<Utc>>,

    // Computed convenience fields
    pub reference_token_price_usd: Option<f64>,
    pub implied_market_cap_usd: Option<f64>,
    pub price_vs_reference_bps: Option<f64>,
}

impl TokenDeploymentView {
    /// Compute canonical multiplier-adjusted reference price for this token without double-counting.
    /// - Coinbase `nav_price_usd` is already total-return/multiplier adjusted.
    /// - Robinhood `token_bid_usd`/`token_ask_usd` are already multiplier adjusted; raw `underlying_bid`/`ask` are multiplied by `ui_multiplier`.
    /// - Dinari indicative bid/ask are 1:1 per share.
    /// - Binance publishes a per-share price, stored as raw `underlying_bid`/`ask`.
    pub fn compute_derived_metrics(&mut self) {
        let ref_price = if let (Some(tb), Some(ta)) = (self.token_bid_usd, self.token_ask_usd) {
            if tb > 0.0 && ta > 0.0 {
                Some((tb + ta) / 2.0)
            } else {
                None
            }
        } else if let Some(nav) = self.nav_price_usd.filter(|v| *v > 0.0) {
            Some(nav)
        } else if let (Some(ub), Some(ua)) = (self.underlying_bid_usd, self.underlying_ask_usd) {
            if ub > 0.0 && ua > 0.0 {
                let mult = if self.ui_multiplier > 0.0 {
                    self.ui_multiplier
                } else {
                    1.0
                };
                Some(((ub + ua) / 2.0) * mult)
            } else {
                None
            }
        } else {
            None
        };

        self.reference_token_price_usd = ref_price;

        let spot = self
            .largest_stable_price_usd
            .or(self.largest_pool_price_usd);
        let valuation_price = ref_price.or(spot);
        self.implied_market_cap_usd = match (self.raw_total_supply, valuation_price) {
            (Some(supply), Some(price)) if supply > 0.0 && price > 0.0 => Some(supply * price),
            _ => None,
        };

        self.price_vs_reference_bps = match (spot, ref_price) {
            (Some(s), Some(r)) if s > 0.0 && r > 0.0 => Some(((s - r) / r) * 10_000.0),
            _ => None,
        };
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DexPoolView {
    pub id: i64,
    pub chain_id: String,
    pub chain_name: String,
    pub pair_address: String,
    pub dex_id: String,
    pub labels: Vec<String>,
    pub base_token_address: String,
    pub base_token_symbol: String,
    pub base_token_name: String,
    pub quote_token_address: String,
    pub quote_token_symbol: String,
    pub quote_token_name: String,
    pub pair_category: String,
    pub is_canonical_stable_pair: bool,
    pub stablecoin_symbol: Option<String>,
    pub price_native: Option<f64>,
    pub price_usd: Option<f64>,
    pub tvl_usd: f64,
    pub base_reserve: Option<f64>,
    pub quote_reserve: Option<f64>,
    pub volume_24h_usd: f64,
    pub volume_6h_usd: Option<f64>,
    pub volume_1h_usd: Option<f64>,
    pub txns_24h_buys: i32,
    pub txns_24h_sells: i32,
    pub price_change_24h_pct: Option<f64>,
    pub pair_url: String,
    pub fee_pips: Option<i32>,
    pub fee_is_dynamic: bool,
    pub pair_created_at: Option<DateTime<Utc>>,
    pub synced_at: DateTime<Utc>,
    #[serde(default)]
    pub matched_deployment_ids: Vec<i64>,
    #[serde(default)]
    pub matched_issuers: Vec<String>,
    #[serde(default)]
    pub matched_token_symbols: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketSnapshotPoint {
    pub deployment_id: i64,
    pub chain_id: String,
    pub issuer_id: String,
    pub token_symbol: String,
    pub captured_at: DateTime<Utc>,
    pub all_tvl_usd: f64,
    pub stable_tvl_usd: f64,
    pub all_volume_24h_usd: f64,
    pub stable_volume_24h_usd: f64,
    pub observed_pool_count: i32,
    pub spot_price_usd: Option<f64>,
    pub nav_price_usd: Option<f64>,
    pub raw_total_supply: Option<f64>,
    pub ui_multiplier: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DividendChipInfo {
    pub issuer_id: String,
    pub issuer_name: String,
    pub chain_id: String,
    pub token_symbol: String,
    pub mode: String,
    pub label: String,
    pub ui_multiplier: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderChainVenue {
    pub issuer_id: String,
    pub issuer_name: String,
    pub chain_id: String,
    pub chain_name: String,
    pub token_symbol: String,
    pub contract_address: String,
    pub observed_pool_count: i32,
    pub stable_pool_count: i32,
    pub all_tvl_usd: f64,
    pub stable_tvl_usd: f64,
    pub largest_pool_tvl_usd: Option<f64>,
    pub largest_stable_tvl_usd: Option<f64>,
    pub all_volume_24h_usd: f64,
    pub stable_volume_24h_usd: f64,
    pub best_price_usd: Option<f64>,
    pub ui_multiplier: f64,
    pub implied_market_cap_usd: Option<f64>,
    pub is_dex_truncated: bool,
    /// Share of THIS provider's cross-chain TVL for this stock that sits on THIS chain (0.0..=1.0).
    pub provider_chain_share: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainStockMetrics {
    pub chain_id: String,
    pub chain_name: String,
    pub issuers: Vec<String>,
    pub token_symbols: Vec<String>,
    pub deployment_count: i32,
    pub observed_pool_count: i32,
    pub stable_pool_count: i32,
    /// Best SINGLE provider's TVL on this chain (true usable non-blended liquidity for a single swap).
    pub best_provider_id: String,
    pub best_provider_name: String,
    pub best_provider_symbol: String,
    pub best_provider_tvl_usd: f64,
    pub best_provider_volume_24h_usd: f64,
    pub best_provider_pools: i32,
    pub best_provider_largest_pool_tvl_usd: Option<f64>,
    /// Sum across all providers on this chain (informational only; tokens are not fungible across providers).
    pub all_tvl_usd: f64,
    pub stable_tvl_usd: f64,
    pub largest_pool_tvl_usd: Option<f64>,
    pub largest_stable_tvl_usd: Option<f64>,
    pub all_volume_24h_usd: f64,
    pub stable_volume_24h_usd: f64,
    pub primary_mint_burn_usd_24h: Option<f64>,
    pub implied_market_cap_usd: Option<f64>,
    pub best_price_usd: Option<f64>,
    pub ui_multiplier: Option<f64>,
    pub is_dex_truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockListItem {
    pub ticker: String,
    pub isin: Option<String>,
    pub name: String,
    pub instrument_type: String,
    pub logo_url: Option<String>,
    pub total_all_tvl_usd: f64,
    pub total_stable_tvl_usd: f64,
    pub total_all_volume_24h_usd: f64,
    pub total_stable_volume_24h_usd: f64,
    pub total_observed_pools: i32,
    pub best_venue: Option<ProviderChainVenue>,
    pub venues: Vec<ProviderChainVenue>,
    pub best_chain_id: Option<String>,
    pub best_chain_tvl_usd: Option<f64>,
    pub reference_price_usd: Option<f64>,
    pub chains_count: i32,
    pub providers_count: i32,
    pub deployments_count: i32,
    pub by_chain: std::collections::HashMap<String, ChainStockMetrics>,
    pub dividend_chips: Vec<DividendChipInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncRunRecord {
    pub id: i64,
    pub adapter_name: String,
    pub status: String,
    pub items_processed: i32,
    pub duration_ms: i64,
    pub error_message: Option<String>,
    pub started_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
}
