use anyhow::Result;
use chrono::{DateTime, Utc};
use domain::{
    ChainRecord, ChainStockMetrics, ChainSummary, DexPoolView, DividendChipInfo, IssuerRecord,
    MarketSnapshotPoint, ProviderChainVenue, SourceLink, StockListItem, SyncRunRecord,
    TokenDeploymentView, UnderlyingRecord,
};
use sqlx::{PgPool, Row};
use std::collections::{BTreeSet, HashMap, HashSet};

pub async fn list_chains(pool: &PgPool, include_inactive: bool) -> Result<Vec<ChainSummary>> {
    let rows = sqlx::query(
        r#"
        SELECT
            c.id, c.evm_chain_id, c.name, c.short_name, c.architecture, c.dexscreener_chain_id,
            c.canonical_stablecoin_symbol, c.canonical_stablecoin_address, c.canonical_stablecoin_decimals,
            c.explorer_base_url, c.docs_url, c.rpc_public_url,
            c.sequencing_summary, c.bridge_summary, c.governance_summary, c.token_standard_summary,
            c.is_active, c.display_order,
            COALESCE((SELECT COUNT(*) FROM token_deployments td WHERE td.chain_id = c.id), 0) AS catalog_entries,
            COALESCE((SELECT COUNT(DISTINCT td.underlying_id) FROM token_deployments td WHERE td.chain_id = c.id), 0) AS unique_underlyings,
            COALESCE((SELECT COUNT(*) FROM token_deployments td WHERE td.chain_id = c.id AND td.observed_pool_count > 0), 0) AS tokens_with_pools,
            COALESCE((SELECT COUNT(*) FROM token_deployments td WHERE td.chain_id = c.id AND td.stable_pool_count > 0), 0) AS tokens_with_stable_pools,
            COALESCE((SELECT COUNT(*) FROM dex_pools dp WHERE dp.chain_id = c.id), 0) AS unique_pairs,
            COALESCE((SELECT COUNT(*) FROM dex_pools dp WHERE dp.chain_id = c.id AND dp.is_canonical_stable_pair), 0) AS stable_pairs,
            COALESCE((SELECT SUM(dp.tvl_usd) FROM dex_pools dp WHERE dp.chain_id = c.id), 0)::double precision AS all_tvl_usd,
            COALESCE((SELECT SUM(dp.tvl_usd) FROM dex_pools dp WHERE dp.chain_id = c.id AND dp.is_canonical_stable_pair), 0)::double precision AS stable_tvl_usd,
            COALESCE((SELECT SUM(dp.volume_24h_usd) FROM dex_pools dp WHERE dp.chain_id = c.id), 0)::double precision AS all_volume_24h_usd,
            COALESCE((SELECT SUM(dp.volume_24h_usd) FROM dex_pools dp WHERE dp.chain_id = c.id AND dp.is_canonical_stable_pair), 0)::double precision AS stable_volume_24h_usd,
            COALESCE((SELECT COUNT(DISTINCT td.underlying_id) FROM token_deployments td WHERE td.chain_id = c.id AND COALESCE(td.largest_pool_tvl_usd, 0) >= 100000), 0) AS stocks_pool_100k,
            COALESCE((SELECT COUNT(DISTINCT td.underlying_id) FROM token_deployments td WHERE td.chain_id = c.id AND COALESCE(td.largest_stable_tvl_usd, 0) >= 100000), 0) AS stocks_stable_100k,
            COALESCE((SELECT COUNT(DISTINCT td.underlying_id) FROM token_deployments td WHERE td.chain_id = c.id AND COALESCE(td.largest_stable_tvl_usd, 0) >= 1000000), 0) AS stocks_stable_1m,
            COALESCE((SELECT COUNT(*) FROM token_deployments td WHERE td.chain_id = c.id AND td.is_dex_truncated), 0) AS truncated_tokens,
            (SELECT MAX(COALESCE(td.dex_synced_at, td.onchain_synced_at, td.updated_at)) FROM token_deployments td WHERE td.chain_id = c.id) AS last_synced_at
        FROM chains c
        WHERE ($1 OR c.is_active = true)
        ORDER BY c.display_order ASC
        "#,
    )
    .bind(include_inactive)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let chain_id: String = r.get("id");
        // Compute top-5 underlying volume concentration for this chain
        let vol_rows = sqlx::query(
            r#"
            SELECT COALESCE(SUM(td.all_volume_24h_usd), 0)::double precision AS vol
            FROM token_deployments td
            WHERE td.chain_id = $1 AND td.all_volume_24h_usd > 0
            GROUP BY td.underlying_id
            ORDER BY vol DESC
            "#,
        )
        .bind(&chain_id)
        .fetch_all(pool)
        .await?;

        let vols: Vec<f64> = vol_rows.into_iter().map(|v| v.get("vol")).collect();
        let total_vol: f64 = vols.iter().sum();
        let top5_share = if total_vol > 0.0 {
            Some(vols.iter().take(5).sum::<f64>() / total_vol)
        } else {
            None
        };

        out.push(ChainSummary {
            chain: ChainRecord {
                id: chain_id,
                evm_chain_id: r.get("evm_chain_id"),
                name: r.get("name"),
                short_name: r.get("short_name"),
                architecture: r.get("architecture"),
                dexscreener_chain_id: r.get("dexscreener_chain_id"),
                canonical_stablecoin_symbol: r.get("canonical_stablecoin_symbol"),
                canonical_stablecoin_address: r.get("canonical_stablecoin_address"),
                canonical_stablecoin_decimals: r.get("canonical_stablecoin_decimals"),
                explorer_base_url: r.get("explorer_base_url"),
                docs_url: r.get("docs_url"),
                rpc_public_url: r.get("rpc_public_url"),
                sequencing_summary: r.get("sequencing_summary"),
                bridge_summary: r.get("bridge_summary"),
                governance_summary: r.get("governance_summary"),
                token_standard_summary: r.get("token_standard_summary"),
                is_active: r.get("is_active"),
                display_order: r.get("display_order"),
            },
            catalog_entries: r.get("catalog_entries"),
            unique_underlyings: r.get("unique_underlyings"),
            tokens_with_pools: r.get("tokens_with_pools"),
            tokens_with_stable_pools: r.get("tokens_with_stable_pools"),
            unique_pairs: r.get("unique_pairs"),
            stable_pairs: r.get("stable_pairs"),
            all_tvl_usd: r.get("all_tvl_usd"),
            stable_tvl_usd: r.get("stable_tvl_usd"),
            all_volume_24h_usd: r.get("all_volume_24h_usd"),
            stable_volume_24h_usd: r.get("stable_volume_24h_usd"),
            stocks_pool_100k: r.get("stocks_pool_100k"),
            stocks_stable_100k: r.get("stocks_stable_100k"),
            stocks_stable_1m: r.get("stocks_stable_1m"),
            truncated_tokens: r.get("truncated_tokens"),
            top5_volume_share: top5_share,
            last_synced_at: r.get("last_synced_at"),
        });
    }

    Ok(out)
}

pub async fn list_issuers(pool: &PgPool) -> Result<Vec<IssuerRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT
            i.*,
            COALESCE((SELECT COUNT(*) FROM token_deployments td WHERE td.issuer_id = i.id), 0) AS active_deployments_count,
            COALESCE(
                (SELECT ARRAY_AGG(DISTINCT td.chain_id ORDER BY td.chain_id) FROM token_deployments td WHERE td.issuer_id = i.id),
                '{}'::text[]
            ) AS chains_active
        FROM issuers i
        ORDER BY i.display_order ASC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let links_val: serde_json::Value = r.get("source_links");
        let source_links: Vec<SourceLink> = serde_json::from_value(links_val).unwrap_or_default();
        out.push(IssuerRecord {
            id: r.get("id"),
            name: r.get("name"),
            legal_entity: r.get("legal_entity"),
            status: r.get("status"),
            termination_notice: r.get("termination_notice"),
            dividend_mode: r.get("dividend_mode"),
            dividend_chip_label: r.get("dividend_chip_label"),
            dividend_details: r.get("dividend_details"),
            dividend_withholding_note: r.get("dividend_withholding_note"),
            dividend_fee_note: r.get("dividend_fee_note"),
            buying_minting_summary: r.get("buying_minting_summary"),
            selling_redemption_summary: r.get("selling_redemption_summary"),
            primary_access_type: r.get("primary_access_type"),
            primary_min_usd: r.get("primary_min_usd"),
            creation_fee_bps: r.get("creation_fee_bps"),
            redemption_fee_bps: r.get("redemption_fee_bps"),
            trading_hours_summary: r.get("trading_hours_summary"),
            legal_claim_type: r.get("legal_claim_type"),
            voting_rights: r.get("voting_rights"),
            custodian: r.get("custodian"),
            security_agent: r.get("security_agent"),
            share_lending_policy: r.get("share_lending_policy"),
            geographic_restrictions: r.get("geographic_restrictions"),
            material_limitations: r.get("material_limitations"),
            source_links,
            display_order: r.get("display_order"),
            active_deployments_count: r.get("active_deployments_count"),
            chains_active: r.get("chains_active"),
        });
    }

    Ok(out)
}

pub async fn fetch_deployments_all(
    pool: &PgPool,
    chain_filter: Option<&str>,
    ticker_filter: Option<&str>,
) -> Result<Vec<(UnderlyingRecord, TokenDeploymentView)>> {
    fetch_deployments(pool, chain_filter, ticker_filter, None).await
}

async fn fetch_deployments<'e>(
    executor: impl sqlx::PgExecutor<'e>,
    chain_filter: Option<&str>,
    ticker_filter: Option<&str>,
    visible_tickers: Option<&[String]>,
) -> Result<Vec<(UnderlyingRecord, TokenDeploymentView)>> {
    let rows = sqlx::query(
        r#"
        SELECT
            u.id AS u_id, u.ticker, u.isin, u.name AS u_name, u.instrument_type, u.description, u.logo_url, u.sector,
            td.id, td.underlying_id, td.chain_id, td.issuer_id,
            c.name AS chain_name, c.explorer_base_url, c.canonical_stablecoin_symbol,
            i.name AS issuer_name,
            COALESCE(td.dividend_mode_override, i.dividend_mode) AS effective_dividend_mode,
            COALESCE(td.dividend_chip_override, i.dividend_chip_label) AS effective_dividend_chip,
            td.contract_address, td.wrapper_address, td.is_wrapped,
            td.token_symbol, td.token_name, td.decimals, td.status,
            td.redeem_paused, td.is_trading_halted, td.trading_capabilities, td.first_mint_date, td.catalog_source_url,
            td.raw_total_supply, td.ui_multiplier, td.pending_multiplier, td.multiplier_effective_at, td.onchain_synced_at,
            td.nav_price_usd, td.nav_updated_at,
            td.underlying_bid_usd, td.underlying_ask_usd, td.token_bid_usd, td.token_ask_usd,
            td.underlying_daily_volume_shares, td.primary_mint_burn_usd_24h, td.primary_mint_burn_tokens_24h,
            td.reference_price_updated_at,
            td.observed_pool_count, td.stable_pool_count, td.is_dex_truncated,
            td.all_tvl_usd, td.stable_tvl_usd, td.all_volume_24h_usd, td.stable_volume_24h_usd,
            td.largest_pool_tvl_usd, td.largest_pool_volume_24h_usd, td.largest_pool_dex, td.largest_pool_quote,
            td.largest_pool_price_usd, td.largest_pool_pair_url,
            td.largest_stable_tvl_usd, td.largest_stable_volume_24h_usd, td.largest_stable_dex, td.largest_stable_quote,
            td.largest_stable_price_usd, td.largest_stable_pair_url,
            td.dex_synced_at
        FROM token_deployments td
        JOIN underlyings u ON u.id = td.underlying_id
        JOIN chains c ON c.id = td.chain_id
        JOIN issuers i ON i.id = td.issuer_id
        WHERE c.is_active = true
          AND ($1::text IS NULL OR td.chain_id = $1)
          AND ($2::text IS NULL OR u.ticker = UPPER($2))
          AND ($3::text[] IS NULL OR (u.ticker = ANY($3) AND td.status = 'active' AND i.status = 'active'))
        ORDER BY td.all_tvl_usd DESC, td.all_volume_24h_usd DESC, td.id ASC
        "#,
    )
    .bind(chain_filter)
    .bind(ticker_filter)
    .bind(visible_tickers)
    .fetch_all(executor)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let u = UnderlyingRecord {
            id: r.get("u_id"),
            ticker: r.get("ticker"),
            isin: r.get("isin"),
            name: r.get("u_name"),
            instrument_type: r.get("instrument_type"),
            description: r.get("description"),
            logo_url: r.get("logo_url"),
            sector: r.get("sector"),
        };
        let mut dep = TokenDeploymentView {
            id: r.get("id"),
            underlying_id: r.get("underlying_id"),
            ticker: u.ticker.clone(),
            chain_id: r.get("chain_id"),
            chain_name: r.get("chain_name"),
            chain_explorer_base_url: r.get("explorer_base_url"),
            canonical_stablecoin_symbol: r.get("canonical_stablecoin_symbol"),
            issuer_id: r.get("issuer_id"),
            issuer_name: r.get("issuer_name"),
            contract_address: r.get("contract_address"),
            wrapper_address: r.get("wrapper_address"),
            is_wrapped: r.get("is_wrapped"),
            token_symbol: r.get("token_symbol"),
            token_name: r.get("token_name"),
            decimals: r.get("decimals"),
            dividend_mode: r.get("effective_dividend_mode"),
            dividend_chip_label: r.get("effective_dividend_chip"),
            status: r.get("status"),
            redeem_paused: r.get("redeem_paused"),
            is_trading_halted: r.get("is_trading_halted"),
            trading_capabilities: r.get("trading_capabilities"),
            first_mint_date: r.get("first_mint_date"),
            catalog_source_url: r.get("catalog_source_url"),
            raw_total_supply: r.get("raw_total_supply"),
            ui_multiplier: r.get("ui_multiplier"),
            pending_multiplier: r.get("pending_multiplier"),
            multiplier_effective_at: r.get("multiplier_effective_at"),
            onchain_synced_at: r.get("onchain_synced_at"),
            nav_price_usd: r.get("nav_price_usd"),
            nav_updated_at: r.get("nav_updated_at"),
            underlying_bid_usd: r.get("underlying_bid_usd"),
            underlying_ask_usd: r.get("underlying_ask_usd"),
            token_bid_usd: r.get("token_bid_usd"),
            token_ask_usd: r.get("token_ask_usd"),
            underlying_daily_volume_shares: r.get("underlying_daily_volume_shares"),
            primary_mint_burn_usd_24h: r.get("primary_mint_burn_usd_24h"),
            primary_mint_burn_tokens_24h: r.get("primary_mint_burn_tokens_24h"),
            reference_price_updated_at: r.get("reference_price_updated_at"),
            observed_pool_count: r.get("observed_pool_count"),
            stable_pool_count: r.get("stable_pool_count"),
            is_dex_truncated: r.get("is_dex_truncated"),
            all_tvl_usd: r.get("all_tvl_usd"),
            stable_tvl_usd: r.get("stable_tvl_usd"),
            all_volume_24h_usd: r.get("all_volume_24h_usd"),
            stable_volume_24h_usd: r.get("stable_volume_24h_usd"),
            largest_pool_tvl_usd: r.get("largest_pool_tvl_usd"),
            largest_pool_volume_24h_usd: r.get("largest_pool_volume_24h_usd"),
            largest_pool_dex: r.get("largest_pool_dex"),
            largest_pool_quote: r.get("largest_pool_quote"),
            largest_pool_price_usd: r.get("largest_pool_price_usd"),
            largest_pool_pair_url: r.get("largest_pool_pair_url"),
            largest_stable_tvl_usd: r.get("largest_stable_tvl_usd"),
            largest_stable_volume_24h_usd: r.get("largest_stable_volume_24h_usd"),
            largest_stable_dex: r.get("largest_stable_dex"),
            largest_stable_quote: r.get("largest_stable_quote"),
            largest_stable_price_usd: r.get("largest_stable_price_usd"),
            largest_stable_pair_url: r.get("largest_stable_pair_url"),
            dex_synced_at: r.get("dex_synced_at"),
            reference_token_price_usd: None,
            implied_market_cap_usd: None,
            price_vs_reference_bps: None,
        };
        dep.compute_derived_metrics();
        out.push((u, dep));
    }

    Ok(out)
}

/// Returns ALL observed deduplicated pairs for a list of deployment IDs (no artificial cap!).
pub async fn fetch_pools_for_deployments(
    pool: &PgPool,
    deployment_ids: &[i64],
) -> Result<Vec<DexPoolView>> {
    if deployment_ids.is_empty() {
        return Ok(Vec::new());
    }

    let rows = sqlx::query(
        r#"
        SELECT
            dp.id, dp.chain_id, c.name AS chain_name, dp.pair_address, dp.dex_id, dp.labels,
            dp.base_token_address, dp.base_token_symbol, dp.base_token_name,
            dp.quote_token_address, dp.quote_token_symbol, dp.quote_token_name,
            dp.pair_category, dp.is_canonical_stable_pair, dp.stablecoin_symbol,
            dp.price_native, dp.price_usd, dp.tvl_usd, dp.base_reserve, dp.quote_reserve,
            dp.volume_24h_usd, dp.volume_6h_usd, dp.volume_1h_usd,
            dp.txns_24h_buys, dp.txns_24h_sells, dp.price_change_24h_pct,
            dp.pair_url, dp.fee_pips, dp.fee_is_dynamic, dp.pair_created_at, dp.synced_at,
            ARRAY_AGG(DISTINCT td.id) AS matched_deployment_ids,
            ARRAY_AGG(DISTINCT i.name) AS matched_issuers,
            ARRAY_AGG(DISTINCT td.token_symbol) AS matched_token_symbols
        FROM dex_pools dp
        JOIN chains c ON c.id = dp.chain_id
        JOIN pool_token_links ptl ON ptl.pool_id = dp.id
        JOIN token_deployments td ON td.id = ptl.deployment_id
        JOIN issuers i ON i.id = td.issuer_id
        WHERE ptl.deployment_id = ANY($1)
        GROUP BY dp.id, c.name
        ORDER BY dp.tvl_usd DESC, dp.volume_24h_usd DESC, dp.id ASC
        "#,
    )
    .bind(deployment_ids)
    .fetch_all(pool)
    .await?;

    Ok(rows.into_iter().map(row_to_pool_view).collect())
}

pub async fn fetch_top_pools_for_chain(
    pool: &PgPool,
    chain_id: &str,
    limit: i64,
) -> Result<Vec<DexPoolView>> {
    let rows = sqlx::query(
        r#"
        SELECT
            dp.id, dp.chain_id, c.name AS chain_name, dp.pair_address, dp.dex_id, dp.labels,
            dp.base_token_address, dp.base_token_symbol, dp.base_token_name,
            dp.quote_token_address, dp.quote_token_symbol, dp.quote_token_name,
            dp.pair_category, dp.is_canonical_stable_pair, dp.stablecoin_symbol,
            dp.price_native, dp.price_usd, dp.tvl_usd, dp.base_reserve, dp.quote_reserve,
            dp.volume_24h_usd, dp.volume_6h_usd, dp.volume_1h_usd,
            dp.txns_24h_buys, dp.txns_24h_sells, dp.price_change_24h_pct,
            dp.pair_url, dp.fee_pips, dp.fee_is_dynamic, dp.pair_created_at, dp.synced_at,
            ARRAY_AGG(DISTINCT td.id) AS matched_deployment_ids,
            ARRAY_AGG(DISTINCT i.name) AS matched_issuers,
            ARRAY_AGG(DISTINCT td.token_symbol) AS matched_token_symbols
        FROM dex_pools dp
        JOIN chains c ON c.id = dp.chain_id
        JOIN pool_token_links ptl ON ptl.pool_id = dp.id
        JOIN token_deployments td ON td.id = ptl.deployment_id
        JOIN issuers i ON i.id = td.issuer_id
        WHERE dp.chain_id = $1
        GROUP BY dp.id, c.name
        ORDER BY dp.tvl_usd DESC, dp.volume_24h_usd DESC
        LIMIT $2
        "#,
    )
    .bind(chain_id)
    .bind(limit)
    .fetch_all(pool)
    .await?;

    Ok(rows.into_iter().map(row_to_pool_view).collect())
}

fn row_to_pool_view(r: sqlx::postgres::PgRow) -> DexPoolView {
    DexPoolView {
        id: r.get("id"),
        chain_id: r.get("chain_id"),
        chain_name: r.get("chain_name"),
        pair_address: r.get("pair_address"),
        dex_id: r.get("dex_id"),
        labels: r.get("labels"),
        base_token_address: r.get("base_token_address"),
        base_token_symbol: r.get("base_token_symbol"),
        base_token_name: r.get("base_token_name"),
        quote_token_address: r.get("quote_token_address"),
        quote_token_symbol: r.get("quote_token_symbol"),
        quote_token_name: r.get("quote_token_name"),
        pair_category: r.get("pair_category"),
        is_canonical_stable_pair: r.get("is_canonical_stable_pair"),
        stablecoin_symbol: r.get("stablecoin_symbol"),
        price_native: r.get("price_native"),
        price_usd: r.get("price_usd"),
        tvl_usd: r.get("tvl_usd"),
        base_reserve: r.get("base_reserve"),
        quote_reserve: r.get("quote_reserve"),
        volume_24h_usd: r.get("volume_24h_usd"),
        volume_6h_usd: r.get("volume_6h_usd"),
        volume_1h_usd: r.get("volume_1h_usd"),
        txns_24h_buys: r.get("txns_24h_buys"),
        txns_24h_sells: r.get("txns_24h_sells"),
        price_change_24h_pct: r.get("price_change_24h_pct"),
        pair_url: r.get("pair_url"),
        fee_pips: r.get("fee_pips"),
        fee_is_dynamic: r.get("fee_is_dynamic"),
        pair_created_at: r.get("pair_created_at"),
        synced_at: r.get("synced_at"),
        matched_deployment_ids: r.get("matched_deployment_ids"),
        matched_issuers: r.get("matched_issuers"),
        matched_token_symbols: r.get("matched_token_symbols"),
    }
}

pub async fn fetch_deployment_ids(pool: &PgPool, ticker: &str) -> Result<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT td.id FROM token_deployments td
         JOIN chains c ON c.id = td.chain_id AND c.is_active
         JOIN underlyings u ON u.id = td.underlying_id
         WHERE u.ticker = UPPER($1)",
    )
    .bind(ticker)
    .fetch_all(pool)
    .await?)
}

pub async fn fetch_snapshots_for_deployments(
    pool: &PgPool,
    deployment_ids: &[i64],
) -> Result<Vec<MarketSnapshotPoint>> {
    if deployment_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        WITH hourly AS (
            SELECT DISTINCT ON (deployment_id, date_trunc('hour', captured_at, 'UTC'))
                deployment_id, captured_at, all_tvl_usd, stable_tvl_usd,
                all_volume_24h_usd, stable_volume_24h_usd, observed_pool_count,
                spot_price_usd, nav_price_usd, raw_total_supply, ui_multiplier
            FROM market_snapshots
            WHERE deployment_id = ANY($1) AND captured_at >= NOW() - INTERVAL '30 days'
              AND NOT is_suspect
            ORDER BY deployment_id, date_trunc('hour', captured_at, 'UTC'), captured_at DESC, id DESC
        )
        SELECT ms.*, td.chain_id, td.issuer_id, td.token_symbol
        FROM hourly ms
        JOIN token_deployments td ON td.id = ms.deployment_id
        ORDER BY ms.captured_at ASC, ms.deployment_id
        "#,
    )
    .bind(deployment_ids)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| MarketSnapshotPoint {
            deployment_id: r.get("deployment_id"),
            chain_id: r.get("chain_id"),
            issuer_id: r.get("issuer_id"),
            token_symbol: r.get("token_symbol"),
            captured_at: r.get("captured_at"),
            all_tvl_usd: r.get("all_tvl_usd"),
            stable_tvl_usd: r.get("stable_tvl_usd"),
            all_volume_24h_usd: r.get("all_volume_24h_usd"),
            stable_volume_24h_usd: r.get("stable_volume_24h_usd"),
            observed_pool_count: r.get("observed_pool_count"),
            spot_price_usd: r.get("spot_price_usd"),
            nav_price_usd: r.get("nav_price_usd"),
            raw_total_supply: r.get("raw_total_supply"),
            ui_multiplier: r.get("ui_multiplier"),
        })
        .collect())
}

pub async fn fetch_recent_sync_runs(pool: &PgPool) -> Result<Vec<SyncRunRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT DISTINCT ON (adapter_name)
            id, adapter_name, status, items_processed, duration_ms, started_at, finished_at
        FROM sync_runs
        ORDER BY adapter_name, started_at DESC
        "#,
    )
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| SyncRunRecord {
            id: r.get("id"),
            adapter_name: r.get("adapter_name"),
            status: r.get("status"),
            items_processed: r.get("items_processed"),
            duration_ms: r.get("duration_ms"),
            error_message: None,
            started_at: r.get("started_at"),
            finished_at: r.get("finished_at"),
        })
        .collect())
}

pub struct LiquidityPool {
    id: i64,
    tvl_usd: f64,
    volume_24h_usd: f64,
    is_stable: bool,
    deployment_ids: Vec<i64>,
}

impl From<&DexPoolView> for LiquidityPool {
    fn from(pool: &DexPoolView) -> Self {
        Self {
            id: pool.id,
            tvl_usd: pool.tvl_usd,
            volume_24h_usd: pool.volume_24h_usd,
            is_stable: pool.is_canonical_stable_pair,
            deployment_ids: pool.matched_deployment_ids.clone(),
        }
    }
}

async fn fetch_stock_list<'e>(
    executor: impl sqlx::PgExecutor<'e>,
    rows: Vec<(UnderlyingRecord, TokenDeploymentView)>,
) -> Result<Vec<StockListItem>> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let deployment_ids: Vec<i64> = rows.iter().map(|(_, d)| d.id).collect();
    let pools = sqlx::query(
        r#"
        SELECT dp.id, dp.tvl_usd, dp.volume_24h_usd, dp.is_canonical_stable_pair,
               ARRAY_AGG(DISTINCT ptl.deployment_id) AS deployment_ids
        FROM pool_token_links ptl
        JOIN dex_pools dp ON dp.id = ptl.pool_id
        WHERE ptl.deployment_id = ANY($1)
        GROUP BY dp.id
        ORDER BY dp.id
        "#,
    )
    .bind(&deployment_ids)
    .fetch_all(executor)
    .await?
    .into_iter()
    .map(|r| LiquidityPool {
        id: r.get("id"),
        tvl_usd: r.get("tvl_usd"),
        volume_24h_usd: r.get("volume_24h_usd"),
        is_stable: r.get("is_canonical_stable_pair"),
        deployment_ids: r.get("deployment_ids"),
    })
    .collect::<Vec<_>>();

    Ok(group_deployments_into_stocks(rows, &pools))
}

pub struct StockPageFilters<'a> {
    pub search: Option<&'a str>,
    pub tickers: Option<&'a [String]>,
    pub chain: Option<&'a str>,
    pub issuer: Option<&'a str>,
    pub dividend_mode: Option<&'a str>,
    pub only_multi_chain: bool,
    pub only_with_liquidity: bool,
    pub min_tvl: Option<f64>,
    pub sort: &'a str,
    pub descending: bool,
    pub limit: i64,
    pub offset: i64,
}

pub async fn fetch_stock_page(
    pool: &PgPool,
    filters: StockPageFilters<'_>,
) -> Result<(i64, Vec<StockListItem>)> {
    let order = if filters.descending { "DESC" } else { "ASC" };
    let field = match filters.sort {
        "total_tvl" => "total_tvl",
        "stable_tvl" => "stable_tvl",
        "volume" => "volume",
        "stable_volume" => "stable_vol",
        "pools" => "pools",
        "ticker" => "ticker",
        _ => "best_tvl",
    };
    let sort = if field == "best_tvl" {
        format!("ORDER BY best_tvl {order}, volume {order}, ticker ASC")
    } else {
        format!("ORDER BY {field} {order}, ticker ASC")
    };
    let query = include_str!("stock_page.sql").replace("/* page_order */", &sort);
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let (total, tickers): (i64, Vec<String>) = sqlx::query_as(&query)
        .bind(filters.search)
        .bind(filters.tickers)
        .bind(filters.chain)
        .bind(filters.issuer)
        .bind(filters.dividend_mode)
        .bind(filters.only_multi_chain)
        .bind(filters.only_with_liquidity)
        .bind(filters.min_tvl)
        .bind(filters.limit)
        .bind(filters.offset)
        .fetch_one(&mut *tx)
        .await?;
    let rows = fetch_deployments(&mut *tx, None, None, Some(&tickers)).await?;
    let mut items = fetch_stock_list(&mut *tx, rows).await?;
    tx.commit().await?;

    let positions: HashMap<_, _> = tickers.iter().enumerate().map(|(i, ticker)| (ticker, i)).collect();
    items.sort_by_key(|item| positions[&item.ticker]);
    Ok((total, items))
}

pub async fn fetch_stocks_by_tickers(pool: &PgPool, tickers: &[String]) -> Result<Vec<StockListItem>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let rows = fetch_deployments(&mut *tx, None, None, Some(tickers)).await?;
    let items = fetch_stock_list(&mut *tx, rows).await?;
    tx.commit().await?;
    Ok(items)
}

pub async fn fetch_deployments_for_tickers(
    pool: &PgPool,
    tickers: &[String],
) -> Result<Vec<(UnderlyingRecord, TokenDeploymentView)>> {
    if tickers.is_empty() {
        return Ok(Vec::new());
    }
    fetch_deployments(pool, None, None, Some(tickers)).await
}

pub async fn list_active_chain_names(pool: &PgPool) -> Result<Vec<(String, String)>> {
    Ok(sqlx::query_as("SELECT id, name FROM chains WHERE is_active ORDER BY display_order")
        .fetch_all(pool)
        .await?)
}

#[derive(Default)]
struct LiquidityTotals {
    observed_pool_count: i32,
    stable_pool_count: i32,
    all_tvl_usd: f64,
    stable_tvl_usd: f64,
    largest_pool_tvl_usd: Option<f64>,
    largest_stable_tvl_usd: Option<f64>,
    all_volume_24h_usd: f64,
    stable_volume_24h_usd: f64,
}

impl LiquidityTotals {
    fn from_deployments<'a>(
        deployments: impl IntoIterator<Item = &'a TokenDeploymentView>,
        pools_by_deployment: &HashMap<i64, Vec<&LiquidityPool>>,
    ) -> Self {
        let mut totals = Self::default();
        let mut seen_pools = HashSet::new();
        for pool in deployments
            .into_iter()
            .filter_map(|d| pools_by_deployment.get(&d.id))
            .flatten()
            .filter(|pool| seen_pools.insert(pool.id))
        {
            totals.observed_pool_count += 1;
            totals.all_tvl_usd += pool.tvl_usd;
            totals.all_volume_24h_usd += pool.volume_24h_usd;
            totals.largest_pool_tvl_usd = Some(
                totals
                    .largest_pool_tvl_usd
                    .map_or(pool.tvl_usd, |tvl| tvl.max(pool.tvl_usd)),
            );
            if pool.is_stable {
                totals.stable_pool_count += 1;
                totals.stable_tvl_usd += pool.tvl_usd;
                totals.stable_volume_24h_usd += pool.volume_24h_usd;
                totals.largest_stable_tvl_usd = Some(
                    totals
                        .largest_stable_tvl_usd
                        .map_or(pool.tvl_usd, |tvl| tvl.max(pool.tvl_usd)),
                );
            }
        }
        totals
    }
}

pub fn group_deployments_into_stocks(
    rows: Vec<(UnderlyingRecord, TokenDeploymentView)>,
    pools: &[LiquidityPool],
) -> Vec<StockListItem> {
    let mut pools_by_deployment: HashMap<i64, Vec<&LiquidityPool>> = HashMap::new();
    for pool in pools {
        for id in &pool.deployment_ids {
            pools_by_deployment.entry(*id).or_default().push(pool);
        }
    }

    let mut grouped: HashMap<String, (UnderlyingRecord, Vec<TokenDeploymentView>)> = HashMap::new();
    for (u, dep) in rows {
        grouped
            .entry(u.ticker.clone())
            .and_modify(|(_, deps)| deps.push(dep.clone()))
            .or_insert_with(|| (u, vec![dep]));
    }

    let mut items = Vec::with_capacity(grouped.len());
    for (_, (u, deps)) in grouped {
        // 1. Group into non-blended (issuer_id, chain_id) venues
        let mut by_provider_chain: HashMap<(String, String), Vec<&TokenDeploymentView>> =
            HashMap::new();
        for d in &deps {
            by_provider_chain
                .entry((d.issuer_id.clone(), d.chain_id.clone()))
                .or_default()
                .push(d);
        }

        let mut venues: Vec<ProviderChainVenue> = by_provider_chain
            .into_iter()
            .filter_map(|((issuer_id, chain_id), list)| {
                let primary = list
                    .iter()
                    .max_by(|a, b| {
                        a.all_tvl_usd
                            .total_cmp(&b.all_tvl_usd)
                            .then_with(|| a.all_volume_24h_usd.total_cmp(&b.all_volume_24h_usd))
                            .then_with(|| (!a.is_wrapped).cmp(&(!b.is_wrapped)))
                    })
                    .copied()?;

                let liquidity =
                    LiquidityTotals::from_deployments(list.iter().copied(), &pools_by_deployment);
                let implied_market_cap_usd = list
                    .iter()
                    .filter_map(|d| d.implied_market_cap_usd)
                    .reduce(|a, b| a + b);
                let best_price_usd = primary
                    .largest_stable_price_usd
                    .or(primary.largest_pool_price_usd)
                    .or(primary.reference_token_price_usd);

                Some(ProviderChainVenue {
                    issuer_id,
                    issuer_name: primary.issuer_name.clone(),
                    chain_id,
                    chain_name: primary.chain_name.clone(),
                    token_symbol: primary.token_symbol.clone(),
                    contract_address: primary.contract_address.clone(),
                    observed_pool_count: liquidity.observed_pool_count,
                    stable_pool_count: liquidity.stable_pool_count,
                    all_tvl_usd: liquidity.all_tvl_usd,
                    stable_tvl_usd: liquidity.stable_tvl_usd,
                    largest_pool_tvl_usd: liquidity.largest_pool_tvl_usd,
                    largest_stable_tvl_usd: liquidity.largest_stable_tvl_usd,
                    all_volume_24h_usd: liquidity.all_volume_24h_usd,
                    stable_volume_24h_usd: liquidity.stable_volume_24h_usd,
                    best_price_usd,
                    ui_multiplier: primary.ui_multiplier,
                    implied_market_cap_usd,
                    is_dex_truncated: list.iter().any(|d| d.is_dex_truncated),
                    provider_chain_share: None,
                })
            })
            .collect();

        venues.sort_by(|a, b| {
            b.all_tvl_usd
                .total_cmp(&a.all_tvl_usd)
                .then_with(|| b.all_volume_24h_usd.total_cmp(&a.all_volume_24h_usd))
                .then_with(|| a.chain_id.cmp(&b.chain_id))
                .then_with(|| a.issuer_id.cmp(&b.issuer_id))
        });

        let mut provider_total_tvl = HashMap::<String, f64>::new();
        for venue in &venues {
            *provider_total_tvl
                .entry(venue.issuer_id.clone())
                .or_default() += venue.all_tvl_usd;
        }
        for venue in &mut venues {
            let total = provider_total_tvl[&venue.issuer_id];
            venue.provider_chain_share = (total > 0.0).then(|| venue.all_tvl_usd / total);
        }

        let best_venue = venues.first().cloned();

        // 2. Build dynamic per-chain summary using MAX single-provider liquidity (never inflating non-fungible tokens)
        let mut by_chain_deps: HashMap<String, Vec<&TokenDeploymentView>> = HashMap::new();
        for d in &deps {
            by_chain_deps.entry(d.chain_id.clone()).or_default().push(d);
        }

        let mut by_chain: HashMap<String, ChainStockMetrics> = HashMap::new();
        for (chain_id, list) in &by_chain_deps {
            let Some(first) = list.first() else {
                continue;
            };
            let best_chain_venue = venues.iter().find(|v| v.chain_id == *chain_id);
            let liquidity =
                LiquidityTotals::from_deployments(list.iter().copied(), &pools_by_deployment);

            let issuers: Vec<String> = list
                .iter()
                .map(|d| d.issuer_name.clone())
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();
            let token_symbols: Vec<String> = list
                .iter()
                .map(|d| d.token_symbol.clone())
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();

            by_chain.insert(
                chain_id.clone(),
                ChainStockMetrics {
                    chain_id: chain_id.clone(),
                    chain_name: first.chain_name.clone(),
                    issuers,
                    token_symbols,
                    deployment_count: list.len() as i32,
                    observed_pool_count: liquidity.observed_pool_count,
                    stable_pool_count: liquidity.stable_pool_count,
                    best_provider_id: best_chain_venue
                        .map(|v| v.issuer_id.clone())
                        .unwrap_or_else(|| first.issuer_id.clone()),
                    best_provider_name: best_chain_venue
                        .map(|v| v.issuer_name.clone())
                        .unwrap_or_else(|| first.issuer_name.clone()),
                    best_provider_symbol: best_chain_venue
                        .map(|v| v.token_symbol.clone())
                        .unwrap_or_else(|| first.token_symbol.clone()),
                    best_provider_tvl_usd: best_chain_venue.map(|v| v.all_tvl_usd).unwrap_or(0.0),
                    best_provider_volume_24h_usd: best_chain_venue
                        .map(|v| v.all_volume_24h_usd)
                        .unwrap_or(0.0),
                    best_provider_pools: best_chain_venue
                        .map(|v| v.observed_pool_count)
                        .unwrap_or(0),
                    best_provider_largest_pool_tvl_usd: best_chain_venue
                        .and_then(|v| v.largest_pool_tvl_usd),
                    all_tvl_usd: liquidity.all_tvl_usd,
                    stable_tvl_usd: liquidity.stable_tvl_usd,
                    largest_pool_tvl_usd: liquidity.largest_pool_tvl_usd,
                    largest_stable_tvl_usd: liquidity.largest_stable_tvl_usd,
                    all_volume_24h_usd: liquidity.all_volume_24h_usd,
                    stable_volume_24h_usd: liquidity.stable_volume_24h_usd,
                    primary_mint_burn_usd_24h: list
                        .iter()
                        .filter_map(|d| d.primary_mint_burn_usd_24h)
                        .reduce(|a, b| a + b),
                    implied_market_cap_usd: list
                        .iter()
                        .filter_map(|d| d.implied_market_cap_usd)
                        .reduce(|a, b| a + b),
                    best_price_usd: best_chain_venue.and_then(|v| v.best_price_usd),
                    ui_multiplier: best_chain_venue.map(|v| v.ui_multiplier),
                    is_dex_truncated: list.iter().any(|d| d.is_dex_truncated),
                },
            );
        }

        let liquidity = LiquidityTotals::from_deployments(&deps, &pools_by_deployment);

        let (best_chain_id, best_chain_tvl_usd) = best_venue
            .as_ref()
            .filter(|v| v.all_tvl_usd > 0.0)
            .map(|v| (Some(v.chain_id.clone()), Some(v.all_tvl_usd)))
            .unwrap_or((None, None));

        let reference_price_usd = best_venue
            .as_ref()
            .and_then(|v| v.best_price_usd)
            .or_else(|| {
                deps.iter()
                    .filter_map(|d| {
                        d.reference_token_price_usd
                            .or(d.largest_stable_price_usd)
                            .or(d.largest_pool_price_usd)
                    })
                    .next()
            });

        let providers_count = deps
            .iter()
            .map(|d| d.issuer_id.as_str())
            .collect::<BTreeSet<_>>()
            .len() as i32;

        let mut seen_chips = BTreeSet::new();
        let mut dividend_chips = Vec::new();
        for d in &deps {
            let key = (d.chain_id.clone(), d.issuer_id.clone(), d.dividend_mode.clone());
            if seen_chips.insert(key) {
                dividend_chips.push(DividendChipInfo {
                    issuer_id: d.issuer_id.clone(),
                    issuer_name: d.issuer_name.clone(),
                    chain_id: d.chain_id.clone(),
                    token_symbol: d.token_symbol.clone(),
                    mode: d.dividend_mode.clone(),
                    label: d.dividend_chip_label.clone(),
                    ui_multiplier: d.ui_multiplier,
                });
            }
        }

        items.push(StockListItem {
            ticker: u.ticker,
            isin: u.isin,
            name: u.name,
            instrument_type: u.instrument_type,
            logo_url: u.logo_url,
            total_all_tvl_usd: liquidity.all_tvl_usd,
            total_stable_tvl_usd: liquidity.stable_tvl_usd,
            total_all_volume_24h_usd: liquidity.all_volume_24h_usd,
            total_stable_volume_24h_usd: liquidity.stable_volume_24h_usd,
            total_observed_pools: liquidity.observed_pool_count,
            best_venue,
            venues,
            best_chain_id,
            best_chain_tvl_usd,
            reference_price_usd,
            chains_count: by_chain.len() as i32,
            providers_count,
            deployments_count: deps.len() as i32,
            by_chain,
            dividend_chips,
        });
    }

    items
}

pub async fn fetch_sitemap_tickers(pool: &PgPool) -> Result<Vec<(String, DateTime<Utc>, bool)>> {
    let rows = sqlx::query(
        r#"
        SELECT u.ticker,
               MAX(td.updated_at) AS updated_at,
               COALESCE(SUM(td.all_tvl_usd), 0) > 0 AS has_liquidity
        FROM underlyings u
        JOIN token_deployments td ON td.underlying_id = u.id
        JOIN chains c ON c.id = td.chain_id
        WHERE c.is_active = true
        GROUP BY u.ticker
        ORDER BY SUM(td.all_tvl_usd) DESC, u.ticker ASC
        "#,
    )
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| (r.get("ticker"), r.get("updated_at"), r.get("has_liquidity")))
        .collect())
}

/// Fetches observed Uniswap pools (v4, v3, v2) from PostgreSQL touching either token on a given chain.
pub async fn fetch_observed_uniswap_pools(
    pool: &PgPool,
    chain_slug: &str,
    token_a: &str,
    token_b: &str,
) -> Result<Vec<rpc::ObservedUniswapPool>> {
    let a = token_a.to_ascii_lowercase();
    let b = token_b.to_ascii_lowercase();
    let rows = sqlx::query(
        r#"
        SELECT
            dp.pair_address, dp.dex_id, dp.labels,
            dp.base_token_address, dp.quote_token_address,
            dp.fee_pips, dp.fee_is_dynamic, dp.tvl_usd
        FROM dex_pools dp
        WHERE dp.chain_id = $1
          AND LOWER(dp.dex_id) LIKE 'uniswap%'
          AND (
              LOWER(dp.base_token_address) = $2
              OR LOWER(dp.quote_token_address) = $2
              OR LOWER(dp.base_token_address) = $3
              OR LOWER(dp.quote_token_address) = $3
          )
        ORDER BY dp.tvl_usd DESC
        LIMIT 40
        "#,
    )
    .bind(chain_slug)
    .bind(&a)
    .bind(&b)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| rpc::ObservedUniswapPool {
            pair_address: r.get("pair_address"),
            dex_id: r.get("dex_id"),
            labels: r.get("labels"),
            base_token_address: r.get("base_token_address"),
            quote_token_address: r.get("quote_token_address"),
            fee_pips: r.get("fee_pips"),
            fee_is_dynamic: r.get("fee_is_dynamic"),
            tvl_usd: r.get("tvl_usd"),
        })
        .collect())
}

/// Looks up Stocks 0nchain's latest reference/NAV token price (USD) for an EVM deployment address.
pub async fn fetch_deployment_reference_price(
    pool: &PgPool,
    chain_slug: &str,
    contract_address: &str,
) -> Result<Option<f64>> {
    let row = sqlx::query(
        r#"
        SELECT
            td.nav_price_usd,
            td.token_bid_usd,
            td.token_ask_usd,
            (td.underlying_bid_usd + td.underlying_ask_usd) / 2 * td.ui_multiplier AS share_based_price,
            td.largest_stable_price_usd,
            td.largest_pool_price_usd
        FROM token_deployments td
        WHERE td.chain_id = $1
          AND LOWER(td.contract_address) = LOWER($2)
        LIMIT 1
        "#,
    )
    .bind(chain_slug)
    .bind(contract_address)
    .fetch_optional(pool)
    .await?;

    let Some(r) = row else {
        return Ok(None);
    };
    let bid: Option<f64> = r.get("token_bid_usd");
    let ask: Option<f64> = r.get("token_ask_usd");
    let nav: Option<f64> = r.get("nav_price_usd");
    let share_based: Option<f64> = r.get("share_based_price");
    let stable_spot: Option<f64> = r.get("largest_stable_price_usd");
    let pool_spot: Option<f64> = r.get("largest_pool_price_usd");

    let price = match (bid, ask) {
        (Some(b), Some(a)) if b > 0.0 && a > 0.0 => Some((b + a) * 0.5),
        _ => nav
            .filter(|&v| v > 0.0)
            .or_else(|| share_based.filter(|&v| v > 0.0))
            .or_else(|| stable_spot.filter(|&v| v > 0.0))
            .or_else(|| pool_spot.filter(|&v| v > 0.0)),
    };
    Ok(price)
}
