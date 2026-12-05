use crate::client::ErpcClient;
use crate::multicall::{
    balancePerShareCall, decimalsCall, execute_multicall3, nameCall, symbolCall, totalSupplyCall,
    u256_to_f64, Call3,
};
use alloy_primitives::{address, b256, keccak256, Address, Bytes, B256, U256};
use alloy_sol_types::SolCall;
use anyhow::{anyhow, Context, Result};
use serde_json::json;

/// Production Dinari DShareFactory on Base (Chain ID 8453)
pub const DINARI_BASE_FACTORY: Address = address!("0xBCE6410A175a1C9B1a25D38d7e1A900F8393BC4D");

/// EIP-7201 storage slots for EnumerableSet.AddressSet lengths inside DShareFactoryStorage:
/// Base slot = 0x624c7938caaf85453d1e344eb5510e0efc5d0cf6f1e8d4a400187ed89d63af00
/// +0: _dShareBeacon, +1: _wrappedDShareBeacon, +2: _transferRestrictor
/// +3: _wrappedDShares._inner._values.length
/// +5: _dShares._inner._values.length
const WRAPPED_DSHARES_LEN_SLOT: B256 =
    b256!("0x624c7938caaf85453d1e344eb5510e0efc5d0cf6f1e8d4a400187ed89d63af03");
const DSHARES_LEN_SLOT: B256 =
    b256!("0x624c7938caaf85453d1e344eb5510e0efc5d0cf6f1e8d4a400187ed89d63af05");

#[derive(Debug, Clone)]
pub struct DinariOnchainToken {
    pub dshare_address: Address,
    pub wrapped_address: Option<Address>,
    pub symbol: String,
    pub name: String,
    pub decimals: u8,
    pub raw_total_supply: f64,
    pub raw_total_supply_raw: String,
    pub balance_per_share: f64,
    pub wrapped_symbol: Option<String>,
    pub wrapped_name: Option<String>,
    pub wrapped_total_supply: Option<f64>,
    pub wrapped_total_supply_raw: Option<String>,
}

pub fn array_element_slot(length_slot: B256, index: u64) -> B256 {
    let base = U256::from_be_bytes(keccak256(length_slot.as_slice()).0);
    let slot_u256 = base.wrapping_add(U256::from(index));
    B256::from(slot_u256.to_be_bytes::<32>())
}

fn parse_address_from_storage_hex(hex_val: &str) -> Result<Address> {
    let cleaned = hex_val.trim_start_matches("0x");
    let padded = if cleaned.len() < 64 {
        format!("{}{cleaned}", "0".repeat(64 - cleaned.len()))
    } else {
        cleaned.to_string()
    };
    let bytes = hex::decode(&padded).context("Invalid storage hex")?;
    if bytes.len() != 32 {
        return Err(anyhow!("Expected 32-byte storage word"));
    }
    Ok(Address::from_slice(&bytes[12..32]))
}

async fn read_address_set(
    client: &ErpcClient,
    chain_id: u64,
    factory: Address,
    len_slot: B256,
) -> Result<Vec<Address>> {
    let factory_hex = format!("{factory:#x}");
    let len_hex = client
        .call(
            chain_id,
            "eth_getStorageAt",
            json!([factory_hex, format!("{len_slot:#x}"), "latest"]),
        )
        .await?
        .as_str()
        .ok_or_else(|| anyhow!("Expected hex string for storage length"))?
        .to_string();

    let len = u64::from_str_radix(len_hex.trim_start_matches("0x"), 16)
        .context("Failed to parse EnumerableSet length")?;

    let mut addresses = Vec::with_capacity(len as usize);
    let indices: Vec<u64> = (0..len).collect();

    // Batch 40 storage reads per JSON-RPC batch call
    for chunk in indices.chunks(40) {
        let calls: Vec<(String, serde_json::Value)> = chunk
            .iter()
            .map(|&idx| {
                let slot = array_element_slot(len_slot, idx);
                (
                    "eth_getStorageAt".to_string(),
                    json!([factory_hex, format!("{slot:#x}"), "latest"]),
                )
            })
            .collect();

        let results = client.batch_call(chain_id, &calls).await?;
        for res in results {
            let val = res?;
            let s = val
                .as_str()
                .ok_or_else(|| anyhow!("Expected hex string in storage batch"))?;
            addresses.push(parse_address_from_storage_hex(s)?);
        }
    }

    Ok(addresses)
}

/// Discovers ALL Dinari dShares and Wrapped dShares deployed by DShareFactory on Base (8453)
/// purely via eRPC JSON-RPC storage reads + Multicall3 (zero Dinari API key needed!).
pub async fn discover_dinari_base_tokens(client: &ErpcClient) -> Result<Vec<DinariOnchainToken>> {
    const BASE_CHAIN_ID: u64 = 8453;

    let dshares = read_address_set(client, BASE_CHAIN_ID, DINARI_BASE_FACTORY, DSHARES_LEN_SLOT).await?;
    let wrapped = read_address_set(
        client,
        BASE_CHAIN_ID,
        DINARI_BASE_FACTORY,
        WRAPPED_DSHARES_LEN_SLOT,
    )
    .await?;

    let sym_data: Bytes = symbolCall {}.abi_encode().into();
    let name_data: Bytes = nameCall {}.abi_encode().into();
    let dec_data: Bytes = decimalsCall {}.abi_encode().into();
    let sup_data: Bytes = totalSupplyCall {}.abi_encode().into();
    let bps_data: Bytes = balancePerShareCall {}.abi_encode().into();

    let mut tokens = Vec::with_capacity(dshares.len());

    // Fetch metadata + supply for each dShare and paired wrappedDShare in batches of 20 pairs
    for chunk_start in (0..dshares.len()).step_by(20) {
        let chunk_end = (chunk_start + 20).min(dshares.len());
        let mut calls = Vec::with_capacity((chunk_end - chunk_start) * 8);

        for i in chunk_start..chunk_end {
            let d_addr = dshares[i];
            calls.push(Call3 { target: d_addr, allowFailure: true, callData: sym_data.clone() });
            calls.push(Call3 { target: d_addr, allowFailure: true, callData: name_data.clone() });
            calls.push(Call3 { target: d_addr, allowFailure: true, callData: dec_data.clone() });
            calls.push(Call3 { target: d_addr, allowFailure: true, callData: sup_data.clone() });
            calls.push(Call3 { target: d_addr, allowFailure: true, callData: bps_data.clone() });

            let w_addr = wrapped.get(i).copied().unwrap_or(Address::ZERO);
            calls.push(Call3 { target: w_addr, allowFailure: true, callData: sym_data.clone() });
            calls.push(Call3 { target: w_addr, allowFailure: true, callData: name_data.clone() });
            calls.push(Call3 { target: w_addr, allowFailure: true, callData: sup_data.clone() });
        }

        let results = execute_multicall3(client, BASE_CHAIN_ID, calls).await?;
        for (offset, i) in (chunk_start..chunk_end).enumerate() {
            let b = offset * 8;
            let symbol = results
                .get(b)
                .filter(|r| r.success && !r.returnData.is_empty())
                .and_then(|r| symbolCall::abi_decode_returns(&r.returnData).ok())
                .unwrap_or_default();

            if symbol.is_empty() {
                continue;
            }

            let name = results
                .get(b + 1)
                .filter(|r| r.success && !r.returnData.is_empty())
                .and_then(|r| nameCall::abi_decode_returns(&r.returnData).ok())
                .unwrap_or_else(|| symbol.clone());

            let decimals = results
                .get(b + 2)
                .filter(|r| r.success && !r.returnData.is_empty())
                .and_then(|r| decimalsCall::abi_decode_returns(&r.returnData).ok())
                .unwrap_or(18);

            let (raw_total_supply, raw_total_supply_raw) = results
                .get(b + 3)
                .filter(|r| r.success && !r.returnData.is_empty())
                .and_then(|r| totalSupplyCall::abi_decode_returns(&r.returnData).ok())
                .map(|v| (u256_to_f64(v, decimals), v.to_string()))
                .unwrap_or((0.0, "0".to_string()));

            let balance_per_share = results
                .get(b + 4)
                .filter(|r| r.success && !r.returnData.is_empty())
                .and_then(|r| balancePerShareCall::abi_decode_returns(&r.returnData).ok())
                .map(|v| u256_to_f64(U256::from(v), 18))
                .filter(|v| *v > 0.0)
                .unwrap_or(1.0);

            let w_addr = wrapped.get(i).copied().filter(|a| *a != Address::ZERO);
            let wrapped_symbol = results
                .get(b + 5)
                .filter(|r| r.success && !r.returnData.is_empty())
                .and_then(|r| symbolCall::abi_decode_returns(&r.returnData).ok());
            let wrapped_name = results
                .get(b + 6)
                .filter(|r| r.success && !r.returnData.is_empty())
                .and_then(|r| nameCall::abi_decode_returns(&r.returnData).ok());
            let (wrapped_total_supply, wrapped_total_supply_raw) = results
                .get(b + 7)
                .filter(|r| r.success && !r.returnData.is_empty())
                .and_then(|r| totalSupplyCall::abi_decode_returns(&r.returnData).ok())
                .map(|v| (Some(u256_to_f64(v, decimals)), Some(v.to_string())))
                .unwrap_or((None, None));

            tokens.push(DinariOnchainToken {
                dshare_address: dshares[i],
                wrapped_address: w_addr,
                symbol,
                name,
                decimals,
                raw_total_supply,
                raw_total_supply_raw,
                balance_per_share,
                wrapped_symbol,
                wrapped_name,
                wrapped_total_supply,
                wrapped_total_supply_raw,
            });
        }
    }

    Ok(tokens)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_eip7201_array_slot_and_parses_address() {
        let slot0 = array_element_slot(DSHARES_LEN_SLOT, 0);
        let slot1 = array_element_slot(DSHARES_LEN_SLOT, 1);
        assert_eq!(
            U256::from_be_bytes(slot0.0) + U256::from(1),
            U256::from_be_bytes(slot1.0)
        );
        let parsed = parse_address_from_storage_hex(
            "0x00000000000000000000000041f7a63713e76c0ab800be03bae9f17b8a356348",
        )
        .unwrap();
        assert_eq!(
            format!("{parsed:#x}"),
            "0x41f7a63713e76c0ab800be03bae9f17b8a356348"
        );
    }
}
