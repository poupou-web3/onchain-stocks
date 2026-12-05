CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Supported & planned blockchain networks
CREATE TABLE IF NOT EXISTS chains (
    id TEXT PRIMARY KEY,
    evm_chain_id BIGINT,
    name TEXT NOT NULL,
    short_name TEXT NOT NULL,
    architecture TEXT NOT NULL CHECK (architecture IN ('evm', 'svm')),
    dexscreener_chain_id TEXT NOT NULL,
    canonical_stablecoin_symbol TEXT NOT NULL,
    canonical_stablecoin_address TEXT NOT NULL,
    canonical_stablecoin_decimals SMALLINT NOT NULL DEFAULT 6,
    explorer_base_url TEXT NOT NULL,
    docs_url TEXT NOT NULL,
    rpc_public_url TEXT NOT NULL,
    sequencing_summary TEXT NOT NULL,
    bridge_summary TEXT NOT NULL,
    governance_summary TEXT NOT NULL,
    token_standard_summary TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    display_order SMALLINT NOT NULL DEFAULT 100,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Tokenized stock issuers & structured legal/dividend/mechanics metadata
CREATE TABLE IF NOT EXISTS issuers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    legal_entity TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'terminated')),
    termination_notice TEXT,
    dividend_mode TEXT NOT NULL CHECK (dividend_mode IN (
        'auto_reinvest_multiplier',
        'cash_stablecoin_kyc',
        'auto_reinvest_wrapper',
        'auto_reinvest_rebase',
        'auto_reinvest_backing',
        'terminated'
    )),
    dividend_chip_label TEXT NOT NULL,
    dividend_details TEXT NOT NULL,
    dividend_withholding_note TEXT NOT NULL,
    dividend_fee_note TEXT NOT NULL,
    buying_minting_summary TEXT NOT NULL,
    selling_redemption_summary TEXT NOT NULL,
    primary_access_type TEXT NOT NULL CHECK (primary_access_type IN (
        'ap_only',
        'kyc_retail_and_inst',
        'kyc_non_us',
        'terminated'
    )),
    primary_min_usd DOUBLE PRECISION,
    creation_fee_bps DOUBLE PRECISION,
    redemption_fee_bps DOUBLE PRECISION,
    trading_hours_summary TEXT NOT NULL,
    legal_claim_type TEXT NOT NULL,
    custodian TEXT NOT NULL,
    security_agent TEXT,
    share_lending_policy TEXT NOT NULL,
    geographic_restrictions TEXT NOT NULL,
    material_limitations TEXT NOT NULL,
    source_links JSONB NOT NULL DEFAULT '[]'::jsonb,
    display_order SMALLINT NOT NULL DEFAULT 100,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Canonical underlying securities (stocks / ETFs)
CREATE TABLE IF NOT EXISTS underlyings (
    id BIGSERIAL PRIMARY KEY,
    ticker TEXT NOT NULL UNIQUE,
    isin TEXT,
    name TEXT NOT NULL,
    instrument_type TEXT NOT NULL DEFAULT 'Unclassified',
    description TEXT,
    logo_url TEXT,
    sector TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_underlyings_isin ON underlyings (isin) WHERE isin IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_underlyings_name_trgm ON underlyings USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_underlyings_ticker_trgm ON underlyings USING gin (ticker gin_trgm_ops);

-- 4. Issuer-chain token deployments
CREATE TABLE IF NOT EXISTS token_deployments (
    id BIGSERIAL PRIMARY KEY,
    underlying_id BIGINT NOT NULL REFERENCES underlyings(id) ON DELETE CASCADE,
    chain_id TEXT NOT NULL REFERENCES chains(id),
    issuer_id TEXT NOT NULL REFERENCES issuers(id),
    contract_address TEXT NOT NULL,
    wrapper_address TEXT,
    is_wrapped BOOLEAN NOT NULL DEFAULT false,
    token_symbol TEXT NOT NULL,
    token_name TEXT NOT NULL,
    decimals SMALLINT NOT NULL DEFAULT 18,
    dividend_mode_override TEXT CHECK (dividend_mode_override IS NULL OR dividend_mode_override IN (
        'auto_reinvest_multiplier',
        'cash_stablecoin_kyc',
        'auto_reinvest_wrapper',
        'auto_reinvest_rebase',
        'auto_reinvest_backing',
        'terminated'
    )),
    dividend_chip_override TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    redeem_paused BOOLEAN,
    is_trading_halted BOOLEAN,
    trading_capabilities JSONB,
    first_mint_date TIMESTAMPTZ,
    catalog_source_url TEXT NOT NULL,

    -- Live on-chain state (via eRPC + Multicall3)
    raw_total_supply DOUBLE PRECISION,
    raw_total_supply_raw TEXT,
    ui_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    ui_multiplier_raw TEXT,
    pending_multiplier DOUBLE PRECISION,
    multiplier_effective_at TIMESTAMPTZ,
    onchain_synced_at TIMESTAMPTZ,

    -- Issuer reference / indicative market data
    nav_price_usd DOUBLE PRECISION,
    nav_updated_at TIMESTAMPTZ,
    underlying_bid_usd DOUBLE PRECISION,
    underlying_ask_usd DOUBLE PRECISION,
    token_bid_usd DOUBLE PRECISION,
    token_ask_usd DOUBLE PRECISION,
    underlying_daily_volume_shares DOUBLE PRECISION,
    primary_mint_burn_usd_24h DOUBLE PRECISION,
    primary_mint_burn_tokens_24h DOUBLE PRECISION,
    reference_price_updated_at TIMESTAMPTZ,

    -- Precomputed DEX rollups across ALL observed pairs + canonical stablecoin pairs
    observed_pool_count INTEGER NOT NULL DEFAULT 0,
    stable_pool_count INTEGER NOT NULL DEFAULT 0,
    is_dex_truncated BOOLEAN NOT NULL DEFAULT false,
    all_tvl_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    stable_tvl_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    all_volume_24h_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    stable_volume_24h_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    largest_pool_tvl_usd DOUBLE PRECISION,
    largest_pool_volume_24h_usd DOUBLE PRECISION,
    largest_pool_dex TEXT,
    largest_pool_quote TEXT,
    largest_pool_price_usd DOUBLE PRECISION,
    largest_pool_pair_url TEXT,
    largest_stable_tvl_usd DOUBLE PRECISION,
    largest_stable_volume_24h_usd DOUBLE PRECISION,
    largest_stable_dex TEXT,
    largest_stable_quote TEXT,
    largest_stable_price_usd DOUBLE PRECISION,
    largest_stable_pair_url TEXT,
    dex_synced_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (chain_id, contract_address)
);

CREATE INDEX IF NOT EXISTS idx_deployments_underlying ON token_deployments (underlying_id);
CREATE INDEX IF NOT EXISTS idx_deployments_chain ON token_deployments (chain_id);
CREATE INDEX IF NOT EXISTS idx_deployments_issuer ON token_deployments (issuer_id);
CREATE INDEX IF NOT EXISTS idx_deployments_all_tvl ON token_deployments (all_tvl_usd DESC);
CREATE INDEX IF NOT EXISTS idx_deployments_stable_tvl ON token_deployments (stable_tvl_usd DESC);
CREATE INDEX IF NOT EXISTS idx_deployments_all_vol ON token_deployments (all_volume_24h_usd DESC);
CREATE INDEX IF NOT EXISTS idx_deployments_symbol_lower ON token_deployments (LOWER(token_symbol));
CREATE INDEX IF NOT EXISTS idx_deployments_contract_lower ON token_deployments (LOWER(contract_address));

-- 5. Deduplicated observed DEX trading pairs (ALL pairs, never limited to stablecoins)
CREATE TABLE IF NOT EXISTS dex_pools (
    id BIGSERIAL PRIMARY KEY,
    chain_id TEXT NOT NULL REFERENCES chains(id),
    pair_address TEXT NOT NULL,
    dex_id TEXT NOT NULL,
    labels TEXT[] NOT NULL DEFAULT '{}',
    base_token_address TEXT NOT NULL,
    base_token_symbol TEXT NOT NULL,
    base_token_name TEXT NOT NULL,
    quote_token_address TEXT NOT NULL,
    quote_token_symbol TEXT NOT NULL,
    quote_token_name TEXT NOT NULL,
    pair_category TEXT NOT NULL CHECK (pair_category IN (
        'canonical_stable',
        'other_stable',
        'crypto',
        'stock_pair',
        'other'
    )),
    is_canonical_stable_pair BOOLEAN NOT NULL DEFAULT false,
    stablecoin_symbol TEXT,
    price_native DOUBLE PRECISION,
    price_usd DOUBLE PRECISION,
    tvl_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    base_reserve DOUBLE PRECISION,
    quote_reserve DOUBLE PRECISION,
    volume_24h_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    volume_6h_usd DOUBLE PRECISION,
    volume_1h_usd DOUBLE PRECISION,
    txns_24h_buys INTEGER NOT NULL DEFAULT 0,
    txns_24h_sells INTEGER NOT NULL DEFAULT 0,
    price_change_24h_pct DOUBLE PRECISION,
    fdv_usd DOUBLE PRECISION,
    market_cap_usd DOUBLE PRECISION,
    pair_url TEXT NOT NULL,
    pair_created_at TIMESTAMPTZ,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (chain_id, pair_address)
);

CREATE INDEX IF NOT EXISTS idx_dex_pools_chain_tvl ON dex_pools (chain_id, tvl_usd DESC);
CREATE INDEX IF NOT EXISTS idx_dex_pools_chain_vol ON dex_pools (chain_id, volume_24h_usd DESC);
CREATE INDEX IF NOT EXISTS idx_dex_pools_category ON dex_pools (pair_category);

-- 6. Many-to-many links between deduplicated pools and tracked deployments
CREATE TABLE IF NOT EXISTS pool_token_links (
    pool_id BIGINT NOT NULL REFERENCES dex_pools(id) ON DELETE CASCADE,
    deployment_id BIGINT NOT NULL REFERENCES token_deployments(id) ON DELETE CASCADE,
    token_side TEXT NOT NULL CHECK (token_side IN ('base', 'quote')),
    PRIMARY KEY (pool_id, deployment_id, token_side)
);

CREATE INDEX IF NOT EXISTS idx_pool_links_deployment ON pool_token_links (deployment_id);

-- 7. Historical token market & multiplier snapshots
CREATE TABLE IF NOT EXISTS market_snapshots (
    id BIGSERIAL PRIMARY KEY,
    deployment_id BIGINT NOT NULL REFERENCES token_deployments(id) ON DELETE CASCADE,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    all_tvl_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    stable_tvl_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    all_volume_24h_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    stable_volume_24h_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    observed_pool_count INTEGER NOT NULL DEFAULT 0,
    spot_price_usd DOUBLE PRECISION,
    nav_price_usd DOUBLE PRECISION,
    raw_total_supply DOUBLE PRECISION,
    ui_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0
);

CREATE INDEX IF NOT EXISTS idx_market_snapshots_dep_time ON market_snapshots (deployment_id, captured_at DESC);

-- 8. Historical chain-level aggregate snapshots
CREATE TABLE IF NOT EXISTS chain_snapshots (
    id BIGSERIAL PRIMARY KEY,
    chain_id TEXT NOT NULL REFERENCES chains(id) ON DELETE CASCADE,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    catalog_entries INTEGER NOT NULL,
    tokens_with_pools INTEGER NOT NULL,
    tokens_with_stable_pools INTEGER NOT NULL,
    unique_pairs INTEGER NOT NULL,
    stable_pairs INTEGER NOT NULL,
    all_tvl_usd DOUBLE PRECISION NOT NULL,
    stable_tvl_usd DOUBLE PRECISION NOT NULL,
    all_volume_24h_usd DOUBLE PRECISION NOT NULL,
    stable_volume_24h_usd DOUBLE PRECISION NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chain_snapshots_chain_time ON chain_snapshots (chain_id, captured_at DESC);

-- 9. Sync observability log
CREATE TABLE IF NOT EXISTS sync_runs (
    id BIGSERIAL PRIMARY KEY,
    adapter_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'success', 'error')),
    items_processed INTEGER NOT NULL DEFAULT 0,
    duration_ms BIGINT NOT NULL DEFAULT 0,
    error_message TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_adapter_time ON sync_runs (adapter_name, started_at DESC);
