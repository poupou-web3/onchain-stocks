use crate::state::AppState;
use axum::body::{Body, Bytes, to_bytes};
use axum::extract::{MatchedPath, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use moka::Expiry;
use moka::future::Cache;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tracing::{info, warn};

const DEFAULT_MAX_MB: u64 = 64;
const MAX_CACHE_ENTRY_BYTES: usize = 4 * 1024 * 1024;
const MAX_CAPTURE_BYTES: usize = 16 * 1024 * 1024;
const MAX_KEY_LEN: usize = 512;

const DEFAULT_MARKET_TTL_SECS: u64 = 600;
const DEFAULT_CATALOG_TTL_SECS: u64 = 1800;
const DEFAULT_SEARCH_TTL_SECS: u64 = 300;
const MAX_CACHED_STOCKS_LIMIT: usize = 100;

#[derive(Clone)]
struct CachedResponse {
    content_type: HeaderValue,
    link: Option<HeaderValue>,
    body: Bytes,
    ttl: Duration,
}

struct UncachedResponse {
    status: StatusCode,
    headers: HeaderMap,
    body: Bytes,
}

struct PerEntryExpiry;

impl Expiry<String, CachedResponse> for PerEntryExpiry {
    fn expire_after_create(
        &self,
        _key: &String,
        value: &CachedResponse,
        _created_at: Instant,
    ) -> Option<Duration> {
        Some(value.ttl)
    }
}

#[derive(Clone)]
pub struct ResponseCache {
    cache: Option<Cache<String, CachedResponse>>,
    ttl_override: Option<Duration>,
}

impl ResponseCache {
    pub fn from_env() -> Self {
        let enabled = std::env::var("RESPONSE_CACHE_ENABLED")
            .map(|v| {
                let lower = v.trim().to_ascii_lowercase();
                lower != "false" && lower != "0"
            })
            .unwrap_or(true);
        if !enabled {
            info!("In-process response cache disabled via RESPONSE_CACHE_ENABLED");
            return Self::disabled();
        }

        let max_mb = std::env::var("RESPONSE_CACHE_MAX_MB")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(DEFAULT_MAX_MB)
            .clamp(1, 256);

        let ttl_override = std::env::var("RESPONSE_CACHE_TTL_SECS")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .map(|s| Duration::from_secs(s.clamp(1, 3600)));

        info!(
            max_mb,
            ttl_override_secs = ttl_override.map(|d| d.as_secs()),
            "In-process moka response cache enabled"
        );
        Self::with_config(max_mb * 1024 * 1024, ttl_override)
    }

    pub fn with_config(max_bytes: u64, ttl_override: Option<Duration>) -> Self {
        let cache = Cache::builder()
            .max_capacity(max_bytes)
            .weigher(|k: &String, v: &CachedResponse| {
                u32::try_from(k.len().saturating_add(v.body.len()).saturating_add(128))
                    .unwrap_or(u32::MAX)
            })
            .expire_after(PerEntryExpiry)
            .build();
        Self {
            cache: Some(cache),
            ttl_override,
        }
    }

    pub fn disabled() -> Self {
        Self {
            cache: None,
            ttl_override: None,
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.cache.is_some()
    }

    pub fn entry_count(&self) -> u64 {
        self.cache.as_ref().map_or(0, Cache::entry_count)
    }

    pub fn weighted_size(&self) -> u64 {
        self.cache.as_ref().map_or(0, Cache::weighted_size)
    }

    pub fn invalidate_all(&self) {
        if let Some(cache) = &self.cache {
            cache.invalidate_all();
            info!("In-process response cache invalidated");
        }
    }
}

fn query_param<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        k.eq_ignore_ascii_case(name).then_some(v)
    })
}

pub(crate) fn route_ttl(
    matched_path: &str,
    query: Option<&str>,
    ttl_override: Option<Duration>,
) -> Option<Duration> {
    let default_ttl = match matched_path {
        "/api/v1/chains"
        | "/api/v1/issuers"
        | "/api/v1/sitemap-data"
        | "/api/v1/stocks/{ticker}/history" => Duration::from_secs(DEFAULT_CATALOG_TTL_SECS),
        "/api/v1/stocks" => {
            if let Some(q) = query {
                if let Some(raw_limit) = query_param(q, "limit") {
                    if let Ok(limit) = raw_limit.parse::<usize>() {
                        if limit > MAX_CACHED_STOCKS_LIMIT {
                            return None;
                        }
                    }
                }
                if query_param(q, "q").is_some_and(|v| !v.trim().is_empty()) {
                    return Some(
                        ttl_override.unwrap_or(Duration::from_secs(DEFAULT_SEARCH_TTL_SECS)),
                    );
                }
            }
            Duration::from_secs(DEFAULT_MARKET_TTL_SECS)
        }
        "/api/v1/chains/{slug}"
        | "/api/v1/stocks/{ticker}"
        | "/api/v1/stocks/{ticker}/decision"
        | "/api/v1/compare" => Duration::from_secs(DEFAULT_MARKET_TTL_SECS),
        _ => return None,
    };

    Some(ttl_override.unwrap_or(default_ttl))
}

pub(crate) fn build_cache_key(path: &str, query: Option<&str>) -> Option<String> {
    let lower_path = path.to_ascii_lowercase();
    let key = if let Some(q) = query.filter(|s| !s.is_empty()) {
        let mut parts: Vec<&str> = q.split('&').filter(|s| !s.is_empty()).collect();
        if parts.is_empty() {
            lower_path
        } else {
            parts.sort_unstable();
            format!("{lower_path}?{}", parts.join("&"))
        }
    } else {
        lower_path
    };

    (key.len() <= MAX_KEY_LEN).then_some(key)
}

pub async fn response_cache_middleware(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let Some(cache) = state.response_cache.cache.as_ref() else {
        return next.run(req).await;
    };

    if req.method() != Method::GET {
        return next.run(req).await;
    }

    let matched_path = req
        .extensions()
        .get::<MatchedPath>()
        .map(|mp| mp.as_str().to_string());
    let Some(route) = matched_path else {
        return next.run(req).await;
    };

    let is_probe = route == "/livez" || route == "/readyz";
    let query = req.uri().query().map(str::to_string);
    let Some(ttl) = route_ttl(&route, query.as_deref(), state.response_cache.ttl_override) else {
        if !is_probe {
            metrics::counter!(
                "stockchain_cache_requests_total",
                "route" => route,
                "result" => "bypass"
            )
            .increment(1);
        }
        return next.run(req).await;
    };

    let path = req.uri().path();
    let Some(key) = build_cache_key(path, query.as_deref()) else {
        metrics::counter!(
            "stockchain_cache_requests_total",
            "route" => route,
            "result" => "bypass"
        )
        .increment(1);
        return next.run(req).await;
    };

    let was_miss = Arc::new(AtomicBool::new(false));
    let miss_flag = Arc::clone(&was_miss);

    let result = cache
        .try_get_with(key, async move {
            miss_flag.store(true, Ordering::Relaxed);
            let resp = next.run(req).await;
            let status = resp.status();
            let headers = resp.headers().clone();
            let body = match to_bytes(resp.into_body(), MAX_CAPTURE_BYTES).await {
                Ok(b) => b,
                Err(err) => {
                    warn!(%err, "Failed to buffer response body for cache");
                    return Err(UncachedResponse {
                        status: StatusCode::BAD_GATEWAY,
                        headers: HeaderMap::new(),
                        body: Bytes::from_static(br#"{"error":"Response body too large"}"#),
                    });
                }
            };

            if status == StatusCode::OK && body.len() <= MAX_CACHE_ENTRY_BYTES {
                let content_type = headers
                    .get(header::CONTENT_TYPE)
                    .cloned()
                    .unwrap_or_else(|| HeaderValue::from_static("application/json"));
                let link = headers.get(header::LINK).cloned();
                Ok(CachedResponse {
                    content_type,
                    link,
                    body,
                    ttl,
                })
            } else {
                Err(UncachedResponse {
                    status,
                    headers,
                    body,
                })
            }
        })
        .await;

    match result {
        Ok(cached) => {
            let is_miss = was_miss.load(Ordering::Relaxed);
            let result_label = if is_miss { "miss" } else { "hit" };
            metrics::counter!(
                "stockchain_cache_requests_total",
                "route" => route,
                "result" => result_label
            )
            .increment(1);

            let mut resp = (StatusCode::OK, cached.body).into_response();
            let headers = resp.headers_mut();
            headers.insert(header::CONTENT_TYPE, cached.content_type);
            if let Some(link) = cached.link {
                headers.insert(header::LINK, link);
            }
            headers.insert(
                "x-cache",
                HeaderValue::from_static(if is_miss { "MISS" } else { "HIT" }),
            );
            resp
        }
        Err(arc_uncached) => {
            metrics::counter!(
                "stockchain_cache_requests_total",
                "route" => route,
                "result" => "bypass"
            )
            .increment(1);

            let (status, mut headers, body) = match Arc::try_unwrap(arc_uncached) {
                Ok(u) => (u.status, u.headers, u.body),
                Err(shared) => (shared.status, shared.headers.clone(), shared.body.clone()),
            };
            headers.insert("x-cache", HeaderValue::from_static("BYPASS"));
            let mut resp = (status, body).into_response();
            *resp.headers_mut() = headers;
            resp
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::Router;
    use axum::http::StatusCode;
    use axum::middleware;
    use axum::routing::get;
    use std::sync::atomic::AtomicUsize;

    fn test_state(cache: ResponseCache) -> AppState {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://stocks:stocks@127.0.0.1:1/unused")
            .expect("lazy pool");
        let rpc = rpc::ErpcClient::new(rpc::RpcConfig::from_env()).expect("rpc");
        let solana = rpc::SolanaRpcClient::from_env().expect("solana");
        let uniswap = rpc::UniswapTradingApiClient::from_env().expect("uniswap");
        let sync = indexer::SyncOrchestrator::new(pool.clone(), rpc.clone(), solana.clone())
            .expect("sync");
        AppState {
            pool,
            rpc,
            solana,
            uniswap,
            swap_fee: rpc::SwapFeeConfig {
                bps: 1,
                recipient: None,
            },
            sync,
            sync_lock: Arc::new(tokio::sync::Mutex::new(())),
            admin_token: None,
            rpc_health: Arc::new(tokio::sync::Mutex::new(None)),
            site_url: "https://stocks.0nchain.dev".to_string(),
            trust_proxy: false,
            origin_shared_secret: None,
            turnstile: crate::turnstile::TurnstileService::from_env("https://stocks.0nchain.dev"),
            analytics: crate::analytics::AnalyticsPublisher::from_env("test"),
            x402: crate::x402::X402Service::new(crate::x402::X402Config::from_env(None)),
            hedera_ledger: crate::hedera_ledger::HederaLedgerClient::new(
                crate::hedera_ledger::HederaLedgerConfig {
                    network: "testnet".to_string(),
                    mirror_node_url: "https://testnet.mirrornode.hedera.com".to_string(),
                    agent_account_id: None,
                    ledger_topic_id: None,
                },
            ),
            rate_limiter: crate::x402::RateLimiter::new(),
            response_cache: cache,
        }
    }

    #[test]
    fn normalizes_path_case_and_sorts_query_params() {
        let a = build_cache_key("/api/v1/stocks/AAPL", Some("b=2&a=1")).expect("key a");
        let b = build_cache_key("/api/v1/stocks/aapl", Some("a=1&b=2")).expect("key b");
        assert_eq!(a, "/api/v1/stocks/aapl?a=1&b=2");
        assert_eq!(a, b);

        assert_eq!(
            build_cache_key("/api/v1/chains", Some("&&")),
            Some("/api/v1/chains".to_string())
        );

        let too_long = "a".repeat(MAX_KEY_LEN + 1);
        assert!(build_cache_key("/api/v1/stocks", Some(&too_long)).is_none());
    }

    #[test]
    fn selects_expected_per_route_ttls_and_bypasses() {
        assert_eq!(
            route_ttl("/api/v1/chains", None, None),
            Some(Duration::from_secs(1800))
        );
        assert_eq!(
            route_ttl("/api/v1/chains/{slug}", None, None),
            Some(Duration::from_secs(600))
        );
        assert_eq!(
            route_ttl("/api/v1/issuers", None, None),
            Some(Duration::from_secs(1800))
        );
        assert_eq!(
            route_ttl("/api/v1/stocks/{ticker}/history", None, None),
            Some(Duration::from_secs(1800))
        );
        assert_eq!(
            route_ttl("/api/v1/stocks", Some("page=1&limit=60"), None),
            Some(Duration::from_secs(600))
        );
        assert_eq!(
            route_ttl("/api/v1/stocks", Some("q=nvda&limit=20"), None),
            Some(Duration::from_secs(300))
        );
        assert_eq!(
            route_ttl("/api/v1/stocks", Some("limit=200"), None),
            None
        );
        assert_eq!(
            route_ttl("/api/v1/stocks/{ticker}", None, None),
            Some(Duration::from_secs(600))
        );
        assert_eq!(
            route_ttl("/api/v1/compare", Some("tickers=AAPL,NVDA"), None),
            Some(Duration::from_secs(600))
        );

        // Bypasses
        assert_eq!(route_ttl("/api/v1/health", None, None), None);
        assert_eq!(route_ttl("/api/v1/agent/screener", None, None), None);
        assert_eq!(route_ttl("/api/v1/uniswap/config", None, None), None);
        assert_eq!(route_ttl("/livez", None, None), None);

        // Global override
        assert_eq!(
            route_ttl("/api/v1/chains", None, Some(Duration::from_secs(45))),
            Some(Duration::from_secs(45))
        );
        assert_eq!(
            route_ttl("/api/v1/stocks", Some("q=aapl"), Some(Duration::from_secs(45))),
            Some(Duration::from_secs(45))
        );
    }

    #[tokio::test]
    async fn caches_200_responses_preserves_link_header_and_coalesces_concurrent_misses() {
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_handler = Arc::clone(&hits);
        let state = test_state(ResponseCache::with_config(4 * 1024 * 1024, None));

        let app = Router::new()
            .route(
                "/api/v1/stocks",
                get(move || {
                    let hits_inner = Arc::clone(&hits_handler);
                    async move {
                        let n = hits_inner.fetch_add(1, Ordering::SeqCst) + 1;
                        tokio::time::sleep(Duration::from_millis(60)).await;
                        let mut resp = (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "application/json")],
                            format!(r#"{{"call":{n}}}"#),
                        )
                            .into_response();
                        resp.headers_mut().insert(
                            header::LINK,
                            HeaderValue::from_static(r#"</api/v1/stocks?page=2&limit=60>; rel="next""#),
                        );
                        resp
                    }
                }),
            )
            .route_layer(middleware::from_fn_with_state(
                state.clone(),
                response_cache_middleware,
            ))
            .with_state(state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let url = format!("http://{addr}/api/v1/stocks?page=1&limit=60");
        let mut tasks = Vec::new();
        for _ in 0..5 {
            let c = client.clone();
            let u = url.clone();
            tasks.push(tokio::spawn(async move {
                let r = c.get(u).send().await.expect("req");
                assert_eq!(r.status(), StatusCode::OK);
                let link = r
                    .headers()
                    .get(header::LINK)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                let x_cache = r
                    .headers()
                    .get("x-cache")
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                let body = r.text().await.expect("body");
                (link, x_cache, body)
            }));
        }

        for t in tasks {
            let (link, _x_cache, body) = t.await.expect("join");
            assert_eq!(
                link.as_deref(),
                Some(r#"</api/v1/stocks?page=2&limit=60>; rel="next""#)
            );
            assert_eq!(body, r#"{"call":1}"#);
        }
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        let follow = client.get(url).send().await.expect("follow-up");
        assert_eq!(follow.status(), StatusCode::OK);
        assert_eq!(
            follow.headers().get("x-cache").and_then(|v| v.to_str().ok()),
            Some("HIT")
        );
        assert_eq!(follow.text().await.expect("body"), r#"{"call":1}"#);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        server.abort();
    }

    #[tokio::test]
    async fn does_not_cache_errors_and_expires_after_ttl() {
        let err_hits = Arc::new(AtomicUsize::new(0));
        let ok_hits = Arc::new(AtomicUsize::new(0));
        let err_h = Arc::clone(&err_hits);
        let ok_h = Arc::clone(&ok_hits);
        let state = test_state(ResponseCache::with_config(
            4 * 1024 * 1024,
            Some(Duration::from_millis(50)),
        ));

        let app = Router::new()
            .route(
                "/api/v1/stocks/{ticker}",
                get(move |axum::extract::Path(ticker): axum::extract::Path<String>| {
                    let err_inner = Arc::clone(&err_h);
                    let ok_inner = Arc::clone(&ok_h);
                    async move {
                        if ticker.eq_ignore_ascii_case("MISSING") {
                            err_inner.fetch_add(1, Ordering::SeqCst);
                            (StatusCode::NOT_FOUND, "not found").into_response()
                        } else if ticker.eq_ignore_ascii_case("FAIL") {
                            err_inner.fetch_add(1, Ordering::SeqCst);
                            (StatusCode::INTERNAL_SERVER_ERROR, "boom").into_response()
                        } else {
                            let n = ok_inner.fetch_add(1, Ordering::SeqCst) + 1;
                            (StatusCode::OK, format!(r#"{{"n":{n}}}"#)).into_response()
                        }
                    }
                }),
            )
            .route_layer(middleware::from_fn_with_state(
                state.clone(),
                response_cache_middleware,
            ))
            .with_state(state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();

        // 404 & 500 must not be cached
        for _ in 0..2 {
            let r404 = client
                .get(format!("http://{addr}/api/v1/stocks/MISSING"))
                .send()
                .await
                .expect("404");
            assert_eq!(r404.status(), StatusCode::NOT_FOUND);
            assert_eq!(
                r404.headers().get("x-cache").and_then(|v| v.to_str().ok()),
                Some("BYPASS")
            );
            let r500 = client
                .get(format!("http://{addr}/api/v1/stocks/FAIL"))
                .send()
                .await
                .expect("500");
            assert_eq!(r500.status(), StatusCode::INTERNAL_SERVER_ERROR);
            assert_eq!(
                r500.headers().get("x-cache").and_then(|v| v.to_str().ok()),
                Some("BYPASS")
            );
        }
        assert_eq!(err_hits.load(Ordering::SeqCst), 4);

        // 200 caches then expires after 50ms
        let r1 = client
            .get(format!("http://{addr}/api/v1/stocks/NVDA"))
            .send()
            .await
            .expect("r1");
        assert_eq!(r1.headers().get("x-cache").and_then(|v| v.to_str().ok()), Some("MISS"));
        assert_eq!(r1.text().await.expect("b1"), r#"{"n":1}"#);

        let r2 = client
            .get(format!("http://{addr}/api/v1/stocks/nvda"))
            .send()
            .await
            .expect("r2");
        assert_eq!(r2.headers().get("x-cache").and_then(|v| v.to_str().ok()), Some("HIT"));
        assert_eq!(r2.text().await.expect("b2"), r#"{"n":1}"#);

        tokio::time::sleep(Duration::from_millis(80)).await;

        let r3 = client
            .get(format!("http://{addr}/api/v1/stocks/NVDA"))
            .send()
            .await
            .expect("r3");
        assert_eq!(r3.headers().get("x-cache").and_then(|v| v.to_str().ok()), Some("MISS"));
        assert_eq!(r3.text().await.expect("b3"), r#"{"n":2}"#);
        assert_eq!(ok_hits.load(Ordering::SeqCst), 2);

        server.abort();
    }
}
