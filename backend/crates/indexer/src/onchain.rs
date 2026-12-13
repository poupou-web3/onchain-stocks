use crate::persistence::update_onchain_state;
use alloy_primitives::Address;
use anyhow::Result;
use chrono::{DateTime, Utc};
use rpc::{
    fetch_erc4626_multipliers, fetch_pool_fees, fetch_token_states, ErpcClient, PoolFeeQuery,
    SolanaRpcClient,
};
use sqlx::{PgPool, Row};
use std::collections::HashMap;
use std::str::FromStr;
use tracing::{info, warn};

/// Enriches active EVM deployments (Coinbase, Robinhood, plus active-pool xStocks & Ondo across
/// Ethereum, BSC, X Layer, Ink, HyperEVM, and Robinhood) with live totalSupply(), ERC-8056
/// uiMultiplier(), and ERC-4626 wrapper convertToAssets() multipliers via eRPC + Multicall3,
/// and enriches active Solana deployments with live SPL/Token-2022 supply + ScaledUiAmount multiplier.
pub async fn enrich_onchain_states(
    pool: &PgPool,
    rpc: &ErpcClient,
    solana: &SolanaRpcClient,
) -> Result<usize> {
    let mut updated = 0usize;

    // 1. EVM deployments via eRPC + Multicall3
    let evm_rows = sqlx::query(
        r#"
        SELECT td.id, td.contract_address, td.wrapper_address, td.decimals, c.evm_chain_id
        FROM token_deployments td
        JOIN chains c ON c.id = td.chain_id
        WHERE c.is_active = true
          AND c.evm_chain_id IS NOT NULL
          AND (
              td.issuer_id IN ('coinbase', 'robinhood', 'sodax', 'binance')
              OR (td.issuer_id IN ('xstocks', 'ondo', 'reality') AND td.observed_pool_count > 0)
          )
        ORDER BY c.evm_chain_id, td.id
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut by_chain: HashMap<u64, Vec<(i64, Address, Option<Address>, u8)>> = HashMap::new();
    for row in evm_rows {
        let id: i64 = row.get("id");
        let addr_str: String = row.get("contract_address");
        let wrapper_addr = row
            .get::<Option<String>, _>("wrapper_address")
            .and_then(|s| Address::from_str(s.trim()).ok());
        let decimals: i16 = row.get("decimals");
        let evm_chain_id: i64 = row.get("evm_chain_id");
        if let Ok(addr) = Address::from_str(&addr_str) {
            by_chain
                .entry(evm_chain_id as u64)
                .or_default()
                .push((id, addr, wrapper_addr, decimals as u8));
        }
    }

    for (chain_id, entries) in by_chain {
        let query_tokens: Vec<(Address, u8)> = entries.iter().map(|(_, a, _, d)| (*a, *d)).collect();
        match fetch_token_states(rpc, chain_id, &query_tokens).await {
            Ok(mut states) => {
                // For EVM rebasing/wrapped tokens without ERC-8056 uiMultiplier() (e.g. xStocks),
                // read live ERC-4626 wrapper convertToAssets(10^decimals) when wrapper_address exists.
                let mut wrapper_indices = Vec::new();
                let mut wrapper_queries = Vec::new();
                for (idx, ((_, _, wrapper_opt, dec), st)) in entries.iter().zip(states.iter()).enumerate() {
                    if st.ui_multiplier.is_none() {
                        if let Some(w_addr) = wrapper_opt {
                            wrapper_indices.push(idx);
                            wrapper_queries.push((*w_addr, *dec));
                        }
                    }
                }
                if !wrapper_queries.is_empty() {
                    match fetch_erc4626_multipliers(rpc, chain_id, &wrapper_queries).await {
                        Ok(mults) => {
                            for (idx, mult_opt) in wrapper_indices.into_iter().zip(mults.into_iter()) {
                                if let Some((mult, mult_raw)) = mult_opt {
                                    states[idx].ui_multiplier = Some(mult);
                                    states[idx].ui_multiplier_raw = Some(mult_raw);
                                }
                            }
                        }
                        Err(err) => {
                            warn!(chain_id, %err, "Failed to read ERC-4626 wrapper multipliers");
                        }
                    }
                }

                for ((dep_id, _, _, _), st) in entries.iter().zip(states.iter()) {
                    let eff_dt = st
                        .effective_at
                        .and_then(|ts| DateTime::<Utc>::from_timestamp(ts, 0));
                    update_onchain_state(
                        pool,
                        *dep_id,
                        st.raw_total_supply,
                        st.raw_total_supply_raw.as_deref(),
                        st.ui_multiplier,
                        st.ui_multiplier_raw.as_deref(),
                        st.pending_multiplier,
                        eff_dt,
                        false,
                    )
                    .await?;
                    updated += 1;
                }
                info!(chain_id, count = states.len(), "Enriched EVM Multicall3 states");
            }
            Err(err) => {
                warn!(chain_id, %err, "Failed to enrich EVM states for chain");
            }
        }
    }

    // 2. Active Solana deployments via Solana getMultipleAccounts(jsonParsed)
    let sol_rows = sqlx::query(
        r#"
        SELECT td.id, td.contract_address
        FROM token_deployments td
        WHERE td.chain_id = 'solana'
          AND td.observed_pool_count > 0
        ORDER BY td.all_tvl_usd DESC
        "#,
    )
    .fetch_all(pool)
    .await?;

    if !sol_rows.is_empty() {
        let entries: Vec<(i64, String)> = sol_rows
            .into_iter()
            .map(|r| (r.get("id"), r.get("contract_address")))
            .collect();
        let mints: Vec<String> = entries.iter().map(|(_, m)| m.clone()).collect();
        match solana.fetch_mint_states(&mints).await {
            Ok(states) => {
                for ((dep_id, _), st) in entries.iter().zip(states.iter()) {
                    let eff_dt = st
                        .effective_at
                        .and_then(|ts| DateTime::<Utc>::from_timestamp(ts, 0));
                    if let Some(dec) = st.decimals {
                        let _ = sqlx::query("UPDATE token_deployments SET decimals = $2 WHERE id = $1")
                            .bind(*dep_id)
                            .bind(dec as i16)
                            .execute(pool)
                            .await;
                    }
                    update_onchain_state(
                        pool,
                        *dep_id,
                        st.raw_total_supply,
                        st.raw_total_supply_raw.as_deref(),
                        st.ui_multiplier,
                        st.ui_multiplier.map(|m| m.to_string()).as_deref(),
                        st.pending_multiplier,
                        eff_dt,
                        st.ui_multiplier.is_some(),
                    )
                    .await?;
                    updated += 1;
                }
                info!(count = states.len(), "Enriched Solana SPL/Token-2022 mint states");
            }
            Err(err) => {
                warn!(%err, "Failed to enrich Solana mint states");
            }
        }
    }

    Ok(updated)
}

/// Enriches all observed EVM DEX pools across Base, Robinhood, Ethereum, and BSC with live on-chain swap fees
/// via eRPC + Multicall3 (Uniswap v4 StateView, V3/Aero/Aerodrome/Ramses/Pancake fee(), Algebra globalState()).
pub async fn enrich_pool_fees(pool: &PgPool, rpc: &ErpcClient) -> Result<usize> {
    let rows = sqlx::query(
        r#"
        SELECT dp.id, dp.pair_address, dp.dex_id, dp.labels, c.evm_chain_id
        FROM dex_pools dp
        JOIN chains c ON c.id = dp.chain_id
        WHERE c.is_active = true
          AND c.evm_chain_id IS NOT NULL
        ORDER BY c.evm_chain_id, dp.tvl_usd DESC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut by_chain: HashMap<u64, Vec<PoolFeeQuery>> = HashMap::new();
    for row in rows {
        let evm_chain_id: i64 = row.get("evm_chain_id");
        by_chain
            .entry(evm_chain_id as u64)
            .or_default()
            .push(PoolFeeQuery {
                pool_id: row.get("id"),
                pair_address: row.get("pair_address"),
                dex_id: row.get("dex_id"),
                labels: row.get("labels"),
            });
    }

    let mut resolved = 0usize;
    for (chain_id, queries) in by_chain {
        let total_for_chain = queries.len();
        match fetch_pool_fees(rpc, chain_id, &queries).await {
            Ok(fees) => {
                let mut chain_resolved = 0usize;
                for f in fees {
                    if f.fee_pips.is_some() || f.fee_is_dynamic {
                        chain_resolved += 1;
                    }
                    sqlx::query(
                        r#"
                        UPDATE dex_pools
                        SET fee_pips = $2,
                            fee_is_dynamic = $3
                        WHERE id = $1
                        "#,
                    )
                    .bind(f.pool_id)
                    .bind(f.fee_pips)
                    .bind(f.fee_is_dynamic)
                    .execute(pool)
                    .await?;
                }
                resolved += chain_resolved;
                info!(
                    chain_id,
                    resolved = chain_resolved,
                    total = total_for_chain,
                    "Enriched on-chain DEX pool fees"
                );
            }
            Err(err) => {
                warn!(chain_id, %err, "Failed to enrich on-chain DEX pool fees for chain");
            }
        }
    }

    Ok(resolved)
}
