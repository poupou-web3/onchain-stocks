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

FROM gcr.io/distroless/cc-debian12:nonroot AS runtime
COPY --from=builder /app/target/release/api /usr/local/bin/api
COPY --from=builder /app/target/release/indexer /usr/local/bin/indexer

ENV API_HOST=0.0.0.0 \
    PORT=8080 \
    LOG_FORMAT=json \
    RUST_LOG=info,api=info,indexer=info,rpc=info \
    ENABLE_BACKGROUND_SYNC=false \
    SKIP_MIGRATIONS=true \
    ERPC_BASE_URL=none

EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/api"]
