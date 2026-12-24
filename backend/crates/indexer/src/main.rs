use anyhow::Result;
use clap::{Parser, Subcommand};
use indexer::SyncOrchestrator;
use rpc::{ErpcClient, RpcConfig, SolanaRpcClient};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use std::str::FromStr;
use std::time::Duration;
use tracing::info;
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(name = "indexer", about = "Tokenized Stocks on-chain & DEX indexer")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Run pending SQLx database migrations and exit
    Migrate,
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
    /// Record historical market and chain snapshots from current DB state
    SyncSnapshots,
    /// Run periodic catalog + on-chain refresh and prune old snapshots to stay within DB storage limits
    SyncMaintenance {
        /// Number of days of historical snapshots to keep
        #[arg(long, default_value_t = 45, value_parser = clap::value_parser!(i32).range(1..=36500))]
        keep_days: i32,
    },
    /// Sync only on-chain DEX pool swap fees via eRPC + Multicall3
    SyncFees,
    /// Download & cache missing stock logos locally into frontend/public/logos/
    SyncLogos,
    /// Preview or apply flags on old snapshots whose TVL or price jumped and came back
    RepairHistory {
        /// Flag the snapshots. The default prints what would be flagged. Nothing is deleted.
        #[arg(long)]
        apply: bool,
        /// Check snapshots up to this time (RFC 3339) instead of only those from before validation.
        #[arg(long)]
        until: Option<chrono::DateTime<chrono::Utc>>,
    },
    /// Preview or explicitly apply a retention window to stored snapshots
    PruneHistory {
        #[arg(long, value_parser = clap::value_parser!(i32).range(1..=36500))]
        keep_days: i32,
        /// Apply the deletion. The default prints the affected row counts.
        #[arg(long)]
        apply: bool,
    },
}

fn init_tracing() {
    let env_filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,indexer=info,rpc=info"));
    let json_logs = std::env::var("LOG_FORMAT")
        .map(|v| v.eq_ignore_ascii_case("json"))
        .unwrap_or(false);
    if json_logs {
        tracing_subscriber::fmt()
            .with_env_filter(env_filter)
            .json()
            .flatten_event(true)
            .with_current_span(false)
            .init();
    } else {
        tracing_subscriber::fmt()
            .with_env_filter(env_filter)
            .init();
    }
}

fn pg_connect_options(db_url: &str) -> Result<PgConnectOptions> {
    let mut opts = PgConnectOptions::from_str(db_url)?;
    let stmt_cache_cap = std::env::var("DB_STATEMENT_CACHE_CAPACITY")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .or_else(|| db_url.contains("pooler.supabase.com:6543").then_some(0));
    if let Some(cap) = stmt_cache_cap {
        opts = opts.statement_cache_capacity(cap);
    }
    Ok(opts)
}

#[tokio::main]
async fn main() -> Result<()> {
    let _ = dotenvy::dotenv();
    let _ = dotenvy::from_filename("../.env");

    init_tracing();

    let cli = Cli::parse();
    let db_url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "postgres://stocks:stocks_dev_password@localhost:5439/tokenized_stocks".to_string());
    let max_connections: u32 = std::env::var("DB_MAX_CONNECTIONS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(6);

    let pool = PgPoolOptions::new()
        .max_connections(max_connections)
        .min_connections(0)
        .idle_timeout(Duration::from_secs(30))
        .connect_with(pg_connect_options(&db_url)?)
        .await?;

    if matches!(cli.command, Command::Migrate) {
        sqlx::migrate!("../../migrations").run(&pool).await?;
        info!("Database migrations applied");
        return Ok(());
    }

    let skip_migrations = std::env::var("SKIP_MIGRATIONS")
        .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
        .unwrap_or(false);
    if !skip_migrations {
        sqlx::migrate!("../../migrations").run(&pool).await?;
    }

    let rpc = ErpcClient::new(RpcConfig::from_env())?;
    let solana = SolanaRpcClient::from_env()?;
    let orch = SyncOrchestrator::new(pool.clone(), rpc, solana)?;

    match cli.command {
        Command::Migrate => unreachable!(),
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
        Command::SyncSnapshots => {
            orch.sync_snapshots().await?;
        }
        Command::SyncMaintenance { keep_days } => {
            orch.sync_catalogs().await?;
            orch.sync_onchain().await?;
            let (market, chain) =
                indexer::persistence::prune_snapshots(&pool, keep_days, true).await?;
            info!(
                keep_days,
                deleted_market_snapshots = market,
                deleted_chain_snapshots = chain,
                "Maintenance sync and snapshot retention completed"
            );
        }
        Command::SyncFees => {
            orch.sync_pool_fees().await?;
        }
        Command::SyncLogos => {
            orch.sync_logos().await?;
        }
        Command::RepairHistory { apply, until } => {
            let report = indexer::history_repair::repair_history(&pool, apply, until).await?;
            println!(
                "{} {} of {} snapshots recorded before {}",
                if apply { "Flagged" } else { "Would flag" },
                report.suspect,
                report.scanned,
                report.cutoff.map(|t| t.to_rfc3339()).unwrap_or_default(),
            );
            for (symbol, chain, count) in report.by_token.iter().take(40) {
                println!("  {count:>4}  {symbol} on {chain}");
            }
            if report.by_token.len() > 40 {
                println!("  ... and {} more tokens", report.by_token.len() - 40);
            }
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
