use api::agent_handlers;
use api::discovery;
use api::handlers;
use api::hedera_ledger::{self, HederaLedgerClient, HederaLedgerConfig};
use api::mcp;
use api::state::AppState;
use api::uniswap_handlers;
use api::x402::{self, RateLimiter, X402Config, X402RouteId, X402Service};
use axum::http::HeaderName;
use axum::middleware;
use axum::routing::{get, post};
use axum::Router;
use indexer::SyncOrchestrator;
use rpc::{ErpcClient, RpcConfig, SolanaRpcClient, SwapFeeConfig, UniswapTradingApiClient};
use sqlx::postgres::PgPoolOptions;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;
use tracing::{error, info};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = dotenvy::dotenv();
    let _ = dotenvy::from_filename("../.env");

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,api=debug,indexer=info,rpc=info")),
        )
        .init();

    let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
        "postgres://stocks:stocks_dev_password@localhost:5439/tokenized_stocks".to_string()
    });
    let host = std::env::var("API_HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let port: u16 = std::env::var("API_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8080);

    let pool = PgPoolOptions::new()
        .max_connections(16)
        .connect(&db_url)
        .await?;

    sqlx::migrate!("../../migrations").run(&pool).await?;
    info!("Database migrations verified");

    let rpc = ErpcClient::new(RpcConfig::from_env())?;
    let solana = SolanaRpcClient::from_env()?;
    let uniswap = UniswapTradingApiClient::from_env()?;
    let swap_fee = SwapFeeConfig::from_env();
    info!(
        trading_api_enabled = uniswap.is_enabled(),
        swap_fee_bps = swap_fee.bps,
        swap_fee_active = swap_fee.is_active(),
        "Uniswap swap engine initialized (Trading API + on-chain v4/v3/v2 UniversalRouter 2.1.2)"
    );
    let sync = SyncOrchestrator::new(pool.clone(), rpc.clone(), solana.clone())?;
    let admin_token = std::env::var("ADMIN_TOKEN").ok().filter(|s| !s.trim().is_empty());
    let admin_enabled = admin_token.is_some();
    let site_url = std::env::var("SITE_URL")
        .or_else(|_| std::env::var("VITE_SITE_URL"))
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "http://localhost:3000".to_string());
    let trust_proxy = std::env::var("TRUST_PROXY")
        .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
        .unwrap_or(false);
    let x402_config = X402Config::from_env(swap_fee.recipient);
    if site_url.contains("localhost")
        && (trust_proxy || x402_config.mode != x402::X402Mode::Disabled)
    {
        tracing::warn!(
            %site_url,
            "SITE_URL/VITE_SITE_URL still points to localhost; set SITE_URL before deploying so OpenAPI, MCP, and x402 manifests publish canonical production URLs"
        );
    }
    info!(
        x402_mode = x402_config.mode.as_str(),
        base_rail = x402_config.base_rail.is_some(),
        hedera_rail = x402_config.hedera_rail.is_some(),
        trust_proxy,
        "x402 agent payment middleware initialized"
    );
    let x402 = X402Service::new(x402_config);
    let hedera_ledger = HederaLedgerClient::new(HederaLedgerConfig::from_env());

    let state = AppState {
        pool: pool.clone(),
        rpc,
        solana,
        uniswap,
        swap_fee,
        sync,
        sync_lock: Arc::new(Mutex::new(())),
        admin_token,
        rpc_health: Arc::new(Mutex::new(None)),
        site_url,
        trust_proxy,
        x402,
        hedera_ledger,
        rate_limiter: RateLimiter::new(),
    };

    // Optional periodic background refresh loop
    let bg_enabled = std::env::var("ENABLE_BACKGROUND_SYNC")
        .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
        .unwrap_or(true);
    if bg_enabled {
        let dex_secs: u64 = std::env::var("DEX_SYNC_INTERVAL_SECS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(300);
        let catalog_secs: u64 = std::env::var("CATALOG_SYNC_INTERVAL_SECS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(900);

        let bg_state = state.clone();
        tokio::spawn(async move {
            // If DB is empty on first boot, kick off an initial sync automatically
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM token_deployments")
                .fetch_one(&bg_state.pool)
                .await
                .unwrap_or(0);
            if count == 0 {
                info!("Empty token_deployments table on startup; running initial sync_all");
                if let Ok(_g) = bg_state.sync_lock.try_lock() {
                    if let Err(err) = bg_state.sync.sync_all().await {
                        error!(%err, "Initial background sync failed");
                    }
                }
            }

            let mut dex_tick = tokio::time::interval(Duration::from_secs(dex_secs));
            let mut cat_tick = tokio::time::interval(Duration::from_secs(catalog_secs));
            // Consume immediate first ticks
            dex_tick.tick().await;
            cat_tick.tick().await;

            loop {
                tokio::select! {
                    _ = cat_tick.tick() => {
                        if let Ok(_g) = bg_state.sync_lock.try_lock() {
                            if let Err(err) = bg_state.sync.sync_catalogs().await {
                                error!(%err, "Periodic catalog sync failed");
                            }
                            if let Err(err) = bg_state.sync.sync_onchain().await {
                                error!(%err, "Periodic on-chain sync failed");
                            }
                        }
                    }
                    _ = dex_tick.tick() => {
                        if let Ok(_g) = bg_state.sync_lock.try_lock() {
                            if let Err(err) = bg_state.sync.sync_dex().await {
                                error!(%err, "Periodic DEX sync failed");
                            }
                            let _ = bg_state.sync.sync_snapshots().await;
                        }
                    }
                }
            }
        });
    }

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any)
        .expose_headers([
            HeaderName::from_static("payment-required"),
            HeaderName::from_static("payment-response"),
            HeaderName::from_static("x-payment-response"),
            HeaderName::from_static("mcp-session-id"),
            HeaderName::from_static("mcp-protocol-version"),
        ]);

    let agent_routes = Router::new()
        .route(
            "/api/v1/agent/alpha/dislocations",
            get(agent_handlers::get_alpha_dislocations).layer(middleware::from_fn_with_state(
                state.clone(),
                |st, req, next| x402::enforce_x402_route(X402RouteId::Dislocations, st, req, next),
            )),
        )
        .route(
            "/api/v1/agent/route-and-quote",
            post(agent_handlers::post_route_and_quote).layer(middleware::from_fn_with_state(
                state.clone(),
                |st, req, next| x402::enforce_x402_route(X402RouteId::RouteAndQuote, st, req, next),
            )),
        )
        .route(
            "/api/v1/agent/swap/prepare",
            post(agent_handlers::post_swap_prepare).layer(middleware::from_fn_with_state(
                state.clone(),
                |st, req, next| x402::enforce_x402_route(X402RouteId::SwapPrepare, st, req, next),
            )),
        )
        .route(
            "/api/v1/agent/portfolio/plan",
            post(agent_handlers::post_portfolio_plan).layer(middleware::from_fn_with_state(
                state.clone(),
                |st, req, next| x402::enforce_x402_route(X402RouteId::PortfolioPlan, st, req, next),
            )),
        )
        .route(
            "/api/v1/agent/screener",
            get(agent_handlers::get_agent_screener).layer(middleware::from_fn_with_state(
                state.clone(),
                |st, req, next| x402::enforce_x402_route(X402RouteId::Screener, st, req, next),
            )),
        );

    let app = Router::new()
        .route("/livez", get(handlers::liveness))
        .route("/readyz", get(handlers::readiness))
        .route("/api/v1/health", get(handlers::health))
        .route("/api/v1/chains", get(handlers::get_chains))
        .route("/api/v1/chains/{slug}", get(handlers::get_chain_detail))
        .route("/api/v1/stocks", get(handlers::get_stocks))
        .route("/api/v1/stocks/{ticker}", get(handlers::get_stock_detail))
        .route("/api/v1/stocks/{ticker}/history", get(handlers::get_stock_history))
        .route(
            "/api/v1/stocks/{ticker}/decision",
            get(handlers::get_stock_decision),
        )
        .route("/api/v1/compare", get(handlers::compare_stocks))
        .route("/api/v1/issuers", get(handlers::get_issuers))
        .route("/api/v1/sitemap-data", get(handlers::get_sitemap_data))
        .route("/api/v1/hedera/ledger", get(hedera_ledger::get_hedera_ledger))
        .route("/api/v1/uniswap/config", get(uniswap_handlers::get_uniswap_config))
        .route(
            "/api/v1/uniswap/check-approval",
            post(uniswap_handlers::check_approval),
        )
        .route(
            "/api/v1/uniswap/quote",
            post(uniswap_handlers::get_uniswap_quote),
        )
        .route(
            "/api/v1/uniswap/swap",
            post(uniswap_handlers::build_uniswap_swap),
        )
        .route(
            "/api/v1/uniswap/order",
            post(uniswap_handlers::submit_uniswap_order),
        )
        .route(
            "/mcp",
            post(mcp::mcp_post_handler)
                .get(mcp::mcp_get_info)
                .delete(mcp::mcp_delete_session),
        )
        .route("/openapi.json", get(discovery::get_openapi_json))
        .route(
            "/.well-known/agent-card.json",
            get(discovery::well_known_agent_card),
        )
        .route("/.well-known/x402.json", get(discovery::well_known_x402))
        .merge(agent_routes);
    let app = if admin_enabled {
        app.route("/api/v1/admin/sync", post(handlers::trigger_sync))
    } else {
        app
    };
    let app = app
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
        .layer(cors)
        .with_state(state);

    let addr: SocketAddr = format!("{host}:{port}").parse()?;
    info!(%addr, "Tokenized Stocks Rust API listening");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;

    Ok(())
}
