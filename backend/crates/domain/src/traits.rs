use anyhow::Result;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RawCatalogToken {
    pub chain_id: String,
    pub issuer_id: String,
    pub underlying_ticker: String,
    pub underlying_name: String,
    pub underlying_isin: Option<String>,
    pub instrument_type: String,
    pub description: Option<String>,
    pub logo_url: Option<String>,
    pub contract_address: String,
    pub wrapper_address: Option<String>,
    pub is_wrapped: bool,
    pub token_symbol: String,
    pub token_name: String,
    pub decimals: i16,
    pub dividend_mode_override: Option<String>,
    pub dividend_chip_override: Option<String>,
    pub status: String,
    pub redeem_paused: Option<bool>,
    pub is_trading_halted: Option<bool>,
    pub trading_capabilities: Option<serde_json::Value>,
    pub first_mint_date: Option<DateTime<Utc>>,
    pub catalog_source_url: String,
    pub raw_total_supply: Option<f64>,
    pub ui_multiplier: Option<f64>,
    pub pending_multiplier: Option<f64>,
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
}

#[async_trait]
pub trait CatalogAdapter: Send + Sync {
    fn name(&self) -> &'static str;
    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>>;
}

/// Reserved for V2 live executable quote / slippage simulation (on-chain DEX Quoters, 0x, Odos, CoW, RFQ).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FirmQuoteRequest {
    pub chain_id: String,
    pub token_address: String,
    pub quote_token_address: String,
    pub side: String,
    pub notional_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FirmQuoteResponse {
    pub venue: String,
    pub executable_price_usd: f64,
    pub price_impact_bps: f64,
    pub estimated_gas_usd: Option<f64>,
    pub expires_at: Option<DateTime<Utc>>,
}

#[async_trait]
pub trait ExecutionQuoteAdapter: Send + Sync {
    fn venue_name(&self) -> &'static str;
    async fn quote(&self, req: &FirmQuoteRequest) -> Result<Option<FirmQuoteResponse>>;
}
