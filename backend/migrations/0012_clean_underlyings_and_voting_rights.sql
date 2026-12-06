-- 1. Clean issuer-specific marketing blurbs and Hedera HTS spoke memos that previously
--    overwrote issuer-agnostic underlying company descriptions & names.
UPDATE underlyings
SET description = NULL,
    updated_at = NOW()
WHERE description ILIKE '%Hedera spoke%'
   OR description ILIKE '%Ondo Tokenized%'
   OR description ILIKE '%xStock%'
   OR description ILIKE '%Coinbase Tokenized Stock%'
   OR description ILIKE '%Robinhood tokenized equity%';

UPDATE underlyings
SET name = BTRIM(
        REGEXP_REPLACE(
            REGEXP_REPLACE(name, '^\[DEPRECATED\]\s*', '', 'i'),
            '\s+xStock$',
            '',
            'i'
        )
    ),
    updated_at = NOW()
WHERE name ~* '(^\[DEPRECATED\]|\s+xStock$)';

-- 2. Expose an explicit shareholder voting_rights field on issuers so the API and UI
--    surface voting rights as a first-class issuer fact.
ALTER TABLE issuers
    ADD COLUMN IF NOT EXISTS voting_rights TEXT NOT NULL DEFAULT '';

UPDATE issuers SET voting_rights = 'No direct on-chain voting rights; check issuer disclosures for vested registered bare-trust holders.' WHERE id = 'coinbase';
UPDATE issuers SET voting_rights = 'No shareholder voting rights (secured limited-recourse debt security providing economic exposure only).' WHERE id = 'robinhood';
UPDATE issuers SET voting_rights = 'No automatic on-chain voting rights; proxy voting depends on specific dShares program and KYC brokerage terms.' WHERE id = 'dinari';
UPDATE issuers SET voting_rights = 'No direct on-chain voting rights; voting requires converting SPL tokens into brokerage shares via a KYC-approved Backpack account.' WHERE id = 'backpack';
UPDATE issuers SET voting_rights = 'No shareholder voting rights (bearer debt tracker certificate backed by underlying collateral).' WHERE id = 'xstocks';
UPDATE issuers SET voting_rights = 'No shareholder voting rights (limited-recourse total-return tracker obligation).' WHERE id = 'ondo';
UPDATE issuers SET voting_rights = 'No shareholder voting rights (bridged Hedera HTS spoke of Robinhood limited-recourse debt tokens).' WHERE id = 'sodax';
UPDATE issuers SET voting_rights = 'None (terminated programme in liquidation claim phase).' WHERE id = 'swarmx';
