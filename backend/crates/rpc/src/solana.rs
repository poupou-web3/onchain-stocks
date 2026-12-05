use crate::client::ChainHealth;
use anyhow::{Result, anyhow, ensure};
use reqwest::Client;
use serde_json::{Value, json};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tracing::warn;

#[derive(Clone)]
pub struct SolanaRpcClient {
    http: Client,
    primary_url: String,
    fallback_url: String,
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

impl SolanaRpcClient {
    pub fn from_env() -> Result<Self> {
        let primary_url = std::env::var("SOLANA_RPC_URL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "https://solana-rpc.publicnode.com".to_string());
        let fallback_url = std::env::var("SOLANA_FALLBACK_RPC_URL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "https://api.mainnet-beta.solana.com".to_string());

        let http = Client::builder()
            .timeout(Duration::from_secs(20))
            .pool_max_idle_per_host(4)
            .build()?;

        Ok(Self {
            http,
            primary_url,
            fallback_url,
        })
    }

    async fn post_rpc(&self, url: &str, payload: &Value) -> Result<Value> {
        let resp = self
            .http
            .post(url)
            .json(payload)
            .send()
            .await
            .map_err(|err| {
                if err.is_timeout() {
                    anyhow!("Solana RPC request timed out")
                } else {
                    anyhow!("Solana RPC request failed")
                }
            })?;
        let status = resp.status();
        ensure!(status.is_success(), "Solana RPC returned HTTP {status}");
        let val: Value = resp
            .json()
            .await
            .map_err(|_| anyhow!("Could not read Solana RPC JSON response"))?;
        if let Some(err) = val.get("error") {
            if let Some(code) = err.get("code").and_then(Value::as_i64) {
                return Err(anyhow!("Solana RPC error code {code}"));
            }
            return Err(anyhow!("Solana RPC returned an error"));
        }
        val.get("result")
            .cloned()
            .ok_or_else(|| anyhow!("Solana RPC missing result"))
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let payload = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params
        });
        match self.post_rpc(&self.primary_url, &payload).await {
            Ok(v) => Ok(v),
            Err(primary_err) => {
                warn!(%primary_err, "Primary Solana RPC failed, using fallback");
                self.post_rpc(&self.fallback_url, &payload).await
            }
        }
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
}
