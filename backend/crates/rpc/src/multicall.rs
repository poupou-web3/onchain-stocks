use crate::client::ErpcClient;
use alloy_primitives::{address, Address, Bytes, U256};
use alloy_sol_types::{sol, SolCall};
use anyhow::{anyhow, Context, Result};
use serde_json::json;

pub const MULTICALL3_ADDRESS: Address = address!("0xcA11bde05977b3631167028862bE2a173976CA11");

sol! {
    struct Call3 {
        address target;
        bool allowFailure;
        bytes callData;
    }

    struct Result3 {
        bool success;
        bytes returnData;
    }

    function aggregate3(Call3[] calldata calls) external payable returns (Result3[] memory returnData);

    function symbol() external view returns (string memory);
    function name() external view returns (string memory);
    function decimals() external view returns (uint8);
    function totalSupply() external view returns (uint256);

    // ERC-8056 (Coinbase B20 + Robinhood Chain)
    function uiMultiplier() external view returns (uint256);
    function newUIMultiplier() external view returns (uint256);
    function effectiveAt() external view returns (uint256);

    // Dinari DShare
    function balancePerShare() external view returns (uint128);
}

#[derive(Debug, Clone)]
pub struct OnchainTokenState {
    pub address: Address,
    pub raw_total_supply: Option<f64>,
    pub raw_total_supply_raw: Option<String>,
    pub ui_multiplier: Option<f64>,
    pub ui_multiplier_raw: Option<String>,
    pub pending_multiplier: Option<f64>,
    pub effective_at: Option<i64>,
}

pub fn u256_to_f64(value: U256, decimals: u8) -> f64 {
    let s = value.to_string();
    let dec = decimals as usize;
    if dec == 0 {
        return s.parse::<f64>().unwrap_or(0.0);
    }
    if s.len() <= dec {
        let padded = format!("0.{}{}", "0".repeat(dec - s.len()), s);
        padded.parse::<f64>().unwrap_or(0.0)
    } else {
        let split = s.len() - dec;
        let formatted = format!("{}.{}", &s[..split], &s[split..]);
        formatted.parse::<f64>().unwrap_or(0.0)
    }
}

pub async fn execute_multicall3(
    client: &ErpcClient,
    chain_id: u64,
    calls: Vec<Call3>,
) -> Result<Vec<Result3>> {
    if calls.is_empty() {
        return Ok(Vec::new());
    }
    let calldata = aggregate3Call { calls }.abi_encode();
    let res = client
        .call(
            chain_id,
            "eth_call",
            json!([
                {
                    "to": format!("{MULTICALL3_ADDRESS:#x}"),
                    "data": format!("0x{}", hex::encode(calldata))
                },
                "latest"
            ]),
        )
        .await?;

    let hex_str = res
        .as_str()
        .ok_or_else(|| anyhow!("eth_call did not return hex string"))?;
    let bytes = hex::decode(hex_str.trim_start_matches("0x"))
        .context("Failed to decode Multicall3 return hex")?;
    let decoded = aggregate3Call::abi_decode_returns(&bytes)
        .context("Failed to ABI-decode Multicall3 aggregate3 output")?;
    Ok(decoded)
}

/// Batch-reads totalSupply(), uiMultiplier(), newUIMultiplier(), and effectiveAt() via Multicall3.
pub async fn fetch_token_states(
    client: &ErpcClient,
    chain_id: u64,
    tokens: &[(Address, u8)],
) -> Result<Vec<OnchainTokenState>> {
    let mut out = Vec::with_capacity(tokens.len());
    let supply_data: Bytes = totalSupplyCall {}.abi_encode().into();
    let mult_data: Bytes = uiMultiplierCall {}.abi_encode().into();
    let pending_data: Bytes = newUIMultiplierCall {}.abi_encode().into();
    let eff_data: Bytes = effectiveAtCall {}.abi_encode().into();

    // 35 tokens * 4 calls = 140 subcalls per Multicall3 batch (safe on public RPC gas limits)
    for chunk in tokens.chunks(35) {
        let mut calls = Vec::with_capacity(chunk.len() * 4);
        for &(addr, _) in chunk {
            calls.push(Call3 {
                target: addr,
                allowFailure: true,
                callData: supply_data.clone(),
            });
            calls.push(Call3 {
                target: addr,
                allowFailure: true,
                callData: mult_data.clone(),
            });
            calls.push(Call3 {
                target: addr,
                allowFailure: true,
                callData: pending_data.clone(),
            });
            calls.push(Call3 {
                target: addr,
                allowFailure: true,
                callData: eff_data.clone(),
            });
        }

        let results = execute_multicall3(client, chain_id, calls).await?;
        for (i, &(addr, decimals)) in chunk.iter().enumerate() {
            let base = i * 4;
            let mut state = OnchainTokenState {
                address: addr,
                raw_total_supply: None,
                raw_total_supply_raw: None,
                ui_multiplier: None,
                ui_multiplier_raw: None,
                pending_multiplier: None,
                effective_at: None,
            };

            if let Some(r) = results.get(base) {
                if r.success && !r.returnData.is_empty() {
                    if let Ok(val) = totalSupplyCall::abi_decode_returns(&r.returnData) {
                        state.raw_total_supply_raw = Some(val.to_string());
                        state.raw_total_supply = Some(u256_to_f64(val, decimals));
                    }
                }
            }
            if let Some(r) = results.get(base + 1) {
                if r.success && !r.returnData.is_empty() {
                    if let Ok(val) = uiMultiplierCall::abi_decode_returns(&r.returnData) {
                        if !val.is_zero() {
                            state.ui_multiplier_raw = Some(val.to_string());
                            state.ui_multiplier = Some(u256_to_f64(val, 18));
                        }
                    }
                }
            }
            if let Some(r) = results.get(base + 2) {
                if r.success && !r.returnData.is_empty() {
                    if let Ok(val) = newUIMultiplierCall::abi_decode_returns(&r.returnData) {
                        if !val.is_zero() {
                            state.pending_multiplier = Some(u256_to_f64(val, 18));
                        }
                    }
                }
            }
            if let Some(r) = results.get(base + 3) {
                if r.success && !r.returnData.is_empty() {
                    if let Ok(val) = effectiveAtCall::abi_decode_returns(&r.returnData) {
                        if !val.is_zero() {
                            if let Ok(ts) = i64::try_from(val) {
                                state.effective_at = Some(ts);
                            }
                        }
                    }
                }
            }

            out.push(state);
        }
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_u256_fixed_point_accurately() {
        // Coinbase AAPLc 8 decimals: 5831.25712105
        let cb_supply = U256::from(583_125_712_105u64);
        assert!((u256_to_f64(cb_supply, 8) - 5831.25712105).abs() < 1e-8);

        // Robinhood ERC-8056 multiplier 18 decimals: 1.001090616965388660
        let rh_mult = U256::from(1_001_090_616_965_388_660u128);
        assert!((u256_to_f64(rh_mult, 18) - 1.0010906169653887).abs() < 1e-12);

        // Small fractional value
        let tiny = U256::from(123u64);
        assert!((u256_to_f64(tiny, 6) - 0.000123).abs() < 1e-12);
    }
}
