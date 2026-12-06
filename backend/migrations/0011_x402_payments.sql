-- Track settled x402 agent API payments (Base USDC + Hedera Blocky402) and
-- real Service-Agent operating expenses (HCS fees, inference, upstream data)
-- for transparent P&L reporting and Hedera Consensus Service publishing.

CREATE TABLE IF NOT EXISTS x402_payments (
    id BIGSERIAL PRIMARY KEY,
    route TEXT NOT NULL,
    rail TEXT NOT NULL CHECK (rail IN ('base', 'hedera')),
    network TEXT NOT NULL,
    asset TEXT NOT NULL,
    amount_raw TEXT NOT NULL,
    amount_usd DOUBLE PRECISION NOT NULL,
    pay_to TEXT NOT NULL,
    payer TEXT,
    tx_hash TEXT,
    x402_version SMALLINT NOT NULL DEFAULT 2,
    is_counterparty BOOLEAN NOT NULL DEFAULT true,
    hcs_sequence_number BIGINT,
    settled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_x402_payments_settled_at ON x402_payments (settled_at DESC);
CREATE INDEX IF NOT EXISTS idx_x402_payments_tx_hash ON x402_payments (tx_hash);
CREATE INDEX IF NOT EXISTS idx_x402_payments_counterparty ON x402_payments (is_counterparty, settled_at DESC);

CREATE TABLE IF NOT EXISTS agent_operating_costs (
    id BIGSERIAL PRIMARY KEY,
    category TEXT NOT NULL CHECK (category IN ('hcs_fee', 'inference', 'rpc_data', 'other')),
    network TEXT NOT NULL,
    asset TEXT NOT NULL,
    amount_raw TEXT NOT NULL,
    amount_usd DOUBLE PRECISION NOT NULL,
    tx_hash TEXT,
    memo TEXT NOT NULL DEFAULT '',
    hcs_sequence_number BIGINT,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_operating_costs_recorded_at ON agent_operating_costs (recorded_at DESC);
