# StockChain — Tokenized Stocks Explorer & Decision Platform

Cross-device, SEO-first web application and Rust indexing backend for comparing **tokenized stocks** across **10 chains** — **Base (`8453`)**, **Robinhood Chain (`4663`)**, **Solana**, **Ethereum (`1`)**, **BNB Smart Chain (`56`)**, **X Layer / OKX (`196`)**, **Ink / Kraken (`57073`)**, **HyperEVM (`999`)**, **TON**, and **Hedera (`295`)** — and **7 active issuers** (**Coinbase**, **Robinhood**, **Dinari**, **xStocks / Backed**, **Ondo Global Markets**, **Backpack Securities**, and **SODAX Robinhood Spoke**), built with a non-blended **`Provider × Chain`** liquidity model so multi-chain / multi-issuer liquidity is never mis-aggregated.

## Stack

- **Frontend**: TanStack Start (Vite 8 + React 19 + TanStack Router + TanStack Query + Tailwind CSS v4 + **wagmi v2 + viem v2**) with full SSR, dynamic SEO `<head>` + JSON-LD + `/sitemap.xml` + `/robots.txt`, multi-chain EVM wallet connection (EIP-6963 discovery + Base, Robinhood Chain, Ethereum & BSC network switching), embedded **Uniswap Swap Widget** on every stock page + dedicated `/trade` route, mobile-first responsive UI + bottom tab bar, saved `localStorage` Favorites Watchlist Verdict, `Provider × Chain` Liquidity Matrix, and installable PWA manifest.
- **Backend**: Rust workspace (`domain`, `rpc`, `indexer`, `api`) using Axum, Tokio, SQLx, Alloy (`sol!` ABI + Multicall3 + ERC-4626 wrapper multiplier reader + **Uniswap v4 `StateView` / `PositionManager.poolKeys` / `V4Quoter` / `UniversalRouter v2.1.2` / `Permit2`** + **Uniswap v3 `QuoterV2`** + **Uniswap v2 `Router02`** + **Uniswap Trading API proxy** + EIP-7201 storage reader), Solana JSON-RPC (`getMultipleAccounts` SPL / Token-2022 `scaledUiAmountConfig`), Hedera Mirror Node + SaucerSwap V1/V2 API, DEX Screener + GeckoTerminal (for X Layer), and Reqwest.
- **Database**: PostgreSQL 17 (relational catalog + deduplicated all-pairs DEX pools + time-series `market_snapshots`).
- **RPC Layer**: **eRPC** (`ghcr.io/erpc/erpc`) configured with zero-key public dRPC + official public RPC endpoints and automatic failover across all 8 EVM chains (`8453`, `4663`, `1`, `56`, `196`, `57073`, `999`, `295`), plus direct Solana RPC failover (`solana-rpc.publicnode.com` + `api.mainnet-beta.solana.com`) and drop-in upgrade via `ALCHEMY_API_KEY`, `DRPC_API_KEY`, `SOLANA_RPC_URL`, or custom RPC URLs in `.env`.

## Quickstart

```bash
# 1. Copy environment config (works out of the box with zero API keys; optionally add ALCHEMY_API_KEY / DRPC_API_KEY)
cp .env.example .env

# 2. Start PostgreSQL (port 5439) and eRPC (port 4000)
make infra-up

# 3. Run an initial full live sync (Coinbase Base, Robinhood Chain, Dinari Base on-chain factory, Multicall3 ERC-8056 multipliers, and ALL observed DEX pairs)
make sync

# 4. Start the Rust API (:8080) and TanStack Start SSR web app (:3000)
make api
make web
```

Then open [http://localhost:3000](http://localhost:3000).

## Adding Paid / Custom RPC Keys (Optional)

Edit `.env` to add `ALCHEMY_API_KEY`, `DRPC_API_KEY`, or a custom RPC URL for Base, Robinhood Chain, Ethereum, BSC, X Layer, Ink, HyperEVM, or Hedera. The setup command renders the private config to the ignored `infra/erpc/.generated/erpc.yaml` and recreates the eRPC container.

```bash
make infra-up
```

## Running the Production Frontend

With the Rust API running, build and start the frontend from its directory. Set `PORT` or `HOST` to override the listener and `API_INTERNAL_URL` if the server needs a different API address. Browser calls use the frontend's same-origin API proxy by default. Set `VITE_API_URL` when building to use a separate browser-facing API origin.

```bash
cd frontend
pnpm build
pnpm start
```

## Market History

The stock page loads hourly samples separately from the main page data. The API exposes them at `/api/v1/stocks/{ticker}/history`. API consumers can also request the same hourly history on the detail endpoint with `?include_history=true`.

To preview the effect of keeping the last 90 days of stored snapshots, run this from `backend`. Add `--apply` to delete the older rows after reviewing the counts.

```bash
cargo run --bin indexer -- prune-history --keep-days 90
```

## Testing & Verification

```bash
make test
make build
```

The PostgreSQL regression tests create disposable databases. Run them with a test server URL that has database creation privileges.

```bash
cd backend
DATABASE_URL="$TEST_DATABASE_URL" cargo test --locked -p indexer --test persistence -- --ignored
```

## Uniswap Integration & ETHGlobal Agentic Markets Verification

StockChain integrates the **Uniswap Protocol** end-to-end — combining the **Uniswap Trading API** (`trade-api.gateway.uniswap.org/v1`) with a zero-key **direct on-chain Uniswap v4 / v3 / v2 quoter & Universal Router v2.1.2 + Permit2 execution engine** across all four EVM chains (**Base `8453`**, **Robinhood Chain `4663`**, **Ethereum `1`**, and **BNB Smart Chain `56`**).

- **Developer Feedback:** See [`FEEDBACK.md`](./FEEDBACK.md) for detailed Uniswap developer feedback (submitted via the Uniswap Developer Feedback Form).
- **Hybrid Routing (Zero-Key Out of the Box + Optional Trading API):**
  - When `UNISWAP_API_KEY` is set in `.env`, `/api/v1/uniswap/quote`, `/api/v1/uniswap/swap`, and `/api/v1/uniswap/order` proxy to the official Uniswap Trading API (`x-universal-router-version: 2.1.2`) supporting Classic v4/v3/v2 routing and gasless UniswapX orders (`DUTCH_V2`, `DUTCH_V3`, `PRIORITY`), keeping the API key strictly server-side.
  - When `UNISWAP_API_KEY` is unset — or when a user pins a specific Uniswap pool from the pair table — the Rust backend queries live on-chain **Uniswap v4** (`PositionManager.poolKeys(bytes25)` + `StateView.getSlot0` + `V4Quoter.quoteExactInputSingle`), **Uniswap v3** (`QuoterV2` 1-hop & 2-hop), and **Uniswap v2** (`UniswapV2Router02.getAmountsOut`), selects the highest-output route, compares execution price against StockChain's live issuer NAV/reference price, and encodes executable **`UniversalRouter#v2.1.2`** calldata (`V4_SWAP` / `V3_SWAP_EXACT_IN` / `V2_SWAP_EXACT_IN` + `PERMIT2_PERMIT` `0x0a` + `WRAP_ETH` / `UNWRAP_WETH`).
- **Agentic-Ready Execution Endpoints:** Both the web UI and autonomous agents can combine `GET /api/v1/stocks/{ticker}/decision` (venue/liquidity/dividend scoring) with `POST /api/v1/uniswap/quote` and `POST /api/v1/uniswap/swap` to inspect spreads vs NAV and obtain unsigned `UniversalRouter#v2.1.2` calldata.
- **Transparent 1 bps (`0.01%`) Interface Fee:** Configurable via `SWAP_FEE_BPS` (default `1` = `0.01%`) and `SWAP_FEE_RECIPIENT` in `.env`, settled atomically via native `UniversalRouter#v2.1.2` commands (`PERMIT2_TRANSFER_FROM` `0x02` / `TRANSFER` `0x05` on quote-currency buys; v4 `TAKE_PORTION` `0x10` or `PAY_PORTION` `0x06` + `SWEEP` `0x04` on sells) so collected fees arrive cleanly in USDC/USDG/USDT/ETH/BNB and are always disclosed net in the UI.

### Verified Official Uniswap Contracts Integrated

All contract addresses are sourced from `https://developers.uniswap.org/deployments.json` and verified on-chain across all four networks:

| Contract | Ethereum (`1`) | Base (`8453`) | Robinhood Chain (`4663`) | BNB Smart Chain (`56`) |
| --- | --- | --- | --- | --- |
| **Permit2** | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| **Universal Router (`v2.1.2`)** | `0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85` | `0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40` | `0x204FAca1764B154221e35c0d20aBb3c525710498` | `0xDc264714F68d84CF29BC605589405E78bDBE7C9f` |
| **v4 PoolManager** | `0x000000000004444c5dc75cB358380D2e3dE08A90` | `0x498581fF718922c3f8e6A244956aF099B2652b2b` | `0x8366a39CC670B4001A1121B8F6A443A643e40951` | `0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF` |
| **v4 PositionManager** | `0xbD216513d74C8cf14cf4747E6AaA6420FF64ee9e` | `0x7C5f5A4bBd8fD63184577525326123B519429bDc` | `0x58daec3116aae6D93017bAAea7749052E8a04fA7` | `0x7A4a5c919aE2541AeD11041A1AEeE68f1287f95b` |
| **v4 StateView** | `0x7fFE42C4a5DEeA5b0feC41C94C136Cf115597227` | `0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71` | `0xF3334192D15450CdD385c8B70e03f9A6bD9E673b` | `0xd13Dd3D6E93f276FAfc9Db9E6BB47C1180aeE0c4` |
| **v4 V4Quoter** | `0x99bd42B2B22e531f283b7F8a86dFf631EB16A9D1` | `0xE1A6C5803e3c44368b171BD680c7D32dfc92CA47` | `0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94` | `0x95C086d7fE28AdD842ee220fef225a777474d781` |
| **v3 QuoterV2** | `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` | `0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a` | `0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7` | `0x78D78E420Da98ad378D7799bE8f4AF69033EB077` |
| **v2 Router02** | `0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D` | `0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24` | `0x89e5DB8B5aA49aA85AC63f691524311AEB649eba` | `0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24` |

### Code Pointers for Verification

- **Uniswap v4 Live Pool Fee & Dynamic Fee Reader (`StateView.getSlot0` + `PositionManager.poolKeys`)**:
  - `backend/crates/rpc/src/pools.rs` (lines 9–164)
- **Uniswap v4/v3/v2 Contract Registry, Multi-Protocol Quoter, 1 bps Native Fee Engine, Permit2 & Universal Router `v2.1.2` Calldata Encoder + Trading API Client**:
  - `backend/crates/rpc/src/uniswap.rs`
    - Official 4-chain contract registry & 1 bps fee config: lines 15–401
    - On-chain v4 `PoolKey` recovery (`PositionManager.poolKeys` + `StateView.getSlot0`): lines 578–631
    - On-chain `V4Quoter.quoteExactInputSingle`, `QuoterV2`, and `V2Router02` concurrent best-route quoting (`quote_best_onchain`): lines 633–1090
    - Multicall3 ERC-20 + Permit2 allowance check & EIP-712 `PermitSingle` typed-data builder (`check_onchain_approvals`, `build_permit2_typed_data`): lines 1092–1284
    - Verified `UniversalRouter#v2.1.2` encoder (`PERMIT2_PERMIT` `0x0a`, `PERMIT2_TRANSFER_FROM` `0x02`, `TRANSFER` `0x05`, `V4_SWAP` `0x10` with `SWAP_EXACT_IN_SINGLE`/`SETTLE_ALL`/`TAKE_PORTION`/`TAKE_ALL`, `V3_SWAP_EXACT_IN` `0x00`, `V2_SWAP_EXACT_IN` `0x08`, `PAY_PORTION` `0x06`, `SWEEP` `0x04`, `WRAP_ETH` `0x0b`, `UNWRAP_WETH` `0x0c`): lines 1295–1681
    - Uniswap Trading API client (`check_approval`, `quote`, `swap`, `order` with `x-universal-router-version: 2.1.2`): lines 1694–1768
- **REST API Endpoints (`/api/v1/uniswap/*`) & Production Proxy**:
  - `backend/crates/api/src/uniswap_handlers.rs` (lines 43–765)
  - `backend/crates/api/src/main.rs` (routes registration, lines 148–170)
  - `frontend/server.mjs` (same-origin SSR proxy allowing `POST /api/v1/uniswap/*`, lines 18–45)
- **Wallet Connection (`wagmi` v2 + `viem` v2, EIP-6963 Discovery & Robinhood Chain 4663 Switching)**:
  - `frontend/src/lib/web3.ts` (lines 1–312)
  - `frontend/src/components/wallet/Web3Provider.tsx` & `frontend/src/components/wallet/WalletButton.tsx`
- **Uniswap Trading UI (Embedded on `/stocks/$ticker` + Dedicated `/trade` Page + Pool-Row Quick Swap)**:
  - `frontend/src/components/trade/UniswapSwapWidget.tsx` (Permit2 approval, EIP-712 `signTypedData`, Universal Router tx execution, UniswapX order submission, NAV spread diagnostics, multi-pool candidate comparison)
  - `frontend/src/routes/trade.tsx`, `frontend/src/routes/stocks.$ticker.tsx`, `frontend/src/components/stock/AllPairsTable.tsx`, `frontend/src/components/stock/DecisionHelper.tsx`
