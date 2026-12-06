use crate::adapters::hedera_sodax::hts_entity_to_evm_address;
use crate::dexscreener::{DexLiquidity, DexPair, DexToken};
use reqwest::Client;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use tracing::{info, warn};

const SAUCERSWAP_V1_POOLS_URL: &str = "https://api.saucerswap.finance/pools";
const SAUCERSWAP_V2_POOLS_URL: &str = "https://api.saucerswap.finance/v2/pools";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaucerToken {
    id: String,
    #[serde(default)]
    symbol: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    decimals: u32,
    price_usd: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaucerLpToken {
    #[serde(default)]
    decimals: u32,
    price_usd: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaucerV1Pool {
    contract_id: String,
    token_a: SaucerToken,
    token_b: SaucerToken,
    token_reserve_a: Option<String>,
    token_reserve_b: Option<String>,
    lp_token_reserve: Option<String>,
    lp_token: Option<SaucerLpToken>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaucerV2Pool {
    contract_id: String,
    token_a: SaucerToken,
    token_b: SaucerToken,
    amount_a: Option<String>,
    amount_b: Option<String>,
}

fn parse_scaled_amount(raw: Option<&str>, decimals: u32) -> Option<f64> {
    let val = raw?.trim().parse::<f64>().ok()?.abs();
    let scaled = val / 10f64.powi(decimals as i32);
    scaled.is_finite().then_some(scaled)
}

fn build_saucerswap_pair(
    contract_id: &str,
    version_label: &str,
    token_a: &SaucerToken,
    token_b: &SaucerToken,
    reserve_a: Option<f64>,
    reserve_b: Option<f64>,
    fallback_tvl_usd: Option<f64>,
    tracked_addrs: &HashSet<String>,
) -> Option<(String, DexPair)> {
    let pair_evm = hts_entity_to_evm_address(contract_id)?;
    let addr_a = hts_entity_to_evm_address(&token_a.id)?;
    let addr_b = hts_entity_to_evm_address(&token_b.id)?;

    if !tracked_addrs.contains(&addr_a) && !tracked_addrs.contains(&addr_b) {
        return None;
    }

    let flip = tracked_addrs.contains(&addr_b) && !tracked_addrs.contains(&addr_a);
    let (base, quote, base_addr, quote_addr, base_res, quote_res) = if flip {
        (token_b, token_a, addr_b, addr_a, reserve_b, reserve_a)
    } else {
        (token_a, token_b, addr_a, addr_b, reserve_a, reserve_b)
    };

    let base_usd_val = base_res.zip(base.price_usd).map(|(r, p)| r * p).filter(|v| *v > 0.0);
    let quote_usd_val = quote_res.zip(quote.price_usd).map(|(r, p)| r * p).filter(|v| *v > 0.0);
    let tvl_usd = match (base_usd_val, quote_usd_val) {
        (Some(a), Some(b)) => Some(a + b),
        (Some(a), None) => Some(a * 2.0),
        (None, Some(b)) => Some(b * 2.0),
        (None, None) => fallback_tvl_usd.filter(|v| *v > 0.0),
    };

    let price_usd = base
        .price_usd
        .filter(|p| *p > 0.0 && p.is_finite())
        .map(|p| format!("{p:.8}"));
    let price_native = match (base.price_usd, quote.price_usd) {
        (Some(bp), Some(qp)) if bp > 0.0 && qp > 0.0 => Some(format!("{:.8}", bp / qp)),
        _ => None,
    };

    let pair = DexPair {
        chain_id: "hedera".to_string(),
        dex_id: "saucerswap".to_string(),
        url: format!("https://hashscan.io/mainnet/contract/{contract_id}"),
        pair_address: pair_evm.clone(),
        labels: Some(vec![version_label.to_string()]),
        base_token: DexToken {
            address: base_addr,
            name: if base.name.trim().is_empty() {
                base.symbol.trim().to_string()
            } else {
                base.name.trim().to_string()
            },
            symbol: base.symbol.trim().to_string(),
        },
        quote_token: DexToken {
            address: quote_addr,
            name: if quote.name.trim().is_empty() {
                quote.symbol.trim().to_string()
            } else {
                quote.name.trim().to_string()
            },
            symbol: quote.symbol.trim().to_string(),
        },
        price_native,
        price_usd,
        txns: None,
        volume: None,
        price_change: None,
        liquidity: Some(DexLiquidity {
            usd: tvl_usd,
            base: base_res,
            quote: quote_res,
        }),
        fdv: None,
        market_cap: None,
        pair_created_at: None,
    };

    Some((pair_evm, pair))
}

/// Fetches all SaucerSwap V1 and V2 pools on Hedera Mainnet matching tracked token EVM addresses.
/// Returns `(discovered_pairs, complete)` where `complete` is true only if both V1 and V2 succeeded.
pub(crate) async fn discover_saucerswap_pools(
    http: &Client,
    tracked_addrs: &HashSet<String>,
) -> (HashMap<String, DexPair>, bool) {
    let mut pairs = HashMap::new();
    let mut complete = true;

    match http.get(SAUCERSWAP_V1_POOLS_URL).send().await {
        Ok(resp) if resp.status().is_success() => match resp.json::<Vec<SaucerV1Pool>>().await {
            Ok(v1_pools) => {
                for p in &v1_pools {
                    let res_a = parse_scaled_amount(p.token_reserve_a.as_deref(), p.token_a.decimals);
                    let res_b = parse_scaled_amount(p.token_reserve_b.as_deref(), p.token_b.decimals);
                    let lp_tvl = p.lp_token.as_ref().and_then(|lp| {
                        let units = parse_scaled_amount(p.lp_token_reserve.as_deref(), lp.decimals)?;
                        let px = lp.price_usd.as_deref()?.trim().parse::<f64>().ok()?;
                        let v = units * px;
                        (v > 0.0 && v.is_finite()).then_some(v)
                    });
                    if let Some((key, dex_pair)) = build_saucerswap_pair(
                        &p.contract_id,
                        "v1",
                        &p.token_a,
                        &p.token_b,
                        res_a,
                        res_b,
                        lp_tvl,
                        tracked_addrs,
                    ) {
                        pairs.insert(key, dex_pair);
                    }
                }
            }
            Err(err) => {
                warn!(%err, "Failed to parse SaucerSwap V1 pools JSON");
                complete = false;
            }
        },
        Ok(resp) => {
            warn!(status = %resp.status(), "SaucerSwap V1 pools API returned non-200");
            complete = false;
        }
        Err(err) => {
            warn!(%err, "SaucerSwap V1 pools request failed");
            complete = false;
        }
    }

    match http.get(SAUCERSWAP_V2_POOLS_URL).send().await {
        Ok(resp) if resp.status().is_success() => match resp.json::<Vec<SaucerV2Pool>>().await {
            Ok(v2_pools) => {
                for p in &v2_pools {
                    let res_a = parse_scaled_amount(p.amount_a.as_deref(), p.token_a.decimals);
                    let res_b = parse_scaled_amount(p.amount_b.as_deref(), p.token_b.decimals);
                    if let Some((key, dex_pair)) = build_saucerswap_pair(
                        &p.contract_id,
                        "v2",
                        &p.token_a,
                        &p.token_b,
                        res_a,
                        res_b,
                        None,
                        tracked_addrs,
                    ) {
                        pairs.insert(key, dex_pair);
                    }
                }
            }
            Err(err) => {
                warn!(%err, "Failed to parse SaucerSwap V2 pools JSON");
                complete = false;
            }
        },
        Ok(resp) => {
            warn!(status = %resp.status(), "SaucerSwap V2 pools API returned non-200");
            complete = false;
        }
        Err(err) => {
            warn!(%err, "SaucerSwap V2 pools request failed");
            complete = false;
        }
    }

    info!(
        matched_pools = pairs.len(),
        complete,
        "Completed SaucerSwap V1+V2 Hedera pool discovery"
    );
    (pairs, complete)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn converts_saucerswap_v1_hbar_nvda_pool_with_canonical_orientation() {
        let pool: SaucerV1Pool = serde_json::from_value(json!({
            "contractId": "0.0.10908275",
            "tokenA": {
                "id": "0.0.1456986",
                "symbol": "HBAR",
                "name": "WHBAR [new]",
                "decimals": 8,
                "priceUsd": 0.05
            },
            "tokenReserveA": "26371571447",
            "tokenB": {
                "id": "0.0.10839711",
                "symbol": "NVDA",
                "name": "NVIDIA • Robinhood Token",
                "decimals": 8,
                "priceUsd": 128.41
            },
            "tokenReserveB": "10126901"
        }))
        .unwrap();

        let tracked = HashSet::from([
            "0x0000000000000000000000000000000000a5669f".to_string(),
        ]);
        let res_a = parse_scaled_amount(pool.token_reserve_a.as_deref(), pool.token_a.decimals);
        let res_b = parse_scaled_amount(pool.token_reserve_b.as_deref(), pool.token_b.decimals);
        let (key, pair) = build_saucerswap_pair(
            &pool.contract_id,
            "v1",
            &pool.token_a,
            &pool.token_b,
            res_a,
            res_b,
            None,
            &tracked,
        )
        .expect("NVDA pool should match");

        assert_eq!(key, "0x0000000000000000000000000000000000a67273");
        assert_eq!(pair.dex_id, "saucerswap");
        assert_eq!(pair.labels, Some(vec!["v1".to_string()]));
        assert_eq!(pair.base_token.symbol, "NVDA");
        assert_eq!(pair.quote_token.symbol, "HBAR");
        assert_eq!(pair.url, "https://hashscan.io/mainnet/contract/0.0.10908275");
        let tvl = pair.liquidity.as_ref().and_then(|l| l.usd).unwrap();
        assert!((tvl - 26.19).abs() < 0.25, "unexpected tvl {tvl}");
    }
}
