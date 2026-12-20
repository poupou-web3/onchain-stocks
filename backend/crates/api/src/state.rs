use crate::analytics::AnalyticsPublisher;
use crate::cache::ResponseCache;
use crate::hedera_ledger::HederaLedgerClient;
use crate::turnstile::TurnstileService;
use crate::x402::{RateLimiter, X402Service};
use indexer::SyncOrchestrator;
use rpc::{ErpcClient, SolanaRpcClient, SwapFeeConfig, UniswapTradingApiClient};
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::Mutex;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub rpc: ErpcClient,
    pub solana: SolanaRpcClient,
    pub uniswap: UniswapTradingApiClient,
    pub swap_fee: SwapFeeConfig,
    pub sync: SyncOrchestrator,
    pub sync_lock: Arc<Mutex<()>>,
    pub admin_token: Option<String>,
    pub rpc_health: Arc<Mutex<Option<(Instant, serde_json::Value)>>>,
    pub site_url: String,
    pub trust_proxy: bool,
    pub origin_shared_secret: Option<String>,
    pub turnstile: TurnstileService,
    pub analytics: AnalyticsPublisher,
    pub x402: X402Service,
    pub hedera_ledger: HederaLedgerClient,
    pub rate_limiter: RateLimiter,
    pub response_cache: ResponseCache,
}
