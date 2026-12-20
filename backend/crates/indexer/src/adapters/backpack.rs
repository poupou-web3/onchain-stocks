use anyhow::{Context, Result};
use async_trait::async_trait;
use domain::{CatalogAdapter, RawCatalogToken};
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashMap;
use tracing::info;

const BACKPACK_SECURITIES_URL: &str = "https://api.backpack.exchange/api/v1/securities";
const BACKPACK_ASSETS_URL: &str = "https://api.backpack.exchange/api/v1/assets";

#[derive(Debug, Deserialize)]
struct BpSecurity {
    asset: String,
    name: String,
    #[serde(default)]
    sessions: serde_json::Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BpAsset {
    symbol: String,
    display_name: Option<String>,
    #[serde(default)]
    tokens: Vec<BpAssetToken>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BpAssetToken {
    blockchain: String,
    contract_address: Option<String>,
    native_decimals: Option<i16>,
    deposit_enabled: Option<bool>,
    withdraw_enabled: Option<bool>,
}

pub struct BackpackSolanaAdapter {
    http: Client,
}

impl BackpackSolanaAdapter {
    pub fn new(http: Client) -> Self {
        Self { http }
    }

    fn normalize_ticker(asset: &str) -> String {
        let s = asset.trim();
        let base = s.strip_suffix(".US").or_else(|| s.strip_suffix(".us")).unwrap_or(s);
        base.to_uppercase()
    }

    fn canonical_underlying_ticker(asset: &str, name: &str) -> String {
        let ticker = Self::normalize_ticker(asset);
        if ticker == "SATS" && name.to_ascii_lowercase().contains("echostar") {
            return "ECHO".to_string();
        }
        ticker
    }
}

#[async_trait]
impl CatalogAdapter for BackpackSolanaAdapter {
    fn name(&self) -> &'static str {
        "backpack_solana_catalog"
    }

    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>> {
        let (securities, assets) = tokio::try_join!(
            async {
                self.http
                    .get(BACKPACK_SECURITIES_URL)
                    .send()
                    .await
                    .context("Failed to fetch Backpack securities API")?
                    .error_for_status()?
                    .json::<Vec<BpSecurity>>()
                    .await
                    .context("Failed to parse Backpack securities JSON")
            },
            async {
                self.http
                    .get(BACKPACK_ASSETS_URL)
                    .send()
                    .await
                    .context("Failed to fetch Backpack assets API")?
                    .error_for_status()?
                    .json::<Vec<BpAsset>>()
                    .await
                    .context("Failed to parse Backpack assets JSON")
            }
        )?;

        let assets_by_sym: HashMap<String, BpAsset> = assets
            .into_iter()
            .map(|a| (a.symbol.to_uppercase(), a))
            .collect();

        let mut out = Vec::with_capacity(securities.len());
        for sec in securities {
            let sym_upper = sec.asset.trim().to_uppercase();
            let Some(asset) = assets_by_sym.get(&sym_upper) else {
                continue;
            };
            let Some(sol_tok) = asset
                .tokens
                .iter()
                .find(|t| t.blockchain.eq_ignore_ascii_case("Solana"))
            else {
                continue;
            };
            let Some(mint) = sol_tok
                .contract_address
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };

            let name = asset
                .display_name
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or(&sec.name)
                .to_string();
            let ticker = Self::canonical_underlying_ticker(&sec.asset, &name);

            let instrument_type = if name.to_uppercase().contains("ETF")
                || name.to_uppercase().contains("TRUST")
                || matches!(ticker.as_str(), "SPY" | "QQQ" | "VOO" | "VTI" | "IWM" | "GLD" | "SLV" | "TLT" | "DIA")
            {
                "ETF"
            } else {
                "Stock"
            };

            let caps = serde_json::json!({
                "sessions": sec.sessions,
                "depositEnabled": sol_tok.deposit_enabled,
                "withdrawEnabled": sol_tok.withdraw_enabled,
            });

            out.push(RawCatalogToken {
                chain_id: "solana".to_string(),
                issuer_id: "backpack".to_string(),
                underlying_ticker: ticker,
                underlying_name: name.clone(),
                underlying_isin: None,
                instrument_type: instrument_type.to_string(),
                description: None,
                logo_url: None,
                // Preserve exact Solana Base58 casing!
                contract_address: mint.to_string(),
                wrapper_address: None,
                is_wrapped: false,
                token_symbol: sec.asset,
                token_name: name,
                decimals: sol_tok.native_decimals.unwrap_or(6),
                dividend_mode_override: None,
                dividend_chip_override: None,
                status: "active".to_string(),
                redeem_paused: sol_tok.deposit_enabled.map(|enabled| !enabled),
                is_trading_halted: Some(false),
                trading_capabilities: Some(caps),
                first_mint_date: None,
                catalog_source_url: BACKPACK_SECURITIES_URL.to_string(),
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

        info!(rows = out.len(), "Fetched Backpack Securities Solana catalog");
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_echostar_legacy_sats_ticker_to_echo() {
        assert_eq!(
            BackpackSolanaAdapter::canonical_underlying_ticker("SATS.US", "EchoStar Corporation"),
            "ECHO"
        );
        assert_eq!(
            BackpackSolanaAdapter::canonical_underlying_ticker("SATS.US", "Strive SATS Preferred"),
            "SATS"
        );
        assert_eq!(
            BackpackSolanaAdapter::canonical_underlying_ticker("NVDA.US", "NVIDIA Corporation"),
            "NVDA"
        );
    }
}
