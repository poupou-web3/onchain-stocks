use crate::state::AppState;
use crate::x402::X402RouteId;
use axum::Json;
use axum::extract::State;
use serde_json::{Value, json};

/// GET /.well-known/x402.json
/// Machine-readable x402 resource catalog for agents & x402 Bazaar discovery.
pub async fn well_known_x402(State(state): State<AppState>) -> Json<Value> {
    let mut catalog = state.x402.catalog_json(&state.site_url).await;
    if let Some(obj) = catalog.as_object_mut() {
        obj.insert(
            "service".to_string(),
            json!({
                "name": "StockChain Agent API",
                "description": "Tokenized stock liquidity, NAV dislocation scanner, multi-chain portfolio planning, and non-custodial Uniswap UniversalRouter v2.1.2 swap preparation across 10 chains & 7 issuers.",
                "homepage": state.site_url,
                "docs_url": format!("{}/agents", state.site_url),
                "mcp_url": format!("{}/mcp", state.site_url),
                "openapi_url": format!("{}/openapi.json", state.site_url),
                "llms_txt_url": format!("{}/llms.txt", state.site_url),
            }),
        );
    }
    Json(catalog)
}

/// GET /.well-known/agent-card.json
/// Agent-to-Agent (A2A) discovery card advertising MCP, OpenAPI, x402 rails, and Hedera HCS P&L topic.
pub async fn well_known_agent_card(State(state): State<AppState>) -> Json<Value> {
    let x402_catalog = state.x402.catalog_json(&state.site_url).await;
    let hedera_topic = state
        .hedera_ledger
        .config
        .ledger_topic_id
        .as_deref()
        .map(|tid| {
            json!({
                "network": state.hedera_ledger.config.network,
                "topic_id": tid,
                "hashscan_url": state.hedera_ledger.config.hashscan_topic_url(tid),
                "ledger_api": format!("{}/api/v1/hedera/ledger", state.site_url),
            })
        });

    Json(json!({
        "name": "StockChain Tokenized Stocks Agent",
        "description": "Non-blended tokenized stock intelligence across 10 chains (Base, Robinhood Chain, Solana, Ethereum, BSC, X Layer, Ink, HyperEVM, TON, Hedera) and 7 issuers, plus non-custodial Uniswap UniversalRouter v2.1.2 swap preparation.",
        "url": state.site_url,
        "version": "1.0.0",
        "provider": {
            "organization": "StockChain",
            "url": state.site_url
        },
        "capabilities": {
            "streaming": false,
            "mcp": {
                "transport": "streamable-http",
                "url": format!("{}/mcp", state.site_url),
                "protocolVersion": crate::mcp::MCP_PROTOCOL_VERSION
            },
            "x402": {
                "version": 2,
                "mode": state.x402.config.mode.as_str(),
                "catalog_url": format!("{}/.well-known/x402.json", state.site_url),
                "rails": x402_catalog["rails"]
            },
            "openapi": format!("{}/openapi.json", state.site_url),
            "llms_txt": format!("{}/llms.txt", state.site_url),
            "hedera_hcs_ledger": hedera_topic
        },
        "skills": [
            {
                "id": "tokenized-stock-research",
                "name": "Tokenized Stock Liquidity & Dividend Intelligence",
                "description": "Compare non-blended Provider x Chain liquidity, ERC-8056 dividend multipliers, and issuer custody/KYC rules across 10 chains."
            },
            {
                "id": "nav-dislocation-scanner",
                "name": "Cross-Chain NAV Dislocation Scanner (x402)",
                "description": "Live discounts and premiums between DEX pool spot prices and issuer NAV/reference prices."
            },
            {
                "id": "uniswap-swap-preparation",
                "name": "Non-Custodial Uniswap v4/v3/v2 Swap Preparation",
                "description": "Live multi-protocol quotes and unsigned UniversalRouter v2.1.2 + exact 20-min Permit2 execution bundles on Base, Robinhood Chain, Ethereum, and BSC."
            },
            {
                "id": "portfolio-basket-planning",
                "name": "Multi-Stock Basket Chain Planner (x402)",
                "description": "Evaluate up to 25 tickers across 10 chains to find optimal chain coverage and weakest pool liquidity bottlenecks."
            }
        ]
    }))
}

pub fn build_openapi_spec(site_url: &str, x402_mode: &str) -> Value {
    let mut paths = serde_json::Map::new();

    // Free public catalog & research endpoints
    paths.insert(
        "/api/v1/stocks".to_string(),
        json!({
            "get": {
                "operationId": "listStocks",
                "summary": "Search and filter tokenized stocks across 10 chains & 7 issuers",
                "parameters": [
                    { "name": "q", "in": "query", "schema": { "type": "string" } },
                    { "name": "chain", "in": "query", "schema": { "type": "string" } },
                    { "name": "issuer", "in": "query", "schema": { "type": "string" } },
                    { "name": "only_with_liquidity", "in": "query", "schema": { "type": "boolean" } },
                    { "name": "limit", "in": "query", "schema": { "type": "integer", "default": 60 } }
                ],
                "responses": { "200": { "description": "Paginated list of tokenized stocks" } }
            }
        }),
    );
    paths.insert(
        "/api/v1/stocks/{ticker}".to_string(),
        json!({
            "get": {
                "operationId": "getStockDetail",
                "summary": "Get full non-blended deployments, pools, issuer rules, and default route verdict",
                "parameters": [
                    { "name": "ticker", "in": "path", "required": true, "schema": { "type": "string" } },
                    { "name": "include_history", "in": "query", "schema": { "type": "boolean" } }
                ],
                "responses": {
                    "200": { "description": "Stock detail payload" },
                    "404": { "description": "Ticker not found" }
                }
            }
        }),
    );
    paths.insert(
        "/api/v1/stocks/{ticker}/decision".to_string(),
        json!({
            "get": {
                "operationId": "getStockDecision",
                "summary": "Evaluate best venue for a specific order size, KYC preference, dividend preference, and jurisdiction",
                "parameters": [
                    { "name": "ticker", "in": "path", "required": true, "schema": { "type": "string" } },
                    { "name": "order_size_usd", "in": "query", "schema": { "type": "number", "default": 5000 } },
                    { "name": "prefer_no_kyc", "in": "query", "schema": { "type": "boolean", "default": false } },
                    { "name": "dividend_pref", "in": "query", "schema": { "type": "string", "enum": ["any", "auto_reinvest", "cash_usd"] } },
                    { "name": "jurisdiction", "in": "query", "schema": { "type": "string", "enum": ["non_us", "us", "unknown"] } }
                ],
                "responses": { "200": { "description": "Ranked route recommendations and warnings" } }
            }
        }),
    );
    paths.insert(
        "/api/v1/hedera/ledger".to_string(),
        json!({
            "get": {
                "operationId": "getHederaServiceAgentLedger",
                "summary": "Live Hedera Service-Agent Revenue & Cost P&L ledger with HCS messages and HashScan links",
                "responses": { "200": { "description": "Live P&L ledger snapshot" } }
            }
        }),
    );

    // Paid x402 agent endpoints
    for route in X402RouteId::ALL {
        let method = route.method().to_ascii_lowercase();
        let price_usd = route.default_micro_usdc() as f64 / 1_000_000.0;
        let mut op = json!({
            "operationId": format!("agent_{}", route.id()),
            "summary": route.description(),
            "x-x402": {
                "version": 2,
                "mode": x402_mode,
                "base_price_usd": price_usd,
                "rails": ["base:usdc", "hedera:blocky402"],
                "payment_request_header": "PAYMENT-SIGNATURE",
                "payment_challenge_header": "PAYMENT-REQUIRED",
                "payment_receipt_header": "PAYMENT-RESPONSE"
            },
            "responses": {
                "200": {
                    "description": "Fulfilled agent intelligence / execution bundle",
                    "headers": {
                        "PAYMENT-RESPONSE": {
                            "description": "Base64-encoded x402 v2 settlement receipt",
                            "schema": { "type": "string" }
                        }
                    }
                },
                "402": {
                    "description": "Payment Required — inspect PAYMENT-REQUIRED header or JSON body for Base USDC and Hedera Blocky402 payment requirements",
                    "headers": {
                        "PAYMENT-REQUIRED": {
                            "description": "Base64-encoded x402 v2 PaymentRequired object",
                            "schema": { "type": "string" }
                        }
                    }
                }
            }
        });
        if method == "post" {
            op["requestBody"] = json!({
                "required": true,
                "content": {
                    "application/json": { "schema": { "type": "object" } }
                }
            });
        }
        let mut path_item = serde_json::Map::new();
        path_item.insert(method, op);
        paths.insert(route.path().to_string(), Value::Object(path_item));
    }

    json!({
        "openapi": "3.1.0",
        "info": {
            "title": "StockChain Agent & Tokenized Stocks API",
            "version": "1.0.0",
            "description": "Non-blended tokenized stock liquidity across 10 chains & 7 issuers, live Uniswap v4/v3/v2 execution quotes, Streamable HTTP MCP (/mcp), and x402 micropayment endpoints (Base USDC + Hedera Blocky402)."
        },
        "servers": [{ "url": site_url }],
        "paths": paths
    })
}

/// GET /openapi.json
pub async fn get_openapi_json(State(state): State<AppState>) -> Json<Value> {
    Json(build_openapi_spec(
        &state.site_url,
        state.x402.config.mode.as_str(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openapi_spec_contains_all_x402_agent_routes_with_402_responses() {
        let spec = build_openapi_spec("https://stockchain.app", "enforced");
        assert_eq!(spec["openapi"], "3.1.0");
        let paths = spec["paths"].as_object().unwrap();
        for route in X402RouteId::ALL {
            let item = paths.get(route.path()).expect("x402 path must exist");
            let method = route.method().to_ascii_lowercase();
            assert!(
                item[&method]["responses"]["402"].is_object(),
                "route {} must document 402 response",
                route.path()
            );
        }
    }
}
