-- Cached bytes32-pool fees used a heuristic that could mistake dynamic or
-- unsupported pools for fixed, zero-fee pools. Recompute the derived values.
UPDATE dex_pools
SET fee_pips = NULL, fee_is_dynamic = FALSE
WHERE pair_address ~ '^0x[0-9a-fA-F]{64}$';
