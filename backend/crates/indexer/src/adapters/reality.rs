use anyhow::{Context, Result};
use async_trait::async_trait;
use domain::{CatalogAdapter, RawCatalogToken};
use reqwest::Client;
use serde::Deserialize;
use tracing::info;

const REALITY_TICKERS_URL: &str = "https://api.realityfinance.xyz/api/v1/rwa/assets/tickers";
const REALITY_SOURCE_URL: &str = "https://realityfinance.xyz/";

#[derive(Debug, Deserialize)]
struct RealityResponse {
    #[serde(default)]
    data: Vec<RealityAsset>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RealityAsset {
    ticker: String,
    title: Option<String>,
    icon: Option<String>,
    status: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    trade_value_usd_24h: Option<f64>,
    trade_volume_24h: Option<f64>,
    #[serde(default)]
    tokens: Vec<RealityToken>,
}

#[derive(Debug, Deserialize)]
struct RealityToken {
    network: String,
    address: String,
    symbol: Option<String>,
    decimals: Option<i16>,
    multiplier: Option<f64>,
}

pub struct RealityFinanceAdapter {
    http: Client,
}

impl RealityFinanceAdapter {
    pub fn new(http: Client) -> Self {
        Self { http }
    }

    fn map_network(network: &str) -> Option<&'static str> {
        match network.trim().to_ascii_uppercase().as_str() {
            "ARB" | "ARBITRUM" => Some("arbitrum"),
            "ETH" | "ETHEREUM" => Some("ethereum"),
            _ => None,
        }
    }

    #[allow(dead_code)]
    fn valid_isin(raw: Option<&str>) -> Option<String> {
        let s = raw?.trim().to_uppercase();
        if s.len() == 12 && s.chars().all(|c| c.is_ascii_alphanumeric()) {
            Some(s)
        } else {
            None
        }
    }
}

#[async_trait]
impl CatalogAdapter for RealityFinanceAdapter {
    fn name(&self) -> &'static str {
        "reality_finance_catalog"
    }

    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>> {
        let resp: RealityResponse = self
            .http
            .get(REALITY_TICKERS_URL)
            .send()
            .await
            .context("Failed to fetch Reality Finance tickers API")?
            .error_for_status()
            .context("Reality Finance tickers API returned non-200")?
            .json()
            .await
            .context("Failed to parse Reality Finance tickers JSON")?;

        let mut out = Vec::new();
        for asset in resp.data {
            let status = asset.status.as_deref().unwrap_or("active").trim();
            if !status.eq_ignore_ascii_case("active") {
                continue;
            }
            let ticker = asset.ticker.trim().to_uppercase();
            if ticker.is_empty() || ticker.len() > 24 {
                continue;
            }
            let underlying_name = asset
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&ticker)
                .to_string();
            let raw_type = asset.kind.as_deref().unwrap_or("");
            let instrument_type = if raw_type.eq_ignore_ascii_case("etf")
                || underlying_name.to_uppercase().contains("ETF")
            {
                "ETF"
            } else if raw_type.eq_ignore_ascii_case("equity")
                || raw_type.eq_ignore_ascii_case("stock")
            {
                "Stock"
            } else {
                "Unclassified"
            };
            let logo_url = asset
                .icon
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let primary_vol_usd = asset
                .trade_value_usd_24h
                .filter(|v| v.is_finite() && *v > 0.0);
            let primary_vol_tokens = asset.trade_volume_24h.filter(|v| v.is_finite() && *v > 0.0);

            for tok in asset.tokens {
                let Some(chain_id) = Self::map_network(&tok.network) else {
                    continue;
                };
                let contract_address = tok.address.trim().to_lowercase();
                if contract_address.len() != 42 || !contract_address.starts_with("0x") {
                    continue;
                }
                let token_symbol = tok
                    .symbol
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| format!("r{ticker}"));
                let multiplier = tok
                    .multiplier
                    .filter(|m| m.is_finite() && *m > 0.0);

                out.push(RawCatalogToken {
                    chain_id: chain_id.to_string(),
                    issuer_id: "reality".to_string(),
                    underlying_ticker: ticker.clone(),
                    underlying_name: underlying_name.clone(),
                    // Match underlyings by canonical ticker (same as Ondo) to avoid third-party ISIN collisions.
                    underlying_isin: None,
                    instrument_type: instrument_type.to_string(),
                    description: None,
                    logo_url: logo_url.clone(),
                    contract_address,
                    wrapper_address: None,
                    is_wrapped: false,
                    token_symbol: token_symbol.clone(),
                    token_name: format!("{underlying_name} (Reality)"),
                    decimals: tok.decimals.unwrap_or(18),
                    dividend_mode_override: None,
                    dividend_chip_override: None,
                    status: "active".to_string(),
                    redeem_paused: None,
                    is_trading_halted: Some(false),
                    trading_capabilities: None,
                    first_mint_date: None,
                    catalog_source_url: REALITY_SOURCE_URL.to_string(),
                    raw_total_supply: None,
                    ui_multiplier: multiplier,
                    pending_multiplier: None,
                    nav_price_usd: None,
                    nav_updated_at: None,
                    underlying_bid_usd: None,
                    underlying_ask_usd: None,
                    token_bid_usd: None,
                    token_ask_usd: None,
                    underlying_daily_volume_shares: None,
                    primary_mint_burn_usd_24h: primary_vol_usd,
                    primary_mint_burn_tokens_24h: primary_vol_tokens,
                    reference_price_updated_at: None,
                });
            }
        }

        anyhow::ensure!(!out.is_empty(), "Reality Finance catalog returned 0 tokens");
        info!(count = out.len(), "Fetched Reality Finance Arbitrum/Ethereum catalog");
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_reality_networks_and_validates_isins() {
        assert_eq!(RealityFinanceAdapter::map_network("ARB"), Some("arbitrum"));
        assert_eq!(RealityFinanceAdapter::map_network("ETH"), Some("ethereum"));
        assert_eq!(RealityFinanceAdapter::map_network("Morph"), None);
        assert_eq!(
            RealityFinanceAdapter::valid_isin(Some("US67066G1040")),
            Some("US67066G1040".to_string())
        );
        assert_eq!(RealityFinanceAdapter::valid_isin(Some("bad")), None);
    }
}
