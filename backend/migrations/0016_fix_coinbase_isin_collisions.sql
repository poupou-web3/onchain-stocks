-- Resolve the remaining two Coinbase Base catalog ISIN collisions:
--   1. CLOA (iShares AAA CLO Active ETF) inherited Cipher Digital's ISIN (US17253J1060)
--      from Ondo's legacy misaligned CSV, while migration 0014 cleared CIFR's ISIN to NULL.
--      Clear CLOA's bogus US17253J1060 to NULL (note: CLOA's real ISIN US0925285043 is
--      currently sitting on CLOI from the same legacy CSV shift — left for a separate audit)
--      and restore CIFR's verified ISIN (US17253J1060).
--   2. HON (Honeywell) changed ISIN from US4385161066 to US4385162056 on June 29, 2026
--      after the Honeywell Aerospace (HONA) spin-off and 1-for-2 reverse stock split.
--      Both ISINs are aliased in persistence::canonical_isin_alias.

-- 1. Clear CLOA's bogus CIFR ISIN (US17253J1060).
UPDATE underlyings
SET isin = NULL, updated_at = NOW()
WHERE ticker = 'CLOA' AND UPPER(isin) = 'US17253J1060';

-- 2. Restore CIFR's real ISIN (US17253J1060) when unset and unused elsewhere.
UPDATE underlyings
SET isin = 'US17253J1060', updated_at = NOW()
WHERE ticker = 'CIFR'
  AND isin IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM underlyings WHERE UPPER(isin) = 'US17253J1060'
  );

-- 3. Advance HON to its post-June-2026 corporate-action ISIN (US4385162056).
UPDATE underlyings
SET isin = 'US4385162056', updated_at = NOW()
WHERE ticker = 'HON'
  AND UPPER(isin) = 'US4385161066'
  AND NOT EXISTS (
      SELECT 1 FROM underlyings WHERE UPPER(isin) = 'US4385162056'
  );
