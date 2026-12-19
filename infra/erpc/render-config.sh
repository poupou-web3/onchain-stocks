#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
if [ -f "$ROOT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
  set +a
fi

if [ -n "${ERPC_CONFIG_OUT:-}" ]; then
  CONFIG_PATH="$ERPC_CONFIG_OUT"
  CONFIG_DIR="$(dirname "$CONFIG_PATH")"
else
  CONFIG_DIR="$ROOT_DIR/infra/erpc/.generated"
  CONFIG_PATH="$CONFIG_DIR/erpc.yaml"
fi
mkdir -p -m 700 "$CONFIG_DIR"
CONFIG_TMP=$(mktemp "$CONFIG_PATH.XXXXXX")
trap 'rm -f -- "$CONFIG_TMP"' EXIT

cat <<EOF > "$CONFIG_TMP"
logLevel: ${ERPC_LOG_LEVEL:-info}

server:
  httpHostV4: 0.0.0.0
  httpPortV4: 4000

metrics:
  enabled: true
  hostV4: 0.0.0.0
  port: 4001

database:
  evmJsonRpcCache:
    connectors:
      - id: memory-cache
        driver: memory
        memory:
          maxItems: ${ERPC_CACHE_MAX_ITEMS:-25000}
          maxTotalSize: "${ERPC_CACHE_MAX_TOTAL_SIZE:-64MB}"
          emitMetrics: true
    policies:
      - connector: memory-cache
        finality: finalized
      - connector: memory-cache
        finality: unfinalized
        ttl: 5s

projects:
  - id: main
    networks:
      - architecture: evm
        evm:
          chainId: 8453
        alias: base
        failsafe:
          timeout:
            duration: 15s
          retry:
            maxAttempts: 3
            delay: 250ms
            backoffMaxDelay: 2s
            backoffFactor: 2
            jitter: 100ms
      - architecture: evm
        evm:
          chainId: 4663
        alias: robinhood
        failsafe:
          timeout:
            duration: 15s
          retry:
            maxAttempts: 3
            delay: 250ms
            backoffMaxDelay: 2s
            backoffFactor: 2
            jitter: 100ms
      - architecture: evm
        evm:
          chainId: 1
        alias: ethereum
        failsafe:
          timeout:
            duration: 15s
          retry:
            maxAttempts: 3
            delay: 250ms
            backoffMaxDelay: 2s
            backoffFactor: 2
            jitter: 100ms
      - architecture: evm
        evm:
          chainId: 56
        alias: bsc
        failsafe:
          timeout:
            duration: 15s
          retry:
            maxAttempts: 3
            delay: 250ms
            backoffMaxDelay: 2s
            backoffFactor: 2
            jitter: 100ms
      - architecture: evm
        evm:
          chainId: 196
        alias: xlayer
        failsafe:
          timeout:
            duration: 15s
          retry:
            maxAttempts: 3
            delay: 250ms
            backoffMaxDelay: 2s
            backoffFactor: 2
            jitter: 100ms
      - architecture: evm
        evm:
          chainId: 57073
        alias: ink
        failsafe:
          timeout:
            duration: 15s
          retry:
            maxAttempts: 3
            delay: 250ms
            backoffMaxDelay: 2s
            backoffFactor: 2
            jitter: 100ms
      - architecture: evm
        evm:
          chainId: 999
        alias: hyperevm
        failsafe:
          timeout:
            duration: 15s
          retry:
            maxAttempts: 3
            delay: 250ms
            backoffMaxDelay: 2s
            backoffFactor: 2
            jitter: 100ms
      - architecture: evm
        evm:
          chainId: 295
        alias: hedera
        failsafe:
          timeout:
            duration: 15s
          retry:
            maxAttempts: 3
            delay: 250ms
            backoffMaxDelay: 2s
            backoffFactor: 2
            jitter: 100ms
      - architecture: evm
        evm:
          chainId: 42161
        alias: arbitrum
        failsafe:
          timeout:
            duration: 15s
          retry:
            maxAttempts: 3
            delay: 250ms
            backoffMaxDelay: 2s
            backoffFactor: 2
            jitter: 100ms
EOF

if [ -n "${ALCHEMY_API_KEY:-}" ] || [ -n "${DRPC_API_KEY:-}" ]; then
  cat <<EOF >> "$CONFIG_TMP"

    providers:
EOF
  if [ -n "${ALCHEMY_API_KEY:-}" ]; then
    cat <<EOF >> "$CONFIG_TMP"
      - endpoint: alchemy://${ALCHEMY_API_KEY}
EOF
  fi
  if [ -n "${DRPC_API_KEY:-}" ]; then
    cat <<EOF >> "$CONFIG_TMP"
      - endpoint: drpc://${DRPC_API_KEY}
EOF
  fi
fi

cat <<EOF >> "$CONFIG_TMP"

    upstreams:
EOF

if [ -n "${BASE_CUSTOM_RPC_URL:-}" ]; then
  cat <<EOF >> "$CONFIG_TMP"
      - id: base-custom
        endpoint: ${BASE_CUSTOM_RPC_URL}
        evm:
          chainId: 8453
EOF
fi
if [ -n "${ROBINHOOD_CUSTOM_RPC_URL:-}" ]; then
  cat <<EOF >> "$CONFIG_TMP"
      - id: robinhood-custom
        endpoint: ${ROBINHOOD_CUSTOM_RPC_URL}
        evm:
          chainId: 4663
EOF
fi
if [ -n "${ETH_CUSTOM_RPC_URL:-}" ]; then
  cat <<EOF >> "$CONFIG_TMP"
      - id: eth-custom
        endpoint: ${ETH_CUSTOM_RPC_URL}
        evm:
          chainId: 1
EOF
fi
if [ -n "${BSC_CUSTOM_RPC_URL:-}" ]; then
  cat <<EOF >> "$CONFIG_TMP"
      - id: bsc-custom
        endpoint: ${BSC_CUSTOM_RPC_URL}
        evm:
          chainId: 56
EOF
fi
if [ -n "${XLAYER_CUSTOM_RPC_URL:-}" ]; then
  cat <<EOF >> "$CONFIG_TMP"
      - id: xlayer-custom
        endpoint: ${XLAYER_CUSTOM_RPC_URL}
        evm:
          chainId: 196
EOF
fi
if [ -n "${INK_CUSTOM_RPC_URL:-}" ]; then
  cat <<EOF >> "$CONFIG_TMP"
      - id: ink-custom
        endpoint: ${INK_CUSTOM_RPC_URL}
        evm:
          chainId: 57073
EOF
fi
if [ -n "${HYPEREVM_CUSTOM_RPC_URL:-}" ]; then
  cat <<EOF >> "$CONFIG_TMP"
      - id: hyperevm-custom
        endpoint: ${HYPEREVM_CUSTOM_RPC_URL}
        evm:
          chainId: 999
EOF
fi
if [ -n "${HEDERA_CUSTOM_RPC_URL:-}" ]; then
  cat <<EOF >> "$CONFIG_TMP"
      - id: hedera-custom
        endpoint: ${HEDERA_CUSTOM_RPC_URL}
        evm:
          chainId: 295
EOF
fi
if [ -n "${ARBITRUM_CUSTOM_RPC_URL:-}" ]; then
  cat <<EOF >> "$CONFIG_TMP"
      - id: arbitrum-custom
        endpoint: ${ARBITRUM_CUSTOM_RPC_URL}
        evm:
          chainId: 42161
EOF
fi

cat <<EOF >> "$CONFIG_TMP"
      # Base (8453)
      - id: base-drpc-public
        endpoint: https://base.drpc.org
        evm:
          chainId: 8453
      - id: base-official-public
        endpoint: https://mainnet.base.org
        evm:
          chainId: 8453
      - id: base-publicnode
        endpoint: https://base-rpc.publicnode.com
        evm:
          chainId: 8453
      - id: base-1rpc
        endpoint: https://1rpc.io/base
        evm:
          chainId: 8453

      # Robinhood Chain (4663)
      - id: robinhood-drpc-public
        endpoint: https://robinhood.drpc.org
        evm:
          chainId: 4663
      - id: robinhood-official-public
        endpoint: https://rpc.mainnet.chain.robinhood.com
        evm:
          chainId: 4663

      # Ethereum Mainnet (1)
      - id: eth-publicnode
        endpoint: https://ethereum-rpc.publicnode.com
        evm:
          chainId: 1
      - id: eth-drpc-public
        endpoint: https://eth.drpc.org
        evm:
          chainId: 1
      - id: eth-1rpc
        endpoint: https://1rpc.io/eth
        evm:
          chainId: 1

      # BNB Smart Chain (56)
      - id: bsc-publicnode
        endpoint: https://bsc-rpc.publicnode.com
        evm:
          chainId: 56
      - id: bsc-drpc-public
        endpoint: https://bsc.drpc.org
        evm:
          chainId: 56
      - id: bsc-official-public
        endpoint: https://bsc-dataseed.bnbchain.org
        evm:
          chainId: 56
      - id: bsc-defibit-public
        endpoint: https://bsc-dataseed1.defibit.io
        evm:
          chainId: 56

      # X Layer / OKX Chain (196)
      - id: xlayer-official-public
        endpoint: https://rpc.xlayer.tech
        evm:
          chainId: 196
      - id: xlayer-drpc-public
        endpoint: https://xlayer.drpc.org
        evm:
          chainId: 196
      - id: xlayer-okx-public
        endpoint: https://xlayerrpc.okx.com
        evm:
          chainId: 196

      # Ink / Kraken L2 (57073)
      - id: ink-official-gel
        endpoint: https://rpc-gel.inkonchain.com
        evm:
          chainId: 57073
      - id: ink-official-qnd
        endpoint: https://rpc-qnd.inkonchain.com
        evm:
          chainId: 57073
      - id: ink-drpc-public
        endpoint: https://ink.drpc.org
        evm:
          chainId: 57073

      # HyperEVM / Hyperliquid (999)
      - id: hyperevm-official-public
        endpoint: https://rpc.hyperliquid.xyz/evm
        evm:
          chainId: 999
      - id: hyperevm-drpc-public
        endpoint: https://hyperliquid.drpc.org
        evm:
          chainId: 999

      # Hedera Mainnet (295)
      - id: hedera-hashio-public
        endpoint: https://mainnet.hashio.io/api
        evm:
          chainId: 295

      # Arbitrum One (42161)
      - id: arbitrum-publicnode
        endpoint: https://arbitrum-one-rpc.publicnode.com
        evm:
          chainId: 42161
      - id: arbitrum-official-public
        endpoint: https://arb1.arbitrum.io/rpc
        evm:
          chainId: 42161
      - id: arbitrum-drpc-public
        endpoint: https://arbitrum.drpc.org
        evm:
          chainId: 42161
      - id: arbitrum-1rpc
        endpoint: https://1rpc.io/arb
        evm:
          chainId: 42161
EOF

# The host directory is private. The unprivileged container user reads only the mounted file.
chmod 644 "$CONFIG_TMP"
mv -f -- "$CONFIG_TMP" "$CONFIG_PATH"
echo "Rendered $CONFIG_PATH"
