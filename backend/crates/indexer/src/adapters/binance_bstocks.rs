use anyhow::{Context, Result};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use domain::{CatalogAdapter, RawCatalogToken};
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashMap;
use tracing::info;

const BINANCE_SYMBOLS_URL: &str =
    "https://www.binance.com/bapi/composite/v1/public/marketing/symbol/list";
const BINANCE_NETWORKS_URL: &str =
    "https://www.binance.com/bapi/capital/v1/public/capital/getNetworkCoinAll";
const BINANCE_BSTOCKS_SOURCE_URL: &str = "https://www.binance.com/en/bstocks";

#[derive(Debug, Deserialize)]
struct BinanceEnvelope<T> {
    #[serde(default = "Vec::new")]
    data: Vec<T>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BinanceSymbolItem {
    name: String,
    full_name: Option<String>,
    logo: Option<String>,
    total_supply: Option<f64>,
    price: Option<f64>,
    volume: Option<f64>,
    listing_time: Option<i64>,
    #[serde(default)]
    tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BinanceNetworkCoin {
    coin: String,
    name: Option<String>,
    logo_url: Option<String>,
    #[serde(default)]
    network_list: Vec<BinanceNetworkEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BinanceNetworkEntry {
    network: String,
    contract_address: Option<String>,
    deposit_enable: Option<bool>,
    withdraw_enable: Option<bool>,
    insert_time: Option<i64>,
}

pub struct BinanceBStocksAdapter {
    http: Client,
}

impl BinanceBStocksAdapter {
    pub fn new(http: Client) -> Self {
        Self { http }
    }

    fn normalize_ticker(symbol: &str) -> String {
        let trimmed = symbol.trim().to_uppercase();
        trimmed
            .strip_suffix('B')
            .filter(|s| !s.is_empty())
            .unwrap_or(&trimmed)
            .to_string()
    }

    fn clean_name(raw: &str, fallback_ticker: &str) -> String {
        let cleaned = raw
            .replace("(bStocks)", "")
            .replace("(bStock)", "")
            .replace("bStocks", "")
            .trim()
            .to_string();
        if cleaned.is_empty() {
            fallback_ticker.to_string()
        } else {
            cleaned
        }
    }

    fn classify_instrument(ticker: &str, name: &str) -> &'static str {
        let upper_name = name.to_uppercase();
        let upper_ticker = ticker.to_uppercase();
        if upper_name.contains("ETF")
            || upper_name.contains("TRUST")
            || upper_name.contains("FUND")
            || upper_name.contains("2X")
            || upper_name.contains("3X")
            || upper_name.contains("SHARES")
            || matches!(
                upper_ticker.as_str(),
                "SPY" | "QQQ" | "IWM" | "DIA" | "IVV" | "VOO" | "VTI" | "SOXL" | "TQQQ"
                    | "SQQQ" | "TLT" | "GLD" | "SLV" | "USO" | "ARKK" | "SMH" | "XLF" | "XLK"
            )
        {
            "ETF"
        } else {
            "Stock"
        }
    }
}

#[async_trait]
impl CatalogAdapter for BinanceBStocksAdapter {
    fn name(&self) -> &'static str {
        "binance_bstocks_bsc"
    }

    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>> {
        let (symbols_resp, networks_resp) = tokio::try_join!(
            self.http.get(BINANCE_SYMBOLS_URL).send(),
            self.http.get(BINANCE_NETWORKS_URL).send(),
        )
        .context("Failed to fetch Binance bStocks public endpoints")?;

        let symbols: BinanceEnvelope<BinanceSymbolItem> = symbols_resp
            .error_for_status()
            .context("Binance symbol list returned non-200")?
            .json()
            .await
            .context("Failed to parse Binance symbol list")?;

        let networks: BinanceEnvelope<BinanceNetworkCoin> = networks_resp
            .error_for_status()
            .context("Binance network coin list returned non-200")?
            .json()
            .await
            .context("Failed to parse Binance network coin list")?;

        let bsc_by_coin: HashMap<String, (&BinanceNetworkCoin, &BinanceNetworkEntry)> = networks
            .data
            .iter()
            .filter_map(|coin| {
                let bsc = coin.network_list.iter().find(|n| {
                    n.network.eq_ignore_ascii_case("BSC")
                        && n.contract_address
                            .as_deref()
                            .is_some_and(|a| a.trim().starts_with("0x"))
                })?;
                Some((coin.coin.trim().to_uppercase(), (coin, bsc)))
            })
            .collect();

        let now = Utc::now();
        let mut out = Vec::new();

        for sym in symbols.data {
            let is_bstock = sym
                .tags
                .iter()
                .any(|t| t.eq_ignore_ascii_case("bStocks") || t.eq_ignore_ascii_case("bStock"));
            if !is_bstock {
                continue;
            }

            let token_symbol = sym.name.trim().to_uppercase();
            let Some((net_coin, bsc)) = bsc_by_coin.get(&token_symbol) else {
                continue;
            };
            let Some(contract_address) = bsc
                .contract_address
                .as_deref()
                .map(|a| a.trim().to_lowercase())
                .filter(|a| a.len() == 42 && a.starts_with("0x"))
            else {
                continue;
            };

            let ticker = Self::normalize_ticker(&token_symbol);
            let raw_name = sym
                .full_name
                .as_deref()
                .or(net_coin.name.as_deref())
                .unwrap_or(&ticker);
            let token_name = raw_name.trim().to_string();
            let underlying_name = Self::clean_name(raw_name, &ticker);
            let instrument_type = Self::classify_instrument(&ticker, &underlying_name);

            let logo_url = sym
                .logo
                .as_deref()
                .or(net_coin.logo_url.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);

            let first_mint_date = sym
                .listing_time
                .or(bsc.insert_time)
                .and_then(DateTime::from_timestamp_millis);

            // Price of one underlying share. One token is worth this times its on-chain multiplier.
            let share_price_usd = sym.price.filter(|p| p.is_finite() && *p > 0.0);
            let raw_total_supply = sym.total_supply.filter(|s| s.is_finite() && *s >= 0.0);
            let primary_vol_usd = sym.volume.filter(|v| v.is_finite() && *v >= 0.0);
            let redeem_paused = bsc.withdraw_enable.map(|enabled| !enabled);

            let trading_capabilities = Some(serde_json::json!({
                "bsc_deposit_enabled": bsc.deposit_enable,
                "bsc_withdraw_enabled": bsc.withdraw_enable,
            }));

            out.push(RawCatalogToken {
                chain_id: "bsc".to_string(),
                issuer_id: "binance".to_string(),
                underlying_ticker: ticker,
                underlying_name,
                underlying_isin: None,
                instrument_type: instrument_type.to_string(),
                description: None,
                logo_url,
                contract_address,
                wrapper_address: None,
                is_wrapped: false,
                token_symbol: token_symbol.clone(),
                token_name,
                decimals: 18,
                dividend_mode_override: None,
                dividend_chip_override: None,
                status: "active".to_string(),
                redeem_paused,
                is_trading_halted: Some(false),
                trading_capabilities,
                first_mint_date,
                catalog_source_url: BINANCE_BSTOCKS_SOURCE_URL.to_string(),
                raw_total_supply,
                ui_multiplier: None,
                pending_multiplier: None,
                nav_price_usd: None,
                nav_updated_at: None,
                underlying_bid_usd: share_price_usd,
                underlying_ask_usd: share_price_usd,
                token_bid_usd: None,
                token_ask_usd: None,
                underlying_daily_volume_shares: None,
                primary_mint_burn_usd_24h: primary_vol_usd,
                primary_mint_burn_tokens_24h: None,
                reference_price_updated_at: share_price_usd.map(|_| now),
            });
        }

        anyhow::ensure!(!out.is_empty(), "Binance bStocks catalog returned 0 BSC tokens");
        info!(count = out.len(), "Fetched Binance bStocks BSC catalog");
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_bstock_symbols_and_names() {
        assert_eq!(BinanceBStocksAdapter::normalize_ticker("NVDAB"), "NVDA");
        assert_eq!(BinanceBStocksAdapter::normalize_ticker("AAPLB"), "AAPL");
        assert_eq!(BinanceBStocksAdapter::normalize_ticker("BNCB"), "BNC");
        assert_eq!(
            BinanceBStocksAdapter::clean_name("NVIDIA (bStocks)", "NVDA"),
            "NVIDIA"
        );
        assert_eq!(
            BinanceBStocksAdapter::classify_instrument("SOXL", "Direxion Daily Semiconductor Bull 3X"),
            "ETF"
        );
        assert_eq!(
            BinanceBStocksAdapter::classify_instrument("NVDA", "NVIDIA"),
            "Stock"
        );
    }
}
