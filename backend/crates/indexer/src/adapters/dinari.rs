use anyhow::Result;
use async_trait::async_trait;
use chrono::Utc;
use domain::{CatalogAdapter, RawCatalogToken};
use reqwest::Client;
use rpc::{discover_dinari_base_tokens, ErpcClient, DINARI_BASE_FACTORY};
use serde::Deserialize;
use std::collections::HashMap;
use tracing::warn;

const DINARI_TICKERS_URL: &str = "https://api-data.dinari.com/api/v1/coingecko/tickers";

#[derive(Debug, Deserialize)]
struct DinariTicker {
    base_currency: String,
    bid: Option<String>,
    ask: Option<String>,
    last_price: Option<String>,
}

fn parse_opt_f64(val: &Option<String>) -> Option<f64> {
    val.as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| *v > 0.0)
}

pub struct DinariBaseOnchainAdapter {
    http: Client,
    rpc: ErpcClient,
}

impl DinariBaseOnchainAdapter {
    pub fn new(http: Client, rpc: ErpcClient) -> Self {
        Self { http, rpc }
    }

    fn normalize_ticker(symbol: &str) -> String {
        let s = symbol.trim();
        let s = s.strip_suffix(".d").or_else(|| s.strip_suffix(".D")).unwrap_or(s);
        s.to_uppercase()
    }

    fn clean_name(name: &str) -> String {
        name.replace(" - Dinari", "")
            .replace(" Dinari dShares", "")
            .replace(" (Dinari)", "")
            .trim()
            .to_string()
    }
}

#[async_trait]
impl CatalogAdapter for DinariBaseOnchainAdapter {
    fn name(&self) -> &'static str {
        "dinari_base_onchain"
    }

    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>> {
        let onchain_tokens = discover_dinari_base_tokens(&self.rpc).await?;

        // Enrich with Dinari public ticker quotes (best-effort)
        let quotes_by_ticker: HashMap<String, DinariTicker> = match self
            .http
            .get(DINARI_TICKERS_URL)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => resp
                .json::<Vec<DinariTicker>>()
                .await
                .unwrap_or_default()
                .into_iter()
                .map(|t| (t.base_currency.trim().to_uppercase(), t))
                .collect(),
            Ok(resp) => {
                warn!(status = %resp.status(), "Dinari public tickers feed returned non-200");
                HashMap::new()
            }
            Err(err) => {
                warn!(%err, "Dinari public tickers feed unreachable; continuing with on-chain data");
                HashMap::new()
            }
        };

        let now = Utc::now();
        let factory_source = format!("https://basescan.org/address/{DINARI_BASE_FACTORY:#x}");
        let mut out = Vec::with_capacity(onchain_tokens.len() * 2);

        for tok in onchain_tokens {
            let ticker = Self::normalize_ticker(&tok.symbol);
            let clean_name = Self::clean_name(&tok.name);
            let quote = quotes_by_ticker.get(&ticker);
            let bid = quote.and_then(|q| parse_opt_f64(&q.bid));
            let ask = quote.and_then(|q| parse_opt_f64(&q.ask));
            let last = quote.and_then(|q| parse_opt_f64(&q.last_price));

            let instrument_type = if clean_name.to_uppercase().contains("ETF")
                || clean_name.to_uppercase().contains("TRUST")
                || clean_name.to_uppercase().contains("FUND")
            {
                "ETF"
            } else {
                "Stock"
            };

            let wrapper_hex = tok.wrapped_address.map(|a| format!("{a:#x}"));

            // Standard Dinari dShare (USD+ cash dividend for KYC-registered wallets)
            out.push(RawCatalogToken {
                chain_id: "base".to_string(),
                issuer_id: "dinari".to_string(),
                underlying_ticker: ticker.clone(),
                underlying_name: clean_name.clone(),
                underlying_isin: None,
                instrument_type: instrument_type.to_string(),
                description: None,
                logo_url: None,
                contract_address: format!("{:#x}", tok.dshare_address),
                wrapper_address: wrapper_hex.clone(),
                is_wrapped: false,
                token_symbol: tok.symbol.clone(),
                token_name: tok.name.clone(),
                decimals: tok.decimals as i16,
                dividend_mode_override: None,
                dividend_chip_override: None,
                status: "active".to_string(),
                redeem_paused: None,
                is_trading_halted: None,
                trading_capabilities: None,
                first_mint_date: None,
                catalog_source_url: factory_source.clone(),
                raw_total_supply: Some(tok.raw_total_supply),
                ui_multiplier: Some(tok.balance_per_share),
                pending_multiplier: None,
                nav_price_usd: last,
                nav_updated_at: last.map(|_| now),
                underlying_bid_usd: bid,
                underlying_ask_usd: ask,
                token_bid_usd: bid,
                token_ask_usd: ask,
                underlying_daily_volume_shares: None,
                primary_mint_burn_usd_24h: None,
                primary_mint_burn_tokens_24h: None,
                reference_price_updated_at: last.or(bid).map(|_| now),
            });

            // Include Wrapped dShare (wdShare) whenever it has positive supply
            if let (Some(w_addr), Some(w_supply)) = (tok.wrapped_address, tok.wrapped_total_supply) {
                if w_supply > 0.0 {
                    let w_sym = tok
                        .wrapped_symbol
                        .unwrap_or_else(|| format!("w{}", tok.symbol));
                    let w_name = tok
                        .wrapped_name
                        .unwrap_or_else(|| format!("Wrapped {}", tok.name));
                    out.push(RawCatalogToken {
                        chain_id: "base".to_string(),
                        issuer_id: "dinari".to_string(),
                        underlying_ticker: ticker,
                        underlying_name: clean_name,
                        underlying_isin: None,
                        instrument_type: instrument_type.to_string(),
                        description: None,
                        logo_url: None,
                        contract_address: format!("{w_addr:#x}"),
                        wrapper_address: None,
                        is_wrapped: true,
                        token_symbol: w_sym,
                        token_name: w_name,
                        decimals: tok.decimals as i16,
                        dividend_mode_override: Some("auto_reinvest_wrapper".to_string()),
                        dividend_chip_override: Some("Auto-Reinvested · Wrapper".to_string()),
                        status: "active".to_string(),
                        redeem_paused: None,
                        is_trading_halted: None,
                        trading_capabilities: None,
                        first_mint_date: None,
                        catalog_source_url: factory_source.clone(),
                        raw_total_supply: Some(w_supply),
                        ui_multiplier: Some(1.0),
                        pending_multiplier: None,
                        nav_price_usd: last,
                        nav_updated_at: last.map(|_| now),
                        underlying_bid_usd: bid,
                        underlying_ask_usd: ask,
                        token_bid_usd: bid,
                        token_ask_usd: ask,
                        underlying_daily_volume_shares: None,
                        primary_mint_burn_usd_24h: None,
                        primary_mint_burn_tokens_24h: None,
                        reference_price_updated_at: last.or(bid).map(|_| now),
                    });
                }
            }
        }

        Ok(out)
    }
}
