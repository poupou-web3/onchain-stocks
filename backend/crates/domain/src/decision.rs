use crate::models::{DexPoolView, IssuerRecord, TokenDeploymentView};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const DEX_MAX_AGE_MINUTES: i64 = 15;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DecisionQuery {
    #[serde(default = "default_order_size")]
    pub order_size_usd: f64,
    #[serde(default)]
    pub prefer_no_kyc: bool,
    /// Optional filter/preference: "any" | "auto_reinvest" | "cash_usd"
    #[serde(default = "default_dividend_pref")]
    pub dividend_pref: String,
    /// Optional jurisdiction hint: "non_us" | "us" | "unknown"
    #[serde(default = "default_jurisdiction")]
    pub jurisdiction: String,
}

fn default_order_size() -> f64 {
    5_000.0
}

fn default_dividend_pref() -> String {
    "any".to_string()
}

fn default_jurisdiction() -> String {
    "non_us".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RouteEvaluation {
    pub deployment_id: i64,
    pub chain_id: String,
    pub chain_name: String,
    pub issuer_id: String,
    pub issuer_name: String,
    pub token_symbol: String,
    pub contract_address: String,
    pub is_wrapped: bool,
    pub score: i32,
    pub recommended_channel: String, // "dex_swap" | "primary_mint" | "caution_thin_liquidity" | "unavailable"
    pub depth_rating: String,        // "comfortable" | "moderate" | "thin" | "no_pool"
    pub order_to_best_pool_pct: Option<f64>,
    pub order_to_best_stable_pool_pct: Option<f64>,
    pub best_pool_tvl_usd: Option<f64>,
    pub best_pool_quote: Option<String>,
    pub best_pool_dex: Option<String>,
    pub best_pool_url: Option<String>,
    pub pool_observed_at: Option<DateTime<Utc>>,
    pub best_stable_pool_tvl_usd: Option<f64>,
    pub best_stable_pool_quote: Option<String>,
    pub observed_pool_count: i32,
    pub all_tvl_usd: f64,
    pub all_volume_24h_usd: f64,
    #[serde(default)]
    pub uniswap_reachable_stable_tvl_usd: Option<f64>,
    #[serde(default)]
    pub outside_uniswap_stable_tvl_usd: f64,
    pub price_vs_reference_bps: Option<f64>,
    pub dividend_mode: String,
    pub dividend_chip_label: String,
    pub ui_multiplier: f64,
    pub implied_market_cap_usd: Option<f64>,
    pub highlights: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DecisionResult {
    pub ticker: String,
    pub order_size_usd: f64,
    pub prefer_no_kyc: bool,
    pub dividend_pref: String,
    pub jurisdiction: String,
    pub top_recommendation: Option<RouteEvaluation>,
    pub routes: Vec<RouteEvaluation>,
    pub global_notes: Vec<String>,
}

fn is_uniswap_evm_chain(chain_id: &str) -> bool {
    matches!(
        chain_id.to_ascii_lowercase().as_str(),
        "base" | "robinhood" | "ethereum" | "bsc"
    )
}

fn is_uniswap_dex(dex_id: &str) -> bool {
    let lower = dex_id.to_ascii_lowercase();
    lower == "uniswap" || lower.starts_with("uniswap-") || lower.starts_with("uniswap_")
}

fn is_stable_pool(pool: &DexPoolView) -> bool {
    pool.is_canonical_stable_pair
        || pool.pair_category == "canonical_stable"
        || pool.pair_category == "other_stable"
}

pub fn evaluate_routes(
    ticker: &str,
    query: &DecisionQuery,
    deployments: &[TokenDeploymentView],
    pools: &[DexPoolView],
    issuers_by_id: &HashMap<String, IssuerRecord>,
) -> DecisionResult {
    let order_size = query.order_size_usd.max(1.0);
    let mut routes = Vec::with_capacity(deployments.len());
    let cutoff = Utc::now() - TimeDelta::minutes(DEX_MAX_AGE_MINUTES);

    for dep in deployments {
        let issuer = issuers_by_id.get(&dep.issuer_id);
        let active = dep.status == "active" && issuer.is_none_or(|iss| iss.status == "active");
        let matches_token = |address: &str| {
            if dep.chain_id == "solana" {
                address == dep.contract_address
            } else {
                address.eq_ignore_ascii_case(&dep.contract_address)
            }
        };
        let direct_pools = pools.iter().filter(|p| {
            p.chain_id == dep.chain_id
                && p.matched_deployment_ids.contains(&dep.id)
                && (matches_token(&p.base_token_address) || matches_token(&p.quote_token_address))
        });
        let fresh_pools = direct_pools.clone().filter(|p| {
            p.synced_at >= cutoff && p.tvl_usd.is_finite() && p.tvl_usd > 0.0
        });

        // Find deepest pair across ALL observed pairs (regardless of quote asset)
        let best_any_pool = fresh_pools.clone().max_by(|a, b| a.tvl_usd.total_cmp(&b.tvl_usd));

        // Find deepest canonical stablecoin pair
        let best_stable_pool = fresh_pools
            .clone()
            .filter(|p| p.is_canonical_stable_pair)
            .max_by(|a, b| a.tvl_usd.total_cmp(&b.tvl_usd));

        let (uniswap_reachable_stable_tvl_usd, outside_uniswap_stable_tvl_usd) =
            if is_uniswap_evm_chain(&dep.chain_id) {
                let mut uni_stable = 0.0;
                let mut non_uni_stable = 0.0;
                for p in fresh_pools.clone().filter(|p| is_stable_pool(p)) {
                    if is_uniswap_dex(&p.dex_id) {
                        uni_stable += p.tvl_usd;
                    } else {
                        non_uni_stable += p.tvl_usd;
                    }
                }
                (Some(uni_stable), non_uni_stable)
            } else {
                (None, 0.0)
            };

        let best_any_tvl = best_any_pool.map(|p| p.tvl_usd);
        let best_stable_tvl = best_stable_pool.map(|p| p.tvl_usd);

        let order_to_best_pct = best_any_tvl.map(|tvl| (order_size / tvl) * 100.0);
        let order_to_stable_pct = best_stable_tvl.map(|tvl| (order_size / tvl) * 100.0);

        let mut score: i32 = 50;
        let mut highlights = Vec::new();
        let mut warnings = Vec::new();

        if let Some(uni_tvl) = uniswap_reachable_stable_tvl_usd {
            if outside_uniswap_stable_tvl_usd > uni_tvl && outside_uniswap_stable_tvl_usd >= 10_000.0
            {
                warnings.push(format!(
                    "Mostly outside Uniswap: ${:.0} of stablecoin liquidity sits in non-Uniswap pools; in-app Uniswap routing only reaches ${:.0}.",
                    outside_uniswap_stable_tvl_usd, uni_tvl
                ));
            }
        }

        // 1. Liquidity depth screen across ALL observed pools
        let depth_rating = match order_to_best_pct {
            Some(pct) if pct <= 2.0 => {
                score += 30;
                highlights.push(format!(
                    "Order is {:.2}% of deepest pool TVL (${:.0}).",
                    pct,
                    best_any_tvl.unwrap_or(0.0)
                ));
                "comfortable"
            }
            Some(pct) if pct <= 10.0 => {
                score += 12;
                warnings.push(format!(
                    "Order is {:.1}% of deepest pool TVL — check quoted slippage or split/use primary route.",
                    pct
                ));
                "moderate"
            }
            Some(pct) => {
                score -= 15;
                warnings.push(format!(
                    "Thin DEX depth: order is {:.1}% of deepest observed pool TVL. TVL includes both sides & out-of-range liquidity.",
                    pct
                ));
                "thin"
            }
            None if direct_pools.clone().any(|p| p.synced_at < cutoff) => {
                score -= 30;
                warnings.push("Recent DEX liquidity is unavailable for this token.".to_string());
                "stale"
            }
            None => {
                score -= 30;
                warnings.push(
                    "No active DEX pool observed in discovery feed; secondary swap liquidity is unverified."
                        .to_string(),
                );
                "no_pool"
            }
        }
        .to_string();

        // Note if deepest pool is non-stablecoin (e.g. WETH or stock/stock)
        if let (Some(any_p), Some(st_p)) = (best_any_pool, best_stable_pool) {
            if any_p.id != st_p.id && any_p.tvl_usd > st_p.tvl_usd * 1.15 {
                highlights.push(format!(
                    "Deepest observed pair is {}/{} (${:.0} TVL) on {}, larger than best {} pool (${:.0}).",
                    any_p.base_token_symbol,
                    any_p.quote_token_symbol,
                    any_p.tvl_usd,
                    any_p.dex_id,
                    dep.canonical_stablecoin_symbol,
                    st_p.tvl_usd
                ));
            }
        } else if let Some(any_p) = best_any_pool {
            if !any_p.is_canonical_stable_pair {
                warnings.push(format!(
                    "No canonical {} pool found; deepest pair is {}/{} on {}.",
                    dep.canonical_stablecoin_symbol,
                    any_p.base_token_symbol,
                    any_p.quote_token_symbol,
                    any_p.dex_id
                ));
            }
        }

        // 2. 24h DEX volume signal
        let fresh_volume: f64 = direct_pools
            .clone()
            .filter(|p| p.synced_at >= cutoff)
            .map(|p| p.volume_24h_usd)
            .sum();
        if fresh_volume >= 100_000.0 {
            score += 12;
            highlights.push(format!(
                "Active secondary market: ${:.0} 24h DEX volume across {} observed pair(s).",
                fresh_volume, direct_pools.clone().filter(|p| p.synced_at >= cutoff).count()
            ));
        } else if fresh_volume >= 10_000.0 {
            score += 5;
        } else if best_any_pool.is_some() {
            warnings.push("Low 24h DEX volume (< $10k) — spreads may be wide.".to_string());
        }

        // 3. Price vs reference spread check
        if let Some(bps) = dep.price_vs_reference_bps.filter(|_| {
            dep.dex_synced_at.is_some_and(|at| at >= cutoff) && best_any_pool.is_some()
        }) {
            if bps.abs() <= 50.0 {
                score += 6;
                highlights.push(format!(
                    "DEX spot tracks reference NAV/quote closely ({:+.0} bps).",
                    bps
                ));
            } else if bps.abs() > 150.0 {
                score -= 8;
                warnings.push(format!(
                    "DEX spot deviates {:+.0} bps from reference price (check US market hours / stale NAV).",
                    bps
                ));
            }
        }

        // 4. Dividend preference alignment & warnings
        match dep.dividend_mode.as_str() {
            "auto_reinvest_multiplier" => {
                if query.dividend_pref == "auto_reinvest" {
                    score += 10;
                }
                if dep.ui_multiplier > 1.0 {
                    highlights.push(format!(
                        "Auto-reinvested dividends live on-chain: multiplier is {:.6}x shares/token.",
                        dep.ui_multiplier
                    ));
                } else {
                    highlights.push(
                        "Dividends auto-reinvest via on-chain multiplier (no manual claim)."
                            .to_string(),
                    );
                }
            }
            "cash_stablecoin_kyc" => {
                if query.dividend_pref == "cash_usd" {
                    score += 10;
                }
                if query.prefer_no_kyc {
                    score -= 10;
                    warnings.push(
                        "Dinari USD+ cash dividends require a registered wallet linked to a KYC-approved Dinari account before snapshot cutoff; an unregistered DeFi wallet will NOT receive dividends."
                            .to_string(),
                    );
                } else {
                    highlights.push(
                        "Pays cash dividends in USD+ to KYC-registered Dinari wallets (default 30% non-US withholding, $0.10 min)."
                            .to_string(),
                    );
                }
            }
            "auto_reinvest_wrapper" => {
                if query.dividend_pref == "auto_reinvest" {
                    score += 8;
                }
                highlights.push(
                    "Wrapped dShare reinvests dividend value inside the wrapper share price."
                        .to_string(),
                );
            }
            "auto_reinvest_rebase" => {
                if query.dividend_pref == "auto_reinvest" {
                    score += 10;
                }
                highlights.push(
                    "xStocks automatically reinvests net dividends via rebasing (EVM) or scaled UI multiplier (Solana)."
                        .to_string(),
                );
            }
            "auto_reinvest_backing" => {
                if query.dividend_pref == "auto_reinvest" {
                    score += 8;
                }
                if dep.issuer_id == "backpack" {
                    highlights.push(
                        "Backpack SPV 1:1 entitlement on Solana with two-way brokerage conversion; verify current dividend distribution schedule."
                            .to_string(),
                    );
                } else {
                    highlights.push(
                        "Ondo automatically reinvests net dividends (30% US withholding under BVI structure) into token backing."
                            .to_string(),
                    );
                }
            }
            _ => {}
        }

        // 5. Issuer access / KYC / jurisdiction & supply context
        if let Some(iss) = issuer {
            if query.jurisdiction == "us" && iss.id != "dinari" && iss.id != "backpack" {
                score -= 25;
                warnings.push(format!(
                    "{} restricts US / US persons from primary offering eligibility.",
                    iss.name
                ));
            }
            if iss.id == "xstocks" {
                highlights.push(
                    "xStocks primary Market Flow / xChange RFQ available for KYC-whitelisted wallets ($5,000 minimum, 0% published fee)."
                        .to_string(),
                );
            }
            if iss.id == "ondo" {
                highlights.push(
                    "Ondo direct mint/redeem available for onboarded non-US users ($1 minimum, 24/5 + selected 24/7 assets)."
                        .to_string(),
                );
            }
            if iss.id == "backpack" {
                highlights.push(
                    "Backpack Securities offers two-way conversion between Solana SPL tokens and traditional brokerage shares via KYC/API."
                        .to_string(),
                );
            }
            if iss.id == "coinbase" {
                warnings.push(
                    "Coinbase Base: anonymous DeFi buyers may be Unvested Holders; direct issuer redemption requires KYC/vesting registration."
                        .to_string(),
                );
            }
            if iss.id == "robinhood" {
                warnings.push(
                    "Robinhood Chain: secured limited-recourse debt (not share ownership); direct minting is AP-only."
                        .to_string(),
                );
            }
            if iss.id == "sodax" {
                warnings.push(
                    "Hedera SODAX spoke: bridged HTS representation of Robinhood Stock Tokens settled via HashPack × SODAX cross-chain intent routing; native Hedera AMM depth is minimal."
                        .to_string(),
                );
            }
            if iss.id == "dinari" {
                if let Some(mcap) = dep.implied_market_cap_usd {
                    if mcap < 50_000.0 {
                        highlights.push(format!(
                            "Observed on-chain supply (~${:.0}) reflects existing issuance—not a ceiling on Dinari buy-to-mint capacity.",
                            mcap
                        ));
                    }
                }
            }
        }

        if dep.is_trading_halted == Some(true) {
            score -= 35;
            warnings.push("Issuer currently flags this asset as trading halted.".to_string());
        }
        if !active {
            warnings.push("The issuer or token deployment is inactive.".to_string());
        }
        if dep.redeem_paused == Some(true) {
            score -= 15;
            warnings.push("Issuer currently flags redemption as paused.".to_string());
        }
        if dep.is_dex_truncated {
            warnings.push(
                "DEX Screener returned 30 pools (upstream API cap); additional on-chain pools may exist."
                    .to_string(),
            );
        }

        let primary_eligible = !query.prefer_no_kyc
            && issuer.is_some_and(|iss| {
                let access_allowed = match iss.primary_access_type.as_str() {
                    "kyc_retail_and_inst" => true,
                    "kyc_non_us" => query.jurisdiction.eq_ignore_ascii_case("non_us"),
                    _ => false,
                };
                let mint_paused = iss.id == "backpack"
                    && dep
                        .trading_capabilities
                        .as_ref()
                        .and_then(|caps| caps.get("withdrawEnabled"))
                        .and_then(|enabled| enabled.as_bool())
                        == Some(false);
                iss.status == "active"
                    && access_allowed
                    && !mint_paused
                    && iss
                        .primary_min_usd
                        .is_none_or(|minimum| order_size >= minimum)
            });
        let recommended_channel = if !active || dep.is_trading_halted == Some(true) {
            "unavailable"
        } else if depth_rating == "comfortable" || (depth_rating == "moderate" && query.prefer_no_kyc)
        {
            "dex_swap"
        } else if primary_eligible {
            "primary_mint"
        } else if best_any_tvl.is_some() {
            "caution_thin_liquidity"
        } else {
            "unavailable"
        }
        .to_string();

        routes.push(RouteEvaluation {
            deployment_id: dep.id,
            chain_id: dep.chain_id.clone(),
            chain_name: dep.chain_name.clone(),
            issuer_id: dep.issuer_id.clone(),
            issuer_name: dep.issuer_name.clone(),
            token_symbol: dep.token_symbol.clone(),
            contract_address: dep.contract_address.clone(),
            is_wrapped: dep.is_wrapped,
            score: score.clamp(0, 100),
            recommended_channel,
            depth_rating,
            order_to_best_pool_pct: order_to_best_pct,
            order_to_best_stable_pool_pct: order_to_stable_pct,
            best_pool_tvl_usd: best_any_tvl,
            best_pool_quote: best_any_pool
                .map(|p| {
                    if matches_token(&p.base_token_address) {
                        p.quote_token_symbol.clone()
                    } else {
                        p.base_token_symbol.clone()
                    }
                }),
            best_pool_dex: best_any_pool.map(|p| p.dex_id.clone()),
            best_pool_url: best_any_pool.map(|p| p.pair_url.clone()),
            pool_observed_at: best_any_pool.map(|p| p.synced_at),
            best_stable_pool_tvl_usd: best_stable_tvl,
            best_stable_pool_quote: best_stable_pool
                .and_then(|p| p.stablecoin_symbol.clone()),
            observed_pool_count: dep.observed_pool_count,
            all_tvl_usd: dep.all_tvl_usd,
            all_volume_24h_usd: dep.all_volume_24h_usd,
            uniswap_reachable_stable_tvl_usd,
            outside_uniswap_stable_tvl_usd,
            price_vs_reference_bps: dep.price_vs_reference_bps,
            dividend_mode: dep.dividend_mode.clone(),
            dividend_chip_label: dep.dividend_chip_label.clone(),
            ui_multiplier: dep.ui_multiplier,
            implied_market_cap_usd: dep.implied_market_cap_usd,
            highlights,
            warnings,
        });
    }

    routes.sort_by(|a, b| {
        (a.recommended_channel == "unavailable")
            .cmp(&(b.recommended_channel == "unavailable"))
            .then_with(|| b.score.cmp(&a.score))
            .then_with(|| b.all_tvl_usd.total_cmp(&a.all_tvl_usd))
    });

    let top_recommendation = routes.first().cloned();
    let global_notes = vec![
        "24/7 secondary DEX trading does not guarantee 24/7 issuer redemption or tight off-hours spreads."
            .to_string(),
        "Pool TVL is indicative and includes both sides of the pair and potentially inactive liquidity. Get a live quote for the exact token and order size before swapping."
            .to_string(),
        "Custody concentration note: Coinbase, Robinhood, and Dinari public disclosures all reference Alpaca Securities LLC for underlying brokerage/custody."
            .to_string(),
    ];

    DecisionResult {
        ticker: ticker.to_uppercase(),
        order_size_usd: order_size,
        prefer_no_kyc: query.prefer_no_kyc,
        dividend_pref: query.dividend_pref.clone(),
        jurisdiction: query.jurisdiction.clone(),
        top_recommendation,
        routes,
        global_notes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn sample_deployment(
        id: i64,
        chain_id: &str,
        issuer_id: &str,
        symbol: &str,
        dividend_mode: &str,
        multiplier: f64,
        tvl: f64,
        vol: f64,
    ) -> TokenDeploymentView {
        let mut d = TokenDeploymentView {
            id,
            underlying_id: 1,
            ticker: "AAPL".into(),
            chain_id: chain_id.into(),
            chain_name: if chain_id == "base" {
                "Base".into()
            } else {
                "Robinhood Chain".into()
            },
            chain_explorer_base_url: "https://basescan.org".into(),
            canonical_stablecoin_symbol: if chain_id == "base" {
                "USDC".into()
            } else {
                "USDG".into()
            },
            issuer_id: issuer_id.into(),
            issuer_name: issuer_id.into(),
            contract_address: format!("0x{:040x}", id),
            wrapper_address: None,
            is_wrapped: false,
            token_symbol: symbol.into(),
            token_name: "Apple Inc.".into(),
            decimals: 18,
            dividend_mode: dividend_mode.into(),
            dividend_chip_label: dividend_mode.into(),
            status: "active".into(),
            redeem_paused: Some(false),
            is_trading_halted: Some(false),
            trading_capabilities: None,
            first_mint_date: None,
            catalog_source_url: "https://example.com".into(),
            raw_total_supply: Some(1000.0),
            ui_multiplier: multiplier,
            pending_multiplier: None,
            multiplier_effective_at: None,
            onchain_synced_at: Some(Utc::now()),
            nav_price_usd: Some(250.0),
            nav_updated_at: Some(Utc::now()),
            underlying_bid_usd: None,
            underlying_ask_usd: None,
            token_bid_usd: None,
            token_ask_usd: None,
            underlying_daily_volume_shares: None,
            primary_mint_burn_usd_24h: None,
            primary_mint_burn_tokens_24h: None,
            reference_price_updated_at: None,
            observed_pool_count: if tvl > 0.0 { 2 } else { 0 },
            stable_pool_count: if tvl > 0.0 { 1 } else { 0 },
            is_dex_truncated: false,
            all_tvl_usd: tvl,
            stable_tvl_usd: tvl,
            all_volume_24h_usd: vol,
            stable_volume_24h_usd: vol,
            largest_pool_tvl_usd: if tvl > 0.0 { Some(tvl) } else { None },
            largest_pool_volume_24h_usd: if vol > 0.0 { Some(vol) } else { None },
            largest_pool_dex: Some("aerodrome".into()),
            largest_pool_quote: Some("USDC".into()),
            largest_pool_price_usd: if tvl > 0.0 { Some(250.25) } else { None },
            largest_pool_pair_url: Some("https://dexscreener.com/base/0x1".into()),
            largest_stable_tvl_usd: if tvl > 0.0 { Some(tvl) } else { None },
            largest_stable_volume_24h_usd: if vol > 0.0 { Some(vol) } else { None },
            largest_stable_dex: Some("aerodrome".into()),
            largest_stable_quote: Some("USDC".into()),
            largest_stable_price_usd: if tvl > 0.0 { Some(250.25) } else { None },
            largest_stable_pair_url: Some("https://dexscreener.com/base/0x1".into()),
            dex_synced_at: Some(Utc::now()),
            reference_token_price_usd: None,
            implied_market_cap_usd: None,
            price_vs_reference_bps: None,
        };
        d.compute_derived_metrics();
        d
    }

    #[test]
    fn prefers_deeper_liquidity_and_computes_bps_without_double_counting_multiplier() {
        let base = sample_deployment(
            1,
            "base",
            "coinbase",
            "AAPLc",
            "auto_reinvest_multiplier",
            1.0005,
            1_500_000.0,
            2_500_000.0,
        );
        let rh = sample_deployment(
            2,
            "robinhood",
            "robinhood",
            "AAPL",
            "auto_reinvest_multiplier",
            1.0010,
            600_000.0,
            800_000.0,
        );
        assert!((base.price_vs_reference_bps.unwrap() - 10.0).abs() < 0.01);

        let pools = [sample_pool(&base, Utc::now()), sample_pool(&rh, Utc::now())];
        let res = evaluate_routes(
            "AAPL",
            &DecisionQuery {
                order_size_usd: 10_000.0,
                prefer_no_kyc: true,
                dividend_pref: "auto_reinvest".into(),
                jurisdiction: "non_us".into(),
            },
            &[rh, base],
            &pools,
            &HashMap::new(),
        );
        let top = res.top_recommendation.unwrap();
        assert_eq!(top.chain_id, "base");
        assert_eq!(top.depth_rating, "comfortable");
        assert_eq!(top.recommended_channel, "dex_swap");
    }

    fn sample_pool(dep: &TokenDeploymentView, synced_at: DateTime<Utc>) -> DexPoolView {
        DexPoolView {
            id: dep.id,
            chain_id: dep.chain_id.clone(),
            chain_name: dep.chain_name.clone(),
            pair_address: String::new(),
            dex_id: "fixture".into(),
            labels: Vec::new(),
            base_token_address: dep.contract_address.clone(),
            base_token_name: dep.token_name.clone(),
            base_token_symbol: dep.token_symbol.clone(),
            quote_token_address: "quote".into(),
            quote_token_symbol: "USDC".into(),
            quote_token_name: "USDC".into(),
            pair_category: "canonical_stable".into(),
            is_canonical_stable_pair: true,
            stablecoin_symbol: Some("USDC".into()),
            price_native: None,
            price_usd: None,
            tvl_usd: dep.all_tvl_usd,
            base_reserve: None,
            quote_reserve: None,
            volume_24h_usd: dep.all_volume_24h_usd,
            volume_6h_usd: None,
            volume_1h_usd: None,
            txns_24h_buys: 0,
            txns_24h_sells: 0,
            price_change_24h_pct: None,
            pair_url: String::new(),
            fee_pips: None,
            fee_is_dynamic: false,
            pair_created_at: None,
            synced_at,
            matched_deployment_ids: vec![dep.id],
            matched_issuers: Vec::new(),
            matched_token_symbols: Vec::new(),
        }
    }

    #[test]
    fn stale_pool_and_cached_rollup_do_not_suggest_a_swap() {
        let dep = sample_deployment(1, "base", "coinbase", "AAPLc", "auto_reinvest_multiplier",
            1.0, 1_000_000.0, 100_000.0);
        let pool = sample_pool(&dep, Utc::now() - TimeDelta::hours(1));
        let result = evaluate_routes("AAPL", &DecisionQuery {
            order_size_usd: 100.0,
            prefer_no_kyc: true,
            dividend_pref: "any".into(),
            jurisdiction: "non_us".into(),
        }, &[dep], &[pool], &HashMap::new());
        let route = result.top_recommendation.unwrap();
        assert_eq!(route.depth_rating, "stale");
        assert_eq!(route.recommended_channel, "unavailable");
        assert!(route.best_pool_url.is_none());
    }

    #[test]
    fn warns_dinari_unregistered_wallet_when_no_kyc_selected() {
        let dinari = sample_deployment(
            3,
            "base",
            "dinari",
            "NKE",
            "cash_stablecoin_kyc",
            1.0,
            0.0,
            0.0,
        );
        let res = evaluate_routes(
            "NKE",
            &DecisionQuery {
                order_size_usd: 5_000.0,
                prefer_no_kyc: true,
                dividend_pref: "any".into(),
                jurisdiction: "non_us".into(),
            },
            &[dinari],
            &[],
            &HashMap::new(),
        );
        let route = &res.routes[0];
        assert_eq!(route.depth_rating, "no_pool");
        assert_eq!(route.recommended_channel, "unavailable");
        assert!(route
            .warnings
            .iter()
            .any(|w| w.contains("unregistered DeFi wallet")));
    }

    #[test]
    fn flags_evm_venue_when_most_stable_liquidity_sits_outside_uniswap() {
        let mut eth_tsla = sample_deployment(
            6741,
            "ethereum",
            "ondo",
            "TSLAon",
            "auto_reinvest_backing",
            1.0,
            6_027_000.0,
            500_000.0,
        );
        eth_tsla.ticker = "TSLA".into();
        let mut community_pool = sample_pool(&eth_tsla, Utc::now());
        community_pool.id = 101;
        community_pool.dex_id = "communityV3".into();
        community_pool.tvl_usd = 6_000_000.0;
        let mut uni_pool = sample_pool(&eth_tsla, Utc::now());
        uni_pool.id = 102;
        uni_pool.dex_id = "uniswap".into();
        uni_pool.tvl_usd = 27_000.0;

        let res = evaluate_routes(
            "TSLA",
            &DecisionQuery {
                order_size_usd: 10_000.0,
                prefer_no_kyc: true,
                dividend_pref: "any".into(),
                jurisdiction: "non_us".into(),
            },
            &[eth_tsla],
            &[community_pool, uni_pool],
            &HashMap::new(),
        );
        let route = &res.routes[0];
        assert_eq!(route.uniswap_reachable_stable_tvl_usd, Some(27_000.0));
        assert_eq!(route.outside_uniswap_stable_tvl_usd, 6_000_000.0);
        assert!(route
            .warnings
            .iter()
            .any(|w| w.contains("Mostly outside Uniswap")));
    }
}
