pub mod client;
pub mod dinari;
pub mod multicall;
pub mod pools;
pub mod solana;
pub mod uniswap;

pub use client::{ChainHealth, ErpcClient, RpcConfig};
pub use dinari::{discover_dinari_base_tokens, DinariOnchainToken, DINARI_BASE_FACTORY};
pub use multicall::{
    fetch_erc4626_multipliers, fetch_nonzero_supply_addresses, fetch_token_states, u256_to_f64,
    OnchainTokenState, MULTICALL3_ADDRESS,
};
pub use pools::{fetch_pool_fees, PoolFeeQuery, PoolFeeResult};
pub use solana::{SolanaMintState, SolanaRpcClient};
pub use uniswap::{
    all_uniswap_chain_configs, apply_slippage_bps, build_permit2_approve_tx,
    build_permit2_typed_data, build_universal_router_tx, chain_slug_to_id,
    check_onchain_approvals, choose_fee_side, compute_fee_bps, is_known_usd_stable,
    is_quote_currency, quote_best_onchain, uniswap_chain_config, ApprovalTxData, DirectRouteSpec,
    EncodedSwapTx, FeeSide, ObservedUniswapPool, OnchainApprovalState, OnchainQuoteResult,
    PermitSingleSigned, QuoteCandidate, SwapFeeConfig, SwapFeeDirective, UniswapChainConfig,
    UniswapTradingApiClient, V4PoolKeyDto, DEFAULT_SWAP_FEE_BPS, PERMIT2_ADDRESS,
};
