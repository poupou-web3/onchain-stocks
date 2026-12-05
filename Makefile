.PHONY: erpc-config infra-up infra-down sync api web test build

erpc-config:
	./infra/erpc/render-config.sh

infra-up: erpc-config
	docker compose up -d postgres
	docker compose up -d --force-recreate erpc

infra-down:
	docker compose down

sync:
	cd backend && cargo run --bin indexer -- sync-once

sync-logos:
	cd backend && cargo run --bin indexer -- sync-logos

api:
	cd backend && cargo run --bin api

web:
	cd frontend && pnpm dev

test:
	cd backend && cargo test
	cd frontend && pnpm typecheck && pnpm test

build:
	cd backend && cargo build --release
	cd frontend && pnpm build
