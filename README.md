# Stocks 0nchain

**Live app:** [https://stocks.0nchain.dev/](https://stocks.0nchain.dev/)

Cross-chain explorer and non-custodial swap router for **tokenized stocks**, built with a non-blended **`Issuer × Chain`** liquidity model so venues across different issuers and chains are never falsely merged.

## Data Sources & Indexing

The Rust indexer (`backend/crates/indexer`) collects and reconciles data from three layers into PostgreSQL:

1. **Issuer catalogs & contract registries**
   - Adapters for **Coinbase** (Base), **Robinhood** (Robinhood Chain), **Dinari** (on-chain factory / EIP-7201 storage), **xStocks / Backed**, **Ondo Global Markets**, **Backpack Securities**, and **SODAX** (Hedera HTS spoke tokens).
   - Active liquidity chains: **Base (`8453`)**, **Robinhood Chain (`4663`)**, **Solana**, **Ethereum (`1`)**, **BNB Smart Chain (`56`)**, and **Hedera (`295`)**, with catalog support for **X Layer (`196`)**, **Ink (`57073`)**, **HyperEVM (`999`)**, and **TON**.
2. **On-chain state & share-multiplier reads**
   - EVM Multicall3 reads for ERC-20 supply, ERC-8056 `uiMultiplier()`, ERC-4626 wrapper exchange rates, and Uniswap v4 live fees (`PositionManager.poolKeys` + `StateView.getSlot0`).
   - Solana JSON-RPC `getMultipleAccounts` reads for SPL / Token-2022 `scaledUiAmountConfig` multipliers.
   - Hedera Mirror Node lookups for HTS token metadata and supply.
3. **DEX pools, liquidity & pricing**
   - Pool liquidity (TVL), 24h volume, and spot prices indexed from **DEX Screener**, **GeckoTerminal**, and **SaucerSwap** (Hedera), deduplicated per pool and stored alongside periodic historical snapshots (`market_snapshots`).

## Swap Execution

Stocks 0nchain is **non-custodial** and never holds user funds:

- **EVM chains (Ethereum, Base, Robinhood Chain, BNB Smart Chain):** Quotes and builds unsigned **`UniversalRouter v2.1.2`** + **Permit2** transactions across Uniswap v4, v3, and v2 (`backend/crates/rpc/src/uniswap.rs`). Uses the Uniswap Trading API when `UNISWAP_API_KEY` is configured, and falls back automatically to direct on-chain quoting (`V4Quoter`, `QuoterV2`, `Router02`) with zero API keys required.
- **Solana:** Links directly to Jupiter with the selected pair pre-filled.
- **Interface fee:** Optional transparent fee configured via `SWAP_FEE_BPS` and `SWAP_FEE_RECIPIENT` (disabled unless a recipient address is set).

## Architecture & Deployment

- **Frontend (`frontend/`):** TanStack Start (Vite 8, React 19, TanStack Router/Query, Tailwind CSS v4, lazy-loaded `wagmi` + `viem`) with SSR, dynamic SEO metadata, `/sitemap.xml`, `/robots.txt`, and `/llms.txt`.
- **Backend (`backend/`):** Rust workspace (`domain`, `rpc`, `indexer`, `api`) built with Axum, Tokio, SQLx, and Alloy.
- **Production topology:**
  - **Edge SSR & Proxy:** Cloudflare Worker (`frontend/src/worker.ts`) renders pages at the edge and proxies `/api/v1/*`, `/mcp`, `/openapi.json`, and `/.well-known/*` to backend origins.
  - **Stateless API services:** Containerized Rust API (`backend/Dockerfile`) deployed as isolated workloads via `SERVICE_MODE` (`api` for public reads, `trade` for swap quoting/calldata, `agent` for MCP & x402), enforcing origin-secret authentication from the edge proxy and Cloudflare Turnstile verification on swap endpoints.
  - **Scheduled indexing:** Stateless indexer jobs refresh DEX pools, historical snapshots, and issuer catalogs on separate cadences into PostgreSQL.
  - **Local RPC failover:** Optional [eRPC](https://github.com/erpc/erpc) proxy (`infra/erpc/render-config.sh`) configured out of the box with public RPCs and optional `ALCHEMY_API_KEY` / `DRPC_API_KEY` / custom RPC overrides.

## Local Quickstart

```bash
# 1. Copy environment config (works with zero API keys; optional paid RPC / Uniswap keys)
cp .env.example .env

# 2. Start PostgreSQL (:5439) and eRPC (:4000)
make infra-up

# 3. Run an initial live sync (catalogs, on-chain multipliers, and DEX pools)
make sync

# 4. Start the Rust API (:8080) and TanStack Start SSR web app (:3000)
make api
make web
```

Open [http://localhost:3000](http://localhost:3000).

To preview pruning historical snapshots older than 90 days (pass `--apply` to delete):

```bash
cd backend && cargo run --bin indexer -- prune-history --keep-days 90
```

Snapshots recorded before pool prices were validated can contain TVL and price spikes. Preview which ones would be left out of the charts (pass `--apply` to flag them; nothing is deleted):

```bash
cd backend && cargo run --bin indexer -- repair-history
```

## Production Node Build (Self-Hosted)

```bash
cd frontend
pnpm build
pnpm start
```

Set `PORT`, `HOST`, `API_INTERNAL_URL`, and `SITE_URL` / `VITE_SITE_URL` as needed. Browser requests use the frontend's same-origin `/api` proxy by default.

## Agent & MCP Interfaces

- **MCP (Streamable HTTP):** `POST /mcp` (JSON-RPC 2.0)
- **Discovery manifests:** `/openapi.json`, `/.well-known/agent-card.json`, `/.well-known/x402.json`
- **Paid x402 endpoints:** `/api/v1/agent/*` (Base USDC and Hedera Blocky402 rails; disabled in local dev by default)
- **Hedera HCS ledger CLI:** See [`agents/hedera-ledger/README.md`](./agents/hedera-ledger/README.md)

## Testing

```bash
make test
make build
```

PostgreSQL persistence regression tests create disposable databases and require a `DATABASE_URL` with `CREATE DATABASE` privileges:

```bash
cd backend
DATABASE_URL="$TEST_DATABASE_URL" cargo test --locked -p indexer --test persistence -- --ignored
```
