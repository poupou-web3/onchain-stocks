use crate::client::ErpcClient;
use crate::multicall::{Call3, execute_multicall3};
use alloy_primitives::aliases::{I24, U24, U48, U160};
use alloy_primitives::{Address, B256, Bytes, FixedBytes, U256, address, keccak256};
use alloy_sol_types::{SolCall, SolValue, sol};
use anyhow::{Result, anyhow};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::str::FromStr;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Canonical Uniswap Permit2 singleton across all supported EVM chains.
pub const PERMIT2_ADDRESS: Address = address!("0x000000000022D473030F116dDEE9F6B43aC78BA3");

/// Universal Router special recipient sentinels (ActionConstants).
pub const ROUTER_MSG_SENDER: Address = address!("0x0000000000000000000000000000000000000001");
pub const ROUTER_ADDRESS_THIS: Address = address!("0x0000000000000000000000000000000000000002");

/// Universal Router v2.1.2 command IDs (Uniswap/universal-router@2.1.2 Commands.sol).
pub const CMD_V3_SWAP_EXACT_IN: u8 = 0x00;
pub const CMD_PERMIT2_TRANSFER_FROM: u8 = 0x02;
pub const CMD_SWEEP: u8 = 0x04;
pub const CMD_TRANSFER: u8 = 0x05;
pub const CMD_PAY_PORTION: u8 = 0x06;
pub const CMD_V2_SWAP_EXACT_IN: u8 = 0x08;
pub const CMD_PERMIT2_PERMIT: u8 = 0x0a;
pub const CMD_WRAP_ETH: u8 = 0x0b;
pub const CMD_UNWRAP_WETH: u8 = 0x0c;
pub const CMD_V4_SWAP: u8 = 0x10;

/// Uniswap v4 Router action IDs (Uniswap/v4-periphery Actions.sol).
pub const ACTION_SWAP_EXACT_IN_SINGLE: u8 = 0x06;
pub const ACTION_SETTLE: u8 = 0x0b;
pub const ACTION_SETTLE_ALL: u8 = 0x0c;
pub const ACTION_TAKE: u8 = 0x0e;
pub const ACTION_TAKE_ALL: u8 = 0x0f;
pub const ACTION_TAKE_PORTION: u8 = 0x10;

/// Default Stocks 0nchain interface fee in basis points (1 bps = 0.01%).
pub const DEFAULT_SWAP_FEE_BPS: u32 = 1;
pub const MAX_SWAP_FEE_BPS: u32 = 500;

const V4_DYNAMIC_FEE_FLAG: u32 = 0x800000;
const UNIVERSAL_ROUTER_API_VERSION: &str = "2.1.2";

sol! {
    // --- ERC-20 ---
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);

    // --- Permit2 (IAllowanceTransfer) ---
    function allowance(address user, address token, address spender)
        external view returns (uint160 amount, uint48 expiration, uint48 nonce);

    struct PermitDetails {
        address token;
        uint160 amount;
        uint48 expiration;
        uint48 nonce;
    }

    struct PermitSingle {
        PermitDetails details;
        address spender;
        uint256 sigDeadline;
    }

    // --- Uniswap v4 core/periphery ---
    struct PoolKey {
        address currency0;
        address currency1;
        uint24 fee;
        int24 tickSpacing;
        address hooks;
    }

    function poolKeys(bytes25 poolId) external view returns (PoolKey key);

    function getSlot0(bytes32 poolId) external view returns (
        uint160 sqrtPriceX96,
        int24 tick,
        uint24 protocolFee,
        uint24 lpFee
    );

    struct QuoteExactSingleParams {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 exactAmount;
        bytes hookData;
    }

    function quoteExactInputSingle(QuoteExactSingleParams memory params)
        external returns (uint256 amountOut, uint256 gasEstimate);

    // Uniswap v4 Router (Universal Router v2.1.2 / v4-periphery@545a5d2a)
    struct ExactInputSingleParamsV4 {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 amountIn;
        uint128 amountOutMinimum;
        uint256 minHopPriceX36;
        bytes hookData;
    }

    function getPair(address tokenA, address tokenB) external view returns (address);
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address);
    function fee() external view returns (uint24);

    // --- Uniswap v3 QuoterV2 ---
    struct QuoteExactInputSingleParamsV3 {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParamsV3 memory params)
        external returns (
            uint256 amountOut,
            uint160 sqrtPriceX96After,
            uint32 initializedTicksCrossed,
            uint256 gasEstimate
        );

    function quoteExactInput(bytes memory path, uint256 amountIn)
        external returns (
            uint256 amountOut,
            uint160[] memory sqrtPriceX96AfterList,
            uint32[] memory initializedTicksCrossedList,
            uint256 gasEstimate
        );

    // --- Uniswap v2 Router02 ---
    function getAmountsOut(uint256 amountIn, address[] memory path)
        external view returns (uint256[] memory amounts);

    // --- Universal Router v2.1.2 ---
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline)
        external payable;
}

fn serialize_address<S>(addr: &Address, serializer: S) -> std::result::Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    serializer.serialize_str(&format!("{addr:#x}"))
}

/// Official verified Uniswap v2 / v3 / v4 / UniversalRouter v2.1.2 / Permit2 addresses
/// sourced from https://developers.uniswap.org/deployments.json and verified on-chain.
#[derive(Debug, Clone, Serialize)]
pub struct UniswapChainConfig {
    pub chain_id: u64,
    pub chain_slug: &'static str,
    pub chain_name: &'static str,
    pub native_symbol: &'static str,
    pub explorer_base_url: &'static str,
    #[serde(serialize_with = "serialize_address")]
    pub permit2: Address,
    #[serde(serialize_with = "serialize_address")]
    pub universal_router: Address,
    pub universal_router_version: &'static str,
    #[serde(serialize_with = "serialize_address")]
    pub v4_pool_manager: Address,
    #[serde(serialize_with = "serialize_address")]
    pub v4_position_manager: Address,
    #[serde(serialize_with = "serialize_address")]
    pub v4_state_view: Address,
    #[serde(serialize_with = "serialize_address")]
    pub v4_quoter: Address,
    #[serde(serialize_with = "serialize_address")]
    pub v3_factory: Address,
    #[serde(serialize_with = "serialize_address")]
    pub v3_quoter_v2: Address,
    #[serde(serialize_with = "serialize_address")]
    pub v3_swap_router_02: Address,
    #[serde(serialize_with = "serialize_address")]
    pub v2_factory: Address,
    #[serde(serialize_with = "serialize_address")]
    pub v2_router_02: Address,
    #[serde(serialize_with = "serialize_address")]
    pub wrapped_native: Address,
    pub canonical_stable_symbol: &'static str,
    #[serde(serialize_with = "serialize_address")]
    pub canonical_stable_address: Address,
    pub canonical_stable_decimals: u8,
}

pub fn uniswap_chain_config(chain_id: u64) -> Option<UniswapChainConfig> {
    match chain_id {
        1 => Some(UniswapChainConfig {
            chain_id: 1,
            chain_slug: "ethereum",
            chain_name: "Ethereum",
            native_symbol: "ETH",
            explorer_base_url: "https://etherscan.io",
            permit2: PERMIT2_ADDRESS,
            universal_router: address!("0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85"),
            universal_router_version: UNIVERSAL_ROUTER_API_VERSION,
            v4_pool_manager: address!("0x000000000004444c5dc75cB358380D2e3dE08A90"),
            v4_position_manager: address!("0xbD216513d74C8cf14cf4747E6AaA6420FF64ee9e"),
            v4_state_view: address!("0x7fFE42C4a5DEeA5b0feC41C94C136Cf115597227"),
            v4_quoter: address!("0x99bd42B2B22e531f283b7F8a86dFf631EB16A9D1"),
            v3_factory: address!("0x1F98431c8aD98523631AE4a59f267346ea31F984"),
            v3_quoter_v2: address!("0x61fFE014bA17989E743c5F6cB21bF9697530B21e"),
            v3_swap_router_02: address!("0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45"),
            v2_factory: address!("0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f"),
            v2_router_02: address!("0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D"),
            wrapped_native: address!("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"),
            canonical_stable_symbol: "USDC",
            canonical_stable_address: address!("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"),
            canonical_stable_decimals: 6,
        }),
        8453 => Some(UniswapChainConfig {
            chain_id: 8453,
            chain_slug: "base",
            chain_name: "Base",
            native_symbol: "ETH",
            explorer_base_url: "https://basescan.org",
            permit2: PERMIT2_ADDRESS,
            universal_router: address!("0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40"),
            universal_router_version: UNIVERSAL_ROUTER_API_VERSION,
            v4_pool_manager: address!("0x498581fF718922c3f8e6A244956aF099B2652b2b"),
            v4_position_manager: address!("0x7C5f5A4bBd8fD63184577525326123B519429bDc"),
            v4_state_view: address!("0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71"),
            v4_quoter: address!("0xE1A6C5803e3c44368b171BD680c7D32dfc92CA47"),
            v3_factory: address!("0x33128a8fC17869897dcE68Ed026d694621f6FDfD"),
            v3_quoter_v2: address!("0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a"),
            v3_swap_router_02: address!("0x2626664c2603336E57B271c5C0b26F421741e481"),
            v2_factory: address!("0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6"),
            v2_router_02: address!("0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24"),
            wrapped_native: address!("0x4200000000000000000000000000000000000006"),
            canonical_stable_symbol: "USDC",
            canonical_stable_address: address!("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"),
            canonical_stable_decimals: 6,
        }),
        4663 => Some(UniswapChainConfig {
            chain_id: 4663,
            chain_slug: "robinhood",
            chain_name: "Robinhood Chain",
            native_symbol: "ETH",
            explorer_base_url: "https://robinhoodchain.blockscout.com",
            permit2: PERMIT2_ADDRESS,
            universal_router: address!("0x204FAca1764B154221e35c0d20aBb3c525710498"),
            universal_router_version: UNIVERSAL_ROUTER_API_VERSION,
            v4_pool_manager: address!("0x8366a39CC670B4001A1121B8F6A443A643e40951"),
            v4_position_manager: address!("0x58daec3116aae6D93017bAAea7749052E8a04fA7"),
            v4_state_view: address!("0xF3334192D15450CdD385c8B70e03f9A6bD9E673b"),
            v4_quoter: address!("0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94"),
            v3_factory: address!("0x1f7d7550B1b028f7571E69A784071F0205FD2EfA"),
            v3_quoter_v2: address!("0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7"),
            v3_swap_router_02: address!("0xCaf681a66D020601342297493863E78C959E5cb2"),
            v2_factory: address!("0x8bcEaA40B9AcdfAedF85AdF4FF01F5Ad6517937f"),
            v2_router_02: address!("0x89e5DB8B5aA49aA85AC63f691524311AEB649eba"),
            wrapped_native: address!("0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73"),
            canonical_stable_symbol: "USDG",
            canonical_stable_address: address!("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"),
            canonical_stable_decimals: 6,
        }),
        56 => Some(UniswapChainConfig {
            chain_id: 56,
            chain_slug: "bsc",
            chain_name: "BNB Smart Chain",
            native_symbol: "BNB",
            explorer_base_url: "https://bscscan.com",
            permit2: PERMIT2_ADDRESS,
            universal_router: address!("0xDc264714F68d84CF29BC605589405E78bDBE7C9f"),
            universal_router_version: UNIVERSAL_ROUTER_API_VERSION,
            v4_pool_manager: address!("0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF"),
            v4_position_manager: address!("0x7A4a5c919aE2541AeD11041A1AEeE68f1287f95b"),
            v4_state_view: address!("0xd13Dd3D6E93f276FAfc9Db9E6BB47C1180aeE0c4"),
            v4_quoter: address!("0x95C086d7fE28AdD842ee220fef225a777474d781"),
            v3_factory: address!("0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7"),
            v3_quoter_v2: address!("0x78D78E420Da98ad378D7799bE8f4AF69033EB077"),
            v3_swap_router_02: address!("0xB971eF87ede563556b2ED4b1C0b0019111Dd85d2"),
            v2_factory: address!("0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6"),
            v2_router_02: address!("0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24"),
            wrapped_native: address!("0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"),
            canonical_stable_symbol: "USDT",
            canonical_stable_address: address!("0x55d398326f99059fF775485246999027B3197955"),
            canonical_stable_decimals: 18,
        }),
        _ => None,
    }
}

pub fn all_uniswap_chain_configs() -> Vec<UniswapChainConfig> {
    [8453, 4663, 1, 56]
        .into_iter()
        .filter_map(uniswap_chain_config)
        .collect()
}

pub fn chain_slug_to_id(slug: &str) -> Option<u64> {
    match slug.to_ascii_lowercase().as_str() {
        "ethereum" | "eth" | "1" => Some(1),
        "base" | "8453" => Some(8453),
        "robinhood" | "4663" => Some(4663),
        "bsc" | "bnb" | "56" => Some(56),
        _ => None,
    }
}

/// Returns true if `addr` is a USD stablecoin on `chain_id`.
pub fn is_known_usd_stable(chain_id: u64, addr: Address) -> bool {
    let lower = format!("{addr:#x}");
    match chain_id {
        8453 => lower == "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", // USDC
        4663 => lower == "0x5fc5360d0400a0fd4f2af552add042d716f1d168", // USDG
        1 => {
            lower == "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" // USDC
                || lower == "0xdac17f958d2ee523a2206206994597c13d831ec7" // USDT
        }
        56 => {
            lower == "0x55d398326f99059ff775485246999027b3197955" // USDT
                || lower == "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d" // USDC
        }
        _ => false,
    }
}

/// Returns true if `addr` is a standard quote currency (native ETH/BNB, WETH/WBNB, or USD stablecoin).
pub fn is_quote_currency(chain_id: u64, addr: Address) -> bool {
    if addr.is_zero() || is_known_usd_stable(chain_id, addr) {
        return true;
    }
    uniswap_chain_config(chain_id).is_some_and(|cfg| cfg.wrapped_native == addr)
}

/// Server-side interface fee configuration loaded from `SWAP_FEE_BPS` (default `1` = 0.01%)
/// and `SWAP_FEE_RECIPIENT` (optional treasury EVM address).
#[derive(Debug, Clone)]
pub struct SwapFeeConfig {
    pub bps: u32,
    pub recipient: Option<Address>,
}

impl SwapFeeConfig {
    pub fn from_env() -> Self {
        let bps = std::env::var("SWAP_FEE_BPS")
            .ok()
            .and_then(|s| s.trim().parse::<u32>().ok())
            .unwrap_or(DEFAULT_SWAP_FEE_BPS)
            .min(MAX_SWAP_FEE_BPS);
        let recipient = std::env::var("SWAP_FEE_RECIPIENT")
            .ok()
            .and_then(|s| Address::from_str(s.trim()).ok())
            .filter(|a| !a.is_zero() && *a != ROUTER_ADDRESS_THIS && *a != ROUTER_MSG_SENDER);
        Self { bps, recipient }
    }

    /// Returns `Some((recipient, bps))` only when both `bps > 0` and a non-zero recipient is configured.
    pub fn active(&self) -> Option<(Address, u32)> {
        if self.bps == 0 {
            return None;
        }
        self.recipient.map(|r| (r, self.bps))
    }

    pub fn is_active(&self) -> bool {
        self.active().is_some()
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FeeSide {
    Input,
    Output,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwapFeeDirective {
    pub bps: u32,
    pub recipient: Address,
    pub side: FeeSide,
    pub fee_token: Address,
}

/// Computes `amount * bps / 10_000`.
pub fn compute_fee_bps(amount: U256, bps: u32) -> U256 {
    if bps == 0 {
        return U256::ZERO;
    }
    let clamped = bps.min(MAX_SWAP_FEE_BPS);
    fraction_bps(amount, clamped)
}

/// Chooses whether to skim the interface fee from input (on Buys paying USDC/USDG/USDT/ETH/BNB)
/// or from output (on Sells receiving USDC/USDG/USDT/ETH/BNB), keeping collected fees in liquid quote assets.
pub fn choose_fee_side(chain_id: u64, token_in: Address, token_out: Address) -> FeeSide {
    if is_quote_currency(chain_id, token_in) {
        FeeSide::Input
    } else if is_quote_currency(chain_id, token_out) {
        FeeSide::Output
    } else {
        FeeSide::Output
    }
}

#[derive(Debug, Clone)]
pub struct ObservedUniswapPool {
    pub pair_address: String,
    pub dex_id: String,
    pub labels: Vec<String>,
    pub base_token_address: String,
    pub quote_token_address: String,
    pub fee_pips: Option<i32>,
    pub fee_is_dynamic: bool,
    pub tvl_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct V4PoolKeyDto {
    pub currency0: String,
    pub currency1: String,
    pub fee: u32,
    pub tick_spacing: i32,
    pub hooks: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DirectRouteSpec {
    V4Single {
        pool_id: String,
        pool_key: V4PoolKeyDto,
        zero_for_one: bool,
        lp_fee_pips: u32,
        fee_is_dynamic: bool,
        wrap_input: bool,
        unwrap_output: bool,
    },
    V3Path {
        path_tokens: Vec<String>,
        path_fees: Vec<u32>,
        wrap_input: bool,
        unwrap_output: bool,
    },
    V2Path {
        path_tokens: Vec<String>,
        wrap_input: bool,
        unwrap_output: bool,
    },
}

impl DirectRouteSpec {
    pub fn validate_tokens(&self, chain: &UniswapChainConfig, token_in: Address, token_out: Address) -> Result<()> {
        let (first, last, wrap, unwrap) = match self {
            Self::V4Single { pool_id, pool_key, zero_for_one, wrap_input, unwrap_output, .. } => {
                let key = PoolKey {
                    currency0: Address::from_str(&pool_key.currency0)?,
                    currency1: Address::from_str(&pool_key.currency1)?,
                    fee: U24::try_from(pool_key.fee).map_err(|_| anyhow!("Invalid pool fee"))?,
                    tickSpacing: I24::try_from(pool_key.tick_spacing).map_err(|_| anyhow!("Invalid tick spacing"))?,
                    hooks: Address::from_str(&pool_key.hooks)?,
                };
                if keccak256(key.abi_encode()) != B256::from_str(pool_id)? {
                    return Err(anyhow!("Route pool key does not match pool ID"));
                }
                let (a,b) = if *zero_for_one { (key.currency0,key.currency1) } else { (key.currency1,key.currency0) };
                (a,b,*wrap_input,*unwrap_output)
            }
            Self::V2Path { path_tokens, wrap_input, unwrap_output }
            | Self::V3Path { path_tokens, wrap_input, unwrap_output, .. } => {
                if path_tokens.len() < 2 { return Err(anyhow!("Empty swap path")); }
                (Address::from_str(&path_tokens[0])?, Address::from_str(&path_tokens[path_tokens.len()-1])?, *wrap_input, *unwrap_output)
            }
        };
        let matches = |path, selected: Address, convert| {
            if convert { selected.is_zero() && path == chain.wrapped_native } else { path == selected }
        };
        if token_in == token_out || !matches(first,token_in,wrap) || !matches(last,token_out,unwrap) {
            return Err(anyhow!("Route currencies do not match selected tokens"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuoteCandidate {
    pub protocol: String,
    pub route_label: String,
    pub amount_out_raw: String,
    pub gas_estimate: Option<u64>,
    pub fee_pips: Option<u32>,
    pub fee_is_dynamic: bool,
    pub pool_id: Option<String>,
    pub hooks: Option<String>,
    pub direct_route: DirectRouteSpec,
}

#[derive(Debug, Clone, Serialize)]
pub struct OnchainQuoteResult {
    pub best: QuoteCandidate,
    pub candidates: Vec<QuoteCandidate>,
    pub universal_router: String,
    pub permit2: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PermitSingleSigned {
    pub token: String,
    pub amount: String,
    pub expiration: u64,
    pub nonce: u64,
    pub spender: String,
    pub sig_deadline: u64,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApprovalTxData {
    pub to: String,
    pub data: String,
    pub value: String,
    pub chain_id: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct OnchainApprovalState {
    pub chain_id: u64,
    pub token_in: String,
    pub is_native: bool,
    pub balance_raw: String,
    pub erc20_allowance_permit2_raw: String,
    pub needs_erc20_approval: bool,
    pub erc20_approval_tx: Option<ApprovalTxData>,
    pub permit2_allowance_raw: String,
    pub permit2_expiration: u64,
    pub permit2_nonce: u64,
    pub needs_permit2_signature: bool,
    pub permit_data: Option<Value>,
    pub permit2: String,
    pub universal_router: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct EncodedSwapTx {
    pub to: String,
    pub data: String,
    pub value: String,
    pub chain_id: u64,
    pub gas_limit: Option<String>,
    pub commands_hex: String,
    pub protocol_label: String,
    pub universal_router_version: String,
}

fn format_fee_label(fee_pips: u32, is_dynamic: bool) -> String {
    let pct = fee_pips as f64 / 10_000.0;
    let formatted = if pct == 0.0 {
        "0%".to_string()
    } else if pct >= 0.01 {
        let s = format!("{pct:.4}");
        format!("{}%", s.trim_end_matches('0').trim_end_matches('.'))
    } else {
        format!("{pct:.4}%")
    };
    if is_dynamic {
        format!("Dynamic ({formatted})")
    } else {
        formatted
    }
}

fn is_uniswap_dex(dex_id: &str) -> bool {
    let lower = dex_id.to_ascii_lowercase();
    lower == "uniswap" || lower.starts_with("uniswap-") || lower.starts_with("uniswap_")
}

async fn eth_call_raw(
    rpc: &ErpcClient,
    chain_id: u64,
    to: Address,
    calldata: &[u8],
) -> Result<Bytes> {
    let hex_data = format!("0x{}", hex::encode(calldata));
    let val = rpc
        .call(
            chain_id,
            "eth_call",
            json!([
                { "to": format!("{to:#x}"), "data": hex_data },
                "latest"
            ]),
        )
        .await?;
    let s = val
        .as_str()
        .ok_or_else(|| anyhow!("Unexpected eth_call response type"))?;
    let raw = hex::decode(s.strip_prefix("0x").unwrap_or(s))?;
    Ok(Bytes::from(raw))
}

fn encode_v3_path(tokens: &[Address], fees: &[u32]) -> Result<Bytes> {
    if tokens.len() < 2 || tokens.len() != fees.len() + 1 {
        return Err(anyhow!("Invalid Uniswap v3 path dimensions"));
    }
    let mut out = Vec::with_capacity(tokens.len() * 20 + fees.len() * 3);
    out.extend_from_slice(tokens[0].as_slice());
    for (i, &fee) in fees.iter().enumerate() {
        let b = fee.to_be_bytes();
        out.extend_from_slice(&b[1..4]); // uint24 big-endian
        out.extend_from_slice(tokens[i + 1].as_slice());
    }
    Ok(Bytes::from(out))
}

async fn resolve_v4_pool_keys(
    rpc: &ErpcClient,
    cfg: &UniswapChainConfig,
    pool_ids: &[B256],
) -> Result<Vec<(B256, PoolKey, u32, bool)>> {
    if pool_ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut calls = Vec::with_capacity(pool_ids.len() * 2);
    for &pool_id in pool_ids {
        calls.push(Call3 {
            target: cfg.v4_state_view,
            allowFailure: true,
            callData: getSlot0Call { poolId: pool_id }.abi_encode().into(),
        });
        calls.push(Call3 {
            target: cfg.v4_position_manager,
            allowFailure: true,
            callData: poolKeysCall {
                poolId: FixedBytes::from_slice(&pool_id[..25]),
            }
            .abi_encode()
            .into(),
        });
    }

    let mc = execute_multicall3(rpc, cfg.chain_id, calls).await?;
    let mut resolved = Vec::new();
    for (idx, &pool_id) in pool_ids.iter().enumerate() {
        let parsed = (|| {
            let slot_res = mc.get(idx * 2).filter(|r| r.success)?;
            let key_res = mc.get(idx * 2 + 1).filter(|r| r.success)?;
            let slot = getSlot0Call::abi_decode_returns(&slot_res.returnData).ok()?;
            let key = poolKeysCall::abi_decode_returns(&key_res.returnData).ok()?;
            if key.tickSpacing.is_zero()
                || slot.sqrtPriceX96.is_zero()
                || keccak256(key.abi_encode()) != pool_id
            {
                return None;
            }
            let mode = key.fee.to::<u32>();
            let lp_fee = slot.lpFee.to::<u32>();
            let is_dynamic = mode == V4_DYNAMIC_FEE_FLAG;
            if lp_fee > 1_000_000 || (!is_dynamic && lp_fee != mode) {
                return None;
            }
            Some((pool_id, key, lp_fee, is_dynamic))
        })();
        if let Some(item) = parsed {
            resolved.push(item);
        }
    }
    Ok(resolved)
}

enum QuoteProbeKind {
    V4Single {
        pool_id: B256,
        key: PoolKey,
        lp_fee: u32,
        fee_is_dynamic: bool,
        zero_for_one: bool,
        wrap_input: bool,
        unwrap_output: bool,
    },
    V3Single {
        eff_in: Address,
        eff_out: Address,
        fee: u32,
        wrap_input: bool,
        unwrap_output: bool,
    },
    V3TwoHop {
        eff_in: Address,
        mid: Address,
        mid_label: &'static str,
        eff_out: Address,
        fee1: u32,
        fee2: u32,
        wrap_input: bool,
        unwrap_output: bool,
    },
    V2Path {
        path: Vec<Address>,
        via_label: Option<&'static str>,
        wrap_input: bool,
        unwrap_output: bool,
    },
}

struct QuoteProbe {
    call: Call3,
    kind: QuoteProbeKind,
}

fn build_v4_probe(
    cfg: &UniswapChainConfig,
    pool_id: B256,
    key: PoolKey,
    lp_fee: u32,
    fee_is_dynamic: bool,
    token_in: Address,
    token_out: Address,
    amount_in: U256,
) -> Option<QuoteProbe> {
    let amount_in_u128 = u128::try_from(amount_in).ok()?;
    let input_is_native = token_in.is_zero();
    let output_is_native = token_out.is_zero();

    // Match direct native (address(0)) OR wrapped native (WETH/WBNB) pools
    let matches_in = |curr: Address| -> Option<bool> {
        if curr == token_in {
            Some(false)
        } else if input_is_native && curr == cfg.wrapped_native {
            Some(true)
        } else {
            None
        }
    };
    let matches_out = |curr: Address| -> Option<bool> {
        if curr == token_out {
            Some(false)
        } else if output_is_native && curr == cfg.wrapped_native {
            Some(true)
        } else {
            None
        }
    };

    let (zero_for_one, wrap_input, unwrap_output) =
        if let (Some(w_in), Some(u_out)) = (matches_in(key.currency0), matches_out(key.currency1)) {
            (true, w_in, u_out)
        } else if let (Some(w_in), Some(u_out)) =
            (matches_in(key.currency1), matches_out(key.currency0))
        {
            (false, w_in, u_out)
        } else {
            return None;
        };

    let call = quoteExactInputSingle_0Call {
        params: QuoteExactSingleParams {
            poolKey: key.clone(),
            zeroForOne: zero_for_one,
            exactAmount: amount_in_u128,
            hookData: Bytes::new(),
        },
    };
    Some(QuoteProbe {
        call: Call3 {
            target: cfg.v4_quoter,
            allowFailure: true,
            callData: call.abi_encode().into(),
        },
        kind: QuoteProbeKind::V4Single {
            pool_id,
            key,
            lp_fee,
            fee_is_dynamic,
            zero_for_one,
            wrap_input,
            unwrap_output,
        },
    })
}

fn build_v3_single_probe(
    cfg: &UniswapChainConfig,
    eff_in: Address,
    eff_out: Address,
    fee: u32,
    amount_in: U256,
    wrap_input: bool,
    unwrap_output: bool,
) -> Option<QuoteProbe> {
    let fee_u24 = U24::try_from(fee).ok()?;
    let call = quoteExactInputSingle_1Call {
        params: QuoteExactInputSingleParamsV3 {
            tokenIn: eff_in,
            tokenOut: eff_out,
            amountIn: amount_in,
            fee: fee_u24,
            sqrtPriceLimitX96: U160::ZERO,
        },
    };
    Some(QuoteProbe {
        call: Call3 {
            target: cfg.v3_quoter_v2,
            allowFailure: true,
            callData: call.abi_encode().into(),
        },
        kind: QuoteProbeKind::V3Single {
            eff_in,
            eff_out,
            fee,
            wrap_input,
            unwrap_output,
        },
    })
}

fn build_v3_two_hop_probe(
    cfg: &UniswapChainConfig,
    eff_in: Address,
    mid: Address,
    mid_label: &'static str,
    eff_out: Address,
    fee1: u32,
    fee2: u32,
    amount_in: U256,
    wrap_input: bool,
    unwrap_output: bool,
) -> Option<QuoteProbe> {
    let path = encode_v3_path(&[eff_in, mid, eff_out], &[fee1, fee2]).ok()?;
    let call = quoteExactInputCall {
        path,
        amountIn: amount_in,
    };
    Some(QuoteProbe {
        call: Call3 {
            target: cfg.v3_quoter_v2,
            allowFailure: true,
            callData: call.abi_encode().into(),
        },
        kind: QuoteProbeKind::V3TwoHop {
            eff_in,
            mid,
            mid_label,
            eff_out,
            fee1,
            fee2,
            wrap_input,
            unwrap_output,
        },
    })
}

fn build_v2_path_probe(
    cfg: &UniswapChainConfig,
    path: Vec<Address>,
    via_label: Option<&'static str>,
    amount_in: U256,
    wrap_input: bool,
    unwrap_output: bool,
) -> QuoteProbe {
    let call = getAmountsOutCall {
        amountIn: amount_in,
        path: path.clone(),
    };
    QuoteProbe {
        call: Call3 {
            target: cfg.v2_router_02,
            allowFailure: true,
            callData: call.abi_encode().into(),
        },
        kind: QuoteProbeKind::V2Path {
            path,
            via_label,
            wrap_input,
            unwrap_output,
        },
    }
}

fn decode_probe_result(kind: &QuoteProbeKind, raw: &[u8]) -> Option<QuoteCandidate> {
    match kind {
        QuoteProbeKind::V4Single {
            pool_id,
            key,
            lp_fee,
            fee_is_dynamic,
            zero_for_one,
            wrap_input,
            unwrap_output,
        } => {
            let ret = quoteExactInputSingle_0Call::abi_decode_returns(raw).ok()?;
            if ret.amountOut.is_zero() {
                return None;
            }
            let pool_id_hex = format!("{pool_id:#x}");
            let hooks_hex = format!("{:#x}", key.hooks);
            let has_hooks = !key.hooks.is_zero();
            let label = format!(
                "Uniswap v4 · {}{}",
                format_fee_label(*lp_fee, *fee_is_dynamic),
                if has_hooks { " · Hooked" } else { "" }
            );
            Some(QuoteCandidate {
                protocol: "uniswap_v4".to_string(),
                route_label: label,
                amount_out_raw: ret.amountOut.to_string(),
                gas_estimate: u64::try_from(ret.gasEstimate).ok(),
                fee_pips: Some(*lp_fee),
                fee_is_dynamic: *fee_is_dynamic,
                pool_id: Some(pool_id_hex.clone()),
                hooks: has_hooks.then_some(hooks_hex.clone()),
                direct_route: DirectRouteSpec::V4Single {
                    pool_id: pool_id_hex,
                    pool_key: V4PoolKeyDto {
                        currency0: format!("{:#x}", key.currency0),
                        currency1: format!("{:#x}", key.currency1),
                        fee: key.fee.to::<u32>(),
                        tick_spacing: key.tickSpacing.as_i32(),
                        hooks: hooks_hex,
                    },
                    zero_for_one: *zero_for_one,
                    lp_fee_pips: *lp_fee,
                    fee_is_dynamic: *fee_is_dynamic,
                    wrap_input: *wrap_input,
                    unwrap_output: *unwrap_output,
                },
            })
        }
        QuoteProbeKind::V3Single {
            eff_in,
            eff_out,
            fee,
            wrap_input,
            unwrap_output,
        } => {
            let ret = quoteExactInputSingle_1Call::abi_decode_returns(raw).ok()?;
            if ret.amountOut.is_zero() {
                return None;
            }
            Some(QuoteCandidate {
                protocol: "uniswap_v3".to_string(),
                route_label: format!("Uniswap v3 · {}", format_fee_label(*fee, false)),
                amount_out_raw: ret.amountOut.to_string(),
                gas_estimate: u64::try_from(ret.gasEstimate).ok(),
                fee_pips: Some(*fee),
                fee_is_dynamic: false,
                pool_id: None,
                hooks: None,
                direct_route: DirectRouteSpec::V3Path {
                    path_tokens: vec![format!("{eff_in:#x}"), format!("{eff_out:#x}")],
                    path_fees: vec![*fee],
                    wrap_input: *wrap_input,
                    unwrap_output: *unwrap_output,
                },
            })
        }
        QuoteProbeKind::V3TwoHop {
            eff_in,
            mid,
            mid_label,
            eff_out,
            fee1,
            fee2,
            wrap_input,
            unwrap_output,
        } => {
            let ret = quoteExactInputCall::abi_decode_returns(raw).ok()?;
            if ret.amountOut.is_zero() {
                return None;
            }
            Some(QuoteCandidate {
                protocol: "uniswap_v3".to_string(),
                route_label: format!(
                    "Uniswap v3 2-hop via {mid_label} ({} + {})",
                    format_fee_label(*fee1, false),
                    format_fee_label(*fee2, false)
                ),
                amount_out_raw: ret.amountOut.to_string(),
                gas_estimate: u64::try_from(ret.gasEstimate).ok(),
                fee_pips: Some(fee1.saturating_add(*fee2)),
                fee_is_dynamic: false,
                pool_id: None,
                hooks: None,
                direct_route: DirectRouteSpec::V3Path {
                    path_tokens: vec![
                        format!("{eff_in:#x}"),
                        format!("{mid:#x}"),
                        format!("{eff_out:#x}"),
                    ],
                    path_fees: vec![*fee1, *fee2],
                    wrap_input: *wrap_input,
                    unwrap_output: *unwrap_output,
                },
            })
        }
        QuoteProbeKind::V2Path {
            path,
            via_label,
            wrap_input,
            unwrap_output,
        } => {
            let amounts = getAmountsOutCall::abi_decode_returns(raw).ok()?;
            let out = *amounts.last()?;
            if out.is_zero() {
                return None;
            }
            let label = match via_label {
                Some(mid) => format!("Uniswap v2 2-hop via {mid} · 0.3%"),
                None => "Uniswap v2 · 0.3%".to_string(),
            };
            Some(QuoteCandidate {
                protocol: "uniswap_v2".to_string(),
                route_label: label,
                amount_out_raw: out.to_string(),
                gas_estimate: Some(if path.len() > 2 { 185_000 } else { 130_000 }),
                fee_pips: Some(3000),
                fee_is_dynamic: false,
                pool_id: None,
                hooks: None,
                direct_route: DirectRouteSpec::V2Path {
                    path_tokens: path.iter().map(|a| format!("{a:#x}")).collect(),
                    wrap_input: *wrap_input,
                    unwrap_output: *unwrap_output,
                },
            })
        }
    }
}

async fn execute_single_probe(
    rpc: &ErpcClient,
    chain_id: u64,
    probe: QuoteProbe,
) -> Option<QuoteCandidate> {
    let raw = eth_call_raw(rpc, chain_id, probe.call.target, probe.call.callData.as_ref())
        .await
        .ok()?;
    decode_probe_result(&probe.kind, &raw)
}

async fn execute_quote_probes(
    rpc: &ErpcClient,
    chain_id: u64,
    probes: Vec<QuoteProbe>,
) -> Vec<QuoteCandidate> {
    if probes.is_empty() {
        return Vec::new();
    }

    let calls: Vec<Call3> = probes.iter().map(|p| p.call.clone()).collect();
    match execute_multicall3(rpc, chain_id, calls).await {
        Ok(results) if results.len() == probes.len() => probes
            .iter()
            .zip(results.iter())
            .filter_map(|(probe, res)| {
                if !res.success {
                    return None;
                }
                decode_probe_result(&probe.kind, res.returnData.as_ref())
            })
            .collect(),
        Ok(_) | Err(_) => {
            tracing::warn!(
                chain_id,
                count = probes.len(),
                "Multicall3 quote batch failed; falling back to concurrent eth_call probes"
            );
            let mut tasks = Vec::with_capacity(probes.len());
            for probe in probes {
                let rpc_c = rpc.clone();
                tasks.push(tokio::spawn(async move {
                    execute_single_probe(&rpc_c, chain_id, probe).await
                }));
            }
            let mut out = Vec::new();
            for handle in tasks {
                if let Ok(Some(cand)) = handle.await {
                    out.push(cand);
                }
            }
            out
        }
    }
}

async fn quote_v3_single(
    rpc: &ErpcClient,
    cfg: &UniswapChainConfig,
    eff_in: Address,
    eff_out: Address,
    fee: u32,
    amount_in: U256,
    wrap_input: bool,
    unwrap_output: bool,
) -> Option<QuoteCandidate> {
    let probe = build_v3_single_probe(cfg, eff_in, eff_out, fee, amount_in, wrap_input, unwrap_output)?;
    execute_single_probe(rpc, cfg.chain_id, probe).await
}

async fn quote_v2_path(
    rpc: &ErpcClient,
    cfg: &UniswapChainConfig,
    path: Vec<Address>,
    via_label: Option<&'static str>,
    amount_in: U256,
    wrap_input: bool,
    unwrap_output: bool,
) -> Option<QuoteCandidate> {
    let probe = build_v2_path_probe(cfg, path, via_label, amount_in, wrap_input, unwrap_output);
    execute_single_probe(rpc, cfg.chain_id, probe).await
}

/// Quotes across all discovered Uniswap v4 pools (PositionManager.poolKeys + StateView + V4Quoter),
/// Uniswap v3 pools (QuoterV2 single-hop + 2-hop), and Uniswap v2 pairs (Router02.getAmountsOut),
/// returning the highest-output quote and all evaluated candidates.
pub async fn quote_best_onchain(
    rpc: &ErpcClient,
    chain_id: u64,
    token_in: Address,
    token_out: Address,
    amount_in: U256,
    observed_pools: &[ObservedUniswapPool],
    forced_pool_id: Option<&str>,
) -> Result<OnchainQuoteResult> {
    if amount_in.is_zero() {
        return Err(anyhow!("Amount must be greater than zero"));
    }
    if token_in == token_out {
        return Err(anyhow!("Input and output tokens must be different"));
    }
    let cfg = uniswap_chain_config(chain_id)
        .ok_or_else(|| anyhow!("Uniswap swaps are not supported on chain ID {chain_id}"))?;

    let wrap_input = token_in.is_zero();
    let unwrap_output = token_out.is_zero();
    let eff_in = if wrap_input {
        cfg.wrapped_native
    } else {
        token_in
    };
    let eff_out = if unwrap_output {
        cfg.wrapped_native
    } else {
        token_out
    };

    // A v2/v3 address names one factory pool. Never run the best-route
    // search for an address pin, even if its quote fails.
    if let Some(pin) = forced_pool_id.filter(|id| B256::from_str(id.trim()).is_err()) {
        let address = Address::from_str(pin.trim())?;
        if address.is_zero() {
            return Err(anyhow!("Invalid pinned pool address"));
        }
        let pair = getPairCall { tokenA: eff_in, tokenB: eff_out };
        let v2_pair = eth_call_raw(rpc, chain_id, cfg.v2_factory, &pair.abi_encode()).await
            .ok().and_then(|bytes| getPairCall::abi_decode_returns(&bytes).ok());
        let candidate = if v2_pair == Some(address) {
            quote_v2_path(rpc, &cfg, vec![eff_in, eff_out], None, amount_in, wrap_input, unwrap_output).await
        } else {
            let raw = eth_call_raw(rpc, chain_id, address, &feeCall {}.abi_encode()).await?;
            let fee = feeCall::abi_decode_returns(&raw)?;
            let pool = getPoolCall { tokenA: eff_in, tokenB: eff_out, fee };
            let raw = eth_call_raw(rpc, chain_id, cfg.v3_factory, &pool.abi_encode()).await?;
            if getPoolCall::abi_decode_returns(&raw)? != address {
                return Err(anyhow!("Pinned pool does not match the selected tokens and factory"));
            }
            quote_v3_single(rpc, &cfg, eff_in, eff_out, fee.to::<u32>(), amount_in, wrap_input, unwrap_output).await
        };
        let mut best = candidate.ok_or_else(|| anyhow!("Pinned pool returned no quote"))?;
        best.pool_id = Some(format!("{address:#x}"));
        return Ok(OnchainQuoteResult {
            candidates: vec![best.clone()], best,
            universal_router: format!("{:#x}", cfg.universal_router),
            permit2: format!("{:#x}", cfg.permit2),
        });
    }

    // 1. Collect candidate Uniswap v4 poolIds (32-byte pool hashes) from DB + optional forced pool
    let mut v4_pool_ids = Vec::new();
    let mut seen_v4 = HashSet::new();
    let mut observed_v3_fees = HashSet::new();

    if let Some(forced) = forced_pool_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(pid) = B256::from_str(forced) {
            if seen_v4.insert(pid) {
                v4_pool_ids.push(pid);
            }
        }
    }

    for pool in observed_pools {
        if !is_uniswap_dex(&pool.dex_id) {
            continue;
        }
        let addr_clean = pool.pair_address.trim();
        if let Some(forced) = forced_pool_id.map(str::trim).filter(|s| !s.is_empty()) {
            if !addr_clean.eq_ignore_ascii_case(forced) {
                continue;
            }
        }
        if let Ok(pid) = B256::from_str(addr_clean) {
            if seen_v4.insert(pid) {
                v4_pool_ids.push(pid);
            }
        } else if let Some(fee) = pool.fee_pips.filter(|&f| f > 0 && f <= 1_000_000) {
            observed_v3_fees.insert(fee as u32);
        }
    }

    let forced_is_v4 = forced_pool_id
        .map(str::trim)
        .is_some_and(|s| B256::from_str(s).is_ok());

    // 2. Resolve V4 PoolKeys on-chain via Multicall3(StateView.getSlot0 + PositionManager.poolKeys)
    let resolved_v4 = resolve_v4_pool_keys(rpc, &cfg, &v4_pool_ids)
        .await
        .unwrap_or_default();

    // 3. Batch V4, V3, and V2 quote probes into a single Multicall3.aggregate3 call
    //    (with automatic fallback to concurrent eth_call probes if a node rejects the batch)
    let mut probes: Vec<QuoteProbe> = Vec::new();

    for (pid, key, lp_fee, is_dyn) in resolved_v4 {
        if let Some(probe) = build_v4_probe(
            &cfg, pid, key, lp_fee, is_dyn, token_in, token_out, amount_in,
        ) {
            probes.push(probe);
        }
    }

    if !forced_is_v4 {
        // V3 single-hop across standard tiers + observed fees
        let mut v3_fees: Vec<u32> = vec![100, 500, 3000, 10000];
        for fee in observed_v3_fees {
            if !v3_fees.contains(&fee) {
                v3_fees.push(fee);
            }
        }
        for fee in v3_fees {
            if let Some(probe) = build_v3_single_probe(
                &cfg,
                eff_in,
                eff_out,
                fee,
                amount_in,
                wrap_input,
                unwrap_output,
            ) {
                probes.push(probe);
            }
        }

        // V3 2-hop via wrapped native or canonical stablecoin when neither side is that intermediary
        let intermediates = [
            (cfg.wrapped_native, cfg.native_symbol),
            (cfg.canonical_stable_address, cfg.canonical_stable_symbol),
        ];
        for (mid, mid_label) in intermediates {
            if mid != eff_in && mid != eff_out {
                for &(f1, f2) in &[(500, 500), (500, 3000), (3000, 500), (3000, 3000)] {
                    if let Some(probe) = build_v3_two_hop_probe(
                        &cfg,
                        eff_in,
                        mid,
                        mid_label,
                        eff_out,
                        f1,
                        f2,
                        amount_in,
                        wrap_input,
                        unwrap_output,
                    ) {
                        probes.push(probe);
                    }
                }
            }
        }

        // V2 direct & 2-hop via wrapped native
        probes.push(build_v2_path_probe(
            &cfg,
            vec![eff_in, eff_out],
            None,
            amount_in,
            wrap_input,
            unwrap_output,
        ));
        if cfg.wrapped_native != eff_in && cfg.wrapped_native != eff_out {
            probes.push(build_v2_path_probe(
                &cfg,
                vec![eff_in, cfg.wrapped_native, eff_out],
                Some(cfg.native_symbol),
                amount_in,
                wrap_input,
                unwrap_output,
            ));
        }
    }

    let mut candidates = execute_quote_probes(rpc, cfg.chain_id, probes).await;

    // Sort highest output first
    candidates.sort_by(|a, b| {
        let oa = U256::from_str(&a.amount_out_raw).unwrap_or(U256::ZERO);
        let ob = U256::from_str(&b.amount_out_raw).unwrap_or(U256::ZERO);
        ob.cmp(&oa)
    });

    let best = candidates.first().cloned().ok_or_else(|| {
        anyhow!(
            "No active Uniswap v4, v3, or v2 liquidity pool returned a valid quote for this pair on {}",
            cfg.chain_name
        )
    })?;

    Ok(OnchainQuoteResult {
        best,
        candidates,
        universal_router: format!("{:#x}", cfg.universal_router),
        permit2: format!("{:#x}", cfg.permit2),
    })
}

/// Checks ERC-20 balance, ERC-20 allowance to Permit2, and Permit2 allowance to UniversalRouter
/// via Multicall3, and builds the exact ERC-20 approve tx or EIP-712 PermitSingle typed data.
pub async fn check_onchain_approvals(
    rpc: &ErpcClient,
    chain_id: u64,
    wallet: Address,
    token_in: Address,
    amount_in: U256,
) -> Result<OnchainApprovalState> {
    let cfg = uniswap_chain_config(chain_id)
        .ok_or_else(|| anyhow!("Unsupported Uniswap chain ID {chain_id}"))?;

    if token_in.is_zero() {
        let bal_val = rpc
            .call(
                chain_id,
                "eth_getBalance",
                json!([format!("{wallet:#x}"), "latest"]),
            )
            .await?;
        let bal_str = bal_val.as_str().unwrap_or("0x0");
        let bal = U256::from_str_radix(bal_str.strip_prefix("0x").unwrap_or(bal_str), 16)
            .unwrap_or(U256::ZERO);
        return Ok(OnchainApprovalState {
            chain_id,
            token_in: format!("{token_in:#x}"),
            is_native: true,
            balance_raw: bal.to_string(),
            erc20_allowance_permit2_raw: U256::MAX.to_string(),
            needs_erc20_approval: false,
            erc20_approval_tx: None,
            permit2_allowance_raw: U256::MAX.to_string(),
            permit2_expiration: u64::MAX,
            permit2_nonce: 0,
            needs_permit2_signature: false,
            permit_data: None,
            permit2: format!("{:#x}", cfg.permit2),
            universal_router: format!("{:#x}", cfg.universal_router),
        });
    }

    if amount_in > U256::from(U160::MAX) {
        return Err(anyhow!("ERC-20 swap amount exceeds Permit2 uint160 maximum"));
    }

    let calls = vec![
        Call3 {
            target: token_in,
            allowFailure: true,
            callData: balanceOfCall { account: wallet }.abi_encode().into(),
        },
        Call3 {
            target: token_in,
            allowFailure: true,
            callData: allowance_0Call {
                owner: wallet,
                spender: cfg.permit2,
            }
            .abi_encode()
            .into(),
        },
        Call3 {
            target: cfg.permit2,
            allowFailure: true,
            callData: allowance_1Call {
                user: wallet,
                token: token_in,
                spender: cfg.universal_router,
            }
            .abi_encode()
            .into(),
        },
    ];

    let mc = execute_multicall3(rpc, chain_id, calls).await?;

    let balance = mc
        .first()
        .filter(|r| r.success)
        .and_then(|r| balanceOfCall::abi_decode_returns(&r.returnData).ok())
        .unwrap_or(U256::ZERO);

    let erc20_allowance = mc
        .get(1)
        .filter(|r| r.success)
        .and_then(|r| allowance_0Call::abi_decode_returns(&r.returnData).ok())
        .ok_or_else(|| anyhow!("ERC-20 allowance unavailable"))?;

    let (p2_amount, p2_expiration, p2_nonce) = mc
        .get(2)
        .filter(|r| r.success)
        .and_then(|r| allowance_1Call::abi_decode_returns(&r.returnData).ok())
        .map(|ret| {
            (
                U256::from(ret.amount),
                ret.expiration.to::<u64>(),
                ret.nonce.to::<u64>(),
            )
        })
        .ok_or_else(|| anyhow!("Permit2 allowance unavailable"))?;

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    let needs_erc20_approval = erc20_allowance < amount_in;
    let erc20_approval_tx = needs_erc20_approval.then(|| {
        let calldata = approveCall {
            spender: cfg.permit2,
            amount: if erc20_allowance.is_zero() { amount_in } else { U256::ZERO },
        }
        .abi_encode();
        ApprovalTxData {
            to: format!("{token_in:#x}"),
            data: format!("0x{}", hex::encode(calldata)),
            value: "0".to_string(),
            chain_id,
        }
    });

    // Need Permit2 signature if allowance is below amount_in or expires within 5 minutes
    let needs_permit2_signature = p2_amount < amount_in || p2_expiration <= now_secs + 300;
    let permit_data = needs_permit2_signature.then(|| {
        build_permit2_typed_data(
            chain_id,
            cfg.permit2,
            token_in,
            cfg.universal_router,
            p2_nonce,
            now_secs,
            amount_in,
        )
    });

    Ok(OnchainApprovalState {
        chain_id,
        token_in: format!("{token_in:#x}"),
        is_native: false,
        balance_raw: balance.to_string(),
        erc20_allowance_permit2_raw: erc20_allowance.to_string(),
        needs_erc20_approval,
        erc20_approval_tx,
        permit2_allowance_raw: p2_amount.to_string(),
        permit2_expiration: p2_expiration,
        permit2_nonce: p2_nonce,
        needs_permit2_signature,
        permit_data,
        permit2: format!("{:#x}", cfg.permit2),
        universal_router: format!("{:#x}", cfg.universal_router),
    })
}

mod permit2_allowance {
    alloy_sol_types::sol! {
        function approve(address token, address spender, uint160 amount, uint48 expiration) external;
    }
}

/// Encodes a non-custodial exact-amount Permit2 `IAllowanceTransfer.approve(token, spender, amount, expiration)`
/// transaction so autonomous agents can authorize UniversalRouter directly without manual ABI re-encoding.
pub fn build_permit2_approve_tx(
    chain_id: u64,
    token: Address,
    spender: Address,
    amount: U256,
    expiration: u64,
) -> Result<ApprovalTxData> {
    let cfg = uniswap_chain_config(chain_id)
        .ok_or_else(|| anyhow!("Unsupported Uniswap chain ID {chain_id}"))?;
    if token.is_zero() {
        return Err(anyhow!("Native assets do not require Permit2 approval"));
    }
    if amount.is_zero() || amount > U256::from(U160::MAX) {
        return Err(anyhow!("Permit2 approve amount must be in 1..=uint160::MAX"));
    }
    let amount_u160 = U160::from_be_slice(&amount.to_be_bytes::<32>()[12..32]);
    let exp_u48 = U48::try_from(expiration)
        .map_err(|_| anyhow!("Permit2 expiration exceeds uint48::MAX"))?;
    let calldata = permit2_allowance::approveCall {
        token,
        spender,
        amount: amount_u160,
        expiration: exp_u48,
    }
    .abi_encode();

    Ok(ApprovalTxData {
        to: format!("{:#x}", cfg.permit2),
        data: format!("0x{}", hex::encode(calldata)),
        value: "0".to_string(),
        chain_id,
    })
}

/// Builds canonical EIP-712 typed data for Permit2 `PermitSingle` (IAllowanceTransfer).
pub fn build_permit2_typed_data(
    chain_id: u64,
    permit2: Address,
    token: Address,
    spender: Address,
    nonce: u64,
    now_secs: u64,
    amount: U256,
) -> Value {
    let expiration = now_secs.saturating_add(20 * 60);
    let sig_deadline = expiration;

    json!({
        "domain": {
            "name": "Permit2",
            "chainId": chain_id,
            "verifyingContract": format!("{permit2:#x}"),
        },
        "types": {
            "PermitSingle": [
                { "name": "details", "type": "PermitDetails" },
                { "name": "spender", "type": "address" },
                { "name": "sigDeadline", "type": "uint256" },
            ],
            "PermitDetails": [
                { "name": "token", "type": "address" },
                { "name": "amount", "type": "uint160" },
                { "name": "expiration", "type": "uint48" },
                { "name": "nonce", "type": "uint48" },
            ],
        },
        "primaryType": "PermitSingle",
        "values": {
            "details": {
                "token": format!("{token:#x}"),
                "amount": amount.to_string(),
                "expiration": expiration,
                "nonce": nonce,
            },
            "spender": format!("{spender:#x}"),
            "sigDeadline": sig_deadline,
        }
    })
}

/// Encodes an executable Uniswap Universal Router v2.1.2 `execute(commands, inputs, deadline)` transaction.
///
/// Supports optional native interface fee collection (`fee`):
/// - `FeeSide::Input`: skims `amount_in * bps / 10_000` via `TRANSFER` (`0x05`, native ETH/BNB) or
///   `PERMIT2_TRANSFER_FROM` (`0x02`, ERC-20) and routes the remaining `swap_amount_in` into the pool.
/// - `FeeSide::Output`: skims `bps / 10_000` of swap output via native v4 `TAKE_PORTION` (`0x10`)
///   or Universal Router `PAY_PORTION` (`0x06`) + `SWEEP` (`0x04`).
///
/// Verified against `Uniswap/universal-router@2.1.2` (`Dispatcher.sol`, `Payments.sol`) and
/// `Uniswap/v4-periphery@545a5d2a` (`IV4Router.sol`, `V4Router.sol`, `CalldataDecoder.sol`).
pub fn build_universal_router_tx(
    chain_id: u64,
    route: &DirectRouteSpec,
    amount_in: U256,
    min_amount_out: U256,
    deadline: u64,
    permit2_sig: Option<&PermitSingleSigned>,
    fee: Option<&SwapFeeDirective>,
) -> Result<EncodedSwapTx> {
    let cfg = uniswap_chain_config(chain_id)
        .ok_or_else(|| anyhow!("Unsupported Uniswap chain ID {chain_id}"))?;

    let mut commands: Vec<u8> = Vec::new();
    let mut inputs: Vec<Bytes> = Vec::new();
    let mut tx_value = U256::ZERO;

    // Optional Permit2 gasless signature command (0x0a)
    if let Some(p) = permit2_sig {
        let token = Address::from_str(&p.token)?;
        let spender = Address::from_str(&p.spender)?;
        let amount_u160 = U160::from_str(&p.amount)
            .map_err(|_| anyhow!("Invalid Permit2 uint160 amount"))?;
        let expiration = U48::try_from(p.expiration)
            .map_err(|_| anyhow!("Invalid Permit2 uint48 expiration"))?;
        let nonce =
            U48::try_from(p.nonce).map_err(|_| anyhow!("Invalid Permit2 uint48 nonce"))?;
        let sig_bytes = hex::decode(p.signature.strip_prefix("0x").unwrap_or(&p.signature))
            .map_err(|_| anyhow!("Invalid Permit2 hex signature"))?;

        let permit_single = PermitSingle {
            details: PermitDetails {
                token,
                amount: amount_u160,
                expiration,
                nonce,
            },
            spender,
            sigDeadline: U256::from(p.sig_deadline),
        };

        commands.push(CMD_PERMIT2_PERMIT);
        inputs.push((permit_single, Bytes::from(sig_bytes)).abi_encode_params().into());
    }

    // Optional input-side fee collection (skims fee before swapping remainder)
    let mut swap_amount_in = amount_in;
    if let Some(f) = fee.filter(|f| f.side == FeeSide::Input && f.bps > 0 && !f.recipient.is_zero())
    {
        let fee_amount = compute_fee_bps(amount_in, f.bps);
        if !fee_amount.is_zero() && fee_amount < amount_in {
            swap_amount_in = amount_in - fee_amount;
            if f.fee_token.is_zero() {
                // Native ETH/BNB sent via msg.value; transfer fee portion directly to fee recipient
                tx_value = amount_in;
                commands.push(CMD_TRANSFER);
                inputs.push((Address::ZERO, f.recipient, fee_amount).abi_encode_params().into());
            } else {
                // ERC-20 input pulled directly from user via Permit2
                if fee_amount > U256::from(U160::MAX) {
                    return Err(anyhow!("Input fee amount exceeds uint160 max"));
                }
                let fee_u160 = U160::from_be_slice(&fee_amount.to_be_bytes::<32>()[12..32]);
                commands.push(CMD_PERMIT2_TRANSFER_FROM);
                inputs.push(
                    (f.fee_token, f.recipient, fee_u160)
                        .abi_encode_params()
                        .into(),
                );
            }
        }
    }

    let output_fee =
        fee.filter(|f| f.side == FeeSide::Output && f.bps > 0 && !f.recipient.is_zero());

    // Least gross output whose remainder after a floored fee meets the net minimum.
    // The final TAKE_ALL or SWEEP still independently enforces the wallet's net floor.
    let pool_minimum = if let Some(f) = output_fee.filter(|_| !min_amount_out.is_zero()) {
        let denom = U256::from(10_000u32.checked_sub(f.bps).filter(|v| *v > 0)
            .ok_or_else(|| anyhow!("Invalid output fee"))?);
        let bps = U256::from(f.bps);
        let previous = min_amount_out - U256::from(1u8);
        let extra = (previous / denom).checked_mul(bps)
            .and_then(|v| v.checked_add((previous % denom) * bps / denom))
            .ok_or_else(|| anyhow!("Output fee exceeds uint256"))?;
        min_amount_out.checked_add(extra).ok_or_else(|| anyhow!("Gross minimum exceeds uint256"))?
    } else {
        min_amount_out
    };

    let protocol_label = match route {
        DirectRouteSpec::V4Single {
            pool_key,
            zero_for_one,
            lp_fee_pips,
            fee_is_dynamic,
            wrap_input,
            unwrap_output,
            ..
        } => {
            let key = PoolKey {
                currency0: Address::from_str(&pool_key.currency0)?,
                currency1: Address::from_str(&pool_key.currency1)?,
                fee: U24::try_from(pool_key.fee)
                    .map_err(|_| anyhow!("Invalid v4 pool fee"))?,
                tickSpacing: I24::try_from(pool_key.tick_spacing)
                    .map_err(|_| anyhow!("Invalid v4 tickSpacing"))?,
                hooks: Address::from_str(&pool_key.hooks)?,
            };

            let currency_in = if *zero_for_one {
                key.currency0
            } else {
                key.currency1
            };
            let currency_out = if *zero_for_one {
                key.currency1
            } else {
                key.currency0
            };

            let swap_in_u128 = u128::try_from(swap_amount_in)
                .map_err(|_| anyhow!("Input amount exceeds uint128 max for Uniswap v4"))?;
            let min_out_u128 = u128::try_from(pool_minimum)
                .map_err(|_| anyhow!("Min output exceeds uint128 max for Uniswap v4"))?;

            if *wrap_input {
                if tx_value.is_zero() {
                    tx_value = amount_in;
                }
                commands.push(CMD_WRAP_ETH);
                inputs.push(
                    (ROUTER_ADDRESS_THIS, swap_amount_in)
                        .abi_encode_params()
                        .into(),
                );
            } else if currency_in.is_zero() && tx_value.is_zero() {
                // Native ETH v4 pool takes msg.value directly
                tx_value = amount_in;
            }

            let swap_params = ExactInputSingleParamsV4 {
                poolKey: key,
                zeroForOne: *zero_for_one,
                amountIn: swap_in_u128,
                amountOutMinimum: min_out_u128,
                minHopPriceX36: U256::ZERO,
                hookData: Bytes::new(),
            };

            // Build V4 actions sequence
            let mut v4_actions = vec![ACTION_SWAP_EXACT_IN_SINGLE];
            let mut v4_params: Vec<Bytes> = vec![swap_params.abi_encode().into()];

            if *wrap_input {
                // Router holds wrapped WETH -> settle OPEN_DELTA (0) with payerIsUser = false
                v4_actions.push(ACTION_SETTLE);
                v4_params.push(
                    (currency_in, U256::ZERO, false)
                        .abi_encode_params()
                        .into(),
                );
            } else {
                v4_actions.push(ACTION_SETTLE_ALL);
                v4_params.push((currency_in, swap_amount_in).abi_encode_params().into());
            }

            if *unwrap_output {
                // Take full output credit (OPEN_DELTA = 0) into UniversalRouter, then UNWRAP_WETH
                v4_actions.push(ACTION_TAKE);
                v4_params.push(
                    (currency_out, ROUTER_ADDRESS_THIS, U256::ZERO)
                        .abi_encode_params()
                        .into(),
                );
            } else if let Some(of) = output_fee {
                // Native Uniswap v4 TAKE_PORTION (0x10) sends bips/10_000 directly to fee recipient,
                // then TAKE_ALL (0x0f) transfers remaining credit to msgSender() enforcing net min_amount_out
                v4_actions.push(ACTION_TAKE_PORTION);
                v4_params.push(
                    (currency_out, of.recipient, U256::from(of.bps))
                        .abi_encode_params()
                        .into(),
                );
                v4_actions.push(ACTION_TAKE_ALL);
                v4_params.push((currency_out, min_amount_out).abi_encode_params().into());
            } else {
                v4_actions.push(ACTION_TAKE_ALL);
                v4_params.push((currency_out, min_amount_out).abi_encode_params().into());
            }

            commands.push(CMD_V4_SWAP);
            inputs.push(
                (Bytes::from(v4_actions), v4_params)
                    .abi_encode_params()
                    .into(),
            );

            if *unwrap_output {
                if let Some(of) = output_fee {
                    commands.push(CMD_UNWRAP_WETH);
                    inputs.push((ROUTER_ADDRESS_THIS, min_amount_out).abi_encode_params().into());
                    commands.push(CMD_PAY_PORTION);
                    inputs.push(
                        (Address::ZERO, of.recipient, U256::from(of.bps))
                            .abi_encode_params()
                            .into(),
                    );
                    commands.push(CMD_SWEEP);
                    inputs.push((Address::ZERO, ROUTER_MSG_SENDER, min_amount_out).abi_encode_params().into());
                } else {
                    commands.push(CMD_UNWRAP_WETH);
                    inputs.push((ROUTER_MSG_SENDER, min_amount_out).abi_encode_params().into());
                }
            }

            format!("Uniswap v4 ({})", format_fee_label(*lp_fee_pips, *fee_is_dynamic))
        }
        DirectRouteSpec::V3Path {
            path_tokens,
            path_fees,
            wrap_input,
            unwrap_output,
        } => {
            let tokens: Vec<Address> = path_tokens
                .iter()
                .map(|s| Address::from_str(s))
                .collect::<std::result::Result<_, _>>()?;
            let encoded_path = encode_v3_path(&tokens, path_fees)?;
            let final_out_token = *tokens.last().ok_or_else(|| anyhow!("Empty v3 path"))?;

            if *wrap_input {
                if tx_value.is_zero() {
                    tx_value = amount_in;
                }
                commands.push(CMD_WRAP_ETH);
                inputs.push(
                    (ROUTER_ADDRESS_THIS, swap_amount_in)
                        .abi_encode_params()
                        .into(),
                );
            }

            let route_to_router = *unwrap_output || output_fee.is_some();
            let recipient = if route_to_router {
                ROUTER_ADDRESS_THIS
            } else {
                ROUTER_MSG_SENDER
            };
            let payer_is_user = !*wrap_input;
            let empty_min_hop: Vec<U256> = Vec::new();

            commands.push(CMD_V3_SWAP_EXACT_IN);
            inputs.push(
                (
                    recipient,
                    swap_amount_in,
                    pool_minimum,
                    encoded_path,
                    payer_is_user,
                    empty_min_hop,
                )
                    .abi_encode_params()
                    .into(),
            );

            if *unwrap_output {
                if let Some(of) = output_fee {
                    commands.push(CMD_UNWRAP_WETH);
                    inputs.push((ROUTER_ADDRESS_THIS, min_amount_out).abi_encode_params().into());
                    commands.push(CMD_PAY_PORTION);
                    inputs.push(
                        (Address::ZERO, of.recipient, U256::from(of.bps))
                            .abi_encode_params()
                            .into(),
                    );
                    commands.push(CMD_SWEEP);
                    inputs.push((Address::ZERO, ROUTER_MSG_SENDER, min_amount_out).abi_encode_params().into());
                } else {
                    commands.push(CMD_UNWRAP_WETH);
                    inputs.push((ROUTER_MSG_SENDER, min_amount_out).abi_encode_params().into());
                }
            } else if let Some(of) = output_fee {
                commands.push(CMD_PAY_PORTION);
                inputs.push(
                    (final_out_token, of.recipient, U256::from(of.bps))
                        .abi_encode_params()
                        .into(),
                );
                commands.push(CMD_SWEEP);
                inputs.push(
                    (final_out_token, ROUTER_MSG_SENDER, min_amount_out)
                        .abi_encode_params()
                        .into(),
                );
            }

            format!("Uniswap v3 ({}-hop)", path_fees.len())
        }
        DirectRouteSpec::V2Path {
            path_tokens,
            wrap_input,
            unwrap_output,
        } => {
            let tokens: Vec<Address> = path_tokens
                .iter()
                .map(|s| Address::from_str(s))
                .collect::<std::result::Result<_, _>>()?;
            if tokens.len() < 2 {
                return Err(anyhow!("Invalid Uniswap v2 swap path"));
            }
            let final_out_token = *tokens.last().ok_or_else(|| anyhow!("Empty v2 path"))?;

            if *wrap_input {
                if tx_value.is_zero() {
                    tx_value = amount_in;
                }
                commands.push(CMD_WRAP_ETH);
                inputs.push(
                    (ROUTER_ADDRESS_THIS, swap_amount_in)
                        .abi_encode_params()
                        .into(),
                );
            }

            let route_to_router = *unwrap_output || output_fee.is_some();
            let recipient = if route_to_router {
                ROUTER_ADDRESS_THIS
            } else {
                ROUTER_MSG_SENDER
            };
            let payer_is_user = !*wrap_input;
            let empty_min_hop: Vec<U256> = Vec::new();

            commands.push(CMD_V2_SWAP_EXACT_IN);
            inputs.push(
                (
                    recipient,
                    swap_amount_in,
                    pool_minimum,
                    tokens,
                    payer_is_user,
                    empty_min_hop,
                )
                    .abi_encode_params()
                    .into(),
            );

            if *unwrap_output {
                if let Some(of) = output_fee {
                    commands.push(CMD_UNWRAP_WETH);
                    inputs.push((ROUTER_ADDRESS_THIS, min_amount_out).abi_encode_params().into());
                    commands.push(CMD_PAY_PORTION);
                    inputs.push(
                        (Address::ZERO, of.recipient, U256::from(of.bps))
                            .abi_encode_params()
                            .into(),
                    );
                    commands.push(CMD_SWEEP);
                    inputs.push((Address::ZERO, ROUTER_MSG_SENDER, min_amount_out).abi_encode_params().into());
                } else {
                    commands.push(CMD_UNWRAP_WETH);
                    inputs.push((ROUTER_MSG_SENDER, min_amount_out).abi_encode_params().into());
                }
            } else if let Some(of) = output_fee {
                commands.push(CMD_PAY_PORTION);
                inputs.push(
                    (final_out_token, of.recipient, U256::from(of.bps))
                        .abi_encode_params()
                        .into(),
                );
                commands.push(CMD_SWEEP);
                inputs.push(
                    (final_out_token, ROUTER_MSG_SENDER, min_amount_out)
                        .abi_encode_params()
                        .into(),
                );
            }

            "Uniswap v2".to_string()
        }
    };

    let commands_hex = format!("0x{}", hex::encode(&commands));
    let execute_calldata = executeCall {
        commands: Bytes::from(commands),
        inputs,
        deadline: U256::from(deadline),
    }
    .abi_encode();

    Ok(EncodedSwapTx {
        to: format!("{:#x}", cfg.universal_router),
        data: format!("0x{}", hex::encode(execute_calldata)),
        value: tx_value.to_string(),
        chain_id,
        gas_limit: None,
        commands_hex,
        protocol_label,
        universal_router_version: cfg.universal_router_version.to_string(),
    })
}

/// Computes `amount_out * (10_000 - slippage_bps) / 10_000`.
pub fn apply_slippage_bps(amount_out: U256, slippage_bps: u32) -> U256 {
    let clamped = slippage_bps.min(5_000);
    fraction_bps(amount_out, 10_000 - clamped)
}

fn fraction_bps(amount: U256, bps: u32) -> U256 {
    let denominator = U256::from(10_000u32);
    let bps = U256::from(bps);
    (amount / denominator) * bps + (amount % denominator) * bps / denominator
}

/// Optional server-side client for the official Uniswap Trading API
/// (`https://trade-api.gateway.uniswap.org/v1`).
/// Keeps `UNISWAP_API_KEY` strictly on the backend and pins `x-universal-router-version: 2.1.2`.
#[derive(Clone)]
pub struct UniswapTradingApiClient {
    http: Client,
    base_url: String,
    api_key: Option<String>,
}

impl UniswapTradingApiClient {
    pub fn from_env() -> Result<Self> {
        let base_url = std::env::var("UNISWAP_TRADING_API_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "https://trade-api.gateway.uniswap.org/v1".to_string())
            .trim_end_matches('/')
            .to_string();
        let api_key = std::env::var("UNISWAP_API_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let http = Client::builder()
            .timeout(Duration::from_secs(15))
            .pool_max_idle_per_host(4)
            .build()?;

        Ok(Self {
            http,
            base_url,
            api_key,
        })
    }

    pub fn is_enabled(&self) -> bool {
        self.api_key.is_some()
    }

    async fn post_json(&self, endpoint: &str, payload: &Value) -> Result<Value> {
        let key = self
            .api_key
            .as_deref()
            .ok_or_else(|| anyhow!("UNISWAP_API_KEY is not configured"))?;
        let url = format!("{}/{}", self.base_url, endpoint.trim_start_matches('/'));
        let resp = self
            .http
            .post(&url)
            .header("x-api-key", key)
            .header("x-universal-router-version", UNIVERSAL_ROUTER_API_VERSION)
            .header("accept", "application/json")
            .json(payload)
            .send()
            .await?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let detail = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| {
                    v.get("detail")
                        .or_else(|| v.get("message"))
                        .or_else(|| v.get("errorCode"))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .unwrap_or_else(|| format!("HTTP {status}"));
            return Err(anyhow!("Uniswap Trading API error: {detail}"));
        }
        serde_json::from_str(&text)
            .map_err(|err| anyhow!("Invalid JSON from Uniswap Trading API: {err}"))
    }

    pub async fn check_approval(&self, payload: &Value) -> Result<Value> {
        self.post_json("check_approval", payload).await
    }

    pub async fn quote(&self, payload: &Value) -> Result<Value> {
        self.post_json("quote", payload).await
    }

    pub async fn swap(&self, payload: &Value) -> Result<Value> {
        self.post_json("swap", payload).await
    }

    pub async fn submit_order(&self, payload: &Value) -> Result<Value> {
        self.post_json("order", payload).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chain_configs_cover_all_four_evm_chains() {
        for cid in [1u64, 8453, 4663, 56] {
            let cfg = uniswap_chain_config(cid).expect("chain config must exist");
            assert_eq!(cfg.permit2, PERMIT2_ADDRESS);
            assert_eq!(cfg.universal_router_version, "2.1.2");
            assert!(!cfg.universal_router.is_zero());
            assert!(!cfg.v4_quoter.is_zero());
            assert!(!cfg.v3_quoter_v2.is_zero());
        }
        assert!(uniswap_chain_config(999999).is_none());
    }

    #[test]
    fn encodes_universal_router_v2_1_2_v4_swap_with_permit2() {
        let route = DirectRouteSpec::V4Single {
            pool_id: "0x1111111111111111111111111111111111111111111111111111111111111111"
                .to_string(),
            pool_key: V4PoolKeyDto {
                currency0: "0x5fc5360d0400a0fd4f2af552add042d716f1d168".to_string(),
                currency1: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string(),
                fee: 500,
                tick_spacing: 10,
                hooks: "0x0000000000000000000000000000000000000000".to_string(),
            },
            zero_for_one: true,
            lp_fee_pips: 500,
            fee_is_dynamic: false,
            wrap_input: false,
            unwrap_output: false,
        };
        let permit = PermitSingleSigned {
            token: "0x5fc5360d0400a0fd4f2af552add042d716f1d168".to_string(),
            amount: U160::MAX.to_string(),
            expiration: 1_900_000_000,
            nonce: 0,
            spender: "0x204FAca1764B154221e35c0d20aBb3c525710498".to_string(),
            sig_deadline: 1_800_001_800,
            signature: format!("0x{}", "ab".repeat(65)),
        };

        let tx = build_universal_router_tx(
            4663,
            &route,
            U256::from(1_000_000u64),
            U256::from(995_000u64),
            1_800_001_800,
            Some(&permit),
            None,
        )
        .expect("must encode v4 swap");

        assert_eq!(tx.to, "0x204faca1764b154221e35c0d20abb3c525710498");
        assert_eq!(tx.commands_hex, "0x0a10");
        assert_eq!(tx.value, "0");
        // execute(bytes,bytes[],uint256) selector = 0x3593564c
        assert!(tx.data.starts_with("0x3593564c"));

        let raw = hex::decode(tx.data.strip_prefix("0x").unwrap()).unwrap();
        let decoded = executeCall::abi_decode(&raw).expect("execute calldata must round-trip");
        assert_eq!(decoded.commands.as_ref(), &[CMD_PERMIT2_PERMIT, CMD_V4_SWAP]);
        assert_eq!(decoded.inputs.len(), 2);

        // Verify Permit2 input layout: 6 static words for PermitSingle + offset 0xe0 at slot 6
        assert_eq!(&decoded.inputs[0][6 * 32..7 * 32], &U256::from(0xe0u64).to_be_bytes::<32>());

        // Verify V4_SWAP input layout: (bytes actions, bytes[] params)
        let (v4_actions, v4_params) =
            <(Bytes, Vec<Bytes>)>::abi_decode_params(&decoded.inputs[1]).expect("v4 unlock data");
        assert_eq!(
            v4_actions.as_ref(),
            &[ACTION_SWAP_EXACT_IN_SINGLE, ACTION_SETTLE_ALL, ACTION_TAKE_ALL]
        );
        assert_eq!(v4_params.len(), 3);
        // Verify ExactInputSingleParamsV4 length >= 0x160 (CalldataDecoder safety check!)
        assert!(v4_params[0].len() >= 0x160);
        let decoded_swap = ExactInputSingleParamsV4::abi_decode(&v4_params[0]).expect("v4 params");
        assert_eq!(decoded_swap.amountIn, 1_000_000);
        assert_eq!(decoded_swap.amountOutMinimum, 995_000);
        assert_eq!(decoded_swap.minHopPriceX36, U256::ZERO);
    }

    #[test]
    fn encodes_universal_router_v2_1_2_v3_native_eth_swap() {
        let route = DirectRouteSpec::V3Path {
            path_tokens: vec![
                "0x4200000000000000000000000000000000000006".to_string(),
                "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913".to_string(),
            ],
            path_fees: vec![500],
            wrap_input: true,
            unwrap_output: false,
        };
        let tx = build_universal_router_tx(
            8453,
            &route,
            U256::from(100_000_000_000_000_000u128),
            U256::from(250_000_000u64),
            1_800_001_800,
            None,
            None,
        )
        .expect("must encode v3 native eth swap");

        assert_eq!(tx.commands_hex, "0x0b00");
        assert_eq!(tx.value, "100000000000000000");

        let raw = hex::decode(tx.data.strip_prefix("0x").unwrap()).unwrap();
        let decoded = executeCall::abi_decode(&raw).unwrap();
        assert_eq!(decoded.commands.as_ref(), &[CMD_WRAP_ETH, CMD_V3_SWAP_EXACT_IN]);
        let (recipient, amount_in, amount_out_min, path, payer_is_user, min_hop) =
            <(Address, U256, U256, Bytes, bool, Vec<U256>)>::abi_decode_params(&decoded.inputs[1])
                .expect("v3 params must decode with 2.1.2 6-arg layout");
        assert_eq!(recipient, ROUTER_MSG_SENDER);
        assert_eq!(amount_in, U256::from(100_000_000_000_000_000u128));
        assert_eq!(amount_out_min, U256::from(250_000_000u64));
        assert_eq!(path.len(), 20 + 3 + 20);
        assert!(!payer_is_user);
        assert!(min_hop.is_empty());
    }

    #[test]
    fn encodes_1bps_fee_on_input_and_output_for_v4_and_v3() {
        let fee_wallet = address!("0x1111111111111111111111111111111111111111");
        let base_usdc = address!("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");

        // 1 bps of 100 USDC (100_000_000) = 10_000 ($0.01)
        assert_eq!(compute_fee_bps(U256::from(100_000_000u64), 1), U256::from(10_000u64));

        // Input-side 1 bps fee on ERC-20 Buy via v4 (PERMIT2_TRANSFER_FROM 0x02 + V4_SWAP 0x10)
        let v4_route = DirectRouteSpec::V4Single {
            pool_id: "0x2222222222222222222222222222222222222222222222222222222222222222"
                .to_string(),
            pool_key: V4PoolKeyDto {
                currency0: format!("{base_usdc:#x}"),
                currency1: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string(),
                fee: 500,
                tick_spacing: 10,
                hooks: "0x0000000000000000000000000000000000000000".to_string(),
            },
            zero_for_one: true,
            lp_fee_pips: 500,
            fee_is_dynamic: false,
            wrap_input: false,
            unwrap_output: false,
        };
        let input_fee = SwapFeeDirective {
            bps: 1,
            recipient: fee_wallet,
            side: FeeSide::Input,
            fee_token: base_usdc,
        };
        let tx_in = build_universal_router_tx(
            8453,
            &v4_route,
            U256::from(100_000_000u64),
            U256::from(500_000u64),
            1_800_001_800,
            None,
            Some(&input_fee),
        )
        .unwrap();
        assert_eq!(tx_in.commands_hex, "0x0210");
        let raw_in = hex::decode(tx_in.data.strip_prefix("0x").unwrap()).unwrap();
        let dec_in = executeCall::abi_decode(&raw_in).unwrap();
        let (v4_acts, v4_params) = <(Bytes, Vec<Bytes>)>::abi_decode_params(&dec_in.inputs[1]).unwrap();
        let swap_p = ExactInputSingleParamsV4::abi_decode(&v4_params[0]).unwrap();
        // Swaps 99.99 USDC (99_990_000) after 1 bps ($0.01) fee
        assert_eq!(swap_p.amountIn, 99_990_000);
        assert_eq!(v4_acts.as_ref(), &[ACTION_SWAP_EXACT_IN_SINGLE, ACTION_SETTLE_ALL, ACTION_TAKE_ALL]);

        // Output-side 1 bps fee on Sell via v4 (TAKE_PORTION 0x10 + TAKE_ALL 0x0f)
        let out_fee = SwapFeeDirective {
            bps: 1,
            recipient: fee_wallet,
            side: FeeSide::Output,
            fee_token: base_usdc,
        };
        let tx_out_v4 = build_universal_router_tx(
            8453,
            &v4_route,
            U256::from(1_000_000u64),
            U256::from(990_000u64),
            1_800_001_800,
            None,
            Some(&out_fee),
        )
        .unwrap();
        assert_eq!(tx_out_v4.commands_hex, "0x10");
        let raw_out = hex::decode(tx_out_v4.data.strip_prefix("0x").unwrap()).unwrap();
        let dec_out = executeCall::abi_decode(&raw_out).unwrap();
        let (v4_acts_out, params_out) = <(Bytes, Vec<Bytes>)>::abi_decode_params(&dec_out.inputs[0]).unwrap();
        assert_eq!(
            v4_acts_out.as_ref(),
            &[ACTION_SWAP_EXACT_IN_SINGLE, ACTION_SETTLE_ALL, ACTION_TAKE_PORTION, ACTION_TAKE_ALL]
        );

        let swap = ExactInputSingleParamsV4::abi_decode(&params_out[0]).unwrap();
        let gross = U256::from(swap.amountOutMinimum);
        let net = |n| n - compute_fee_bps(n, 1);
        assert!(net(gross) >= U256::from(990_000));
        assert!(net(gross - U256::from(1)) < U256::from(990_000));

        // Output-side 1 bps fee on Sell via v3 (V3_SWAP_EXACT_IN 0x00 + PAY_PORTION 0x06 + SWEEP 0x04)
        let v3_route = DirectRouteSpec::V3Path {
            path_tokens: vec![
                "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string(),
                format!("{base_usdc:#x}"),
            ],
            path_fees: vec![500],
            wrap_input: false,
            unwrap_output: false,
        };
        let tx_out_v3 = build_universal_router_tx(
            8453,
            &v3_route,
            U256::from(1_000_000u64),
            U256::from(990_000u64),
            1_800_001_800,
            None,
            Some(&out_fee),
        )
        .unwrap();
        assert_eq!(tx_out_v3.commands_hex, "0x000604");
    }

    #[test]
    fn slippage_bps_math_clamps_and_floors() {
        assert_eq!(apply_slippage_bps(U256::from(10_000u64), 50), U256::from(9_950u64));
        assert_eq!(apply_slippage_bps(U256::from(10_000u64), 0), U256::from(10_000u64));
        assert_eq!(apply_slippage_bps(U256::from(10_000u64), 9_999), U256::from(5_000u64));
    }

    #[test]
    fn permit2_onchain_approve_encodes_expected_selector_and_bounds() {
        let token = address!("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
        let cfg = uniswap_chain_config(8453).unwrap();
        let tx = build_permit2_approve_tx(
            8453,
            token,
            cfg.universal_router,
            U256::from(1_000_000u64),
            1_800_000_000,
        )
        .unwrap();
        assert_eq!(tx.to.to_lowercase(), format!("{PERMIT2_ADDRESS:#x}").to_lowercase());
        assert_eq!(tx.value, "0");
        // Selector of Permit2 approve(address,address,uint160,uint48) == 0x87517c45
        assert!(tx.data.starts_with("0x87517c45"));
        assert!(
            build_permit2_approve_tx(8453, Address::ZERO, cfg.universal_router, U256::from(1u64), 1_800_000_000)
                .is_err()
        );
        assert!(
            build_permit2_approve_tx(
                8453,
                token,
                cfg.universal_router,
                U256::from(U160::MAX) + U256::from(1u64),
                1_800_000_000
            )
            .is_err()
        );
    }

    #[tokio::test]
    #[ignore = "hits live mainnet RPCs"]
    async fn live_rpc_quotes_and_simulates_universal_router_2_1_2() {
        use crate::client::RpcConfig;
        use std::collections::HashMap;

        let mut fallback_urls = HashMap::new();
        fallback_urls.insert(8453, vec!["https://mainnet.base.org".to_string()]);
        fallback_urls.insert(
            4663,
            vec!["https://rpc.mainnet.chain.robinhood.com".to_string()],
        );
        fallback_urls.insert(1, vec!["https://ethereum-rpc.publicnode.com".to_string()]);
        let rpc = ErpcClient::new(RpcConfig {
            erpc_base_url: None,
            fallback_urls,
        })
        .unwrap();

        // 1. Live Base (8453): Quote 0.01 native ETH -> USDC across V4 (native ETH/USDC pool) + V3 + V2
        let base_usdc = address!("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
        let eth_in = U256::from(10_000_000_000_000_000u128); // 0.01 ETH
        // Canonical Base Uniswap v4 ETH/USDC 0.05% poolId: keccak256(abi.encode(0x0, USDC, 500, 10, 0x0))
        let base_v4_key = PoolKey {
            currency0: Address::ZERO,
            currency1: base_usdc,
            fee: U24::from(500u16),
            tickSpacing: I24::try_from(10).unwrap(),
            hooks: Address::ZERO,
        };
        let base_v4_pool_id = format!("{:#x}", keccak256(base_v4_key.abi_encode()));
        let observed = vec![ObservedUniswapPool {
            pair_address: base_v4_pool_id.clone(),
            dex_id: "uniswap".to_string(),
            labels: vec!["v4".to_string()],
            base_token_address: format!("{:#x}", Address::ZERO),
            quote_token_address: format!("{base_usdc:#x}"),
            fee_pips: Some(500),
            fee_is_dynamic: false,
            tvl_usd: 10_000_000.0,
        }];

        let quote = quote_best_onchain(&rpc, 8453, Address::ZERO, base_usdc, eth_in, &observed, None)
            .await
            .expect("Base live quote must succeed");
        println!(
            "Base best quote: {} -> {} raw USDC ({} candidates)",
            quote.best.route_label,
            quote.best.amount_out_raw,
            quote.candidates.len()
        );
        assert!(quote.candidates.len() >= 2);
        assert!(quote.candidates.iter().any(|c| c.protocol == "uniswap_v4"), "must include live v4 quote");
        assert!(quote.candidates.iter().any(|c| c.protocol == "uniswap_v3"), "must include live v3 quote");

        let cfg = uniswap_chain_config(8453).unwrap();
        let pair_call = getPairCall { tokenA: cfg.wrapped_native, tokenB: base_usdc };
        let pool_call = getPoolCall { tokenA: cfg.wrapped_native, tokenB: base_usdc, fee: U24::from(500) };
        let pair = getPairCall::abi_decode_returns(
            &eth_call_raw(&rpc, 8453, cfg.v2_factory, &pair_call.abi_encode()).await.unwrap()
        ).unwrap();
        let pool = getPoolCall::abi_decode_returns(
            &eth_call_raw(&rpc, 8453, cfg.v3_factory, &pool_call.abi_encode()).await.unwrap()
        ).unwrap();
        for (address, protocol) in [(pair, "uniswap_v2"), (pool, "uniswap_v3")] {
            let pin = format!("{address:#x}");
            let pinned = quote_best_onchain(&rpc, 8453, Address::ZERO, base_usdc, eth_in, &[], Some(&pin))
                .await.expect("A pinned pool must quote only its own route");
            assert_eq!(pinned.candidates.len(), 1);
            assert_eq!(pinned.best.protocol, protocol);
            assert_eq!(pinned.best.pool_id.as_deref(), Some(pin.as_str()));
        }

        // 2. Simulate UniversalRouter v2.1.2 calldata on Base via eth_call for BOTH v4 and v3!
        let deadline = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 1200;
        let whale = "0x4200000000000000000000000000000000000006"; // WETH9 on Base (holds >10k ETH)
        let fee_wallet = address!("0x000000000000000000000000000000000000dEaD");
        for proto in ["uniswap_v4", "uniswap_v3"] {
            let cand = quote.candidates.iter().find(|c| c.protocol == proto).unwrap();
            let out_u256 = U256::from_str(&cand.amount_out_raw).unwrap();
            let min_out = apply_slippage_bps(out_u256, 150);

            // A. Simulate with 1 bps Input-Side Fee (TRANSFER 0x05 for native ETH + swap remainder)
            let in_fee = SwapFeeDirective {
                bps: 1,
                recipient: fee_wallet,
                side: FeeSide::Input,
                fee_token: Address::ZERO,
            };
            let tx_in = build_universal_router_tx(
                8453,
                &cand.direct_route,
                eth_in,
                min_out,
                deadline,
                None,
                Some(&in_fee),
            )
            .unwrap();
            let sim_in = rpc
                .call(
                    8453,
                    "eth_call",
                    json!([
                        {
                            "from": whale,
                            "to": tx_in.to,
                            "data": tx_in.data,
                            "value": format!("0x{:x}", U256::from_str(&tx_in.value).unwrap()),
                        },
                        "latest"
                    ]),
                )
                .await;
            assert!(
                sim_in.is_ok(),
                "UniversalRouter v2.1.2 live eth_call with 1 bps INPUT fee failed for {proto}: {sim_in:?}"
            );

            // B. Simulate with 1 bps Output-Side Fee (v4 TAKE_PORTION 0x10 / v3 PAY_PORTION 0x06 + SWEEP 0x04)
            let out_fee = SwapFeeDirective {
                bps: 1,
                recipient: fee_wallet,
                side: FeeSide::Output,
                fee_token: base_usdc,
            };
            let tx_out = build_universal_router_tx(
                8453,
                &cand.direct_route,
                eth_in,
                min_out,
                deadline,
                None,
                Some(&out_fee),
            )
            .unwrap();
            let sim_out = rpc
                .call(
                    8453,
                    "eth_call",
                    json!([
                        {
                            "from": whale,
                            "to": tx_out.to,
                            "data": tx_out.data,
                            "value": format!("0x{:x}", U256::from_str(&tx_out.value).unwrap()),
                        },
                        "latest"
                    ]),
                )
                .await;
            assert!(
                sim_out.is_ok(),
                "UniversalRouter v2.1.2 live eth_call with 1 bps OUTPUT fee failed for {proto}: {sim_out:?}"
            );
            println!(
                "LIVE eth_call simulation PASSED on Base UniversalRouter 2.1.2 for {proto} (both 1 bps INPUT & OUTPUT fees)!"
            );
        }

        // 3. Live Robinhood Chain (4663) Multicall3 Permit2 + ERC-20 approval check
        let rh_usdg = address!("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
        let approval = check_onchain_approvals(
            &rpc,
            4663,
            address!("0x000000000000000000000000000000000000dEaD"),
            rh_usdg,
            U256::from(1_000_000u64),
        )
        .await
        .expect("Robinhood Chain Multicall3 approval check must succeed");
        assert!(approval.needs_erc20_approval);
        assert!(approval.needs_permit2_signature);
        assert!(approval.permit_data.is_some());
        println!("LIVE Robinhood Chain (4663) Multicall3 Permit2 approval check PASSED!");
    }
}
