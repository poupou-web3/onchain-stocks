use api::handlers;
use api::state::AppState;
use api::uniswap_handlers;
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
        .allow_headers(Any);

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
        );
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
    axum::serve(listener, app).await?;

    Ok(())
}
