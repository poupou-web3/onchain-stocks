use anyhow::{Context, Result};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use domain::{CatalogAdapter, RawCatalogToken};
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashSet;
use tracing::info;

const COINBASE_API_URL: &str = "https://api.coinbase.com/v1/tokenized-stocks";
const MAX_COINBASE_PAGES: usize = 40;

#[derive(Debug, Deserialize)]
struct CoinbaseResponse {
    #[serde(default)]
    tokens: Vec<CoinbaseToken>,
    next_page_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CoinbaseToken {
    contract_address: String,
    symbol: String,
    name: String,
    #[serde(default = "default_decimals")]
    decimals: i16,
    icon_url: Option<String>,
    total_supply: Option<f64>,
    isin: Option<String>,
    multiplier: Option<f64>,
    nav_price: Option<f64>,
    nav_price_updated_at: Option<DateTime<Utc>>,
    redeem_paused: Option<bool>,
    first_mint_date: Option<DateTime<Utc>>,
    underlying_instrument_type: Option<String>,
}

fn default_decimals() -> i16 {
    8
}

pub struct CoinbaseBaseAdapter {
    http: Client,
}

impl CoinbaseBaseAdapter {
    pub fn new(http: Client) -> Self {
        Self { http }
    }

    fn normalize_ticker(symbol: &str) -> String {
        let trimmed = symbol.trim();
        let base = if trimmed.ends_with('c') && trimmed.len() > 1 {
            &trimmed[..trimmed.len() - 1]
        } else {
            trimmed
        };
        base.to_uppercase()
    }

    fn classify_instrument(name: &str, underlying_type: Option<&str>) -> &'static str {
        if let Some(kind) = underlying_type.map(str::trim).filter(|s| !s.is_empty()) {
            if kind.eq_ignore_ascii_case("etf") {
                return "ETF";
            }
            if kind.eq_ignore_ascii_case("common_stock") || kind.eq_ignore_ascii_case("adr") {
                return "Stock";
            }
        }
        let upper = name.to_uppercase();
        if upper.contains("ETF") || upper.contains("TRUST") || upper.contains("FUND") {
            "ETF"
        } else {
            "Stock"
        }
    }

    async fn fetch_catalog_from(&self, base_url: &str) -> Result<Vec<RawCatalogToken>> {
        let mut out = Vec::new();
        let mut seen_addrs = HashSet::new();
        let mut seen_cursors = HashSet::new();
        let mut page_token: Option<String> = None;

        for page_idx in 0..MAX_COINBASE_PAGES {
            let mut req = self.http.get(base_url);
            if let Some(ref token) = page_token {
                req = req.query(&[("page_token", token)]);
            }

            let resp: CoinbaseResponse = req
                .send()
                .await
                .with_context(|| {
                    format!(
                        "Failed to fetch Coinbase tokenized stocks API page {}",
                        page_idx + 1
                    )
                })?
                .error_for_status()?
                .json()
                .await
                .with_context(|| {
                    format!(
                        "Failed to parse Coinbase tokenized stocks JSON page {}",
                        page_idx + 1
                    )
                })?;

            let next_token = resp
                .next_page_token
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            anyhow::ensure!(
                !resp.tokens.is_empty() || next_token.is_none(),
                "Coinbase returned an empty nonfinal page"
            );

            for t in resp.tokens {
                let contract_address = t.contract_address.trim().to_lowercase();
                if contract_address.is_empty() || !seen_addrs.insert(contract_address.clone()) {
                    continue;
                }
                let ticker = Self::normalize_ticker(&t.symbol);
                let instrument_type =
                    Self::classify_instrument(&t.name, t.underlying_instrument_type.as_deref());
                out.push(RawCatalogToken {
                    chain_id: "base".to_string(),
                    issuer_id: "coinbase".to_string(),
                    underlying_ticker: ticker,
                    underlying_name: t.name.clone(),
                    underlying_isin: t.isin.filter(|s| !s.is_empty()),
                    instrument_type: instrument_type.to_string(),
                    // Coinbase API descriptions are Coinbase-specific ("About <X> (Coinbase Tokenized Stock)...").
                    description: None,
                    logo_url: t.icon_url.filter(|s| !s.is_empty()),
                    contract_address,
                    wrapper_address: None,
                    is_wrapped: false,
                    token_symbol: t.symbol,
                    token_name: t.name,
                    decimals: t.decimals,
                    dividend_mode_override: None,
                    dividend_chip_override: None,
                    status: "active".to_string(),
                    redeem_paused: t.redeem_paused,
                    is_trading_halted: Some(false),
                    trading_capabilities: None,
                    first_mint_date: t.first_mint_date,
                    catalog_source_url: COINBASE_API_URL.to_string(),
                    raw_total_supply: t.total_supply,
                    ui_multiplier: t.multiplier.filter(|m| *m > 0.0),
                    pending_multiplier: None,
                    nav_price_usd: t.nav_price,
                    nav_updated_at: t.nav_price_updated_at,
                    underlying_bid_usd: None,
                    underlying_ask_usd: None,
                    token_bid_usd: None,
                    token_ask_usd: None,
                    underlying_daily_volume_shares: None,
                    primary_mint_burn_usd_24h: None,
                    primary_mint_burn_tokens_24h: None,
                    reference_price_updated_at: t.nav_price_updated_at,
                });
            }

            match next_token {
                Some(token) => {
                    anyhow::ensure!(
                        seen_cursors.insert(token.clone()),
                        "Coinbase pagination returned a repeated next_page_token"
                    );
                    page_token = Some(token);
                }
                None => {
                    info!(
                        pages = page_idx + 1,
                        rows = out.len(),
                        "Fetched Coinbase Base tokenized stocks catalog"
                    );
                    return Ok(out);
                }
            }
        }

        anyhow::bail!("Coinbase pagination exceeded the supported page limit")
    }
}

#[async_trait]
impl CatalogAdapter for CoinbaseBaseAdapter {
    fn name(&self) -> &'static str {
        "coinbase_base_catalog"
    }

    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>> {
        self.fetch_catalog_from(COINBASE_API_URL).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_mock_server<F>(handler: F) -> (String, tokio::task::JoinHandle<()>)
    where
        F: Fn(&str) -> String + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handler = Arc::new(handler);
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let handler = Arc::clone(&handler);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    let path = first_line.split_whitespace().nth(1).unwrap_or("/");
                    let body = handler(path);
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        (format!("http://{addr}/v1/tokenized-stocks"), task)
    }

    #[test]
    fn classifies_coinbase_instrument_types() {
        assert_eq!(
            CoinbaseBaseAdapter::classify_instrument("iShares Gold Trust", Some("etf")),
            "ETF"
        );
        assert_eq!(
            CoinbaseBaseAdapter::classify_instrument("iShares Silver Trust", Some("ETF")),
            "ETF"
        );
        assert_eq!(
            CoinbaseBaseAdapter::classify_instrument("NVIDIA Corporation", Some("common_stock")),
            "Stock"
        );
        assert_eq!(
            CoinbaseBaseAdapter::classify_instrument("Arm Holdings plc", Some("adr")),
            "Stock"
        );
        assert_eq!(
            CoinbaseBaseAdapter::classify_instrument("Fallback Equity Fund", None),
            "ETF"
        );
        assert_eq!(
            CoinbaseBaseAdapter::classify_instrument("Plain Company Inc.", None),
            "Stock"
        );
    }

    #[tokio::test]
    async fn paginates_deduplicates_and_encodes_page_token() {
        let (url, server) = spawn_mock_server(|path| {
            if path.contains("page_token=cur%2B1%2F2%3D") {
                serde_json::json!({
                    "tokens": [
                        {
                            "contract_address": "0xB200000000000000000000000000000000000001",
                            "symbol": "AMZNc",
                            "name": "Amazon.com Inc.",
                            "underlying_instrument_type": "common_stock"
                        },
                        {
                            "contract_address": "0xb200000000000000000000000000000000000002",
                            "symbol": "IAUc",
                            "name": "iShares Gold Trust",
                            "underlying_instrument_type": "etf"
                        }
                    ],
                    "next_page_token": null
                })
                .to_string()
            } else if path == "/v1/tokenized-stocks" {
                serde_json::json!({
                    "tokens": [
                        {
                            "contract_address": "0xb200000000000000000000000000000000000001",
                            "symbol": "AMZNc",
                            "name": "Amazon.com Inc.",
                            "underlying_instrument_type": "common_stock"
                        }
                    ],
                    "next_page_token": "cur+1/2="
                })
                .to_string()
            } else {
                panic!("unexpected path: {path}");
            }
        })
        .await;

        let adapter = CoinbaseBaseAdapter::new(Client::new());
        let tokens = adapter.fetch_catalog_from(&url).await.unwrap();
        server.abort();

        assert_eq!(tokens.len(), 2);
        assert_eq!(tokens[0].underlying_ticker, "AMZN");
        assert_eq!(tokens[0].instrument_type, "Stock");
        assert_eq!(tokens[1].underlying_ticker, "IAU");
        assert_eq!(tokens[1].instrument_type, "ETF");
        assert_eq!(tokens[1].catalog_source_url, COINBASE_API_URL);
    }

    #[tokio::test]
    async fn rejects_repeated_page_token_cycle() {
        let (url, server) = spawn_mock_server(|_path| {
            serde_json::json!({
                "tokens": [
                    {
                        "contract_address": "0xb200000000000000000000000000000000000001",
                        "symbol": "AMZNc",
                        "name": "Amazon.com Inc."
                    }
                ],
                "next_page_token": "loop"
            })
            .to_string()
        })
        .await;

        let adapter = CoinbaseBaseAdapter::new(Client::new());
        let err = adapter.fetch_catalog_from(&url).await.unwrap_err();
        server.abort();

        assert!(
            err.to_string().contains("repeated next_page_token"),
            "unexpected error: {err}"
        );
    }

    #[tokio::test]
    async fn rejects_empty_nonfinal_page() {
        let (url, server) = spawn_mock_server(|_path| {
            serde_json::json!({
                "tokens": [],
                "next_page_token": "more"
            })
            .to_string()
        })
        .await;

        let adapter = CoinbaseBaseAdapter::new(Client::new());
        let err = adapter.fetch_catalog_from(&url).await.unwrap_err();
        server.abort();

        assert!(
            err.to_string().contains("empty nonfinal page"),
            "unexpected error: {err}"
        );
    }

    #[tokio::test]
    async fn rejects_pagination_overflow() {
        let (url, server) = spawn_mock_server(|path| {
            let page = path
                .split("page_token=")
                .nth(1)
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            serde_json::json!({
                "tokens": [
                    {
                        "contract_address": format!("0x{page:040x}"),
                        "symbol": format!("T{page}c"),
                        "name": format!("Token {page}")
                    }
                ],
                "next_page_token": (page + 1).to_string()
            })
            .to_string()
        })
        .await;

        let adapter = CoinbaseBaseAdapter::new(Client::new());
        let err = adapter.fetch_catalog_from(&url).await.unwrap_err();
        server.abort();

        assert!(
            err.to_string().contains("exceeded the supported page limit"),
            "unexpected error: {err}"
        );
    }

    #[tokio::test]
    #[ignore = "hits live Coinbase API"]
    async fn live_coinbase_catalog_fetches_all_pages_and_etfs() {
        let adapter = CoinbaseBaseAdapter::new(Client::new());
        let tokens = adapter.fetch_catalog().await.unwrap();
        assert!(tokens.len() > 500, "expected >500 tokens, got {}", tokens.len());
        assert!(tokens.iter().any(|t| t.token_symbol == "AMZNc"));
        for sym in ["IAUc", "SLVc", "IBITc", "IVVc", "SOXXc", "TLTc"] {
            let tok = tokens
                .iter()
                .find(|t| t.token_symbol == sym)
                .unwrap_or_else(|| panic!("missing {sym}"));
            assert_eq!(tok.instrument_type, "ETF", "{sym} misclassified as {}", tok.instrument_type);
        }
    }
}
