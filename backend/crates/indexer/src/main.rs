use anyhow::Result;
use clap::{Parser, Subcommand};
use indexer::SyncOrchestrator;
use rpc::{ErpcClient, RpcConfig, SolanaRpcClient};
use sqlx::postgres::PgPoolOptions;
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(name = "indexer", about = "Tokenized Stocks on-chain & DEX indexer")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Run full catalog + on-chain Multicall3 + all-pairs DEX + snapshot sync once
    SyncOnce,
    /// Sync only issuer catalogs (Coinbase, Robinhood, Dinari on-chain factory)
    SyncCatalogs,
    /// Sync only Multicall3 on-chain supply & ERC-8056 multipliers
    SyncOnchain,
    /// Sync only DEX all-pairs pools (DEX Screener + GeckoTerminal + SaucerSwap + on-chain pool fees)
    SyncDex {
        /// Optional chain slug filter (e.g. solana, base, robinhood, ethereum, bsc, xlayer, ink, hyperevm, ton, hedera)
        #[arg(long)]
        chain: Option<String>,
    },
    /// Sync only on-chain DEX pool swap fees via eRPC + Multicall3
    SyncFees,
    /// Download & cache missing stock logos locally into frontend/public/logos/
    SyncLogos,
    /// Preview or explicitly apply a retention window to stored snapshots
    PruneHistory {
        #[arg(long, value_parser = clap::value_parser!(i32).range(1..=36500))]
        keep_days: i32,
        /// Apply the deletion. The default prints the affected row counts.
        #[arg(long)]
        apply: bool,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    let _ = dotenvy::dotenv();
    let _ = dotenvy::from_filename("../.env");

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,indexer=debug,rpc=info")),
        )
        .init();

    let cli = Cli::parse();
    let db_url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "postgres://stocks:stocks_dev_password@localhost:5439/tokenized_stocks".to_string());

    let pool = PgPoolOptions::new()
        .max_connections(8)
        .connect(&db_url)
        .await?;

    sqlx::migrate!("../../migrations").run(&pool).await?;

    let rpc = ErpcClient::new(RpcConfig::from_env())?;
    let solana = SolanaRpcClient::from_env()?;
    let orch = SyncOrchestrator::new(pool.clone(), rpc, solana)?;

    match cli.command {
        Command::SyncOnce => orch.sync_all().await?,
        Command::SyncCatalogs => {
            orch.sync_catalogs().await?;
        }
        Command::SyncOnchain => {
            orch.sync_onchain().await?;
        }
        Command::SyncDex { chain } => {
            orch.sync_dex_for_chain(chain.as_deref()).await?;
        }
        Command::SyncFees => {
            orch.sync_pool_fees().await?;
        }
        Command::SyncLogos => {
            orch.sync_logos().await?;
        }
        Command::PruneHistory { keep_days, apply } => {
            let (market, chain) = indexer::persistence::prune_snapshots(&pool, keep_days, apply).await?;
            println!(
                "{} market snapshots: {market}; chain snapshots: {chain}",
                if apply { "Deleted" } else { "Would delete" },
            );
        }
    }

    Ok(())
}
