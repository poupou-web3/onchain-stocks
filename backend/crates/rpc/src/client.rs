use anyhow::{anyhow, Result};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tracing::warn;

const DEFAULT_RPC_TIMEOUT_SECS: u64 = 6;
const RPC_CONNECT_TIMEOUT_SECS: u64 = 3;
const UNHEALTHY_ENDPOINT_COOLDOWN: Duration = Duration::from_secs(60);

#[derive(Clone)]
pub struct RpcConfig {
    pub erpc_base_url: Option<String>,
    pub fallback_urls: HashMap<u64, Vec<String>>,
}

fn push_unique_url(out: &mut Vec<String>, raw: &str) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    if !out.iter().any(|existing| existing == trimmed) {
        out.push(trimmed.to_string());
    }
}

fn collect_chain_urls(
    custom_env: &str,
    list_env: &str,
    fallback_env: &str,
    defaults: &[&str],
) -> Vec<String> {
    let mut urls = Vec::new();
    if let Ok(custom) = std::env::var(custom_env) {
        push_unique_url(&mut urls, &custom);
    }
    if let Ok(list) = std::env::var(list_env) {
        for item in list.split(',') {
            push_unique_url(&mut urls, item);
        }
    }
    if let Ok(fallback) = std::env::var(fallback_env) {
        push_unique_url(&mut urls, &fallback);
    }
    for url in defaults {
        push_unique_url(&mut urls, url);
    }
    urls
}

impl RpcConfig {
    pub fn from_env() -> Self {
        let erpc_base_url = match std::env::var("ERPC_BASE_URL") {
            Ok(val) => {
                let trimmed = val.trim().trim_end_matches('/');
                if trimmed.is_empty()
                    || trimmed.eq_ignore_ascii_case("none")
                    || trimmed.eq_ignore_ascii_case("disabled")
                {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            }
            Err(_) => Some("http://localhost:4000/main/evm".to_string()),
        };

        let mut fallback_urls = HashMap::new();
        fallback_urls.insert(
            8453,
            collect_chain_urls(
                "BASE_CUSTOM_RPC_URL",
                "BASE_RPC_URLS",
                "BASE_FALLBACK_RPC_URL",
                &[
                    "https://base-rpc.publicnode.com",
                    "https://mainnet.base.org",
                    "https://base.drpc.org",
                    "https://base.meowrpc.com",
                    "https://1rpc.io/base",
                ],
            ),
        );
        fallback_urls.insert(
            4663,
            collect_chain_urls(
                "ROBINHOOD_CUSTOM_RPC_URL",
                "ROBINHOOD_RPC_URLS",
                "ROBINHOOD_FALLBACK_RPC_URL",
                &[
                    "https://robinhood.drpc.org",
                    "https://rpc.mainnet.chain.robinhood.com",
                ],
            ),
        );
        fallback_urls.insert(
            1,
            collect_chain_urls(
                "ETH_CUSTOM_RPC_URL",
                "ETH_RPC_URLS",
                "ETH_FALLBACK_RPC_URL",
                &[
                    "https://ethereum-rpc.publicnode.com",
                    "https://eth.drpc.org",
                    "https://eth.meowrpc.com",
                    "https://1rpc.io/eth",
                ],
            ),
        );
        fallback_urls.insert(
            56,
            collect_chain_urls(
                "BSC_CUSTOM_RPC_URL",
                "BSC_RPC_URLS",
                "BSC_FALLBACK_RPC_URL",
                &[
                    "https://bsc-rpc.publicnode.com",
                    "https://bsc.drpc.org",
                    "https://bsc-dataseed.bnbchain.org",
                    "https://bsc-dataseed1.defibit.io",
                ],
            ),
        );
        fallback_urls.insert(
            196,
            collect_chain_urls(
                "XLAYER_CUSTOM_RPC_URL",
                "XLAYER_RPC_URLS",
                "XLAYER_FALLBACK_RPC_URL",
                &[
                    "https://rpc.xlayer.tech",
                    "https://xlayer.drpc.org",
                    "https://xlayerrpc.okx.com",
                ],
            ),
        );
        fallback_urls.insert(
            57073,
            collect_chain_urls(
                "INK_CUSTOM_RPC_URL",
                "INK_RPC_URLS",
                "INK_FALLBACK_RPC_URL",
                &[
                    "https://rpc-gel.inkonchain.com",
                    "https://rpc-qnd.inkonchain.com",
                    "https://ink.drpc.org",
                ],
            ),
        );
        fallback_urls.insert(
            999,
            collect_chain_urls(
                "HYPEREVM_CUSTOM_RPC_URL",
                "HYPEREVM_RPC_URLS",
                "HYPEREVM_FALLBACK_RPC_URL",
                &[
                    "https://rpc.hyperliquid.xyz/evm",
                    "https://hyperliquid.drpc.org",
                ],
            ),
        );
        fallback_urls.insert(
            295,
            collect_chain_urls(
                "HEDERA_CUSTOM_RPC_URL",
                "HEDERA_RPC_URLS",
                "HEDERA_FALLBACK_RPC_URL",
                &["https://mainnet.hashio.io/api"],
            ),
        );
        fallback_urls.insert(
            42161,
            collect_chain_urls(
                "ARBITRUM_CUSTOM_RPC_URL",
                "ARBITRUM_RPC_URLS",
                "ARBITRUM_FALLBACK_RPC_URL",
                &[
                    "https://arbitrum-one-rpc.publicnode.com",
                    "https://arb1.arbitrum.io/rpc",
                    "https://arbitrum.drpc.org",
                    "https://1rpc.io/arb",
                ],
            ),
        );

        Self {
            erpc_base_url,
            fallback_urls,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainHealth {
    pub chain_id: u64,
    pub healthy: bool,
    pub latency_ms: u128,
    pub via_erpc: bool,
    pub error: Option<String>,
}

#[derive(Clone)]
pub struct ErpcClient {
    http: Client,
    config: RpcConfig,
    rr: Arc<AtomicUsize>,
    unhealthy_until: Arc<Mutex<HashMap<String, Instant>>>,
}

#[derive(Debug, Deserialize)]
struct RpcResponse {
    id: Value,
    result: Option<Value>,
    error: Option<Value>,
}

enum RpcAttemptError {
    /// Deterministic on-chain EVM revert (e.g. JSON-RPC error code 3 / execution reverted).
    /// Retrying another RPC node will return the same revert, so do not fail over.
    ExecutionRevert(anyhow::Error),
    /// Transport, HTTP, rate-limit, timeout, or upstream node failure — safe to fail over.
    Retriable(anyhow::Error),
}

impl ErpcClient {
    pub fn new(config: RpcConfig) -> Result<Self> {
        let timeout_secs = std::env::var("RPC_TIMEOUT_SECS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .map(|v| v.clamp(2, 30))
            .unwrap_or(DEFAULT_RPC_TIMEOUT_SECS);
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(RPC_CONNECT_TIMEOUT_SECS))
            .timeout(Duration::from_secs(timeout_secs))
            .pool_max_idle_per_host(8)
            .build()?;
        Ok(Self {
            http,
            config,
            rr: Arc::new(AtomicUsize::new(0)),
            unhealthy_until: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    fn erpc_url(&self, chain_id: u64) -> Option<String> {
        self.config
            .erpc_base_url
            .as_ref()
            .map(|base| format!("{base}/{chain_id}"))
    }

    fn mark_unhealthy(&self, url: &str) {
        if let Ok(mut guard) = self.unhealthy_until.lock() {
            guard.insert(url.to_string(), Instant::now() + UNHEALTHY_ENDPOINT_COOLDOWN);
        }
    }

    fn mark_healthy(&self, url: &str) {
        if let Ok(mut guard) = self.unhealthy_until.lock() {
            guard.remove(url);
        }
    }

    fn is_cooled_down(&self, url: &str, now: Instant) -> bool {
        self.unhealthy_until
            .lock()
            .ok()
            .and_then(|guard| guard.get(url).copied())
            .is_some_and(|until| until > now)
    }

    fn rotated_fallback_urls(&self, chain_id: u64) -> Vec<&str> {
        let Some(urls) = self.config.fallback_urls.get(&chain_id) else {
            return Vec::new();
        };
        if urls.is_empty() {
            return Vec::new();
        }
        let start = self.rr.fetch_add(1, Ordering::Relaxed) % urls.len();
        let now = Instant::now();
        let mut healthy = Vec::with_capacity(urls.len());
        let mut cooled = Vec::new();
        for url in urls[start..].iter().chain(urls[..start].iter()) {
            if self.is_cooled_down(url, now) {
                cooled.push(url.as_str());
            } else {
                healthy.push(url.as_str());
            }
        }
        healthy.extend(cooled);
        healthy
    }

    async fn post_json(&self, url: &str, payload: &Value) -> Result<Value> {
        let resp = self
            .http
            .post(url)
            .json(payload)
            .send()
            .await
            .map_err(|err| {
                if err.is_timeout() {
                    anyhow!("RPC request timed out")
                } else {
                    anyhow!("RPC request failed")
                }
            })?;

        let status = resp.status();
        if !status.is_success() {
            return Err(anyhow!("RPC returned HTTP {status}"));
        }
        resp.json().await.map_err(|_| anyhow!("Invalid JSON-RPC response"))
    }

    pub async fn call(&self, chain_id: u64, method: &str, params: Value) -> Result<Value> {
        let payload = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params
        });

        let mut last_err: Option<anyhow::Error> = None;

        if let Some(primary_url) = self.erpc_url(chain_id) {
            match self
                .post_json(&primary_url, &payload)
                .await
                .map_err(RpcAttemptError::Retriable)
                .and_then(Self::extract_single_result)
            {
                Ok(result) => {
                    self.mark_healthy(&primary_url);
                    return Ok(result);
                }
                Err(RpcAttemptError::ExecutionRevert(err)) => {
                    self.mark_healthy(&primary_url);
                    return Err(err);
                }
                Err(RpcAttemptError::Retriable(primary_err)) => {
                    self.mark_unhealthy(&primary_url);
                    warn!(
                        chain_id,
                        %primary_err,
                        "eRPC request failed, falling back to direct RPC pool"
                    );
                    last_err = Some(primary_err);
                }
            }
        }

        let urls = self.rotated_fallback_urls(chain_id);
        for (idx, url) in urls.iter().enumerate() {
            match self
                .post_json(url, &payload)
                .await
                .map_err(RpcAttemptError::Retriable)
                .and_then(Self::extract_single_result)
            {
                Ok(result) => {
                    self.mark_healthy(url);
                    return Ok(result);
                }
                Err(RpcAttemptError::ExecutionRevert(err)) => {
                    self.mark_healthy(url);
                    return Err(err);
                }
                Err(RpcAttemptError::Retriable(err)) => {
                    self.mark_unhealthy(url);
                    if idx + 1 < urls.len() {
                        warn!(
                            chain_id,
                            attempt = idx + 1,
                            total = urls.len(),
                            %err,
                            "Direct RPC failed, failing over to next endpoint"
                        );
                    }
                    last_err = Some(err);
                }
            }
        }

        Err(last_err.unwrap_or_else(|| anyhow!("No RPC endpoints configured for chain {chain_id}")))
    }

    fn extract_single_result(val: Value) -> std::result::Result<Value, RpcAttemptError> {
        let resp: RpcResponse = serde_json::from_value(val)
            .map_err(|_| RpcAttemptError::Retriable(anyhow!("Invalid JSON-RPC result")))?;
        if let Some(err) = resp.error {
            let sanitized = rpc_error(&err);
            return if is_execution_revert(&err) {
                Err(RpcAttemptError::ExecutionRevert(sanitized))
            } else {
                Err(RpcAttemptError::Retriable(sanitized))
            };
        }
        resp.result
            .ok_or_else(|| RpcAttemptError::Retriable(anyhow!("JSON-RPC response missing result")))
    }

    /// Sends a JSON-RPC batch and returns results ordered to match input calls.
    pub async fn batch_call(
        &self,
        chain_id: u64,
        calls: &[(String, Value)],
    ) -> Result<Vec<Result<Value>>> {
        if calls.is_empty() {
            return Ok(Vec::new());
        }

        let payload: Value = Value::Array(
            calls
                .iter()
                .enumerate()
                .map(|(idx, (method, params))| {
                    json!({
                        "jsonrpc": "2.0",
                        "id": idx + 1,
                        "method": method,
                        "params": params
                    })
                })
                .collect(),
        );

        let mut raw_result: Option<Value> = None;
        let mut last_err: Option<anyhow::Error> = None;

        if let Some(primary_url) = self.erpc_url(chain_id) {
            match self.post_json(&primary_url, &payload).await {
                Ok(val) if val.is_array() => raw_result = Some(val),
                Ok(_) => {
                    warn!(chain_id, "eRPC batch returned non-array, falling back to direct RPC pool");
                    last_err = Some(anyhow!("eRPC batch returned non-array for chain {chain_id}"));
                }
                Err(err) => {
                    warn!(chain_id, %err, "eRPC batch failed, falling back to direct RPC pool");
                    last_err = Some(err);
                }
            }
        }

        if raw_result.is_none() {
            let urls = self.rotated_fallback_urls(chain_id);
            for (idx, url) in urls.iter().enumerate() {
                match self.post_json(url, &payload).await {
                    Ok(val) if val.is_array() => {
                        self.mark_healthy(url);
                        raw_result = Some(val);
                        break;
                    }
                    Ok(_) => {
                        self.mark_unhealthy(url);
                        last_err = Some(anyhow!("Expected JSON-RPC batch array"));
                    }
                    Err(err) => {
                        self.mark_unhealthy(url);
                        if idx + 1 < urls.len() {
                            warn!(
                                chain_id,
                                attempt = idx + 1,
                                total = urls.len(),
                                %err,
                                "Direct RPC batch failed, failing over to next endpoint"
                            );
                        }
                        last_err = Some(err);
                    }
                }
            }
        }

        let raw = raw_result.ok_or_else(|| {
            last_err.unwrap_or_else(|| anyhow!("RPC batch failed for chain {chain_id}"))
        })?;

        let responses: Vec<RpcResponse> =
            serde_json::from_value(raw).map_err(|_| anyhow!("Expected JSON-RPC batch array"))?;

        let mut by_id: HashMap<usize, Result<Value>> = HashMap::with_capacity(responses.len());
        for resp in responses {
            if let Some(id) = resp.id.as_u64().map(|v| v as usize) {
                let item = if let Some(err) = resp.error {
                    Err(rpc_error(&err))
                } else if let Some(res) = resp.result {
                    Ok(res)
                } else {
                    Err(anyhow!("Missing result in batch item"))
                };
                by_id.insert(id, item);
            }
        }

        let mut ordered = Vec::with_capacity(calls.len());
        for idx in 0..calls.len() {
            ordered.push(
                by_id
                    .remove(&(idx + 1))
                    .unwrap_or_else(|| Err(anyhow!("Missing batch response for id {}", idx + 1))),
            );
        }
        Ok(ordered)
    }

    pub async fn check_chain_health(&self, chain_id: u64) -> ChainHealth {
        let start = Instant::now();
        let payload = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "eth_chainId",
            "params": []
        });
        let had_erpc = if let Some(erpc_url) = self.erpc_url(chain_id) {
            if self.probe_chain(&erpc_url, &payload, chain_id).await.is_ok() {
                return ChainHealth {
                    chain_id,
                    healthy: true,
                    latency_ms: start.elapsed().as_millis(),
                    via_erpc: true,
                    error: None,
                };
            }
            true
        } else {
            false
        };

        let mut fallback_ok = false;
        if let Some(urls) = self.config.fallback_urls.get(&chain_id) {
            for url in urls {
                if self.probe_chain(url, &payload, chain_id).await.is_ok() {
                    fallback_ok = true;
                    break;
                }
            }
        }

        ChainHealth {
            chain_id,
            healthy: fallback_ok,
            latency_ms: start.elapsed().as_millis(),
            via_erpc: false,
            error: if fallback_ok {
                if had_erpc {
                    Some("Using direct fallback".into())
                } else {
                    None
                }
            } else {
                Some("RPC unavailable or wrong chain".into())
            },
        }
    }

    async fn probe_chain(&self, url: &str, payload: &Value, chain_id: u64) -> Result<()> {
        let response = tokio::time::timeout(Duration::from_secs(2), self.post_json(url, payload))
            .await
            .map_err(|_| anyhow!("RPC health check timed out"))??;
        let id = Self::extract_single_result(response).map_err(|err| match err {
            RpcAttemptError::ExecutionRevert(e) | RpcAttemptError::Retriable(e) => e,
        })?;
        if parse_chain_id(&id) != Some(chain_id) {
            return Err(anyhow!("RPC returned an unexpected chain ID"));
        }
        Ok(())
    }
}

fn is_execution_revert(error: &Value) -> bool {
    let code = error.get("code").and_then(Value::as_i64);
    if code == Some(3) {
        return true;
    }
    if let Some(msg) = error.get("message").and_then(Value::as_str) {
        let lower = msg.to_ascii_lowercase();
        if lower.contains("revert")
            || lower.contains("invalid opcode")
            || lower.contains("out of gas")
        {
            return true;
        }
    }
    if let Some(data) = error.get("data").and_then(Value::as_str) {
        let trimmed = data.trim();
        if let Some(hex_body) = trimmed.strip_prefix("0x") {
            if hex_body.len() >= 8 && hex_body.bytes().all(|b| b.is_ascii_hexdigit()) {
                return true;
            }
        }
    }
    false
}

fn rpc_error(error: &Value) -> anyhow::Error {
    if let Some(code) = error.get("code").and_then(Value::as_i64) {
        anyhow!("JSON-RPC error code {code}")
    } else {
        anyhow!("JSON-RPC returned an error")
    }
}

fn parse_chain_id(value: &Value) -> Option<u64> {
    u64::from_str_radix(value.as_str()?.strip_prefix("0x")?, 16).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_chain_id_and_redacts_provider_messages() {
        assert_eq!(parse_chain_id(&json!("0x38")), Some(56));
        assert_eq!(parse_chain_id(&json!("not a chain")), None);
        assert_eq!(
            rpc_error(&json!({"code": -32000, "message": "private provider data"})).to_string(),
            "JSON-RPC error code -32000"
        );
    }

    #[test]
    fn deduplicates_and_rotates_rpc_endpoints() {
        let mut urls = Vec::new();
        push_unique_url(&mut urls, "https://a.example");
        push_unique_url(&mut urls, " https://b.example ");
        push_unique_url(&mut urls, "https://a.example");
        push_unique_url(&mut urls, "  ");
        assert_eq!(urls, vec!["https://a.example", "https://b.example"]);

        let mut fallback_urls = HashMap::new();
        fallback_urls.insert(8453, urls);
        let client = ErpcClient::new(RpcConfig {
            erpc_base_url: None,
            fallback_urls,
        })
        .unwrap();

        assert_eq!(
            client.rotated_fallback_urls(8453),
            vec!["https://a.example", "https://b.example"]
        );
        assert_eq!(
            client.rotated_fallback_urls(8453),
            vec!["https://b.example", "https://a.example"]
        );
        assert!(client.erpc_url(8453).is_none());

        client.mark_unhealthy("https://a.example");
        assert_eq!(
            client.rotated_fallback_urls(8453),
            vec!["https://b.example", "https://a.example"]
        );
        assert_eq!(
            client.rotated_fallback_urls(8453),
            vec!["https://b.example", "https://a.example"]
        );
        client.mark_healthy("https://a.example");
        assert_eq!(
            client.rotated_fallback_urls(8453),
            vec!["https://a.example", "https://b.example"]
        );
    }

    #[test]
    fn distinguishes_execution_reverts_from_retriable_node_errors() {
        assert!(is_execution_revert(&json!({
            "code": 3,
            "message": "execution reverted"
        })));
        assert!(is_execution_revert(&json!({
            "code": -32000,
            "message": "VM execution error: Reverted"
        })));
        assert!(is_execution_revert(&json!({
            "code": -32015,
            "message": "Transaction execution error",
            "data": "0x08c379a000000000"
        })));
        assert!(!is_execution_revert(&json!({
            "code": -32005,
            "message": "limit exceeded"
        })));
        assert!(!is_execution_revert(&json!({
            "code": -32000,
            "message": "header not found"
        })));
        assert!(!is_execution_revert(&json!({
            "code": -32603,
            "message": "internal server error"
        })));
    }
}
