-- Expand to 5 active chains (Base, Robinhood Chain, Solana, Ethereum, BSC)
-- Add multi-stablecoin array per chain & seed Backpack Securities issuer

ALTER TABLE chains
    ADD COLUMN IF NOT EXISTS canonical_stablecoin_addresses TEXT[] NOT NULL DEFAULT '{}';

-- Backfill canonical stablecoin lists for existing chains and activate Solana & Ethereum
UPDATE chains
SET canonical_stablecoin_addresses = ARRAY['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913']
WHERE id = 'base';

UPDATE chains
SET canonical_stablecoin_addresses = ARRAY['0x5fc5360d0400a0fd4f2af552add042d716f1d168']
WHERE id = 'robinhood';

UPDATE chains
SET is_active = true,
    display_order = 3,
    canonical_stablecoin_addresses = ARRAY[
        'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
    ]
WHERE id = 'solana';

UPDATE chains
SET is_active = true,
    display_order = 4,
    canonical_stablecoin_addresses = ARRAY[
        '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
        '0xdac17f958d2ee523a2206206994597c13d831ec7'
    ]
WHERE id = 'ethereum';

INSERT INTO chains (
    id, evm_chain_id, name, short_name, architecture, dexscreener_chain_id,
    canonical_stablecoin_symbol, canonical_stablecoin_address, canonical_stablecoin_decimals,
    canonical_stablecoin_addresses,
    explorer_base_url, docs_url, rpc_public_url,
    sequencing_summary, bridge_summary, governance_summary, token_standard_summary,
    is_active, display_order
) VALUES (
    'bsc',
    56,
    'BNB Smart Chain',
    'BSC',
    'evm',
    'bsc',
    'USDT',
    '0x55d398326f99059fF775485246999027B3197955',
    18,
    ARRAY[
        '0x55d398326f99059ff775485246999027b3197955',
        '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
    ],
    'https://bscscan.com',
    'https://docs.bnbchain.org/',
    'https://bsc.drpc.org',
    'Proof-of-Staked-Authority (PoSA) with ~0.75–3s block times and PBS/MEV builder markets; verify slippage on large PancakeSwap orders.',
    'LayerZero / Wormhole / issuer-native omnichain mint-burn bridges.',
    'Validator & BNB governance proposals.',
    'BEP-20 / ERC-20 deployments for Ondo Global Markets (*on) and xStocks (*x) with PancakeSwap v3 and Uniswap v3/v4 liquidity.',
    true,
    5
)
ON CONFLICT (id) DO UPDATE SET
    is_active = true,
    display_order = 5,
    canonical_stablecoin_addresses = EXCLUDED.canonical_stablecoin_addresses;

-- Seed Backpack Securities issuer
INSERT INTO issuers (
    id, name, legal_entity, status, termination_notice,
    dividend_mode, dividend_chip_label, dividend_details, dividend_withholding_note, dividend_fee_note,
    buying_minting_summary, selling_redemption_summary, primary_access_type,
    primary_min_usd, creation_fee_bps, redemption_fee_bps, trading_hours_summary,
    legal_claim_type, custodian, security_agent, share_lending_policy,
    geographic_restrictions, material_limitations, source_links, display_order
) VALUES (
    'backpack',
    'Backpack Securities',
    'Backpack Securities SPV (UCC Article 8 Entitlement Structure)',
    'active',
    NULL,
    'auto_reinvest_backing',
    'Entitled via SPV · Check Terms',
    'Backpack tokenized equities (*.US on Solana) represent 1:1 claims on underlying shares held via its SPV structure with two-way brokerage conversion. Dividend and corporate action handling follows Backpack Securities account & SPV rules; verify current distribution mechanics before holding through ex-dividend dates.',
    'Subject to applicable US dividend withholding rules based on holder tax residency and onboarding documentation.',
    'Check Backpack Securities schedule for withdrawal and corporate-action processing fees.',
    'Trade existing *.US SPL tokens 24/7 on Solana DEXs (Raydium, Meteora, Orca, Jupiter), or mint directly from brokerage entitlements via Backpack Securities'' Mint & Redeem API (KYC + ED25519 API auth required).',
    'Sell on Solana secondary DEXs or redeem on-chain tokens back into traditional brokerage-held shares / cash via Backpack Securities after onboarding and compliance verification.',
    'kyc_retail_and_inst',
    NULL,
    NULL,
    NULL,
    'Primary brokerage conversion supports US Pre-Market, Regular, and Post-Market sessions per security; Solana DEX liquidity trades 24/7.',
    '1:1 SPV-backed security entitlement (UCC Article 8 framework under New York law) with two-way conversion between on-chain Solana SPL tokens and brokerage shares.',
    'Regulated US brokerage/custody partners via Backpack Securities SPV',
    NULL,
    'Verify current Backpack Securities custody and rehypothecation disclosures.',
    'Primary mint/redeem and exchange accounts require KYC and depend on supported jurisdictions.',
    'Secondary Solana DEX holders must onboard with Backpack Securities to exercise direct two-way brokerage redemption.',
    '[
      {"label": "Backpack Exchange", "url": "https://backpack.exchange"},
      {"label": "Backpack Public Securities API", "url": "https://api.backpack.exchange/api/v1/securities"}
    ]'::jsonb,
    4
)
ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    legal_entity = EXCLUDED.legal_entity,
    dividend_mode = EXCLUDED.dividend_mode,
    dividend_chip_label = EXCLUDED.dividend_chip_label,
    dividend_details = EXCLUDED.dividend_details,
    buying_minting_summary = EXCLUDED.buying_minting_summary,
    selling_redemption_summary = EXCLUDED.selling_redemption_summary,
    trading_hours_summary = EXCLUDED.trading_hours_summary,
    legal_claim_type = EXCLUDED.legal_claim_type,
    source_links = EXCLUDED.source_links,
    display_order = EXCLUDED.display_order;

UPDATE issuers SET display_order = 5 WHERE id = 'xstocks';
UPDATE issuers SET display_order = 6 WHERE id = 'ondo';
UPDATE issuers SET display_order = 7 WHERE id = 'swarmx';
