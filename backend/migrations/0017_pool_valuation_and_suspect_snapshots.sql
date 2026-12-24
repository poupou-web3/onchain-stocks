-- Keep what the aggregator reported next to the TVL we trust, and when liquidity was last seen,
-- so a pool that briefly drops out of the API is not recorded as having lost all its liquidity.
ALTER TABLE dex_pools
    ADD COLUMN reported_tvl_usd DOUBLE PRECISION,
    ADD COLUMN tvl_observed_at TIMESTAMPTZ,
    ADD COLUMN valuation_note TEXT;

UPDATE dex_pools
SET reported_tvl_usd = tvl_usd,
    tvl_observed_at = synced_at
WHERE tvl_usd > 0;

-- Snapshots flagged by `indexer repair-history` stay stored but are left out of charts.
ALTER TABLE market_snapshots ADD COLUMN is_suspect BOOLEAN NOT NULL DEFAULT false;

-- Binance publishes the price of one underlying share, not of one token. Stored as a token price it
-- was wrong for every bStock whose multiplier is not 1 (SNDKB: $90 instead of $718).
UPDATE token_deployments
SET underlying_bid_usd = nav_price_usd,
    underlying_ask_usd = nav_price_usd,
    nav_price_usd = NULL,
    nav_updated_at = NULL,
    token_bid_usd = NULL,
    token_ask_usd = NULL
WHERE issuer_id = 'binance'
  AND nav_price_usd IS NOT NULL;
