use crate::client::ChainHealth;
use anyhow::{Result, anyhow, ensure};
use reqwest::Client;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tracing::warn;

const DEFAULT_FREE_URLS: &[&str] = &[
    "https://solana-rpc.publicnode.com",
    "https://solana.drpc.org",
    "https://api.mainnet-beta.solana.com",
];
const FREE_TIMEOUT: Duration = Duration::from_secs(12);
const PAID_TIMEOUT: Duration = Duration::from_secs(15);
const INITIAL_EWMA_MS: f64 = 200.0;
const EWMA_ALPHA: f64 = 0.25;
const FAILURE_THRESHOLD: u32 = 3;
const CIRCUIT_BASE_SECS: u64 = 30;
const CIRCUIT_MAX_SECS: u64 = 300;
const UNAUTHORIZED_COOLDOWN: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SolanaTier {
    Free,
    Paid,
}

impl SolanaTier {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Free => "free",
            Self::Paid => "paid",
        }
    }
}

#[derive(Debug)]
struct EndpointHealth {
    ewma_latency_ms: f64,
    consecutive_failures: u32,
    circuit_open_until: Option<Instant>,
}

impl Default for EndpointHealth {
    fn default() -> Self {
        Self {
            ewma_latency_ms: INITIAL_EWMA_MS,
            consecutive_failures: 0,
            circuit_open_until: None,
        }
    }
}

#[derive(Debug)]
struct SolanaEndpoint {
    url: String,
    tier: SolanaTier,
    state: Mutex<EndpointHealth>,
}

impl SolanaEndpoint {
    fn new(url: String, tier: SolanaTier) -> Self {
        Self {
            url,
            tier,
            state: Mutex::new(EndpointHealth::default()),
        }
    }

    fn snapshot(&self, now: Instant) -> (bool, f64, Option<Instant>) {
        let g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let is_open = g.circuit_open_until.is_some_and(|until| until > now);
        (is_open, g.ewma_latency_ms, g.circuit_open_until)
    }

    fn record_success(&self, latency_ms: f64) {
        let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        g.consecutive_failures = 0;
        g.circuit_open_until = None;
        g.ewma_latency_ms = g.ewma_latency_ms * (1.0 - EWMA_ALPHA) + latency_ms * EWMA_ALPHA;
    }

    fn record_failure(&self, now: Instant, rate_limited: bool, immediate_cooldown: Option<Duration>) {
        let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        g.consecutive_failures = g.consecutive_failures.saturating_add(1);
        if let Some(cooldown) = immediate_cooldown {
            g.circuit_open_until = Some(now + cooldown);
            return;
        }
        if rate_limited || g.consecutive_failures >= FAILURE_THRESHOLD {
            let over = g.consecutive_failures.saturating_sub(FAILURE_THRESHOLD).min(4);
            let cooldown_secs = (CIRCUIT_BASE_SECS.saturating_mul(1_u64 << over)).min(CIRCUIT_MAX_SECS);
            g.circuit_open_until = Some(now + Duration::from_secs(cooldown_secs));
        }
    }
}

#[derive(Debug)]
enum RpcCallError {
    RateLimited,
    Unauthorized(u16),
    Other(anyhow::Error),
}

impl RpcCallError {
    fn into_anyhow(self) -> anyhow::Error {
        match self {
            Self::RateLimited => anyhow!("Solana RPC rate limited (HTTP 429)"),
            Self::Unauthorized(code) => anyhow!("Solana RPC unauthorized (HTTP {code})"),
            Self::Other(err) => err,
        }
    }

    fn result_label(&self) -> &'static str {
        match self {
            Self::RateLimited => "rate_limited",
            Self::Unauthorized(_) => "unauthorized",
            Self::Other(_) => "error",
        }
    }

    fn immediate_cooldown(&self) -> Option<Duration> {
        match self {
            Self::Unauthorized(_) => Some(UNAUTHORIZED_COOLDOWN),
            _ => None,
        }
    }
}

fn bound_metric_method(method: &str) -> &'static str {
    match method {
        "getHealth" => "getHealth",
        "getMultipleAccounts" => "getMultipleAccounts",
        _ => "other",
    }
}

#[derive(Clone)]
pub struct SolanaRpcClient {
    http: Client,
    endpoints: Arc<Vec<SolanaEndpoint>>,
    rr: Arc<AtomicUsize>,
}

#[derive(Debug, Clone)]
pub struct SolanaMintState {
    pub mint: String,
    pub decimals: Option<u8>,
    pub raw_total_supply: Option<f64>,
    pub raw_total_supply_raw: Option<String>,
    pub ui_multiplier: Option<f64>,
    pub pending_multiplier: Option<f64>,
    pub effective_at: Option<i64>,
}

fn push_unique(out: &mut Vec<String>, raw: &str) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    if !out.iter().any(|existing| existing == trimmed) {
        out.push(trimmed.to_string());
    }
}

pub(crate) fn build_tiers_from_lookup<F>(lookup: F) -> (Vec<String>, Vec<String>)
where
    F: Fn(&str) -> Option<String>,
{
    let mut free = Vec::new();
    if let Some(authoritative_free) = lookup("SOLANA_FREE_RPC_URLS") {
        for item in authoritative_free.split(',') {
            push_unique(&mut free, item);
        }
    }
    if free.is_empty() {
        if let Some(primary) = lookup("SOLANA_RPC_URL") {
            push_unique(&mut free, &primary);
        }
        if let Some(list) = lookup("SOLANA_RPC_URLS") {
            for item in list.split(',') {
                push_unique(&mut free, item);
            }
        }
        if let Some(fallback) = lookup("SOLANA_FALLBACK_RPC_URL") {
            push_unique(&mut free, &fallback);
        }
        for default_url in DEFAULT_FREE_URLS {
            push_unique(&mut free, default_url);
        }
    }

    let mut paid = Vec::new();
    if let Some(paid_raw) = lookup("SOLANA_PAID_RPC_URL") {
        for item in paid_raw.split(',') {
            let trimmed = item.trim();
            if !trimmed.is_empty() && !free.iter().any(|f| f == trimmed) {
                push_unique(&mut paid, trimmed);
            }
        }
    }
    if paid.is_empty() {
        if let Some(alchemy_key) = lookup("ALCHEMY_API_KEY") {
            let key = alchemy_key.trim();
            if !key.is_empty() {
                let derived = format!("https://solana-mainnet.g.alchemy.com/v2/{key}");
                if !free.iter().any(|f| f == &derived) {
                    push_unique(&mut paid, &derived);
                }
            }
        }
    }

    (free, paid)
}

impl SolanaRpcClient {
    pub fn from_env() -> Result<Self> {
        let (free_urls, paid_urls) = build_tiers_from_lookup(|k| std::env::var(k).ok());
        Self::from_tiers(free_urls, paid_urls)
    }

    pub fn from_tiers(free_urls: Vec<String>, paid_urls: Vec<String>) -> Result<Self> {
        let mut endpoints = Vec::with_capacity(free_urls.len() + paid_urls.len());
        let mut seen = Vec::with_capacity(free_urls.len() + paid_urls.len());

        for url in free_urls {
            let trimmed = url.trim().to_string();
            if !trimmed.is_empty() && !seen.contains(&trimmed) {
                seen.push(trimmed.clone());
                endpoints.push(SolanaEndpoint::new(trimmed, SolanaTier::Free));
            }
        }
        for url in paid_urls {
            let trimmed = url.trim().to_string();
            if !trimmed.is_empty() && !seen.contains(&trimmed) {
                seen.push(trimmed.clone());
                endpoints.push(SolanaEndpoint::new(trimmed, SolanaTier::Paid));
            }
        }

        let http = Client::builder()
            .pool_max_idle_per_host(4)
            .build()?;

        Ok(Self {
            http,
            endpoints: Arc::new(endpoints),
            rr: Arc::new(AtomicUsize::new(0)),
        })
    }

    fn ordered_endpoints(&self, now: Instant) -> Vec<&SolanaEndpoint> {
        let total = self.endpoints.len();
        if total == 0 {
            return Vec::new();
        }
        let tie_break = self.rr.fetch_add(1, Ordering::Relaxed);

        let mut free_healthy: Vec<(f64, usize, &SolanaEndpoint)> = Vec::new();
        let mut paid_healthy: Vec<(f64, usize, &SolanaEndpoint)> = Vec::new();
        let mut free_open: Vec<(Option<Instant>, usize, &SolanaEndpoint)> = Vec::new();
        let mut paid_open: Vec<(Option<Instant>, usize, &SolanaEndpoint)> = Vec::new();

        for (idx, ep) in self.endpoints.iter().enumerate() {
            let (is_open, ewma, until) = ep.snapshot(now);
            let rotated = (idx + total - (tie_break % total)) % total;
            match (ep.tier, is_open) {
                (SolanaTier::Free, false) => free_healthy.push((ewma, rotated, ep)),
                (SolanaTier::Paid, false) => paid_healthy.push((ewma, rotated, ep)),
                (SolanaTier::Free, true) => free_open.push((until, rotated, ep)),
                (SolanaTier::Paid, true) => paid_open.push((until, rotated, ep)),
            }
        }

        let cmp_healthy = |a: &(f64, usize, &SolanaEndpoint), b: &(f64, usize, &SolanaEndpoint)| {
            // Treat latencies within 25ms as ties so equal endpoints rotate cleanly.
            if (a.0 - b.0).abs() <= 25.0 {
                a.1.cmp(&b.1)
            } else {
                a.0.total_cmp(&b.0)
            }
        };
        free_healthy.sort_by(cmp_healthy);
        paid_healthy.sort_by(cmp_healthy);

        let mut ordered: Vec<&SolanaEndpoint> =
            Vec::with_capacity(free_healthy.len() + paid_healthy.len() + 2);
        ordered.extend(free_healthy.into_iter().map(|(_, _, ep)| ep));
        ordered.extend(paid_healthy.into_iter().map(|(_, _, ep)| ep));

        // Half-open recovery fallback: if every endpoint in both tiers is circuit-open,
        // probe the earliest-expiring free endpoint first, then earliest paid endpoint.
        if ordered.is_empty() {
            free_open.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            paid_open.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            if let Some((_, _, ep)) = free_open.first() {
                ordered.push(*ep);
            }
            if let Some((_, _, ep)) = paid_open.first() {
                ordered.push(*ep);
            }
        }

        ordered
    }

    async fn post_rpc(
        &self,
        ep: &SolanaEndpoint,
        payload: &Value,
    ) -> std::result::Result<Value, RpcCallError> {
        let timeout = match ep.tier {
            SolanaTier::Free => FREE_TIMEOUT,
            SolanaTier::Paid => PAID_TIMEOUT,
        };
        let resp = self
            .http
            .post(&ep.url)
            .timeout(timeout)
            .json(payload)
            .send()
            .await
            .map_err(|err| {
                if err.is_timeout() {
                    RpcCallError::Other(anyhow!("Solana RPC request timed out"))
                } else {
                    RpcCallError::Other(anyhow!("Solana RPC request failed"))
                }
            })?;
        let status = resp.status();
        if status.as_u16() == 429 {
            return Err(RpcCallError::RateLimited);
        }
        if matches!(status.as_u16(), 401 | 403) {
            return Err(RpcCallError::Unauthorized(status.as_u16()));
        }
        if !status.is_success() {
            return Err(RpcCallError::Other(anyhow!("Solana RPC returned HTTP {status}")));
        }
        let val: Value = resp
            .json()
            .await
            .map_err(|_| RpcCallError::Other(anyhow!("Could not read Solana RPC JSON response")))?;
        if let Some(err) = val.get("error") {
            if let Some(code) = err.get("code").and_then(Value::as_i64) {
                return Err(RpcCallError::Other(anyhow!("Solana RPC error code {code}")));
            }
            return Err(RpcCallError::Other(anyhow!("Solana RPC returned an error")));
        }
        val.get("result")
            .cloned()
            .ok_or_else(|| RpcCallError::Other(anyhow!("Solana RPC missing result")))
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let payload = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params
        });
        let metric_method = bound_metric_method(method);
        let candidates = self.ordered_endpoints(Instant::now());
        let total = candidates.len();
        let mut last_err: Option<anyhow::Error> = None;

        for (idx, ep) in candidates.iter().enumerate() {
            let started = Instant::now();
            match self.post_rpc(ep, &payload).await {
                Ok(v) => {
                    let elapsed = started.elapsed();
                    ep.record_success(elapsed.as_secs_f64() * 1000.0);
                    metrics::counter!(
                        "stockchain_solana_rpc_requests_total",
                        "tier" => ep.tier.as_str(),
                        "method" => metric_method,
                        "result" => "ok"
                    )
                    .increment(1);
                    metrics::histogram!(
                        "stockchain_solana_rpc_duration_seconds",
                        "tier" => ep.tier.as_str()
                    )
                    .record(elapsed.as_secs_f64());
                    return Ok(v);
                }
                Err(call_err) => {
                    let elapsed = started.elapsed();
                    let rate_limited = matches!(call_err, RpcCallError::RateLimited);
                    let immediate_cooldown = call_err.immediate_cooldown();
                    let result_label = call_err.result_label();
                    ep.record_failure(Instant::now(), rate_limited, immediate_cooldown);
                    metrics::counter!(
                        "stockchain_solana_rpc_requests_total",
                        "tier" => ep.tier.as_str(),
                        "method" => metric_method,
                        "result" => result_label
                    )
                    .increment(1);
                    metrics::histogram!(
                        "stockchain_solana_rpc_duration_seconds",
                        "tier" => ep.tier.as_str()
                    )
                    .record(elapsed.as_secs_f64());
                    let err = call_err.into_anyhow();
                    if idx + 1 < total {
                        // Never log raw URLs or API keys.
                        warn!(
                            tier = ep.tier.as_str(),
                            attempt = idx + 1,
                            total,
                            %err,
                            "Solana RPC failed, failing over to next endpoint"
                        );
                    }
                    last_err = Some(err);
                }
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("No Solana RPC endpoints configured")))
    }

    pub async fn check_health(&self) -> ChainHealth {
        let start = Instant::now();
        match self.call("getHealth", json!([])).await {
            Ok(_) => ChainHealth {
                chain_id: 0,
                healthy: true,
                latency_ms: start.elapsed().as_millis(),
                via_erpc: false,
                error: None,
            },
            Err(_) => ChainHealth {
                chain_id: 0,
                healthy: false,
                latency_ms: start.elapsed().as_millis(),
                via_erpc: false,
                error: Some("Solana RPC unavailable".to_string()),
            },
        }
    }

    /// Batch-fetches SPL / Token-2022 mint supply + ScaledUiAmount multiplier via getMultipleAccounts(jsonParsed).
    pub async fn fetch_mint_states(&self, mints: &[String]) -> Result<Vec<SolanaMintState>> {
        let mut out = Vec::with_capacity(mints.len());

        for chunk in mints.chunks(10) {
            let result = self
                .call(
                    "getMultipleAccounts",
                    json!([chunk, { "encoding": "jsonParsed" }]),
                )
                .await?;
            let accounts = result
                .get("value")
                .and_then(|v| v.as_array())
                .ok_or_else(|| anyhow!("Missing value array in getMultipleAccounts"))?;
            ensure!(
                accounts.len() == chunk.len(),
                "Solana RPC returned an unexpected number of mint accounts"
            );
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs() as i64;

            for (mint, acc) in chunk.iter().zip(accounts.iter()) {
                let mut state = SolanaMintState {
                    mint: mint.clone(),
                    decimals: None,
                    raw_total_supply: None,
                    raw_total_supply_raw: None,
                    ui_multiplier: None,
                    pending_multiplier: None,
                    effective_at: None,
                };

                if let Some(info) = acc
                    .pointer("/data/parsed/info")
                    .and_then(|v| v.as_object())
                {
                    let decimals = info
                        .get("decimals")
                        .and_then(|v| v.as_u64())
                        .map(|d| d as u8);
                    state.decimals = decimals;

                    if let Some(supply_str) = info.get("supply").and_then(|v| v.as_str()) {
                        state.raw_total_supply_raw = Some(supply_str.to_string());
                        if let (Ok(raw_u128), Some(dec)) = (supply_str.parse::<u128>(), decimals) {
                            state.raw_total_supply =
                                Some((raw_u128 as f64) / 10_f64.powi(dec as i32));
                        }
                    }

                    let scaled_ui_amount = info
                        .get("extensions")
                        .and_then(Value::as_array)
                        .and_then(|exts| {
                            exts.iter().find(|ext| {
                                ext.get("extension").and_then(Value::as_str)
                                    == Some("scaledUiAmountConfig")
                            })
                        })
                        .and_then(|ext| ext.get("state"));
                    if let Some(config) = scaled_ui_amount {
                        (
                            state.ui_multiplier,
                            state.pending_multiplier,
                            state.effective_at,
                        ) = scaled_ui_multipliers(config, now);
                    }
                }

                out.push(state);
            }

            tokio::time::sleep(Duration::from_millis(120)).await;
        }

        Ok(out)
    }
}

fn scaled_ui_multipliers(config: &Value, now: i64) -> (Option<f64>, Option<f64>, Option<i64>) {
    let multiplier = |key| {
        config
            .get(key)
            .and_then(|value| {
                value
                    .as_f64()
                    .or_else(|| value.as_str()?.parse::<f64>().ok())
            })
            .filter(|value| value.is_finite() && *value > 0.0)
    };
    let current = multiplier("multiplier");
    let next = multiplier("newMultiplier");
    let effective_at = config
        .get("newMultiplierEffectiveTimestamp")
        .and_then(Value::as_i64);

    match (next, effective_at) {
        (Some(next), Some(at)) if at <= now => (Some(next), None, None),
        (Some(next), Some(at)) => (current, Some(next), Some(at)),
        _ => (current, None, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_mock_rpc(
        status_line: &'static str,
        body: &'static str,
    ) -> (String, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind mock rpc");
        let addr = listener.local_addr().expect("local_addr");
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);
        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = [0_u8; 4096];
                let _ = stream.read(&mut buf).await;
                hits_clone.fetch_add(1, Ordering::SeqCst);
                let resp = format!(
                    "HTTP/1.1 {status_line}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        (format!("http://{addr}"), hits, handle)
    }

    #[test]
    fn selects_solana_multiplier_at_activation() {
        let mut config = json!({
            "multiplier": "1.25",
            "newMultiplier": "2.0",
            "newMultiplierEffectiveTimestamp": 100
        });
        assert_eq!(
            scaled_ui_multipliers(&config, 99),
            (Some(1.25), Some(2.0), Some(100))
        );
        assert_eq!(scaled_ui_multipliers(&config, 100), (Some(2.0), None, None));
        assert_eq!(scaled_ui_multipliers(&config, 101), (Some(2.0), None, None));

        config["newMultiplierEffectiveTimestamp"] = json!(0);
        assert_eq!(scaled_ui_multipliers(&config, 101), (Some(2.0), None, None));
    }

    #[test]
    fn derives_alchemy_paid_backup_and_respects_authoritative_free_list() {
        let mut env = HashMap::new();
        env.insert(
            "SOLANA_FREE_RPC_URLS",
            " https://free1.example , https://free2.example , https://free1.example ",
        );
        env.insert("ALCHEMY_API_KEY", "test-alchemy-key");

        let (free, paid) = build_tiers_from_lookup(|k| env.get(k).map(|v| (*v).to_string()));
        assert_eq!(
            free,
            vec!["https://free1.example", "https://free2.example"]
        );
        assert_eq!(
            paid,
            vec!["https://solana-mainnet.g.alchemy.com/v2/test-alchemy-key"]
        );

        // Explicit SOLANA_PAID_RPC_URL overrides derived Alchemy URL and deduplicates against free.
        env.insert(
            "SOLANA_PAID_RPC_URL",
            "https://free1.example,https://paid.example",
        );
        let (free2, paid2) = build_tiers_from_lookup(|k| env.get(k).map(|v| (*v).to_string()));
        assert_eq!(free2.len(), 2);
        assert_eq!(paid2, vec!["https://paid.example"]);
    }

    #[tokio::test]
    async fn prefers_free_tier_and_fails_over_to_paid_only_when_free_fails() {
        // Case 1: Healthy free serves request with 0 calls to paid.
        let (free_ok, free_ok_hits, h1) =
            spawn_mock_rpc("200 OK", r#"{"jsonrpc":"2.0","id":1,"result":"ok"}"#).await;
        let (paid_ok, paid_ok_hits, h2) =
            spawn_mock_rpc("200 OK", r#"{"jsonrpc":"2.0","id":1,"result":"ok"}"#).await;

        let client = SolanaRpcClient::from_tiers(vec![free_ok], vec![paid_ok]).expect("client");
        assert!(client.check_health().await.healthy);
        assert_eq!(free_ok_hits.load(Ordering::SeqCst), 1);
        assert_eq!(paid_ok_hits.load(Ordering::SeqCst), 0);

        // Case 2: 429 on free #1 opens circuit immediately and fails over to paid when no other free exists.
        let (free_429, free_429_hits, h3) =
            spawn_mock_rpc("429 Too Many Requests", r#"{"error":"rate limited"}"#).await;
        let (paid_backup, paid_backup_hits, h4) =
            spawn_mock_rpc("200 OK", r#"{"jsonrpc":"2.0","id":1,"result":"ok"}"#).await;
        let client_failover =
            SolanaRpcClient::from_tiers(vec![free_429], vec![paid_backup]).expect("client");

        assert!(client_failover.check_health().await.healthy);
        assert_eq!(free_429_hits.load(Ordering::SeqCst), 1);
        assert_eq!(paid_backup_hits.load(Ordering::SeqCst), 1);

        // Next call skips circuit-open free endpoint and goes directly to paid.
        assert!(client_failover.check_health().await.healthy);
        assert_eq!(free_429_hits.load(Ordering::SeqCst), 1);
        assert_eq!(paid_backup_hits.load(Ordering::SeqCst), 2);

        // Case 3: When free #1 is circuit-open and free #2 is healthy, paid is NOT touched.
        let (f1, f1_hits, h5) =
            spawn_mock_rpc("429 Too Many Requests", r#"{"error":"rate limited"}"#).await;
        let (f2, f2_hits, h6) =
            spawn_mock_rpc("200 OK", r#"{"jsonrpc":"2.0","id":1,"result":"ok"}"#).await;
        let (p, p_hits, h7) =
            spawn_mock_rpc("200 OK", r#"{"jsonrpc":"2.0","id":1,"result":"ok"}"#).await;
        let client_two_free = SolanaRpcClient::from_tiers(vec![f1, f2], vec![p]).expect("client");

        assert!(client_two_free.check_health().await.healthy);
        assert!(client_two_free.check_health().await.healthy);
        assert_eq!(p_hits.load(Ordering::SeqCst), 0);
        assert!(f2_hits.load(Ordering::SeqCst) >= 1);
        assert!(f1_hits.load(Ordering::SeqCst) <= 1);

        for h in [h1, h2, h3, h4, h5, h6, h7] {
            h.abort();
        }
    }

    #[tokio::test]
    async fn opens_circuit_immediately_on_unauthorized_endpoint() {
        let (unauth, unauth_hits, h1) =
            spawn_mock_rpc("403 Forbidden", r#"{"error":"forbidden"}"#).await;
        let (ok, ok_hits, h2) =
            spawn_mock_rpc("200 OK", r#"{"jsonrpc":"2.0","id":1,"result":"ok"}"#).await;

        let client = SolanaRpcClient::from_tiers(vec![unauth], vec![ok]).expect("client");
        assert!(client.check_health().await.healthy);
        assert_eq!(unauth_hits.load(Ordering::SeqCst), 1);
        assert_eq!(ok_hits.load(Ordering::SeqCst), 1);

        // Next call skips the 403 circuit-open endpoint completely.
        assert!(client.check_health().await.healthy);
        assert_eq!(unauth_hits.load(Ordering::SeqCst), 1);
        assert_eq!(ok_hits.load(Ordering::SeqCst), 2);

        h1.abort();
        h2.abort();
    }
}
