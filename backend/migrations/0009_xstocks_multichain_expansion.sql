-- Expand active chains for high-liquidity xStocks (and Ondo HyperEVM) venues:
--   - X Layer (OKX Chain, EVM 196) — #1 EVM venue for xStocks (Uniswap v3/v4 via GeckoTerminal)
--   - Ink (Kraken L2, EVM 57073) — #2 EVM venue for xStocks (Uniswap v3/v4, InkySwap, Calamari)
--   - HyperEVM (Hyperliquid EVM, EVM 999) — active xStocks + Ondo Global Markets venue
--   - TON (TVM) — active xStocks venue on STON.fi

ALTER TABLE chains
    DROP CONSTRAINT IF EXISTS chains_architecture_check;

ALTER TABLE chains
    ADD CONSTRAINT chains_architecture_check CHECK (architecture IN ('evm', 'svm', 'tvm'));

ALTER TABLE chains
    ADD COLUMN IF NOT EXISTS dex_data_source TEXT NOT NULL DEFAULT 'dexscreener';

ALTER TABLE chains
    DROP CONSTRAINT IF EXISTS chains_dex_data_source_check;

ALTER TABLE chains
    ADD CONSTRAINT chains_dex_data_source_check CHECK (dex_data_source IN ('dexscreener', 'geckoterminal'));

ALTER TABLE chains
    ADD COLUMN IF NOT EXISTS geckoterminal_network_id TEXT;

-- Populate GeckoTerminal network IDs for existing chains for optional reference/fallback
UPDATE chains SET geckoterminal_network_id = 'base' WHERE id = 'base' AND geckoterminal_network_id IS NULL;
UPDATE chains SET geckoterminal_network_id = 'solana' WHERE id = 'solana' AND geckoterminal_network_id IS NULL;
UPDATE chains SET geckoterminal_network_id = 'eth' WHERE id = 'ethereum' AND geckoterminal_network_id IS NULL;
UPDATE chains SET geckoterminal_network_id = 'bsc' WHERE id = 'bsc' AND geckoterminal_network_id IS NULL;

INSERT INTO chains (
    id, evm_chain_id, name, short_name, architecture, dexscreener_chain_id,
    dex_data_source, geckoterminal_network_id,
    canonical_stablecoin_symbol, canonical_stablecoin_address, canonical_stablecoin_decimals,
    canonical_stablecoin_addresses,
    explorer_base_url, docs_url, rpc_public_url,
    sequencing_summary, bridge_summary, governance_summary, token_standard_summary,
    is_active, display_order
) VALUES
(
    'xlayer',
    196,
    'X Layer (OKX)',
    'X Layer',
    'evm',
    'xlayer',
    'geckoterminal',
    'x-layer',
    'USDG',
    '0x4ae46a509f6b1d9056937ba4500cb143933d2dc8',
    6,
    ARRAY[
        '0x4ae46a509f6b1d9056937ba4500cb143933d2dc8',
        '0xb6ceceab302e2e4948951ee7843fc24e92933061',
        '0x74b7f16337b8972027f6196a17a631ac6de26d22',
        '0x779ded0c9e1022225f8e0630b35a9b54be713736'
    ],
    'https://www.oklink.com/xlayer',
    'https://web3.okx.com/xlayer/docs',
    'https://rpc.xlayer.tech',
    'OKX Ethereum L2 (OP Stack / Polygon CDK migration) using OKB for gas with low-latency sequencing; Uniswap v3/v4 hosts the deepest EVM liquidity for wrapped xStocks (w*x).',
    'Native Ethereum L1 bridge, OKX exchange direct on/off-ramps, and omnichain USDT0 / USDG / LayerZero rails.',
    'OKX X Layer security council and L2 rollup upgrade governance.',
    'ERC-20 rebasing xStocks (*x) paired with non-rebasing ERC-4626 wrapper contracts (w*x, wrapperAddressV2) where convertToAssets(1e18) tracks auto-reinvested dividends.',
    true,
    6
),
(
    'ink',
    57073,
    'Ink (Kraken)',
    'Ink',
    'evm',
    'ink',
    'dexscreener',
    'ink',
    'USDG',
    '0xe343167631d89b6ffc58b88d6b7fb0228795491d',
    6,
    ARRAY[
        '0xe343167631d89b6ffc58b88d6b7fb0228795491d',
        '0x2d270e6886d130d724215a266106e6832161eaed'
    ],
    'https://explorer.inkonchain.com',
    'https://docs.inkonchain.com/',
    'https://rpc-gel.inkonchain.com',
    'OP Stack Superchain L2 operated by Kraken with fast sub-second block times and ETH gas settlement; hosts Uniswap v3/v4, InkySwap, and Calamari xStocks pools.',
    'Canonical OP Stack Superchain bridge to Ethereum L1 plus direct Kraken exchange funding and withdrawal rails.',
    'OP Stack Superchain governance with Ink Security Council and fault proofs.',
    'ERC-20 rebasing xStocks (*x) and non-rebasing ERC-4626 wrappers (w*x, wrapperAddressV2) used across Ink DeFi pools.',
    true,
    7
),
(
    'hyperevm',
    999,
    'HyperEVM',
    'HyperEVM',
    'evm',
    'hyperevm',
    'dexscreener',
    'hyperevm',
    'USDC',
    '0xb88339cb7199b77e23db6e890353e22632ba630f',
    6,
    ARRAY[
        '0xb88339cb7199b77e23db6e890353e22632ba630f',
        '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb'
    ],
    'https://hyperevmscan.io',
    'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm',
    'https://rpc.hyperliquid.xyz/evm',
    'HyperBFT consensus execution environment integrated natively with HyperCore spot/perp orderbooks; uses HYPE for gas with dual small/big block lanes.',
    'Native HyperCore ↔ HyperEVM system bridge plus LayerZero / omnichain stablecoin rails (USDC, USD₮0).',
    'Hyperliquid validator set governance.',
    'ERC-20 deployments for xStocks (*x / ERC-4626 w*x) and Ondo Global Markets (*on) trading on Nest and Uniswap pools.',
    true,
    8
),
(
    'ton',
    NULL,
    'TON',
    'TON',
    'tvm',
    'ton',
    'dexscreener',
    'ton',
    'USDT',
    'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs',
    6,
    ARRAY[
        'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs'
    ],
    'https://tonviewer.com',
    'https://docs.ton.org/',
    'https://toncenter.com/api/v2/jsonRPC',
    'Asynchronous sharded TVM blockchain with ~5s masterchain finality and TON gas fees; xStocks Jettons trade primarily on STON.fi.',
    'Native USDT Jetton issuance on TON plus issuer-managed multi-chain xStocks mint/burn and bridge rails.',
    'TON validator consensus and network parameter voting.',
    'TEP-74 Jetton deployments for xStocks (*x, 8 decimals) paired primarily against native TON USD₮ on STON.fi.',
    true,
    9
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

-- Refresh issuer copy to reflect expanded xStocks & Ondo chain coverage
UPDATE issuers
SET buying_minting_summary = 'Buy existing xStocks (e.g., SPYx, TSLAx, NVDAx, or ERC-4626 wrapped w*x tokens) on supported DEXs across Solana, X Layer (OKX), Ink (Kraken), HyperEVM, TON, Ethereum, and BNB Chain. Direct issuance via Cash Market Flow, xChange atomic RFQ, or xPort requires KYC and a whitelisted wallet.'
WHERE id = 'xstocks';

UPDATE issuers
SET buying_minting_summary = 'Eligible non-US customers can onboard, pass KYC, link wallets, and mint directly with $1 minimum (via USDon or bundled USDC conversion), or buy existing *on tokens on supported secondary markets across Ethereum, BNB Chain, Solana, Robinhood Chain, and HyperEVM.'
WHERE id = 'ondo';
