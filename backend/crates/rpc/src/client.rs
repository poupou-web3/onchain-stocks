use anyhow::{anyhow, Result};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tracing::warn;

#[derive(Clone)]
pub struct RpcConfig {
    pub erpc_base_url: String,
    pub fallback_urls: HashMap<u64, String>,
}

impl RpcConfig {
    pub fn from_env() -> Self {
        let erpc_base_url = std::env::var("ERPC_BASE_URL")
            .unwrap_or_else(|_| "http://localhost:4000/main/evm".to_string())
            .trim_end_matches('/')
            .to_string();

        let mut fallback_urls = HashMap::new();
        fallback_urls.insert(
            8453,
            std::env::var("BASE_FALLBACK_RPC_URL")
                .unwrap_or_else(|_| "https://base.drpc.org".to_string()),
        );
        fallback_urls.insert(
            4663,
            std::env::var("ROBINHOOD_FALLBACK_RPC_URL")
                .unwrap_or_else(|_| "https://robinhood.drpc.org".to_string()),
        );
        fallback_urls.insert(
            1,
            std::env::var("ETH_FALLBACK_RPC_URL")
                .unwrap_or_else(|_| "https://eth.drpc.org".to_string()),
        );
        fallback_urls.insert(
            56,
            std::env::var("BSC_FALLBACK_RPC_URL")
                .unwrap_or_else(|_| "https://bsc.drpc.org".to_string()),
        );
        fallback_urls.insert(
            196,
            std::env::var("XLAYER_FALLBACK_RPC_URL")
                .unwrap_or_else(|_| "https://rpc.xlayer.tech".to_string()),
        );
        fallback_urls.insert(
            57073,
            std::env::var("INK_FALLBACK_RPC_URL")
                .unwrap_or_else(|_| "https://rpc-gel.inkonchain.com".to_string()),
        );
        fallback_urls.insert(
            999,
            std::env::var("HYPEREVM_FALLBACK_RPC_URL")
                .unwrap_or_else(|_| "https://rpc.hyperliquid.xyz/evm".to_string()),
        );
        fallback_urls.insert(
            295,
            std::env::var("HEDERA_FALLBACK_RPC_URL")
                .unwrap_or_else(|_| "https://mainnet.hashio.io/api".to_string()),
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
}

#[derive(Debug, Deserialize)]
struct RpcResponse {
    id: Value,
    result: Option<Value>,
    error: Option<Value>,
}

impl ErpcClient {
    pub fn new(config: RpcConfig) -> Result<Self> {
        let http = Client::builder()
            .timeout(Duration::from_secs(25))
            .pool_max_idle_per_host(8)
            .build()?;
        Ok(Self { http, config })
    }

    fn erpc_url(&self, chain_id: u64) -> String {
        format!("{}/{}", self.config.erpc_base_url, chain_id)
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

        let primary_url = self.erpc_url(chain_id);
        match self.post_json(&primary_url, &payload).await.and_then(Self::extract_single_result) {
            Ok(result) => Ok(result),
            Err(primary_err) => {
                if let Some(fallback_url) = self.config.fallback_urls.get(&chain_id) {
                    warn!(
                        chain_id,
                        %primary_err,
                        "eRPC request failed, falling back to direct RPC"
                    );
                    let val = self.post_json(fallback_url, &payload).await?;
                    Self::extract_single_result(val)
                } else {
                    Err(primary_err)
                }
            }
        }
    }

    fn extract_single_result(val: Value) -> Result<Value> {
        let resp: RpcResponse =
            serde_json::from_value(val).map_err(|_| anyhow!("Invalid JSON-RPC result"))?;
        if let Some(err) = resp.error {
            return Err(rpc_error(&err));
        }
        resp.result
            .ok_or_else(|| anyhow!("JSON-RPC response missing result"))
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

        let primary_url = self.erpc_url(chain_id);
        let raw = match self.post_json(&primary_url, &payload).await {
            Ok(val) if val.is_array() => val,
            Ok(_) | Err(_) => {
                if let Some(fallback_url) = self.config.fallback_urls.get(&chain_id) {
                    warn!(
                        chain_id,
                        "eRPC batch failed, falling back to direct RPC"
                    );
                    self.post_json(fallback_url, &payload).await?
                } else {
                    return Err(anyhow!("eRPC batch failed for chain {chain_id}"));
                }
            }
        };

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
        let primary = self.probe_chain(&self.erpc_url(chain_id), &payload, chain_id).await;
        if primary.is_ok() {
            return ChainHealth {
                chain_id,
                healthy: true,
                latency_ms: start.elapsed().as_millis(),
                via_erpc: true,
                error: None,
            };
        }
        let fallback_ok = if let Some(url) = self.config.fallback_urls.get(&chain_id) {
            self.probe_chain(url, &payload, chain_id).await.is_ok()
        } else {
            false
        };
        ChainHealth {
            chain_id,
            healthy: fallback_ok,
            latency_ms: start.elapsed().as_millis(),
            via_erpc: false,
            error: Some(if fallback_ok { "Using direct fallback" } else { "RPC unavailable or wrong chain" }.into()),
        }
    }

    async fn probe_chain(&self, url: &str, payload: &Value, chain_id: u64) -> Result<()> {
        let response = tokio::time::timeout(Duration::from_secs(2), self.post_json(url, payload))
            .await
            .map_err(|_| anyhow!("RPC health check timed out"))??;
        let id = Self::extract_single_result(response)?;
        if parse_chain_id(&id) != Some(chain_id) {
            return Err(anyhow!("RPC returned an unexpected chain ID"));
        }
        Ok(())
    }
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
}
