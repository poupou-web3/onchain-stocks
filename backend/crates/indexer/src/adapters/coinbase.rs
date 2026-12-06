use anyhow::{Context, Result};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use domain::{CatalogAdapter, RawCatalogToken};
use reqwest::Client;
use serde::Deserialize;

const COINBASE_API_URL: &str = "https://api.coinbase.com/v1/tokenized-stocks";

#[derive(Debug, Deserialize)]
struct CoinbaseResponse {
    #[serde(default)]
    tokens: Vec<CoinbaseToken>,
}

#[derive(Debug, Deserialize)]
struct CoinbaseToken {
    contract_address: String,
    symbol: String,
    name: String,
    #[serde(default = "default_decimals")]
    decimals: i16,
    icon_url: Option<String>,
    total_supply: Option<f64>,
    isin: Option<String>,
    multiplier: Option<f64>,
    nav_price: Option<f64>,
    nav_price_updated_at: Option<DateTime<Utc>>,
    redeem_paused: Option<bool>,
    first_mint_date: Option<DateTime<Utc>>,
}

fn default_decimals() -> i16 {
    8
}

pub struct CoinbaseBaseAdapter {
    http: Client,
}

impl CoinbaseBaseAdapter {
    pub fn new(http: Client) -> Self {
        Self { http }
    }

    fn normalize_ticker(symbol: &str) -> String {
        let trimmed = symbol.trim();
        let base = if trimmed.ends_with('c') && trimmed.len() > 1 {
            &trimmed[..trimmed.len() - 1]
        } else {
            trimmed
        };
        base.to_uppercase()
    }
}

#[async_trait]
impl CatalogAdapter for CoinbaseBaseAdapter {
    fn name(&self) -> &'static str {
        "coinbase_base_catalog"
    }

    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>> {
        let resp: CoinbaseResponse = self
            .http
            .get(COINBASE_API_URL)
            .send()
            .await
            .context("Failed to fetch Coinbase tokenized stocks API")?
            .error_for_status()?
            .json()
            .await
            .context("Failed to parse Coinbase tokenized stocks JSON")?;

        let mut out = Vec::with_capacity(resp.tokens.len());
        for t in resp.tokens {
            let ticker = Self::normalize_ticker(&t.symbol);
            let instrument_type = if t.name.to_uppercase().contains("ETF") {
                "ETF"
            } else {
                "Stock"
            };
            out.push(RawCatalogToken {
                chain_id: "base".to_string(),
                issuer_id: "coinbase".to_string(),
                underlying_ticker: ticker,
                underlying_name: t.name.clone(),
                underlying_isin: t.isin.filter(|s| !s.is_empty()),
                instrument_type: instrument_type.to_string(),
                // Coinbase API descriptions are Coinbase-specific ("About <X> (Coinbase Tokenized Stock)...").
                description: None,
                logo_url: t.icon_url.filter(|s| !s.is_empty()),
                contract_address: t.contract_address.to_lowercase(),
                wrapper_address: None,
                is_wrapped: false,
                token_symbol: t.symbol,
                token_name: t.name,
                decimals: t.decimals,
                dividend_mode_override: None,
                dividend_chip_override: None,
                status: "active".to_string(),
                redeem_paused: t.redeem_paused,
                is_trading_halted: Some(false),
                trading_capabilities: None,
                first_mint_date: t.first_mint_date,
                catalog_source_url: COINBASE_API_URL.to_string(),
                raw_total_supply: t.total_supply,
                ui_multiplier: t.multiplier.filter(|m| *m > 0.0),
                pending_multiplier: None,
                nav_price_usd: t.nav_price,
                nav_updated_at: t.nav_price_updated_at,
                underlying_bid_usd: None,
                underlying_ask_usd: None,
                token_bid_usd: None,
                token_ask_usd: None,
                underlying_daily_volume_shares: None,
                primary_mint_burn_usd_24h: None,
                primary_mint_burn_tokens_24h: None,
                reference_price_updated_at: t.nav_price_updated_at,
            });
        }

        Ok(out)
    }
}
