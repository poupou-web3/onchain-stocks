use crate::state::AppState;
use crate::x402::X402RouteId;
use axum::Json;
use axum::extract::State;
use serde_json::{Value, json};

fn extract_host(site_url: &str) -> String {
    let trimmed = site_url.trim();
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let authority = without_scheme.split('/').next().unwrap_or(without_scheme);
    authority
        .strip_suffix(":443")
        .unwrap_or(authority)
        .to_string()
}

/// GET /.well-known/x402.json
/// Machine-readable x402 resource catalog for agents & x402 Bazaar discovery.
pub async fn well_known_x402(State(state): State<AppState>) -> Json<Value> {
    let mut catalog = state.x402.catalog_json(&state.site_url).await;
    if let Some(obj) = catalog.as_object_mut() {
        obj.insert(
            "service".to_string(),
            json!({
                "name": "Stocks 0nchain Agent API",
                "description": "Tokenized stock liquidity, NAV dislocation scanner, multi-chain portfolio planning, and non-custodial Uniswap UniversalRouter v2.1.2 swap preparation across 7+ chains & 9 issuers.",
                "homepage": state.site_url,
                "docs_url": format!("{}/agents", state.site_url),
                "mcp_url": format!("{}/mcp", state.site_url),
                "mcp_server_card_url": format!("{}/.well-known/mcp/server-card.json", state.site_url),
                "openapi_url": format!("{}/openapi.json", state.site_url),
                "llms_txt_url": format!("{}/llms.txt", state.site_url),
            }),
        );
    }
    Json(catalog)
}

/// GET /.well-known/mcp/server-card.json
/// Static MCP Server Card (modelcontextprotocol.io/schemas/v1/server-card.schema.json).
pub fn build_mcp_server_card(site_url: &str) -> Value {
    let base = site_url.trim_end_matches('/');
    json!({
        "$schema": "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
        "name": "dev.0nchain.stocks/stocks-0nchain",
        "title": "Stocks 0nchain MCP Server",
        "description": "Search tokenized stocks across chains and issuers with non-blended Provider x Chain liquidity, evaluate trade routes, inspect issuer rules, and prepare non-custodial Uniswap UniversalRouter v2.1.2 quotes.",
        "version": "1.0.0",
        "serverInfo": {
            "name": "stocks-0nchain",
            "title": "Stocks 0nchain MCP Server",
            "version": "1.0.0"
        },
        "protocolVersion": crate::mcp::MCP_PROTOCOL_VERSION,
        "supportedProtocolVersions": [
            crate::mcp::MCP_PROTOCOL_VERSION,
            "2024-11-05"
        ],
        "remotes": [
            {
                "type": "streamable-http",
                "url": format!("{base}/mcp")
            }
        ],
        "websiteUrl": base,
        "documentation": format!("{base}/agents")
    })
}

pub async fn well_known_mcp_server_card(State(state): State<AppState>) -> Json<Value> {
    Json(build_mcp_server_card(&state.site_url))
}

/// GET /.well-known/poppy.json
/// Personal Agent Protocol 1.0 discovery document.
pub fn build_poppy_manifest(site_url: &str) -> Value {
    let base = site_url.trim_end_matches('/');
    let domain = extract_host(base);
    json!({
        "protocol_version": "1.0",
        "organization": {
            "name": "Stocks 0nchain",
            "domain": domain
        },
        "web": {},
        "apis": [
            {
                "type": "openapi",
                "url": format!("{base}/openapi.json"),
                "description": "OpenAPI 3.1 REST and x402 API for non-blended tokenized stock liquidity, venue decisions, and swap preparation."
            },
            {
                "type": "mcp",
                "url": format!("{base}/mcp"),
                "description": "Streamable HTTP Model Context Protocol server exposing free read-only tokenized stock research and route evaluation tools."
            }
        ],
        "agent": {
            "protocols": [
                {
                    "type": "a2a",
                    "endpoint": format!("{base}/.well-known/agent-card.json"),
                    "description": "A2A capability card advertising Stocks 0nchain MCP, OpenAPI, and x402 skills."
                }
            ]
        }
    })
}

pub async fn well_known_poppy(State(state): State<AppState>) -> Json<Value> {
    Json(build_poppy_manifest(&state.site_url))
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
        "name": "Stocks 0nchain Tokenized Stocks Agent",
        "description": "Non-blended tokenized stock intelligence across Base, Robinhood Chain, Solana, Ethereum, BSC, Arbitrum, and Hedera plus non-custodial Uniswap UniversalRouter v2.1.2 swap preparation.",
        "url": state.site_url,
        "version": "1.0.0",
        "provider": {
            "organization": "Stocks 0nchain",
            "url": state.site_url
        },
        "capabilities": {
            "streaming": false,
            "mcp": {
                "transport": "streamable-http",
                "url": format!("{}/mcp", state.site_url),
                "server_card_url": format!("{}/.well-known/mcp/server-card.json", state.site_url),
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
                "description": "Compare non-blended Provider x Chain liquidity, ERC-8056 dividend multipliers, and issuer custody/KYC rules across chains."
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
                "description": "Evaluate up to 25 tickers across chains to find optimal chain coverage and weakest pool liquidity bottlenecks."
            }
        ]
    }))
}

fn json_error_response(description: &str, schema_ref: &str) -> Value {
    json!({
        "description": description,
        "content": {
            "application/json": {
                "schema": { "$ref": schema_ref }
            }
        }
    })
}

pub fn build_openapi_spec(site_url: &str, x402_mode: &str) -> Value {
    let mut paths = serde_json::Map::new();

    // Free public catalog & research endpoints
    paths.insert(
        "/api/v1/stocks".to_string(),
        json!({
            "get": {
                "operationId": "listStocks",
                "summary": "Search and filter tokenized stocks across active chains and issuers",
                "description": "Returns a paginated list of tokenized equities and ETFs with non-blended best-venue liquidity, 24h volume, and reference prices. Pass the 1-based page and limit query parameters to paginate; follow next_page to fetch subsequent pages and stop when has_more is false or next_page is null.",
                "x-pagination": {
                    "style": "page",
                    "page_param": "page",
                    "limit_param": "limit",
                    "next_field": "next_page",
                    "has_more_field": "has_more",
                    "total_pages_field": "total_pages",
                    "stop_condition": "Stop paginating when has_more is false, next_page is null, or page >= total_pages."
                },
                "parameters": [
                    {
                        "name": "q",
                        "in": "query",
                        "description": "Case-insensitive search query matching stock ticker, company name, or token contract address.",
                        "schema": { "type": "string" }
                    },
                    {
                        "name": "chain",
                        "in": "query",
                        "description": "Filter by canonical chain slug (e.g. base, robinhood, solana, ethereum, bsc, arbitrum, hedera).",
                        "schema": { "type": "string" }
                    },
                    {
                        "name": "issuer",
                        "in": "query",
                        "description": "Filter by issuer identifier (e.g. robinhood, xstocks, ondo, coinbase, binance, backpack, dinari, reality, sodax).",
                        "schema": { "type": "string" }
                    },
                    {
                        "name": "only_with_liquidity",
                        "in": "query",
                        "description": "When true, return only stocks that currently have indexed DEX liquidity.",
                        "schema": { "type": "boolean" }
                    },
                    {
                        "name": "page",
                        "in": "query",
                        "description": "1-based page number to fetch; increment using next_page until has_more is false.",
                        "schema": { "type": "integer", "minimum": 1, "default": 1 }
                    },
                    {
                        "name": "limit",
                        "in": "query",
                        "description": "Maximum number of stock records to return per page (1 to 500).",
                        "schema": { "type": "integer", "minimum": 1, "maximum": 500, "default": 60 }
                    }
                ],
                "responses": {
                    "200": {
                        "description": "Paginated list of tokenized stocks. Follow the Link header (rel=\"next\") or next_page field to request the next page; stop when has_more is false or Link/next_page is omitted.",
                        "headers": {
                            "Link": {
                                "description": "RFC 8288 pagination header with rel=\"next\" pointing to the next page URL; omitted on the final page.",
                                "schema": { "type": "string" }
                            }
                        },
                        "content": {
                            "application/json": {
                                "schema": { "$ref": "#/components/schemas/StockListResponse" }
                            }
                        }
                    },
                    "400": json_error_response("Invalid query parameters", "#/components/schemas/ErrorResponse"),
                    "400": json_error_response("Invalid request parameters", "#/components/schemas/ErrorResponse"),
                    "500": json_error_response("Internal server error", "#/components/schemas/ErrorResponse"),
                    "default": json_error_response("Unexpected error", "#/components/schemas/ErrorResponse")
                }
            }
        }),
    );

    paths.insert(
        "/api/v1/stocks/{ticker}".to_string(),
        json!({
            "get": {
                "operationId": "getStockDetail",
                "summary": "Get full non-blended deployments, pools, issuer rules, and default route verdict",
                "description": "Returns every issuer x chain deployment, observed DEX pool, issuer custody/dividend rules, and default venue ranking for a ticker.",
                "parameters": [
                    {
                        "name": "ticker",
                        "in": "path",
                        "required": true,
                        "description": "Underlying equity or ETF ticker symbol (e.g. NVDA, TSLA, AAPL, SPY).",
                        "schema": { "type": "string" }
                    },
                    {
                        "name": "include_history",
                        "in": "query",
                        "description": "When true, embed hourly historical price and liquidity snapshots in the response.",
                        "schema": { "type": "boolean" }
                    }
                ],
                "responses": {
                    "200": {
                        "description": "Stock detail payload",
                        "content": {
                            "application/json": {
                                "schema": { "$ref": "#/components/schemas/StockDetailResponse" }
                            }
                        }
                    },
                    "404": json_error_response("Ticker not found in catalog", "#/components/schemas/ErrorResponse"),
                    "400": json_error_response("Invalid request parameters", "#/components/schemas/ErrorResponse"),
                    "500": json_error_response("Internal server error", "#/components/schemas/ErrorResponse"),
                    "default": json_error_response("Unexpected error", "#/components/schemas/ErrorResponse")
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
                "description": "Scores every non-blended issuer x chain venue for a given USD order size and returns ranked execution recommendations and risk warnings.",
                "parameters": [
                    {
                        "name": "ticker",
                        "in": "path",
                        "required": true,
                        "description": "Underlying equity or ETF ticker symbol to evaluate (e.g. NVDA, TSLA).",
                        "schema": { "type": "string" }
                    },
                    {
                        "name": "order_size_usd",
                        "in": "query",
                        "description": "Target trade notional size in USD used to estimate price impact and venue depth.",
                        "schema": { "type": "number", "minimum": 1, "default": 5000 }
                    },
                    {
                        "name": "prefer_no_kyc",
                        "in": "query",
                        "description": "When true, prioritize permissionless DEX venues that do not require wallet whitelisting or KYC.",
                        "schema": { "type": "boolean", "default": false }
                    },
                    {
                        "name": "dividend_pref",
                        "in": "query",
                        "description": "Preferred dividend handling model: any, auto_reinvest (multiplier/wrapper), or cash_usd.",
                        "schema": { "type": "string", "enum": ["any", "auto_reinvest", "cash_usd"] }
                    },
                    {
                        "name": "jurisdiction",
                        "in": "query",
                        "description": "Trader jurisdiction profile used to surface issuer eligibility warnings.",
                        "schema": { "type": "string", "enum": ["non_us", "us", "unknown"] }
                    }
                ],
                "responses": {
                    "200": {
                        "description": "Ranked route recommendations and warnings",
                        "content": {
                            "application/json": {
                                "schema": { "$ref": "#/components/schemas/DecisionResponse" }
                            }
                        }
                    },
                    "400": json_error_response("Invalid decision parameters", "#/components/schemas/ErrorResponse"),
                    "404": json_error_response("Ticker not found in catalog", "#/components/schemas/ErrorResponse"),
                    "400": json_error_response("Invalid request parameters", "#/components/schemas/ErrorResponse"),
                    "500": json_error_response("Internal server error", "#/components/schemas/ErrorResponse"),
                    "default": json_error_response("Unexpected error", "#/components/schemas/ErrorResponse")
                }
            }
        }),
    );

    paths.insert(
        "/api/v1/hedera/ledger".to_string(),
        json!({
            "get": {
                "operationId": "getHederaServiceAgentLedger",
                "summary": "Live Hedera Service-Agent Revenue & Cost P&L ledger with HCS messages and HashScan links",
                "description": "Returns transparent on-chain Hedera Consensus Service (HCS) revenue receipts, operating outlays, and net P&L for the service agent.",
                "responses": {
                    "200": {
                        "description": "Live P&L ledger snapshot",
                        "content": {
                            "application/json": {
                                "schema": { "$ref": "#/components/schemas/HederaLedgerResponse" }
                            }
                        }
                    },
                    "400": json_error_response("Invalid request parameters", "#/components/schemas/ErrorResponse"),
                    "500": json_error_response("Internal server error", "#/components/schemas/ErrorResponse"),
                    "default": json_error_response("Unexpected error", "#/components/schemas/ErrorResponse")
                }
            }
        }),
    );

    // Paid x402 agent endpoints
    for route in X402RouteId::ALL {
        let method = route.method().to_ascii_lowercase();
        let price_usd = route.default_micro_usdc() as f64 / 1_000_000.0;

        let (success_schema_ref, request_schema_ref, extra_desc, params, is_batch) = match route {
            X402RouteId::Dislocations => (
                "#/components/schemas/DislocationsResponse",
                None,
                "Scans active DEX pools against issuer NAV/reference prices to surface cross-chain discounts and premiums.",
                Some(json!([
                    {
                        "name": "min_tvl_usd",
                        "in": "query",
                        "description": "Minimum venue DEX liquidity in USD required to include a dislocation signal.",
                        "schema": { "type": "number", "default": 50000 }
                    },
                    {
                        "name": "min_abs_bps",
                        "in": "query",
                        "description": "Minimum absolute spread in basis points between DEX spot and reference price.",
                        "schema": { "type": "number", "default": 25 }
                    },
                    {
                        "name": "limit",
                        "in": "query",
                        "description": "Maximum number of dislocation rows to return (1 to 100).",
                        "schema": { "type": "integer", "minimum": 1, "maximum": 100, "default": 25 }
                    }
                ])),
                false,
            ),
            X402RouteId::Screener => (
                "#/components/schemas/ScreenerResponse",
                None,
                "Returns structured tokenized-stock screener rows (up to 500 stocks) filterable by chain, issuer, and minimum liquidity.",
                Some(json!([
                    {
                        "name": "chain",
                        "in": "query",
                        "description": "Optional canonical chain slug filter (e.g. base, robinhood, solana, ethereum, bsc).",
                        "schema": { "type": "string" }
                    },
                    {
                        "name": "issuer",
                        "in": "query",
                        "description": "Optional issuer identifier filter (e.g. robinhood, xstocks, ondo, coinbase).",
                        "schema": { "type": "string" }
                    },
                    {
                        "name": "limit",
                        "in": "query",
                        "description": "Maximum number of screener entries to return (1 to 500).",
                        "schema": { "type": "integer", "minimum": 1, "maximum": 500, "default": 100 }
                    }
                ])),
                false,
            ),
            X402RouteId::RouteAndQuote => (
                "#/components/schemas/RouteAndQuoteResponse",
                Some("#/components/schemas/RouteAndQuoteRequest"),
                "Combines venue decision ranking with a live Uniswap v4/v3/v2 execution quote and NAV spread check. Idempotent read-only computation: safe to retry without on-chain side effects; if paying via x402, each PAYMENT-SIGNATURE transaction is single-use and replay-protected, so do not reuse a settled signature on retry — request a fresh 402 challenge instead.",
                None,
                false,
            ),
            X402RouteId::SwapPrepare => (
                "#/components/schemas/SwapPrepareResponse",
                Some("#/components/schemas/SwapPrepareRequest"),
                "Read-only builder for unsigned non-custodial Uniswap UniversalRouter v2.1.2 calldata and a 20-minute Permit2 EIP-712 payload for wallet signing. This operation is idempotent and repeating the action is safe because it never broadcasts transactions or mutates server state; after an uncertain result, clients may safely retry with the same inputs (obtaining a fresh 402 challenge if a previous x402 payment settled).",
                None,
                false,
            ),
            X402RouteId::PortfolioPlan => (
                "#/components/schemas/PortfolioPlanResponse",
                Some("#/components/schemas/PortfolioPlanRequest"),
                "Batch portfolio execution planner accepting up to 25 ticker allocations per request and returning per-leg venue routing and liquidity bottleneck analysis across chains. Idempotent read-only planning action: safe to retry without side effects; if paying via x402, do not replay an already-settled PAYMENT-SIGNATURE — request a fresh 402 challenge on retry.",
                None,
                true,
            ),
        };

        let mut op = json!({
            "operationId": format!("agent_{}", route.id()),
            "summary": route.description(),
            "description": extra_desc,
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
                    },
                    "content": {
                        "application/json": {
                            "schema": { "$ref": success_schema_ref }
                        }
                    }
                },
                "400": json_error_response("Invalid request payload or parameters", "#/components/schemas/ErrorResponse"),
                "402": {
                    "description": "Payment Required — inspect PAYMENT-REQUIRED header or JSON body for Base USDC and Hedera Blocky402 payment requirements",
                    "headers": {
                        "PAYMENT-REQUIRED": {
                            "description": "Base64-encoded x402 v2 PaymentRequired object",
                            "schema": { "type": "string" }
                        }
                    },
                    "content": {
                        "application/json": {
                            "schema": { "$ref": "#/components/schemas/PaymentRequiredResponse" }
                        }
                    }
                },
                "429": {
                    "description": "Rate limit exceeded; retry after the Retry-After delay",
                    "headers": {
                        "Retry-After": {
                            "description": "Number of seconds to wait before retrying",
                            "schema": { "type": "integer" }
                        }
                    },
                    "content": {
                        "application/json": {
                            "schema": { "$ref": "#/components/schemas/ErrorResponse" }
                        }
                    }
                },
                "500": json_error_response("Internal server error", "#/components/schemas/ErrorResponse")
            }
        });

        if let Some(p) = params {
            op["parameters"] = p;
        }
        if is_batch {
            op["x-batch"] = json!(true);
            op["x-batch-max-items"] = json!(25);
        }
        if method == "post" {
            op["x-idempotency"] = json!({
                "safe_to_retry": true,
                "note": "Read-only / non-custodial quoting and unsigned calldata preparation. Do not reuse a settled x402 PAYMENT-SIGNATURE; obtain a fresh 402 challenge before retrying."
            });
            if let Some(req_ref) = request_schema_ref {
                op["requestBody"] = json!({
                    "required": true,
                    "description": "JSON request parameters for this agent operation.",
                    "content": {
                        "application/json": {
                            "schema": { "$ref": req_ref }
                        }
                    }
                });
            }
        }

        let mut path_item = serde_json::Map::new();
        path_item.insert(method, op);
        paths.insert(route.path().to_string(), Value::Object(path_item));
    }

    json!({
        "openapi": "3.1.0",
        "info": {
            "title": "Stocks 0nchain Agent & Tokenized Stocks API",
            "version": "1.0.0",
            "description": "Non-blended tokenized stock liquidity across active EVM and Solana chains, live Uniswap v4/v3/v2 execution quotes, Streamable HTTP MCP (/mcp), and x402 micropayment endpoints (Base USDC + Hedera Blocky402)."
        },
        "servers": [{ "url": site_url }],
        "paths": paths,
        "components": {
            "schemas": {
                "ErrorResponse": {
                    "type": "object",
                    "required": ["code", "message", "error"],
                    "properties": {
                        "code": { "type": "string", "description": "Stable machine-readable error code (e.g. BAD_REQUEST, NOT_FOUND, TOO_MANY_REQUESTS)." },
                        "message": { "type": "string", "description": "Human-readable error explanation." },
                        "detail": { "type": "string", "description": "Optional diagnostic details for resolving the error." },
                        "error": { "type": "string", "description": "Backward-compatible error summary matching message." },
                        "status": { "type": "integer", "description": "HTTP status code." }
                    }
                },
                "PaymentRequirement": {
                    "type": "object",
                    "required": ["scheme", "network", "asset", "amount", "payTo"],
                    "properties": {
                        "scheme": { "type": "string" },
                        "network": { "type": "string" },
                        "asset": { "type": "string" },
                        "amount": { "type": "string" },
                        "payTo": { "type": "string" },
                        "maxTimeoutSeconds": { "type": "integer" }
                    }
                },
                "PaymentRequiredResponse": {
                    "type": "object",
                    "required": ["x402Version", "accepts"],
                    "properties": {
                        "x402Version": { "type": "integer" },
                        "error": { "type": "string" },
                        "accepts": {
                            "type": "array",
                            "items": { "$ref": "#/components/schemas/PaymentRequirement" }
                        }
                    }
                },
                "StockSummary": {
                    "type": "object",
                    "required": ["ticker", "name"],
                    "properties": {
                        "ticker": { "type": "string" },
                        "name": { "type": "string" },
                        "instrument_type": { "type": "string" },
                        "total_all_tvl_usd": { "type": "number" },
                        "total_volume_24h_usd": { "type": "number" },
                        "reference_price_usd": { "type": ["number", "null"] },
                        "chains_count": { "type": "integer" },
                        "providers_count": { "type": "integer" }
                    }
                },
                "StockListResponse": {
                    "type": "object",
                    "required": ["items", "total", "page", "limit", "total_pages", "has_more"],
                    "properties": {
                        "items": {
                            "type": "array",
                            "description": "Tokenized stock records for the requested page.",
                            "items": { "$ref": "#/components/schemas/StockSummary" }
                        },
                        "total": { "type": "integer", "description": "Total number of matching stocks across all pages." },
                        "page": { "type": "integer", "description": "Current 1-based page number." },
                        "limit": { "type": "integer", "description": "Maximum number of items returned per page." },
                        "total_pages": { "type": "integer", "description": "Total number of available pages; stop when page >= total_pages." },
                        "has_more": { "type": "boolean", "description": "True when additional pages are available; stop paginating when false." },
                        "next_page": { "type": "integer", "minimum": 2, "description": "Next 1-based page number to pass to the page query parameter; omitted when on the final page." }
                    }
                },
                "StockDetailResponse": {
                    "type": "object",
                    "required": ["underlying", "deployments", "pools", "issuers"],
                    "properties": {
                        "underlying": { "type": "object" },
                        "deployments": { "type": "array", "items": { "type": "object" } },
                        "pools": { "type": "array", "items": { "type": "object" } },
                        "issuers": { "type": "array", "items": { "type": "object" } }
                    }
                },
                "DecisionVenue": {
                    "type": "object",
                    "required": ["chain_id", "issuer_id", "score"],
                    "properties": {
                        "chain_id": { "type": "string" },
                        "issuer_id": { "type": "string" },
                        "token_symbol": { "type": "string" },
                        "score": { "type": "number" },
                        "stable_tvl_usd": { "type": "number" },
                        "uniswap_stable_tvl_usd": { "type": "number" },
                        "warnings": { "type": "array", "items": { "type": "string" } }
                    }
                },
                "DecisionResponse": {
                    "type": "object",
                    "required": ["ticker", "order_size_usd", "venues"],
                    "properties": {
                        "ticker": { "type": "string" },
                        "order_size_usd": { "type": "number" },
                        "recommended": { "type": ["object", "null"] },
                        "venues": {
                            "type": "array",
                            "items": { "$ref": "#/components/schemas/DecisionVenue" }
                        }
                    }
                },
                "HederaLedgerResponse": {
                    "type": "object",
                    "required": ["network", "counterparty_revenue_usd", "operating_costs_usd", "net_profit_usd"],
                    "properties": {
                        "network": { "type": "string" },
                        "topic_id": { "type": ["string", "null"] },
                        "counterparty_revenue_usd": { "type": "number" },
                        "operating_costs_usd": { "type": "number" },
                        "net_profit_usd": { "type": "number" },
                        "entries": { "type": "array", "items": { "type": "object" } }
                    }
                },
                "DislocationItem": {
                    "type": "object",
                    "required": ["ticker", "chain_id", "issuer_id", "spread_bps"],
                    "properties": {
                        "ticker": { "type": "string" },
                        "chain_id": { "type": "string" },
                        "issuer_id": { "type": "string" },
                        "dex_price_usd": { "type": "number" },
                        "reference_price_usd": { "type": "number" },
                        "spread_bps": { "type": "number" },
                        "tvl_usd": { "type": "number" }
                    }
                },
                "DislocationsResponse": {
                    "type": "object",
                    "required": ["count", "items"],
                    "properties": {
                        "count": { "type": "integer" },
                        "items": {
                            "type": "array",
                            "items": { "$ref": "#/components/schemas/DislocationItem" }
                        }
                    }
                },
                "ScreenerResponse": {
                    "type": "object",
                    "required": ["count", "items"],
                    "properties": {
                        "count": { "type": "integer" },
                        "items": {
                            "type": "array",
                            "items": { "$ref": "#/components/schemas/StockSummary" }
                        }
                    }
                },
                "RouteAndQuoteRequest": {
                    "type": "object",
                    "required": ["ticker", "amount_usd"],
                    "properties": {
                        "ticker": { "type": "string", "description": "Underlying equity or ETF ticker (e.g. NVDA)." },
                        "amount_usd": { "type": "number", "minimum": 1, "description": "Trade size in USD." },
                        "side": { "type": "string", "enum": ["buy", "sell"], "default": "buy" },
                        "chain": { "type": "string", "description": "Optional preferred chain slug." },
                        "slippage_bps": { "type": "integer", "minimum": 1, "maximum": 5000, "default": 50 }
                    }
                },
                "RouteAndQuoteResponse": {
                    "type": "object",
                    "required": ["ticker", "decision"],
                    "properties": {
                        "ticker": { "type": "string" },
                        "decision": { "$ref": "#/components/schemas/DecisionResponse" },
                        "quote": { "type": ["object", "null"] },
                        "trade_url": { "type": "string" }
                    }
                },
                "SwapPrepareRequest": {
                    "type": "object",
                    "required": ["ticker", "chain", "wallet_address", "amount_usd"],
                    "properties": {
                        "ticker": { "type": "string", "description": "Underlying stock ticker." },
                        "chain": { "type": "string", "description": "EVM chain slug (base, robinhood, ethereum, bsc)." },
                        "wallet_address": { "type": "string", "description": "Non-custodial EVM wallet address signing the swap." },
                        "amount_usd": { "type": "number", "minimum": 1, "description": "Trade notional in USD." },
                        "side": { "type": "string", "enum": ["buy", "sell"], "default": "buy" },
                        "slippage_bps": { "type": "integer", "minimum": 1, "maximum": 5000, "default": 50 }
                    }
                },
                "SwapPrepareResponse": {
                    "type": "object",
                    "required": ["chain_id", "universal_router", "quote"],
                    "properties": {
                        "chain_id": { "type": "integer" },
                        "universal_router": { "type": "string" },
                        "quote": { "type": "object" },
                        "transaction": { "type": ["object", "null"] },
                        "permit2_typed_data": { "type": ["object", "null"] }
                    }
                },
                "PortfolioAllocationInput": {
                    "type": "object",
                    "required": ["ticker", "amount_usd"],
                    "properties": {
                        "ticker": { "type": "string", "description": "Equity or ETF ticker symbol." },
                        "amount_usd": { "type": "number", "minimum": 1, "description": "Target allocation in USD." }
                    }
                },
                "PortfolioPlanRequest": {
                    "type": "object",
                    "required": ["allocations"],
                    "properties": {
                        "allocations": {
                            "type": "array",
                            "minItems": 1,
                            "maxItems": 25,
                            "description": "Batch list of up to 25 ticker allocations to evaluate across chains.",
                            "items": { "$ref": "#/components/schemas/PortfolioAllocationInput" }
                        },
                        "prefer_no_kyc": { "type": "boolean", "default": false }
                    }
                },
                "PortfolioPlanLeg": {
                    "type": "object",
                    "required": ["ticker", "amount_usd"],
                    "properties": {
                        "ticker": { "type": "string" },
                        "amount_usd": { "type": "number" },
                        "best_chain": { "type": ["string", "null"] },
                        "best_issuer": { "type": ["string", "null"] },
                        "stable_tvl_usd": { "type": "number" },
                        "estimated_impact_bps": { "type": ["number", "null"] }
                    }
                },
                "PortfolioPlanResponse": {
                    "type": "object",
                    "required": ["total_usd", "legs"],
                    "properties": {
                        "total_usd": { "type": "number" },
                        "recommended_chain": { "type": ["string", "null"] },
                        "legs": {
                            "type": "array",
                            "items": { "$ref": "#/components/schemas/PortfolioPlanLeg" }
                        }
                    }
                }
            }
        }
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
    fn openapi_spec_contains_all_x402_agent_routes_with_schemas_and_descriptions() {
        let spec = build_openapi_spec("https://stocks.0nchain.dev", "enforced");
        assert_eq!(spec["openapi"], "3.1.0");
        assert!(spec["components"]["schemas"]["ErrorResponse"].is_object());
        let paths = spec["paths"].as_object().unwrap();
        for (path, item) in paths {
            for (method, op) in item.as_object().unwrap() {
                let responses = op["responses"].as_object().unwrap();
                assert!(
                    responses["200"]["content"]["application/json"]["schema"].is_object(),
                    "{method} {path} must declare 200 JSON schema"
                );
                let has_err = responses.iter().any(|(code, resp)| {
                    (code.starts_with('4') || code.starts_with('5'))
                        && resp["content"]["application/json"]["schema"].is_object()
                });
                assert!(has_err, "{method} {path} must declare structured JSON error schema");
                if let Some(params) = op.get("parameters").and_then(Value::as_array) {
                    for p in params {
                        assert!(
                            p.get("description")
                                .and_then(Value::as_str)
                                .is_some_and(|d| !d.trim().is_empty()),
                            "param {} on {path} must have description",
                            p["name"]
                        );
                    }
                }
            }
        }
        for route in X402RouteId::ALL {
            let item = paths.get(route.path()).expect("x402 path must exist");
            let method = route.method().to_ascii_lowercase();
            assert!(
                item[&method]["responses"]["402"]["content"]["application/json"]["schema"]
                    .is_object(),
                "route {} must document structured 402 response",
                route.path()
            );
        }
    }

    #[test]
    fn mcp_server_card_and_poppy_manifest_follow_specs() {
        let card = build_mcp_server_card("https://stocks.0nchain.dev");
        assert_eq!(
            card["$schema"],
            "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json"
        );
        assert_eq!(card["remotes"][0]["url"], "https://stocks.0nchain.dev/mcp");

        let poppy = build_poppy_manifest("https://stocks.0nchain.dev");
        assert_eq!(poppy["organization"]["name"], "Stocks 0nchain");
        assert_eq!(poppy["organization"]["domain"], "stocks.0nchain.dev");
        assert_eq!(poppy["apis"].as_array().unwrap().len(), 2);
    }
}
