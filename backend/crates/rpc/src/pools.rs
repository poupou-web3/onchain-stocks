use crate::client::ErpcClient;
use crate::multicall::{execute_multicall3, Call3};
use alloy_primitives::{address, keccak256, Address, Bytes, B256, FixedBytes};
use alloy_sol_types::{sol, SolCall, SolValue};
use anyhow::Result;
use std::str::FromStr;

/// Uniswap v4 StateView deployments (returns live lpFee in 1e-6 pips via getSlot0(poolId))
pub const UNISWAP_V4_STATE_VIEW_BASE: Address =
    address!("0xa3c0c9b65bad0b08107aa264b0f3db444b867a71");
pub const UNISWAP_V4_STATE_VIEW_ROBINHOOD: Address =
    address!("0xf3334192d15450cdd385c8b70e03f9a6bd9e673b");
pub const UNISWAP_V4_STATE_VIEW_ETHEREUM: Address =
    address!("0x7ffe42c4a5deea5b0fec41c94c136cf115597227");
pub const UNISWAP_V4_STATE_VIEW_BSC: Address =
    address!("0xd13dd3d6e93f276fafc9db9e6bb47c1180aee0c4");
pub const UNISWAP_V4_STATE_VIEW_XLAYER: Address =
    address!("0x76fd297e2d437cd7f76d50f01afe6160f86e9990");
pub const UNISWAP_V4_STATE_VIEW_INK: Address =
    address!("0x76fd297e2d437cd7f76d50f01afe6160f86e9990");
pub const UNISWAP_V4_STATE_VIEW_HYPEREVM: Address =
    address!("0x1656326235cb9e34cb58cade53ae30789ab32a1a");

const V4_DYNAMIC_FEE_FLAG: u32 = 0x800000;

sol! {
    // Uniswap v3, Aerodrome Slipstream, Aero, Ramses, PancakeSwap v3, SushiSwap v3
    function fee() external view returns (uint24);

    // Algebra / Hydrex CLAMM
    function globalState() external view returns (
        uint160 price,
        int24 tick,
        uint16 fee,
        uint8 pluginConfig,
        uint16 communityFee,
        bool unlocked
    );

    // Uniswap v4 StateView
    function getSlot0(bytes32 poolId) external view returns (
        uint160 sqrtPriceX96,
        int24 tick,
        uint24 protocolFee,
        uint24 lpFee
    );

    struct V4PoolKey {
        address currency0;
        address currency1;
        uint24 fee;
        int24 tickSpacing;
        address hooks;
    }

    function poolKeys(bytes25 poolId) external view returns (V4PoolKey key);
}

#[derive(Debug, Clone)]
pub struct PoolFeeQuery {
    pub pool_id: i64,
    pub pair_address: String,
    pub dex_id: String,
    pub labels: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct PoolFeeResult {
    pub pool_id: i64,
    pub fee_pips: Option<i32>,
    pub fee_is_dynamic: bool,
}

pub fn state_view_for_chain(chain_id: u64) -> Option<Address> {
    match chain_id {
        8453 => Some(UNISWAP_V4_STATE_VIEW_BASE),
        4663 => Some(UNISWAP_V4_STATE_VIEW_ROBINHOOD),
        1 => Some(UNISWAP_V4_STATE_VIEW_ETHEREUM),
        56 => Some(UNISWAP_V4_STATE_VIEW_BSC),
        196 => Some(UNISWAP_V4_STATE_VIEW_XLAYER),
        57073 => Some(UNISWAP_V4_STATE_VIEW_INK),
        999 => Some(UNISWAP_V4_STATE_VIEW_HYPEREVM),
        _ => None,
    }
}

fn position_manager_for_chain(chain_id: u64) -> Option<Address> {
    // https://developers.uniswap.org/deployments.json
    match chain_id {
        8453 => Some(address!("0x7c5f5a4bbd8fd63184577525326123b519429bdc")),
        4663 => Some(address!("0x58daec3116aae6d93017baaea7749052e8a04fa7")),
        1 => Some(address!("0xbd216513d74c8cf14cf4747e6aaa6420ff64ee9e")),
        56 => Some(address!("0x7a4a5c919ae2541aed11041a1aeee68f1287f95b")),
        196 => Some(address!("0xcf1eafc6928dc385a342e7c6491d371d2871458b")),
        57073 => Some(address!("0x1b35d13a2e2528f192637f14b05f0dc0e7deb566")),
        999 => Some(address!("0x0d7ab5b3db668128aff6f70c4ebc71d7d4da9bf9")),
        _ => None,
    }
}

fn v4_fee(pool_id: B256, key: &V4PoolKey, slot: &getSlot0Return) -> Option<(i32, bool)> {
    if key.tickSpacing.is_zero() || slot.sqrtPriceX96.is_zero() || keccak256(key.abi_encode()) != pool_id {
        return None;
    }
    let mode = key.fee.to::<u32>();
    let fee = slot.lpFee.to::<u32>();
    let dynamic = mode == V4_DYNAMIC_FEE_FLAG;
    (fee <= 1_000_000 && (dynamic || fee == mode)).then_some((fee as i32, dynamic))
}

/// Batch-fetches live on-chain swap fees (in 1e-6 pips, e.g. 500 = 0.05%) via eRPC + Multicall3
/// across Uniswap v4 (StateView.getSlot0), V3/Aerodrome/Aero/Ramses (fee()), Algebra (globalState()),
/// and Uniswap v2 (fixed 3000 pips = 0.30%).
pub async fn fetch_pool_fees(
    client: &ErpcClient,
    chain_id: u64,
    pools: &[PoolFeeQuery],
) -> Result<Vec<PoolFeeResult>> {
    let mut results = Vec::with_capacity(pools.len());
    let mut v4_pools: Vec<(&PoolFeeQuery, B256)> = Vec::new();
    let mut evm20_pools: Vec<(&PoolFeeQuery, Address)> = Vec::new();

    for p in pools {
        let addr_clean = p.pair_address.trim();
        if (p.dex_id.eq_ignore_ascii_case("uniswap") || p.dex_id.eq_ignore_ascii_case("uniswap-v4"))
            && let Ok(pool_id) = B256::from_str(addr_clean)
        {
            v4_pools.push((p, pool_id));
        } else if let Ok(addr) = Address::from_str(addr_clean) {
            evm20_pools.push((p, addr));
        } else {
            results.push(PoolFeeResult {
                pool_id: p.pool_id,
                fee_pips: None,
                fee_is_dynamic: false,
            });
        }
    }

    // 1. Uniswap v4 pools via StateView.getSlot0(bytes32 poolId)
    if let (Some(state_view), Some(position_manager)) =
        (state_view_for_chain(chain_id), position_manager_for_chain(chain_id))
    {
        for chunk in v4_pools.chunks(60) {
            let mut calls = Vec::with_capacity(chunk.len() * 2);
            for &(_, pool_id) in chunk {
                calls.push(Call3 {
                    target: state_view,
                    allowFailure: true,
                    callData: getSlot0Call { poolId: pool_id }.abi_encode().into(),
                });
                calls.push(Call3 {
                    target: position_manager,
                    allowFailure: true,
                    callData: poolKeysCall { poolId: FixedBytes::from_slice(&pool_id[..25]) }
                        .abi_encode().into(),
                });
            }

            let mc = execute_multicall3(client, chain_id, calls).await?;
            for (index, &(p, pool_id)) in chunk.iter().enumerate() {
                let fee = (|| {
                    let slot = mc.get(index * 2).filter(|r| r.success)?;
                    let key = mc.get(index * 2 + 1).filter(|r| r.success)?;
                    let slot = getSlot0Call::abi_decode_returns(&slot.returnData).ok()?;
                    let key = poolKeysCall::abi_decode_returns(&key.returnData).ok()?;
                    v4_fee(pool_id, &key, &slot)
                })();
                results.push(PoolFeeResult {
                    pool_id: p.pool_id,
                    fee_pips: fee.map(|(pips, _)| pips),
                    fee_is_dynamic: fee.is_some_and(|(_, dynamic)| dynamic),
                });
            }
        }
    }

    // 2. 20-byte EVM pools via fee() + globalState() + v2 constant fallback
    let fee_calldata: Bytes = feeCall {}.abi_encode().into();
    let gs_calldata: Bytes = globalStateCall {}.abi_encode().into();

    for chunk in evm20_pools.chunks(60) {
        let mut calls = Vec::with_capacity(chunk.len() * 2);
        for &(_, addr) in chunk {
            calls.push(Call3 {
                target: addr,
                allowFailure: true,
                callData: fee_calldata.clone(),
            });
            calls.push(Call3 {
                target: addr,
                allowFailure: true,
                callData: gs_calldata.clone(),
            });
        }

        let mc = execute_multicall3(client, chain_id, calls).await?;
        for (idx, &(p, _)) in chunk.iter().enumerate() {
            let mut fee_pips = None;

            // Try standard fee()(uint24)
            if let Some(r) = mc.get(idx * 2) {
                if r.success && !r.returnData.is_empty() {
                    if let Ok(val) = feeCall::abi_decode_returns(&r.returnData) {
                        let raw: u32 = val.to::<u32>();
                        if raw <= 1_000_000 {
                            fee_pips = Some(raw as i32);
                        }
                    }
                }
            }

            // Fallback: Algebra globalState().fee
            if fee_pips.is_none() {
                if let Some(r) = mc.get(idx * 2 + 1) {
                    if r.success && !r.returnData.is_empty() {
                        if let Ok(decoded) = globalStateCall::abi_decode_returns(&r.returnData) {
                            let raw = decoded.fee as i32;
                            if raw > 0 && raw <= 1_000_000 {
                                fee_pips = Some(raw);
                            }
                        }
                    }
                }
            }

            // Fallback: classic Uniswap v2 / SaucerSwap v1 constant 0.30%
            if fee_pips.is_none()
                && ((p.dex_id.eq_ignore_ascii_case("uniswap")
                    && p.labels.iter().any(|l| l.eq_ignore_ascii_case("v2")))
                    || (p.dex_id.eq_ignore_ascii_case("saucerswap")
                        && p.labels.iter().any(|l| l.eq_ignore_ascii_case("v1"))))
            {
                fee_pips = Some(3000);
            }

            results.push(PoolFeeResult {
                pool_id: p.pool_id,
                fee_pips,
                fee_is_dynamic: false,
            });
        }
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy_primitives::aliases::{I24, U24, U160};

    #[test]
    fn uses_validated_pool_key_for_fee_mode() {
        let mut key = V4PoolKey {
            currency0: Address::ZERO,
            currency1: address!("0x0000000000000000000000000000000000000001"),
            fee: U24::from(V4_DYNAMIC_FEE_FLAG),
            tickSpacing: I24::try_from(60).unwrap(),
            hooks: Address::ZERO,
        };
        let mut slot = getSlot0Return {
            sqrtPriceX96: U160::from(1u8),
            tick: I24::ZERO,
            protocolFee: U24::ZERO,
            lpFee: U24::ZERO,
        };
        let decoded = poolKeysCall::abi_decode_returns(&key.abi_encode()).unwrap();
        let id = keccak256(key.abi_encode());
        assert_eq!(v4_fee(id, &decoded, &slot), Some((0, true)));
        slot.lpFee = U24::from(300u16);
        assert_eq!(v4_fee(id, &decoded, &slot), Some((300, true)));
        assert_eq!(v4_fee(B256::ZERO, &decoded, &slot), None);
        key.fee = slot.lpFee;
        assert_eq!(v4_fee(keccak256(key.abi_encode()), &key, &slot), Some((300, false)));
        slot.sqrtPriceX96 = U160::ZERO;
        assert_eq!(v4_fee(keccak256(key.abi_encode()), &key, &slot), None);
    }
}
