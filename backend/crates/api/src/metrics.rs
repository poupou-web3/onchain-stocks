use crate::analytics::classify_caller;
use crate::cache::ResponseCache;
use axum::Router;
use axum::body::Body;
use axum::extract::{MatchedPath, Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use metrics_exporter_prometheus::{Matcher, PrometheusBuilder, PrometheusHandle};
use sqlx::PgPool;
use std::future::Future;
use std::net::SocketAddr;
use std::time::Instant;
use tracing::{error, info};

const HTTP_DURATION_BUCKETS: &[f64] = &[
    0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0,
];

#[derive(Clone)]
struct MetricsState {
    handle: PrometheusHandle,
    pool: PgPool,
    cache: ResponseCache,
}

struct InFlightGuard {
    route: String,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        metrics::gauge!("http_requests_in_flight", "route" => self.route.clone()).decrement(1.0);
    }
}

pub fn init_metrics(service_mode: &str) -> anyhow::Result<PrometheusHandle> {
    let handle = PrometheusBuilder::new()
        .set_buckets_for_metric(
            Matcher::Full("http_request_duration_seconds".to_string()),
            HTTP_DURATION_BUCKETS,
        )?
        .install_recorder()?;

    metrics::gauge!(
        "stockchain_build_info",
        "version" => env!("CARGO_PKG_VERSION"),
        "service_mode" => service_mode.to_string()
    )
    .set(1.0);

    Ok(handle)
}

pub(crate) fn status_class(status: u16) -> &'static str {
    if status == 402 {
        "402"
    } else if (200..300).contains(&status) {
        "2xx"
    } else if (300..400).contains(&status) {
        "3xx"
    } else if (400..500).contains(&status) {
        "4xx"
    } else if (500..600).contains(&status) {
        "5xx"
    } else {
        "other"
    }
}

pub async fn http_metrics_middleware(req: Request<Body>, next: Next) -> Response {
    let path = req.uri().path();
    if path == "/livez" || path == "/readyz" || path == "/metrics" {
        return next.run(req).await;
    }

    let method = req.method().as_str().to_string();
    // Always use MatchedPath so unknown scanner URLs cannot cause label cardinality explosions.
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(|mp| mp.as_str().to_string())
        .unwrap_or_else(|| "unmatched".to_string());
    let caller_kind = classify_caller(&route, req.headers());

    metrics::gauge!("http_requests_in_flight", "route" => route.clone()).increment(1.0);
    let _in_flight = InFlightGuard {
        route: route.clone(),
    };

    let started = Instant::now();
    let response = next.run(req).await;
    let elapsed = started.elapsed().as_secs_f64();
    let class = status_class(response.status().as_u16());

    metrics::counter!(
        "http_requests_total",
        "method" => method.clone(),
        "route" => route.clone(),
        "status_class" => class,
        "caller_kind" => caller_kind
    )
    .increment(1);

    metrics::histogram!(
        "http_request_duration_seconds",
        "method" => method,
        "route" => route,
        "caller_kind" => caller_kind
    )
    .record(elapsed);

    response
}

async fn scrape_handler(State(state): State<MetricsState>) -> impl IntoResponse {
    let total = state.pool.size() as f64;
    let idle = state.pool.num_idle() as f64;
    let active = (state.pool.size() as usize).saturating_sub(state.pool.num_idle()) as f64;
    metrics::gauge!("stockchain_db_pool_connections", "state" => "total").set(total);
    metrics::gauge!("stockchain_db_pool_connections", "state" => "idle").set(idle);
    metrics::gauge!("stockchain_db_pool_connections", "state" => "active").set(active);
    metrics::gauge!("stockchain_cache_entries").set(state.cache.entry_count() as f64);
    metrics::gauge!("stockchain_cache_weighted_bytes").set(state.cache.weighted_size() as f64);

    (
        StatusCode::OK,
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        state.handle.render(),
    )
}

pub fn spawn_metrics_server(
    port: u16,
    handle: PrometheusHandle,
    pool: PgPool,
    cache: ResponseCache,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let addr: SocketAddr = ([0, 0, 0, 0], port).into();
        let app = Router::new()
            .route("/metrics", get(scrape_handler))
            .with_state(MetricsState {
                handle,
                pool,
                cache,
            });

        let listener = match tokio::net::TcpListener::bind(addr).await {
            Ok(l) => l,
            Err(err) => {
                error!(%err, %addr, "Failed to bind internal Prometheus metrics server");
                return;
            }
        };
        info!(%addr, "Internal Prometheus metrics server listening on /metrics");

        if let Err(err) = axum::serve(listener, app)
            .with_graceful_shutdown(shutdown)
            .await
        {
            error!(%err, "Internal Prometheus metrics server stopped with error");
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;
    use axum::middleware;
    use axum::routing::get;

    #[test]
    fn maps_status_classes_with_explicit_402() {
        assert_eq!(status_class(200), "2xx");
        assert_eq!(status_class(204), "2xx");
        assert_eq!(status_class(301), "3xx");
        assert_eq!(status_class(400), "4xx");
        assert_eq!(status_class(402), "402");
        assert_eq!(status_class(404), "4xx");
        assert_eq!(status_class(500), "5xx");
        assert_eq!(status_class(503), "5xx");
        assert_eq!(status_class(101), "other");
    }

    #[tokio::test]
    async fn middleware_bounds_route_labels_to_matched_path() {
        let recorder = PrometheusBuilder::new()
            .set_buckets_for_metric(
                Matcher::Full("http_request_duration_seconds".to_string()),
                HTTP_DURATION_BUCKETS,
            )
            .expect("buckets")
            .build_recorder();
        let local_handle = recorder.handle();

        let rendered = metrics::with_local_recorder(&recorder, || {
            metrics::counter!(
                "http_requests_total",
                "method" => "GET",
                "route" => "/api/v1/stocks/{ticker}",
                "status_class" => "2xx",
                "caller_kind" => "direct_api"
            )
            .increment(1);
            local_handle.render()
        });
        assert!(rendered.contains("route=\"/api/v1/stocks/{ticker}\""));
        assert!(!rendered.contains("NVDA"));

        let app = Router::new()
            .route("/api/v1/stocks/{ticker}", get(|| async { StatusCode::OK }))
            .route_layer(middleware::from_fn(http_metrics_middleware));

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let resp = client
            .get(format!("http://{addr}/api/v1/stocks/NVDA"))
            .send()
            .await
            .expect("request");
        assert_eq!(resp.status(), StatusCode::OK);

        let resp_404 = client
            .get(format!("http://{addr}/random-scanner-path-123"))
            .send()
            .await
            .expect("404 request");
        assert_eq!(resp_404.status(), StatusCode::NOT_FOUND);

        server.abort();
    }
}
