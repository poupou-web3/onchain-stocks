use crate::adapters::{
    BackpackSolanaAdapter, BinanceBStocksAdapter, CoinbaseBaseAdapter, DinariBaseOnchainAdapter,
    HederaSodaxAdapter, OndoGlobalMarketsAdapter, RealityFinanceAdapter, RobinhoodChainAdapter,
    XStocksAdapter,
};
use crate::dexscreener::sync_dex_pools;
use crate::logos::{default_logos_dir, sync_local_logos};
use crate::onchain::{enrich_onchain_states, enrich_pool_fees};
use crate::persistence::{finish_sync_run, record_snapshots, start_sync_run, upsert_catalog_tokens};
use anyhow::Result;
use domain::CatalogAdapter;
use reqwest::Client;
use rpc::{ErpcClient, SolanaRpcClient};
use sqlx::PgPool;
use std::time::{Duration, Instant};
use tracing::{error, info};

#[derive(Clone)]
pub struct SyncOrchestrator {
    pool: PgPool,
    rpc: ErpcClient,
    solana: SolanaRpcClient,
    http: Client,
}

impl SyncOrchestrator {
    pub fn new(pool: PgPool, rpc: ErpcClient, solana: SolanaRpcClient) -> Result<Self> {
        let http = Client::builder()
            .timeout(Duration::from_secs(35))
            .user_agent("tokenized-stocks-indexer/0.2")
            .build()?;
        Ok(Self {
            pool,
            rpc,
            solana,
            http,
        })
    }

    pub async fn sync_catalogs(&self) -> Result<usize> {
        let adapters: Vec<Box<dyn CatalogAdapter>> = vec![
            Box::new(CoinbaseBaseAdapter::new(self.http.clone())),
            Box::new(RobinhoodChainAdapter::new(self.http.clone())),
            Box::new(DinariBaseOnchainAdapter::new(
                self.http.clone(),
                self.rpc.clone(),
            )),
            Box::new(XStocksAdapter::new(self.http.clone())),
            Box::new(OndoGlobalMarketsAdapter::new(self.http.clone())),
            Box::new(BinanceBStocksAdapter::new(self.http.clone())),
            Box::new(RealityFinanceAdapter::new(self.http.clone())),
            Box::new(BackpackSolanaAdapter::new(self.http.clone())),
            Box::new(HederaSodaxAdapter::new(self.http.clone())),
        ];

        let mut total = 0usize;
        for adapter in adapters {
            let name = adapter.name();
            let run_id = start_sync_run(&self.pool, name).await?;
            let start = Instant::now();
            match adapter.fetch_catalog().await {
                Ok(tokens) => match upsert_catalog_tokens(&self.pool, &tokens).await {
                    Ok(saved) => {
                        let ms = start.elapsed().as_millis() as i64;
                        finish_sync_run(&self.pool, run_id, "success", saved as i32, ms, None)
                            .await?;
                        info!(adapter = name, saved, ms, "Catalog sync succeeded");
                        total += saved;
                    }
                    Err(err) => {
                        let ms = start.elapsed().as_millis() as i64;
                        finish_sync_run(
                            &self.pool,
                            run_id,
                            "error",
                            0,
                            ms,
                            Some(&err.to_string()),
                        )
                        .await?;
                        error!(adapter = name, %err, "Failed persisting catalog tokens");
                    }
                },
                Err(err) => {
                    let ms = start.elapsed().as_millis() as i64;
                    finish_sync_run(&self.pool, run_id, "error", 0, ms, Some(&err.to_string()))
                        .await?;
                    error!(adapter = name, %err, "Catalog adapter failed");
                }
            }
        }
        Ok(total)
    }

    pub async fn sync_logos(&self) -> Result<usize> {
        let run_id = start_sync_run(&self.pool, "local_stock_logos").await?;
        let start = Instant::now();
        let dir = default_logos_dir();
        match sync_local_logos(&self.pool, &self.http, &dir).await {
            Ok(count) => {
                let ms = start.elapsed().as_millis() as i64;
                finish_sync_run(&self.pool, run_id, "success", count as i32, ms, None).await?;
                Ok(count)
            }
            Err(err) => {
                let ms = start.elapsed().as_millis() as i64;
                finish_sync_run(&self.pool, run_id, "error", 0, ms, Some(&err.to_string())).await?;
                Err(err)
            }
        }
    }

    pub async fn sync_onchain(&self) -> Result<usize> {
        let run_id = start_sync_run(&self.pool, "onchain_states").await?;
        let start = Instant::now();
        match enrich_onchain_states(&self.pool, &self.rpc, &self.solana).await {
            Ok(updated) => {
                let ms = start.elapsed().as_millis() as i64;
                finish_sync_run(&self.pool, run_id, "success", updated as i32, ms, None).await?;
                info!(updated, ms, "On-chain states sync succeeded");
                Ok(updated)
            }
            Err(err) => {
                let ms = start.elapsed().as_millis() as i64;
                finish_sync_run(&self.pool, run_id, "error", 0, ms, Some(&err.to_string())).await?;
                Err(err)
            }
        }
    }

    pub async fn sync_dex(&self) -> Result<usize> {
        self.sync_dex_for_chain(None).await
    }

    pub async fn sync_dex_for_chain(&self, chain_filter: Option<&str>) -> Result<usize> {
        let run_id = start_sync_run(&self.pool, "dexscreener_all_pairs").await?;
        let start = Instant::now();
        match sync_dex_pools(&self.pool, &self.http, &self.rpc, chain_filter).await {
            Ok(report) => {
                let ms = start.elapsed().as_millis() as i64;
                let pairs = report.pairs_saved;
                if !report.incomplete_chains.is_empty() {
                    let error = format!(
                        "Incomplete DEX pool discovery for: {}",
                        report.incomplete_chains.join(", ")
                    );
                    finish_sync_run(&self.pool, run_id, "error", pairs as i32, ms, Some(&error))
                        .await?;
                    return Err(anyhow::anyhow!(error));
                }
                finish_sync_run(&self.pool, run_id, "success", pairs as i32, ms, None).await?;
                info!(pairs, ms, ?chain_filter, "DEX all-pairs sync succeeded");
                if !matches!(chain_filter, Some("solana") | Some("ton")) {
                    let _ = self.sync_pool_fees().await;
                }
                Ok(pairs)
            }
            Err(err) => {
                let ms = start.elapsed().as_millis() as i64;
                finish_sync_run(&self.pool, run_id, "error", 0, ms, Some(&err.to_string())).await?;
                Err(err)
            }
        }
    }

    pub async fn sync_pool_fees(&self) -> Result<usize> {
        let run_id = start_sync_run(&self.pool, "onchain_pool_fees").await?;
        let start = Instant::now();
        match enrich_pool_fees(&self.pool, &self.rpc).await {
            Ok(resolved) => {
                let ms = start.elapsed().as_millis() as i64;
                finish_sync_run(&self.pool, run_id, "success", resolved as i32, ms, None).await?;
                info!(resolved, ms, "On-chain pool fees sync succeeded");
                Ok(resolved)
            }
            Err(err) => {
                let ms = start.elapsed().as_millis() as i64;
                finish_sync_run(&self.pool, run_id, "error", 0, ms, Some(&err.to_string())).await?;
                Err(err)
            }
        }
    }

    pub async fn sync_snapshots(&self) -> Result<usize> {
        let run_id = start_sync_run(&self.pool, "market_snapshots").await?;
        let start = Instant::now();
        match record_snapshots(&self.pool).await {
            Ok(count) => {
                let ms = start.elapsed().as_millis() as i64;
                finish_sync_run(&self.pool, run_id, "success", count as i32, ms, None).await?;
                info!(count, ms, "Recorded historical snapshots");
                Ok(count)
            }
            Err(err) => {
                let ms = start.elapsed().as_millis() as i64;
                finish_sync_run(&self.pool, run_id, "error", 0, ms, Some(&err.to_string())).await?;
                Err(err)
            }
        }
    }

    pub async fn sync_all(&self) -> Result<()> {
        self.sync_catalogs().await?;
        // Sync DEX pools before on-chain enrichment so Solana/Eth/BSC prioritize active tokens
        self.sync_dex().await?;
        self.sync_onchain().await?;
        self.sync_snapshots().await?;
        Ok(())
    }
}
