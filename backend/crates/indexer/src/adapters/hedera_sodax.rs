use anyhow::{Context, Result};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use domain::{CatalogAdapter, RawCatalogToken};
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashSet;
use std::time::Duration;
use tracing::{info, warn};

const HEDERA_MIRROR_BASE: &str = "https://mainnet-public.mirrornode.hedera.com";
const SODAX_HEDERA_TREASURY: &str = "0.0.10495816";

#[derive(Debug, Deserialize)]
struct MirrorTokensPage {
    #[serde(default)]
    tokens: Vec<MirrorTokenSummary>,
    links: Option<MirrorLinks>,
}

#[derive(Debug, Deserialize)]
struct MirrorLinks {
    next: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MirrorTokenSummary {
    token_id: String,
}

#[derive(Debug, Deserialize)]
struct MirrorTokenDetail {
    token_id: String,
    symbol: String,
    name: String,
    #[serde(default)]
    decimals: String,
    #[serde(default)]
    total_supply: String,
    #[serde(default)]
    memo: String,
    #[serde(default)]
    pause_status: String,
    #[serde(default)]
    deleted: bool,
    created_timestamp: Option<String>,
}

/// Converts a Hedera mainnet shard-0/realm-0 entity ID (`0.0.10839711`) into its canonical
/// 20-byte lowercase EVM address (`0x0000000000000000000000000000000000a5669f`).
pub fn hts_entity_to_evm_address(entity_id: &str) -> Option<String> {
    let mut parts = entity_id.trim().split('.');
    let shard: u64 = parts.next()?.parse().ok()?;
    let realm: u64 = parts.next()?.parse().ok()?;
    let num: u64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || shard != 0 || realm != 0 || num == 0 {
        return None;
    }
    Some(format!("0x{num:040x}"))
}

fn is_robinhood_equity_spoke(name: &str, memo: &str) -> bool {
    let name_l = name.to_lowercase();
    let memo_l = memo.to_lowercase();
    name_l.contains("robinhood") || memo_l.contains("robinhood")
}

fn clean_underlying_name(name: &str) -> String {
    let stripped = name
        .split('•')
        .next()
        .unwrap_or(name)
        .replace(" - Robinhood Token", "")
        .replace(" Robinhood Token", "");
    stripped.trim().to_string()
}

fn classify_instrument_type(ticker: &str, name: &str) -> &'static str {
    let upper = name.to_uppercase();
    if matches!(
        ticker,
        "SPY" | "QQQ" | "SGOV" | "USO" | "GLD" | "SLV" | "VOO" | "VTI" | "IWM" | "TLT" | "ARKK"
    ) || upper.contains("ETF")
        || upper.contains("TRUST")
        || upper.contains("FUND")
        || upper.contains("BOND")
    {
        "ETF"
    } else {
        "Stock"
    }
}

fn parse_mirror_timestamp(ts: Option<&str>) -> Option<DateTime<Utc>> {
    let raw = ts?.trim();
    let secs_str = raw.split('.').next()?;
    let secs = secs_str.parse::<i64>().ok()?;
    DateTime::<Utc>::from_timestamp(secs, 0)
}

fn parse_decimal_supply(raw_supply: &str, decimals: u32) -> Option<f64> {
    let raw: f64 = raw_supply.trim().parse().ok()?;
    let scale = 10f64.powi(decimals as i32);
    let val = raw / scale;
    val.is_finite().then_some(val)
}

pub struct HederaSodaxAdapter {
    http: Client,
}

impl HederaSodaxAdapter {
    pub fn new(http: Client) -> Self {
        Self { http }
    }
}

#[async_trait]
impl CatalogAdapter for HederaSodaxAdapter {
    fn name(&self) -> &'static str {
        "hedera_sodax_spoke_catalog"
    }

    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>> {
        let mut summaries = Vec::new();
        let mut seen_urls = HashSet::new();
        let mut next_url = Some(format!(
            "{HEDERA_MIRROR_BASE}/api/v1/tokens?account.id={SODAX_HEDERA_TREASURY}&limit=100"
        ));

        for _ in 0..20 {
            let Some(url) = next_url.take() else {
                break;
            };
            anyhow::ensure!(
                seen_urls.insert(url.clone()),
                "Hedera Mirror Node pagination returned a repeated next link: {url}"
            );
            let page: MirrorTokensPage = self
                .http
                .get(&url)
                .send()
                .await
                .with_context(|| format!("Failed to fetch Hedera Mirror Node tokens: {url}"))?
                .error_for_status()?
                .json()
                .await
                .context("Failed to parse Hedera Mirror Node token page")?;

            summaries.extend(page.tokens);
            next_url = page
                .links
                .and_then(|l| l.next)
                .filter(|s| !s.trim().is_empty())
                .map(|path| {
                    if path.starts_with("http") {
                        path
                    } else {
                        format!("{HEDERA_MIRROR_BASE}{path}")
                    }
                });
        }
        anyhow::ensure!(
            next_url.is_none(),
            "Hedera Mirror Node pagination exceeded the supported page limit"
        );

        // Fetch detail for all treasury tokens in bounded concurrent chunks (~63 tokens total).
        let mut out = Vec::new();
        for chunk in summaries.chunks(8) {
            let mut join_set = tokio::task::JoinSet::new();
            for item in chunk {
                let http = self.http.clone();
                let tid = item.token_id.clone();
                join_set.spawn(async move {
                    let url = format!("{HEDERA_MIRROR_BASE}/api/v1/tokens/{tid}");
                    let resp = http.get(&url).send().await;
                    match resp {
                        Ok(r) if r.status().is_success() => r.json::<MirrorTokenDetail>().await.ok(),
                        Ok(r) => {
                            warn!(token_id = %tid, status = %r.status(), "Hedera Mirror Node token detail error");
                            None
                        }
                        Err(err) => {
                            warn!(token_id = %tid, %err, "Hedera Mirror Node token detail request failed");
                            None
                        }
                    }
                });
            }

            let mut details = Vec::with_capacity(chunk.len());
            while let Some(res) = join_set.join_next().await {
                if let Ok(Some(detail)) = res {
                    details.push(detail);
                }
            }
            for detail in details {
                if detail.deleted || !is_robinhood_equity_spoke(&detail.name, &detail.memo) {
                    continue;
                }
                let Some(evm_addr) = hts_entity_to_evm_address(&detail.token_id) else {
                    continue;
                };
                let ticker = detail.symbol.trim().to_uppercase();
                if ticker.is_empty() {
                    continue;
                }
                let decimals = detail.decimals.trim().parse::<i16>().unwrap_or(8);
                let raw_total_supply = parse_decimal_supply(&detail.total_supply, decimals.max(0) as u32);
                let clean_name = clean_underlying_name(&detail.name);
                let instrument_type = classify_instrument_type(&ticker, &clean_name);
                let is_paused = detail.pause_status.eq_ignore_ascii_case("PAUSED");
                let first_mint_date = parse_mirror_timestamp(detail.created_timestamp.as_deref());
                let source_url = format!("https://hashscan.io/mainnet/token/{}", detail.token_id);

                out.push(RawCatalogToken {
                    chain_id: "hedera".to_string(),
                    issuer_id: "sodax".to_string(),
                    underlying_ticker: ticker,
                    underlying_name: if clean_name.is_empty() {
                        detail.name.clone()
                    } else {
                        clean_name
                    },
                    underlying_isin: None,
                    instrument_type: instrument_type.to_string(),
                    // Never write the Hedera HTS spoke memo into the shared underlying company description;
                    // the spoke memo is already stored in `trading_capabilities.memo` below.
                    description: None,
                    logo_url: None,
                    contract_address: evm_addr,
                    wrapper_address: None,
                    is_wrapped: true,
                    token_symbol: detail.symbol.trim().to_string(),
                    token_name: detail.name.trim().to_string(),
                    decimals,
                    dividend_mode_override: None,
                    dividend_chip_override: None,
                    status: if is_paused {
                        "halted".to_string()
                    } else {
                        "active".to_string()
                    },
                    redeem_paused: Some(is_paused),
                    is_trading_halted: Some(is_paused),
                    trading_capabilities: Some(serde_json::json!({
                        "bridge": "sodax",
                        "executionMode": "sodax_cross_chain_intent_spoke",
                        "htsTokenId": detail.token_id,
                        "spokeTreasury": SODAX_HEDERA_TREASURY,
                        "memo": detail.memo.trim(),
                    })),
                    first_mint_date,
                    catalog_source_url: source_url,
                    raw_total_supply,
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
            tokio::time::sleep(Duration::from_millis(40)).await;
        }

        anyhow::ensure!(!out.is_empty(), "Hedera Mirror Node returned no SODAX Robinhood spoke tokens");
        info!(rows = out.len(), treasury = SODAX_HEDERA_TREASURY, "Fetched Hedera SODAX spoke catalog");
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_hts_entity_ids_to_canonical_evm_addresses() {
        assert_eq!(
            hts_entity_to_evm_address("0.0.456858"),
            Some("0x000000000000000000000000000000000006f89a".to_string())
        );
        assert_eq!(
            hts_entity_to_evm_address("0.0.10839711"),
            Some("0x0000000000000000000000000000000000a5669f".to_string())
        );
        assert_eq!(hts_entity_to_evm_address("0.0.0"), None);
        assert_eq!(hts_entity_to_evm_address("1.0.456858"), None);
        assert_eq!(hts_entity_to_evm_address("invalid"), None);
    }

    #[test]
    fn filters_robinhood_equity_spokes_and_cleans_names() {
        assert!(is_robinhood_equity_spoke(
            "NVIDIA • Robinhood Token",
            "NVDA - Robinhood tokenized equity, Hedera spoke"
        ));
        assert!(!is_robinhood_equity_spoke(
            "Bitcoin",
            "Bitcoin (BTC) - Hedera spoke"
        ));
        assert_eq!(clean_underlying_name("NVIDIA • Robinhood Token"), "NVIDIA");
        assert_eq!(classify_instrument_type("SPY", "SPDR S&P 500"), "ETF");
        assert_eq!(classify_instrument_type("NVDA", "NVIDIA"), "Stock");
    }
}
