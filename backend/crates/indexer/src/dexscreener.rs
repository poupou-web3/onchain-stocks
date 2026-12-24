use crate::geckoterminal::discover_geckoterminal_pools;
use crate::saucerswap::discover_saucerswap_pools;
use crate::valuation::{load_token_references, PoolAppraiser};
use anyhow::Result;
use chrono::{DateTime, Utc};
use reqwest::{Client, StatusCode};
use rpc::ErpcClient;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use sqlx::{PgPool, Row};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tracing::{info, warn};

/// DEX Screener drops quiet pools for hours or days at a time. Until a pool has been missing for
/// this long, its last known liquidity still counts.
const POOL_GRACE_HOURS: i32 = 72;
/// Known pools below this size are not worth a request when discovery misses them.
const MIN_LOOKUP_TVL_USD: f64 = 100.0;

#[derive(Debug, Deserialize)]
struct DexPairsResponse {
    pairs: Option<Vec<DexPair>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DexPair {
    pub(crate) chain_id: String,
    pub(crate) dex_id: String,
    pub(crate) url: String,
    pub(crate) pair_address: String,
    pub(crate) labels: Option<Vec<String>>,
    pub(crate) base_token: DexToken,
    pub(crate) quote_token: DexToken,
    pub(crate) price_native: Option<String>,
    pub(crate) price_usd: Option<String>,
    pub(crate) txns: Option<DexTxns>,
    pub(crate) volume: Option<DexVolume>,
    pub(crate) price_change: Option<DexPriceChange>,
    pub(crate) liquidity: Option<DexLiquidity>,
    pub(crate) fdv: Option<f64>,
    pub(crate) market_cap: Option<f64>,
    pub(crate) pair_created_at: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct DexToken {
    pub(crate) address: String,
    pub(crate) name: String,
    pub(crate) symbol: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct DexTxns {
    pub(crate) h24: Option<DexBuySell>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct DexBuySell {
    #[serde(default)]
    pub(crate) buys: i32,
    #[serde(default)]
    pub(crate) sells: i32,
}

#[derive(Debug, Deserialize)]
pub(crate) struct DexVolume {
    pub(crate) h24: Option<f64>,
    pub(crate) h6: Option<f64>,
    pub(crate) h1: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct DexPriceChange {
    pub(crate) h24: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct DexLiquidity {
    pub(crate) usd: Option<f64>,
    pub(crate) base: Option<f64>,
    pub(crate) quote: Option<f64>,
}

struct TrackedChain {
    chain_id: String,
    evm_chain_id: Option<u64>,
    dex_chain_id: String,
    dex_data_source: String,
    geckoterminal_network_id: Option<String>,
    architecture: String,
    canonical_stable_addrs: HashSet<String>,
    canonical_stable_sym: String,
}

fn norm_addr(arch: &str, addr: &str) -> String {
    let s = addr.trim();
    if arch == "evm" || s.starts_with("0x") || s.starts_with("0X") {
        s.to_lowercase()
    } else {
        s.to_string()
    }
}

fn parse_opt_f64(s: &Option<String>) -> Option<f64> {
    s.as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .and_then(|v| v.parse::<f64>().ok())
}

fn classify_pair(
    base_addr: &str,
    base_sym: &str,
    quote_addr: &str,
    quote_sym: &str,
    canonical_stable_addrs: &HashSet<String>,
    canonical_stable_sym: &str,
    tracked_addrs: &HashSet<String>,
) -> (&'static str, bool, Option<String>) {
    if canonical_stable_addrs.contains(base_addr) {
        return (
            "canonical_stable",
            true,
            Some(base_sym.to_uppercase()),
        );
    }
    if canonical_stable_addrs.contains(quote_addr) {
        return (
            "canonical_stable",
            true,
            Some(quote_sym.to_uppercase()),
        );
    }

    let both_tracked = tracked_addrs.contains(base_addr) && tracked_addrs.contains(quote_addr);
    if both_tracked {
        return ("stock_pair", false, None);
    }

    let other_sym = if tracked_addrs.contains(base_addr) {
        quote_sym.to_uppercase()
    } else {
        base_sym.to_uppercase()
    };

    if matches!(
        other_sym.as_str(),
        "USDC"
            | "USDT"
            | "USDT0"
            | "USD₮"
            | "USD₮0"
            | "USDBC"
            | "USDG"
            | "USDON"
            | "DAI"
            | "USDS"
            | "USD+"
            | "USDE"
            | "PYUSD"
            | "EURC"
            | "GHO"
            | "USDZ"
            | "FDUSD"
            | "USD1"
            | "USDH"
    ) {
        return ("other_stable", false, Some(other_sym));
    }

    if matches!(
        other_sym.as_str(),
        "WETH"
            | "ETH"
            | "CBETH"
            | "WSTETH"
            | "CBBTC"
            | "WBTC"
            | "SOL"
            | "WSOL"
            | "WBNB"
            | "BNB"
            | "AERO"
            | "ARB"
            | "WOKB"
            | "OKB"
            | "XBTC"
            | "XETH"
            | "XSOL"
            | "WHYPE"
            | "HYPE"
            | "TON"
            | "PTON"
            | "GRAM"
            | "HBAR"
            | "WHBAR"
            | "SAUCE"
    ) {
        return ("crypto", false, None);
    }

    let _ = canonical_stable_sym;
    ("other", false, None)
}

async fn fetch_json_with_retry<T: DeserializeOwned>(http: &Client, url: &str) -> Option<T> {
    for attempt in 0..3 {
        let resp = http.get(url).send().await;
        match resp {
            Ok(r) if r.status().is_success() => match r.json::<T>().await {
                Ok(parsed) => return Some(parsed),
                Err(e) => {
                    warn!(url, %e, "Unexpected DEX Screener JSON shape");
                    return None;
                }
            }
            Ok(r) if r.status() == StatusCode::TOO_MANY_REQUESTS || r.status().is_server_error() => {
                let backoff = Duration::from_millis(900 * (attempt + 1) as u64);
                warn!(url, status = %r.status(), ?backoff, "DEX Screener transient error; backing off");
                tokio::time::sleep(backoff).await;
            }
            Ok(r) => {
                warn!(url, status = %r.status(), "DEX Screener non-200 response");
                return None;
            }
            Err(err) => {
                warn!(url, %err, attempt, "DEX Screener request error");
                tokio::time::sleep(Duration::from_millis(500 * (attempt + 1) as u64)).await;
            }
        }
    }
    None
}

/// Looks up pools we already know by address when token discovery did not return them.
///
/// Token endpoints return at most 30 pools per token and leave out quiet ones, so without this the
/// smaller pools of a popular token flicker in and out of its TVL. Costs one request per 30 pools.
async fn refresh_missed_pools(
    pool: &PgPool,
    http: &Client,
    chain: &TrackedChain,
    pairs: &mut HashMap<String, DexPair>,
) -> Result<()> {
    let found: Vec<String> = pairs.keys().cloned().collect();
    let missed: Vec<String> = sqlx::query_scalar(
        "SELECT pair_address FROM dex_pools
         WHERE chain_id = $1 AND tvl_usd >= $2 AND NOT (pair_address = ANY($3))
         ORDER BY tvl_usd DESC",
    )
    .bind(&chain.chain_id)
    .bind(MIN_LOOKUP_TVL_USD)
    .bind(&found)
    .fetch_all(pool)
    .await?;
    if missed.is_empty() {
        return Ok(());
    }

    let mut recovered = 0usize;
    for chunk in missed.chunks(30) {
        let url = format!(
            "https://api.dexscreener.com/latest/dex/pairs/{}/{}",
            chain.dex_chain_id,
            chunk.join(",")
        );
        // A failure here is harmless: the pools keep their last known liquidity.
        let response = fetch_json_with_retry::<DexPairsResponse>(http, &url).await;
        for p in response.and_then(|r| r.pairs).unwrap_or_default() {
            if p.chain_id.eq_ignore_ascii_case(&chain.dex_chain_id) {
                let pair_key = norm_addr(&chain.architecture, &p.pair_address);
                if pairs.insert(pair_key, p).is_none() {
                    recovered += 1;
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(220)).await;
    }
    info!(
        chain = %chain.chain_id,
        missed = missed.len(),
        recovered,
        "Looked up known pools missing from token discovery"
    );
    Ok(())
}

#[derive(Default)]
pub struct DexSyncReport {
    pub pairs_saved: usize,
    pub incomplete_chains: Vec<String>,
}

/// Discovers and persists ALL observed DEX pairs across all active chains (or a single chain when `chain_filter` is Some).
pub async fn sync_dex_pools(
    pool: &PgPool,
    http: &Client,
    rpc: &ErpcClient,
    chain_filter: Option<&str>,
) -> Result<DexSyncReport> {
    let chain_rows = sqlx::query(
        r#"
        SELECT id, evm_chain_id, dexscreener_chain_id, dex_data_source, geckoterminal_network_id,
               architecture, canonical_stablecoin_address, canonical_stablecoin_addresses,
               canonical_stablecoin_symbol
        FROM chains
        WHERE is_active = true
          AND ($1::text IS NULL OR id = $1)
        ORDER BY display_order
        "#,
    )
    .bind(chain_filter)
    .fetch_all(pool)
    .await?;

    let chains: Vec<TrackedChain> = chain_rows
        .into_iter()
        .map(|r| {
            let arch: String = r.get("architecture");
            let single: String = r.get("canonical_stablecoin_address");
            let list: Vec<String> = r.get("canonical_stablecoin_addresses");
            let mut set: HashSet<String> = list
                .into_iter()
                .map(|a| norm_addr(&arch, &a))
                .collect();
            if !single.is_empty() {
                set.insert(norm_addr(&arch, &single));
            }
            TrackedChain {
                chain_id: r.get("id"),
                evm_chain_id: r.get::<Option<i64>, _>("evm_chain_id").map(|v| v as u64),
                dex_chain_id: r.get("dexscreener_chain_id"),
                dex_data_source: r.get("dex_data_source"),
                geckoterminal_network_id: r.get("geckoterminal_network_id"),
                architecture: arch,
                canonical_stable_addrs: set,
                canonical_stable_sym: r.get("canonical_stablecoin_symbol"),
            }
        })
        .collect();

    let mut report = DexSyncReport::default();
    let references = load_token_references(pool).await?;

    for chain in chains {
        let dep_rows = sqlx::query(
            r#"
            SELECT id, contract_address, wrapper_address
            FROM token_deployments
            WHERE chain_id = $1
              AND status <> 'not_observed'
            "#,
        )
        .bind(&chain.chain_id)
        .fetch_all(pool)
        .await?;

        if dep_rows.is_empty() {
            continue;
        }

        // Map every verified token/wrapper address -> list of deployment IDs (case-safe for Solana/TON!)
        let mut addr_to_deps: HashMap<String, Vec<i64>> = HashMap::new();
        let mut dep_tuples: Vec<(i64, String, Option<String>)> = Vec::with_capacity(dep_rows.len());
        for r in dep_rows {
            let dep_id: i64 = r.get("id");
            let addr_raw: String = r.get("contract_address");
            let wrapper_opt: Option<String> = r.get("wrapper_address");
            let addr = norm_addr(&chain.architecture, &addr_raw);
            addr_to_deps.entry(addr).or_default().push(dep_id);
            if let Some(wrapper_raw) = wrapper_opt.as_deref() {
                if !wrapper_raw.trim().is_empty() {
                    let wrapper = norm_addr(&chain.architecture, wrapper_raw);
                    addr_to_deps.entry(wrapper).or_default().push(dep_id);
                }
            }
            dep_tuples.push((dep_id, addr_raw, wrapper_opt));
        }

        let tracked_addrs: HashSet<String> = addr_to_deps.keys().cloned().collect();
        let mut sorted_addrs: Vec<String> = tracked_addrs.iter().cloned().collect();
        sorted_addrs.sort();

        let (mut dedup_pairs, truncated_deps, complete) = if chain.dex_data_source == "geckoterminal" {
            let gt_net = chain
                .geckoterminal_network_id
                .as_deref()
                .unwrap_or(&chain.dex_chain_id);
            let gt = discover_geckoterminal_pools(
                http,
                rpc,
                &chain.chain_id,
                &chain.dex_chain_id,
                gt_net,
                &chain.architecture,
                chain.evm_chain_id,
                &dep_tuples,
                &addr_to_deps,
                &tracked_addrs,
            )
            .await;
            if !gt.complete {
                warn!(
                    chain = %chain.chain_id,
                    "Incomplete GeckoTerminal sync; keeping previously observed pools"
                );
                report.incomplete_chains.push(chain.chain_id.clone());
                if gt.pairs.is_empty() {
                    continue;
                }
            }
            (gt.pairs, gt.truncated_deps, gt.complete)
        } else if chain.dex_data_source == "saucerswap" {
            // Hybrid Hedera discovery: query DEX Screener first (gives 24h volume/txns for indexed
            // pools), then merge direct SaucerSwap V1+V2 API pools so newly created/low-TVL HTS
            // stock pools (e.g., HBAR/NVDA) are always observed.
            let mut dedup_pairs: HashMap<String, DexPair> = HashMap::new();
            let mut failed_ds_batches = 0usize;

            for chunk in sorted_addrs.chunks(30) {
                let url = format!(
                    "https://api.dexscreener.com/tokens/v1/{}/{}",
                    chain.dex_chain_id,
                    chunk.join(",")
                );
                if let Some(pairs) = fetch_json_with_retry::<Vec<DexPair>>(http, &url).await {
                    for p in pairs {
                        if !p.chain_id.eq_ignore_ascii_case(&chain.dex_chain_id) {
                            continue;
                        }
                        let pair_key = norm_addr(&chain.architecture, &p.pair_address);
                        dedup_pairs.insert(pair_key, p);
                    }
                } else {
                    failed_ds_batches += 1;
                }
                tokio::time::sleep(Duration::from_millis(160)).await;
            }

            let (saucer_pairs, saucer_complete) =
                discover_saucerswap_pools(http, &tracked_addrs).await;
            for (pair_key, p) in saucer_pairs {
                dedup_pairs.entry(pair_key).or_insert(p);
            }

            let complete = failed_ds_batches == 0 && saucer_complete;
            if !complete {
                warn!(
                    chain = %chain.chain_id,
                    failed_ds_batches,
                    saucer_complete,
                    "Incomplete Hedera DEX sync; keeping previously observed pools"
                );
                report.incomplete_chains.push(chain.chain_id.clone());
                if dedup_pairs.is_empty() {
                    continue;
                }
            }
            (dedup_pairs, HashSet::new(), complete)
        } else {
            // Step 1: Batch discovery (30 addresses per DEX Screener /tokens/v1 call)
            let mut active_addrs: HashSet<String> = HashSet::new();
            let mut dedup_pairs: HashMap<String, DexPair> = HashMap::new();
            let mut failed_batches = 0usize;

            for chunk in sorted_addrs.chunks(30) {
                let url = format!(
                    "https://api.dexscreener.com/tokens/v1/{}/{}",
                    chain.dex_chain_id,
                    chunk.join(",")
                );
                if let Some(pairs) = fetch_json_with_retry::<Vec<DexPair>>(http, &url).await {
                    for p in pairs {
                        if !p.chain_id.eq_ignore_ascii_case(&chain.dex_chain_id) {
                            continue;
                        }
                        let base_n = norm_addr(&chain.architecture, &p.base_token.address);
                        let quote_n = norm_addr(&chain.architecture, &p.quote_token.address);
                        if tracked_addrs.contains(&base_n) {
                            active_addrs.insert(base_n);
                        }
                        if tracked_addrs.contains(&quote_n) {
                            active_addrs.insert(quote_n);
                        }
                        let pair_key = norm_addr(&chain.architecture, &p.pair_address);
                        dedup_pairs.insert(pair_key, p);
                    }
                } else {
                    failed_batches += 1;
                }
                tokio::time::sleep(Duration::from_millis(160)).await;
            }

            info!(
                chain = %chain.chain_id,
                tracked_addresses = sorted_addrs.len(),
                active_addresses = active_addrs.len(),
                batch_pairs = dedup_pairs.len(),
                "Completed DEX Screener batch discovery"
            );

            // Step 2: Fetch ALL pairs for every active address via /token-pairs/v1 (no artificial limit!)
            let mut truncated_deps: HashSet<i64> = HashSet::new();
            let mut active_sorted: Vec<String> = active_addrs.into_iter().collect();
            let mut failed_addresses = 0usize;
            active_sorted.sort();

            for addr in &active_sorted {
                let url = format!(
                    "https://api.dexscreener.com/token-pairs/v1/{}/{}",
                    chain.dex_chain_id, addr
                );
                if let Some(pairs) = fetch_json_with_retry::<Vec<DexPair>>(http, &url).await {
                    if pairs.len() >= 30 {
                        if let Some(dep_ids) = addr_to_deps.get(addr) {
                            for &id in dep_ids {
                                truncated_deps.insert(id);
                            }
                        }
                    }
                    for p in pairs {
                        if !p.chain_id.eq_ignore_ascii_case(&chain.dex_chain_id) {
                            continue;
                        }
                        let pair_key = norm_addr(&chain.architecture, &p.pair_address);
                        dedup_pairs.insert(pair_key, p);
                    }
                } else {
                    failed_addresses += 1;
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }

            info!(
                chain = %chain.chain_id,
                unique_pairs = dedup_pairs.len(),
                truncated_deployments = truncated_deps.len(),
                "Fetched all observed DEX pairs for chain"
            );

            let complete = failed_batches == 0 && failed_addresses == 0;
            if !complete {
                warn!(
                    chain = %chain.chain_id,
                    failed_batches,
                    failed_addresses,
                    "Incomplete DEX Screener sync; keeping previously observed pools"
                );
                report.incomplete_chains.push(chain.chain_id.clone());
                if dedup_pairs.is_empty() {
                    continue;
                }
            }
            (dedup_pairs, truncated_deps, complete)
        };

        if chain.dex_data_source != "geckoterminal" {
            refresh_missed_pools(pool, http, &chain, &mut dedup_pairs).await?;
        }

        let appraiser = PoolAppraiser::new(
            &chain.chain_id,
            &addr_to_deps,
            &chain.canonical_stable_addrs,
            &references,
            dedup_pairs.values().map(|p| {
                let base = norm_addr(&chain.architecture, &p.base_token.address);
                let quote = norm_addr(&chain.architecture, &p.quote_token.address);
                (base, quote, p)
            }),
        );

        // Step 3: Merge observations. Pools missing from a complete discovery are only pruned after
        // the grace period.
        let mut tx = pool.begin().await?;

        // Serialize persistence for this chain across the API scheduler and indexer CLI.
        sqlx::query("SELECT id FROM chains WHERE id = $1 FOR NO KEY UPDATE")
            .bind(&chain.chain_id)
            .execute(&mut *tx)
            .await?;

        // Links are rebuilt below for every pool in this batch, on whichever side the token is now.
        let batch_addresses: Vec<String> = dedup_pairs.keys().cloned().collect();
        let tracked_deployments: Vec<i64> = dep_tuples.iter().map(|(id, _, _)| *id).collect();
        sqlx::query(
            r#"
            DELETE FROM pool_token_links ptl
            USING dex_pools dp
            WHERE ptl.pool_id = dp.id AND dp.chain_id = $1
              AND (dp.pair_address = ANY($2) OR NOT (ptl.deployment_id = ANY($3)))
            "#,
        )
        .bind(&chain.chain_id)
        .bind(&batch_addresses)
        .bind(&tracked_deployments)
        .execute(&mut *tx)
        .await?;

        let mut seen_pair_addresses: Vec<String> = Vec::with_capacity(dedup_pairs.len());

        let mut corrected_pools = 0usize;
        for (pair_addr_norm, p) in &dedup_pairs {
            let base_n = norm_addr(&chain.architecture, &p.base_token.address);
            let quote_n = norm_addr(&chain.architecture, &p.quote_token.address);
            let base_deps = addr_to_deps.get(&base_n);
            let quote_deps = addr_to_deps.get(&quote_n);
            if base_deps.is_none() && quote_deps.is_none() {
                continue;
            }

            let (pair_category, is_canonical_stable, stable_sym) = classify_pair(
                &base_n,
                &p.base_token.symbol,
                &quote_n,
                &p.quote_token.symbol,
                &chain.canonical_stable_addrs,
                &chain.canonical_stable_sym,
                &tracked_addrs,
            );

            let pair_created_at = p
                .pair_created_at
                .and_then(|ms| DateTime::<Utc>::from_timestamp_millis(ms));

            let valuation = appraiser.appraise(&base_n, &quote_n, p);
            let reported_tvl_usd = p.liquidity.as_ref().and_then(|l| l.usd);
            if valuation.note.is_some() {
                corrected_pools += 1;
            }
            let base_reserve = p.liquidity.as_ref().and_then(|l| l.base);
            let quote_reserve = p.liquidity.as_ref().and_then(|l| l.quote);
            let vol_24h = p.volume.as_ref().and_then(|v| v.h24).unwrap_or(0.0);
            let vol_6h = p.volume.as_ref().and_then(|v| v.h6);
            let vol_1h = p.volume.as_ref().and_then(|v| v.h1);
            let buys_24h = p
                .txns
                .as_ref()
                .and_then(|t| t.h24.as_ref())
                .map(|b| b.buys)
                .unwrap_or(0);
            let sells_24h = p
                .txns
                .as_ref()
                .and_then(|t| t.h24.as_ref())
                .map(|b| b.sells)
                .unwrap_or(0);
            let price_change_24h = p.price_change.as_ref().and_then(|pc| pc.h24);

            let row = sqlx::query(
                r#"
                INSERT INTO dex_pools (
                    chain_id, pair_address, dex_id, labels,
                    base_token_address, base_token_symbol, base_token_name,
                    quote_token_address, quote_token_symbol, quote_token_name,
                    pair_category, is_canonical_stable_pair, stablecoin_symbol,
                    price_native, price_usd, tvl_usd, base_reserve, quote_reserve,
                    volume_24h_usd, volume_6h_usd, volume_1h_usd,
                    txns_24h_buys, txns_24h_sells, price_change_24h_pct,
                    fdv_usd, market_cap_usd, pair_url, pair_created_at,
                    reported_tvl_usd, valuation_note, tvl_observed_at, synced_at
                )
                VALUES (
                    $1, $2, $3, $4,
                    $5, $6, $7,
                    $8, $9, $10,
                    $11, $12, $13,
                    $14, $15, COALESCE($16::double precision, 0), $17, $18,
                    $19, $20, $21,
                    $22, $23, $24,
                    $25, $26, $27, $28,
                    $29, $30, CASE WHEN $16::double precision IS NOT NULL THEN NOW() END, NOW()
                )
                ON CONFLICT (chain_id, pair_address) DO UPDATE SET
                    dex_id = EXCLUDED.dex_id,
                    labels = EXCLUDED.labels,
                    base_token_address = EXCLUDED.base_token_address,
                    base_token_symbol = EXCLUDED.base_token_symbol,
                    base_token_name = EXCLUDED.base_token_name,
                    quote_token_address = EXCLUDED.quote_token_address,
                    quote_token_symbol = EXCLUDED.quote_token_symbol,
                    quote_token_name = EXCLUDED.quote_token_name,
                    pair_category = EXCLUDED.pair_category,
                    is_canonical_stable_pair = EXCLUDED.is_canonical_stable_pair,
                    stablecoin_symbol = EXCLUDED.stablecoin_symbol,
                    price_native = EXCLUDED.price_native,
                    price_usd = EXCLUDED.price_usd,
                    -- No liquidity in the response means unknown, not zero.
                    tvl_usd = CASE
                        WHEN $16::double precision IS NULL
                             AND dex_pools.tvl_observed_at >= NOW() - make_interval(hours => $31)
                        THEN dex_pools.tvl_usd
                        ELSE EXCLUDED.tvl_usd
                    END,
                    tvl_observed_at = COALESCE(EXCLUDED.tvl_observed_at, dex_pools.tvl_observed_at),
                    reported_tvl_usd = EXCLUDED.reported_tvl_usd,
                    valuation_note = EXCLUDED.valuation_note,
                    base_reserve = EXCLUDED.base_reserve,
                    quote_reserve = EXCLUDED.quote_reserve,
                    volume_24h_usd = EXCLUDED.volume_24h_usd,
                    volume_6h_usd = EXCLUDED.volume_6h_usd,
                    volume_1h_usd = EXCLUDED.volume_1h_usd,
                    txns_24h_buys = EXCLUDED.txns_24h_buys,
                    txns_24h_sells = EXCLUDED.txns_24h_sells,
                    price_change_24h_pct = EXCLUDED.price_change_24h_pct,
                    fdv_usd = EXCLUDED.fdv_usd,
                    market_cap_usd = EXCLUDED.market_cap_usd,
                    pair_url = EXCLUDED.pair_url,
                    pair_created_at = COALESCE(EXCLUDED.pair_created_at, dex_pools.pair_created_at),
                    synced_at = NOW()
                RETURNING id
                "#,
            )
            .bind(&chain.chain_id)
            .bind(pair_addr_norm)
            .bind(&p.dex_id)
            .bind(p.labels.as_deref().unwrap_or_default())
            .bind(&base_n)
            .bind(&p.base_token.symbol)
            .bind(&p.base_token.name)
            .bind(&quote_n)
            .bind(&p.quote_token.symbol)
            .bind(&p.quote_token.name)
            .bind(pair_category)
            .bind(is_canonical_stable)
            .bind(&stable_sym)
            .bind(parse_opt_f64(&p.price_native))
            .bind(valuation.price_usd)
            .bind(valuation.tvl_usd)
            .bind(base_reserve)
            .bind(quote_reserve)
            .bind(vol_24h)
            .bind(vol_6h)
            .bind(vol_1h)
            .bind(buys_24h)
            .bind(sells_24h)
            .bind(price_change_24h)
            .bind(p.fdv)
            .bind(p.market_cap)
            .bind(&p.url)
            .bind(pair_created_at)
            .bind(reported_tvl_usd)
            .bind(valuation.note)
            .bind(POOL_GRACE_HOURS)
            .fetch_one(&mut *tx)
            .await?;

            let pool_id: i64 = row.get("id");
            seen_pair_addresses.push(pair_addr_norm.clone());

            if let Some(deps) = base_deps {
                for &dep_id in deps {
                    sqlx::query(
                        "INSERT INTO pool_token_links (pool_id, deployment_id, token_side) VALUES ($1, $2, 'base') ON CONFLICT DO NOTHING",
                    )
                    .bind(pool_id)
                    .bind(dep_id)
                    .execute(&mut *tx)
                    .await?;
                }
            }
            if let Some(deps) = quote_deps {
                for &dep_id in deps {
                    sqlx::query(
                        "INSERT INTO pool_token_links (pool_id, deployment_id, token_side) VALUES ($1, $2, 'quote') ON CONFLICT DO NOTHING",
                    )
                    .bind(pool_id)
                    .bind(dep_id)
                    .execute(&mut *tx)
                    .await?;
                }
            }

            report.pairs_saved += 1;
        }

        info!(
            chain = %chain.chain_id,
            corrected_pools,
            pools = seen_pair_addresses.len(),
            "Checked pool valuations"
        );

        if complete {
            sqlx::query(
                "DELETE FROM dex_pools dp
                 WHERE dp.chain_id = $1 AND NOT (dp.pair_address = ANY($2))
                   AND (dp.synced_at < NOW() - make_interval(hours => $3)
                        OR NOT EXISTS (SELECT 1 FROM pool_token_links ptl WHERE ptl.pool_id = dp.id))",
            )
            .bind(&chain.chain_id)
            .bind(&seen_pair_addresses)
            .bind(POOL_GRACE_HOURS)
            .execute(&mut *tx)
            .await?;

            // A pool unseen for a day has no 24h volume left, whatever it had when last seen.
            sqlx::query(
                "UPDATE dex_pools
                 SET volume_24h_usd = 0, volume_6h_usd = 0, volume_1h_usd = 0,
                     txns_24h_buys = 0, txns_24h_sells = 0
                 WHERE chain_id = $1 AND volume_24h_usd <> 0
                   AND synced_at < NOW() - INTERVAL '24 hours'",
            )
            .bind(&chain.chain_id)
            .execute(&mut *tx)
            .await?;
        }

        // Step 4: Recompute ALL-pair & canonical-stablecoin rollups on token_deployments
        let truncated_vec: Vec<i64> = truncated_deps.into_iter().collect();
        sqlx::query(
            r#"
            WITH agg AS (
                SELECT
                    ptl.deployment_id,
                    COUNT(DISTINCT dp.id)::int AS observed_pool_count,
                    COUNT(DISTINCT dp.id) FILTER (WHERE dp.is_canonical_stable_pair)::int AS stable_pool_count,
                    COALESCE(SUM(dp.tvl_usd), 0) AS all_tvl_usd,
                    COALESCE(SUM(dp.tvl_usd) FILTER (WHERE dp.is_canonical_stable_pair), 0) AS stable_tvl_usd,
                    COALESCE(SUM(dp.volume_24h_usd), 0) AS all_volume_24h_usd,
                    COALESCE(SUM(dp.volume_24h_usd) FILTER (WHERE dp.is_canonical_stable_pair), 0) AS stable_volume_24h_usd
                FROM (SELECT DISTINCT pool_id, deployment_id FROM pool_token_links) ptl
                JOIN dex_pools dp ON dp.id = ptl.pool_id
                WHERE dp.chain_id = $1
                GROUP BY ptl.deployment_id
            ),
            best_any AS (
                SELECT DISTINCT ON (ptl.deployment_id)
                    ptl.deployment_id,
                    dp.tvl_usd,
                    dp.volume_24h_usd,
                    dp.dex_id,
                    CASE WHEN ptl.token_side = 'base' THEN dp.quote_token_symbol ELSE dp.base_token_symbol END AS counterparty_sym,
                    dp.pair_url
                FROM pool_token_links ptl
                JOIN dex_pools dp ON dp.id = ptl.pool_id
                WHERE dp.chain_id = $1
                ORDER BY ptl.deployment_id, dp.tvl_usd DESC, dp.volume_24h_usd DESC
            ),
            best_stable AS (
                SELECT DISTINCT ON (ptl.deployment_id)
                    ptl.deployment_id,
                    dp.tvl_usd,
                    dp.volume_24h_usd,
                    dp.dex_id,
                    dp.stablecoin_symbol,
                    dp.pair_url
                FROM pool_token_links ptl
                JOIN dex_pools dp ON dp.id = ptl.pool_id
                WHERE dp.chain_id = $1 AND dp.is_canonical_stable_pair
                ORDER BY ptl.deployment_id, dp.tvl_usd DESC, dp.volume_24h_usd DESC
            ),
            -- The largest pool is a poor price source when its price was rejected or all of its
            -- liquidity sits on one side, so rank by the smaller side instead.
            priced AS (
                SELECT
                    ptl.deployment_id,
                    dp.is_canonical_stable_pair,
                    dp.price_usd,
                    dp.tvl_usd,
                    dp.volume_24h_usd,
                    LEAST(
                        dp.base_reserve * dp.price_usd,
                        dp.quote_reserve * dp.price_usd / NULLIF(dp.price_native, 0)
                    ) AS two_sided_usd
                FROM pool_token_links ptl
                JOIN dex_pools dp ON dp.id = ptl.pool_id
                WHERE dp.chain_id = $1 AND ptl.token_side = 'base' AND dp.price_usd > 0
            ),
            price_any AS (
                SELECT DISTINCT ON (deployment_id) deployment_id, price_usd
                FROM priced
                ORDER BY deployment_id, two_sided_usd DESC NULLS LAST, tvl_usd DESC, volume_24h_usd DESC
            ),
            price_stable AS (
                SELECT DISTINCT ON (deployment_id) deployment_id, price_usd
                FROM priced
                WHERE is_canonical_stable_pair
                ORDER BY deployment_id, two_sided_usd DESC NULLS LAST, tvl_usd DESC, volume_24h_usd DESC
            )
            UPDATE token_deployments td
            SET
                observed_pool_count = COALESCE(a.observed_pool_count, 0),
                stable_pool_count = COALESCE(a.stable_pool_count, 0),
                is_dex_truncated = (td.id = ANY($2)) OR (NOT $3 AND td.is_dex_truncated),
                all_tvl_usd = COALESCE(a.all_tvl_usd, 0),
                stable_tvl_usd = COALESCE(a.stable_tvl_usd, 0),
                all_volume_24h_usd = COALESCE(a.all_volume_24h_usd, 0),
                stable_volume_24h_usd = COALESCE(a.stable_volume_24h_usd, 0),
                largest_pool_tvl_usd = ba.tvl_usd,
                largest_pool_volume_24h_usd = ba.volume_24h_usd,
                largest_pool_dex = ba.dex_id,
                largest_pool_quote = ba.counterparty_sym,
                largest_pool_price_usd = pa.price_usd,
                largest_pool_pair_url = ba.pair_url,
                largest_stable_tvl_usd = bs.tvl_usd,
                largest_stable_volume_24h_usd = bs.volume_24h_usd,
                largest_stable_dex = bs.dex_id,
                largest_stable_quote = bs.stablecoin_symbol,
                largest_stable_price_usd = ps.price_usd,
                largest_stable_pair_url = bs.pair_url,
                dex_synced_at = CASE WHEN $3 THEN NOW() ELSE td.dex_synced_at END,
                updated_at = NOW()
            FROM token_deployments td_src
            LEFT JOIN agg a ON a.deployment_id = td_src.id
            LEFT JOIN best_any ba ON ba.deployment_id = td_src.id
            LEFT JOIN best_stable bs ON bs.deployment_id = td_src.id
            LEFT JOIN price_any pa ON pa.deployment_id = td_src.id
            LEFT JOIN price_stable ps ON ps.deployment_id = td_src.id
            WHERE td.id = td_src.id AND td.chain_id = $1
            "#,
        )
        .bind(&chain.chain_id)
        .bind(&truncated_vec)
        .bind(complete)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;
    }

    Ok(report)
}
