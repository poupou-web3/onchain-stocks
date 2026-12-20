use crate::repo;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use domain::{
    DecisionQuery, DecisionResult, DexPoolView, IssuerRecord, MarketSnapshotPoint,
    ProviderChainVenue, StockListItem, TokenDeploymentView, UnderlyingRecord, evaluate_routes,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

#[derive(Debug)]
pub struct ApiError(anyhow::Error, StatusCode);

impl ApiError {
    pub fn new(err: anyhow::Error, status: StatusCode) -> Self {
        Self(err, status)
    }

    pub fn message_for_agent(&self) -> String {
        if self.1.is_server_error() {
            tracing::error!(error = %self.0, status = %self.1, "API request failed");
            "Internal server error".to_string()
        } else {
            self.0.to_string()
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let error = if self.1.is_server_error() {
            tracing::error!(error = %self.0, status = %self.1, "API request failed");
            "Internal server error".to_string()
        } else {
            self.0.to_string()
        };
        let code = self
            .1
            .canonical_reason()
            .unwrap_or("ERROR")
            .to_ascii_uppercase()
            .replace(' ', "_");
        let body = serde_json::json!({
            "error": error,
            "code": code,
            "message": error,
            "status": self.1.as_u16()
        });
        (self.1, Json(body)).into_response()
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(err: anyhow::Error) -> Self {
        Self(err, StatusCode::INTERNAL_SERVER_ERROR)
    }
}

pub async fn liveness() -> StatusCode {
    StatusCode::OK
}

async fn database_ready(pool: &sqlx::PgPool) -> bool {
    tokio::time::timeout(Duration::from_secs(5), sqlx::query("SELECT 1").execute(pool))
        .await
        .is_ok_and(|result| result.is_ok())
}

pub async fn readiness(State(state): State<AppState>) -> StatusCode {
    if database_ready(&state.pool).await {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}

async fn rpc_health(state: &AppState) -> serde_json::Value {
    let mut cached = state.rpc_health.lock().await;
    if let Some((checked_at, rpc)) = &*cached {
        if checked_at.elapsed() < Duration::from_secs(30) {
            return rpc.clone();
        }
    }
    let (base, robinhood, ethereum, bsc, arbitrum, xlayer, ink, hyperevm, hedera, solana) = tokio::join!(
        state.rpc.check_chain_health(8453),
        state.rpc.check_chain_health(4663),
        state.rpc.check_chain_health(1),
        state.rpc.check_chain_health(56),
        state.rpc.check_chain_health(42161),
        state.rpc.check_chain_health(196),
        state.rpc.check_chain_health(57073),
        state.rpc.check_chain_health(999),
        state.rpc.check_chain_health(295),
        tokio::time::timeout(Duration::from_secs(4), state.solana.check_health()),
    );
    let rpc = serde_json::json!({
        "base": base,
        "robinhood": robinhood,
        "ethereum": ethereum,
        "bsc": bsc,
        "arbitrum": arbitrum,
        "xlayer": xlayer,
        "ink": ink,
        "hyperevm": hyperevm,
        "hedera": hedera,
        "solana": solana.unwrap_or_else(|_| rpc::ChainHealth {
            chain_id: 0,
            healthy: false,
            latency_ms: 4_000,
            via_erpc: false,
            error: Some("Solana RPC health check timed out".into()),
        }),
    });
    *cached = Some((Instant::now(), rpc.clone()));
    rpc
}

pub async fn health(State(state): State<AppState>) -> Result<Json<serde_json::Value>, ApiError> {
    let (db_ok, rpc, sync_runs) = tokio::join!(
        database_ready(&state.pool),
        rpc_health(&state),
        tokio::time::timeout(Duration::from_secs(2), repo::fetch_recent_sync_runs(&state.pool)),
    );
    let providers_ok = rpc.as_object().is_some_and(|chains| {
        chains.values().all(|chain| chain["healthy"].as_bool() == Some(true))
    });
    let sync_runs = sync_runs.ok().and_then(Result::ok);
    let sync_ok = sync_runs.as_ref().is_some_and(|runs| runs.iter().all(|r| r.status != "error"));
    Ok(Json(serde_json::json!({
        "status": if db_ok && providers_ok && sync_ok { "ok" } else { "degraded" },
        "database_ok": db_ok,
        "rpc": rpc,
        "sync_runs": sync_runs.unwrap_or_default()
    })))
}

#[derive(Debug, Deserialize)]
pub struct ChainsQuery {
    #[serde(default)]
    pub include_inactive: bool,
}

pub async fn get_chains(
    State(state): State<AppState>,
    Query(q): Query<ChainsQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let chains = repo::list_chains(&state.pool, q.include_inactive).await?;
    Ok(Json(serde_json::json!({ "chains": chains })))
}

pub async fn get_chain_detail(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let chains = repo::list_chains(&state.pool, true).await?;
    let Some(chain) = chains.into_iter().find(|c| c.chain.id.eq_ignore_ascii_case(&slug)) else {
        return Err(ApiError(
            anyhow::anyhow!("Chain '{slug}' not found"),
            StatusCode::NOT_FOUND,
        ));
    };

    let deployments_raw = repo::fetch_deployments_all(&state.pool, Some(&chain.chain.id), None).await?;
    let mut deployments: Vec<TokenDeploymentView> =
        deployments_raw.into_iter().map(|(_, d)| d).collect();
    deployments.sort_by(|a, b| {
        b.all_tvl_usd
            .total_cmp(&a.all_tvl_usd)
            .then_with(|| b.observed_pool_count.cmp(&a.observed_pool_count))
            .then_with(|| {
                b.raw_total_supply
                    .unwrap_or(0.0)
                    .total_cmp(&a.raw_total_supply.unwrap_or(0.0))
            })
            .then_with(|| a.ticker.cmp(&b.ticker))
    });
    // Keep all liquid / non-zero supply deployments plus up to 300 total so SSR stays snappy
    let active_count = deployments
        .iter()
        .filter(|d| d.observed_pool_count > 0 || d.raw_total_supply.unwrap_or(0.0) > 0.0)
        .count();
    let keep = active_count.max(300);
    if deployments.len() > keep {
        deployments.truncate(keep);
    }
    let top_pools = repo::fetch_top_pools_for_chain(&state.pool, &chain.chain.id, 100).await?;

    Ok(Json(serde_json::json!({
        "chain": chain,
        "deployments": deployments,
        "top_pools": top_pools
    })))
}

#[derive(Debug, Deserialize)]
pub struct StocksQuery {
    pub q: Option<String>,
    pub tickers: Option<String>,
    pub chain: Option<String>,
    pub issuer: Option<String>,
    pub dividend_mode: Option<String>,
    #[serde(default)]
    pub only_multi_chain: bool,
    #[serde(default)]
    pub only_with_liquidity: bool,
    pub min_tvl: Option<f64>,
    #[serde(default = "default_sort")]
    pub sort: String,
    #[serde(default = "default_order")]
    pub order: String,
    #[serde(default = "default_page")]
    pub page: usize,
    #[serde(default = "default_limit")]
    pub limit: usize,
}

fn default_sort() -> String {
    "tvl".to_string()
}
fn default_order() -> String {
    "desc".to_string()
}
fn default_page() -> usize {
    1
}
fn default_limit() -> usize {
    60
}

pub async fn get_stocks(
    State(state): State<AppState>,
    Query(params): Query<StocksQuery>,
) -> Result<Response, ApiError> {
    let normalize = |value: &Option<String>| {
        value.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_lowercase)
    };
    let search = normalize(&params.q);
    let chain = normalize(&params.chain);
    let issuer = normalize(&params.issuer);
    let dividend_mode = normalize(&params.dividend_mode);
    let tickers: Vec<String> = params.tickers.as_deref().unwrap_or_default()
        .split(',').map(str::trim).filter(|s| !s.is_empty()).map(str::to_uppercase).collect();
    if params.min_tvl.is_some_and(|tvl| !tvl.is_finite() || tvl < 0.0) {
        return Err(ApiError(anyhow::anyhow!("Minimum TVL must be a finite nonnegative number"), StatusCode::BAD_REQUEST));
    }
    let limit = params.limit.clamp(1, 500);
    let page = params.page.max(1);
    let start = (page - 1).saturating_mul(limit);
    let (total, paged) = repo::fetch_stock_page(&state.pool, repo::StockPageFilters {
        search: search.as_deref(),
        tickers: (!tickers.is_empty()).then_some(tickers.as_slice()),
        chain: chain.as_deref(),
        issuer: issuer.as_deref(),
        dividend_mode: dividend_mode.as_deref(),
        only_multi_chain: params.only_multi_chain,
        only_with_liquidity: params.only_with_liquidity,
        min_tvl: params.min_tvl,
        sort: &params.sort,
        descending: !params.order.eq_ignore_ascii_case("asc"),
        limit: limit as i64,
        offset: i64::try_from(start).unwrap_or(i64::MAX),
    }).await?;

    let total_pages = if total <= 0 {
        0
    } else {
        (total as usize).div_ceil(limit)
    };
    let has_more = page < total_pages;
    let next_page = has_more.then_some(page + 1);

    let mut payload = serde_json::json!({
        "total": total,
        "page": page,
        "limit": limit,
        "total_pages": total_pages,
        "has_more": has_more,
        "items": paged
    });
    if let (Some(np), Some(obj)) = (next_page, payload.as_object_mut()) {
        obj.insert("next_page".to_string(), serde_json::json!(np));
    }

    let mut resp = Json(payload).into_response();
    if let Some(np) = next_page {
        if let Ok(val) = format!("</api/v1/stocks?page={np}&limit={limit}>; rel=\"next\"").parse() {
            resp.headers_mut().insert(axum::http::header::LINK, val);
        }
    }
    Ok(resp)
}

#[derive(Debug, Serialize)]
pub struct StockDetailResponse {
    pub underlying: UnderlyingRecord,
    pub deployments: Vec<TokenDeploymentView>,
    pub venues: Vec<ProviderChainVenue>,
    pub pools: Vec<DexPoolView>,
    pub issuers: Vec<IssuerRecord>,
    pub snapshots: Vec<MarketSnapshotPoint>,
    pub default_decision: DecisionResult,
}

#[derive(Debug, Deserialize)]
pub struct StockDetailQuery {
    #[serde(default)]
    pub include_history: bool,
}

pub async fn get_stock_detail(
    State(state): State<AppState>,
    Path(ticker): Path<String>,
    Query(params): Query<StockDetailQuery>,
) -> Result<Json<StockDetailResponse>, ApiError> {
    let rows = repo::fetch_deployments_all(&state.pool, None, Some(&ticker)).await?;
    if rows.is_empty() {
        return Err(ApiError(
            anyhow::anyhow!("Tokenized stock '{ticker}' not found"),
            StatusCode::NOT_FOUND,
        ));
    }

    let underlying = rows[0].0.clone();
    let deployments: Vec<TokenDeploymentView> = rows.iter().map(|(_, d)| d.clone()).collect();
    let dep_ids: Vec<i64> = deployments.iter().map(|d| d.id).collect();

    let (pools, snapshots, all_issuers) = tokio::try_join!(
        repo::fetch_pools_for_deployments(&state.pool, &dep_ids),
        async {
            if params.include_history {
                repo::fetch_snapshots_for_deployments(&state.pool, &dep_ids).await
            } else {
                Ok(Vec::new())
            }
        },
        repo::list_issuers(&state.pool),
    )?;
    let liquidity_pools: Vec<_> = pools.iter().map(repo::LiquidityPool::from).collect();
    let venues = repo::group_deployments_into_stocks(rows, &liquidity_pools)
        .pop()
        .map_or_else(Vec::new, |stock| stock.venues);

    let present_issuer_ids: HashSet<&str> =
        deployments.iter().map(|d| d.issuer_id.as_str()).collect();
    let issuers: Vec<IssuerRecord> = all_issuers
        .iter()
        .filter(|i| present_issuer_ids.contains(i.id.as_str()))
        .cloned()
        .collect();
    let issuers_map: HashMap<String, IssuerRecord> = all_issuers
        .into_iter()
        .map(|i| (i.id.clone(), i))
        .collect();

    let default_query = DecisionQuery {
        order_size_usd: 5_000.0,
        prefer_no_kyc: false,
        dividend_pref: "any".to_string(),
        jurisdiction: "non_us".to_string(),
    };
    let default_decision = evaluate_routes(
        &underlying.ticker,
        &default_query,
        &deployments,
        &pools,
        &issuers_map,
    );

    Ok(Json(StockDetailResponse {
        underlying,
        deployments,
        venues,
        pools,
        issuers,
        snapshots,
        default_decision,
    }))
}

pub async fn get_stock_history(
    State(state): State<AppState>,
    Path(ticker): Path<String>,
) -> Result<Json<Vec<MarketSnapshotPoint>>, ApiError> {
    let ids = repo::fetch_deployment_ids(&state.pool, &ticker).await?;
    if ids.is_empty() {
        return Err(ApiError(
            anyhow::anyhow!("Tokenized stock '{ticker}' not found"),
            StatusCode::NOT_FOUND,
        ));
    }
    Ok(Json(repo::fetch_snapshots_for_deployments(&state.pool, &ids).await?))
}

pub async fn get_stock_decision(
    State(state): State<AppState>,
    Path(ticker): Path<String>,
    Query(query): Query<DecisionQuery>,
) -> Result<Json<DecisionResult>, ApiError> {
    let rows = repo::fetch_deployments_all(&state.pool, None, Some(&ticker)).await?;
    if rows.is_empty() {
        return Err(ApiError(
            anyhow::anyhow!("Tokenized stock '{ticker}' not found"),
            StatusCode::NOT_FOUND,
        ));
    }

    let underlying_ticker = rows[0].0.ticker.clone();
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

    let decision = evaluate_routes(&underlying_ticker, &query, &deployments, &pools, &issuers_map);
    Ok(Json(decision))
}

#[derive(Debug, Deserialize)]
pub struct CompareQuery {
    pub tickers: String,
    #[serde(default = "default_basket_order")]
    pub order_size_usd: f64,
}

fn default_basket_order() -> f64 {
    10_000.0
}

pub async fn compare_stocks(
    State(state): State<AppState>,
    Query(params): Query<CompareQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !params.order_size_usd.is_finite() || params.order_size_usd < 0.0 {
        return Err(ApiError(
            anyhow::anyhow!("Order size must be a finite nonnegative number"),
            StatusCode::BAD_REQUEST,
        ));
    }
    let mut seen = HashSet::new();
    let requested: Vec<String> = params
        .tickers
        .split(',')
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty() && seen.insert(s.clone()))
        .take(26)
        .collect();
    if requested.len() > 25 {
        return Err(ApiError(
            anyhow::anyhow!("A basket can contain up to 25 distinct tickers"),
            StatusCode::BAD_REQUEST,
        ));
    }

    let all_items = repo::fetch_stocks_by_tickers(&state.pool, &requested).await?;
    let by_ticker: HashMap<String, StockListItem> = all_items
        .into_iter()
        .map(|i| (i.ticker.clone(), i))
        .collect();

    let mut matched = Vec::new();
    let mut missing = Vec::new();
    for t in &requested {
        if let Some(item) = by_ticker.get(t) {
            matched.push(item.clone());
        } else {
            missing.push(t.clone());
        }
    }

    let per_stock_order = if !requested.is_empty() {
        params.order_size_usd / requested.len() as f64
    } else {
        0.0
    };
    let unallocated = if requested.is_empty() {
        params.order_size_usd
    } else {
        per_stock_order * missing.len() as f64
    };

    let active_chains = repo::list_active_chain_names(&state.pool).await?;
    let mut basket_summary = serde_json::Map::new();
    for (cid, chain_name) in active_chains {
        let covered = matched.iter().filter(|i| i.by_chain.contains_key(&cid)).count();
        let liquid = matched
            .iter()
            .filter(|i| {
                i.by_chain
                    .get(&cid)
                    .map(|c| c.best_provider_pools > 0)
                    .unwrap_or(false)
            })
            .count();
        // Use best SINGLE provider TVL/vol per stock on this chain (never inflating across non-fungible tokens)
        let total_tvl: f64 = matched
            .iter()
            .filter_map(|i| i.by_chain.get(&cid).map(|c| c.best_provider_tvl_usd))
            .sum();
        let total_vol: f64 = matched
            .iter()
            .filter_map(|i| i.by_chain.get(&cid).map(|c| c.best_provider_volume_24h_usd))
            .sum();
        let weakest = matched
            .iter()
            .filter_map(|i| {
                i.by_chain
                    .get(&cid)
                    .and_then(|c| c.best_provider_largest_pool_tvl_usd)
            })
            .reduce(f64::min);

        basket_summary.insert(
            cid,
            serde_json::json!({
                "chain_name": chain_name,
                "covered_count": covered,
                "with_dex_liquidity_count": liquid,
                "total_tvl_usd": total_tvl,
                "total_volume_24h_usd": total_vol,
                "weakest_largest_pool_tvl_usd": weakest
            }),
        );
    }

    Ok(Json(serde_json::json!({
        "requested_tickers": requested,
        "missing_tickers": missing,
        "order_size_usd": params.order_size_usd,
        "equal_weight_per_stock_usd": per_stock_order,
        "unallocated_order_usd": unallocated,
        "basket_summary": basket_summary,
        "items": matched
    })))
}

pub async fn get_issuers(State(state): State<AppState>) -> Result<Json<serde_json::Value>, ApiError> {
    let issuers = repo::list_issuers(&state.pool).await?;
    Ok(Json(serde_json::json!({ "issuers": issuers })))
}

pub async fn get_sitemap_data(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (tickers, chains) = tokio::try_join!(
        repo::fetch_sitemap_tickers(&state.pool),
        repo::list_chains(&state.pool, false),
    )?;
    Ok(Json(serde_json::json!({
        "chains": chains.into_iter().map(|c| c.chain.id).collect::<Vec<_>>(),
        "tickers": tickers.into_iter().map(|(t, updated, has_liq)| serde_json::json!({
            "ticker": t,
            "updated_at": updated,
            "has_liquidity": has_liq
        })).collect::<Vec<_>>()
    })))
}

pub async fn trigger_sync(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<(StatusCode, Json<serde_json::Value>), ApiError> {
    let expected = state.admin_token.as_deref().ok_or_else(|| {
        ApiError(anyhow::anyhow!("Admin sync is disabled"), StatusCode::NOT_FOUND)
    })?;
    let provided = headers.get("x-admin-token").and_then(|v| v.to_str().ok());
    if !provided.is_some_and(|token| crate::x402::constant_time_eq(token, expected)) {
        return Err(ApiError(
            anyhow::anyhow!("Unauthorized admin sync trigger"),
            StatusCode::UNAUTHORIZED,
        ));
    }

    let guard = state.sync_lock.try_lock_owned().map_err(|_| {
        ApiError(anyhow::anyhow!("A sync is already running"), StatusCode::CONFLICT)
    })?;
    tokio::spawn(async move {
        let _guard = guard;
        if let Err(err) = state.sync.sync_all().await {
            tracing::error!(%err, "Admin sync failed");
        } else {
            state.response_cache.invalidate_all();
        }
    });

    Ok((
        StatusCode::ACCEPTED,
        Json(serde_json::json!({ "status": "accepted" })),
    ))
}
