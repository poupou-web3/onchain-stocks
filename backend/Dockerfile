# syntax=docker/dockerfile:1.7

FROM lukemathwalker/cargo-chef:latest-rust-1-slim-bookworm AS chef
WORKDIR /app

FROM chef AS planner
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY migrations ./migrations
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS builder
COPY --from=planner /app/recipe.json recipe.json
RUN cargo chef cook --release --locked --recipe-path recipe.json

COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY migrations ./migrations
RUN cargo build --release --locked --bin api --bin indexer \
    && strip /app/target/release/api /app/target/release/indexer

FROM debian:bookworm-slim AS runtime-indexer

ARG SUPERCRONIC_VERSION=v0.2.33
ARG SUPERCRONIC_SHA1SUM=71b0d58cc53f6bd72cf2f293e09e294b79c666d8
ENV SUPERCRONIC_URL=https://github.com/aptible/supercronic/releases/download/${SUPERCRONIC_VERSION}/supercronic-linux-amd64 \
    SUPERCRONIC=supercronic-linux-amd64

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl util-linux \
    && curl -fsSLO "${SUPERCRONIC_URL}" \
    && echo "${SUPERCRONIC_SHA1SUM}  ${SUPERCRONIC}" | sha1sum -c - \
    && chmod +x "${SUPERCRONIC}" \
    && mv "${SUPERCRONIC}" "/usr/local/bin/${SUPERCRONIC}" \
    && ln -s "/usr/local/bin/${SUPERCRONIC}" /usr/local/bin/supercronic \
    && useradd -r -u 10001 -s /usr/sbin/nologin indexer \
    && mkdir -p /etc/stockchain \
    && apt-get purge -y --auto-remove \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/target/release/indexer /usr/local/bin/indexer
COPY indexer.crontab /etc/stockchain/indexer.crontab
RUN chmod 644 /etc/stockchain/indexer.crontab

LABEL prometheus.scrape="true" \
      prometheus.port="9746" \
      prometheus.path="/metrics" \
      prometheus.job="stockchain-indexer"

ENV LOG_FORMAT=json \
    RUST_LOG=info,indexer=info,rpc=info \
    SKIP_MIGRATIONS=true \
    DB_MAX_CONNECTIONS=2 \
    ERPC_BASE_URL=http://stockchain-erpc:4000/main/evm

EXPOSE 9746
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["curl", "-fsS", "http://127.0.0.1:9746/health"]

USER indexer
ENTRYPOINT ["/usr/local/bin/supercronic", "-json", "-prometheus-listen-address=0.0.0.0:9746", "/etc/stockchain/indexer.crontab"]

FROM gcr.io/distroless/cc-debian12:nonroot AS runtime-api
COPY --from=builder /app/target/release/api /usr/local/bin/api
COPY --from=builder /app/target/release/indexer /usr/local/bin/indexer

LABEL prometheus.scrape="true" \
      prometheus.port="9091" \
      prometheus.path="/metrics" \
      prometheus.job="stockchain-api"

ENV API_HOST=0.0.0.0 \
    PORT=8080 \
    METRICS_PORT=9091 \
    LOG_FORMAT=json \
    RUST_LOG=info,api=info,indexer=info,rpc=info \
    ENABLE_BACKGROUND_SYNC=false \
    SKIP_MIGRATIONS=true \
    ERPC_BASE_URL=none

EXPOSE 8080 9091
HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=3 \
    CMD ["/usr/local/bin/api", "--healthcheck"]

ENTRYPOINT ["/usr/local/bin/api"]
