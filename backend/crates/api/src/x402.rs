use crate::state::AppState;
use alloy_primitives::Address;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use tracing::{info, warn};

pub const BASE_MAINNET_CAIP2: &str = "eip155:8453";
pub const BASE_SEPOLIA_CAIP2: &str = "eip155:84532";
pub const BASE_MAINNET_USDC: &str = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
pub const BASE_SEPOLIA_USDC: &str = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
pub const HEDERA_MAINNET_CAIP2: &str = "hedera:mainnet";
pub const HEDERA_TESTNET_CAIP2: &str = "hedera:testnet";
pub const HEDERA_MAINNET_USDC_ID: &str = "0.0.456858";
pub const HEDERA_HBAR_ASSET_ID: &str = "0.0.0";

const ROUTER_MSG_SENDER: &str = "0x0000000000000000000000000000000000000001";
const ROUTER_ADDRESS_THIS: &str = "0x0000000000000000000000000000000000000002";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum X402Mode {
    Disabled,
    Testnet,
    Enforced,
}

impl X402Mode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Disabled => "disabled",
            Self::Testnet => "testnet",
            Self::Enforced => "enforced",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum X402RouteId {
    Screener,
    Dislocations,
    RouteAndQuote,
    SwapPrepare,
    PortfolioPlan,
}

impl X402RouteId {
    pub const ALL: [Self; 5] = [
        Self::Dislocations,
        Self::RouteAndQuote,
        Self::SwapPrepare,
        Self::PortfolioPlan,
        Self::Screener,
    ];

    pub fn id(&self) -> &'static str {
        match self {
            Self::Screener => "screener",
            Self::Dislocations => "dislocations",
            Self::RouteAndQuote => "route_and_quote",
            Self::SwapPrepare => "swap_prepare",
            Self::PortfolioPlan => "portfolio_plan",
        }
    }

    pub fn path(&self) -> &'static str {
        match self {
            Self::Screener => "/api/v1/agent/screener",
            Self::Dislocations => "/api/v1/agent/alpha/dislocations",
            Self::RouteAndQuote => "/api/v1/agent/route-and-quote",
            Self::SwapPrepare => "/api/v1/agent/swap/prepare",
            Self::PortfolioPlan => "/api/v1/agent/portfolio/plan",
        }
    }

    pub fn method(&self) -> &'static str {
        match self {
            Self::Screener | Self::Dislocations => "GET",
            Self::RouteAndQuote | Self::SwapPrepare | Self::PortfolioPlan => "POST",
        }
    }

    pub fn description(&self) -> &'static str {
        match self {
            Self::Screener => {
                "Bulk structured tokenized-stock screener across all 10 chains & 7 issuers (non-blended Provider x Chain liquidity, multipliers, and spreads)."
            }
            Self::Dislocations => {
                "Live cross-chain NAV-vs-DEX price dislocation scanner ranking discounts and premiums across all 10 chains & 7 issuers."
            }
            Self::RouteAndQuote => {
                "One-shot agent trade planner combining venue decision scoring, live Uniswap v4/v3/v2 quote, NAV spread diagnostics, and approval status."
            }
            Self::SwapPrepare => {
                "Non-custodial UniversalRouter v2.1.2 swap preparation bundle: exact approval tx, 20-min Permit2 EIP-712 typed data, unsigned calldata, and safety invariants."
            }
            Self::PortfolioPlan => {
                "Multi-stock (up to 25 tickers) cross-chain basket execution planner evaluating chain coverage, liquidity bottlenecks, and venue verdicts."
            }
        }
    }

    pub fn default_micro_usdc(&self) -> u64 {
        match self {
            Self::Screener => 2_000,       // $0.002
            Self::Dislocations => 5_000,   // $0.005
            Self::RouteAndQuote => 5_000,  // $0.005
            Self::SwapPrepare => 10_000,   // $0.010
            Self::PortfolioPlan => 15_000, // $0.015
        }
    }

    fn price_env_var(&self) -> &'static str {
        match self {
            Self::Screener => "X402_PRICE_SCREENER_MICRO_USDC",
            Self::Dislocations => "X402_PRICE_DISLOCATIONS_MICRO_USDC",
            Self::RouteAndQuote => "X402_PRICE_ROUTE_AND_QUOTE_MICRO_USDC",
            Self::SwapPrepare => "X402_PRICE_SWAP_PREPARE_MICRO_USDC",
            Self::PortfolioPlan => "X402_PRICE_PORTFOLIO_PLAN_MICRO_USDC",
        }
    }
}

#[derive(Debug, Clone)]
pub struct BaseRailConfig {
    pub network: String,
    pub asset: String,
    pub asset_symbol: String,
    pub asset_decimals: u8,
    pub eip712_name: String,
    pub eip712_version: String,
    pub pay_to: String,
    pub facilitator_url: String,
    pub facilitator_auth_header: Option<String>,
}

#[derive(Debug, Clone)]
pub struct HederaRailConfig {
    pub network: String,
    pub asset: String,
    pub asset_symbol: String,
    pub asset_decimals: u8,
    pub pay_to: String,
    pub facilitator_url: String,
    pub facilitator_auth_header: Option<String>,
    pub hbar_usd_rate: f64,
}

#[derive(Debug, Clone)]
pub struct X402Config {
    pub mode: X402Mode,
    pub base_rail: Option<BaseRailConfig>,
    pub hedera_rail: Option<HederaRailConfig>,
    pub prices_micro_usdc: HashMap<X402RouteId, u64>,
    pub internal_payers: HashSet<String>,
    pub bypass_token: Option<String>,
    pub max_timeout_seconds: u64,
}

fn is_valid_evm_recipient(raw: &str) -> Option<String> {
    let parsed = Address::from_str(raw.trim()).ok()?;
    if parsed.is_zero() {
        return None;
    }
    let hex = format!("{parsed:#x}");
    if hex.eq_ignore_ascii_case(ROUTER_MSG_SENDER) || hex.eq_ignore_ascii_case(ROUTER_ADDRESS_THIS)
    {
        return None;
    }
    Some(hex)
}

fn is_valid_hedera_entity_id(raw: &str) -> Option<String> {
    let s = raw.trim();
    let mut parts = s.split('.');
    let shard = parts.next()?.parse::<u64>().ok()?;
    let realm = parts.next()?.parse::<u64>().ok()?;
    let num = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() || (shard == 0 && realm == 0 && num == 0) {
        return None;
    }
    Some(format!("{shard}.{realm}.{num}"))
}

impl X402Config {
    pub fn from_env(fallback_evm_pay_to: Option<Address>) -> Self {
        let mode = match std::env::var("X402_MODE")
            .unwrap_or_else(|_| "disabled".to_string())
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "enforced" | "mainnet" | "enabled" | "true" | "1" => X402Mode::Enforced,
            "testnet" | "sepolia" => X402Mode::Testnet,
            _ => X402Mode::Disabled,
        };

        let base_pay_to = std::env::var("X402_PAY_TO")
            .ok()
            .and_then(|s| is_valid_evm_recipient(&s))
            .or_else(|| {
                fallback_evm_pay_to
                    .map(|a| format!("{a:#x}"))
                    .and_then(|s| is_valid_evm_recipient(&s))
            });

        let base_rail = base_pay_to.map(|pay_to| {
            let is_mainnet = mode == X402Mode::Enforced;
            let default_fac = if is_mainnet {
                "https://facilitator.payai.network"
            } else {
                "https://x402.org/facilitator"
            };
            let facilitator_url = std::env::var("X402_BASE_FACILITATOR_URL")
                .ok()
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| default_fac.to_string());
            let facilitator_auth_header = std::env::var("X402_BASE_FACILITATOR_AUTH_HEADER")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            BaseRailConfig {
                network: if is_mainnet {
                    BASE_MAINNET_CAIP2.to_string()
                } else {
                    BASE_SEPOLIA_CAIP2.to_string()
                },
                asset: if is_mainnet {
                    BASE_MAINNET_USDC.to_string()
                } else {
                    BASE_SEPOLIA_USDC.to_string()
                },
                asset_symbol: "USDC".to_string(),
                asset_decimals: 6,
                eip712_name: if is_mainnet {
                    "USD Coin".to_string()
                } else {
                    "USDC".to_string()
                },
                eip712_version: "2".to_string(),
                pay_to,
                facilitator_url,
                facilitator_auth_header,
            }
        });

        let hedera_pay_to = std::env::var("X402_HEDERA_PAY_TO")
            .ok()
            .and_then(|s| is_valid_hedera_entity_id(&s))
            .or_else(|| {
                std::env::var("HEDERA_AGENT_ACCOUNT_ID")
                    .ok()
                    .and_then(|s| is_valid_hedera_entity_id(&s))
            });

        let hedera_rail = hedera_pay_to.map(|pay_to| {
            let is_mainnet = mode == X402Mode::Enforced;
            let asset = std::env::var("X402_HEDERA_ASSET")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| HEDERA_HBAR_ASSET_ID.to_string());
            let is_hbar = asset == HEDERA_HBAR_ASSET_ID || asset.eq_ignore_ascii_case("hbar");
            let facilitator_url = std::env::var("X402_HEDERA_FACILITATOR_URL")
                .ok()
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "https://api.testnet.blocky402.com".to_string());
            let facilitator_auth_header = std::env::var("X402_HEDERA_FACILITATOR_AUTH_HEADER")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let hbar_usd_rate = std::env::var("X402_HBAR_USD_RATE")
                .ok()
                .and_then(|s| s.trim().parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(0.20);

            HederaRailConfig {
                network: if is_mainnet {
                    HEDERA_MAINNET_CAIP2.to_string()
                } else {
                    HEDERA_TESTNET_CAIP2.to_string()
                },
                asset: if is_hbar {
                    HEDERA_HBAR_ASSET_ID.to_string()
                } else {
                    asset
                },
                asset_symbol: if is_hbar {
                    "HBAR".to_string()
                } else {
                    "USDC".to_string()
                },
                asset_decimals: if is_hbar { 8 } else { 6 },
                pay_to,
                facilitator_url,
                facilitator_auth_header,
                hbar_usd_rate,
            }
        });

        let mut prices_micro_usdc = HashMap::new();
        for route in X402RouteId::ALL {
            let price = std::env::var(route.price_env_var())
                .ok()
                .and_then(|s| s.trim().parse::<u64>().ok())
                .filter(|&v| v > 0)
                .unwrap_or_else(|| route.default_micro_usdc());
            prices_micro_usdc.insert(route, price);
        }

        let mut internal_payers = HashSet::new();
        if let Some(ref b) = base_rail {
            internal_payers.insert(b.pay_to.to_ascii_lowercase());
        }
        if let Some(ref h) = hedera_rail {
            internal_payers.insert(h.pay_to.to_ascii_lowercase());
        }
        if let Ok(raw) = std::env::var("X402_INTERNAL_PAYERS") {
            for item in raw.split(',') {
                let clean = item.trim().to_ascii_lowercase();
                if !clean.is_empty() {
                    internal_payers.insert(clean);
                }
            }
        }

        let bypass_token = std::env::var("X402_BYPASS_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        Self {
            mode,
            base_rail,
            hedera_rail,
            prices_micro_usdc,
            internal_payers,
            bypass_token,
            max_timeout_seconds: 300,
        }
    }

    pub fn has_any_rail(&self) -> bool {
        self.base_rail.is_some() || self.hedera_rail.is_some()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct X402ResourceInfo {
    pub url: String,
    pub description: String,
    pub mime_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct X402PaymentRequirement {
    pub scheme: String,
    pub network: String,
    pub asset: String,
    pub amount: String,
    pub pay_to: String,
    pub max_timeout_seconds: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct X402PaymentRequired {
    pub x402_version: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub resource: X402ResourceInfo,
    pub accepts: Vec<X402PaymentRequirement>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FacilitatorVerifyResponse {
    #[serde(default)]
    is_valid: bool,
    #[serde(default)]
    invalid_reason: Option<String>,
    #[serde(default)]
    payer: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FacilitatorSettleResponse {
    #[serde(default)]
    pub success: bool,
    #[serde(default)]
    pub transaction: Option<String>,
    #[serde(default)]
    pub tx_hash: Option<String>,
    #[serde(default)]
    pub network: Option<String>,
    #[serde(default)]
    pub payer: Option<String>,
    #[serde(default)]
    pub error_reason: Option<String>,
}

impl FacilitatorSettleResponse {
    pub fn tx_id(&self) -> Option<&str> {
        self.transaction.as_deref().or(self.tx_hash.as_deref())
    }
}

#[derive(Clone)]
pub struct X402Service {
    pub config: X402Config,
    http: Client,
    price_multiplier: Arc<RwLock<f64>>,
    hedera_fee_payer_cache: Arc<Mutex<Option<(Instant, Option<String>)>>>,
}

impl X402Service {
    pub fn new(config: X402Config) -> Self {
        let initial_mult = std::env::var("X402_PRICE_MULTIPLIER")
            .ok()
            .and_then(|s| s.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .unwrap_or(1.0)
            .clamp(0.5, 5.0);

        let http = Client::builder()
            .timeout(Duration::from_secs(20))
            .pool_max_idle_per_host(4)
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            config,
            http,
            price_multiplier: Arc::new(RwLock::new(initial_mult)),
            hedera_fee_payer_cache: Arc::new(Mutex::new(None)),
        }
    }

    pub fn price_multiplier(&self) -> f64 {
        *self.price_multiplier.read().unwrap_or_else(|e| e.into_inner())
    }

    pub fn set_price_multiplier(&self, multiplier: f64) {
        if multiplier.is_finite() {
            let mut guard = self
                .price_multiplier
                .write()
                .unwrap_or_else(|e| e.into_inner());
            *guard = multiplier.clamp(0.5, 5.0);
        }
    }

    pub fn effective_micro_usdc(&self, route: X402RouteId) -> u64 {
        let base = self
            .config
            .prices_micro_usdc
            .get(&route)
            .copied()
            .unwrap_or_else(|| route.default_micro_usdc());
        let scaled = ((base as f64) * self.price_multiplier()).round();
        (scaled as u64).max(1)
    }

    pub fn effective_usd(&self, route: X402RouteId) -> f64 {
        self.effective_micro_usdc(route) as f64 / 1_000_000.0
    }

    fn compute_hedera_amount(rail: &HederaRailConfig, micro_usdc: u64) -> String {
        if rail.asset == HEDERA_HBAR_ASSET_ID {
            let usd = micro_usdc as f64 / 1_000_000.0;
            let hbar = usd / rail.hbar_usd_rate.max(0.0001);
            let tinybars = (hbar * 100_000_000.0).ceil().max(1.0) as u64;
            tinybars.to_string()
        } else {
            micro_usdc.to_string()
        }
    }

    async fn resolve_hedera_fee_payer(&self, rail: &HederaRailConfig) -> Option<String> {
        let mut cache = self.hedera_fee_payer_cache.lock().await;
        if let Some((fetched_at, ref fee_payer)) = *cache {
            if fetched_at.elapsed() < Duration::from_secs(600) {
                return fee_payer.clone();
            }
        }
        let url = format!("{}/supported", rail.facilitator_url);
        let mut req = self.http.get(&url).header("accept", "application/json");
        if let Some(ref auth) = rail.facilitator_auth_header {
            req = req.header("authorization", auth);
        }
        let discovered = match req.send().await {
            Ok(resp) if resp.status().is_success() => resp.json::<Value>().await.ok().and_then(|v| {
                v.get("kinds")
                    .and_then(Value::as_array)
                    .and_then(|kinds| {
                        kinds.iter().find_map(|k| {
                            let net = k.get("network").and_then(Value::as_str)?;
                            if net.eq_ignore_ascii_case(&rail.network) {
                                k.pointer("/extra/feePayer")
                                    .and_then(Value::as_str)
                                    .map(str::to_string)
                            } else {
                                None
                            }
                        })
                    })
                    .or_else(|| {
                        v.pointer("/extra/feePayer")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    })
            }),
            _ => None,
        };
        *cache = Some((Instant::now(), discovered.clone()));
        discovered
    }

    pub async fn build_requirements(&self, route: X402RouteId) -> Vec<X402PaymentRequirement> {
        let micro_usdc = self.effective_micro_usdc(route);
        let mut accepts = Vec::new();

        if let Some(ref base) = self.config.base_rail {
            accepts.push(X402PaymentRequirement {
                scheme: "exact".to_string(),
                network: base.network.clone(),
                asset: base.asset.clone(),
                amount: micro_usdc.to_string(),
                pay_to: base.pay_to.clone(),
                max_timeout_seconds: self.config.max_timeout_seconds,
                extra: Some(json!({
                    "name": base.eip712_name,
                    "version": base.eip712_version,
                    "symbol": base.asset_symbol,
                    "decimals": base.asset_decimals,
                    "rail": "base",
                    "facilitator": base.facilitator_url,
                })),
            });
        }

        if let Some(ref hedera) = self.config.hedera_rail {
            let fee_payer = self.resolve_hedera_fee_payer(hedera).await;
            let mut extra = json!({
                "symbol": hedera.asset_symbol,
                "decimals": hedera.asset_decimals,
                "rail": "hedera",
                "facilitator": hedera.facilitator_url,
            });
            if let Some(fp) = fee_payer {
                extra["feePayer"] = Value::String(fp);
            }
            accepts.push(X402PaymentRequirement {
                scheme: "exact".to_string(),
                network: hedera.network.clone(),
                asset: hedera.asset.clone(),
                amount: Self::compute_hedera_amount(hedera, micro_usdc),
                pay_to: hedera.pay_to.clone(),
                max_timeout_seconds: self.config.max_timeout_seconds,
                extra: Some(extra),
            });
        }

        accepts
    }

    pub async fn build_challenge(
        &self,
        route: X402RouteId,
        resource_url: String,
        error: Option<String>,
    ) -> X402PaymentRequired {
        X402PaymentRequired {
            x402_version: 2,
            error,
            resource: X402ResourceInfo {
                url: resource_url,
                description: route.description().to_string(),
                mime_type: "application/json".to_string(),
            },
            accepts: self.build_requirements(route).await,
        }
    }

    pub fn is_counterparty_payer(&self, payer: Option<&str>) -> bool {
        match payer.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => !self.config.internal_payers.contains(&p.to_ascii_lowercase()),
            None => true,
        }
    }

    fn decode_payment_payload(raw_header: &str) -> Result<Value, String> {
        let trimmed = raw_header.trim();
        if trimmed.is_empty() {
            return Err("Empty payment header".to_string());
        }
        if trimmed.starts_with('{') {
            return serde_json::from_str(trimmed)
                .map_err(|_| "Malformed JSON payment payload".to_string());
        }
        let decoded = BASE64_STANDARD
            .decode(trimmed)
            .map_err(|_| "Payment header must be valid base64-encoded JSON".to_string())?;
        serde_json::from_slice(&decoded)
            .map_err(|_| "Decoded payment header is not valid JSON".to_string())
    }

    /// Match a client-supplied x402 v2 or v1 payment payload against one of our accepted rails
    /// and verify locally that scheme, network, asset, payTo, and amount are not tampered with.
    fn match_accepted_rail<'a>(
        payload: &Value,
        accepts: &'a [X402PaymentRequirement],
    ) -> Result<(u8, &'a X402PaymentRequirement), String> {
        let version = payload
            .get("x402Version")
            .and_then(Value::as_u64)
            .unwrap_or(2) as u8;

        // Extract v2 `accepted` block or v1 top-level network/scheme fields
        let accepted_block = payload.get("accepted");
        let scheme = accepted_block
            .and_then(|v| v.get("scheme"))
            .or_else(|| payload.get("scheme"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let network = accepted_block
            .and_then(|v| v.get("network"))
            .or_else(|| payload.get("network"))
            .and_then(Value::as_str)
            .unwrap_or("");

        if !scheme.eq_ignore_ascii_case("exact") {
            return Err(format!("Unsupported x402 payment scheme '{scheme}'"));
        }

        let matched = accepts
            .iter()
            .find(|req| {
                req.network.eq_ignore_ascii_case(network)
                    || (network.eq_ignore_ascii_case("base")
                        && req.network == BASE_MAINNET_CAIP2)
                    || (network.eq_ignore_ascii_case("base-sepolia")
                        && req.network == BASE_SEPOLIA_CAIP2)
                    || (network.eq_ignore_ascii_case("hedera-mainnet")
                        && req.network == HEDERA_MAINNET_CAIP2)
                    || (network.eq_ignore_ascii_case("hedera-testnet")
                        && req.network == HEDERA_TESTNET_CAIP2)
            })
            .ok_or_else(|| format!("Unsupported payment network '{network}'"))?;

        // Locally validate v2 `accepted` asset, payTo, and amount before touching facilitator
        if let Some(acc) = accepted_block {
            if let Some(asset) = acc.get("asset").and_then(Value::as_str) {
                if !asset.eq_ignore_ascii_case(&matched.asset) {
                    return Err("Payment asset does not match accepted asset".to_string());
                }
            }
            if let Some(pay_to) = acc.get("payTo").and_then(Value::as_str) {
                if !pay_to.eq_ignore_ascii_case(&matched.pay_to) {
                    return Err("Payment recipient does not match server payTo".to_string());
                }
            }
            if let Some(amount_str) = acc.get("amount").and_then(Value::as_str) {
                let paid = amount_str
                    .parse::<u128>()
                    .map_err(|_| "Invalid accepted.amount integer".to_string())?;
                let required = matched
                    .amount
                    .parse::<u128>()
                    .map_err(|_| "Invalid required amount".to_string())?;
                if paid < required {
                    return Err("Payment amount is below required price".to_string());
                }
            }
        }

        // For EVM EIP-3009 authorizations, also inspect inner `payload.authorization.{to,value}`
        if let Some(auth) = payload.pointer("/payload/authorization") {
            if let Some(to) = auth.get("to").and_then(Value::as_str) {
                if !to.eq_ignore_ascii_case(&matched.pay_to) {
                    return Err("EIP-3009 authorization recipient does not match payTo".to_string());
                }
            }
            if let Some(val_str) = auth.get("value").and_then(Value::as_str) {
                let paid = val_str
                    .parse::<u128>()
                    .map_err(|_| "Invalid EIP-3009 authorization value".to_string())?;
                let required = matched
                    .amount
                    .parse::<u128>()
                    .map_err(|_| "Invalid required amount".to_string())?;
                if paid < required {
                    return Err("EIP-3009 authorization value is below required price".to_string());
                }
            }
        }

        Ok((version, matched))
    }

    fn facilitator_for_requirement(&self, req: &X402PaymentRequirement) -> Option<(&str, Option<&str>, &'static str)> {
        if let Some(ref b) = self.config.base_rail {
            if b.network == req.network {
                return Some((
                    &b.facilitator_url,
                    b.facilitator_auth_header.as_deref(),
                    "base",
                ));
            }
        }
        if let Some(ref h) = self.config.hedera_rail {
            if h.network == req.network {
                return Some((
                    &h.facilitator_url,
                    h.facilitator_auth_header.as_deref(),
                    "hedera",
                ));
            }
        }
        None
    }

    async fn call_facilitator_verify(
        &self,
        facilitator_url: &str,
        auth: Option<&str>,
        x402_version: u8,
        payment_payload: &Value,
        payment_requirements: &X402PaymentRequirement,
    ) -> Result<FacilitatorVerifyResponse, String> {
        let body = json!({
            "x402Version": x402_version,
            "paymentPayload": payment_payload,
            "paymentRequirements": payment_requirements,
        });
        let mut req = self
            .http
            .post(format!("{facilitator_url}/verify"))
            .header("accept", "application/json")
            .json(&body);
        if let Some(token) = auth {
            req = req.header("authorization", token);
        }
        let resp = req
            .send()
            .await
            .map_err(|err| format!("Facilitator verify request failed: {err}"))?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!("Facilitator verify returned HTTP {status}: {text}"));
        }
        serde_json::from_str::<FacilitatorVerifyResponse>(&text)
            .map_err(|err| format!("Invalid facilitator verify response: {err}"))
    }

    async fn call_facilitator_settle(
        &self,
        facilitator_url: &str,
        auth: Option<&str>,
        x402_version: u8,
        payment_payload: &Value,
        payment_requirements: &X402PaymentRequirement,
    ) -> Result<FacilitatorSettleResponse, String> {
        let body = json!({
            "x402Version": x402_version,
            "paymentPayload": payment_payload,
            "paymentRequirements": payment_requirements,
        });
        let mut req = self
            .http
            .post(format!("{facilitator_url}/settle"))
            .header("accept", "application/json")
            .json(&body);
        if let Some(token) = auth {
            req = req.header("authorization", token);
        }
        let resp = req
            .send()
            .await
            .map_err(|err| format!("Facilitator settle request failed: {err}"))?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!("Facilitator settle returned HTTP {status}: {text}"));
        }
        serde_json::from_str::<FacilitatorSettleResponse>(&text)
            .map_err(|err| format!("Invalid facilitator settle response: {err}"))
    }

    pub async fn catalog_json(&self, site_url: &str) -> Value {
        let mut endpoints = Vec::new();
        for route in X402RouteId::ALL {
            let accepts = self.build_requirements(route).await;
            endpoints.push(json!({
                "id": route.id(),
                "method": route.method(),
                "path": route.path(),
                "url": format!("{site_url}{}", route.path()),
                "description": route.description(),
                "price_usd": self.effective_usd(route),
                "price_micro_usdc": self.effective_micro_usdc(route),
                "accepts": accepts,
            }));
        }

        let mut rails = Vec::new();
        if let Some(ref b) = self.config.base_rail {
            rails.push(json!({
                "rail": "base",
                "network": b.network,
                "asset": b.asset,
                "symbol": b.asset_symbol,
                "decimals": b.asset_decimals,
                "pay_to": b.pay_to,
                "facilitator_url": b.facilitator_url,
            }));
        }
        if let Some(ref h) = self.config.hedera_rail {
            let fee_payer = self.resolve_hedera_fee_payer(h).await;
            rails.push(json!({
                "rail": "hedera",
                "network": h.network,
                "asset": h.asset,
                "symbol": h.asset_symbol,
                "decimals": h.asset_decimals,
                "pay_to": h.pay_to,
                "facilitator_url": h.facilitator_url,
                "fee_payer": fee_payer,
            }));
        }

        json!({
            "x402Version": 2,
            "mode": self.config.mode.as_str(),
            "enforced": self.config.mode != X402Mode::Disabled,
            "price_multiplier": self.price_multiplier(),
            "rails": rails,
            "endpoints": endpoints,
        })
    }
}

fn payment_required_response(challenge: &X402PaymentRequired) -> Response {
    let json_bytes = serde_json::to_vec(challenge).unwrap_or_else(|_| b"{}".to_vec());
    let encoded_header = BASE64_STANDARD.encode(&json_bytes);
    let mut resp = Response::builder()
        .status(StatusCode::PAYMENT_REQUIRED)
        .header("content-type", "application/json")
        .body(Body::from(json_bytes))
        .unwrap_or_else(|_| StatusCode::PAYMENT_REQUIRED.into_response());
    if let Ok(hv) = HeaderValue::from_str(&encoded_header) {
        resp.headers_mut()
            .insert(HeaderName::from_static("payment-required"), hv);
    }
    resp
}

#[allow(clippy::too_many_arguments)]
async fn record_settled_payment(
    pool: PgPool,
    route: String,
    rail: String,
    network: String,
    asset: String,
    amount_raw: String,
    amount_usd: f64,
    pay_to: String,
    payer: Option<String>,
    tx_hash: Option<String>,
    x402_version: u8,
    is_counterparty: bool,
) {
    let res = sqlx::query(
        r#"
        INSERT INTO x402_payments (
            route, rail, network, asset, amount_raw, amount_usd,
            pay_to, payer, tx_hash, x402_version, is_counterparty
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        "#,
    )
    .bind(route)
    .bind(rail)
    .bind(network)
    .bind(asset)
    .bind(amount_raw)
    .bind(amount_usd)
    .bind(pay_to)
    .bind(payer)
    .bind(tx_hash)
    .bind(i16::from(x402_version))
    .bind(is_counterparty)
    .execute(&pool)
    .await;

    if let Err(err) = res {
        warn!(%err, "Failed persisting settled x402 payment telemetry");
    }
}

/// Core Axum middleware enforcing x402 v2 (with v1 fallback) on a specific agent route.
pub async fn enforce_x402_route(
    route_id: X402RouteId,
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    if state.x402.config.mode == X402Mode::Disabled {
        return next.run(req).await;
    }

    if let Some(ref bypass) = state.x402.config.bypass_token {
        let provided = req.headers().get("x-api-key").and_then(|v| v.to_str().ok());
        if provided == Some(bypass.as_str()) {
            let mut resp = next.run(req).await;
            resp.headers_mut().insert(
                HeaderName::from_static("x-x402-bypass"),
                HeaderValue::from_static("true"),
            );
            return resp;
        }
    }

    if !state.x402.config.has_any_rail() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(json!({
                "error": "x402 is enabled but no payment recipient (X402_PAY_TO or X402_HEDERA_PAY_TO) is configured."
            })),
        )
            .into_response();
    }

    let resource_url = format!(
        "{}{}",
        state.site_url,
        req.uri()
            .path_and_query()
            .map(|pq| pq.as_str())
            .unwrap_or_else(|| route_id.path())
    );

    let (payment_header_raw, used_v1_header) =
        if let Some(v) = req.headers().get("payment-signature").and_then(|h| h.to_str().ok()) {
            (Some(v.to_string()), false)
        } else if let Some(v) = req.headers().get("x-payment").and_then(|h| h.to_str().ok()) {
            (Some(v.to_string()), true)
        } else {
            (None, false)
        };

    let Some(raw_payment) = payment_header_raw else {
        let challenge = state.x402.build_challenge(route_id, resource_url, None).await;
        return payment_required_response(&challenge);
    };

    let payload = match X402Service::decode_payment_payload(&raw_payment) {
        Ok(p) => p,
        Err(reason) => {
            let challenge = state
                .x402
                .build_challenge(route_id, resource_url, Some(reason))
                .await;
            return payment_required_response(&challenge);
        }
    };

    let accepts = state.x402.build_requirements(route_id).await;
    let (x402_version, matched_req) = match X402Service::match_accepted_rail(&payload, &accepts) {
        Ok(m) => m,
        Err(reason) => {
            let challenge = state
                .x402
                .build_challenge(route_id, resource_url, Some(reason))
                .await;
            return payment_required_response(&challenge);
        }
    };
    let matched_req = matched_req.clone();

    let Some((fac_url, fac_auth, rail_name)) =
        state.x402.facilitator_for_requirement(&matched_req)
    else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(json!({ "error": "x402 facilitator not configured for selected rail" })),
        )
            .into_response();
    };
    let fac_url = fac_url.to_string();
    let fac_auth = fac_auth.map(str::to_string);

    // 1. Verify before running handler
    let verified = match state
        .x402
        .call_facilitator_verify(
            &fac_url,
            fac_auth.as_deref(),
            x402_version,
            &payload,
            &matched_req,
        )
        .await
    {
        Ok(v) if v.is_valid => v,
        Ok(v) => {
            let reason = v
                .invalid_reason
                .unwrap_or_else(|| "Payment signature rejected by facilitator".to_string());
            let challenge = state
                .x402
                .build_challenge(route_id, resource_url, Some(reason))
                .await;
            return payment_required_response(&challenge);
        }
        Err(err) => {
            warn!(route = route_id.path(), %err, "x402 facilitator /verify failed");
            let challenge = state
                .x402
                .build_challenge(route_id, resource_url, Some(err))
                .await;
            return payment_required_response(&challenge);
        }
    };

    // 2. Execute handler
    let mut response = next.run(req).await;

    // Never charge the agent if our handler returned an error!
    if !response.status().is_success() {
        return response;
    }

    // 3. Settle on-chain via facilitator ONLY after a 2xx handler response
    let settled = match state
        .x402
        .call_facilitator_settle(
            &fac_url,
            fac_auth.as_deref(),
            x402_version,
            &payload,
            &matched_req,
        )
        .await
    {
        Ok(s) if s.success => s,
        Ok(s) => {
            let reason = s
                .error_reason
                .unwrap_or_else(|| "Payment settlement was rejected on-chain".to_string());
            let challenge = state
                .x402
                .build_challenge(route_id, resource_url, Some(reason))
                .await;
            return payment_required_response(&challenge);
        }
        Err(err) => {
            warn!(route = route_id.path(), %err, "x402 facilitator /settle failed");
            let challenge = state
                .x402
                .build_challenge(route_id, resource_url, Some(err))
                .await;
            return payment_required_response(&challenge);
        }
    };

    let payer = settled.payer.clone().or(verified.payer.clone());
    let tx_hash = settled.tx_id().map(str::to_string);
    let is_counterparty = state.x402.is_counterparty_payer(payer.as_deref());
    let amount_usd = state.x402.effective_usd(route_id);

    info!(
        route = route_id.path(),
        rail = rail_name,
        network = %matched_req.network,
        amount_usd,
        payer = payer.as_deref().unwrap_or("unknown"),
        tx_hash = tx_hash.as_deref().unwrap_or("pending"),
        is_counterparty,
        "x402 payment settled"
    );

    // Attach PAYMENT-RESPONSE (and X-PAYMENT-RESPONSE when client used v1)
    let receipt_json = serde_json::to_vec(&json!({
        "success": true,
        "transaction": tx_hash,
        "network": settled.network.as_deref().unwrap_or(&matched_req.network),
        "payer": payer,
        "rail": rail_name,
    }))
    .unwrap_or_else(|_| b"{}".to_vec());
    let encoded_receipt = BASE64_STANDARD.encode(&receipt_json);
    if let Ok(hv) = HeaderValue::from_str(&encoded_receipt) {
        response
            .headers_mut()
            .insert(HeaderName::from_static("payment-response"), hv.clone());
        if used_v1_header {
            response
                .headers_mut()
                .insert(HeaderName::from_static("x-payment-response"), hv);
        }
    }

    // Persist receipt telemetry asynchronously (non-blocking)
    tokio::spawn(record_settled_payment(
        state.pool.clone(),
        route_id.path().to_string(),
        rail_name.to_string(),
        matched_req.network,
        matched_req.asset,
        matched_req.amount,
        amount_usd,
        matched_req.pay_to,
        payer,
        tx_hash,
        x402_version,
        is_counterparty,
    ));

    response
}

/// Simple per-key fixed-window rate limiter protecting free public MCP & RPC-heavy endpoints.
#[derive(Clone)]
pub struct RateLimiter {
    buckets: Arc<Mutex<HashMap<String, (Instant, u32)>>>,
}

impl Default for RateLimiter {
    fn default() -> Self {
        Self::new()
    }
}

impl RateLimiter {
    pub fn new() -> Self {
        Self {
            buckets: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub async fn allow(&self, key: &str, max_requests: u32, window: Duration) -> bool {
        let mut map = self.buckets.lock().await;
        let now = Instant::now();
        if map.len() > 4_096 {
            map.retain(|_, (started, _)| now.duration_since(*started) < window);
        }
        let entry = map.entry(key.to_string()).or_insert((now, 0));
        if now.duration_since(entry.0) >= window {
            *entry = (now, 1);
            true
        } else if entry.1 < max_requests {
            entry.1 += 1;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::Router;
    use axum::routing::post;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::net::TcpListener;

    async fn spawn_mock_facilitator(
        verify_ok: bool,
        settle_ok: bool,
    ) -> (String, Arc<AtomicUsize>, Arc<AtomicUsize>) {
        let verify_calls = Arc::new(AtomicUsize::new(0));
        let settle_calls = Arc::new(AtomicUsize::new(0));
        let vc = verify_calls.clone();
        let sc = settle_calls.clone();

        let app = Router::new()
            .route(
                "/verify",
                post(move || {
                    let vc = vc.clone();
                    async move {
                        vc.fetch_add(1, Ordering::SeqCst);
                        axum::Json(json!({
                            "isValid": verify_ok,
                            "payer": "0x9999999999999999999999999999999999999999",
                            "invalidReason": if verify_ok { Value::Null } else { json!("bad sig") }
                        }))
                    }
                }),
            )
            .route(
                "/settle",
                post(move || {
                    let sc = sc.clone();
                    async move {
                        sc.fetch_add(1, Ordering::SeqCst);
                        axum::Json(json!({
                            "success": settle_ok,
                            "transaction": if settle_ok { json!("0xabc123") } else { Value::Null },
                            "network": BASE_MAINNET_CAIP2,
                            "payer": "0x9999999999999999999999999999999999999999",
                            "errorReason": if settle_ok { Value::Null } else { json!("reverted") }
                        }))
                    }
                }),
            );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{addr}"), verify_calls, settle_calls)
    }

    fn test_service(base_fac: String, hedera_fac: Option<String>) -> X402Service {
        let mut prices = HashMap::new();
        for r in X402RouteId::ALL {
            prices.insert(r, r.default_micro_usdc());
        }
        let mut internal = HashSet::new();
        internal.insert("0x1111111111111111111111111111111111111111".to_string());

        X402Service::new(X402Config {
            mode: X402Mode::Enforced,
            base_rail: Some(BaseRailConfig {
                network: BASE_MAINNET_CAIP2.to_string(),
                asset: BASE_MAINNET_USDC.to_string(),
                asset_symbol: "USDC".to_string(),
                asset_decimals: 6,
                eip712_name: "USD Coin".to_string(),
                eip712_version: "2".to_string(),
                pay_to: "0x1111111111111111111111111111111111111111".to_string(),
                facilitator_url: base_fac,
                facilitator_auth_header: None,
            }),
            hedera_rail: hedera_fac.map(|url| HederaRailConfig {
                network: HEDERA_MAINNET_CAIP2.to_string(),
                asset: HEDERA_HBAR_ASSET_ID.to_string(),
                asset_symbol: "HBAR".to_string(),
                asset_decimals: 8,
                pay_to: "0.0.999999".to_string(),
                facilitator_url: url,
                facilitator_auth_header: None,
                hbar_usd_rate: 0.20,
            }),
            prices_micro_usdc: prices,
            internal_payers: internal,
            bypass_token: None,
            max_timeout_seconds: 300,
        })
    }

    #[tokio::test]
    async fn challenge_advertises_both_base_and_hedera_rails_and_detects_tampering() {
        let (fac_url, _, _) = spawn_mock_facilitator(true, true).await;
        let svc = test_service(fac_url.clone(), Some(fac_url));

        let challenge = svc
            .build_challenge(
                X402RouteId::Dislocations,
                "https://stockchain.app/api/v1/agent/alpha/dislocations".to_string(),
                None,
            )
            .await;

        assert_eq!(challenge.x402_version, 2);
        assert_eq!(challenge.accepts.len(), 2);
        assert_eq!(challenge.accepts[0].network, BASE_MAINNET_CAIP2);
        assert_eq!(challenge.accepts[0].amount, "5000");
        assert_eq!(
            challenge.accepts[0].extra.as_ref().unwrap()["name"],
            "USD Coin"
        );
        assert_eq!(challenge.accepts[1].network, HEDERA_MAINNET_CAIP2);
        // $0.005 / $0.20 HBAR = 0.025 HBAR = 2,500,000 tinybars
        assert_eq!(challenge.accepts[1].amount, "2500000");

        // Tampered payTo is rejected locally before facilitator
        let tampered_pay_to = json!({
            "x402Version": 2,
            "accepted": {
                "scheme": "exact",
                "network": BASE_MAINNET_CAIP2,
                "asset": BASE_MAINNET_USDC,
                "amount": "5000",
                "payTo": "0x2222222222222222222222222222222222222222"
            }
        });
        assert!(X402Service::match_accepted_rail(&tampered_pay_to, &challenge.accepts).is_err());

        // Underpaid EIP-3009 authorization value is rejected locally
        let underpaid = json!({
            "x402Version": 2,
            "accepted": {
                "scheme": "exact",
                "network": BASE_MAINNET_CAIP2,
                "asset": BASE_MAINNET_USDC,
                "amount": "5000",
                "payTo": "0x1111111111111111111111111111111111111111"
            },
            "payload": {
                "authorization": {
                    "to": "0x1111111111111111111111111111111111111111",
                    "value": "4999"
                }
            }
        });
        assert!(X402Service::match_accepted_rail(&underpaid, &challenge.accepts).is_err());

        // Valid Base payload matches cleanly
        let valid = json!({
            "x402Version": 2,
            "accepted": {
                "scheme": "exact",
                "network": BASE_MAINNET_CAIP2,
                "asset": BASE_MAINNET_USDC,
                "amount": "5000",
                "payTo": "0x1111111111111111111111111111111111111111"
            },
            "payload": {
                "authorization": {
                    "to": "0x1111111111111111111111111111111111111111",
                    "value": "5000"
                }
            }
        });
        let (ver, matched) =
            X402Service::match_accepted_rail(&valid, &challenge.accepts).unwrap();
        assert_eq!(ver, 2);
        assert_eq!(matched.network, BASE_MAINNET_CAIP2);

        // Counterparty classification separates builder's own wallet
        assert!(!svc.is_counterparty_payer(Some("0x1111111111111111111111111111111111111111")));
        assert!(svc.is_counterparty_payer(Some("0x9999999999999999999999999999999999999999")));
    }

    #[tokio::test]
    async fn facilitator_verify_and_settle_calls_work_against_mock() {
        let (fac_url, verify_calls, settle_calls) = spawn_mock_facilitator(true, true).await;
        let svc = test_service(fac_url.clone(), None);
        let reqs = svc.build_requirements(X402RouteId::SwapPrepare).await;
        let payload = json!({
            "x402Version": 2,
            "accepted": reqs[0],
            "payload": { "signature": "0x1234" }
        });

        let v = svc
            .call_facilitator_verify(&fac_url, None, 2, &payload, &reqs[0])
            .await
            .unwrap();
        assert!(v.is_valid);
        assert_eq!(verify_calls.load(Ordering::SeqCst), 1);

        let s = svc
            .call_facilitator_settle(&fac_url, None, 2, &payload, &reqs[0])
            .await
            .unwrap();
        assert!(s.success);
        assert_eq!(s.tx_id(), Some("0xabc123"));
        assert_eq!(settle_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn rate_limiter_enforces_window_cap() {
        let rl = RateLimiter::new();
        assert!(rl.allow("ip:1", 2, Duration::from_secs(60)).await);
        assert!(rl.allow("ip:1", 2, Duration::from_secs(60)).await);
        assert!(!rl.allow("ip:1", 2, Duration::from_secs(60)).await);
        assert!(rl.allow("ip:2", 2, Duration::from_secs(60)).await);
    }

    async fn spawn_protected_server(
        verify_ok: bool,
        settle_ok: bool,
        handler_status: StatusCode,
    ) -> (String, Arc<AtomicUsize>, Arc<AtomicUsize>) {
        use axum::middleware;
        use axum::routing::get;
        use sqlx::postgres::PgPoolOptions;

        let (fac_url, verify_calls, settle_calls) =
            spawn_mock_facilitator(verify_ok, settle_ok).await;
        let x402 = test_service(fac_url, None);
        let pool = PgPoolOptions::new()
            .connect_lazy("postgres://stocks:stocks@127.0.0.1:1/unused")
            .unwrap();
        let rpc = rpc::ErpcClient::new(rpc::RpcConfig::from_env()).unwrap();
        let solana = rpc::SolanaRpcClient::from_env().unwrap();
        let uniswap = rpc::UniswapTradingApiClient::from_env().unwrap();
        let sync = indexer::SyncOrchestrator::new(pool.clone(), rpc.clone(), solana.clone()).unwrap();
        let state = AppState {
            pool,
            rpc,
            solana,
            uniswap,
            swap_fee: rpc::SwapFeeConfig {
                bps: 1,
                recipient: None,
            },
            sync,
            sync_lock: Arc::new(Mutex::new(())),
            admin_token: None,
            rpc_health: Arc::new(Mutex::new(None)),
            site_url: "https://stockchain.app".to_string(),
            x402,
            hedera_ledger: crate::hedera_ledger::HederaLedgerClient::new(
                crate::hedera_ledger::HederaLedgerConfig {
                    network: "testnet".to_string(),
                    mirror_node_url: "https://testnet.mirrornode.hedera.com".to_string(),
                    agent_account_id: None,
                    ledger_topic_id: None,
                },
            ),
            rate_limiter: RateLimiter::new(),
        };

        let app = Router::new()
            .route(
                "/api/v1/agent/alpha/dislocations",
                get(move || async move { (handler_status, axum::Json(json!({ "secret": "alpha" }))) })
                    .layer(middleware::from_fn_with_state(
                        state.clone(),
                        |st, req, next| enforce_x402_route(X402RouteId::Dislocations, st, req, next),
                    )),
            )
            .with_state(state);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{addr}"), verify_calls, settle_calls)
    }

    fn signed_base_header(amount: &str) -> String {
        let payload = json!({
            "x402Version": 2,
            "accepted": {
                "scheme": "exact",
                "network": BASE_MAINNET_CAIP2,
                "asset": BASE_MAINNET_USDC,
                "amount": amount,
                "payTo": "0x1111111111111111111111111111111111111111"
            },
            "payload": {
                "signature": "0x1234",
                "authorization": {
                    "from": "0x9999999999999999999999999999999999999999",
                    "to": "0x1111111111111111111111111111111111111111",
                    "value": amount
                }
            }
        });
        BASE64_STANDARD.encode(payload.to_string())
    }

    #[tokio::test]
    async fn middleware_returns_402_then_settles_on_2xx_and_never_settles_on_handler_error() {
        let client = Client::new();

        // 1. Happy path: 402 without header -> 200 + PAYMENT-RESPONSE with valid header
        let (base_url, v_calls, s_calls) =
            spawn_protected_server(true, true, StatusCode::OK).await;
        let url = format!("{base_url}/api/v1/agent/alpha/dislocations");

        let unauth = client.get(&url).send().await.unwrap();
        assert_eq!(unauth.status(), StatusCode::PAYMENT_REQUIRED);
        assert!(unauth.headers().get("payment-required").is_some());
        assert_eq!(v_calls.load(Ordering::SeqCst), 0);

        let paid = client
            .get(&url)
            .header("PAYMENT-SIGNATURE", signed_base_header("5000"))
            .send()
            .await
            .unwrap();
        assert_eq!(paid.status(), StatusCode::OK);
        assert!(paid.headers().get("payment-response").is_some());
        assert_eq!(v_calls.load(Ordering::SeqCst), 1);
        assert_eq!(s_calls.load(Ordering::SeqCst), 1);

        // 2. Handler error (400): MUST NOT call /settle
        let (err_url, v_err, s_err) =
            spawn_protected_server(true, true, StatusCode::BAD_REQUEST).await;
        let bad = client
            .get(format!("{err_url}/api/v1/agent/alpha/dislocations"))
            .header("PAYMENT-SIGNATURE", signed_base_header("5000"))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
        assert_eq!(v_err.load(Ordering::SeqCst), 1);
        assert_eq!(s_err.load(Ordering::SeqCst), 0);

        // 3. Settlement failure: MUST return 402 and suppress paid response body
        let (fail_url, _, _) =
            spawn_protected_server(true, false, StatusCode::OK).await;
        let unsettled = client
            .get(format!("{fail_url}/api/v1/agent/alpha/dislocations"))
            .header("PAYMENT-SIGNATURE", signed_base_header("5000"))
            .send()
            .await
            .unwrap();
        assert_eq!(unsettled.status(), StatusCode::PAYMENT_REQUIRED);
        let body = unsettled.text().await.unwrap();
        assert!(!body.contains("\"secret\":\"alpha\""));
    }
}
