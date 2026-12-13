-- Clear legacy misaligned ISINs originally imported from Ondo's CSV so canonical ticker/ISIN
-- matching succeeds cleanly for xStocks, Reality Finance, and Robinhood catalogs.
UPDATE underlyings
SET isin = NULL, updated_at = NOW()
WHERE (ticker, isin) IN (
    ('LI', 'IE00BZ12WP82'),
    ('TCOM', 'US00206R1023'),
    ('CIFR', 'US17253J1060'),
    ('SATS', 'US2787681061'),
    ('GEMI', 'US3696043013'),
    ('TM', 'US4642874329')
);
