use crate::dexscreener::{
    DexBuySell, DexLiquidity, DexPair, DexPriceChange, DexToken, DexTxns, DexVolume,
};
use alloy_primitives::Address;
use chrono::DateTime;
use reqwest::{Client, StatusCode};
use rpc::{fetch_nonzero_supply_addresses, ErpcClient};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::time::Duration;
use tracing::{info, warn};

const GT_API_BASE: &str = "https://api.geckoterminal.com/api/v2";
const GT_ACCEPT_HEADER: &str = "application/json;version=20230302";
const GT_REQUEST_PACING_MS: u64 = 6200;
const GT_TOP_POOL_PAGES: usize = 5;

#[derive(Debug, Deserialize)]
struct GtPoolsResponse {
    #[serde(default)]
    data: Vec<GtPoolResource>,
    #[serde(default)]
    included: Vec<GtIncludedResource>,
}

#[derive(Debug, Deserialize)]
struct GtTokensMultiResponse {
    #[serde(default)]
    data: Vec<GtTokenResource>,
}

#[derive(Debug, Deserialize)]
struct GtTokenResource {
    attributes: GtTokenResourceAttrs,
    relationships: Option<GtTokenRelationships>,
}

#[derive(Debug, Deserialize)]
struct GtTokenResourceAttrs {
    address: String,
}

#[derive(Debug, Deserialize)]
struct GtTokenRelationships {
    top_pools: Option<GtRelMany>,
}

#[derive(Debug, Deserialize)]
struct GtRelMany {
    #[serde(default)]
    data: Vec<GtRelId>,
}

#[derive(Debug, Deserialize)]
struct GtPoolResource {
    attributes: GtPoolAttrs,
    relationships: GtPoolRelationships,
}

#[derive(Debug, Deserialize)]
struct GtPoolAttrs {
    address: String,
    #[serde(default)]
    name: String,
    base_token_price_usd: Option<String>,
    quote_token_price_usd: Option<String>,
    base_token_price_quote_token: Option<String>,
    quote_token_price_base_token: Option<String>,
    pool_created_at: Option<String>,
    fdv_usd: Option<String>,
    market_cap_usd: Option<String>,
    reserve_in_usd: Option<String>,
    price_change_percentage: Option<GtPriceChange>,
    transactions: Option<GtTransactions>,
    volume_usd: Option<GtVolumeUsd>,
}

#[derive(Debug, Deserialize)]
struct GtPriceChange {
    h24: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GtTransactions {
    h24: Option<GtTxnBucket>,
}

#[derive(Debug, Deserialize)]
struct GtTxnBucket {
    #[serde(default)]
    buys: i32,
    #[serde(default)]
    sells: i32,
}

#[derive(Debug, Deserialize)]
struct GtVolumeUsd {
    h24: Option<String>,
    h6: Option<String>,
    h1: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GtPoolRelationships {
    base_token: GtRelOne,
    quote_token: GtRelOne,
    dex: GtRelOne,
}

#[derive(Debug, Deserialize)]
struct GtRelOne {
    data: GtRelId,
}

#[derive(Debug, Deserialize)]
struct GtRelId {
    id: String,
}

#[derive(Debug, Deserialize)]
struct GtIncludedResource {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    attributes: serde_json::Value,
}

#[derive(Debug, Clone)]
struct IncludedTokenMeta {
    address: String,
    symbol: String,
    name: String,
}

pub(crate) struct GtDiscoveryResult {
    pub pairs: HashMap<String, DexPair>,
    pub truncated_deps: HashSet<i64>,
    pub complete: bool,
}

fn norm_addr(arch: &str, addr: &str) -> String {
    let s = addr.trim();
    if arch == "evm" || s.starts_with("0x") || s.starts_with("0X") {
        s.to_lowercase()
    } else {
        s.to_string()
    }
}

fn parse_opt_f64_str(s: &Option<String>) -> Option<f64> {
    s.as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .and_then(|v| v.parse::<f64>().ok())
}

fn strip_network_prefix<'a>(gt_net: &str, rel_id: &'a str) -> &'a str {
    let prefix = format!("{gt_net}_");
    rel_id.strip_prefix(&prefix).unwrap_or(rel_id)
}

/// Normalizes GeckoTerminal dex IDs such as `uniswap-v3-x-layer` -> `("uniswap", ["v3"])`
/// so downstream pool-fee readers (Uniswap v4/v3/v2) and UI labels match DEX Screener conventions.
pub(crate) fn normalize_gt_dex(dex_id: &str, gt_net: &str) -> (String, Vec<String>) {
    let lower = dex_id.trim().to_lowercase();
    let net_suffix = format!("-{}", gt_net.to_lowercase());
    let base = lower.strip_suffix(&net_suffix).unwrap_or(&lower);

    for ver in ["v4", "v3", "v2"] {
        let ver_suffix = format!("-{ver}");
        if let Some(stem) = base.strip_suffix(&ver_suffix) {
            if !stem.is_empty() {
                return (stem.to_string(), vec![ver.to_string()]);
            }
        }
    }

    (base.to_string(), Vec::new())
}

fn parse_fallback_symbols(pool_name: &str) -> (String, String) {
    let mut parts = pool_name.split('/');
    let left = parts.next().unwrap_or("").trim().to_string();
    let right_raw = parts.next().unwrap_or("").trim();
    // Strip trailing fee tier such as "0.05%" or "1%" from GeckoTerminal pool names
    let right = right_raw
        .split_whitespace()
        .next()
        .unwrap_or(right_raw)
        .to_string();
    (left, right)
}

fn extract_included_tokens(included: &[GtIncludedResource]) -> HashMap<String, IncludedTokenMeta> {
    let mut map = HashMap::new();
    for item in included {
        if item.kind != "token" {
            continue;
        }
        let addr = item
            .attributes
            .get("address")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .trim()
            .to_string();
        let symbol = item
            .attributes
            .get("symbol")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .trim()
            .to_string();
        let name = item
            .attributes
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(&symbol)
            .trim()
            .to_string();
        if !addr.is_empty() {
            map.insert(
                item.id.clone(),
                IncludedTokenMeta {
                    address: addr,
                    symbol,
                    name,
                },
            );
        }
    }
    map
}

fn convert_gt_pool(
    pool: &GtPoolResource,
    tokens: &HashMap<String, IncludedTokenMeta>,
    gt_net: &str,
    dex_chain_id: &str,
    arch: &str,
    tracked_addrs: &HashSet<String>,
) -> Option<(String, DexPair)> {
    let pair_addr_raw = pool.attributes.address.trim();
    if pair_addr_raw.is_empty() {
        return None;
    }

    let (fallback_base_sym, fallback_quote_sym) = parse_fallback_symbols(&pool.attributes.name);

    let base_meta = tokens.get(&pool.relationships.base_token.data.id);
    let quote_meta = tokens.get(&pool.relationships.quote_token.data.id);

    let raw_base_addr = base_meta
        .map(|m| m.address.clone())
        .unwrap_or_else(|| strip_network_prefix(gt_net, &pool.relationships.base_token.data.id).to_string());
    let raw_quote_addr = quote_meta
        .map(|m| m.address.clone())
        .unwrap_or_else(|| strip_network_prefix(gt_net, &pool.relationships.quote_token.data.id).to_string());

    let raw_base_sym = base_meta
        .map(|m| m.symbol.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_base_sym);
    let raw_base_name = base_meta
        .map(|m| m.name.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| raw_base_sym.clone());

    let raw_quote_sym = quote_meta
        .map(|m| m.symbol.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_quote_sym);
    let raw_quote_name = quote_meta
        .map(|m| m.name.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| raw_quote_sym.clone());

    let base_norm = norm_addr(arch, &raw_base_addr);
    let quote_norm = norm_addr(arch, &raw_quote_addr);

    if !tracked_addrs.contains(&base_norm) && !tracked_addrs.contains(&quote_norm) {
        return None;
    }

    // Canonicalize orientation so a tracked stock token paired with a stablecoin/crypto asset
    // is always `base_token` with `price_usd` reflecting the stock token's USD spot price.
    let flip = tracked_addrs.contains(&quote_norm) && !tracked_addrs.contains(&base_norm);

    let (base_token, quote_token, price_usd, price_native) = if flip {
        (
            DexToken {
                address: raw_quote_addr,
                name: raw_quote_name,
                symbol: raw_quote_sym,
            },
            DexToken {
                address: raw_base_addr,
                name: raw_base_name,
                symbol: raw_base_sym,
            },
            pool.attributes.quote_token_price_usd.clone(),
            pool.attributes.quote_token_price_base_token.clone(),
        )
    } else {
        (
            DexToken {
                address: raw_base_addr,
                name: raw_base_name,
                symbol: raw_base_sym,
            },
            DexToken {
                address: raw_quote_addr,
                name: raw_quote_name,
                symbol: raw_quote_sym,
            },
            pool.attributes.base_token_price_usd.clone(),
            pool.attributes.base_token_price_quote_token.clone(),
        )
    };

    let (dex_id, labels) = normalize_gt_dex(&pool.relationships.dex.data.id, gt_net);
    let pair_created_at = pool
        .attributes
        .pool_created_at
        .as_deref()
        .and_then(|ts| DateTime::parse_from_rfc3339(ts).ok())
        .map(|dt| dt.timestamp_millis());

    let txns = pool.attributes.transactions.as_ref().and_then(|t| {
        t.h24.as_ref().map(|h| DexTxns {
            h24: Some(DexBuySell {
                buys: h.buys,
                sells: h.sells,
            }),
        })
    });

    let volume = pool.attributes.volume_usd.as_ref().map(|v| DexVolume {
        h24: parse_opt_f64_str(&v.h24),
        h6: parse_opt_f64_str(&v.h6),
        h1: parse_opt_f64_str(&v.h1),
    });

    let price_change = pool.attributes.price_change_percentage.as_ref().map(|pc| {
        DexPriceChange {
            h24: parse_opt_f64_str(&pc.h24),
        }
    });

    let liquidity = parse_opt_f64_str(&pool.attributes.reserve_in_usd).map(|usd| DexLiquidity {
        usd: Some(usd),
        base: None,
        quote: None,
    });

    let pair = DexPair {
        chain_id: dex_chain_id.to_string(),
        dex_id,
        url: format!("https://www.geckoterminal.com/{gt_net}/pools/{pair_addr_raw}"),
        pair_address: pair_addr_raw.to_string(),
        labels: (!labels.is_empty()).then_some(labels),
        base_token,
        quote_token,
        price_native,
        price_usd,
        txns,
        volume,
        price_change,
        liquidity,
        fdv: parse_opt_f64_str(&pool.attributes.fdv_usd),
        market_cap: parse_opt_f64_str(&pool.attributes.market_cap_usd),
        pair_created_at,
    };

    let pair_key = norm_addr(arch, pair_addr_raw);
    Some((pair_key, pair))
}

async fn fetch_gt_json<T: for<'de> Deserialize<'de>>(http: &Client, url: &str) -> Option<T> {
    for attempt in 0..4 {
        let resp = http
            .get(url)
            .header("Accept", GT_ACCEPT_HEADER)
            .send()
            .await;
        match resp {
            Ok(r) if r.status().is_success() => match r.json::<T>().await {
                Ok(parsed) => return Some(parsed),
                Err(err) => {
                    warn!(url, %err, "Unexpected GeckoTerminal JSON shape");
                    return None;
                }
            },
            Ok(r) if r.status() == StatusCode::TOO_MANY_REQUESTS => {
                let retry_after_secs = r
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.parse::<u64>().ok())
                    .map(|s| s.max(10))
                    .unwrap_or(15 * (attempt + 1) as u64)
                    .clamp(10, 65);
                warn!(
                    url,
                    attempt,
                    retry_after_secs,
                    "GeckoTerminal rate limited (429); sleeping before retry"
                );
                tokio::time::sleep(Duration::from_secs(retry_after_secs)).await;
            }
            Ok(r) if r.status().is_server_error() => {
                let backoff = Duration::from_secs(2 * (attempt + 1) as u64);
                warn!(url, status = %r.status(), ?backoff, "GeckoTerminal 5xx; backing off");
                tokio::time::sleep(backoff).await;
            }
            Ok(r) if r.status() == StatusCode::NOT_FOUND => {
                return None;
            }
            Ok(r) => {
                warn!(url, status = %r.status(), "GeckoTerminal non-200 response");
                return None;
            }
            Err(err) => {
                let backoff = Duration::from_secs(2 * (attempt + 1) as u64);
                warn!(url, %err, attempt, ?backoff, "GeckoTerminal request error");
                tokio::time::sleep(backoff).await;
            }
        }
    }
    None
}

/// Discovers all observed DEX pools on chains indexed by GeckoTerminal (e.g. X Layer / OKX Chain).
///
/// Strategy designed for large catalogs (1,500+ xStocks deployments) within free GeckoTerminal limits (~10 req/min):
/// 1. Fetch top network pools (pages 1..=5) to immediately capture highest-volume pairs (unwrapped or wrapped).
/// 2. On EVM chains, batch-scan ERC-4626 `wrapper_address` supply via Multicall3 to isolate tokens
///    with strictly positive wrapped supply (~74 out of 1,520 on X Layer), then batch-probe them
///    plus their paired unwrapped contracts via `/tokens/multi/{30}` to collect every active token's `top_pools`.
/// 3. Batch-fetch full pool details + included token/DEX metadata via `/pools/multi/{30}` (~3-4 requests total).
pub(crate) async fn discover_geckoterminal_pools(
    http: &Client,
    rpc: &ErpcClient,
    chain_id: &str,
    dex_chain_id: &str,
    gt_net: &str,
    arch: &str,
    evm_chain_id: Option<u64>,
    deployments: &[(i64, String, Option<String>)],
    _addr_to_deps: &HashMap<String, Vec<i64>>,
    tracked_addrs: &HashSet<String>,
) -> GtDiscoveryResult {
    let mut dedup_pairs: HashMap<String, DexPair> = HashMap::new();
    let mut active_addrs: HashSet<String> = HashSet::new();
    let mut discovered_pool_addrs: HashSet<String> = HashSet::new();
    let truncated_deps: HashSet<i64> = HashSet::new();
    let mut failed_requests = 0usize;

    // Pass 1: Top network pools across GeckoTerminal (captures highest-volume pools immediately)
    for page in 1..=GT_TOP_POOL_PAGES {
        let url = format!(
            "{GT_API_BASE}/networks/{gt_net}/pools?include=base_token,quote_token,dex&page={page}"
        );
        if let Some(resp) = fetch_gt_json::<GtPoolsResponse>(http, &url).await {
            let tokens = extract_included_tokens(&resp.included);
            let page_len = resp.data.len();
            for p in &resp.data {
                if let Some((pair_key, dex_pair)) =
                    convert_gt_pool(p, &tokens, gt_net, dex_chain_id, arch, tracked_addrs)
                {
                    let base_n = norm_addr(arch, &dex_pair.base_token.address);
                    let quote_n = norm_addr(arch, &dex_pair.quote_token.address);
                    if tracked_addrs.contains(&base_n) {
                        active_addrs.insert(base_n);
                    }
                    if tracked_addrs.contains(&quote_n) {
                        active_addrs.insert(quote_n);
                    }
                    dedup_pairs.insert(pair_key, dex_pair);
                }
            }
            if page_len < 20 {
                break;
            }
        } else {
            failed_requests += 1;
        }
        tokio::time::sleep(Duration::from_millis(GT_REQUEST_PACING_MS)).await;
    }

    // Pass 2: Pre-filter candidate addresses via Multicall3 wrapper supply when on EVM,
    // then batch-check `/tokens/multi/{30}` to collect all referenced pool addresses.
    let mut candidate_addrs: HashSet<String> = HashSet::new();
    if let Some(cid) = evm_chain_id {
        let mut wrapper_addrs: Vec<Address> = Vec::new();
        let mut wrapper_to_unwrapped: HashMap<String, String> = HashMap::new();
        let mut unwrapped_only: Vec<Address> = Vec::new();

        for (_, contract, wrapper) in deployments {
            let c_norm = norm_addr(arch, contract);
            if let Some(w) = wrapper.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let w_norm = norm_addr(arch, w);
                if let Ok(addr) = Address::from_str(&w_norm) {
                    wrapper_addrs.push(addr);
                    wrapper_to_unwrapped.insert(w_norm, c_norm);
                }
            } else if let Ok(addr) = Address::from_str(&c_norm) {
                unwrapped_only.push(addr);
            }
        }
        wrapper_addrs.sort();
        wrapper_addrs.dedup();
        unwrapped_only.sort();
        unwrapped_only.dedup();

        if !wrapper_addrs.is_empty() {
            match fetch_nonzero_supply_addresses(rpc, cid, &wrapper_addrs).await {
                Ok(nz) => {
                    info!(
                        chain = chain_id,
                        scanned_wrappers = wrapper_addrs.len(),
                        nonzero_wrappers = nz.len(),
                        "Pre-filtered active ERC-4626 wrappers via Multicall3"
                    );
                    for a in nz {
                        let w_norm = format!("{a:#x}");
                        if let Some(u_norm) = wrapper_to_unwrapped.get(&w_norm) {
                            candidate_addrs.insert(u_norm.clone());
                        }
                        candidate_addrs.insert(w_norm);
                    }
                }
                Err(err) => {
                    warn!(
                        chain = chain_id,
                        %err,
                        "Multicall3 wrapper pre-filter failed; falling back to top-pool discovery"
                    );
                    failed_requests += 1;
                }
            }
        }

        if !unwrapped_only.is_empty() {
            match fetch_nonzero_supply_addresses(rpc, cid, &unwrapped_only).await {
                Ok(nz) => {
                    for a in nz {
                        candidate_addrs.insert(format!("{a:#x}"));
                    }
                }
                Err(err) => {
                    warn!(chain = chain_id, %err, "Multicall3 unwrapped supply scan failed");
                }
            }
        }
    }

    let mut candidate_sorted: Vec<String> = candidate_addrs.into_iter().collect();
    candidate_sorted.sort();

    for chunk in candidate_sorted.chunks(30) {
        let url = format!(
            "{GT_API_BASE}/networks/{gt_net}/tokens/multi/{}",
            chunk.join(",")
        );
        if let Some(resp) = fetch_gt_json::<GtTokensMultiResponse>(http, &url).await {
            for tok in resp.data {
                let addr_n = norm_addr(arch, &tok.attributes.address);
                if let Some(tp) = tok.relationships.and_then(|r| r.top_pools) {
                    if !tp.data.is_empty() && tracked_addrs.contains(&addr_n) {
                        active_addrs.insert(addr_n);
                    }
                    for pool_rel in tp.data {
                        let pool_addr = strip_network_prefix(gt_net, &pool_rel.id);
                        let pool_key = norm_addr(arch, pool_addr);
                        if !pool_key.is_empty() && !dedup_pairs.contains_key(&pool_key) {
                            discovered_pool_addrs.insert(pool_addr.to_string());
                        }
                    }
                }
            }
        } else {
            failed_requests += 1;
        }
        tokio::time::sleep(Duration::from_millis(GT_REQUEST_PACING_MS)).await;
    }

    info!(
        chain = chain_id,
        candidates = candidate_sorted.len(),
        active_addresses = active_addrs.len(),
        seed_pairs = dedup_pairs.len(),
        pending_batch_pools = discovered_pool_addrs.len(),
        "Completed GeckoTerminal active-token discovery"
    );

    // Pass 3: Batch-fetch all remaining discovered pools (30 per request) with full token & DEX metadata
    let mut pool_addrs_sorted: Vec<String> = discovered_pool_addrs.into_iter().collect();
    pool_addrs_sorted.sort();

    for (idx, chunk) in pool_addrs_sorted.chunks(30).enumerate() {
        if idx > 0 {
            tokio::time::sleep(Duration::from_millis(GT_REQUEST_PACING_MS)).await;
        }
        let url = format!(
            "{GT_API_BASE}/networks/{gt_net}/pools/multi/{}?include=base_token,quote_token,dex",
            chunk.join(",")
        );
        if let Some(resp) = fetch_gt_json::<GtPoolsResponse>(http, &url).await {
            let tokens = extract_included_tokens(&resp.included);
            for p in &resp.data {
                if let Some((pair_key, dex_pair)) =
                    convert_gt_pool(p, &tokens, gt_net, dex_chain_id, arch, tracked_addrs)
                {
                    dedup_pairs.insert(pair_key, dex_pair);
                }
            }
        } else {
            failed_requests += 1;
        }
    }

    info!(
        chain = chain_id,
        unique_pairs = dedup_pairs.len(),
        truncated_deployments = truncated_deps.len(),
        failed_requests,
        "Completed GeckoTerminal batched pool expansion"
    );

    GtDiscoveryResult {
        pairs: dedup_pairs,
        truncated_deps,
        complete: failed_requests == 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_geckoterminal_dex_ids_and_versions() {
        assert_eq!(
            normalize_gt_dex("uniswap-v3-x-layer", "x-layer"),
            ("uniswap".into(), vec!["v3".into()])
        );
        assert_eq!(
            normalize_gt_dex("uniswap-v4-x-layer", "x-layer"),
            ("uniswap".into(), vec!["v4".into()])
        );
        assert_eq!(
            normalize_gt_dex("pancakeswap-v3-bsc", "bsc"),
            ("pancakeswap".into(), vec!["v3".into()])
        );
        assert_eq!(
            normalize_gt_dex("inkyswap", "ink"),
            ("inkyswap".into(), vec![])
        );
    }

    #[test]
    fn flips_pool_orientation_when_tracked_stock_is_quote_token() {
        let payload = json!({
            "data": [{
                "id": "x-layer_0x6a58944eed3d2074e137eb4e94b302fe4af247a6",
                "type": "pool",
                "attributes": {
                    "address": "0x6a58944eed3d2074e137eb4e94b302fe4af247a6",
                    "name": "USDC / wTSLAx 0.05%",
                    "base_token_price_usd": "1.0015",
                    "quote_token_price_usd": "409.4356",
                    "base_token_price_quote_token": "0.002446",
                    "quote_token_price_base_token": "408.7959",
                    "pool_created_at": "2026-08-14T10:51:27Z",
                    "fdv_usd": "875152.27",
                    "market_cap_usd": "1916076.34",
                    "reserve_in_usd": "1478910.50",
                    "price_change_percentage": { "h24": "-0.2" },
                    "transactions": { "h24": { "buys": 120, "sells": 95 } },
                    "volume_usd": { "h24": "512345.67", "h6": "123456.0", "h1": "23456.0" }
                },
                "relationships": {
                    "base_token": { "data": { "id": "x-layer_0xb6ceceab302e2e4948951ee7843fc24e92933061", "type": "token" } },
                    "quote_token": { "data": { "id": "x-layer_0xc3fdbe3a68ee5de461d30415a8165cf9aefe1171", "type": "token" } },
                    "dex": { "data": { "id": "uniswap-v3-x-layer", "type": "dex" } }
                }
            }],
            "included": [
                {
                    "id": "x-layer_0xb6ceceab302e2e4948951ee7843fc24e92933061",
                    "type": "token",
                    "attributes": { "address": "0xb6ceceab302e2e4948951ee7843fc24e92933061", "symbol": "USDC", "name": "USD Coin" }
                },
                {
                    "id": "x-layer_0xc3fdbe3a68ee5de461d30415a8165cf9aefe1171",
                    "type": "token",
                    "attributes": { "address": "0xc3fdbe3a68ee5de461d30415a8165cf9aefe1171", "symbol": "wTSLAx", "name": "Wrapped Tesla xStock" }
                }
            ]
        });

        let parsed: GtPoolsResponse = serde_json::from_value(payload).unwrap();
        let tokens = extract_included_tokens(&parsed.included);
        let tracked = HashSet::from(["0xc3fdbe3a68ee5de461d30415a8165cf9aefe1171".to_string()]);

        let (key, pair) =
            convert_gt_pool(&parsed.data[0], &tokens, "x-layer", "xlayer", "evm", &tracked)
                .expect("pool should convert");

        assert_eq!(key, "0x6a58944eed3d2074e137eb4e94b302fe4af247a6");
        assert_eq!(pair.dex_id, "uniswap");
        assert_eq!(pair.labels, Some(vec!["v3".to_string()]));
        assert_eq!(pair.base_token.symbol, "wTSLAx");
        assert_eq!(pair.quote_token.symbol, "USDC");
        assert_eq!(pair.price_usd.as_deref(), Some("409.4356"));
        assert_eq!(pair.price_native.as_deref(), Some("408.7959"));
        assert_eq!(pair.liquidity.as_ref().and_then(|l| l.usd), Some(1478910.50));
        assert_eq!(pair.volume.as_ref().and_then(|v| v.h24), Some(512345.67));
        assert_eq!(
            pair.url,
            "https://www.geckoterminal.com/x-layer/pools/0x6a58944eed3d2074e137eb4e94b302fe4af247a6"
        );
    }
}
