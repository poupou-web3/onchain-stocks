use anyhow::{Context, Result};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use domain::{CatalogAdapter, RawCatalogToken};
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashMap;

const RH_ASSETS_URL: &str = "https://api.robinhood.com/rhj/assets";
const RH_PRICES_URL: &str = "https://api.robinhood.com/rhj/prices";

#[derive(Debug, Deserialize)]
struct RhAssetsResponse {
    #[serde(default)]
    assets: Vec<RhAsset>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RhAsset {
    token_symbol: String,
    token_name: String,
    #[serde(default)]
    deployments: Vec<RhDeployment>,
    current_multiplier: Option<String>,
    pending_multiplier: Option<String>,
    status: Option<String>,
    trading_capabilities: Option<serde_json::Value>,
    #[serde(default = "default_decimals")]
    token_decimals: i16,
    isin: Option<String>,
}

fn default_decimals() -> i16 {
    18
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RhDeployment {
    contract_address: String,
    chain_id: i64,
    network_name: String,
}

#[derive(Debug, Deserialize)]
struct RhPricesResponse {
    #[serde(default)]
    quotes: Vec<RhQuote>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RhQuote {
    token_symbol: String,
    bid: Option<String>,
    ask: Option<String>,
    daily_trading_volume: Option<String>,
    is_trading_halt: Option<bool>,
    generated_at: Option<DateTime<Utc>>,
    mint_burn_token_volume: Option<String>,
    mint_burn_usd_volume: Option<String>,
    token_bid: Option<String>,
    token_ask: Option<String>,
}

fn parse_opt_f64(val: &Option<String>) -> Option<f64> {
    val.as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<f64>().ok())
}

fn canonical_underlying_ticker(symbol: &str, isin: Option<&str>) -> String {
    let raw = symbol.trim().to_uppercase();
    if raw == "SATS"
        && isin
            .map(str::trim)
            .is_some_and(|i| i.eq_ignore_ascii_case("US2787681061"))
    {
        return "ECHO".to_string();
    }
    raw
}

pub struct RobinhoodChainAdapter {
    http: Client,
}

impl RobinhoodChainAdapter {
    pub fn new(http: Client) -> Self {
        Self { http }
    }
}

#[async_trait]
impl CatalogAdapter for RobinhoodChainAdapter {
    fn name(&self) -> &'static str {
        "robinhood_chain_catalog"
    }

    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>> {
        let (assets_resp, prices_resp) = tokio::try_join!(
            async {
                self.http
                    .get(RH_ASSETS_URL)
                    .send()
                    .await
                    .context("Failed to fetch Robinhood RHJ assets API")?
                    .error_for_status()?
                    .json::<RhAssetsResponse>()
                    .await
                    .context("Failed to parse Robinhood RHJ assets JSON")
            },
            async {
                self.http
                    .get(RH_PRICES_URL)
                    .send()
                    .await
                    .context("Failed to fetch Robinhood RHJ prices API")?
                    .error_for_status()?
                    .json::<RhPricesResponse>()
                    .await
                    .context("Failed to parse Robinhood RHJ prices JSON")
            }
        )?;

        let quotes_by_sym: HashMap<String, RhQuote> = prices_resp
            .quotes
            .into_iter()
            .map(|q| (q.token_symbol.to_uppercase(), q))
            .collect();

        let mut out = Vec::new();
        for asset in assets_resp.assets {
            let Some(dep) = asset
                .deployments
                .into_iter()
                .find(|d| d.chain_id == 4663 || d.network_name.eq_ignore_ascii_case("Robinhood Chain"))
            else {
                continue;
            };

            let raw_ticker = asset.token_symbol.trim().to_uppercase();
            let ticker = canonical_underlying_ticker(&asset.token_symbol, asset.isin.as_deref());
            let clean_name = asset
                .token_name
                .split('•')
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&asset.token_name)
                .to_string();

            let quote = quotes_by_sym.get(&raw_ticker);
            let instrument_type = if clean_name.to_uppercase().contains("ETF")
                || matches!(ticker.as_str(), "SPY" | "QQQ" | "VOO" | "VTI" | "IWM" | "GLD" | "SLV" | "TLT" | "DIA")
            {
                "ETF"
            } else {
                "Stock"
            };

            let status = match asset.status.as_deref() {
                Some("ASSET_STATUS_ACTIVE") | None => "active".to_string(),
                Some(other) => other.to_lowercase(),
            };

            out.push(RawCatalogToken {
                chain_id: "robinhood".to_string(),
                issuer_id: "robinhood".to_string(),
                underlying_ticker: ticker.clone(),
                underlying_name: clean_name.clone(),
                underlying_isin: asset.isin.filter(|s| !s.is_empty()),
                instrument_type: instrument_type.to_string(),
                description: None,
                // Robinhood's asset logoUrl returns a generic Robinhood feather icon for every stock;
                // leave empty so real equity icons (e.g. Coinbase) are preserved and UI uses clean ticker monograms.
                logo_url: None,
                contract_address: dep.contract_address.to_lowercase(),
                wrapper_address: None,
                is_wrapped: false,
                token_symbol: asset.token_symbol,
                token_name: clean_name,
                decimals: asset.token_decimals,
                dividend_mode_override: None,
                dividend_chip_override: None,
                status,
                redeem_paused: None,
                is_trading_halted: quote.and_then(|q| q.is_trading_halt),
                trading_capabilities: asset.trading_capabilities,
                first_mint_date: None,
                catalog_source_url: RH_ASSETS_URL.to_string(),
                raw_total_supply: None,
                ui_multiplier: parse_opt_f64(&asset.current_multiplier).filter(|m| *m > 0.0),
                pending_multiplier: parse_opt_f64(&asset.pending_multiplier).filter(|m| *m > 0.0),
                nav_price_usd: None,
                nav_updated_at: None,
                underlying_bid_usd: quote.and_then(|q| parse_opt_f64(&q.bid)),
                underlying_ask_usd: quote.and_then(|q| parse_opt_f64(&q.ask)),
                token_bid_usd: quote.and_then(|q| parse_opt_f64(&q.token_bid)),
                token_ask_usd: quote.and_then(|q| parse_opt_f64(&q.token_ask)),
                underlying_daily_volume_shares: quote
                    .and_then(|q| parse_opt_f64(&q.daily_trading_volume)),
                primary_mint_burn_usd_24h: quote.and_then(|q| parse_opt_f64(&q.mint_burn_usd_volume)),
                primary_mint_burn_tokens_24h: quote
                    .and_then(|q| parse_opt_f64(&q.mint_burn_token_volume)),
                reference_price_updated_at: quote.and_then(|q| q.generated_at),
            });
        }

        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_echostar_legacy_sats_ticker_to_echo() {
        assert_eq!(
            canonical_underlying_ticker("SATS", Some("US2787681061")),
            "ECHO"
        );
        assert_eq!(
            canonical_underlying_ticker("sats", Some("us2787681061")),
            "ECHO"
        );
        assert_eq!(
            canonical_underlying_ticker("SATS", Some("US8629454096")),
            "SATS"
        );
        assert_eq!(canonical_underlying_ticker("SATS", None), "SATS");
        assert_eq!(
            canonical_underlying_ticker("NVDA", Some("US67066G1040")),
            "NVDA"
        );
    }
}
