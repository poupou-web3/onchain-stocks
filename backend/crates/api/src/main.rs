use api::agent_handlers;
use api::analytics::{self, AnalyticsPublisher};
use api::cache::{self, ResponseCache};
use api::discovery;
use api::handlers;
use api::hedera_ledger::{self, HederaLedgerClient, HederaLedgerConfig};
use api::mcp;
use api::metrics as api_metrics;
use api::state::AppState;
use api::turnstile::{self, TurnstileService};
use api::uniswap_handlers;
use api::x402::{self, RateLimiter, X402Config, X402RouteId, X402Service, constant_time_eq};
use axum::Router;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderName, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use indexer::SyncOrchestrator;
use rpc::{ErpcClient, RpcConfig, SolanaRpcClient, SwapFeeConfig, UniswapTradingApiClient};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use std::net::SocketAddr;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::{DefaultMakeSpan, DefaultOnRequest, DefaultOnResponse, TraceLayer};
use tracing::{Level, error, info};
use tracing_subscriber::EnvFilter;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ServiceMode {
    All,
    Api,
    Trade,
    Agent,
}

impl ServiceMode {
    fn from_env() -> Self {
        match std::env::var("SERVICE_MODE")
            .unwrap_or_else(|_| "all".to_string())
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "api" | "read" => Self::Api,
            "trade" | "swap" => Self::Trade,
            "agent" | "mcp" => Self::Agent,
            _ => Self::All,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Api => "api",
            Self::Trade => "trade",
            Self::Agent => "agent",
        }
    }

    fn includes_read(self) -> bool {
        matches!(self, Self::All | Self::Api)
    }

    fn includes_trade(self) -> bool {
        matches!(self, Self::All | Self::Trade)
    }

    fn includes_agent(self) -> bool {
        matches!(self, Self::All | Self::Agent)
    }
}

fn init_tracing() {
    let env_filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,api=info,indexer=info,rpc=info"));
    let json_logs = std::env::var("LOG_FORMAT")
        .map(|v| v.eq_ignore_ascii_case("json"))
        .unwrap_or(false);
    if json_logs {
        tracing_subscriber::fmt()
            .with_env_filter(env_filter)
            .json()
            .flatten_event(true)
            .with_current_span(false)
            .init();
    } else {
        tracing_subscriber::fmt()
            .with_env_filter(env_filter)
            .init();
    }
}

fn pg_connect_options(db_url: &str) -> anyhow::Result<PgConnectOptions> {
    let mut opts = PgConnectOptions::from_str(db_url)?;
    let stmt_cache_cap = std::env::var("DB_STATEMENT_CACHE_CAPACITY")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .or_else(|| db_url.contains("pooler.supabase.com:6543").then_some(0));
    if let Some(cap) = stmt_cache_cap {
        opts = opts.statement_cache_capacity(cap);
    }
    Ok(opts)
}

async fn origin_secret_middleware(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let Some(expected) = state.origin_shared_secret.as_deref() else {
        return next.run(req).await;
    };
    let path = req.uri().path();
    if path == "/livez" || path == "/readyz" {
        return next.run(req).await;
    }
    let provided = req
        .headers()
        .get("x-origin-secret")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !constant_time_eq(provided, expected) {
        return (
            StatusCode::FORBIDDEN,
            axum::Json(serde_json::json!({ "error": "Forbidden" })),
        )
            .into_response();
    }
    next.run(req).await
}

async fn cache_control_middleware(req: Request<Body>, next: Next) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let mut resp = next.run(req).await;

    if resp.headers().contains_key(header::CACHE_CONTROL) {
        return resp;
    }

    let value = if (method == Method::GET || method == Method::HEAD) && resp.status().is_success() {
        if path == "/api/v1/uniswap/config"
            || path == "/openapi.json"
            || path.starts_with("/.well-known/")
        {
            "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400"
        } else if path == "/api/v1/chains"
            || path == "/api/v1/issuers"
            || path == "/api/v1/sitemap-data"
            || (path.starts_with("/api/v1/stocks/") && path.ends_with("/history"))
        {
            "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600"
        } else if path.starts_with("/api/v1/chains/")
            || path.starts_with("/api/v1/stocks")
            || path == "/api/v1/compare"
        {
            "public, max-age=120, s-maxage=600, stale-while-revalidate=900"
        } else {
            "no-store"
        }
    } else {
        "no-store"
    };

    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    resp
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    info!("Shutdown signal received, draining requests and flushing analytics");
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--healthcheck") {
        let port: u16 = std::env::var("PORT")
            .or_else(|_| std::env::var("API_PORT"))
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(8080);
        let healthy = match reqwest::Client::builder()
            .timeout(Duration::from_secs(4))
            .build()
        {
            Ok(client) => matches!(
                client
                    .get(format!("http://127.0.0.1:{port}/readyz"))
                    .send()
                    .await,
                Ok(resp) if resp.status().is_success()
            ),
            Err(_) => false,
        };
        std::process::exit(if healthy { 0 } else { 1 });
    }

    let _ = dotenvy::dotenv();
    let _ = dotenvy::from_filename("../.env");

    init_tracing();

    let service_mode = ServiceMode::from_env();
    let metrics_handle = api_metrics::init_metrics(service_mode.as_str())?;
    let metrics_port: u16 = std::env::var("METRICS_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(9091);
    let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
        "postgres://stocks:stocks_dev_password@localhost:5439/tokenized_stocks".to_string()
    });
    let host = std::env::var("API_HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let port: u16 = std::env::var("PORT")
        .or_else(|_| std::env::var("API_PORT"))
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8080);
    let max_connections: u32 = std::env::var("DB_MAX_CONNECTIONS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(16);

    let pool = PgPoolOptions::new()
        .max_connections(max_connections)
        .min_connections(0)
        .idle_timeout(Duration::from_secs(60))
        .acquire_timeout(Duration::from_secs(10))
        .connect_with(pg_connect_options(&db_url)?)
        .await?;

    let skip_migrations = std::env::var("SKIP_MIGRATIONS")
        .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
        .unwrap_or(false);
    if !skip_migrations {
        sqlx::migrate!("../../migrations").run(&pool).await?;
        info!("Database migrations verified");
    }

    let rpc = ErpcClient::new(RpcConfig::from_env())?;
    let solana = SolanaRpcClient::from_env()?;
    let uniswap = UniswapTradingApiClient::from_env()?;
    let swap_fee = SwapFeeConfig::from_env();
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
    let origin_shared_secret = std::env::var("ORIGIN_SHARED_SECRET")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let turnstile = TurnstileService::from_env(&site_url);
    let analytics = AnalyticsPublisher::from_env(service_mode.as_str());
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
        service_mode = service_mode.as_str(),
        max_connections,
        skip_migrations,
        trading_api_enabled = uniswap.is_enabled(),
        swap_fee_bps = swap_fee.bps,
        swap_fee_active = swap_fee.is_active(),
        x402_mode = x402_config.mode.as_str(),
        base_rail = x402_config.base_rail.is_some(),
        hedera_rail = x402_config.hedera_rail.is_some(),
        turnstile_enabled = turnstile.is_enabled(),
        pubsub_analytics = analytics.is_enabled(),
        origin_secret_enforced = origin_shared_secret.is_some(),
        trust_proxy,
        "Stocks 0nchain Rust API initialized"
    );

    let x402 = X402Service::new(x402_config);
    let hedera_ledger = HederaLedgerClient::new(HederaLedgerConfig::from_env());
    let response_cache = ResponseCache::from_env();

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
        origin_shared_secret,
        turnstile,
        analytics: analytics.clone(),
        x402,
        hedera_ledger,
        rate_limiter: RateLimiter::new(),
        response_cache: response_cache.clone(),
    };

    // Optional periodic background refresh loop (disabled on Cloud Run; handled by Cloud Run Jobs)
    let bg_enabled = std::env::var("ENABLE_BACKGROUND_SYNC")
        .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
        .unwrap_or(service_mode == ServiceMode::All);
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

    let mut app = Router::new()
        .route("/livez", get(handlers::liveness))
        .route("/readyz", get(handlers::readiness))
        .route("/api/v1/health", get(handlers::health));

    if service_mode.includes_read() {
        app = app
            .route("/api/v1/chains", get(handlers::get_chains))
            .route("/api/v1/chains/{slug}", get(handlers::get_chain_detail))
            .route("/api/v1/stocks", get(handlers::get_stocks))
            .route("/api/v1/stocks/{ticker}", get(handlers::get_stock_detail))
            .route(
                "/api/v1/stocks/{ticker}/history",
                get(handlers::get_stock_history),
            )
            .route(
                "/api/v1/stocks/{ticker}/decision",
                get(handlers::get_stock_decision),
            )
            .route("/api/v1/compare", get(handlers::compare_stocks))
            .route("/api/v1/issuers", get(handlers::get_issuers))
            .route("/api/v1/sitemap-data", get(handlers::get_sitemap_data))
            .route("/openapi.json", get(discovery::get_openapi_json))
            .route(
                "/.well-known/agent-card.json",
                get(discovery::well_known_agent_card),
            )
            .route(
                "/.well-known/mcp/server-card.json",
                get(discovery::well_known_mcp_server_card),
            )
            .route(
                "/.well-known/poppy.json",
                get(discovery::well_known_poppy),
            )
            .route("/.well-known/x402.json", get(discovery::well_known_x402));
    }

    if service_mode.includes_trade() {
        let protected_swap_routes = Router::new()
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
            .layer(middleware::from_fn_with_state(
                state.clone(),
                turnstile::require_turnstile_session,
            ));

        app = app
            .route(
                "/api/v1/turnstile/verify",
                post(turnstile::verify_turnstile_handler),
            )
            .route(
                "/api/v1/uniswap/config",
                get(uniswap_handlers::get_uniswap_config),
            )
            .merge(protected_swap_routes);
    }

    if service_mode.includes_agent() {
        let agent_routes = Router::new()
            .route(
                "/api/v1/agent/alpha/dislocations",
                get(agent_handlers::get_alpha_dislocations).layer(middleware::from_fn_with_state(
                    state.clone(),
                    |st, req, next| {
                        x402::enforce_x402_route(X402RouteId::Dislocations, st, req, next)
                    },
                )),
            )
            .route(
                "/api/v1/agent/route-and-quote",
                post(agent_handlers::post_route_and_quote).layer(middleware::from_fn_with_state(
                    state.clone(),
                    |st, req, next| {
                        x402::enforce_x402_route(X402RouteId::RouteAndQuote, st, req, next)
                    },
                )),
            )
            .route(
                "/api/v1/agent/swap/prepare",
                post(agent_handlers::post_swap_prepare).layer(middleware::from_fn_with_state(
                    state.clone(),
                    |st, req, next| {
                        x402::enforce_x402_route(X402RouteId::SwapPrepare, st, req, next)
                    },
                )),
            )
            .route(
                "/api/v1/agent/portfolio/plan",
                post(agent_handlers::post_portfolio_plan).layer(middleware::from_fn_with_state(
                    state.clone(),
                    |st, req, next| {
                        x402::enforce_x402_route(X402RouteId::PortfolioPlan, st, req, next)
                    },
                )),
            )
            .route(
                "/api/v1/agent/screener",
                get(agent_handlers::get_agent_screener).layer(middleware::from_fn_with_state(
                    state.clone(),
                    |st, req, next| x402::enforce_x402_route(X402RouteId::Screener, st, req, next),
                )),
            );

        app = app
            .route("/api/v1/hedera/ledger", get(hedera_ledger::get_hedera_ledger))
            .route(
                "/mcp",
                post(mcp::mcp_post_handler)
                    .get(mcp::mcp_get_info)
                    .delete(mcp::mcp_delete_session),
            )
            .merge(agent_routes);

        if !service_mode.includes_read() {
            app = app
                .route("/openapi.json", get(discovery::get_openapi_json))
                .route(
                    "/.well-known/agent-card.json",
                    get(discovery::well_known_agent_card),
                )
                .route(
                    "/.well-known/mcp/server-card.json",
                    get(discovery::well_known_mcp_server_card),
                )
                .route(
                    "/.well-known/poppy.json",
                    get(discovery::well_known_poppy),
                )
                .route("/.well-known/x402.json", get(discovery::well_known_x402));
        }
    }

    if admin_enabled {
        app = app.route("/api/v1/admin/sync", post(handlers::trigger_sync));
    }

    let trace_layer = TraceLayer::new_for_http()
        .make_span_with(DefaultMakeSpan::new().level(Level::DEBUG))
        .on_request(DefaultOnRequest::new().level(Level::DEBUG))
        .on_response(DefaultOnResponse::new().level(Level::DEBUG));

    let app = app
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            cache::response_cache_middleware,
        ))
        .route_layer(middleware::from_fn(cache_control_middleware))
        .route_layer(middleware::from_fn(api_metrics::http_metrics_middleware))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            analytics::analytics_middleware,
        ))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            origin_secret_middleware,
        ))
        .layer(CompressionLayer::new())
        .layer(trace_layer)
        .layer(cors)
        .with_state(state);

    let (shutdown_tx, mut shutdown_rx) = tokio::sync::watch::channel(false);
    let metrics_task = (metrics_port > 0).then(|| {
        let mut rx = shutdown_tx.subscribe();
        api_metrics::spawn_metrics_server(
            metrics_port,
            metrics_handle,
            pool.clone(),
            response_cache,
            async move {
                let _ = rx.wait_for(|v| *v).await;
            },
        )
    });

    let signal_tx = shutdown_tx.clone();
    tokio::spawn(async move {
        shutdown_signal().await;
        let _ = signal_tx.send(true);
    });

    let addr: SocketAddr = format!("{host}:{port}").parse()?;
    info!(%addr, service_mode = service_mode.as_str(), metrics_port, "Tokenized Stocks Rust API listening");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        let _ = shutdown_rx.wait_for(|v| *v).await;
    })
    .await?;

    let _ = shutdown_tx.send(true);
    if let Some(task) = metrics_task {
        let _ = task.await;
    }

    analytics.flush().await;
    Ok(())
}
