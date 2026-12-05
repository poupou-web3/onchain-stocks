ALTER TABLE market_snapshots ADD COLUMN dex_observed_at TIMESTAMPTZ;
ALTER TABLE chain_snapshots ADD COLUMN dex_observed_at TIMESTAMPTZ;

CREATE UNIQUE INDEX market_snapshots_dex_observation
    ON market_snapshots (deployment_id, dex_observed_at);
CREATE UNIQUE INDEX chain_snapshots_dex_observation
    ON chain_snapshots (chain_id, dex_observed_at);
