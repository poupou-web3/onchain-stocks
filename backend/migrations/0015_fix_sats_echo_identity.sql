-- Resolve the recycled SATS ticker collision between:
--   - EchoStar Corporation (ISIN US2787681061, current ticker ECHO; legacy ticker SATS on Robinhood/Backpack)
--   - Strive, Inc. 15% Series A Perpetual Preferred Stock (ISIN US8629454096, current ticker SATS on Ondo)
--
-- Re-points only the EchoStar deployments to ECHO while preserving token_deployments.id,
-- token_symbol ('SATS' / 'SATS.US'), pools, and historical snapshots.

-- 1. Clear stale EchoStar ISIN from SATS if still present.
UPDATE underlyings
SET isin = NULL, updated_at = NOW()
WHERE ticker = 'SATS' AND UPPER(isin) = 'US2787681061';

-- 2. Ensure ECHO exists only when an EchoStar deployment is actually present (keeps empty test DBs clean).
INSERT INTO underlyings (ticker, isin, name, instrument_type)
SELECT 'ECHO', 'US2787681061', 'EchoStar Corporation', 'Stock'
WHERE EXISTS (
    SELECT 1 FROM token_deployments
    WHERE (chain_id = 'robinhood' AND contract_address = '0x95052ddcd5dc25641657424a8cf04834997e1730')
       OR (chain_id = 'solana' AND contract_address = 'SATSVFot33pCnyMKXDemZhLsA1fHpi7EsDt1vdJU3Fx')
)
ON CONFLICT (ticker) DO UPDATE
SET isin = COALESCE(underlyings.isin, EXCLUDED.isin),
    updated_at = NOW();

-- 3. Move Robinhood (SATS) and Backpack (SATS.US) EchoStar deployments to ECHO.
UPDATE token_deployments
SET underlying_id = (SELECT id FROM underlyings WHERE ticker = 'ECHO'),
    updated_at = NOW()
WHERE (
        (chain_id = 'robinhood' AND issuer_id = 'robinhood' AND contract_address = '0x95052ddcd5dc25641657424a8cf04834997e1730')
        OR (chain_id = 'solana' AND issuer_id = 'backpack' AND contract_address = 'SATSVFot33pCnyMKXDemZhLsA1fHpi7EsDt1vdJU3Fx')
      )
  AND underlying_id IS DISTINCT FROM (SELECT id FROM underlyings WHERE ticker = 'ECHO')
  AND EXISTS (SELECT 1 FROM underlyings WHERE ticker = 'ECHO');

-- 4. Restore Strive SATS Preferred's verified ISIN on SATS if unset and unused elsewhere.
UPDATE underlyings
SET isin = 'US8629454096', updated_at = NOW()
WHERE ticker = 'SATS'
  AND isin IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM underlyings WHERE UPPER(isin) = 'US8629454096'
  );
