ALTER TABLE token_deployments
    ADD COLUMN catalog_seen_at TIMESTAMPTZ,
    ADD COLUMN catalog_missing_runs SMALLINT NOT NULL DEFAULT 0;

CREATE INDEX underlyings_normalized_isin_idx
    ON underlyings (UPPER(isin)) WHERE isin IS NOT NULL;
