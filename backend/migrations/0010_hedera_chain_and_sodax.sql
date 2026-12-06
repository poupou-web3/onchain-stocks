-- Add Hedera Hashgraph (EVM 295) as active chain #10 and seed SODAX (Robinhood Spoke) issuer
-- for the live HTS tokenized equities bridged to Hedera via SODAX × HashPack.

ALTER TABLE chains
    DROP CONSTRAINT IF EXISTS chains_dex_data_source_check;

ALTER TABLE chains
    ADD CONSTRAINT chains_dex_data_source_check CHECK (
        dex_data_source IN ('dexscreener', 'geckoterminal', 'saucerswap')
    );

INSERT INTO chains (
    id, evm_chain_id, name, short_name, architecture, dexscreener_chain_id,
    dex_data_source, geckoterminal_network_id,
    canonical_stablecoin_symbol, canonical_stablecoin_address, canonical_stablecoin_decimals,
    canonical_stablecoin_addresses,
    explorer_base_url, docs_url, rpc_public_url,
    sequencing_summary, bridge_summary, governance_summary, token_standard_summary,
    is_active, display_order
) VALUES (
    'hedera',
    295,
    'Hedera',
    'Hedera',
    'evm',
    'hedera',
    'saucerswap',
    'hedera-hashgraph',
    'USDC',
    '0x000000000000000000000000000000000006f89a',
    6,
    ARRAY[
        '0x000000000000000000000000000000000006f89a',
        '0x0000000000000000000000000000000000101ae3'
    ],
    'https://hashscan.io/mainnet',
    'https://docs.hedera.com/',
    'https://mainnet.hashio.io/api',
    'Hashgraph aBFT consensus with ~3s deterministic finality, fair timestamp ordering, and predictable USD-denominated fees paid in HBAR; native HTS tokens expose EVM addresses on chain ID 295.',
    'SODAX cross-chain intent solver bridges Robinhood Chain stock tokens to Hedera HTS spoke tokens (treasury 0.0.10495816); native Circle USDC (0.0.456858) settles natively on HTS.',
    'Hedera Governing Council (global enterprises & institutions) with Linux Foundation Decentralized Trust (Project Hiero) open-source codebase.',
    'Hedera Token Service (HTS) 8-decimal spoke tokens (0.0.x entities mapped to 0x000... EVM addresses) for Robinhood tokenized equities via SODAX × HashPack; native SaucerSwap DEX depth is currently minimal.',
    true,
    10
)
ON CONFLICT (id) DO UPDATE SET
    evm_chain_id = EXCLUDED.evm_chain_id,
    name = EXCLUDED.name,
    short_name = EXCLUDED.short_name,
    architecture = EXCLUDED.architecture,
    dexscreener_chain_id = EXCLUDED.dexscreener_chain_id,
    dex_data_source = EXCLUDED.dex_data_source,
    geckoterminal_network_id = EXCLUDED.geckoterminal_network_id,
    canonical_stablecoin_symbol = EXCLUDED.canonical_stablecoin_symbol,
    canonical_stablecoin_address = EXCLUDED.canonical_stablecoin_address,
    canonical_stablecoin_decimals = EXCLUDED.canonical_stablecoin_decimals,
    canonical_stablecoin_addresses = EXCLUDED.canonical_stablecoin_addresses,
    explorer_base_url = EXCLUDED.explorer_base_url,
    docs_url = EXCLUDED.docs_url,
    rpc_public_url = EXCLUDED.rpc_public_url,
    sequencing_summary = EXCLUDED.sequencing_summary,
    bridge_summary = EXCLUDED.bridge_summary,
    governance_summary = EXCLUDED.governance_summary,
    token_standard_summary = EXCLUDED.token_standard_summary,
    is_active = true,
    display_order = EXCLUDED.display_order;

INSERT INTO issuers (
    id, name, legal_entity, status, termination_notice,
    dividend_mode, dividend_chip_label, dividend_details, dividend_withholding_note, dividend_fee_note,
    buying_minting_summary, selling_redemption_summary, primary_access_type,
    primary_min_usd, creation_fee_bps, redemption_fee_bps, trading_hours_summary,
    legal_claim_type, custodian, security_agent, share_lending_policy,
    geographic_restrictions, material_limitations, source_links, display_order
) VALUES (
    'sodax',
    'SODAX (Robinhood Spoke)',
    'SODAX Cross-Chain Spoke · Backed by Robinhood Stock Tokens (RHJ)',
    'active',
    NULL,
    'auto_reinvest_wrapper',
    'Bridged RHJ Spoke · Verify Terms',
    'Hedera HTS spoke tokens (minted by SODAX treasury 0.0.10495816) represent bridged Robinhood Stock Tokens (RHJ) held across SODAX''s cross-chain spoke architecture. Unlike native Robinhood Chain ERC-8056 tokens, Hedera HTS tokens are fixed 8-decimal representations—verify how SODAX passes through RHJ multiplier/corporate-action adjustments before holding through ex-dividend dates.',
    'Inherits underlying RHJ dividend withholding treatment net of any bridge/spoke mechanics.',
    'Check HashPack / SODAX swap quote spreads and bridge/solver fees.',
    'Swap HBAR or USDC into Hedera HTS stock tokens inside HashPack wallet via SODAX''s cross-chain intent solver (which routes against Robinhood Chain liquidity under the hood). Native SaucerSwap AMM liquidity on Hedera is currently minimal.',
    'Swap back to HBAR/USDC via HashPack × SODAX cross-chain intent execution or available SaucerSwap pools. Direct RHJ issuer redemption is not available directly from Hedera HTS spoke tokens.',
    'ap_only',
    NULL,
    NULL,
    NULL,
    'Cross-chain intent swaps operate 24/7 subject to SODAX solver inventory and underlying Robinhood Chain DEX liquidity.',
    'Bridged HTS spoke representation of Robinhood Assets (Jersey) Limited (RHJ) secured limited-recourse debt tokens; adds cross-chain bridge & spoke-custody trust assumptions on top of RHJ terms.',
    'SODAX cross-chain spoke custody (underlying RHJ tokens custodied via Alpaca Securities LLC)',
    'Security Agent Services AG (for underlying RHJ tokens)',
    'Inherits underlying RHJ securities-lending terms plus SODAX bridge vault policies.',
    'Inherits RHJ jurisdiction restrictions (excludes US / US persons, Canada, UK, Switzerland, etc.) plus HashPack/SODAX regional rules.',
    'Bridged spoke tokens are NOT natively issued by RHJ on Hedera. Native SaucerSwap DEX depth is minimal; execution depends primarily on SODAX cross-chain intent solvers.',
    '[
      {"label": "HashPack Tokenized Stocks Announcement", "url": "https://www.hashpack.app/"},
      {"label": "Hedera Mirror Node (Treasury 0.0.10495816)", "url": "https://hashscan.io/mainnet/account/0.0.10495816"},
      {"label": "SaucerSwap DEX", "url": "https://www.saucerswap.finance/"}
    ]'::jsonb,
    7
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
    custodian = EXCLUDED.custodian,
    material_limitations = EXCLUDED.material_limitations,
    source_links = EXCLUDED.source_links,
    display_order = EXCLUDED.display_order;

UPDATE issuers SET display_order = 8 WHERE id = 'swarmx';
