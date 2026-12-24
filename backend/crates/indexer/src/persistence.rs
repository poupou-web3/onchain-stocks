use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Utc};
use domain::RawCatalogToken;
use sqlx::{PgPool, Row};
use std::collections::{HashMap, HashSet};

pub async fn start_sync_run(pool: &PgPool, adapter_name: &str) -> Result<i64> {
    let row = sqlx::query(
        "INSERT INTO sync_runs (adapter_name, status) VALUES ($1, 'running') RETURNING id",
    )
    .bind(adapter_name)
    .fetch_one(pool)
    .await?;
    Ok(row.get("id"))
}

pub async fn finish_sync_run(
    pool: &PgPool,
    run_id: i64,
    status: &str,
    items_processed: i32,
    duration_ms: i64,
    error_message: Option<&str>,
) -> Result<()> {
    sqlx::query(
        r#"
        UPDATE sync_runs
        SET status = $2,
            items_processed = $3,
            duration_ms = $4,
            error_message = $5,
            finished_at = NOW()
        WHERE id = $1
        "#,
    )
    .bind(run_id)
    .bind(status)
    .bind(items_processed)
    .bind(duration_ms)
    .bind(error_message)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn upsert_catalog_tokens(pool: &PgPool, tokens: &[RawCatalogToken]) -> Result<usize> {
    let issuer = &tokens.first().context("Catalog contained no deployments")?.issuer_id;
    let mut received = HashMap::<&str, HashSet<String>>::new();
    for token in tokens {
        ensure!(token.issuer_id == *issuer, "Catalog contains multiple issuers");
        ensure!(!token.underlying_ticker.trim().is_empty(), "Catalog contains an empty ticker");
        ensure!(!token.contract_address.trim().is_empty(), "Catalog contains an empty contract address");
        received.entry(&token.chain_id).or_default().insert(normalize_addr(&token.contract_address));
    }

    let mut tx = pool.begin().await?;
    // Serialize catalog identity resolution across issuers and CLI/API processes.
    sqlx::query("SELECT pg_advisory_xact_lock(6012025)")
        .execute(&mut *tx)
        .await?;
    let previous: Vec<(String, i64)> = sqlx::query_as(
        "SELECT chain_id, COUNT(*) FROM token_deployments
         WHERE issuer_id = $1 AND status = 'active' GROUP BY chain_id",
    )
    .bind(issuer)
    .fetch_all(&mut *tx)
    .await?;
    for (chain, count) in previous {
        let current = received.get(chain.as_str()).map_or(0, HashSet::len) as i64;
        ensure!(
            current > 0 && current * 4 >= count * 3,
            "Catalog for {issuer} on {chain} shrank from {count} active deployments to {current}; reconciliation skipped"
        );
    }

    let mut observed = HashSet::new();
    for tok in tokens {
        let ticker = tok.underlying_ticker.trim().to_uppercase();
        let isin = tok.underlying_isin.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "-").map(str::to_uppercase);
        let candidates: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT ticker, UPPER(isin) FROM underlyings
             WHERE ticker = $1 OR (isin IS NOT NULL AND UPPER(isin) = $2)
             ORDER BY (ticker = $1) DESC, id LIMIT 2",
        )
        .bind(&ticker)
        .bind(&isin)
        .fetch_all(&mut *tx)
        .await?;
        let canonical_ticker = match candidates.as_slice() {
            [] => &ticker,
            [(known_ticker, known_isin)] => {
                ensure!(
                    known_isin
                        .as_ref()
                        .zip(isin.as_ref())
                        .is_none_or(|(a, b)| isins_compatible(a, b)),
                    "Conflicting ISIN for ticker {ticker}"
                );
                known_ticker
            }
            _ => anyhow::bail!("Ambiguous security identity for ticker {ticker}"),
        };

        let clean_name = clean_underlying_name(&tok.underlying_name);
        let clean_desc = sanitize_underlying_description(tok.description.as_deref());

        let underlying_row = sqlx::query(
            r#"
            INSERT INTO underlyings (ticker, isin, name, instrument_type, description, logo_url)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (ticker) DO UPDATE SET
                isin = COALESCE(underlyings.isin, EXCLUDED.isin),
                name = CASE
                    WHEN underlyings.name ~* '\s+xStock$' AND NOT (EXCLUDED.name ~* '\s+xStock$') THEN EXCLUDED.name
                    WHEN LENGTH(EXCLUDED.name) > LENGTH(underlyings.name) THEN EXCLUDED.name
                    ELSE underlyings.name
                END,
                instrument_type = CASE
                    WHEN underlyings.instrument_type = 'Unclassified' THEN EXCLUDED.instrument_type
                    ELSE underlyings.instrument_type
                END,
                description = COALESCE(NULLIF(BTRIM(underlyings.description), ''), EXCLUDED.description),
                logo_url = CASE
                    WHEN underlyings.logo_url LIKE '/logos/%' THEN underlyings.logo_url
                    ELSE COALESCE(underlyings.logo_url, EXCLUDED.logo_url)
                END,
                updated_at = NOW()
            RETURNING id
            "#,
        )
        .bind(canonical_ticker)
        .bind(&isin)
        .bind(&clean_name)
        .bind(&tok.instrument_type)
        .bind(&clean_desc)
        .bind(&tok.logo_url)
        .fetch_one(&mut *tx)
        .await?;

        let underlying_id: i64 = underlying_row.get("id");
        let contract_norm = normalize_addr(&tok.contract_address);
        let wrapper_norm = tok.wrapper_address.as_ref().map(|w| normalize_addr(w));

        let deployment_id: i64 = sqlx::query_scalar(
            r#"
            INSERT INTO token_deployments (
                underlying_id, chain_id, issuer_id, contract_address, wrapper_address, is_wrapped,
                token_symbol, token_name, decimals, dividend_mode_override, dividend_chip_override,
                status, redeem_paused, is_trading_halted, trading_capabilities, first_mint_date,
                catalog_source_url,
                raw_total_supply, ui_multiplier, pending_multiplier,
                nav_price_usd, nav_updated_at,
                underlying_bid_usd, underlying_ask_usd, token_bid_usd, token_ask_usd,
                underlying_daily_volume_shares, primary_mint_burn_usd_24h, primary_mint_burn_tokens_24h,
                reference_price_updated_at,
                onchain_synced_at, catalog_seen_at
            )
            VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $8, $9, $10, $11,
                $12, $13, $14, $15, $16,
                $17,
                $18, COALESCE($19, 1.0), $20,
                $21, $22,
                $23, $24, $25, $26,
                $27, $28, $29,
                $30,
                CASE WHEN $3 = 'dinari' THEN NOW() ELSE NULL END, NOW()
            )
            ON CONFLICT (chain_id, contract_address) DO UPDATE SET
                wrapper_address = COALESCE(EXCLUDED.wrapper_address, token_deployments.wrapper_address),
                is_wrapped = EXCLUDED.is_wrapped,
                token_symbol = EXCLUDED.token_symbol,
                token_name = EXCLUDED.token_name,
                decimals = EXCLUDED.decimals,
                dividend_mode_override = EXCLUDED.dividend_mode_override,
                dividend_chip_override = EXCLUDED.dividend_chip_override,
                status = EXCLUDED.status,
                redeem_paused = COALESCE(EXCLUDED.redeem_paused, token_deployments.redeem_paused),
                is_trading_halted = COALESCE(EXCLUDED.is_trading_halted, token_deployments.is_trading_halted),
                trading_capabilities = COALESCE(EXCLUDED.trading_capabilities, token_deployments.trading_capabilities),
                first_mint_date = COALESCE(EXCLUDED.first_mint_date, token_deployments.first_mint_date),
                catalog_source_url = EXCLUDED.catalog_source_url,
                raw_total_supply = COALESCE(EXCLUDED.raw_total_supply, token_deployments.raw_total_supply),
                ui_multiplier = COALESCE($19, token_deployments.ui_multiplier),
                pending_multiplier = COALESCE(EXCLUDED.pending_multiplier, token_deployments.pending_multiplier),
                nav_price_usd = COALESCE(EXCLUDED.nav_price_usd, token_deployments.nav_price_usd),
                nav_updated_at = COALESCE(EXCLUDED.nav_updated_at, token_deployments.nav_updated_at),
                underlying_bid_usd = COALESCE(EXCLUDED.underlying_bid_usd, token_deployments.underlying_bid_usd),
                underlying_ask_usd = COALESCE(EXCLUDED.underlying_ask_usd, token_deployments.underlying_ask_usd),
                token_bid_usd = COALESCE(EXCLUDED.token_bid_usd, token_deployments.token_bid_usd),
                token_ask_usd = COALESCE(EXCLUDED.token_ask_usd, token_deployments.token_ask_usd),
                underlying_daily_volume_shares = COALESCE(EXCLUDED.underlying_daily_volume_shares, token_deployments.underlying_daily_volume_shares),
                primary_mint_burn_usd_24h = COALESCE(EXCLUDED.primary_mint_burn_usd_24h, token_deployments.primary_mint_burn_usd_24h),
                primary_mint_burn_tokens_24h = COALESCE(EXCLUDED.primary_mint_burn_tokens_24h, token_deployments.primary_mint_burn_tokens_24h),
                reference_price_updated_at = COALESCE(EXCLUDED.reference_price_updated_at, token_deployments.reference_price_updated_at),
                onchain_synced_at = CASE WHEN $3 = 'dinari' THEN NOW() ELSE token_deployments.onchain_synced_at END,
                catalog_seen_at = NOW(),
                catalog_missing_runs = 0,
                updated_at = NOW()
            WHERE token_deployments.underlying_id = EXCLUDED.underlying_id
              AND token_deployments.issuer_id = EXCLUDED.issuer_id
            RETURNING id
            "#,
        )
        .bind(underlying_id)
        .bind(&tok.chain_id)
        .bind(&tok.issuer_id)
        .bind(&contract_norm)
        .bind(&wrapper_norm)
        .bind(tok.is_wrapped)
        .bind(&tok.token_symbol)
        .bind(&tok.token_name)
        .bind(tok.decimals)
        .bind(&tok.dividend_mode_override)
        .bind(&tok.dividend_chip_override)
        .bind(&tok.status)
        .bind(tok.redeem_paused)
        .bind(tok.is_trading_halted)
        .bind(&tok.trading_capabilities)
        .bind(tok.first_mint_date)
        .bind(&tok.catalog_source_url)
        .bind(tok.raw_total_supply)
        .bind(tok.ui_multiplier)
        .bind(tok.pending_multiplier)
        .bind(tok.nav_price_usd)
        .bind(tok.nav_updated_at)
        .bind(tok.underlying_bid_usd)
        .bind(tok.underlying_ask_usd)
        .bind(tok.token_bid_usd)
        .bind(tok.token_ask_usd)
        .bind(tok.underlying_daily_volume_shares)
        .bind(tok.primary_mint_burn_usd_24h)
        .bind(tok.primary_mint_burn_tokens_24h)
        .bind(tok.reference_price_updated_at)
        .fetch_optional(&mut *tx)
        .await?
        .with_context(|| format!("Conflicting issuer or security for {ticker} contract on {}", tok.chain_id))?;

        observed.insert(deployment_id);
    }

    let ids: Vec<_> = observed.iter().copied().collect();
    sqlx::query(
        "UPDATE token_deployments
         SET catalog_missing_runs = catalog_missing_runs + 1,
             status = CASE WHEN catalog_missing_runs >= 1 THEN 'not_observed' ELSE status END,
             updated_at = NOW()
         WHERE issuer_id = $1 AND status = 'active' AND NOT (id = ANY($2))",
    )
    .bind(issuer)
    .bind(&ids)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(observed.len())
}

fn normalize_addr(address: &str) -> String {
    let trimmed = address.trim();
    if trimmed.starts_with("0x") || trimmed.starts_with("0X") {
        trimmed.to_lowercase()
    } else {
        trimmed.to_string()
    }
}

fn clean_underlying_name(raw: &str) -> String {
    let mut s = raw.trim();
    if let Some(rest) = s
        .strip_prefix("[DEPRECATED]")
        .or_else(|| s.strip_prefix("[deprecated]"))
    {
        s = rest.trim();
    }
    if s.len() > 7
        && s.is_char_boundary(s.len() - 7)
        && s[s.len() - 7..].eq_ignore_ascii_case(" xstock")
    {
        s = s[..s.len() - 7].trim();
    }
    s.to_string()
}

fn sanitize_underlying_description(raw: Option<&str>) -> Option<String> {
    let text = raw.map(str::trim).filter(|s| !s.is_empty())?;
    let lower = text.to_ascii_lowercase();
    const ISSUER_BLURB_PATTERNS: [&str; 5] = [
        "hedera spoke",
        "ondo tokenized",
        "xstock",
        "coinbase tokenized stock",
        "robinhood tokenized equity",
    ];
    if ISSUER_BLURB_PATTERNS.iter().any(|pat| lower.contains(pat)) {
        return None;
    }
    Some(text.to_string())
}

/// Canonicalizes known corporate-action predecessor/successor ISIN pairs (e.g. redomiciliations)
/// so issuers that lag an ISIN update still resolve to the same canonical underlying.
fn canonical_isin_alias(isin: &str) -> &str {
    match isin {
        // ExxonMobil NJ -> TX redomiciliation (US30231G1022 -> US30233Q1085)
        "US30231G1022" | "US30233Q1085" => "US30233Q1085",
        // Honeywell Aerospace (HONA) spin-off + 1-for-2 reverse split (June 29, 2026)
        "US4385161066" | "US4385162056" => "US4385162056",
        other => other,
    }
}

/// Checks whether two uppercased ISINs identify the same underlying equity:
/// - Exact match (after known corporate-action aliases)
/// - Identical 9-character NSIN/CUSIP core on 12-character ISINs with different listing/domicile
///   country prefixes (e.g. CA09228F1036 vs US09228F1030 for BB, KYG254571055 vs USG254571056 for CRDO).
fn isins_compatible(known: &str, incoming: &str) -> bool {
    let a = canonical_isin_alias(known);
    let b = canonical_isin_alias(incoming);
    if a == b {
        return true;
    }
    a.len() == 12
        && b.len() == 12
        && a.is_ascii()
        && b.is_ascii()
        && a[2..11] == b[2..11]
}

pub async fn update_onchain_state(
    pool: &PgPool,
    deployment_id: i64,
    raw_total_supply: Option<f64>,
    raw_total_supply_raw: Option<&str>,
    ui_multiplier: Option<f64>,
    ui_multiplier_raw: Option<&str>,
    pending_multiplier: Option<f64>,
    effective_at: Option<DateTime<Utc>>,
    replace_multiplier_schedule: bool,
) -> Result<()> {
    sqlx::query(
        r#"
        UPDATE token_deployments
        SET raw_total_supply = COALESCE($2, raw_total_supply),
            raw_total_supply_raw = COALESCE($3, raw_total_supply_raw),
            ui_multiplier = COALESCE($4, ui_multiplier),
            ui_multiplier_raw = COALESCE($5, ui_multiplier_raw),
            pending_multiplier = CASE WHEN $8 THEN $6 ELSE COALESCE($6, pending_multiplier) END,
            multiplier_effective_at = CASE WHEN $8 THEN $7 ELSE COALESCE($7, multiplier_effective_at) END,
            onchain_synced_at = NOW(),
            updated_at = NOW()
        WHERE id = $1
        "#,
    )
    .bind(deployment_id)
    .bind(raw_total_supply)
    .bind(raw_total_supply_raw)
    .bind(ui_multiplier)
    .bind(ui_multiplier_raw)
    .bind(pending_multiplier)
    .bind(effective_at)
    .bind(replace_multiplier_schedule)
    .execute(pool)
    .await?;
    Ok(())
}

/// How old an observation may be and still be recorded. Wider than the 15-minute sync cadence, so a
/// slow or skipped sync does not leave a hole in the history. Each observation is stored once and
/// under its own time, so a wide window cannot create duplicates.
const SNAPSHOT_MAX_AGE_MINUTES: i32 = 60;

pub async fn record_snapshots(pool: &PgPool) -> Result<usize> {
    let mut tx = pool.begin().await?;
    let dep_res = sqlx::query(
        r#"
        INSERT INTO market_snapshots (
            deployment_id, all_tvl_usd, stable_tvl_usd, all_volume_24h_usd, stable_volume_24h_usd,
            observed_pool_count, spot_price_usd, nav_price_usd, raw_total_supply, ui_multiplier,
            captured_at, dex_observed_at
        )
        SELECT
            id,
            all_tvl_usd,
            stable_tvl_usd,
            all_volume_24h_usd,
            stable_volume_24h_usd,
            observed_pool_count,
            COALESCE(largest_stable_price_usd, largest_pool_price_usd),
            nav_price_usd,
            raw_total_supply,
            ui_multiplier,
            dex_synced_at,
            dex_synced_at
        FROM token_deployments
        WHERE dex_synced_at >= NOW() - make_interval(mins => $1)
          AND (observed_pool_count > 0 OR COALESCE(raw_total_supply, 0) > 0)
        ON CONFLICT (deployment_id, dex_observed_at) DO NOTHING
        "#,
    )
    .bind(SNAPSHOT_MAX_AGE_MINUTES)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO chain_snapshots (
            chain_id, catalog_entries, tokens_with_pools, tokens_with_stable_pools,
            unique_pairs, stable_pairs, all_tvl_usd, stable_tvl_usd,
            all_volume_24h_usd, stable_volume_24h_usd, captured_at, dex_observed_at
        )
        SELECT
            c.id,
            COALESCE((SELECT COUNT(*)::int FROM token_deployments td WHERE td.chain_id = c.id), 0),
            COALESCE((SELECT COUNT(*)::int FROM token_deployments td WHERE td.chain_id = c.id AND td.observed_pool_count > 0), 0),
            COALESCE((SELECT COUNT(*)::int FROM token_deployments td WHERE td.chain_id = c.id AND td.stable_pool_count > 0), 0),
            COALESCE((SELECT COUNT(*)::int FROM dex_pools dp WHERE dp.chain_id = c.id), 0),
            COALESCE((SELECT COUNT(*)::int FROM dex_pools dp WHERE dp.chain_id = c.id AND dp.is_canonical_stable_pair), 0),
            COALESCE((SELECT SUM(dp.tvl_usd) FROM dex_pools dp WHERE dp.chain_id = c.id), 0),
            COALESCE((SELECT SUM(dp.tvl_usd) FROM dex_pools dp WHERE dp.chain_id = c.id AND dp.is_canonical_stable_pair), 0),
            COALESCE((SELECT SUM(dp.volume_24h_usd) FROM dex_pools dp WHERE dp.chain_id = c.id), 0),
            COALESCE((SELECT SUM(dp.volume_24h_usd) FROM dex_pools dp WHERE dp.chain_id = c.id AND dp.is_canonical_stable_pair), 0),
            observed.at,
            observed.at
        FROM chains c
        CROSS JOIN LATERAL (
            SELECT MAX(td.dex_synced_at) AS at FROM token_deployments td WHERE td.chain_id = c.id
        ) observed
        WHERE c.is_active = true
          AND observed.at >= NOW() - make_interval(mins => $1)
        ON CONFLICT (chain_id, dex_observed_at) DO NOTHING
        "#,
    )
    .bind(SNAPSHOT_MAX_AGE_MINUTES)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(dep_res.rows_affected() as usize)
}

pub async fn prune_snapshots(pool: &PgPool, keep_days: i32, apply: bool) -> Result<(u64, u64)> {
    ensure!(keep_days > 0, "Retention must be at least one day");
    let cutoff = Utc::now() - chrono::TimeDelta::days(i64::from(keep_days));
    let mut tx = pool.begin().await?;
    let (market, chain) = if apply {
        let market = sqlx::query("DELETE FROM market_snapshots WHERE captured_at < $1")
            .bind(cutoff)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        let chain = sqlx::query("DELETE FROM chain_snapshots WHERE captured_at < $1")
            .bind(cutoff)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        (market, chain)
    } else {
        let market: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM market_snapshots WHERE captured_at < $1")
            .bind(cutoff)
            .fetch_one(&mut *tx)
            .await?;
        let chain: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM chain_snapshots WHERE captured_at < $1")
            .bind(cutoff)
            .fetch_one(&mut *tx)
            .await?;
        (market as u64, chain as u64)
    };
    tx.commit().await?;
    Ok((market, chain))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_dual_domicile_nsin_core_and_redomiciliation_isins() {
        // Same 9-char CUSIP core with different country prefixes (BlackBerry, Credo)
        assert!(isins_compatible("CA09228F1036", "US09228F1030"));
        assert!(isins_compatible("KYG254571055", "USG254571056"));
        // ExxonMobil corporate redomiciliation
        assert!(isins_compatible("US30231G1022", "US30233Q1085"));
        // Honeywell Aerospace spin-off + 1-for-2 reverse split (June 29, 2026)
        assert!(isins_compatible("US4385161066", "US4385162056"));
        assert!(isins_compatible("US4385162056", "US4385161066"));
        // Distinct securities must still conflict
        assert!(!isins_compatible("US0000000000", "US9999999999"));
        assert!(!isins_compatible("US01609W1027", "US0970231058"));
    }

    #[test]
    fn cleans_xstock_names_and_rejects_issuer_specific_descriptions() {
        assert_eq!(clean_underlying_name("Tesla xStock"), "Tesla");
        assert_eq!(clean_underlying_name("[DEPRECATED] Apple xStock"), "Apple");
        assert_eq!(clean_underlying_name("NVIDIA Corporation"), "NVIDIA Corporation");

        assert_eq!(
            sanitize_underlying_description(Some("TSLA - Robinhood tokenized equity, Hedera spoke")),
            None
        );
        assert_eq!(
            sanitize_underlying_description(Some("TSLAon is the Ondo Tokenized version of Tesla.")),
            None
        );
        assert_eq!(
            sanitize_underlying_description(Some("About Tesla, Inc. (Coinbase Tokenized Stock)")),
            None
        );
        assert_eq!(
            sanitize_underlying_description(Some("Electric vehicle and clean energy company.")),
            Some("Electric vehicle and clean energy company.".to_string())
        );
    }
}
