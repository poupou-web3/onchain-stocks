use anyhow::{Context, Result};
use async_trait::async_trait;
use domain::{CatalogAdapter, RawCatalogToken};
use reqwest::Client;
use serde::Deserialize;
use std::time::Duration;
use tracing::info;

const XSTOCKS_API_BASE: &str = "https://api.xstocks.fi/api/v2/public/assets";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct XStocksPageResponse {
    #[serde(default)]
    nodes: Vec<XStocksAsset>,
    page: Option<XStocksPageInfo>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct XStocksPageInfo {
    has_next_page: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct XStocksAsset {
    symbol: String,
    underlying_symbol: Option<String>,
    name: String,
    underlying_isin: Option<String>,
    #[serde(default)]
    is_trading_halted: bool,
    underlying: Option<XStocksUnderlying>,
    #[serde(default)]
    deployments: Vec<XStocksDeployment>,
}

#[derive(Debug, Deserialize)]
struct XStocksUnderlying {
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct XStocksDeployment {
    network: String,
    address: String,
    wrapper_address_v2: Option<String>,
}

pub struct XStocksAdapter {
    http: Client,
}

impl XStocksAdapter {
    pub fn new(http: Client) -> Self {
        Self { http }
    }

    fn map_network(network: &str) -> Option<(&'static str, i16)> {
        match network {
            "Solana" => Some(("solana", 8)),
            "Ethereum" => Some(("ethereum", 18)),
            "BinanceSmartChain" | "BSC" => Some(("bsc", 18)),
            "Base" => Some(("base", 18)),
            _ => None,
        }
    }

    fn normalize_addr(chain_id: &str, addr: &str) -> String {
        let trimmed = addr.trim();
        if chain_id == "solana" {
            trimmed.to_string()
        } else {
            trimmed.to_lowercase()
        }
    }
}

#[async_trait]
impl CatalogAdapter for XStocksAdapter {
    fn name(&self) -> &'static str {
        "xstocks_multichain_catalog"
    }

    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>> {
        let mut out = Vec::new();
        for page in 0..40 {
            let url = format!("{XSTOCKS_API_BASE}?page={page}");
            let resp: XStocksPageResponse = self
                .http
                .get(&url)
                .send()
                .await
                .with_context(|| format!("Failed to fetch xStocks page {page}"))?
                .error_for_status()?
                .json()
                .await
                .with_context(|| format!("Failed to parse xStocks page {page}"))?;

            let has_next = resp.page.context("xStocks response omitted pagination")?.has_next_page;
            anyhow::ensure!(!resp.nodes.is_empty() || !has_next, "xStocks returned an empty nonfinal page");

            for a in resp.nodes {
                let ticker = a
                    .underlying_symbol
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| a.symbol.strip_suffix('x').unwrap_or(&a.symbol))
                    .to_uppercase();

                let raw_type = a
                    .underlying
                    .as_ref()
                    .and_then(|u| u.kind.as_deref())
                    .unwrap_or("");
                let instrument_type = if raw_type.eq_ignore_ascii_case("etf")
                    || a.name.to_uppercase().contains("ETF")
                {
                    "ETF"
                } else if raw_type.eq_ignore_ascii_case("stock")
                    || raw_type.eq_ignore_ascii_case("equity")
                {
                    "Stock"
                } else {
                    "Unclassified"
                };

                for dep in a.deployments {
                    let Some((chain_id, decimals)) = Self::map_network(&dep.network) else {
                        continue;
                    };
                    if dep.address.trim().is_empty() {
                        continue;
                    }
                    let contract_address = Self::normalize_addr(chain_id, &dep.address);
                    let wrapper_address = dep
                        .wrapper_address_v2
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|w| Self::normalize_addr(chain_id, w));

                    out.push(RawCatalogToken {
                        chain_id: chain_id.to_string(),
                        issuer_id: "xstocks".to_string(),
                        underlying_ticker: ticker.clone(),
                        underlying_name: a.name.clone(),
                        underlying_isin: a.underlying_isin.clone().filter(|s| !s.is_empty()),
                        instrument_type: instrument_type.to_string(),
                        description: None,
                        logo_url: None,
                        contract_address,
                        wrapper_address,
                        is_wrapped: false,
                        token_symbol: a.symbol.clone(),
                        token_name: a.name.clone(),
                        decimals,
                        dividend_mode_override: None,
                        dividend_chip_override: None,
                        status: if a.is_trading_halted {
                            "halted".to_string()
                        } else {
                            "active".to_string()
                        },
                        redeem_paused: None,
                        is_trading_halted: Some(a.is_trading_halted),
                        trading_capabilities: None,
                        first_mint_date: None,
                        catalog_source_url: url.clone(),
                        raw_total_supply: None,
                        ui_multiplier: None,
                        pending_multiplier: None,
                        nav_price_usd: None,
                        nav_updated_at: None,
                        underlying_bid_usd: None,
                        underlying_ask_usd: None,
                        token_bid_usd: None,
                        token_ask_usd: None,
                        underlying_daily_volume_shares: None,
                        primary_mint_burn_usd_24h: None,
                        primary_mint_burn_tokens_24h: None,
                        reference_price_updated_at: None,
                    });
                }
            }

            if !has_next {
                info!(pages = page + 1, rows = out.len(), "Fetched xStocks catalog");
                return Ok(out);
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
        }

        anyhow::bail!("xStocks pagination exceeded the supported page limit")
    }
}
