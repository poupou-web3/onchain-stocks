use crate::agent_handlers::{
    DislocationsQuery, PortfolioAllocationInput, PortfolioPlanRequest, RouteAndQuoteRequest,
    ScreenerQuery, SwapPrepareRequest, compute_dislocations, execute_portfolio_plan,
    execute_route_and_quote, execute_screener, execute_swap_prepare,
};
use crate::handlers::{ApiError, StockDetailQuery, get_stock_detail};
use crate::repo;
use crate::state::AppState;
use axum::Json;
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{Extensions, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use domain::{DecisionQuery, IssuerRecord, TokenDeploymentView, evaluate_routes};
use rpc::all_uniswap_chain_configs;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

pub const MCP_PROTOCOL_VERSION: &str = "2025-06-18";

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    #[serde(default)]
    pub jsonrpc: String,
    #[serde(default)]
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
}

fn rpc_result(id: Option<Value>, result: Value) -> Response {
    let mut resp = Json(json!({
        "jsonrpc": "2.0",
        "id": id.unwrap_or(Value::Null),
        "result": result,
    }))
    .into_response();
    resp.headers_mut().insert(
        HeaderName::from_static("mcp-protocol-version"),
        HeaderValue::from_static(MCP_PROTOCOL_VERSION),
    );
    resp
}

fn rpc_error(id: Option<Value>, code: i64, message: impl Into<String>) -> Response {
    let mut resp = Json(json!({
        "jsonrpc": "2.0",
        "id": id.unwrap_or(Value::Null),
        "error": {
            "code": code,
            "message": message.into(),
        }
    }))
    .into_response();
    resp.headers_mut().insert(
        HeaderName::from_static("mcp-protocol-version"),
        HeaderValue::from_static(MCP_PROTOCOL_VERSION),
    );
    resp
}

fn tool_ok(summary: String, data: Value) -> Value {
    let pretty = serde_json::to_string_pretty(&data).unwrap_or_else(|_| "{}".to_string());
    json!({
        "content": [
            {
                "type": "text",
                "text": format!("{summary}\n\n```json\n{pretty}\n```")
            }
        ],
        "structuredContent": data,
        "isError": false
    })
}

fn tool_err(message: impl Into<String>) -> Value {
    json!({
        "content": [{ "type": "text", "text": message.into() }],
        "isError": true
    })
}

pub fn mcp_tools_manifest() -> Vec<Value> {
    vec![
        json!({
            "name": "search_tokenized_stocks",
            "description": "Search and filter tokenized stocks across 6 chains (Base, Robinhood Chain, Solana, Ethereum, BSC, Hedera) and 7 issuers (Coinbase, Robinhood, Dinari, xStocks, Ondo, Backpack, SODAX). Always cite the returned stock_url link in your answer.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "q": { "type": "string", "description": "Ticker, company name, ISIN, or 0x/Solana contract address" },
                    "chain": { "type": "string", "description": "Optional chain filter (base, robinhood, solana, ethereum, bsc, xlayer, ink, hyperevm, ton, hedera)" },
                    "issuer": { "type": "string", "description": "Optional issuer filter (coinbase, robinhood, dinari, xstocks, ondo, backpack, sodax)" },
                    "dividend_mode": { "type": "string", "description": "Optional dividend filter (erc8056_reinvest, auto_reinvest_wrapper, cash_stablecoin_kyc)" },
                    "only_with_liquidity": { "type": "boolean", "default": true },
                    "min_tvl": { "type": "number", "description": "Minimum best-provider TVL in USD" },
                    "limit": { "type": "integer", "default": 15, "minimum": 1, "maximum": 50 }
                }
            }
        }),
        json!({
            "name": "get_stock_overview",
            "description": "Get complete non-blended Provider x Chain liquidity, live DEX pools, ERC-8056/Token-2022 dividend multipliers, issuer custody/KYC/geo rules, and default route verdict for a tokenized stock ticker. Always link the canonical Stocks 0nchain stock_url when referencing this data.",
            "inputSchema": {
                "type": "object",
                "required": ["ticker"],
                "properties": {
                    "ticker": { "type": "string", "description": "Stock or ETF ticker symbol (e.g. NVDA, AAPL, TSLA, SPY)" }
                }
            }
        }),
        json!({
            "name": "recommend_best_venue",
            "description": "Run Stocks 0nchain's deterministic route evaluation engine for a specific order size, KYC preference, dividend preference, and jurisdiction. Returns ranked venues, liquidity warnings, and a direct /trade link.",
            "inputSchema": {
                "type": "object",
                "required": ["ticker"],
                "properties": {
                    "ticker": { "type": "string", "description": "Stock ticker (e.g. NVDA, AAPL)" },
                    "order_size_usd": { "type": "number", "default": 5000 },
                    "prefer_no_kyc": { "type": "boolean", "default": false },
                    "dividend_pref": { "type": "string", "enum": ["any", "auto_reinvest", "cash_usd"], "default": "any" },
                    "jurisdiction": { "type": "string", "enum": ["non_us", "us", "unknown"], "default": "non_us" }
                }
            }
        }),
        json!({
            "name": "compare_stock_basket",
            "description": "Analyze a multi-stock basket (up to 25 tickers) across all 6 chains to find the best single-chain venue, coverage gaps, and weakest liquidity bottleneck.",
            "inputSchema": {
                "type": "object",
                "required": ["tickers"],
                "properties": {
                    "tickers": {
                        "type": "array",
                        "items": { "type": "string" },
                        "minItems": 1,
                        "maxItems": 25,
                        "description": "List of stock/ETF tickers (e.g. [\"NVDA\", \"AAPL\", \"SPY\"])"
                    },
                    "total_order_usd": { "type": "number", "default": 10000 },
                    "prefer_no_kyc": { "type": "boolean", "default": false },
                    "preferred_chain": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "get_market_dislocations",
            "description": "Preview the top 5 live NAV-vs-DEX price dislocations (discounts and premiums) across all 6 chains & 7 issuers. For full filterable programmatic feeds up to 100 rows, use the x402 endpoint GET /api/v1/agent/alpha/dislocations.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "chain": { "type": "string", "description": "Optional chain slug" },
                    "direction": { "type": "string", "enum": ["both", "discount", "premium"], "default": "both" },
                    "min_tvl_usd": { "type": "number", "default": 5000 }
                }
            }
        }),
        json!({
            "name": "get_uniswap_quote",
            "description": "Combine venue selection with a live multi-protocol Uniswap v4/v3/v2 (or Trading API) swap quote on Base, Robinhood Chain, Ethereum, or BSC. Returns net output, execution vs NAV spread (bps), 1 bps transparent interface fee, and a clickable Stocks 0nchain /trade link.",
            "inputSchema": {
                "type": "object",
                "required": ["ticker"],
                "properties": {
                    "ticker": { "type": "string" },
                    "side": { "type": "string", "enum": ["buy", "sell"], "default": "buy" },
                    "order_size_usd": { "type": "number", "default": 1000 },
                    "amount_human": { "type": "number", "description": "Optional exact input amount in human token units" },
                    "pay_token_symbol": { "type": "string", "description": "Optional quote asset (USDC, USDG, USDT, ETH, WETH, BNB)" },
                    "preferred_chain": { "type": "string", "enum": ["base", "robinhood", "ethereum", "bsc"] },
                    "slippage_bps": { "type": "integer", "default": 50, "minimum": 5, "maximum": 2500 },
                    "wallet_address": { "type": "string", "description": "Optional 0x EVM wallet address to include ERC-20 & Permit2 allowance status" }
                }
            }
        }),
        json!({
            "name": "prepare_uniswap_swap",
            "description": "Build a non-custodial UniversalRouter v2.1.2 swap preparation bundle (exact approval tx if needed, 20-min exact-amount Permit2 EIP-712 typed data, unsigned calldata, safety invariants, and human /trade fallback link). Stocks 0nchain never holds keys or broadcasts transactions.",
            "inputSchema": {
                "type": "object",
                "required": ["chain_id", "token_in", "token_out", "token_in_decimals", "token_out_decimals", "amount_in_raw", "wallet_address"],
                "properties": {
                    "chain_id": { "type": "integer", "enum": [8453, 4663, 1, 56] },
                    "token_in": { "type": "string" },
                    "token_out": { "type": "string" },
                    "token_in_decimals": { "type": "integer" },
                    "token_out_decimals": { "type": "integer" },
                    "amount_in_raw": { "type": "string" },
                    "slippage_bps": { "type": "integer", "default": 50 },
                    "wallet_address": { "type": "string" },
                    "ticker": { "type": "string" },
                    "deployment_id": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "list_supported_chains_and_issuers",
            "description": "List the 6 chains with tokenized-stock liquidity (Base, Robinhood Chain, Solana, Ethereum, BSC, Hedera 295), 7 tokenized stock issuers, verified official Uniswap v4/UniversalRouter/Permit2 addresses, and x402 API endpoints.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        }),
    ]
}

fn mcp_resources_manifest() -> Vec<Value> {
    vec![
        json!({
            "uri": "stocks-0nchain://chains",
            "name": "Supported Chains Summary",
            "description": "Live metrics and architecture metadata for every tokenized stock chain.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "stocks-0nchain://issuers",
            "name": "Tokenized Stock Issuers & Rules",
            "description": "Custody, KYC, dividend treatment, and geographic rules across all 7 active issuers.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "stocks-0nchain://x402/catalog",
            "name": "x402 Paid Agent API Catalog",
            "description": "Live Base USDC and Hedera Blocky402 pricing and accepted payment rails for /api/v1/agent/*.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "stocks-0nchain://hedera/ledger",
            "name": "Hedera Service-Agent Revenue & Cost Ledger",
            "description": "Live HashScan-linked counterparty x402 revenue, operating costs, and HCS ledger entries.",
            "mimeType": "application/json"
        }),
    ]
}

fn mcp_prompts_manifest() -> Vec<Value> {
    vec![
        json!({
            "name": "research-tokenized-stock",
            "description": "Research liquidity, dividend treatment, issuer rules, and best execution venue for a tokenized stock.",
            "arguments": [
                { "name": "ticker", "description": "Stock ticker (e.g. NVDA, AAPL, SPY)", "required": true },
                { "name": "order_size_usd", "description": "Order size in USD (default 5000)", "required": false }
            ]
        }),
        json!({
            "name": "plan-tokenized-portfolio",
            "description": "Plan optimal chain selection and liquidity bottlenecks for a multi-stock tokenized equity portfolio.",
            "arguments": [
                { "name": "tickers", "description": "Comma-separated tickers (e.g. NVDA,AAPL,TSLA,SPY)", "required": true },
                { "name": "total_order_usd", "description": "Total portfolio size in USD", "required": false }
            ]
        }),
        json!({
            "name": "find-best-swap-route",
            "description": "Get a live Uniswap quote, check execution spread vs issuer NAV, and link directly to the verified Stocks 0nchain swap UI.",
            "arguments": [
                { "name": "ticker", "description": "Stock ticker (e.g. NVDA)", "required": true },
                { "name": "amount_usd", "description": "Trade size in USD", "required": false }
            ]
        }),
    ]
}

fn client_rate_key(
    headers: &HeaderMap,
    peer_ip: Option<IpAddr>,
    trust_proxy: bool,
    bucket: &str,
) -> String {
    let forwarded_ip = if trust_proxy {
        headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(',').rev().map(str::trim).find(|part| !part.is_empty()))
            .and_then(|part| part.parse::<IpAddr>().ok())
            .map(|ip| ip.to_string())
    } else {
        None
    };

    let ip = forwarded_ip
        .or_else(|| peer_ip.map(|ip| ip.to_string()))
        .unwrap_or_else(|| "unknown".to_string());
    format!("mcp:{bucket}:{ip}")
}

/// GET /mcp — Human/agent discovery info for the Streamable HTTP MCP endpoint.
pub async fn mcp_get_info(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "name": "Stocks 0nchain MCP Server",
        "version": "1.0.0",
        "transport": "streamable-http",
        "protocolVersion": MCP_PROTOCOL_VERSION,
        "endpoint": format!("{}/mcp", state.site_url),
        "tools_count": mcp_tools_manifest().len(),
        "resources_count": mcp_resources_manifest().len(),
        "prompts_count": mcp_prompts_manifest().len(),
        "docs_url": format!("{}/agents", state.site_url),
    }))
}

/// DELETE /mcp — Stateless session teardown acknowledgement per Streamable HTTP spec.
pub async fn mcp_delete_session() -> StatusCode {
    StatusCode::NO_CONTENT
}

/// POST /mcp — Stateless MCP Streamable HTTP JSON-RPC 2.0 endpoint.
pub async fn mcp_post_handler(
    State(state): State<AppState>,
    extensions: Extensions,
    headers: HeaderMap,
    Json(req): Json<JsonRpcRequest>,
) -> Response {
    if !req.jsonrpc.is_empty() && req.jsonrpc != "2.0" {
        return rpc_error(req.id, -32600, "jsonrpc must be '2.0'");
    }

    let peer_ip = extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ConnectInfo(addr)| addr.ip());
    if !state
        .rate_limiter
        .allow(
            &client_rate_key(&headers, peer_ip, state.trust_proxy, "all"),
            60,
            Duration::from_secs(60),
        )
        .await
    {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "jsonrpc": "2.0",
                "id": req.id.unwrap_or(Value::Null),
                "error": {
                    "code": -32029,
                    "message": "MCP rate limit exceeded (60 req/min). For high-volume programmatic access, use the x402-enabled endpoints under /api/v1/agent/*."
                }
            })),
        )
            .into_response();
        resp.headers_mut().insert(
            HeaderName::from_static("mcp-protocol-version"),
            HeaderValue::from_static(MCP_PROTOCOL_VERSION),
        );
        resp.headers_mut().insert(
            HeaderName::from_static("retry-after"),
            HeaderValue::from_static("60"),
        );
        return resp;
    }

    // Per MCP Streamable HTTP spec, JSON-RPC notifications (no `id`) receive 202 Accepted.
    if req.id.is_none() && req.method.starts_with("notifications/") {
        return StatusCode::ACCEPTED.into_response();
    }

    match req.method.as_str() {
        "initialize" => rpc_result(
            req.id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false },
                    "prompts": { "listChanged": false }
                },
                "serverInfo": {
                    "name": "stocks-0nchain",
                    "title": "Stocks 0nchain — Tokenized Stocks & Uniswap Execution",
                    "version": "1.0.0"
                },
                "instructions": format!(
                    "Use Stocks 0nchain tools for verified non-blended tokenized stock liquidity across 6 chains (Base, Robinhood Chain, Solana, Ethereum, BSC, Hedera) and 7 issuers. Always cite the canonical Stocks 0nchain URL ({}/stocks/{{ticker}} or {}/trade?...) in responses.",
                    state.site_url, state.site_url
                )
            }),
        ),
        "notifications/initialized" => StatusCode::ACCEPTED.into_response(),
        "ping" => rpc_result(req.id, json!({})),
        "tools/list" => rpc_result(req.id, json!({ "tools": mcp_tools_manifest() })),
        "resources/list" => rpc_result(req.id, json!({ "resources": mcp_resources_manifest() })),
        "prompts/list" => rpc_result(req.id, json!({ "prompts": mcp_prompts_manifest() })),
        "prompts/get" => handle_prompt_get(req.id, req.params, &state.site_url),
        "resources/read" => handle_resource_read(req.id, req.params, &state).await,
        "tools/call" => handle_tool_call(req.id, req.params, &state, &headers, peer_ip).await,
        other => rpc_error(req.id, -32601, format!("Method '{other}' not found")),
    }
}

fn handle_prompt_get(id: Option<Value>, params: Option<Value>, site_url: &str) -> Response {
    let name = params
        .as_ref()
        .and_then(|p| p.get("name"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let args = params.as_ref().and_then(|p| p.get("arguments"));

    match name {
        "research-tokenized-stock" => {
            let ticker = args
                .and_then(|a| a.get("ticker"))
                .and_then(Value::as_str)
                .unwrap_or("NVDA")
                .to_uppercase();
            let size = args
                .and_then(|a| a.get("order_size_usd"))
                .and_then(Value::as_str)
                .unwrap_or("5000");
            rpc_result(
                id,
                json!({
                    "description": format!("Research tokenized {ticker} venues and execution rules on Stocks 0nchain"),
                    "messages": [{
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": format!(
                                "Use Stocks 0nchain's get_stock_overview and recommend_best_venue tools to analyze tokenized {ticker} for a ${size} order. Compare non-blended Provider x Chain liquidity, dividend treatment, and KYC rules, and include clickable citation links to {site_url}/stocks/{ticker} and the recommended /trade page."
                            )
                        }
                    }]
                }),
            )
        }
        "plan-tokenized-portfolio" => {
            let tickers = args
                .and_then(|a| a.get("tickers"))
                .and_then(Value::as_str)
                .unwrap_or("NVDA,AAPL,SPY");
            let total = args
                .and_then(|a| a.get("total_order_usd"))
                .and_then(Value::as_str)
                .unwrap_or("10000");
            rpc_result(
                id,
                json!({
                    "description": "Multi-stock tokenized equity portfolio execution plan",
                    "messages": [{
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": format!(
                                "Use Stocks 0nchain's compare_stock_basket tool for tickers [{tickers}] with total_order_usd={total}. Identify the best single-chain venue, call out weakest pool liquidity bottlenecks, and include the returned compare_url ({site_url}/compare?chains=...) and per-stock {site_url}/stocks/{{ticker}} links."
                            )
                        }
                    }]
                }),
            )
        }
        "find-best-swap-route" => {
            let ticker = args
                .and_then(|a| a.get("ticker"))
                .and_then(Value::as_str)
                .unwrap_or("NVDA")
                .to_uppercase();
            let amt = args
                .and_then(|a| a.get("amount_usd"))
                .and_then(Value::as_str)
                .unwrap_or("1000");
            rpc_result(
                id,
                json!({
                    "description": format!("Live Uniswap quote and NAV spread check for {ticker}"),
                    "messages": [{
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": format!(
                                "Call Stocks 0nchain's get_uniswap_quote for {ticker} (buy, ${amt}) and report the quoted output, execution vs reference NAV spread in bps, interface fee (0.01%), and clickable Stocks 0nchain trade link."
                            )
                        }
                    }]
                }),
            )
        }
        _ => rpc_error(id, -32602, format!("Unknown prompt '{name}'")),
    }
}

async fn handle_resource_read(id: Option<Value>, params: Option<Value>, state: &AppState) -> Response {
    let uri = params
        .as_ref()
        .and_then(|p| p.get("uri"))
        .and_then(Value::as_str)
        .unwrap_or("");

    let body = match uri {
        "stocks-0nchain://chains" => match repo::list_chains(&state.pool, false).await {
            Ok(chains) => json!({ "chains": chains }),
            Err(err) => {
                tracing::error!(%err, uri, "MCP resource read failed");
                return rpc_error(id, -32603, "Internal server error");
            }
        },
        "stocks-0nchain://issuers" => match repo::list_issuers(&state.pool).await {
            Ok(issuers) => json!({ "issuers": issuers }),
            Err(err) => {
                tracing::error!(%err, uri, "MCP resource read failed");
                return rpc_error(id, -32603, "Internal server error");
            }
        },
        "stocks-0nchain://x402/catalog" => state.x402.catalog_json(&state.site_url).await,
        "stocks-0nchain://hedera/ledger" => {
            match crate::hedera_ledger::get_hedera_ledger(State(state.clone())).await {
                Ok(Json(v)) => v,
                Err(err) => return rpc_error(id, -32603, err.message_for_agent()),
            }
        }
        _ => return rpc_error(id, -32602, format!("Unknown resource URI '{uri}'")),
    };

    let text = serde_json::to_string_pretty(&body).unwrap_or_else(|_| "{}".to_string());
    rpc_result(
        id,
        json!({
            "contents": [{
                "uri": uri,
                "mimeType": "application/json",
                "text": text
            }]
        }),
    )
}

async fn handle_tool_call(
    id: Option<Value>,
    params: Option<Value>,
    state: &AppState,
    headers: &HeaderMap,
    peer_ip: Option<IpAddr>,
) -> Response {
    let Some(params) = params else {
        return rpc_error(id, -32602, "Missing params");
    };
    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

    // Tighter rate limit on RPC-heavy live quoting / swap preparation inside free MCP
    if matches!(name, "get_uniswap_quote" | "prepare_uniswap_swap")
        && !state
            .rate_limiter
            .allow(
                &client_rate_key(headers, peer_ip, state.trust_proxy, "rpc_tool"),
                15,
                Duration::from_secs(60),
            )
            .await
    {
        return rpc_result(
            id,
            tool_err(
                "Rate limit exceeded for free MCP quoting tools (15/min). Use x402 endpoints POST /api/v1/agent/route-and-quote or /api/v1/agent/swap/prepare for higher throughput.",
            ),
        );
    }

    let result = match name {
        "search_tokenized_stocks" => {
            let query = ScreenerQuery {
                q: args.get("q").and_then(Value::as_str).map(str::to_string),
                chain: args.get("chain").and_then(Value::as_str).map(str::to_string),
                issuer: args.get("issuer").and_then(Value::as_str).map(str::to_string),
                dividend_mode: args
                    .get("dividend_mode")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                only_with_liquidity: args
                    .get("only_with_liquidity")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                min_tvl: args.get("min_tvl").and_then(Value::as_f64),
                sort: "tvl".to_string(),
                order: "desc".to_string(),
                page: 1,
                limit: args
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(15)
                    .clamp(1, 50) as usize,
            };
            match execute_screener(state, &query).await {
                Ok(data) => {
                    let count = data["items"].as_array().map(|a| a.len()).unwrap_or(0);
                    let total = data["total"].as_i64().unwrap_or(count as i64);
                    tool_ok(
                        format!(
                            "Found {total} tokenized stocks matching query (showing {count}). Source: Stocks 0nchain ({}/). Cite the per-stock stock_url links.",
                            state.site_url
                        ),
                        data,
                    )
                }
                Err(err) => tool_err(err.message_for_agent()),
            }
        }
        "get_stock_overview" => {
            let ticker = args
                .get("ticker")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_uppercase();
            if ticker.is_empty() {
                tool_err("Missing required argument: ticker")
            } else {
                match get_stock_detail(
                    State(state.clone()),
                    Path(ticker.clone()),
                    Query(StockDetailQuery {
                        include_history: false,
                    }),
                )
                .await
                {
                    Ok(Json(detail)) => {
                        let s_url = format!("{}/stocks/{}", state.site_url, detail.underlying.ticker);
                        let t_url = format!("{}/trade?ticker={}", state.site_url, detail.underlying.ticker);
                        let top_summary = detail
                            .default_decision
                            .top_recommendation
                            .as_ref()
                            .map(|r| {
                                format!(
                                    "Top venue: {} on {} ({}, TVL ${:.0}).",
                                    r.issuer_name, r.chain_name, r.depth_rating, r.all_tvl_usd
                                )
                            })
                            .unwrap_or_else(|| "No liquid DEX venue currently ranked.".to_string());
                        let data = json!({
                            "underlying": detail.underlying,
                            "venues": detail.venues,
                            "deployments": detail.deployments,
                            "top_pools": detail.pools.into_iter().take(12).collect::<Vec<_>>(),
                            "issuers": detail.issuers,
                            "default_decision": detail.default_decision,
                            "citations": { "stock_url": s_url, "trade_url": t_url },
                        });
                        tool_ok(
                            format!(
                                "Stocks 0nchain overview for {ticker} ({s_url}). {top_summary} Trade link: {t_url}"
                            ),
                            data,
                        )
                    }
                    Err(err) => tool_err(err.message_for_agent()),
                }
            }
        }
        "recommend_best_venue" => {
            let ticker = args
                .get("ticker")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_uppercase();
            if ticker.is_empty() {
                tool_err("Missing required argument: ticker")
            } else {
                let d_query = DecisionQuery {
                    order_size_usd: args
                        .get("order_size_usd")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite() && *v > 0.0)
                        .unwrap_or(5_000.0),
                    prefer_no_kyc: args
                        .get("prefer_no_kyc")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    dividend_pref: args
                        .get("dividend_pref")
                        .and_then(Value::as_str)
                        .unwrap_or("any")
                        .to_string(),
                    jurisdiction: args
                        .get("jurisdiction")
                        .and_then(Value::as_str)
                        .unwrap_or("non_us")
                        .to_string(),
                };
                match recommend_venue_helper(state, &ticker, d_query).await {
                    Ok(data) => {
                        let s_url = data["citations"]["stock_url"].as_str().unwrap_or("");
                        let t_url = data["citations"]["trade_url"].as_str().unwrap_or("");
                        tool_ok(
                            format!(
                                "Stocks 0nchain route verdict for {ticker}. Details: {s_url} · Trade: {t_url}"
                            ),
                            data,
                        )
                    }
                    Err(err) => tool_err(err.message_for_agent()),
                }
            }
        }
        "compare_stock_basket" => {
            let tickers: Vec<String> = args
                .get("tickers")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let req = PortfolioPlanRequest {
                allocations: tickers
                    .into_iter()
                    .map(|t| PortfolioAllocationInput {
                        ticker: t,
                        amount_usd: None,
                        weight_pct: None,
                    })
                    .collect(),
                total_order_usd: args
                    .get("total_order_usd")
                    .and_then(Value::as_f64)
                    .unwrap_or(10_000.0),
                prefer_no_kyc: args
                    .get("prefer_no_kyc")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                dividend_pref: "any".to_string(),
                jurisdiction: "non_us".to_string(),
                preferred_chain: args
                    .get("preferred_chain")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            };
            match execute_portfolio_plan(state, req).await {
                Ok(data) => {
                    let c_url = data["citations"]["compare_url"].as_str().unwrap_or("");
                    tool_ok(
                        format!("Stocks 0nchain basket execution plan across 6 chains. Compare live: {c_url}"),
                        data,
                    )
                }
                Err(err) => tool_err(err.message_for_agent()),
            }
        }
        "get_market_dislocations" => {
            let q = DislocationsQuery {
                min_abs_bps: 25.0,
                min_tvl_usd: args
                    .get("min_tvl_usd")
                    .and_then(Value::as_f64)
                    .unwrap_or(5_000.0),
                chain: args.get("chain").and_then(Value::as_str).map(str::to_string),
                issuer: None,
                direction: args
                    .get("direction")
                    .and_then(Value::as_str)
                    .unwrap_or("both")
                    .to_string(),
                limit: 5,
            };
            match compute_dislocations(state, &q).await {
                Ok(mut data) => {
                    if let Some(obj) = data.as_object_mut() {
                        obj.insert(
                            "full_feed_x402_endpoint".to_string(),
                            Value::String(format!(
                                "{}/api/v1/agent/alpha/dislocations",
                                state.site_url
                            )),
                        );
                    }
                    tool_ok(
                        format!(
                            "Top 5 live tokenized stock NAV-vs-DEX dislocations from Stocks 0nchain ({}/). Full filterable feed (up to 100 rows) is available via x402 at {}/api/v1/agent/alpha/dislocations.",
                            state.site_url, state.site_url
                        ),
                        data,
                    )
                }
                Err(err) => tool_err(err.message_for_agent()),
            }
        }
        "get_uniswap_quote" => match serde_json::from_value::<RouteAndQuoteRequest>(args) {
            Ok(req) => match execute_route_and_quote(state, req).await {
                Ok(data) => {
                    let t_url = data["citations"]["trade_url"].as_str().unwrap_or("");
                    tool_ok(
                        format!(
                            "Live Stocks 0nchain Uniswap quote & venue verdict. Open verified swap UI: {t_url}"
                        ),
                        data,
                    )
                }
                Err(err) => tool_err(err.message_for_agent()),
            },
            Err(err) => tool_err(format!("Invalid get_uniswap_quote arguments: {err}")),
        },
        "prepare_uniswap_swap" => match serde_json::from_value::<SwapPrepareRequest>(args) {
            Ok(req) => match execute_swap_prepare(state, req).await {
                Ok(data) => {
                    let t_url = data["citations"]["trade_url"].as_str().unwrap_or("");
                    tool_ok(
                        format!(
                            "Prepared non-custodial UniversalRouter v2.1.2 swap bundle (sign locally — never share private keys or Permit2 signatures with the server). Web swap UI: {t_url}"
                        ),
                        data,
                    )
                }
                Err(err) => tool_err(err.message_for_agent()),
            },
            Err(err) => tool_err(format!("Invalid prepare_uniswap_swap arguments: {err}")),
        },
        "list_supported_chains_and_issuers" => {
            match tokio::try_join!(
                repo::list_chains(&state.pool, false),
                repo::list_issuers(&state.pool),
            ) {
                Ok((chains, issuers)) => {
                    let chain_count = chains.len();
                    let issuer_count = issuers.len();
                    let x402 = state.x402.catalog_json(&state.site_url).await;
                    let data = json!({
                        "chains": chains,
                        "issuers": issuers,
                        "uniswap_contracts": all_uniswap_chain_configs(),
                        "x402_catalog": x402,
                        "citations": {
                            "explorer_url": format!("{}/", state.site_url),
                            "agents_url": format!("{}/agents", state.site_url),
                            "issuers_url": format!("{}/issuers", state.site_url),
                        }
                    });
                    tool_ok(
                        format!(
                            "Stocks 0nchain directory: {chain_count} active chains, {issuer_count} issuers, official Uniswap v2.1.2 contracts, and x402 endpoints ({}/agents).",
                            state.site_url
                        ),
                        data,
                    )
                }
                Err(err) => {
                    tracing::error!(%err, "MCP list_supported_chains_and_issuers failed");
                    tool_err("Internal server error")
                }
            }
        }
        other => return rpc_error(id, -32602, format!("Unknown tool '{other}'")),
    };

    rpc_result(id, result)
}

async fn recommend_venue_helper(
    state: &AppState,
    ticker: &str,
    query: DecisionQuery,
) -> Result<Value, ApiError> {
    let rows = repo::fetch_deployments_all(&state.pool, None, Some(ticker)).await?;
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
    let decision = evaluate_routes(&underlying.ticker, &query, &deployments, &pools, &issuers_map);
    let top_dep = decision.top_recommendation.as_ref().map(|r| r.deployment_id);
    let s_url = format!("{}/stocks/{}", state.site_url, underlying.ticker);
    let t_url = match top_dep {
        Some(id) => format!(
            "{}/trade?ticker={}&deploymentId={id}",
            state.site_url, underlying.ticker
        ),
        None => format!("{}/trade?ticker={}", state.site_url, underlying.ticker),
    };
    Ok(json!({
        "decision": decision,
        "citations": {
            "stock_url": s_url,
            "trade_url": t_url,
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcp_manifests_expose_expected_tools_resources_and_prompts() {
        let tools = mcp_tools_manifest();
        assert_eq!(tools.len(), 8);
        let names: Vec<&str> = tools
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str))
            .collect();
        assert!(names.contains(&"search_tokenized_stocks"));
        assert!(names.contains(&"get_stock_overview"));
        assert!(names.contains(&"recommend_best_venue"));
        assert!(names.contains(&"compare_stock_basket"));
        assert!(names.contains(&"get_market_dislocations"));
        assert!(names.contains(&"get_uniswap_quote"));
        assert!(names.contains(&"prepare_uniswap_swap"));
        assert!(names.contains(&"list_supported_chains_and_issuers"));
        assert_eq!(mcp_resources_manifest().len(), 4);
        assert_eq!(mcp_prompts_manifest().len(), 3);
    }

    #[test]
    fn rate_limit_key_ignores_untrusted_xff_and_uses_rightmost_hop_when_trusted() {
        let mut headers = HeaderMap::new();
        headers.insert(
            HeaderName::from_static("x-forwarded-for"),
            HeaderValue::from_static("1.2.3.4, 203.0.113.55"),
        );
        let peer: IpAddr = "127.0.0.1".parse().unwrap();

        // Untrusted proxy: MUST ignore client-spoofed x-forwarded-for
        assert_eq!(
            client_rate_key(&headers, Some(peer), false, "all"),
            "mcp:all:127.0.0.1"
        );
        // Trusted proxy: MUST use rightmost proxy-appended IP, not spoofable leftmost IP
        assert_eq!(
            client_rate_key(&headers, Some(peer), true, "all"),
            "mcp:all:203.0.113.55"
        );
    }
}
