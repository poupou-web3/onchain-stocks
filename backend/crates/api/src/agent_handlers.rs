use crate::handlers::ApiError;
use crate::repo;
use crate::state::AppState;
use crate::uniswap_handlers::{BuildSwapRequest, QuoteRequest, build_uniswap_swap, get_uniswap_quote};
use alloy_primitives::{Address, U256};
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use chrono::Utc;
use domain::{DecisionQuery, DexPoolView, IssuerRecord, TokenDeploymentView, evaluate_routes};
use rpc::{build_permit2_approve_tx, chain_slug_to_id, is_known_usd_stable, uniswap_chain_config};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::str::FromStr;

fn encode_url_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{b:02X}"));
            }
        }
    }
    out
}

fn stock_url(site_url: &str, ticker: &str) -> String {
    format!(
        "{site_url}/stocks/{}",
        encode_url_component(&ticker.trim().to_uppercase())
    )
}

fn trade_url(site_url: &str, ticker: &str, deployment_id: Option<i64>, pool_id: Option<&str>) -> String {
    let mut url = format!(
        "{site_url}/trade?ticker={}",
        encode_url_component(&ticker.trim().to_uppercase())
    );
    if let Some(id) = deployment_id {
        url.push_str(&format!("&deploymentId={id}"));
    }
    if let Some(pid) = pool_id.map(str::trim).filter(|s| !s.is_empty()) {
        url.push_str(&format!("&poolId={}", encode_url_component(pid)));
    }
    url
}

fn compare_chains_url(site_url: &str, chain_ids: &[String]) -> String {
    let valid: Vec<String> = chain_ids
        .iter()
        .map(|c| c.trim().to_ascii_lowercase())
        .filter(|c| !c.is_empty())
        .take(5)
        .map(|c| encode_url_component(&c))
        .collect();
    if valid.len() >= 2 {
        format!("{site_url}/compare?chains={}", valid.join(","))
    } else {
        format!("{site_url}/compare")
    }
}

fn validate_slippage_bps(bps: u32) -> Result<u32, ApiError> {
    if !(5..=2_500).contains(&bps) {
        return Err(ApiError::new(
            anyhow::anyhow!("slippage_bps must be between 5 (0.05%) and 2500 (25%)"),
            StatusCode::BAD_REQUEST,
        ));
    }
    Ok(bps)
}

fn resolve_input_amount_human(
    side: &str,
    chain_id: u64,
    quote_addr: Address,
    quote_symbol: &str,
    amount_human: Option<f64>,
    order_size_usd: f64,
    live_stock_price_usd: Option<f64>,
) -> Result<f64, ApiError> {
    if let Some(explicit) = amount_human {
        if !explicit.is_finite() || explicit <= 0.0 {
            return Err(ApiError::new(
                anyhow::anyhow!("amount_human must be a positive finite number"),
                StatusCode::BAD_REQUEST,
            ));
        }
        return Ok(explicit);
    }
    if side == "buy" {
        if !is_known_usd_stable(chain_id, quote_addr) {
            return Err(ApiError::new(
                anyhow::anyhow!(
                    "amount_human is required when buying with non-USD quote asset '{quote_symbol}' (cannot convert order_size_usd directly into {quote_symbol})"
                ),
                StatusCode::BAD_REQUEST,
            ));
        }
        Ok(order_size_usd)
    } else {
        let price = live_stock_price_usd.filter(|p| p.is_finite() && *p > 0.0).ok_or_else(|| {
            ApiError::new(
                anyhow::anyhow!(
                    "No live USD price available to derive sell share quantity from order_size_usd; pass amount_human explicitly"
                ),
                StatusCode::BAD_REQUEST,
            )
        })?;
        Ok(order_size_usd / price)
    }
}

fn decimal_to_raw_u256(human: f64, decimals: u8) -> Option<U256> {
    if !human.is_finite() || human <= 0.0 {
        return None;
    }
    let formatted = format!("{human:.18}");
    let (whole, frac) = formatted.split_once('.').unwrap_or((&formatted, ""));
    let dec = decimals as usize;
    let mut frac_padded = frac.chars().take(dec).collect::<String>();
    while frac_padded.len() < dec {
        frac_padded.push('0');
    }
    let combined = format!("{whole}{frac_padded}");
    let trimmed = combined.trim_start_matches('0');
    if trimmed.is_empty() {
        return None;
    }
    U256::from_str_radix(trimmed, 10).ok().filter(|v| !v.is_zero())
}

fn resolve_quote_token(chain_id: u64, symbol_hint: Option<&str>) -> Option<(String, String, u8)> {
    let cfg = uniswap_chain_config(chain_id)?;
    let sym = symbol_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase);

    match sym.as_deref() {
        None => Some((
            format!("{:#x}", cfg.canonical_stable_address),
            cfg.canonical_stable_symbol.to_string(),
            cfg.canonical_stable_decimals,
        )),
        Some("ETH") if chain_id != 56 => Some((format!("{:#x}", Address::ZERO), "ETH".to_string(), 18)),
        Some("BNB") if chain_id == 56 => Some((format!("{:#x}", Address::ZERO), "BNB".to_string(), 18)),
        Some("WETH") if chain_id != 56 => {
            Some((format!("{:#x}", cfg.wrapped_native), "WETH".to_string(), 18))
        }
        Some("WBNB") if chain_id == 56 => {
            Some((format!("{:#x}", cfg.wrapped_native), "WBNB".to_string(), 18))
        }
        Some("USDC") if chain_id == 8453 => Some((
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913".to_string(),
            "USDC".to_string(),
            6,
        )),
        Some("USDC") if chain_id == 1 => Some((
            "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48".to_string(),
            "USDC".to_string(),
            6,
        )),
        Some("USDT") if chain_id == 1 => Some((
            "0xdac17f958d2ee523a2206206994597c13d831ec7".to_string(),
            "USDT".to_string(),
            6,
        )),
        Some("USDG") if chain_id == 4663 => Some((
            "0x5fc5360d0400a0fd4f2af552add042d716f1d168".to_string(),
            "USDG".to_string(),
            6,
        )),
        Some("USDT") if chain_id == 56 => Some((
            "0x55d398326f99059ff775485246999027b3197955".to_string(),
            "USDT".to_string(),
            18,
        )),
        Some("USDC") if chain_id == 56 => Some((
            "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d".to_string(),
            "USDC".to_string(),
            18,
        )),
        Some(other) if other.eq_ignore_ascii_case(cfg.canonical_stable_symbol) => Some((
            format!("{:#x}", cfg.canonical_stable_address),
            cfg.canonical_stable_symbol.to_string(),
            cfg.canonical_stable_decimals,
        )),
        _ => None,
    }
}

#[derive(Debug, Deserialize)]
pub struct DislocationsQuery {
    #[serde(default = "default_min_abs_bps")]
    pub min_abs_bps: f64,
    #[serde(default = "default_min_tvl")]
    pub min_tvl_usd: f64,
    pub chain: Option<String>,
    pub issuer: Option<String>,
    /// "both" (default) | "discount" | "premium"
    #[serde(default = "default_direction")]
    pub direction: String,
    #[serde(default = "default_dislocation_limit")]
    pub limit: usize,
}

fn default_min_abs_bps() -> f64 {
    25.0
}
fn default_min_tvl() -> f64 {
    1_000.0
}
fn default_direction() -> String {
    "both".to_string()
}
fn default_dislocation_limit() -> usize {
    25
}

#[derive(Debug, Clone, Serialize)]
pub struct DislocationItem {
    pub ticker: String,
    pub stock_name: String,
    pub deployment_id: i64,
    pub token_symbol: String,
    pub contract_address: String,
    pub chain_id: String,
    pub chain_name: String,
    pub issuer_id: String,
    pub issuer_name: String,
    pub dividend_mode: String,
    pub reference_price_usd: f64,
    pub spot_price_usd: f64,
    pub spread_bps: f64,
    pub direction: &'static str,
    pub all_tvl_usd: f64,
    pub all_volume_24h_usd: f64,
    pub largest_pool_dex: Option<String>,
    pub largest_pool_quote: Option<String>,
    pub uniswap_supported: bool,
    pub stock_url: String,
    pub trade_url: Option<String>,
}

pub fn filter_and_rank_dislocations(
    rows: Vec<(domain::UnderlyingRecord, TokenDeploymentView)>,
    q: &DislocationsQuery,
    site_url: &str,
) -> Vec<DislocationItem> {
    let issuer_filter = q
        .issuer
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);
    let dir = q.direction.trim().to_ascii_lowercase();
    let min_abs_bps = q.min_abs_bps.max(0.0);
    let min_tvl = q.min_tvl_usd.max(0.0);

    let mut out = Vec::new();
    for (u, d) in rows {
        if d.status == "terminated" || d.is_trading_halted == Some(true) {
            continue;
        }
        if let Some(ref iss) = issuer_filter {
            if !d.issuer_id.eq_ignore_ascii_case(iss) {
                continue;
            }
        }
        if d.all_tvl_usd < min_tvl {
            continue;
        }
        let Some(ref_price) = d.reference_token_price_usd.filter(|p| p.is_finite() && *p > 0.0)
        else {
            continue;
        };
        let Some(spot_price) = d
            .largest_stable_price_usd
            .or(d.largest_pool_price_usd)
            .filter(|p| p.is_finite() && *p > 0.0)
        else {
            continue;
        };
        let spread_bps = ((spot_price - ref_price) / ref_price) * 10_000.0;
        if !spread_bps.is_finite() || spread_bps.abs() < min_abs_bps || spread_bps.abs() > 50_000.0
        {
            continue;
        }
        let direction = if spread_bps < 0.0 {
            "discount"
        } else {
            "premium"
        };
        if (dir == "discount" && direction != "discount")
            || (dir == "premium" && direction != "premium")
        {
            continue;
        }

        let uniswap_supported = chain_slug_to_id(&d.chain_id).is_some();
        let s_url = stock_url(site_url, &u.ticker);
        let t_url = uniswap_supported.then(|| trade_url(site_url, &u.ticker, Some(d.id), None));

        out.push(DislocationItem {
            ticker: u.ticker,
            stock_name: u.name,
            deployment_id: d.id,
            token_symbol: d.token_symbol,
            contract_address: d.contract_address,
            chain_id: d.chain_id,
            chain_name: d.chain_name,
            issuer_id: d.issuer_id,
            issuer_name: d.issuer_name,
            dividend_mode: d.dividend_mode,
            reference_price_usd: ref_price,
            spot_price_usd: spot_price,
            spread_bps,
            direction,
            all_tvl_usd: d.all_tvl_usd,
            all_volume_24h_usd: d.all_volume_24h_usd,
            largest_pool_dex: d.largest_stable_dex.or(d.largest_pool_dex),
            largest_pool_quote: d.largest_stable_quote.or(d.largest_pool_quote),
            uniswap_supported,
            stock_url: s_url,
            trade_url: t_url,
        });
    }

    out.sort_by(|a, b| {
        b.spread_bps
            .abs()
            .total_cmp(&a.spread_bps.abs())
            .then_with(|| b.all_tvl_usd.total_cmp(&a.all_tvl_usd))
    });
    out.truncate(q.limit.clamp(1, 100));
    out
}

pub async fn compute_dislocations(
    state: &AppState,
    q: &DislocationsQuery,
) -> Result<Value, ApiError> {
    if !q.min_abs_bps.is_finite() || q.min_abs_bps < 0.0 || !q.min_tvl_usd.is_finite() || q.min_tvl_usd < 0.0 {
        return Err(ApiError::new(
            anyhow::anyhow!("min_abs_bps and min_tvl_usd must be finite nonnegative numbers"),
            StatusCode::BAD_REQUEST,
        ));
    }
    let dir = q.direction.trim().to_ascii_lowercase();
    if !matches!(dir.as_str(), "both" | "discount" | "premium") {
        return Err(ApiError::new(
            anyhow::anyhow!("direction must be 'both', 'discount', or 'premium'"),
            StatusCode::BAD_REQUEST,
        ));
    }
    let chain_filter = q
        .chain
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);
    let rows = repo::fetch_deployments_all(&state.pool, chain_filter.as_deref(), None).await?;
    let items = filter_and_rank_dislocations(rows, q, &state.site_url);

    Ok(json!({
        "as_of": Utc::now(),
        "filters": {
            "min_abs_bps": q.min_abs_bps,
            "min_tvl_usd": q.min_tvl_usd,
            "chain": chain_filter,
            "issuer": q.issuer,
            "direction": q.direction,
        },
        "count": items.len(),
        "items": items,
        "citations": {
            "explorer_url": format!("{}/", state.site_url),
            "trade_url": format!("{}/trade", state.site_url),
        }
    }))
}

/// GET /api/v1/agent/alpha/dislocations (x402-gated)
pub async fn get_alpha_dislocations(
    State(state): State<AppState>,
    Query(q): Query<DislocationsQuery>,
) -> Result<Json<Value>, ApiError> {
    compute_dislocations(&state, &q).await.map(Json)
}

#[derive(Debug, Deserialize)]
pub struct RouteAndQuoteRequest {
    pub ticker: String,
    #[serde(default = "default_side")]
    pub side: String,
    #[serde(default = "default_order_size_usd")]
    pub order_size_usd: f64,
    /// Optional explicit input amount in human units (e.g. 250.0 USDC or 1.5 NVDAc)
    pub amount_human: Option<f64>,
    /// Optional pay/receive asset symbol on the selected chain (e.g. USDC, USDG, USDT, ETH, BNB)
    pub pay_token_symbol: Option<String>,
    /// Optional chain preference (base, robinhood, ethereum, bsc)
    pub preferred_chain: Option<String>,
    #[serde(default)]
    pub prefer_no_kyc: bool,
    #[serde(default = "default_any")]
    pub dividend_pref: String,
    #[serde(default = "default_non_us")]
    pub jurisdiction: String,
    #[serde(default = "default_slippage_bps")]
    pub slippage_bps: u32,
    pub wallet_address: Option<String>,
    #[serde(default = "default_routing_mode")]
    pub routing_mode: String,
}

fn default_side() -> String {
    "buy".to_string()
}
fn default_order_size_usd() -> f64 {
    1_000.0
}
fn default_any() -> String {
    "any".to_string()
}
fn default_non_us() -> String {
    "non_us".to_string()
}
fn default_slippage_bps() -> u32 {
    50
}
fn default_routing_mode() -> String {
    "auto".to_string()
}

pub async fn execute_route_and_quote(
    state: &AppState,
    req: RouteAndQuoteRequest,
) -> Result<Value, ApiError> {
    let ticker = req.ticker.trim().to_uppercase();
    if ticker.is_empty() {
        return Err(ApiError::new(
            anyhow::anyhow!("ticker is required"),
            StatusCode::BAD_REQUEST,
        ));
    }
    if !req.order_size_usd.is_finite() || req.order_size_usd <= 0.0 {
        return Err(ApiError::new(
            anyhow::anyhow!("order_size_usd must be a positive number"),
            StatusCode::BAD_REQUEST,
        ));
    }
    let side = req.side.trim().to_ascii_lowercase();
    if side != "buy" && side != "sell" {
        return Err(ApiError::new(
            anyhow::anyhow!("side must be 'buy' or 'sell'"),
            StatusCode::BAD_REQUEST,
        ));
    }

    let slippage_bps = validate_slippage_bps(req.slippage_bps)?;

    let rows = repo::fetch_deployments_all(&state.pool, None, Some(&ticker)).await?;
    if rows.is_empty() {
        return Err(ApiError::new(
            anyhow::anyhow!("Tokenized stock '{ticker}' not found"),
            StatusCode::NOT_FOUND,
        ));
    }
    let underlying = rows[0].0.clone();
    let deployments: Vec<TokenDeploymentView> = rows.into_iter().map(|(_, d)| d).collect();
    let dep_ids: Vec<i64> = deployments.iter().map(|d| d.id).collect();
    let (pools, all_issuers) = tokio::try_join!(
        repo::fetch_pools_for_deployments(&state.pool, &dep_ids),
        repo::list_issuers(&state.pool),
    )?;
    let issuers_map: HashMap<String, IssuerRecord> = all_issuers
        .into_iter()
        .map(|i| (i.id.clone(), i))
        .collect();

    let decision_query = DecisionQuery {
        order_size_usd: req.order_size_usd,
        prefer_no_kyc: req.prefer_no_kyc,
        dividend_pref: req.dividend_pref.clone(),
        jurisdiction: req.jurisdiction.clone(),
    };
    let decision = evaluate_routes(&underlying.ticker, &decision_query, &deployments, &pools, &issuers_map);

    let pref_chain = req
        .preferred_chain
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    // Choose best Uniswap-executable deployment. When caller explicitly requests `preferred_chain`,
    // never silently switch to another chain. Otherwise prefer venues with actual Uniswap-reachable
    // stablecoin liquidity over venues whose liquidity sits mostly outside Uniswap (e.g. communityV3/Aerodrome).
    let chosen_route = if let Some(ref pc) = pref_chain {
        let Some(matched) = decision
            .routes
            .iter()
            .find(|r| chain_slug_to_id(&r.chain_id).is_some() && r.chain_id.eq_ignore_ascii_case(pc))
        else {
            return Err(ApiError::new(
                anyhow::anyhow!(
                    "No active Uniswap-supported deployment for '{}' on preferred_chain '{}'",
                    underlying.ticker,
                    pc
                ),
                StatusCode::NOT_FOUND,
            ));
        };
        Some(matched)
    } else {
        let mut uniswap_routes: Vec<_> = decision
            .routes
            .iter()
            .filter(|r| chain_slug_to_id(&r.chain_id).is_some() && r.recommended_channel != "unavailable")
            .collect();
        uniswap_routes.sort_by(|a, b| {
            let a_uni = a.uniswap_reachable_stable_tvl_usd.unwrap_or(0.0);
            let b_uni = b.uniswap_reachable_stable_tvl_usd.unwrap_or(0.0);
            let a_covers = a_uni >= req.order_size_usd * 5.0;
            let b_covers = b_uni >= req.order_size_usd * 5.0;
            b_covers
                .cmp(&a_covers)
                .then_with(|| (b_uni > 0.0).cmp(&(a_uni > 0.0)))
                .then_with(|| b_uni.total_cmp(&a_uni))
                .then_with(|| b.score.cmp(&a.score))
        });
        uniswap_routes
            .into_iter()
            .next()
            .or_else(|| decision.routes.iter().find(|r| chain_slug_to_id(&r.chain_id).is_some()))
    };

    let Some(selected_route) = chosen_route else {
        return Ok(json!({
            "as_of": Utc::now(),
            "ticker": underlying.ticker,
            "stock_name": underlying.name,
            "side": side,
            "executable_on_uniswap": false,
            "reason": "No active deployment on Uniswap-supported EVM chains (Base, Robinhood Chain, Ethereum, BSC).",
            "decision": decision,
            "quote": null,
            "citations": {
                "stock_url": stock_url(&state.site_url, &underlying.ticker),
                "trade_url": format!("{}/trade", state.site_url),
            }
        }));
    };

    let selected_dep = deployments
        .iter()
        .find(|d| d.id == selected_route.deployment_id)
        .ok_or_else(|| ApiError::new(anyhow::anyhow!("Selected deployment missing"), StatusCode::INTERNAL_SERVER_ERROR))?;
    let chain_id = chain_slug_to_id(&selected_dep.chain_id).ok_or_else(|| {
        ApiError::new(
            anyhow::anyhow!("Selected chain is not supported for Uniswap swaps"),
            StatusCode::BAD_REQUEST,
        )
    })?;

    let (quote_addr, quote_symbol, quote_decimals) =
        resolve_quote_token(chain_id, req.pay_token_symbol.as_deref()).ok_or_else(|| {
            ApiError::new(
                anyhow::anyhow!(
                    "Unsupported pay_token_symbol '{}' for chain {}",
                    req.pay_token_symbol.as_deref().unwrap_or(""),
                    selected_dep.chain_id
                ),
                StatusCode::BAD_REQUEST,
            )
        })?;
    let quote_addr_parsed = Address::from_str(&quote_addr).map_err(|_| {
        ApiError::new(
            anyhow::anyhow!("Invalid quote token address"),
            StatusCode::INTERNAL_SERVER_ERROR,
        )
    })?;

    let live_stock_price = selected_dep
        .reference_token_price_usd
        .or(selected_dep.largest_stable_price_usd)
        .or(selected_dep.largest_pool_price_usd)
        .filter(|p| p.is_finite() && *p > 0.0);

    let amount_in_human = resolve_input_amount_human(
        &side,
        chain_id,
        quote_addr_parsed,
        &quote_symbol,
        req.amount_human,
        req.order_size_usd,
        live_stock_price,
    )?;

    let stock_decimals = selected_dep.decimals.clamp(0, 18) as u8;
    let (token_in, token_in_symbol, token_in_decimals, token_out, token_out_symbol, token_out_decimals) =
        if side == "buy" {
            (
                quote_addr,
                quote_symbol,
                quote_decimals,
                selected_dep.contract_address.clone(),
                selected_dep.token_symbol.clone(),
                stock_decimals,
            )
        } else {
            (
                selected_dep.contract_address.clone(),
                selected_dep.token_symbol.clone(),
                stock_decimals,
                quote_addr,
                quote_symbol,
                quote_decimals,
            )
        };

    let amount_in_raw = decimal_to_raw_u256(amount_in_human, token_in_decimals).ok_or_else(|| {
        ApiError::new(
            anyhow::anyhow!("Invalid or zero input amount"),
            StatusCode::BAD_REQUEST,
        )
    })?;

    let quote_req = QuoteRequest {
        chain_id,
        token_in: token_in.clone(),
        token_out: token_out.clone(),
        token_in_decimals,
        token_out_decimals,
        amount_in_raw: amount_in_raw.to_string(),
        slippage_bps,
        wallet_address: req.wallet_address.clone(),
        routing_mode: req.routing_mode.clone(),
        pool_id: None,
    };

    // Propagate quote errors (4xx/5xx) instead of returning 200 OK so x402 never charges on failed quotes.
    let Json(quote) = get_uniswap_quote(State(state.clone()), Json(quote_req)).await?;
    let quote_json = serde_json::to_value(quote).unwrap_or(Value::Null);

    let t_url = trade_url(&state.site_url, &underlying.ticker, Some(selected_dep.id), None);
    let s_url = stock_url(&state.site_url, &underlying.ticker);

    Ok(json!({
        "as_of": Utc::now(),
        "ticker": underlying.ticker,
        "stock_name": underlying.name,
        "side": side,
        "executable_on_uniswap": true,
        "selected_venue": {
            "deployment_id": selected_dep.id,
            "chain_id": selected_dep.chain_id,
            "evm_chain_id": chain_id,
            "issuer_id": selected_dep.issuer_id,
            "issuer_name": selected_dep.issuer_name,
            "token_symbol": selected_dep.token_symbol,
            "contract_address": selected_dep.contract_address,
            "token_in": { "symbol": token_in_symbol, "address": token_in, "decimals": token_in_decimals },
            "token_out": { "symbol": token_out_symbol, "address": token_out, "decimals": token_out_decimals },
            "amount_in_raw": amount_in_raw.to_string(),
            "score": selected_route.score,
            "recommended_channel": selected_route.recommended_channel,
            "depth_rating": selected_route.depth_rating,
            "uniswap_reachable_stable_tvl_usd": selected_route.uniswap_reachable_stable_tvl_usd,
            "outside_uniswap_stable_tvl_usd": selected_route.outside_uniswap_stable_tvl_usd,
            "highlights": selected_route.highlights,
            "warnings": selected_route.warnings,
        },
        "quote": quote_json,
        "runner_up_venues": decision.routes.iter().filter(|r| r.deployment_id != selected_route.deployment_id).take(4).collect::<Vec<_>>(),
        "global_notes": decision.global_notes,
        "citations": {
            "stock_url": s_url,
            "trade_url": t_url,
        }
    }))
}

/// POST /api/v1/agent/route-and-quote (x402-gated)
pub async fn post_route_and_quote(
    State(state): State<AppState>,
    Json(req): Json<RouteAndQuoteRequest>,
) -> Result<Json<Value>, ApiError> {
    execute_route_and_quote(&state, req).await.map(Json)
}

#[derive(Debug, Deserialize)]
pub struct SwapPrepareRequest {
    pub chain_id: u64,
    pub token_in: String,
    pub token_out: String,
    pub token_in_decimals: u8,
    pub token_out_decimals: u8,
    pub amount_in_raw: String,
    #[serde(default = "default_slippage_bps")]
    pub slippage_bps: u32,
    pub wallet_address: String,
    #[serde(default = "default_routing_mode")]
    pub routing_mode: String,
    pub pool_id: Option<String>,
    pub ticker: Option<String>,
    pub deployment_id: Option<i64>,
    pub deadline_secs: Option<u64>,
}

pub async fn execute_swap_prepare(
    state: &AppState,
    req: SwapPrepareRequest,
) -> Result<Value, ApiError> {
    if req.wallet_address.trim().is_empty() {
        return Err(ApiError::new(
            anyhow::anyhow!("wallet_address is required for swap preparation"),
            StatusCode::BAD_REQUEST,
        ));
    }

    let slippage_bps = validate_slippage_bps(req.slippage_bps)?;

    let quote_req = QuoteRequest {
        chain_id: req.chain_id,
        token_in: req.token_in.clone(),
        token_out: req.token_out.clone(),
        token_in_decimals: req.token_in_decimals,
        token_out_decimals: req.token_out_decimals,
        amount_in_raw: req.amount_in_raw.clone(),
        slippage_bps,
        wallet_address: Some(req.wallet_address.clone()),
        routing_mode: req.routing_mode.clone(),
        pool_id: req.pool_id.clone(),
    };

    let Json(quote) = get_uniswap_quote(State(state.clone()), Json(quote_req)).await?;

    let unsigned_swap_tx = if let Some(tx) = quote.trading_api_swap.clone() {
        tx
    } else if quote.source == "trading_api" {
        let Some(trading_quote) = quote.trading_api_quote.clone() else {
            return Err(ApiError::new(
                anyhow::anyhow!("Missing Trading API quote payload"),
                StatusCode::BAD_GATEWAY,
            ));
        };
        let Json(tx) = build_uniswap_swap(
            State(state.clone()),
            Json(BuildSwapRequest::TradingApi {
                chain_id: req.chain_id,
                quote: trading_quote,
                permit_data: None,
                signature: None,
            }),
        )
        .await?;
        tx
    } else {
        let Some(direct_route) = quote.direct_route.clone() else {
            return Err(ApiError::new(
                anyhow::anyhow!("Quote did not contain a buildable direct route"),
                StatusCode::BAD_GATEWAY,
            ));
        };
        let Json(tx) = build_uniswap_swap(
            State(state.clone()),
            Json(BuildSwapRequest::OnchainDirect {
                chain_id: req.chain_id,
                token_in: quote.token_in.clone(),
                token_out: quote.token_out.clone(),
                direct_route,
                amount_in_raw: quote.amount_in_raw.clone(),
                min_amount_out_raw: quote.min_amount_out_raw.clone(),
                deadline_secs: req.deadline_secs,
                permit2_signed: None,
            }),
        )
        .await?;
        tx
    };

    let approval_step = quote.approval.as_ref().and_then(|a| {
        a.erc20_approval_tx.as_ref().map(|tx| {
            let is_reset = a.erc20_allowance_permit2_raw != "0";
            json!({
                "required": true,
                "action": if is_reset { "reset_allowance_to_zero" } else { "approve_exact_amount" },
                "spender": a.permit2,
                "current_allowance_raw": a.erc20_allowance_permit2_raw,
                "tx": tx,
                "note": if is_reset {
                    "Existing non-zero ERC-20 allowance is insufficient; reset to 0 first for USDT-style compatibility, then re-prepare to approve the exact trade amount."
                } else {
                    "Exact-amount ERC-20 approval to Permit2 (never unlimited)."
                }
            })
        })
    });

    let permit2_step = quote.permit_data.as_ref().map(|pd| {
        let onchain_approve_tx = (|| {
            let token_addr = Address::from_str(&quote.token_in).ok()?;
            let router_addr = Address::from_str(&quote.universal_router).ok()?;
            let amount_u256 = U256::from_str(&quote.amount_in_raw).ok()?;
            let expiration = pd
                .pointer("/values/details/expiration")
                .and_then(Value::as_u64)
                .unwrap_or_else(|| {
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_secs()
                        .saturating_add(20 * 60)
                });
            build_permit2_approve_tx(
                quote.chain_id,
                token_addr,
                router_addr,
                amount_u256,
                expiration,
            )
            .ok()
        })();

        let instructions = if quote.source == "trading_api" {
            "Option A (no re-encoding): sign and broadcast approval_step.tx (if present), then permit2_step.onchain_approve_tx, then swap_tx. Option B (gasless Permit2): sign permit2_step.typed_data locally and call POST /api/v1/uniswap/swap with the Trading API quote + permit signature."
        } else {
            "Option A (recommended for autonomous wallets, zero ABI re-encoding): sign and broadcast approval_step.tx (if present), then permit2_step.onchain_approve_tx (exact-amount 20-min Permit2.approve), then swap_tx. Option B (single-tx gasless Permit2): sign permit2_step.typed_data locally and prepend command 0x0a (PERMIT2_PERMIT) to UniversalRouter execute() locally."
        };

        json!({
            "required": true,
            "scope": "exact_amount_20_min",
            "spender": quote.universal_router,
            "verifying_contract": quote.permit2,
            "onchain_approve_tx": onchain_approve_tx,
            "typed_data": pd,
            "signing_instructions": instructions,
        })
    });

    let web_fallback_url = match req.ticker.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(t) => trade_url(&state.site_url, t, req.deployment_id, req.pool_id.as_deref()),
        None => format!("{}/trade", state.site_url),
    };

    Ok(json!({
        "as_of": Utc::now(),
        "non_custodial": true,
        "chain_id": quote.chain_id,
        "source": quote.source,
        "route_label": quote.route_label,
        "approval_step": approval_step,
        "permit2_step": permit2_step,
        "swap_tx": unsigned_swap_tx,
        "safety_invariants": {
            "verified_universal_router": quote.universal_router,
            "universal_router_version": quote.universal_router_version,
            "permit2": quote.permit2,
            "token_in": quote.token_in,
            "token_out": quote.token_out,
            "amount_in_raw": quote.amount_in_raw,
            "expected_out_net_raw": quote.amount_out_raw,
            "min_amount_out_net_raw": quote.min_amount_out_raw,
            "slippage_bps": quote.slippage_bps,
            "execution_price_usd": quote.execution_price_usd,
            "reference_price_usd": quote.reference_price_usd,
            "price_vs_reference_bps": quote.price_vs_reference_bps,
            "interface_fee": quote.interface_fee,
        },
        "citations": {
            "trade_url": web_fallback_url,
            "stock_url": req.ticker.as_deref().map(|t| stock_url(&state.site_url, t)),
        }
    }))
}

/// POST /api/v1/agent/swap/prepare (x402-gated)
pub async fn post_swap_prepare(
    State(state): State<AppState>,
    Json(req): Json<SwapPrepareRequest>,
) -> Result<Json<Value>, ApiError> {
    execute_swap_prepare(&state, req).await.map(Json)
}

#[derive(Debug, Deserialize)]
pub struct PortfolioAllocationInput {
    pub ticker: String,
    pub amount_usd: Option<f64>,
    pub weight_pct: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct PortfolioPlanRequest {
    pub allocations: Vec<PortfolioAllocationInput>,
    #[serde(default = "default_portfolio_total")]
    pub total_order_usd: f64,
    #[serde(default)]
    pub prefer_no_kyc: bool,
    #[serde(default = "default_any")]
    pub dividend_pref: String,
    #[serde(default = "default_non_us")]
    pub jurisdiction: String,
    pub preferred_chain: Option<String>,
}

fn default_portfolio_total() -> f64 {
    10_000.0
}

fn normalize_portfolio_allocations(
    allocations: &[PortfolioAllocationInput],
    total_order_usd: f64,
) -> Result<Vec<(String, f64)>, ApiError> {
    if allocations.is_empty() || allocations.len() > 25 {
        return Err(ApiError::new(
            anyhow::anyhow!("allocations must contain between 1 and 25 tickers"),
            StatusCode::BAD_REQUEST,
        ));
    }
    if !total_order_usd.is_finite() || total_order_usd <= 0.0 {
        return Err(ApiError::new(
            anyhow::anyhow!("total_order_usd must be a positive number"),
            StatusCode::BAD_REQUEST,
        ));
    }

    let mut seen = HashSet::new();
    let mut unique: Vec<(String, Option<f64>, Option<f64>)> = Vec::new();
    for a in allocations {
        if let Some(amt) = a.amount_usd {
            if !amt.is_finite() || amt <= 0.0 {
                return Err(ApiError::new(
                    anyhow::anyhow!("allocation amount_usd must be a positive finite number"),
                    StatusCode::BAD_REQUEST,
                ));
            }
        }
        if let Some(w) = a.weight_pct {
            if !w.is_finite() || w <= 0.0 || w > 100.0 {
                return Err(ApiError::new(
                    anyhow::anyhow!("allocation weight_pct must be between 0 and 100"),
                    StatusCode::BAD_REQUEST,
                ));
            }
        }
        let t = a.ticker.trim().to_uppercase();
        if t.is_empty() {
            continue;
        }
        if seen.insert(t.clone()) {
            unique.push((t, a.amount_usd, a.weight_pct));
        }
    }

    if unique.is_empty() {
        return Err(ApiError::new(
            anyhow::anyhow!("allocations must contain at least one non-empty ticker"),
            StatusCode::BAD_REQUEST,
        ));
    }

    let equal_share = total_order_usd / (unique.len() as f64);
    let normalized = unique
        .into_iter()
        .map(|(t, amt, w)| {
            let usd = if let Some(explicit) = amt {
                explicit
            } else if let Some(weight) = w {
                total_order_usd * (weight / 100.0)
            } else {
                equal_share
            };
            (t, usd)
        })
        .collect();

    Ok(normalized)
}

pub async fn execute_portfolio_plan(
    state: &AppState,
    req: PortfolioPlanRequest,
) -> Result<Value, ApiError> {
    let normalized = normalize_portfolio_allocations(&req.allocations, req.total_order_usd)?;

    let tickers: Vec<String> = normalized.iter().map(|(t, _)| t.clone()).collect();
    let (basket_items, all_dep_rows, active_chains, all_issuers) = tokio::try_join!(
        repo::fetch_stocks_by_tickers(&state.pool, &tickers),
        repo::fetch_deployments_for_tickers(&state.pool, &tickers),
        repo::list_active_chain_names(&state.pool),
        repo::list_issuers(&state.pool),
    )?;

    let all_dep_ids: Vec<i64> = all_dep_rows.iter().map(|(_, d)| d.id).collect();
    let all_pools = if all_dep_ids.is_empty() {
        Vec::new()
    } else {
        repo::fetch_pools_for_deployments(&state.pool, &all_dep_ids).await?
    };

    let mut deps_by_ticker: HashMap<String, Vec<TokenDeploymentView>> = HashMap::new();
    for (_, d) in all_dep_rows {
        deps_by_ticker.entry(d.ticker.clone()).or_default().push(d);
    }

    let mut pools_by_dep: HashMap<i64, Vec<DexPoolView>> = HashMap::new();
    for p in all_pools {
        for &dep_id in &p.matched_deployment_ids {
            pools_by_dep.entry(dep_id).or_default().push(p.clone());
        }
    }

    let issuers_map: HashMap<String, IssuerRecord> = all_issuers
        .into_iter()
        .map(|i| (i.id.clone(), i))
        .collect();
    let by_ticker: HashMap<String, _> = basket_items
        .into_iter()
        .map(|i| (i.ticker.clone(), i))
        .collect();

    let pref_chain = req
        .preferred_chain
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    let mut missing = Vec::new();
    let mut per_stock_plans = Vec::new();

    for (ticker, alloc_usd) in &normalized {
        if !by_ticker.contains_key(ticker) {
            missing.push(ticker.clone());
            continue;
        }
        let deployments = deps_by_ticker.remove(ticker).unwrap_or_default();
        let mut seen_pool_ids = HashSet::new();
        let pools: Vec<DexPoolView> = deployments
            .iter()
            .filter_map(|d| pools_by_dep.get(&d.id))
            .flatten()
            .filter(|p| seen_pool_ids.insert(p.id))
            .cloned()
            .collect();
        let d_query = DecisionQuery {
            order_size_usd: *alloc_usd,
            prefer_no_kyc: req.prefer_no_kyc,
            dividend_pref: req.dividend_pref.clone(),
            jurisdiction: req.jurisdiction.clone(),
        };
        let decision = evaluate_routes(ticker, &d_query, &deployments, &pools, &issuers_map);
        let pref_match = pref_chain.as_deref().and_then(|pc| {
            decision
                .routes
                .iter()
                .find(|r| r.chain_id.eq_ignore_ascii_case(pc))
        });
        let preferred_chain_matched = pref_chain.is_none() || pref_match.is_some();
        let chosen = pref_match.or(decision.top_recommendation.as_ref());
        let preferred_chain_warning = if !preferred_chain_matched {
            pref_chain.as_ref().map(|pc| {
                format!(
                    "Requested preferred_chain '{pc}' has no route for {ticker}; fell back to top recommendation."
                )
            })
        } else {
            None
        };

        per_stock_plans.push(json!({
            "ticker": ticker,
            "allocation_usd": alloc_usd,
            "preferred_chain_matched": preferred_chain_matched,
            "preferred_chain_warning": preferred_chain_warning,
            "recommended": chosen,
            "stock_url": stock_url(&state.site_url, ticker),
            "trade_url": chosen.and_then(|r| {
                chain_slug_to_id(&r.chain_id)
                    .map(|_| trade_url(&state.site_url, ticker, Some(r.deployment_id), None))
            }),
        }));
    }

    // Rank single-chain coverage across every active chain
    let mut chain_rankings = Vec::new();
    for (cid, cname) in active_chains {
        let covered = tickers
            .iter()
            .filter(|t| by_ticker.get(*t).is_some_and(|s| s.by_chain.contains_key(&cid)))
            .count();
        if covered == 0 {
            continue;
        }
        let liquid = tickers
            .iter()
            .filter(|t| {
                by_ticker
                    .get(*t)
                    .and_then(|s| s.by_chain.get(&cid))
                    .is_some_and(|c| c.best_provider_pools > 0)
            })
            .count();
        let total_tvl: f64 = tickers
            .iter()
            .filter_map(|t| {
                by_ticker
                    .get(t)
                    .and_then(|s| s.by_chain.get(&cid))
                    .map(|c| c.best_provider_tvl_usd)
            })
            .sum();
        let weakest_pool: Option<f64> = tickers
            .iter()
            .filter_map(|t| {
                by_ticker
                    .get(t)
                    .and_then(|s| s.by_chain.get(&cid))
                    .and_then(|c| c.best_provider_largest_pool_tvl_usd)
            })
            .reduce(f64::min);

        chain_rankings.push(json!({
            "chain_id": cid,
            "chain_name": cname,
            "covered_count": covered,
            "requested_count": tickers.len(),
            "liquid_count": liquid,
            "uniswap_supported": chain_slug_to_id(&cid).is_some(),
            "total_best_provider_tvl_usd": total_tvl,
            "weakest_pool_tvl_usd": weakest_pool,
        }));
    }
    chain_rankings.sort_by(|a, b| {
        b["covered_count"]
            .as_u64()
            .cmp(&a["covered_count"].as_u64())
            .then_with(|| b["liquid_count"].as_u64().cmp(&a["liquid_count"].as_u64()))
            .then_with(|| {
                b["total_best_provider_tvl_usd"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .total_cmp(&a["total_best_provider_tvl_usd"].as_f64().unwrap_or(0.0))
            })
    });

    let top_chain_ids: Vec<String> = chain_rankings
        .iter()
        .filter_map(|c| c["chain_id"].as_str().map(str::to_string))
        .take(5)
        .collect();

    Ok(json!({
        "as_of": Utc::now(),
        "requested_tickers": tickers,
        "missing_tickers": missing,
        "total_planned_usd": normalized.iter().filter(|(t, _)| !missing.contains(t)).map(|(_, u)| *u).sum::<f64>(),
        "best_single_chains": chain_rankings,
        "per_stock_plan": per_stock_plans,
        "citations": {
            "compare_url": compare_chains_url(&state.site_url, &top_chain_ids),
            "trade_url": format!("{}/trade", state.site_url),
        }
    }))
}

/// POST /api/v1/agent/portfolio/plan (x402-gated)
pub async fn post_portfolio_plan(
    State(state): State<AppState>,
    Json(req): Json<PortfolioPlanRequest>,
) -> Result<Json<Value>, ApiError> {
    execute_portfolio_plan(&state, req).await.map(Json)
}

#[derive(Debug, Deserialize)]
pub struct ScreenerQuery {
    pub q: Option<String>,
    pub chain: Option<String>,
    pub issuer: Option<String>,
    pub dividend_mode: Option<String>,
    #[serde(default)]
    pub only_with_liquidity: bool,
    pub min_tvl: Option<f64>,
    #[serde(default = "default_screener_sort")]
    pub sort: String,
    #[serde(default = "default_screener_order")]
    pub order: String,
    #[serde(default = "default_screener_page")]
    pub page: usize,
    #[serde(default = "default_screener_limit")]
    pub limit: usize,
}

fn default_screener_sort() -> String {
    "tvl".to_string()
}
fn default_screener_order() -> String {
    "desc".to_string()
}
fn default_screener_page() -> usize {
    1
}
fn default_screener_limit() -> usize {
    100
}

pub async fn execute_screener(
    state: &AppState,
    params: &ScreenerQuery,
) -> Result<Value, ApiError> {
    let normalize = |v: &Option<String>| {
        v.as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase)
    };
    let search = normalize(&params.q);
    let chain = normalize(&params.chain);
    let issuer = normalize(&params.issuer);
    let dividend_mode = normalize(&params.dividend_mode);
    if params
        .min_tvl
        .is_some_and(|v| !v.is_finite() || v < 0.0)
    {
        return Err(ApiError::new(
            anyhow::anyhow!("min_tvl must be a finite nonnegative number"),
            StatusCode::BAD_REQUEST,
        ));
    }
    let limit = params.limit.clamp(1, 500);
    let page = params.page.max(1);
    let offset = i64::try_from((page - 1).saturating_mul(limit)).unwrap_or(i64::MAX);

    let (total, items) = repo::fetch_stock_page(
        &state.pool,
        repo::StockPageFilters {
            search: search.as_deref(),
            tickers: None,
            chain: chain.as_deref(),
            issuer: issuer.as_deref(),
            dividend_mode: dividend_mode.as_deref(),
            only_multi_chain: false,
            only_with_liquidity: params.only_with_liquidity,
            min_tvl: params.min_tvl,
            sort: &params.sort,
            descending: !params.order.eq_ignore_ascii_case("asc"),
            limit: limit as i64,
            offset,
        },
    )
    .await?;

    let enriched: Vec<Value> = items
        .into_iter()
        .map(|item| {
            let s_url = stock_url(&state.site_url, &item.ticker);
            let t_url = item
                .venues
                .iter()
                .find(|v| chain_slug_to_id(&v.chain_id).is_some())
                .map(|_| trade_url(&state.site_url, &item.ticker, None, None));
            let mut val = serde_json::to_value(&item).unwrap_or(Value::Null);
            if let Some(obj) = val.as_object_mut() {
                obj.insert("stock_url".to_string(), Value::String(s_url));
                obj.insert(
                    "trade_url".to_string(),
                    t_url.map(Value::String).unwrap_or(Value::Null),
                );
            }
            val
        })
        .collect();

    Ok(json!({
        "as_of": Utc::now(),
        "total": total,
        "page": page,
        "limit": limit,
        "items": enriched,
        "citations": {
            "explorer_url": format!("{}/", state.site_url),
        }
    }))
}

/// GET /api/v1/agent/screener (x402-gated)
pub async fn get_agent_screener(
    State(state): State<AppState>,
    Query(params): Query<ScreenerQuery>,
) -> Result<Json<Value>, ApiError> {
    execute_screener(&state, &params).await.map(Json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use domain::UnderlyingRecord;

    fn sample_deployment(
        ticker: &str,
        chain_id: &str,
        ref_price: f64,
        spot_price: f64,
        tvl: f64,
    ) -> (UnderlyingRecord, TokenDeploymentView) {
        let u = UnderlyingRecord {
            id: 1,
            ticker: ticker.to_string(),
            name: format!("{ticker} Corp"),
            isin: None,
            instrument_type: "Stock".to_string(),
            sector: None,
            description: None,
            logo_url: None,
        };
        let mut d = TokenDeploymentView {
            id: 1,
            underlying_id: 1,
            ticker: ticker.to_string(),
            chain_id: chain_id.to_string(),
            chain_name: chain_id.to_string(),
            chain_explorer_base_url: "https://basescan.org".to_string(),
            canonical_stablecoin_symbol: "USDC".to_string(),
            issuer_id: "coinbase".to_string(),
            issuer_name: "Coinbase".to_string(),
            contract_address: "0x2222222222222222222222222222222222222222".to_string(),
            wrapper_address: None,
            is_wrapped: false,
            token_symbol: format!("{ticker}c"),
            token_name: format!("{ticker} Token"),
            decimals: 18,
            dividend_mode: "erc8056_reinvest".to_string(),
            dividend_chip_label: "Auto-Reinvest".to_string(),
            status: "active".to_string(),
            redeem_paused: Some(false),
            is_trading_halted: Some(false),
            trading_capabilities: None,
            first_mint_date: None,
            catalog_source_url: String::new(),
            raw_total_supply: Some(1_000.0),
            ui_multiplier: 1.0,
            pending_multiplier: None,
            multiplier_effective_at: None,
            onchain_synced_at: None,
            nav_price_usd: Some(ref_price),
            nav_updated_at: None,
            underlying_bid_usd: None,
            underlying_ask_usd: None,
            token_bid_usd: None,
            token_ask_usd: None,
            underlying_daily_volume_shares: None,
            primary_mint_burn_usd_24h: None,
            primary_mint_burn_tokens_24h: None,
            reference_price_updated_at: None,
            observed_pool_count: 1,
            stable_pool_count: 1,
            is_dex_truncated: false,
            all_tvl_usd: tvl,
            stable_tvl_usd: tvl,
            all_volume_24h_usd: tvl * 0.5,
            stable_volume_24h_usd: tvl * 0.5,
            largest_pool_tvl_usd: Some(tvl),
            largest_pool_volume_24h_usd: Some(tvl * 0.5),
            largest_pool_dex: Some("uniswap".to_string()),
            largest_pool_quote: Some("USDC".to_string()),
            largest_pool_price_usd: Some(spot_price),
            largest_pool_pair_url: None,
            largest_stable_tvl_usd: Some(tvl),
            largest_stable_volume_24h_usd: Some(tvl * 0.5),
            largest_stable_dex: Some("uniswap".to_string()),
            largest_stable_quote: Some("USDC".to_string()),
            largest_stable_price_usd: Some(spot_price),
            largest_stable_pair_url: None,
            dex_synced_at: None,
            reference_token_price_usd: None,
            implied_market_cap_usd: None,
            price_vs_reference_bps: None,
        };
        d.compute_derived_metrics();
        (u, d)
    }

    #[test]
    fn dislocation_filter_computes_discount_and_premium_bps_accurately() {
        let rows = vec![
            sample_deployment("NVDA", "base", 100.0, 98.5, 500_000.0), // -150 bps discount
            sample_deployment("AAPL", "hedera", 200.0, 206.0, 50_000.0), // +300 bps premium
            sample_deployment("TINY", "base", 100.0, 90.0, 500.0), // filtered out by min_tvl
        ];
        let q = DislocationsQuery {
            min_abs_bps: 100.0,
            min_tvl_usd: 1_000.0,
            chain: None,
            issuer: None,
            direction: "both".to_string(),
            limit: 10,
        };
        let ranked = filter_and_rank_dislocations(rows, &q, "https://stocks.0nchain.dev");
        assert_eq!(ranked.len(), 2);
        assert_eq!(ranked[0].ticker, "AAPL");
        assert_eq!(ranked[0].direction, "premium");
        assert!((ranked[0].spread_bps - 300.0).abs() < 1e-6);
        assert!(!ranked[0].uniswap_supported);
        assert_eq!(ranked[1].ticker, "NVDA");
        assert_eq!(ranked[1].direction, "discount");
        assert!((ranked[1].spread_bps + 150.0).abs() < 1e-6);
        assert!(ranked[1].uniswap_supported);
        assert_eq!(
            ranked[1].trade_url.as_deref(),
            Some("https://stocks.0nchain.dev/trade?ticker=NVDA&deploymentId=1")
        );
    }

    #[test]
    fn decimal_to_raw_u256_converts_without_float_overflow() {
        assert_eq!(decimal_to_raw_u256(100.5, 6), Some(U256::from(100_500_000u64)));
        assert_eq!(decimal_to_raw_u256(0.0, 6), None);
        assert_eq!(decimal_to_raw_u256(-1.0, 6), None);
    }

    #[test]
    fn quote_amount_and_slippage_reject_unsafe_defaults() {
        // Strict slippage bounds (never silently clamp)
        assert!(validate_slippage_bps(0).is_err());
        assert!(validate_slippage_bps(4).is_err());
        assert!(validate_slippage_bps(2_501).is_err());
        assert_eq!(validate_slippage_bps(50).unwrap(), 50);

        // Buying with native ETH (non-USD) without amount_human MUST fail rather than quoting 1000 ETH
        let eth_err = resolve_input_amount_human("buy", 8453, Address::ZERO, "ETH", None, 1_000.0, Some(130.0));
        assert!(eth_err.is_err());

        // Buying with Base USDC without amount_human uses order_size_usd
        let usdc = Address::from_str("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913").unwrap();
        assert_eq!(
            resolve_input_amount_human("buy", 8453, usdc, "USDC", None, 1_000.0, Some(130.0)).unwrap(),
            1_000.0
        );

        // Buying with ETH WITH explicit amount_human succeeds
        assert_eq!(
            resolve_input_amount_human("buy", 8453, Address::ZERO, "ETH", Some(0.25), 1_000.0, None).unwrap(),
            0.25
        );

        // Selling without live price and without amount_human MUST fail instead of fabricating $100
        assert!(resolve_input_amount_human("sell", 8453, usdc, "USDC", None, 1_000.0, None).is_err());
        assert_eq!(
            resolve_input_amount_human("sell", 8453, usdc, "USDC", None, 1_000.0, Some(200.0)).unwrap(),
            5.0
        );
    }

    #[test]
    fn portfolio_allocation_normalizer_rejects_empty_and_preserves_total_on_dupes() {
        // Whitespace-only tickers MUST return 400 (never charge x402 for empty output)
        let blank = vec![PortfolioAllocationInput {
            ticker: "   ".to_string(),
            amount_usd: None,
            weight_pct: None,
        }];
        assert!(normalize_portfolio_allocations(&blank, 10_000.0).is_err());

        // Negative weight_pct MUST fail with 400
        let neg = vec![PortfolioAllocationInput {
            ticker: "NVDA".to_string(),
            amount_usd: None,
            weight_pct: Some(-10.0),
        }];
        assert!(normalize_portfolio_allocations(&neg, 10_000.0).is_err());

        // Duplicate tickers deduplicate BEFORE dividing equal_share
        let dupes = vec![
            PortfolioAllocationInput { ticker: "nvda".to_string(), amount_usd: None, weight_pct: None },
            PortfolioAllocationInput { ticker: "NVDA ".to_string(), amount_usd: None, weight_pct: None },
        ];
        let res = normalize_portfolio_allocations(&dupes, 10_000.0).unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].0, "NVDA");
        assert!((res[0].1 - 10_000.0).abs() < 1e-6);

        // Citation URLs percent-encode special characters and match /compare?chains=...
        assert_eq!(
            compare_chains_url(
                "https://stocks.0nchain.dev",
                &["robinhood".to_string(), "solana&evil=1".to_string()]
            ),
            "https://stocks.0nchain.dev/compare?chains=robinhood,solana%26evil%3D1"
        );
        assert_eq!(
            compare_chains_url("https://stocks.0nchain.dev", &["base".to_string()]),
            "https://stocks.0nchain.dev/compare"
        );
    }
}
