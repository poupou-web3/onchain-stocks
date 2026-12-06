use crate::handlers::ApiError;
use crate::state::AppState;
use crate::x402::{HEDERA_MAINNET_USDC_ID, HEDERA_TESTNET_USDC_ID, is_valid_hedera_entity_id};
use axum::Json;
use axum::extract::State;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use chrono::{DateTime, Utc};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::Row;
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct HederaLedgerConfig {
    pub network: String,
    pub mirror_node_url: String,
    pub agent_account_id: Option<String>,
    pub ledger_topic_id: Option<String>,
}

impl HederaLedgerConfig {
    pub fn from_env() -> Self {
        let network = match std::env::var("HEDERA_NETWORK")
            .unwrap_or_else(|_| "testnet".to_string())
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "mainnet" | "295" => "mainnet".to_string(),
            _ => "testnet".to_string(),
        };

        let default_mirror = if network == "mainnet" {
            "https://mainnet-public.mirrornode.hedera.com"
        } else {
            "https://testnet.mirrornode.hedera.com"
        };

        let mirror_node_url = std::env::var("HEDERA_MIRROR_NODE_URL")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| default_mirror.to_string());

        let agent_account_id = std::env::var("HEDERA_AGENT_ACCOUNT_ID")
            .ok()
            .and_then(|s| is_valid_hedera_entity_id(&s));

        let ledger_topic_id = std::env::var("HEDERA_LEDGER_TOPIC_ID")
            .ok()
            .and_then(|s| is_valid_hedera_entity_id(&s));

        Self {
            network,
            mirror_node_url,
            agent_account_id,
            ledger_topic_id,
        }
    }

    pub fn hashscan_base(&self) -> String {
        format!("https://hashscan.io/{}", self.network)
    }

    pub fn hashscan_account_url(&self, account_id: &str) -> String {
        format!("{}/account/{account_id}", self.hashscan_base())
    }

    pub fn hashscan_topic_url(&self, topic_id: &str) -> String {
        format!("{}/topic/{topic_id}", self.hashscan_base())
    }

    pub fn hashscan_tx_url(&self, tx_id: &str) -> String {
        format!("{}/transaction/{tx_id}", self.hashscan_base())
    }
}

#[derive(Clone)]
pub struct HederaLedgerClient {
    pub config: HederaLedgerConfig,
    http: Client,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HederaAccountSnapshot {
    pub account_id: String,
    pub evm_address: Option<String>,
    pub hbar_balance: f64,
    pub usdc_balance: Option<f64>,
    pub hashscan_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HcsLedgerMessage {
    pub sequence_number: i64,
    pub consensus_timestamp: String,
    pub kind: String,
    pub amount_usd: Option<f64>,
    pub rail: Option<String>,
    pub network: Option<String>,
    pub route: Option<String>,
    pub category: Option<String>,
    pub payer: Option<String>,
    pub is_counterparty: Option<bool>,
    pub tx_hash: Option<String>,
    pub explorer_url: Option<String>,
    pub hashscan_tx_url: Option<String>,
    pub memo: Option<String>,
    pub raw_json: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct LedgerPaymentRow {
    pub id: i64,
    pub route: String,
    pub rail: String,
    pub network: String,
    pub asset: String,
    pub amount_raw: String,
    pub amount_usd: f64,
    pub payer: Option<String>,
    pub tx_hash: Option<String>,
    pub explorer_url: Option<String>,
    pub is_counterparty: bool,
    pub hcs_sequence_number: Option<i64>,
    pub settled_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LedgerCostRow {
    pub id: i64,
    pub category: String,
    pub network: String,
    pub asset: String,
    pub amount_raw: String,
    pub amount_usd: f64,
    pub tx_hash: Option<String>,
    pub explorer_url: Option<String>,
    pub memo: String,
    pub hcs_sequence_number: Option<i64>,
    pub recorded_at: DateTime<Utc>,
}

impl HederaLedgerClient {
    pub fn new(config: HederaLedgerConfig) -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self { config, http }
    }

    pub async fn fetch_account_snapshot(&self) -> Option<HederaAccountSnapshot> {
        let account_id = self.config.agent_account_id.as_deref()?;
        let url = format!("{}/api/v1/accounts/{account_id}", self.config.mirror_node_url);
        let resp = self
            .http
            .get(&url)
            .header("accept", "application/json")
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let val = resp.json::<Value>().await.ok()?;
        let tinybars = val
            .pointer("/balance/balance")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let hbar_balance = tinybars as f64 / 100_000_000.0;
        let evm_address = val
            .get("evm_address")
            .and_then(Value::as_str)
            .map(str::to_string);

        let expected_usdc_id = if self.config.network == "mainnet" {
            HEDERA_MAINNET_USDC_ID
        } else {
            HEDERA_TESTNET_USDC_ID
        };
        let usdc_balance = val
            .pointer("/balance/tokens")
            .and_then(Value::as_array)
            .and_then(|tokens| {
                tokens.iter().find_map(|t| {
                    let tid = t.get("token_id").and_then(Value::as_str)?;
                    if tid == expected_usdc_id {
                        let raw = t.get("balance").and_then(Value::as_u64)?;
                        Some(raw as f64 / 1_000_000.0)
                    } else {
                        None
                    }
                })
            });

        Some(HederaAccountSnapshot {
            account_id: account_id.to_string(),
            evm_address,
            hbar_balance,
            usdc_balance,
            hashscan_url: self.config.hashscan_account_url(account_id),
        })
    }

    pub async fn fetch_hcs_messages(&self, limit: usize) -> Vec<HcsLedgerMessage> {
        let Some(topic_id) = self.config.ledger_topic_id.as_deref() else {
            return Vec::new();
        };
        let url = format!(
            "{}/api/v1/topics/{topic_id}/messages?order=desc&limit={}",
            self.config.mirror_node_url,
            limit.clamp(1, 100)
        );
        let Ok(resp) = self
            .http
            .get(&url)
            .header("accept", "application/json")
            .send()
            .await
        else {
            return Vec::new();
        };
        if !resp.status().is_success() {
            return Vec::new();
        }
        let Ok(body) = resp.json::<Value>().await else {
            return Vec::new();
        };
        Self::parse_mirror_messages(&body, &self.config)
    }

    pub fn parse_mirror_messages(body: &Value, cfg: &HederaLedgerConfig) -> Vec<HcsLedgerMessage> {
        let Some(items) = body.get("messages").and_then(Value::as_array) else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(items.len());
        for item in items {
            let seq = item
                .get("sequence_number")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let ts = item
                .get("consensus_timestamp")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let raw_b64 = item.get("message").and_then(Value::as_str).unwrap_or("");
            let decoded = BASE64_STANDARD
                .decode(raw_b64)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                .unwrap_or_else(|| json!({ "raw": raw_b64 }));

            let rail = decoded
                .get("rail")
                .and_then(Value::as_str)
                .map(str::to_string);
            let network = decoded
                .get("network")
                .and_then(Value::as_str)
                .map(str::to_string);
            let tx_hash = decoded
                .get("tx_hash")
                .or_else(|| decoded.get("txHash"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let is_evm_tx = network
                .as_deref()
                .is_some_and(|n| n.starts_with("eip155:"))
                || rail.as_deref().is_some_and(|r| r.eq_ignore_ascii_case("base"));
            let explorer_url = tx_hash.as_deref().and_then(|tx| {
                if let Some(net) = network.as_deref() {
                    Self::tx_explorer_url_for_config(cfg, net, tx)
                } else if rail.as_deref().is_some_and(|r| r.eq_ignore_ascii_case("base")) {
                    Some(format!("https://basescan.org/tx/{tx}"))
                } else {
                    Some(cfg.hashscan_tx_url(tx))
                }
            });
            let hashscan_tx_url = if is_evm_tx {
                None
            } else {
                tx_hash.as_deref().map(|tx| cfg.hashscan_tx_url(tx))
            };

            out.push(HcsLedgerMessage {
                sequence_number: seq,
                consensus_timestamp: ts,
                kind: decoded
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or("event")
                    .to_string(),
                amount_usd: decoded
                    .get("amount_usd")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite() && *v >= 0.0),
                rail,
                network,
                route: decoded
                    .get("route")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                category: decoded
                    .get("category")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                payer: decoded
                    .get("payer")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                is_counterparty: decoded.get("is_counterparty").and_then(Value::as_bool),
                tx_hash,
                explorer_url,
                hashscan_tx_url,
                memo: decoded
                    .get("memo")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                raw_json: decoded,
            });
        }
        out
    }

    pub fn tx_explorer_url_for_config(
        cfg: &HederaLedgerConfig,
        network: &str,
        tx_hash: &str,
    ) -> Option<String> {
        if network.starts_with("hedera") {
            Some(cfg.hashscan_tx_url(tx_hash))
        } else if network == "eip155:8453" {
            Some(format!("https://basescan.org/tx/{tx_hash}"))
        } else if network == "eip155:84532" {
            Some(format!("https://sepolia.basescan.org/tx/{tx_hash}"))
        } else {
            None
        }
    }

    pub fn tx_explorer_url(&self, network: &str, tx_hash: &str) -> Option<String> {
        Self::tx_explorer_url_for_config(&self.config, network, tx_hash)
    }
}

pub fn summarize_pnl(
    counterparty_revenue_usd: f64,
    internal_revenue_usd: f64,
    operating_costs_usd: f64,
    price_multiplier: f64,
) -> Value {
    let net_profit_usd = counterparty_revenue_usd - operating_costs_usd;
    let margin_pct = if counterparty_revenue_usd > 0.0 {
        Some((net_profit_usd / counterparty_revenue_usd) * 100.0)
    } else {
        None
    };
    let adaptive_status = if net_profit_usd < 0.0 {
        "conservation"
    } else if price_multiplier > 1.05 {
        "surge"
    } else {
        "healthy"
    };

    json!({
        "counterparty_revenue_usd": counterparty_revenue_usd,
        "internal_revenue_usd": internal_revenue_usd,
        "operating_costs_usd": operating_costs_usd,
        "net_profit_usd": net_profit_usd,
        "margin_pct": margin_pct,
        "adaptive_status": adaptive_status,
        "current_price_multiplier": price_multiplier,
    })
}

/// GET /api/v1/hedera/ledger
/// Returns the live Hedera Service-Agent Revenue & Cost Ledger combining PostgreSQL settled
/// receipts/costs with live Hedera Mirror Node account balances and HCS topic messages.
pub async fn get_hedera_ledger(
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let (account, hcs_messages, db_payments, db_costs, db_totals) = tokio::join!(
        state.hedera_ledger.fetch_account_snapshot(),
        state.hedera_ledger.fetch_hcs_messages(30),
        async {
            sqlx::query(
                r#"
                SELECT id, route, rail, network, asset, amount_raw, amount_usd,
                       payer, tx_hash, is_counterparty, hcs_sequence_number, settled_at
                FROM x402_payments
                ORDER BY settled_at DESC
                LIMIT 25
                "#,
            )
            .fetch_all(&state.pool)
            .await
            .unwrap_or_default()
        },
        async {
            sqlx::query(
                r#"
                SELECT id, category, network, asset, amount_raw, amount_usd,
                       tx_hash, memo, hcs_sequence_number, recorded_at
                FROM agent_operating_costs
                ORDER BY recorded_at DESC
                LIMIT 25
                "#,
            )
            .fetch_all(&state.pool)
            .await
            .unwrap_or_default()
        },
        async {
            let rev_row = sqlx::query(
                r#"
                SELECT
                    COALESCE(SUM(CASE WHEN is_counterparty THEN amount_usd ELSE 0 END), 0)::double precision AS counterparty_rev,
                    COALESCE(SUM(CASE WHEN NOT is_counterparty THEN amount_usd ELSE 0 END), 0)::double precision AS internal_rev,
                    COUNT(*) FILTER (WHERE is_counterparty) AS counterparty_calls
                FROM x402_payments
                "#,
            )
            .fetch_one(&state.pool)
            .await
            .ok();

            let cost_row = sqlx::query(
                r#"
                SELECT
                    COALESCE(SUM(amount_usd), 0)::double precision AS total_costs,
                    COUNT(*) AS cost_events
                FROM agent_operating_costs
                "#,
            )
            .fetch_one(&state.pool)
            .await
            .ok();

            (rev_row, cost_row)
        }
    );

    let (mut counterparty_rev, mut internal_rev, mut counterparty_calls) = db_totals
        .0
        .map(|r| {
            (
                r.get::<f64, _>("counterparty_rev"),
                r.get::<f64, _>("internal_rev"),
                r.get::<i64, _>("counterparty_calls"),
            )
        })
        .unwrap_or((0.0, 0.0, 0));

    let (mut total_costs, mut cost_events) = db_totals
        .1
        .map(|r| {
            (
                r.get::<f64, _>("total_costs"),
                r.get::<i64, _>("cost_events"),
            )
        })
        .unwrap_or((0.0, 0));

    // If DB has no rows yet, aggregate directly from live HCS messages so mirror-node-only deployments still reflect books.
    if counterparty_calls == 0 && cost_events == 0 && internal_rev == 0.0 && !hcs_messages.is_empty() {
        for m in &hcs_messages {
            let amt = m
                .amount_usd
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(0.0);
            if m.kind == "revenue" {
                if m.is_counterparty.unwrap_or(false) {
                    counterparty_rev += amt;
                    counterparty_calls += 1;
                } else {
                    internal_rev += amt;
                }
            } else if m.kind == "cost" {
                total_costs += amt;
                cost_events += 1;
            }
        }
    }

    let recent_payments: Vec<LedgerPaymentRow> = db_payments
        .into_iter()
        .map(|r| {
            let network: String = r.get("network");
            let tx_hash: Option<String> = r.get("tx_hash");
            let explorer_url = tx_hash
                .as_deref()
                .and_then(|tx| state.hedera_ledger.tx_explorer_url(&network, tx));
            LedgerPaymentRow {
                id: r.get("id"),
                route: r.get("route"),
                rail: r.get("rail"),
                network,
                asset: r.get("asset"),
                amount_raw: r.get("amount_raw"),
                amount_usd: r.get("amount_usd"),
                payer: r.get("payer"),
                tx_hash,
                explorer_url,
                is_counterparty: r.get("is_counterparty"),
                hcs_sequence_number: r.get("hcs_sequence_number"),
                settled_at: r.get("settled_at"),
            }
        })
        .collect();

    let recent_costs: Vec<LedgerCostRow> = db_costs
        .into_iter()
        .map(|r| {
            let network: String = r.get("network");
            let tx_hash: Option<String> = r.get("tx_hash");
            let explorer_url = tx_hash
                .as_deref()
                .and_then(|tx| state.hedera_ledger.tx_explorer_url(&network, tx));
            LedgerCostRow {
                id: r.get("id"),
                category: r.get("category"),
                network,
                asset: r.get("asset"),
                amount_raw: r.get("amount_raw"),
                amount_usd: r.get("amount_usd"),
                tx_hash,
                explorer_url,
                memo: r.get("memo"),
                hcs_sequence_number: r.get("hcs_sequence_number"),
                recorded_at: r.get("recorded_at"),
            }
        })
        .collect();

    let topic_info = state
        .hedera_ledger
        .config
        .ledger_topic_id
        .as_deref()
        .map(|tid| {
            json!({
                "topic_id": tid,
                "hashscan_url": state.hedera_ledger.config.hashscan_topic_url(tid),
                "message_count_loaded": hcs_messages.len(),
            })
        });

    Ok(Json(json!({
        "network": state.hedera_ledger.config.network,
        "mirror_node_url": state.hedera_ledger.config.mirror_node_url,
        "configured": state.hedera_ledger.config.agent_account_id.is_some()
            || state.hedera_ledger.config.ledger_topic_id.is_some(),
        "account": account,
        "hcs_topic": topic_info,
        "pnl": summarize_pnl(
            counterparty_rev,
            internal_rev,
            total_costs,
            state.x402.price_multiplier(),
        ),
        "counts": {
            "counterparty_calls": counterparty_calls,
            "cost_events": cost_events,
            "hcs_messages": hcs_messages.len(),
        },
        "recent_payments": recent_payments,
        "recent_costs": recent_costs,
        "hcs_messages": hcs_messages,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hcs_base64_messages_and_computes_counterparty_pnl() {
        let cfg = HederaLedgerConfig {
            network: "testnet".to_string(),
            mirror_node_url: "https://testnet.mirrornode.hedera.com".to_string(),
            agent_account_id: Some("0.0.12345".to_string()),
            ledger_topic_id: Some("0.0.67890".to_string()),
        };

        let rev_payload = BASE64_STANDARD.encode(
            json!({
                "kind": "revenue",
                "amount_usd": 0.015,
                "rail": "hedera",
                "route": "/api/v1/agent/portfolio/plan",
                "payer": "0.0.55555",
                "is_counterparty": true,
                "tx_hash": "0.0.55555-1735689600-000000000"
            })
            .to_string(),
        );
        let cost_payload = BASE64_STANDARD.encode(
            json!({
                "kind": "cost",
                "category": "hcs_fee",
                "amount_usd": 0.0001,
                "tx_hash": "0.0.12345-1735689605-000000000",
                "memo": "HCS ledger publish fee"
            })
            .to_string(),
        );

        let base_rev_payload = BASE64_STANDARD.encode(
            json!({
                "kind": "revenue",
                "amount_usd": 0.005,
                "rail": "base",
                "network": "eip155:8453",
                "route": "/api/v1/agent/alpha/dislocations",
                "payer": "0x9999999999999999999999999999999999999999",
                "is_counterparty": true,
                "tx_hash": "0xdeadbeef"
            })
            .to_string(),
        );

        let mirror_body = json!({
            "messages": [
                {
                    "sequence_number": 3,
                    "consensus_timestamp": "1735689610.000000000",
                    "message": base_rev_payload
                },
                {
                    "sequence_number": 2,
                    "consensus_timestamp": "1735689605.000000000",
                    "message": cost_payload
                },
                {
                    "sequence_number": 1,
                    "consensus_timestamp": "1735689600.000000000",
                    "message": rev_payload
                }
            ]
        });

        let parsed = HederaLedgerClient::parse_mirror_messages(&mirror_body, &cfg);
        assert_eq!(parsed.len(), 3);
        // Base EVM payment must point to BaseScan (NOT HashScan!)
        assert_eq!(
            parsed[0].explorer_url.as_deref(),
            Some("https://basescan.org/tx/0xdeadbeef")
        );
        assert_eq!(parsed[0].hashscan_tx_url, None);
        assert_eq!(parsed[1].kind, "cost");
        assert_eq!(parsed[2].kind, "revenue");
        assert_eq!(
            parsed[2].hashscan_tx_url.as_deref(),
            Some("https://hashscan.io/testnet/transaction/0.0.55555-1735689600-000000000")
        );
        assert_eq!(
            parsed[2].explorer_url.as_deref(),
            Some("https://hashscan.io/testnet/transaction/0.0.55555-1735689600-000000000")
        );

        let pnl = summarize_pnl(0.015, 0.050, 0.001, 1.0);
        // Self/internal revenue (0.050) must NEVER inflate counterparty net profit!
        assert!((pnl["net_profit_usd"].as_f64().unwrap() - 0.014).abs() < 1e-9);
        assert_eq!(pnl["adaptive_status"], "healthy");
    }
}
