use crate::handlers::ApiError;
use crate::repo;
use crate::state::AppState;
use alloy_primitives::{Address, U256, aliases::U160};
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use rpc::{
    DirectRouteSpec, EncodedSwapTx, FeeSide, OnchainApprovalState, PermitSingleSigned,
    QuoteCandidate, SwapFeeDirective, all_uniswap_chain_configs, apply_slippage_bps,
    build_universal_router_tx, check_onchain_approvals, choose_fee_side, compute_fee_bps,
    is_known_usd_stable, quote_best_onchain, u256_to_f64, uniswap_chain_config, PERMIT2_ADDRESS,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::str::FromStr;
use std::time::{SystemTime, UNIX_EPOCH};
use tracing::warn;

const FALLBACK_QUOTE_SWAPPER: &str = "0x000000000000000000000000000000000000dEaD";

fn parse_address(raw: &str, field: &str) -> Result<Address, ApiError> {
    Address::from_str(raw.trim()).map_err(|_| {
        ApiError::new(
            anyhow::anyhow!("Invalid EVM address for '{field}'"),
            StatusCode::BAD_REQUEST,
        )
    })
}

fn parse_u256(raw: &str, field: &str) -> Result<U256, ApiError> {
    U256::from_str(raw.trim()).map_err(|_| {
        ApiError::new(
            anyhow::anyhow!("Invalid unsigned integer for '{field}'"),
            StatusCode::BAD_REQUEST,
        )
    })
}

/// GET /api/v1/uniswap/config
/// Returns Uniswap Trading API status, interface fee config (default 1 bps = 0.01%),
/// and official verified v2/v3/v4/UniversalRouter/Permit2 addresses.
pub async fn get_uniswap_config(
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({
        "trading_api_enabled": state.uniswap.is_enabled(),
        "universal_router_version": "2.1.2",
        "permit2": format!("{PERMIT2_ADDRESS:#x}"),
        "interface_fee_bps": state.swap_fee.bps,
        "interface_fee_active": state.swap_fee.is_active(),
        "interface_fee_recipient": state.swap_fee.recipient.map(|a| format!("{a:#x}")),
        "chains": all_uniswap_chain_configs(),
    })))
}

#[derive(Debug, Deserialize)]
pub struct CheckApprovalRequest {
    pub chain_id: u64,
    pub wallet_address: String,
    pub token_in: String,
    pub amount_in_raw: String,
    pub token_out: Option<String>,
}

/// POST /api/v1/uniswap/check-approval
/// Checks ERC-20 Permit2 allowance + Permit2 UniversalRouter allowance + token balance via Multicall3.
pub async fn check_approval(
    State(state): State<AppState>,
    Json(req): Json<CheckApprovalRequest>,
) -> Result<Json<OnchainApprovalState>, ApiError> {
    if uniswap_chain_config(req.chain_id).is_none() {
        return Err(ApiError::new(
            anyhow::anyhow!("Unsupported Uniswap chain ID {}", req.chain_id),
            StatusCode::BAD_REQUEST,
        ));
    }
    let wallet = parse_address(&req.wallet_address, "wallet_address")?;
    let token_in = parse_address(&req.token_in, "token_in")?;
    let amount_in = parse_u256(&req.amount_in_raw, "amount_in_raw")?;

    let state_out =
        check_onchain_approvals(&state.rpc, req.chain_id, wallet, token_in, amount_in)
            .await
            .map_err(|err| ApiError::new(err, StatusCode::BAD_GATEWAY))?;

    Ok(Json(state_out))
}

#[derive(Debug, Deserialize)]
pub struct QuoteRequest {
    pub chain_id: u64,
    pub token_in: String,
    pub token_out: String,
    pub token_in_decimals: u8,
    pub token_out_decimals: u8,
    pub amount_in_raw: String,
    #[serde(default = "default_slippage_bps")]
    pub slippage_bps: u32,
    pub wallet_address: Option<String>,
    /// "auto" (default: Trading API if configured, else on-chain V4/V3/V2),
    /// "trading_api", or "onchain_direct"
    #[serde(default = "default_routing_mode")]
    pub routing_mode: String,
    /// Optional observed Uniswap v4 poolId or v3 pair address to quote directly.
    pub pool_id: Option<String>,
}

fn default_slippage_bps() -> u32 {
    50
}

fn default_routing_mode() -> String {
    "auto".to_string()
}

#[derive(Debug, Serialize)]
pub struct InterfaceFeeInfo {
    pub bps: u32,
    pub active: bool,
    pub side: FeeSide,
    pub token: String,
    pub amount_raw: String,
    pub amount_human: f64,
    pub recipient: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct UniswapQuoteResponse {
    pub source: String,
    pub routing: String,
    pub route_label: String,
    pub chain_id: u64,
    pub token_in: String,
    pub token_out: String,
    pub amount_in_raw: String,
    pub amount_out_raw: String,
    pub min_amount_out_raw: String,
    pub amount_in_human: f64,
    pub amount_out_human: f64,
    pub execution_price_usd: Option<f64>,
    pub reference_price_usd: Option<f64>,
    pub price_vs_reference_bps: Option<f64>,
    pub slippage_bps: u32,
    pub interface_fee: InterfaceFeeInfo,
    pub gas_estimate: Option<u64>,
    pub gas_fee_usd: Option<f64>,
    pub price_impact_pct: Option<f64>,
    pub fee_pips: Option<u32>,
    pub fee_is_dynamic: bool,
    pub pool_id: Option<String>,
    pub hooks: Option<String>,
    pub universal_router: String,
    pub universal_router_version: String,
    pub permit2: String,
    pub trading_api_enabled: bool,
    pub fallback_reason: Option<String>,
    pub approval: Option<OnchainApprovalState>,
    pub permit_data: Option<Value>,
    pub candidates: Vec<QuoteCandidate>,
    pub direct_route: Option<DirectRouteSpec>,
    pub trading_api_quote: Option<Value>,
    pub trading_api_swap: Option<EncodedSwapTx>,
}

// The compatibility output is gross. With fees, only the swapper's
// aggregated output describes the amount and floor delivered to the wallet.
fn trading_output(resp: &Value, wallet: &str, token: &str, fee: Option<(Address, u32)>)
    -> Option<(U256, U256, U256)>
{
    let q = resp.get("quote")?;
    let parse = |v: &Value, key: &str| U256::from_str(v.get(key)?.as_str()?).ok();
    let matches = |v: &Value, key: &str, value: &str| {
        v.get(key).and_then(Value::as_str).is_some_and(|s| s.eq_ignore_ascii_case(value))
    };
    if let Some(outputs) = q.get("aggregatedOutputs").and_then(Value::as_array).filter(|v| !v.is_empty()) {
        match fee {
            Some((recipient, bps)) => {
                if outputs.len() != 2 {
                    return None;
                }
                let fee_recipient = format!("{recipient:#x}");
                let is_fee = |item: &Value| {
                    matches(item, "recipient", &fee_recipient)
                        && matches(item, "token", token)
                        && item
                            .get("bps")
                            .or_else(|| item.get("bips"))
                            .and_then(Value::as_u64)
                            == Some(u64::from(bps))
                };
                let fee_idx = outputs.iter().position(is_fee)?;
                let user = outputs.get(1 - fee_idx)?;
                if !matches(user, "recipient", wallet) || !matches(user, "token", token) {
                    return None;
                }
                return Some((
                    parse(user, "amount")?,
                    parse(user, "minAmount")?,
                    parse(&outputs[fee_idx], "amount")?,
                ));
            }
            None => {
                if outputs.len() != 1 {
                    return None;
                }
                let user = outputs.first()?;
                if !matches(user, "recipient", wallet) || !matches(user, "token", token) {
                    return None;
                }
                return Some((parse(user, "amount")?, parse(user, "minAmount")?, U256::ZERO));
            }
        }
    }
    let output = q.get("output")?;
    if fee.is_some() || !matches(output, "token", token) || !matches(output, "recipient", wallet) {
        return None;
    }
    Some((parse(output, "amount")?, parse(output, "minimumAmount")?, U256::ZERO))
}

fn compute_price_diagnostics(
    chain_id: u64,
    token_in: Address,
    token_out: Address,
    amount_in_human: f64,
    amount_out_human: f64,
    ref_price_in: Option<f64>,
    ref_price_out: Option<f64>,
) -> (Option<f64>, Option<f64>, Option<f64>) {
    if amount_in_human <= 0.0 || amount_out_human <= 0.0 {
        return (None, None, None);
    }

    // Buying stock with USD stablecoin -> execution price per stock = stable_in / stock_out
    if is_known_usd_stable(chain_id, token_in) {
        let exec = amount_in_human / amount_out_human;
        let bps = ref_price_out
            .filter(|&r| r > 0.0)
            .map(|r| ((exec - r) / r) * 10_000.0);
        return (Some(exec), ref_price_out, bps);
    }

    // Selling stock for USD stablecoin -> execution price per stock = stable_out / stock_in
    if is_known_usd_stable(chain_id, token_out) {
        let exec = amount_out_human / amount_in_human;
        let bps = ref_price_in
            .filter(|&r| r > 0.0)
            .map(|r| ((exec - r) / r) * 10_000.0);
        return (Some(exec), ref_price_in, bps);
    }

    (None, ref_price_out.or(ref_price_in), None)
}

/// POST /api/v1/uniswap/quote
/// Hybrid Uniswap quote engine with transparent 1 bps (0.01%) interface fee support:
/// 1. Uses official Uniswap Trading API (/v1/quote) when UNISWAP_API_KEY is configured and mode != onchain_direct.
/// 2. Automatically quotes on-chain across Uniswap v4 (PositionManager.poolKeys + StateView + V4Quoter),
///    Uniswap v3 (QuoterV2 1-hop & 2-hop), and Uniswap v2 (Router02) with zero API key required.
pub async fn get_uniswap_quote(
    State(state): State<AppState>,
    Json(req): Json<QuoteRequest>,
) -> Result<Json<UniswapQuoteResponse>, ApiError> {
    let cfg = uniswap_chain_config(req.chain_id).ok_or_else(|| {
        ApiError::new(
            anyhow::anyhow!("Uniswap swaps are not supported on chain ID {}", req.chain_id),
            StatusCode::BAD_REQUEST,
        )
    })?;
    let token_in = parse_address(&req.token_in, "token_in")?;
    let token_out = parse_address(&req.token_out, "token_out")?;
    let amount_in = parse_u256(&req.amount_in_raw, "amount_in_raw")?;
    if amount_in.is_zero() {
        return Err(ApiError::new(
            anyhow::anyhow!("Swap input amount must be greater than zero"),
            StatusCode::BAD_REQUEST,
        ));
    }
    if !token_in.is_zero() && amount_in > U256::from(U160::MAX) {
        return Err(ApiError::new(
            anyhow::anyhow!("ERC-20 swap input exceeds Permit2 uint160 maximum"),
            StatusCode::BAD_REQUEST,
        ));
    }
    if token_in == token_out {
        return Err(ApiError::new(
            anyhow::anyhow!("Input and output tokens must be different"),
            StatusCode::BAD_REQUEST,
        ));
    }
    if req.slippage_bps > 5_000 {
        return Err(ApiError::new(
            anyhow::anyhow!("Slippage tolerance cannot exceed 5000 bps (50%)"),
            StatusCode::BAD_REQUEST,
        ));
    }
    let wallet = match req
        .wallet_address
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(w) => Some(parse_address(w, "wallet_address")?),
        None => None,
    };

    let token_in_str = format!("{token_in:#x}");
    let token_out_str = format!("{token_out:#x}");
    let amount_in_human = u256_to_f64(amount_in, req.token_in_decimals);

    let (observed_pools, ref_in, ref_out, approval_state) = tokio::join!(
        async {
            repo::fetch_observed_uniswap_pools(
                &state.pool,
                cfg.chain_slug,
                &token_in_str,
                &token_out_str,
            )
            .await
            .unwrap_or_default()
        },
        async {
            repo::fetch_deployment_reference_price(&state.pool, cfg.chain_slug, &token_in_str)
                .await
                .ok()
                .flatten()
        },
        async {
            repo::fetch_deployment_reference_price(&state.pool, cfg.chain_slug, &token_out_str)
                .await
                .ok()
                .flatten()
        },
        async {
            match wallet {
                Some(w) => check_onchain_approvals(&state.rpc, req.chain_id, w, token_in, amount_in)
                    .await
                    .ok(),
                None => None,
            }
        }
    );

    if wallet.is_some() && !token_in.is_zero() && approval_state.is_none() {
        return Err(ApiError::new(anyhow::anyhow!("Token allowance unavailable. Retry the quote."), StatusCode::BAD_GATEWAY));
    }
    let mode = req.routing_mode.to_ascii_lowercase();
    let forced_pool = req
        .pool_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut fallback_reason: Option<String> = None;

    // Path 1: Official Uniswap Trading API (when configured and not forced to a single on-chain pool)
    if mode != "onchain_direct" && forced_pool.is_none() && state.uniswap.is_enabled() {
        let swapper = wallet
            .map(|w| format!("{w:#x}"))
            .unwrap_or_else(|| FALLBACK_QUOTE_SWAPPER.to_string());
        let base_payload = json!({
            "type": "EXACT_INPUT",
            "permitAmount": "EXACT",
            "generatePermitAsTransaction": true,
            "tokenIn": token_in_str,
            "tokenOut": token_out_str,
            "tokenInChainId": req.chain_id,
            "tokenOutChainId": req.chain_id,
            "amount": amount_in.to_string(),
            "swapper": swapper,
            "slippageTolerance": (req.slippage_bps as f64) / 100.0,
            "protocols": ["V4", "V3", "V2"],
        });

        let api_result = if let Some((recipient, bps)) = state.swap_fee.active() {
            let mut with_fee = base_payload.clone();
            with_fee["integratorFees"] = json!([{
                "recipient": format!("{recipient:#x}"),
                "bips": bps,
            }]);
            state.uniswap.quote(&with_fee).await
        } else {
            state.uniswap.quote(&base_payload).await
        };

        match api_result {
            Ok(resp) => {
                if let Some((amount_out_u256, min_out, api_portion_amount)) =
                    trading_output(&resp, &swapper, &token_out_str, state.swap_fee.active()) {
                    if !min_out.is_zero() && min_out <= amount_out_u256 && resp["routing"] == "CLASSIC" {
                        let amount_out_raw = amount_out_u256.to_string();
                        let amount_out_human = u256_to_f64(amount_out_u256, req.token_out_decimals);
                        let (exec_price, ref_price, dev_bps) = compute_price_diagnostics(
                            req.chain_id,
                            token_in,
                            token_out,
                            amount_in_human,
                            amount_out_human,
                            ref_in,
                            ref_out,
                        );
                        let routing = resp
                            .get("routing")
                            .and_then(Value::as_str)
                            .unwrap_or("CLASSIC")
                            .to_string();
                        let route_string = resp
                            .pointer("/quote/routeString")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("Uniswap Trading API ({routing})"));
                        let gas_estimate = resp.pointer("/quote/gasUseEstimate").and_then(|v| {
                            v.as_u64()
                                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                        });
                        let gas_fee_usd = resp.pointer("/quote/gasFeeUSD").and_then(|v| {
                            v.as_f64()
                                .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
                        });
                        let price_impact_pct = resp.pointer("/quote/priceImpact").and_then(|v| {
                            v.as_f64()
                                .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
                        });
                        let permit_data = approval_state.as_ref().and_then(|a| a.permit_data.clone());
                        let fee_applied = state.swap_fee.active().is_some();

                        let trading_api_swap = match resp
                            .get("swapTransaction")
                            .filter(|v| !v.is_null())
                            .map(|tx| trading_transaction(tx, req.chain_id))
                            .transpose()
                        {
                            Ok(parsed) => parsed,
                            Err(err) => {
                                if mode == "trading_api" {
                                    return Err(err);
                                }
                                warn!(
                                    chain_id = req.chain_id,
                                    "Trading API returned unverifiable swapTransaction; falling back to on-chain quoter"
                                );
                                fallback_reason = Some(
                                    "Trading API returned unverifiable swap transaction; fell back to on-chain Uniswap quoter"
                                        .to_string(),
                                );
                                None
                            }
                        };

                        if fallback_reason.is_none() {
                            return Ok(Json(UniswapQuoteResponse {
                                source: "trading_api".to_string(),
                                routing,
                                route_label: route_string,
                                chain_id: req.chain_id,
                                token_in: token_in_str,
                                token_out: token_out_str.clone(),
                                amount_in_raw: amount_in.to_string(),
                                amount_out_raw,
                                min_amount_out_raw: min_out.to_string(),
                                amount_in_human,
                                amount_out_human,
                                execution_price_usd: exec_price,
                                reference_price_usd: ref_price,
                                price_vs_reference_bps: dev_bps,
                                slippage_bps: req.slippage_bps,
                                interface_fee: InterfaceFeeInfo {
                                    bps: if fee_applied { state.swap_fee.bps } else { 0 },
                                    active: fee_applied,
                                    side: FeeSide::Output,
                                    token: token_out_str,
                                    amount_raw: api_portion_amount.to_string(),
                                    amount_human: u256_to_f64(api_portion_amount, req.token_out_decimals),
                                    recipient: state.swap_fee.recipient.map(|r| format!("{r:#x}")),
                                },
                                gas_estimate,
                                gas_fee_usd,
                                price_impact_pct,
                                fee_pips: None,
                                fee_is_dynamic: false,
                                pool_id: None,
                                hooks: None,
                                universal_router: format!("{:#x}", cfg.universal_router),
                                universal_router_version: cfg.universal_router_version.to_string(),
                                permit2: format!("{:#x}", cfg.permit2),
                                trading_api_enabled: true,
                                fallback_reason: None,
                                approval: approval_state,
                                permit_data,
                                candidates: Vec::new(),
                                direct_route: None,
                                trading_api_swap,
                                trading_api_quote: resp.get("quote").cloned(),
                            }));
                        }
                    }
                }
                if mode == "trading_api" {
                    return Err(ApiError::new(anyhow::anyhow!("Trading API returned no verifiable swapper output"), StatusCode::BAD_GATEWAY));
                }
                if fallback_reason.is_none() {
                    fallback_reason = Some(
                        "Trading API returned no executable route; fell back to on-chain Uniswap quoter"
                            .to_string(),
                    );
                }
            }
            Err(err) => {
                warn!(chain_id = req.chain_id, %err, "Uniswap Trading API quote failed");
                if mode == "trading_api" {
                    return Err(ApiError::new(err, StatusCode::BAD_GATEWAY));
                }
                fallback_reason = Some(format!(
                    "Trading API fallback ({err}); quoted directly against on-chain Uniswap contracts"
                ));
            }
        }
    } else if mode == "trading_api" && !state.uniswap.is_enabled() {
        return Err(ApiError::new(
            anyhow::anyhow!(
                "UNISWAP_API_KEY is not configured on the server; switch routing mode to Auto or On-Chain Direct"
            ),
            StatusCode::BAD_REQUEST,
        ));
    }

    // Path 2: Direct On-Chain Uniswap v4 (V4Quoter) + v3 (QuoterV2) + v2 (Router02)
    // Apply 1 bps (0.01%) interface fee on the liquid quote currency side (input on Buys, output on Sells)
    let fee_side = choose_fee_side(req.chain_id, token_in, token_out);
    let active_fee = state.swap_fee.active();

    let (swap_amount_in, input_fee_raw) = match (active_fee, fee_side) {
        (Some((_, bps)), FeeSide::Input) => {
            let f = compute_fee_bps(amount_in, bps);
            if !f.is_zero() && f < amount_in {
                (amount_in - f, f)
            } else {
                (amount_in, U256::ZERO)
            }
        }
        _ => (amount_in, U256::ZERO),
    };

    let mut onchain = quote_best_onchain(
        &state.rpc,
        req.chain_id,
        token_in,
        token_out,
        swap_amount_in,
        &observed_pools,
        forced_pool,
    )
    .await
    .map_err(|err| ApiError::new(err, StatusCode::UNPROCESSABLE_ENTITY))?;

    let gross_out_u256 = U256::from_str(&onchain.best.amount_out_raw).unwrap_or(U256::ZERO);
    let (net_out_u256, output_fee_raw) = match (active_fee, fee_side) {
        (Some((_, bps)), FeeSide::Output) => {
            let f = compute_fee_bps(gross_out_u256, bps);
            // Also show net outputs across candidates for apples-to-apples comparison
            for c in &mut onchain.candidates {
                if let Ok(raw) = U256::from_str(&c.amount_out_raw) {
                    let cf = compute_fee_bps(raw, bps);
                    c.amount_out_raw = raw.saturating_sub(cf).to_string();
                }
            }
            (gross_out_u256.saturating_sub(f), f)
        }
        _ => (gross_out_u256, U256::ZERO),
    };

    let min_out = apply_slippage_bps(net_out_u256, req.slippage_bps);
    let amount_out_human = u256_to_f64(net_out_u256, req.token_out_decimals);

    let (exec_price, ref_price, dev_bps) = compute_price_diagnostics(
        req.chain_id,
        token_in,
        token_out,
        amount_in_human,
        amount_out_human,
        ref_in,
        ref_out,
    );

    let (fee_token_str, fee_amount_raw, fee_amount_human) = match fee_side {
        FeeSide::Input => (
            token_in_str.clone(),
            input_fee_raw,
            u256_to_f64(input_fee_raw, req.token_in_decimals),
        ),
        FeeSide::Output => (
            token_out_str.clone(),
            output_fee_raw,
            u256_to_f64(output_fee_raw, req.token_out_decimals),
        ),
    };

    let permit_data = approval_state
        .as_ref()
        .and_then(|a| a.permit_data.clone());

    Ok(Json(UniswapQuoteResponse {
        source: onchain.best.protocol.clone(),
        routing: "CLASSIC".to_string(),
        route_label: onchain.best.route_label.clone(),
        chain_id: req.chain_id,
        token_in: token_in_str,
        token_out: token_out_str,
        amount_in_raw: amount_in.to_string(),
        amount_out_raw: net_out_u256.to_string(),
        min_amount_out_raw: min_out.to_string(),
        amount_in_human,
        amount_out_human,
        execution_price_usd: exec_price,
        reference_price_usd: ref_price,
        price_vs_reference_bps: dev_bps,
        slippage_bps: req.slippage_bps,
        interface_fee: InterfaceFeeInfo {
            bps: state.swap_fee.bps,
            active: active_fee.is_some(),
            side: fee_side,
            token: fee_token_str,
            amount_raw: fee_amount_raw.to_string(),
            amount_human: fee_amount_human,
            recipient: state.swap_fee.recipient.map(|r| format!("{r:#x}")),
        },
        gas_estimate: onchain.best.gas_estimate,
        gas_fee_usd: None,
        price_impact_pct: None,
        fee_pips: onchain.best.fee_pips,
        fee_is_dynamic: onchain.best.fee_is_dynamic,
        pool_id: onchain.best.pool_id.clone(),
        hooks: onchain.best.hooks.clone(),
        universal_router: onchain.universal_router,
        universal_router_version: cfg.universal_router_version.to_string(),
        permit2: onchain.permit2,
        trading_api_enabled: state.uniswap.is_enabled(),
        fallback_reason,
        approval: approval_state,
        permit_data,
        candidates: onchain.candidates,
        direct_route: Some(onchain.best.direct_route),
        trading_api_quote: None,
        trading_api_swap: None,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(tag = "source", rename_all = "snake_case")]
pub enum BuildSwapRequest {
    TradingApi {
        chain_id: u64,
        quote: Value,
        permit_data: Option<Value>,
        signature: Option<String>,
    },
    OnchainDirect {
        chain_id: u64,
        token_in: String,
        token_out: String,
        direct_route: DirectRouteSpec,
        amount_in_raw: String,
        min_amount_out_raw: String,
        deadline_secs: Option<u64>,
        permit2_signed: Option<PermitSingleSigned>,
    },
}

fn trading_transaction(swap: &Value, chain_id: u64) -> Result<EncodedSwapTx, ApiError> {
    let to = swap
        .get("to")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            ApiError::new(anyhow::anyhow!("Missing swap.to"), StatusCode::BAD_GATEWAY)
        })?
        .to_string();
    let cfg = uniswap_chain_config(chain_id).ok_or_else(|| {
        ApiError::new(anyhow::anyhow!("Unsupported router chain"), StatusCode::BAD_REQUEST)
    })?;
    if !to.eq_ignore_ascii_case(&format!("{:#x}", cfg.universal_router))
        || swap.get("chainId").and_then(Value::as_u64).is_some_and(|id| id != chain_id) {
        return Err(ApiError::new(anyhow::anyhow!("Unexpected Trading API router or chain"), StatusCode::BAD_GATEWAY));
    }
    let data = swap
        .get("data")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            ApiError::new(anyhow::anyhow!("Missing swap.data"), StatusCode::BAD_GATEWAY)
        })?
        .to_string();
    let value = swap
        .get("value")
        .and_then(|v| {
            v.as_str()
                .map(str::to_string)
                .or_else(|| v.as_u64().map(|n| n.to_string()))
        })
        .unwrap_or_else(|| "0".to_string());
    let gas_limit = swap.get("gasLimit").and_then(|v| {
        v.as_str()
            .map(str::to_string)
            .or_else(|| v.as_u64().map(|n| n.to_string()))
    });
    
    Ok(EncodedSwapTx {
        to,
        data,
        value,
        chain_id,
        gas_limit,
        commands_hex: "trading_api".to_string(),
        protocol_label: "Uniswap Trading API".to_string(),
        universal_router_version: "2.1.2".to_string(),
    })
}

/// POST /api/v1/uniswap/swap
/// Builds final executable Universal Router v2.1.2 swap transaction calldata via either:
/// - Uniswap Trading API `POST /v1/swap`
/// - Direct on-chain `UniversalRouter#v2.1.2` encoder with server-enforced 1 bps fee
///   (`PERMIT2_TRANSFER_FROM`/`TRANSFER` on input, or v4 `TAKE_PORTION`/router `PAY_PORTION` on output).
pub async fn build_uniswap_swap(
    State(state): State<AppState>,
    Json(req): Json<BuildSwapRequest>,
) -> Result<Json<EncodedSwapTx>, ApiError> {
    match req {
        BuildSwapRequest::TradingApi {
            chain_id,
            quote,
            permit_data,
            signature,
        } => {
            if !state.uniswap.is_enabled() {
                return Err(ApiError::new(
                    anyhow::anyhow!("UNISWAP_API_KEY is not configured"),
                    StatusCode::BAD_REQUEST,
                ));
            }
            let mut payload = json!({ "quote": quote });
            if let (Some(pd), Some(sig)) = (permit_data, signature) {
                payload["permitData"] = pd;
                payload["signature"] = Value::String(sig);
            }
            let resp = state
                .uniswap
                .swap(&payload)
                .await
                .map_err(|err| ApiError::new(err, StatusCode::BAD_GATEWAY))?;

            let swap = resp.get("swap").ok_or_else(|| {
                ApiError::new(
                    anyhow::anyhow!("Uniswap Trading API response missing 'swap' transaction"),
                    StatusCode::BAD_GATEWAY,
                )
            })?;

            trading_transaction(swap, chain_id).map(Json)
        }
        BuildSwapRequest::OnchainDirect {
            chain_id,
            token_in,
            token_out,
            direct_route,
            amount_in_raw,
            min_amount_out_raw,
            deadline_secs,
            permit2_signed,
        } => {
            let token_in_addr = parse_address(&token_in, "token_in")?;
            let token_out_addr = parse_address(&token_out, "token_out")?;
            let amount_in = parse_u256(&amount_in_raw, "amount_in_raw")?;
            let min_out = parse_u256(&min_amount_out_raw, "min_amount_out_raw")?;
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            let deadline = deadline_secs.unwrap_or(now + 1_200); // default 20m

            let cfg = uniswap_chain_config(chain_id).ok_or_else(|| {
                ApiError::new(anyhow::anyhow!("Unsupported router chain"), StatusCode::BAD_REQUEST)
            })?;
            direct_route.validate_tokens(&cfg, token_in_addr, token_out_addr)
                .map_err(|err| ApiError::new(err, StatusCode::BAD_REQUEST))?;
            if amount_in.is_zero() || min_out.is_zero() || deadline <= now || deadline > now + 3600 {
                return Err(ApiError::new(anyhow::anyhow!("Invalid swap amount, minimum or deadline"), StatusCode::BAD_REQUEST));
            }
            if !token_in_addr.is_zero() && amount_in > U256::from(U160::MAX) {
                return Err(ApiError::new(
                    anyhow::anyhow!("ERC-20 swap input exceeds Permit2 uint160 maximum"),
                    StatusCode::BAD_REQUEST,
                ));
            }
            if let Some(permit) = &permit2_signed {
                if parse_address(&permit.token, "permit token")? != token_in_addr
                    || parse_address(&permit.spender, "permit spender")? != cfg.universal_router
                    || parse_u256(&permit.amount, "permit amount")? != amount_in
                    || !(now..=now+1200).contains(&permit.expiration)
                    || !(now..=now+1200).contains(&permit.sig_deadline) {
                    return Err(ApiError::new(anyhow::anyhow!("Permit does not match this swap"), StatusCode::BAD_REQUEST));
                }
            }

            // Server-enforced interface fee directive (never client-controlled)
            let fee_directive = state.swap_fee.active().map(|(recipient, bps)| {
                let side = choose_fee_side(chain_id, token_in_addr, token_out_addr);
                let fee_token = match side {
                    FeeSide::Input => token_in_addr,
                    FeeSide::Output => token_out_addr,
                };
                SwapFeeDirective {
                    bps,
                    recipient,
                    side,
                    fee_token,
                }
            });

            let tx = build_universal_router_tx(
                chain_id,
                &direct_route,
                amount_in,
                min_out,
                deadline,
                permit2_signed.as_ref(),
                fee_directive.as_ref(),
            )
            .map_err(|err| ApiError::new(err, StatusCode::BAD_REQUEST))?;

            Ok(Json(tx))
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct SubmitOrderRequest {
    pub quote: Value,
    pub signature: String,
    pub routing: Option<String>,
}

/// POST /api/v1/uniswap/order
/// Submits a signed gasless UniswapX order (DUTCH_V2 / DUTCH_V3 / PRIORITY) to Trading API `/v1/order`.
pub async fn submit_uniswap_order(
    State(state): State<AppState>,
    Json(req): Json<SubmitOrderRequest>,
) -> Result<Json<Value>, ApiError> {
    if !state.uniswap.is_enabled() {
        return Err(ApiError::new(
            anyhow::anyhow!("UNISWAP_API_KEY is not configured"),
            StatusCode::BAD_REQUEST,
        ));
    }
    let mut payload = json!({
        "quote": req.quote,
        "signature": req.signature,
    });
    if let Some(routing) = req.routing {
        payload["routing"] = Value::String(routing);
    }
    let resp = state
        .uniswap
        .submit_order(&payload)
        .await
        .map_err(|err| ApiError::new(err, StatusCode::BAD_GATEWAY))?;
    Ok(Json(resp))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trading_quote_uses_recipient_net_amount_and_minimum() {
        let wallet = "0x1111111111111111111111111111111111111111";
        let treasury = "0x2222222222222222222222222222222222222222";
        let token = "0x3333333333333333333333333333333333333333";
        let fee = Some((Address::from_str(treasury).unwrap(), 1));
        let mut response = json!({"quote":{
            "output":{"amount":"1000000","minimumAmount":"995000","recipient":wallet,"token":token},
            "aggregatedOutputs":[
                {"token":token,"recipient":wallet,"amount":"999900","minAmount":"994900","bps":9999},
                {"token":token,"recipient":treasury,"amount":"100","bps":1}
            ]
        }});
        assert_eq!(trading_output(&response,wallet,token,fee),
            Some((U256::from(999900),U256::from(994900),U256::from(100))));
        // Order-independent aggregatedOutputs ([fee, user] with bips alias)
        let reversed = json!({"quote":{
            "aggregatedOutputs":[
                {"token":token,"recipient":treasury,"amount":"100","bips":1},
                {"token":token,"recipient":wallet,"amount":"999900","minAmount":"994900","bips":9999}
            ]
        }});
        assert_eq!(trading_output(&reversed,wallet,token,fee),
            Some((U256::from(999900),U256::from(994900),U256::from(100))));
        assert!(trading_output(&response,treasury,token,fee).is_none());
        response["quote"]["aggregatedOutputs"] = Value::Null;
        assert!(trading_output(&response,wallet,token,fee).is_none());
        assert_eq!(trading_output(&response,wallet,token,None).unwrap().1,U256::from(995000));
    }

    #[test]
    fn trading_transaction_rejects_mismatched_router_or_chain() {
        let wrong_router = json!({"to":"0x1111111111111111111111111111111111111111","data":"0x1234","chainId":8453});
        assert!(trading_transaction(&wrong_router, 8453).is_err());
        let cfg = uniswap_chain_config(8453).unwrap();
        let wrong_chain = json!({"to":format!("{:#x}", cfg.universal_router),"data":"0x1234","chainId":1});
        assert!(trading_transaction(&wrong_chain, 8453).is_err());
        let valid = json!({"to":format!("{:#x}", cfg.universal_router),"data":"0x1234","chainId":8453,"value":"0"});
        assert!(trading_transaction(&valid, 8453).is_ok());
    }
}
