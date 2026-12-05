use anyhow::Result;
use reqwest::Client;
use sqlx::{PgPool, Row};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tracing::{info, warn};

const PNG_MAGIC: [u8; 4] = [0x89, 0x50, 0x4E, 0x47];
const JPEG_MAGIC: [u8; 3] = [0xFF, 0xD8, 0xFF];
const WEBP_RIFF: [u8; 4] = *b"RIFF";

fn is_valid_image(bytes: &[u8]) -> bool {
    if bytes.len() < 400 {
        return false;
    }
    bytes.starts_with(&PNG_MAGIC)
        || bytes.starts_with(&JPEG_MAGIC)
        || (bytes.len() > 12 && bytes.starts_with(&WEBP_RIFF) && &bytes[8..12] == b"WEBP")
}

fn sanitize_ticker_filename(ticker: &str) -> String {
    ticker
        .trim()
        .to_uppercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub fn default_logos_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("LOGOS_DIR") {
        return PathBuf::from(dir);
    }
    let candidates = [
        PathBuf::from("../frontend/public/logos"),
        PathBuf::from("frontend/public/logos"),
    ];
    for c in &candidates {
        if let Some(parent) = c.parent() {
            if parent.exists() {
                return c.clone();
            }
        }
    }
    PathBuf::from("../frontend/public/logos")
}

async fn try_download_image(http: &Client, url: &str) -> Option<Vec<u8>> {
    let resp = http.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    if is_valid_image(&bytes) {
        Some(bytes.to_vec())
    } else {
        None
    }
}

/// Downloads and caches missing equity logos locally into `frontend/public/logos/{TICKER}.png`
/// and updates `underlyings.logo_url` to `/logos/{TICKER}.png`.
/// Already-cached tickers on disk are skipped completely (zero external requests).
pub async fn sync_local_logos(pool: &PgPool, http: &Client, logos_dir: &Path) -> Result<usize> {
    tokio::fs::create_dir_all(logos_dir).await?;

    let rows = sqlx::query(
        r#"
        SELECT u.id, u.ticker, u.logo_url
        FROM underlyings u
        WHERE u.logo_url LIKE '/logos/%'
           OR EXISTS (
             SELECT 1 FROM token_deployments td
             WHERE td.underlying_id = u.id
               AND (td.observed_pool_count > 0 OR td.chain_id IN ('base', 'robinhood'))
           )
        ORDER BY u.ticker ASC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut already_cached = 0usize;
    let mut downloaded = 0usize;
    let mut missing = 0usize;

    for row in rows {
        let id: i64 = row.get("id");
        let ticker: String = row.get("ticker");
        let existing_url: Option<String> = row.get("logo_url");

        let safe_name = sanitize_ticker_filename(&ticker);
        if safe_name.is_empty() {
            continue;
        }
        let file_name = format!("{safe_name}.png");
        let local_path = logos_dir.join(&file_name);
        let public_url = format!("/logos/{file_name}");

        // 1. If already saved locally on disk, never re-fetch! Just make sure DB points to /logos/...
        if local_path.exists() {
            already_cached += 1;
            if existing_url.as_deref() != Some(public_url.as_str()) {
                sqlx::query("UPDATE underlyings SET logo_url = $2, updated_at = NOW() WHERE id = $1")
                    .bind(id)
                    .bind(&public_url)
                    .execute(pool)
                    .await?;
            }
            continue;
        }

        // 2. Build priority candidate URLs (Coinbase equity icon first, then FMP static PNG)
        let mut candidates: Vec<String> = Vec::new();
        if let Some(ref url) = existing_url {
            if url.starts_with("https://metadata.coinbase.com/equity_icons/") {
                candidates.push(url.clone());
            }
        }
        // FMP uses dots/dashes cleanly for standard symbols; try ticker directly and dot->dash variant
        let clean_ticker = ticker.trim().to_uppercase();
        candidates.push(format!(
            "https://images.financialmodelingprep.com/symbol/{clean_ticker}.png"
        ));
        if clean_ticker.contains('.') {
            candidates.push(format!(
                "https://images.financialmodelingprep.com/symbol/{}.png",
                clean_ticker.replace('.', "-")
            ));
        }

        let mut saved_bytes: Option<Vec<u8>> = None;
        for url in &candidates {
            if let Some(bytes) = try_download_image(http, url).await {
                saved_bytes = Some(bytes);
                break;
            }
        }

        if let Some(bytes) = saved_bytes {
            if let Err(err) = tokio::fs::write(&local_path, &bytes).await {
                warn!(ticker, %err, "Failed writing local logo file");
            } else {
                sqlx::query("UPDATE underlyings SET logo_url = $2, updated_at = NOW() WHERE id = $1")
                    .bind(id)
                    .bind(&public_url)
                    .execute(pool)
                    .await?;
                downloaded += 1;
            }
        } else {
            missing += 1;
        }

        // Polite pacing only when we actually hit the network
        tokio::time::sleep(Duration::from_millis(60)).await;
    }

    info!(
        already_cached,
        downloaded,
        missing,
        dir = %logos_dir.display(),
        "Local stock logos sync complete"
    );

    Ok(already_cached + downloaded)
}
