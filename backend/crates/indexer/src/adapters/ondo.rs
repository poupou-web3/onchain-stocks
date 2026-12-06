use anyhow::{Context, Result};
use async_trait::async_trait;
use domain::{CatalogAdapter, RawCatalogToken};
use reqwest::Client;
use std::collections::HashMap;
use tracing::info;

const ONDO_CSV_URL: &str = "https://www.dropbox.com/scl/fi/qjfxyg748mx0dwi6up86d/EXTERNAL-Ondo-GM-Tokens-Ondo-GM-Tokens.csv?rlkey=n3no1w78wrah3umsl0nr9s77i&dl=1";
const ONDO_DOCS_URL: &str = "https://docs.ondo.finance/addresses";

pub struct OndoGlobalMarketsAdapter {
    http: Client,
}

impl OndoGlobalMarketsAdapter {
    pub fn new(http: Client) -> Self {
        Self { http }
    }
}

/// RFC-4180 CSV parser supporting quoted commas and escaped double quotes.
fn parse_csv(input: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut current_row = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = input.chars().peekable();

    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
        } else {
            match c {
                '"' => in_quotes = true,
                ',' => {
                    current_row.push(field.trim().to_string());
                    field.clear();
                }
                '\r' => {}
                '\n' => {
                    current_row.push(field.trim().to_string());
                    field.clear();
                    if current_row.iter().any(|s| !s.is_empty()) {
                        rows.push(current_row);
                    }
                    current_row = Vec::new();
                }
                _ => field.push(c),
            }
        }
    }

    if !field.is_empty() || !current_row.is_empty() {
        current_row.push(field.trim().to_string());
        if current_row.iter().any(|s| !s.is_empty()) {
            rows.push(current_row);
        }
    }

    rows
}

#[async_trait]
impl CatalogAdapter for OndoGlobalMarketsAdapter {
    fn name(&self) -> &'static str {
        "ondo_multichain_catalog"
    }

    async fn fetch_catalog(&self) -> Result<Vec<RawCatalogToken>> {
        let text = self
            .http
            .get(ONDO_CSV_URL)
            .send()
            .await
            .context("Failed to fetch Ondo Global Markets official CSV")?
            .error_for_status()?
            .text()
            .await?;

        let rows = parse_csv(&text);
        anyhow::ensure!(rows.len() >= 2, "Ondo catalog is empty");

        let headers: HashMap<String, usize> = rows[0]
            .iter()
            .enumerate()
            .map(|(i, h)| (h.trim_start_matches('\u{feff}').trim().to_string(), i))
            .collect();

        let col = |row: &[String], key: &str| -> String {
            headers
                .get(key)
                .and_then(|&idx| row.get(idx))
                .cloned()
                .unwrap_or_default()
        };

        let chain_cols: [(&str, &str, i16); 5] = [
            ("Ethereum Deployed Address", "ethereum", 18),
            ("BSC Deployed Address", "bsc", 18),
            ("Solana Deployed Address", "solana", 9),
            ("Robinhood Chain Deployed Address", "robinhood", 18),
            ("HyperEVM Deployed Address", "hyperevm", 18),
        ];
        anyhow::ensure!(
            ["Type", "Stock Ticker", "Symbol"].iter().all(|header| headers.contains_key(*header))
                && chain_cols.iter().any(|(header, _, _)| headers.contains_key(*header)),
            "Ondo catalog is missing required columns"
        );

        let mut out = Vec::new();
        for row in &rows[1..] {
            let kind = col(row, "Type");
            if kind != "Stock" && kind != "ETF" {
                continue;
            }
            let symbol = col(row, "Symbol");
            let ticker = col(row, "Stock Ticker").to_uppercase();
            if ticker.is_empty() || ticker == "-" {
                continue;
            }
            let stock_name = {
                let n = col(row, "Stock Name");
                if n.is_empty() || n == "-" {
                    col(row, "Name")
                } else {
                    n
                }
            };
            // Ondo's external CSV has several misaligned ISIN cells (e.g., BABA/BA/FIG/F);
            // match underlyings by canonical Stock Ticker rather than trusting the CSV ISIN column.
            let isin: Option<String> = None;
            // Ondo's CSV Description column is an issuer-specific token blurb ("<SYM> is the Ondo Tokenized version..."),
            // not an issuer-agnostic company description.
            let description: Option<String> = None;

            for (col_name, chain_id, decimals) in chain_cols {
                let raw_addr = col(row, col_name);
                if raw_addr.is_empty() || raw_addr == "-" {
                    continue;
                }
                let contract_address = if chain_id == "solana" {
                    raw_addr
                } else {
                    raw_addr.to_lowercase()
                };

                out.push(RawCatalogToken {
                    chain_id: chain_id.to_string(),
                    issuer_id: "ondo".to_string(),
                    underlying_ticker: ticker.clone(),
                    underlying_name: stock_name.clone(),
                    underlying_isin: isin.clone(),
                    instrument_type: kind.clone(),
                    description: description.clone(),
                    logo_url: None,
                    contract_address,
                    wrapper_address: None,
                    is_wrapped: false,
                    token_symbol: symbol.clone(),
                    token_name: stock_name.clone(),
                    decimals,
                    dividend_mode_override: None,
                    dividend_chip_override: None,
                    status: "active".to_string(),
                    redeem_paused: None,
                    is_trading_halted: Some(false),
                    trading_capabilities: None,
                    first_mint_date: None,
                    catalog_source_url: ONDO_DOCS_URL.to_string(),
                    raw_total_supply: None,
                    ui_multiplier: None,
                    pending_multiplier: None,
                    nav_price_usd: None,
                    nav_updated_at: None,
                    underlying_bid_usd: None,
                    underlying_ask_usd: None,
                    token_bid_usd: None,
                    token_ask_usd: None,
                    underlying_daily_volume_shares: None,
                    primary_mint_burn_usd_24h: None,
                    primary_mint_burn_tokens_24h: None,
                    reference_price_updated_at: None,
                });
            }
        }

        info!(rows = out.len(), "Fetched Ondo Global Markets multi-chain catalog");
        Ok(out)
    }
}
