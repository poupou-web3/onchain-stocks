# StockChain — Tokenized Stocks Explorer & Decision Platform

Cross-device, SEO-first web application and Rust indexing backend for comparing **tokenized stocks** across **5 chains** — **Base (`8453`)**, **Robinhood Chain (`4663`)**, **Solana**, **Ethereum (`1`)**, and **BNB Smart Chain (`56`)** — and **6 active issuers** (**Coinbase**, **Robinhood**, **Dinari**, **xStocks / Backed**, **Ondo Global Markets**, and **Backpack Securities**), built with a non-blended **`Provider × Chain`** liquidity model so multi-chain / multi-issuer liquidity is never mis-aggregated.

## Stack

- **Frontend**: TanStack Start (Vite 8 + React 19 + TanStack Router + TanStack Query + Tailwind CSS v4) with full SSR, dynamic SEO `<head>` + JSON-LD + `/sitemap.xml` + `/robots.txt`, mobile-first responsive UI + bottom tab bar, saved `localStorage` Favorites Watchlist Verdict, `Provider × Chain` Liquidity Matrix, and installable PWA manifest.
- **Backend**: Rust workspace (`domain`, `rpc`, `indexer`, `api`) using Axum, Tokio, SQLx, Alloy (`sol!` ABI + Multicall3 + Uniswap v4 `StateView` / V3 / Algebra pool fee reader + EIP-7201 storage reader), Solana JSON-RPC (`getMultipleAccounts` SPL / Token-2022 `scaledUiAmountConfig`), and Reqwest.
- **Database**: PostgreSQL 17 (relational catalog + deduplicated all-pairs DEX pools + time-series `market_snapshots`).
- **RPC Layer**: **eRPC** (`ghcr.io/erpc/erpc`) configured with zero-key public dRPC + official public RPC endpoints and automatic failover across all 4 EVM chains (`8453`, `4663`, `1`, `56`), plus direct Solana RPC failover (`solana-rpc.publicnode.com` + `api.mainnet-beta.solana.com`) and drop-in upgrade via `ALCHEMY_API_KEY`, `DRPC_API_KEY`, `SOLANA_RPC_URL`, or custom RPC URLs in `.env`.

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

Edit `.env` to add `ALCHEMY_API_KEY`, `DRPC_API_KEY`, or a custom RPC URL for Base, Robinhood Chain, Ethereum, or BSC. The setup command renders the private config to the ignored `infra/erpc/.generated/erpc.yaml` and recreates the eRPC container.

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
