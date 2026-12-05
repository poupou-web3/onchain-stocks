# Uniswap Developer Feedback — StockChain (ETHGlobal Agentic Markets)

This document captures concrete developer feedback from integrating the **Uniswap stack** — **Uniswap Trading API**, **Uniswap v4** (`PoolManager`, `PositionManager`, `StateView`, `V4Quoter`), **Uniswap v3** (`QuoterV2`, `UniswapV3Factory`), **Uniswap v2** (`UniswapV2Router02`), **Universal Router v2.1.2**, and **Permit2** — into **StockChain**, a multi-chain tokenized stocks research and execution platform across **Base (`8453`)**, **Robinhood Chain (`4663`)**, **Ethereum (`1`)**, and **BNB Smart Chain (`56`)**.

---

## What Worked Really Well

### 1. Canonical Machine-Readable Deployment Registry (`developers.uniswap.org/deployments.json`)
Discovering `https://developers.uniswap.org/deployments.json` was a highlight of the integration. Having a single, authoritative JSON feed covering `v2`, `v3`, `v4`, `universal-router`, and `permit2` across all four of our EVM chains — including **Robinhood Chain (`4663`)** — eliminated guesswork. Every contract bytecode size matched identically across Ethereum, Base, Robinhood Chain, and BSC:
- `UniversalRouter#v2.1.2`: `24,380` bytes on all 4 chains
- `V4Quoter`: `6,118` bytes on all 4 chains
- `PositionManager`: `23,877` bytes on all 4 chains
- `StateView`: `3,531` bytes on all 4 chains
- `QuoterV2`: `8,273` bytes on all 4 chains
- `Permit2`: `9,152` bytes at `0x000000000022D473030F116dDEE9F6B43aC78BA3` on all 4 chains

### 2. First-Class Uniswap v4 Support on Robinhood Chain (`4663`)
Because StockChain tracks tokenized equities across Base, Robinhood Chain, Ethereum, and BSC, having the exact same Uniswap v4 + Universal Router v2.1.2 + Permit2 stack already deployed on Robinhood Chain (`4663`) let us build a single unified Rust quoting/encoding engine (`backend/crates/rpc/src/uniswap.rs`) and a single wagmi/viem frontend flow (`frontend/src/components/trade/UniswapSwapWidget.tsx`) without chain-specific hacks.

### 3. Composable Universal Router + Permit2 Architecture
Combining `PERMIT2_PERMIT` (`0x0a`) with `V4_SWAP` (`0x10`), `V3_SWAP_EXACT_IN` (`0x00`), or `V2_SWAP_EXACT_IN` (`0x08`) in a single `execute(commands, inputs, deadline)` transaction gives traders gasless EIP-712 token authorization after a single one-time ERC-20 approval to Permit2, and seamlessly handles native ETH/BNB via `WRAP_ETH` (`0x0b`) / `UNWRAP_WETH` (`0x0c`) or direct v4 `address(0)` settlement.

### 4. `StateView.getSlot0` + `PositionManager.poolKeys` for Live Fee & Hook Inspection
Batching `StateView.getSlot0(bytes32 poolId)` alongside `PositionManager.poolKeys(bytes25(poolId))` via Multicall3 let us read live dynamic v4 LP fees (`fee == 0x800000`), verify pool authenticity (`keccak256(abi.encode(poolKey)) == poolId`), detect pool hooks, and immediately feed the reconstructed `PoolKey` into `V4Quoter.quoteExactInputSingle`.

---

## Friction Points & Constructive Recommendations

### 1. Universal Router `v2.1.2` vs `v2.0` ABI Drift in Documentation (`minHopPriceX36`)
**What happened:** `developers.uniswap.org/deployments.json` promotes `UniversalRouter#v2.1.2` as the default `UniversalRouter` across Ethereum, Base, BSC, and Robinhood Chain. However, most developer guides and examples on the docs site still show the `v2.0` struct and command layouts:
- `IV4Router.ExactInputSingleParams` in `v2.1.2` (pinned `v4-periphery@545a5d2a`) added `uint256 minHopPriceX36` before `bytes hookData` and raised `CalldataDecoder.decodeSwapExactInSingleParams` minimum length to `0x160`.
- `V3_SWAP_EXACT_IN` (`0x00`) and `V2_SWAP_EXACT_IN` (`0x08`) in `UniversalRouter 2.1.2` (`Dispatcher.sol`) added a 6th parameter `uint256[] minHopPriceX36`.

**Impact:** Builders following the online v4/Universal Router snippets while targeting the latest addresses in `deployments.json` will hit opaque calldata-slice reverts unless they inspect the exact `2.1.2` git tag in `Uniswap/universal-router` and its `lib/v4-periphery` submodule.

**Suggestion:** Add a version selector (`v2.0` vs `v2.1.2` vs `v2.2`) directly on the Universal Router & v4 Single-Hop Swap docs pages, and explicitly call out the `minHopPriceX36` field additions alongside `x-universal-router-version: 2.1.2`.

### 2. Reconstructing v4 `PoolKey` From `bytes32 poolId`
**What happened:** Market-data indexers (like DEX Screener) expose v4 pools as 32-byte `poolId` hashes rather than full 5-field `PoolKey` structs. Recovering the `PoolKey` on-chain requires truncating `poolId` to `bytes25` and calling `PositionManager.poolKeys(bytes25)`, then re-hashing `keccak256(abi.encode(key)) == poolId` to guard against collisions or uninitialized keys — and pools initialized without going through `PositionManager` won't appear there.

**Suggestion:** Document this `bytes25` + `keccak256` validation recipe prominently in the v4 quoting guide, and consider exposing a canonical `PoolKey` lookup helper or indexer endpoint alongside the Trading API for integrators building analytics + direct-pool swap UIs.

### 3. Trading API Key Requirement for Local Open-Source Evaluation & `permitData` Ergonomics
**What happened:**
- The Uniswap Trading API (`trade-api.gateway.uniswap.org/v1`) requires an `x-api-key` for all requests, including `/v1/quote`. For open-source hackathon repos where judges clone and run locally, requiring manual API key signup before a single quote works adds friction. We solved this by building a hybrid engine: server-side Trading API proxy when `UNISWAP_API_KEY` is set, with seamless automatic fallback to direct on-chain `V4Quoter` + `QuoterV2` + `Router02` quoting and `UniversalRouter#v2.1.2` encoding.
- In Trading API responses, the EIP-712 payload uses `permitData.values`, whereas `viem` / `wagmi`'s `signTypedData` expects the property named `message` and rejects `EIP712Domain` inside `types`.

**Suggestion:**
- Consider a small-quota keyless/sandbox read tier for `/v1/quote` (or publish an official minimal TypeScript/Rust `viem`/`alloy` recipe showing how to fall back gracefully).
- Include a 5-line `wagmi`/`viem` `signTypedData` snippet in the Trading API Quickstart explicitly mapping `permitData.values` → `message` and stripping `EIP712Domain` from `types`.

### 4. Tokenized Equities (ERC-8056) & Agentic Execution Context
**Observation:** Tokenized stocks (such as Coinbase `*c` on Base and Robinhood stock tokens on Robinhood Chain) use ERC-8056 scaled UI multipliers (`uiMultiplier()`) to auto-reinvest dividends without rebasing raw balances. Uniswap v4 and v3 pools handle the raw ERC-20 units seamlessly without rebasing bugs, which makes Uniswap an ideal settlement rail for RWA equities — and exposing Trading API quote outputs alongside issuer NAV / reference prices makes it straightforward for both human traders and AI trading agents to guard against stale off-hours spreads.

---

## Summary
Overall, integrating Uniswap v4, v3, v2, Universal Router v2.1.2, Permit2, and the Trading API into a Rust + TanStack Start / wagmi stack was fast and rewarding once we pinned contract ABIs directly to `deployments.json` and `Uniswap/universal-router@2.1.2`. The biggest DX win for future builders would be updating the v4/Universal Router code snippets to reflect the `2.1.2` `minHopPriceX36` parameters and adding a `viem`/`wagmi` Permit2 signing snippet to the Trading API docs.
