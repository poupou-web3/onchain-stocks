# Hetzner CX23 + Coolify v4 Production Runbook

This runbook deploys the **Stocks 0nchain** backend, scheduled indexer, eRPC proxy, and full observability stack (Prometheus, Loki, Alloy, Node Exporter, cAdvisor, Blackbox, Grafana + Telegram alerts) onto a single **Hetzner CX23** (Ubuntu 24.04 LTS, 2 vCPU / 4 GB RAM / 40 GB NVMe), while keeping:

- **Frontend (`stocks.0nchain.dev`)**: Cloudflare Workers
- **Database (Phase 1)**: Supabase PostgreSQL
- **Usage analytics bucket (Phase 1)**: GCP Pub/Sub → GCS (`scripts/analytics/dashboard.py` unchanged)
- **Public repo safety**: All secrets, server IPs, private hostnames, and bot tokens live strictly in **Coolify env vars** and **GitHub Secrets/Vars**.

## Architecture Summary

- **Zero public HTTP/HTTPS/dashboard ports on Hetzner.** All traffic enters via an outbound **Cloudflare Tunnel (`cloudflared`)**.
- **VM stays completely off your private Tailnet.** Ops dashboards (`ops-coolify.0nchain.dev`, `ops-grafana.0nchain.dev`) are single-level subdomains covered by Cloudflare free Universal SSL and protected by **Cloudflare Access (Zero Trust)** (your SSO/OTP + optional static Tailscale Exit Node public IP allowlist + a **Service Token** for GitHub Actions CD).
- **Zero-downtime rolling deployments:** `stockchain-api` runs as a standalone Coolify **Docker Image** app (not Compose) with a native distroless `HEALTHCHECK` (`api --healthcheck` hitting `/readyz`). Coolify starts the new container, waits for healthy, flips Traefik atomically, drains in-flight requests, and flushes Pub/Sub events on `SIGTERM`.

---

## Step 1: Provision Hetzner CX23 & Harden Ubuntu 24.04

1. Create a **CX23** server in Hetzner Cloud (**Ubuntu 24.04 LTS**, region `fsn1` or `nbg1` near EU Supabase) with your SSH public key.
2. SSH in and run the idempotent bootstrap script:
   ```bash
   git clone https://github.com/<owner>/<repo>.git /tmp/stockchain-bootstrap
   # Recommended: pass your static/Exit-Node public IP so UFW locks TCP/22 from day 1
   sudo ADMIN_USER=deploy ADMIN_ALLOW_IPS="<YOUR_STATIC_IP>/32" \
     /tmp/stockchain-bootstrap/infra/hetzner/bootstrap.sh
   rm -rf /tmp/stockchain-bootstrap
   ```
   What this configures:
   - SSH key-only hardening + `fail2ban` + `unattended-upgrades`
   - **2 GB swap** cushion (`vm.swappiness=10`) for CX23's 4 GB RAM
   - Docker `daemon.json` log rotation (`10m × 3`) + `live-restore: true`
   - Weekly `stockchain-docker-prune.timer` to protect the 40 GB NVMe
   - UFW default-deny (no 80/443/8000/3000/9090 opened publicly)
   - Coolify v4 installed
3. In **Hetzner Cloud Console → Firewalls**, create and attach a firewall:
   - **Inbound:** `DENY ALL` except optional `TCP 22` from `<YOUR_STATIC_IP>/32` (or leave 22 closed and use Hetzner Web Console).
   - **Outbound:** Allow all.

---

## Step 2: Create Cloudflare Tunnel & Route Hostnames

### Automated Option (Recommended — Cloudflare REST API)
One script creates/reuses the **Tunnel** + ingress routes, 3 proxied **CNAME** records, **Access Service Token**, **Access Self-Hosted Apps** + human/CI policies, and the **Origin `x-origin-secret` WAF rule** (Steps 2 & 3 in one command):

```bash
# 1. Print the prefilled one-click Cloudflare Account API Token link (6 minimal scopes)
./infra/cloudflare/setup-hetzner-edge.sh --token-url

# 2. Run idempotently (saves all generated secrets chmod 600 without printing them to stdout)
CLOUDFLARE_API_TOKEN="<token>" \
CLOUDFLARE_ZONE_NAME=0nchain.dev \
ADMIN_EMAIL="<your-email>" \
ADMIN_ALLOW_IPS="" \
OUTPUT_ENV_FILE=/tmp/stockchain-cloudflare.env \
./infra/cloudflare/setup-hetzner-edge.sh
```
Copy the values from `/tmp/stockchain-cloudflare.env` into Coolify and GitHub Secrets, then `rm -f /tmp/stockchain-cloudflare.env`. Pass `ADMIN_ALLOW_IPS="<EXIT_NODE_PUBLIC_IP>/32"` if you also want IP restriction on the human Access policy (GitHub Actions' Service Token policy is kept separate so CI is never blocked).

### Manual Option (Dashboard)
1. Go to **Cloudflare Zero Trust → Networks → Tunnels → Create a tunnel (`Cloudflared`)**.
2. Name it `stockchain-hetzner-prod` and copy the **Tunnel Token** (`TUNNEL_TOKEN`).
3. Add **Public Hostnames** in the tunnel:

   | Subdomain | Domain | Service Type | Service URL | Extra Settings |
   |---|---|---|---|---|
   | `ops-coolify` | `0nchain.dev` | `HTTPS` | `coolify-proxy:443` | **TLS → No TLS Verify: ON** (keeps `https://` & `wss://` Realtime/Terminal working) |
   | `ops-grafana` | `0nchain.dev` | `HTTP` | `coolify-proxy:80` | — |
   | `<ORIGIN_API_HOSTNAME_SUBDOMAIN>` *(opaque, e.g. `origin-api-<random>`)* | `0nchain.dev` | `HTTP` | `coolify-proxy:80` | — |

   > Never commit `<ORIGIN_API_HOSTNAME>` to the public repo. Store it only in Coolify + GitHub Secrets.

---

## Step 3: Lock Down Ops & Origin with Cloudflare Access + WAF

### 3A. Cloudflare Access for `ops-coolify.0nchain.dev` and `ops-grafana.0nchain.dev`
In **Cloudflare Zero Trust → Access → Applications**:
1. Create a **Self-hosted** application covering `ops-coolify.0nchain.dev` (and another for `ops-grafana.0nchain.dev`).
2. **Policy 1 — Humans (Allow):**
   - Include: Email / GitHub SSO matching your account.
   - *(Optional)* Require: **IP ranges** = your static Tailscale Exit Node public IP (`/32`) if you want network + identity 2FA.
3. **Policy 2 — GitHub Actions CD (`ops-coolify.0nchain.dev` only, Service Auth):**
   - Create a **Service Token** in **Access → Service Auth → Service Tokens**.
   - Save `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` into **GitHub Secrets**.
   - Attach a Service Auth policy allowing that token on `ops-coolify.0nchain.dev` (needed so GitHub Actions can call `/api/v1/deploy`).

> **Important:** Do **not** put an IP-allowlist WAF rule on `ops-coolify.0nchain.dev` (WAF executes *before* Cloudflare Access and would block GitHub Actions' dynamic runner IPs). Put human IP restrictions inside the **Access Policy** instead.

### 3B. Origin Secret WAF Rule on `<ORIGIN_API_HOSTNAME>`
Run the existing idempotent script with the extra optional env vars:
```bash
CLOUDFLARE_API_TOKEN=... \
CLOUDFLARE_ZONE_NAME=0nchain.dev \
APP_HOSTNAME=stocks.0nchain.dev \
ORIGIN_API_HOSTNAME="<ORIGIN_API_HOSTNAME>" \
ORIGIN_SHARED_SECRET="<ORIGIN_SHARED_SECRET>" \
./infra/cloudflare/setup.sh
```
This creates a WAF rule blocking any direct request to `<ORIGIN_API_HOSTNAME>` that lacks the matching `x-origin-secret` header (so only the Cloudflare Worker can reach your backend origin).

*(Optional)* If you also want an IP-only WAF rule on `ops-grafana.0nchain.dev` (humans only, never hit by CI), set `OPS_ALLOW_IPS="<EXIT_NODE_PUBLIC_IP>/32"` and `OPS_GRAFANA_HOSTNAME="ops-grafana.0nchain.dev"`.

---

## Step 4: Set Up Telegram Bot Alerts (Grafana + GitHub Actions CD)

1. Open Telegram → message **`@BotFather`** → `/newbot` → copy the **Bot Token** (`TELEGRAM_BOT_TOKEN`).
2. Send any message to your new bot (or add it to a private ops group), then find your numeric **Chat ID** via:
   ```bash
   curl -s "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getUpdates" | jq '.result[].message.chat'
   ```
   Copy `id` (negative number like `-100...` for groups/supergroups, positive for direct chat) into `TELEGRAM_CHAT_ID`.
3. Add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` to:
   - Coolify **`monitoring`** stack env vars (powers Grafana Unified Alerting — firing + resolved HTML notifications)
   - **GitHub Secrets** (powers deploy success/failure notifications in `deploy-prod.yml`)

---

## Step 5: Create Least-Privilege GCP Service Account Key (Pub/Sub Only)

Because the backend now runs outside GCP, `metadata.google.internal` is unavailable. `backend/crates/api/src/analytics.rs` exchanges a signed RS256 Service Account JWT directly with `https://oauth2.googleapis.com/token`.

```bash
PROJECT_ID="<YOUR_GCP_PROJECT_ID>"
PUBSUB_TOPIC="stockchain-api-events"
SA_NAME="hetzner-pubsub-publisher"
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

gcloud iam service-accounts create "${SA_NAME}" \
  --display-name="Stocks 0nchain Hetzner Pub/Sub Publisher" \
  --project="${PROJECT_ID}"

gcloud pubsub topics add-iam-policy-binding "${PUBSUB_TOPIC}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/pubsub.publisher" \
  --project="${PROJECT_ID}"

# Generate key, base64-encode onto one line for Coolify, then delete local copy!
gcloud iam service-accounts keys create /tmp/pubsub-sa.json \
  --iam-account="${SA_EMAIL}" \
  --project="${PROJECT_ID}"

base64 < /tmp/pubsub-sa.json | tr -d '\n'
echo ""
# Copy the single-line output into Coolify stockchain-api env var: GCP_SERVICE_ACCOUNT_JSON_B64
rm -f /tmp/pubsub-sa.json
```

---

## Step 6: Configure Coolify v4 (Zero-UI Automated Option)

On a fresh server, enable **Settings → Advanced → API Access** (`ON`), create a **Coolify API Token** (`read` + `write` + `deploy`), then create & configure **all 4 resources** (`platform`, `monitoring`, `stockchain-api`, `stockchain-indexer`) with a single idempotent command:

```bash
COOLIFY_URL=https://ops-coolify.0nchain.dev \
COOLIFY_API_TOKEN="<token>" \
CF_ACCESS_CLIENT_ID="<id>" \
CF_ACCESS_CLIENT_SECRET="<secret>" \
OUTPUT_ENV_FILE=/tmp/stockchain-coolify.env \
./infra/coolify/bootstrap-coolify.sh
```
Pass optional app env vars (e.g. `TUNNEL_TOKEN`, `GRAFANA_ADMIN_PASSWORD`, `DATABASE_URL`, `ORIGIN_API_HOSTNAME`, `ORIGIN_SHARED_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`) to populate everything in one shot — and set `DEPLOY_NOW=true` to trigger all 4 deployments in order.

For ongoing CI/CD, `.github/workflows/deploy-prod.yml` automatically syncs `stockchain-api` and `stockchain-indexer` env vars, domains, ports, and memory limits on every deploy (and optionally syncs `platform` + `monitoring` when dispatched with `sync_infra=true`).

### Manual Reference (if not using `bootstrap-coolify.sh`)

1. Open Coolify temporarily via SSH port-forward:
   ```bash
   ssh -L 8000:127.0.0.1:8000 deploy@<SERVER_IP>
   ```
   Browse to `http://127.0.0.1:8000`, create your admin account, and immediately set **Settings → Instance's Domain** to `https://ops-coolify.0nchain.dev`.
2. **Server → Proxy → Configuration:** merge the flags from [`traefik-proxy.yaml`](./traefik-proxy.yaml) (internal Prometheus metrics on `:8082` + trusted Docker bridge forwarded headers), then restart the proxy.
3. **Create Coolify Resource 1 — `platform` (Docker Compose from public Git repo):**
   - Base Directory: `/`, Compose path: `/infra/coolify/platform.compose.yml`
   - Turn **ON** **Preserve Repository During Deployment** (required for bind-mounted `render-config.sh`).
   - Env vars: `TUNNEL_TOKEN` (required), optional `ALCHEMY_API_KEY`, `DRPC_API_KEY`, `*_CUSTOM_RPC_URL`.
   - Deploy it — your tunnel comes online and `https://ops-coolify.0nchain.dev` is now live behind Cloudflare Access!
4. **Create Coolify Resource 2 — `monitoring` (Docker Compose from public Git repo):**
   - Base Directory: `/`, Compose path: `/infra/monitoring/docker-compose.yml`
   - Turn **ON** **Preserve Repository During Deployment** (required for bind-mounted Prometheus/Loki/Alloy/Blackbox/Grafana configs).
   - Env vars: `GRAFANA_DOMAIN=ops-grafana.0nchain.dev`, `GRAFANA_ADMIN_USER=admin`, `GRAFANA_ADMIN_PASSWORD=<strong-random>`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `SITE_URL=https://stocks.0nchain.dev`.
   - Open `https://ops-grafana.0nchain.dev` and confirm all 5 dashboards load + test Telegram contact point.
5. **Create Coolify Resource 3 — `stockchain-api` (Standalone Docker Image App — enables rolling updates!):**
   - Image: `ghcr.io/<owner>/<repo>/backend`, Tag: `prod` (overridden by CI to immutable `:<sha>`).
   - Port Exposes: `8080`, Domains: **`http://<ORIGIN_API_HOSTNAME>`** (use `http://`, NOT `https://`, so Traefik does not emit 301 redirects back through `cloudflared` — `frontend/src/worker.ts` rejects 3xx as 502).
   - Coolify HTTP Healthcheck toggle: **OFF** (the distroless image bakes in its own native `HEALTHCHECK CMD ["/usr/local/bin/api", "--healthcheck"]`; Coolify's HTTP check injects `curl`/`wget` which aren't in distroless).
   - Do **NOT** set a fixed container name or bind host ports (required for rolling zero-downtime swaps).
   - Memory limit: `384m`
   - **Zero manual env var setup needed:** `.github/workflows/deploy-prod.yml` automatically syncs all runtime env vars, domain, port, and `health_check_enabled: false` via Coolify's `PATCH /api/v1/applications/{uuid}/envs/bulk` API on every deploy using GitHub Secrets as the single source of truth.
   - Note the application **UUID** → save as GitHub Secret `COOLIFY_API_UUID`.
6. **Create Coolify Resource 4 — `stockchain-indexer` (Standalone Docker Image App):**
   - Image: `ghcr.io/<owner>/<repo>/indexer`, Tag: `prod` (overridden by CI to `:<sha>`).
   - No domain / no public port exposed (internal `supercronic` metrics on `:9746` are scraped automatically by Prometheus via Docker labels).
   - Memory limit: `512m`
   - Env vars are synced automatically on every deploy by GitHub Actions (matching `stockchain-api`).
   - Note the application **UUID** → save as GitHub Secret `COOLIFY_INDEXER_UUID`.
7. **Enable Coolify Self-Backup (Disaster Recovery):**
   - In **Keys & Tokens / S3 Storages**, add a free **Cloudflare R2** bucket (or GCS via S3 interoperability).
   - Under **Settings → Backup**, enable daily backup of Coolify's internal DB & config (retains 7–14 backups).
8. **Create Coolify API Token:**
   - First enable **Settings → Advanced → API Access** (`ON`).
   - **Keys & Tokens → API Tokens** → create token with `deploy` + `read` + `write` permissions → save as GitHub Secret `COOLIFY_API_TOKEN`.
9. **Add external dead-man's switch:**
   - Configure a free monitor (BetterStack / UptimeRobot / Healthchecks.io) checking `https://stocks.0nchain.dev/readyz` every 1–5 min, alerting your Telegram. (In-server monitoring cannot alert if the CX23 itself loses power/network.)

---

## Step 7: GitHub Secrets & Cutover

Add these **GitHub Repository Secrets** (for `.github/workflows/deploy-prod.yml`):

| Secret | Value |
|---|---|
| `SUPABASE_DATABASE_URL_SESSION` | Supabase session pooler connection string (used by `migrate` job) |
| `COOLIFY_DOMAIN` | `ops-coolify.0nchain.dev` |
| `COOLIFY_API_TOKEN` | Coolify REST API token |
| `COOLIFY_API_UUID` | Coolify `stockchain-api` application UUID |
| `COOLIFY_INDEXER_UUID` | Coolify `stockchain-indexer` application UUID |
| `CF_ACCESS_CLIENT_ID` | Cloudflare Access Service Token Client ID |
| `CF_ACCESS_CLIENT_SECRET` | Cloudflare Access Service Token Client Secret |
| `ORIGIN_API_HOSTNAME` | Opaque tunnel hostname for `stockchain-api` (no `https://`) |
| `ORIGIN_SHARED_SECRET` | Shared secret header validated by WAF + Rust API |
| `CLOUDFLARE_API_TOKEN` | Existing Cloudflare Worker deploy token |
| `CLOUDFLARE_ACCOUNT_ID` | Existing Cloudflare account ID |
| `TREASURY_ADDRESS` | *(Optional)* EVM address for `SWAP_FEE_RECIPIENT` and `X402_PAY_TO` |
| `TURNSTILE_SECRET_KEY` | *(Optional)* Cloudflare Turnstile secret synced to `stockchain-api` |
| `UNISWAP_API_KEY` | *(Optional)* Uniswap Trading API key synced to `stockchain-api` |
| `GCP_PUBSUB_TOPIC` | *(Optional)* `projects/<PROJECT_ID>/topics/stockchain-api-events` |
| `GCP_SERVICE_ACCOUNT_JSON_B64` | *(Optional)* Single-line base64 GCP SA key (`roles/pubsub.publisher`) |
| `SOLANA_RPC_URL` | *(Optional)* Legacy single Solana RPC override (used when `SOLANA_FREE_RPC_URLS` is unset) |
| `SOLANA_FREE_RPC_URLS` | *(Optional)* Comma-separated vetted free Solana RPCs (authoritative free tier; see `scripts/vet-solana-rpc.mjs`) |
| `SOLANA_PAID_RPC_URL` | *(Optional)* Paid backup Solana RPC (auto-derived from `ALCHEMY_API_KEY` if unset) |
| `ALCHEMY_API_KEY` | *(Optional)* Paid failover key for eRPC (`platform`) and derived Solana paid backup |
| `TELEGRAM_BOT_TOKEN` | *(Optional)* Telegram bot token for deploy notifications |
| `TELEGRAM_CHAT_ID` | *(Optional)* Telegram chat ID for deploy notifications |

### Cutover & 72h Rollback Plan
1. Keep GCP Cloud Run live while first running `platform`, `monitoring`, `stockchain-api`, and `stockchain-indexer` on Hetzner.
2. Test Hetzner origin directly using your secret header:
   ```bash
   curl -fsS -H "x-origin-secret: $ORIGIN_SHARED_SECRET" "https://$ORIGIN_API_HOSTNAME/readyz"
   curl -fsS -H "x-origin-secret: $ORIGIN_SHARED_SECRET" "https://$ORIGIN_API_HOSTNAME/api/v1/stocks?limit=1"
   # Confirm unauthorized direct requests are blocked (expect 403):
   curl -s -o /dev/null -w "%{http_code}\n" "https://$ORIGIN_API_HOSTNAME/api/v1/stocks?limit=1"
   ```
3. Push to `prod` (or run `workflow_dispatch`) to execute the automated pipeline (verify → GHCR build → migrate → Coolify rolling deploy → Cloudflare Worker switch to `https://$ORIGIN_API_HOSTNAME` → smoke test → Telegram notification).
4. Verify Pub/Sub events arrive in `gs://<ANALYTICS_BUCKET>/api_events/` and Grafana shows live data on all 5 dashboards.
5. Keep GCP Cloud Run paused/warm for **48–72 hours**. To roll back instantly at any point, run:
   ```bash
   cd frontend && pnpm exec wrangler secret put API_INTERNAL_URL   # paste Cloud Run URL
   # repeat for TRADE_API_URL and AGENT_API_URL
   ```
   After 72h clean operation, scale down or delete Cloud Run services & Cloud Schedulers (`infra/gcp/` can remain in Git for Pub/Sub reference).

---

## Private eRPC Repo (Recommended Option A)

To keep your vetted EVM RPC lists private while `onchain-stocks` stays public, deploy a small **private GitHub repo** (e.g., `poupou-web3/stocks-erpc`) as its own Coolify Docker Compose app attached to the shared `coolify` network with alias **`stockchain-erpc`**:

```yaml
services:
  erpc:
    image: ghcr.io/erpc/erpc:0.5.0
    restart: unless-stopped
    volumes:
      - ./erpc.ts:/erpc.ts:ro
      - ./lib:/lib:ro
    environment:
      ALCHEMY_API_KEY: ${ALCHEMY_API_KEY:-}
    labels:
      prometheus.scrape: "true"
      prometheus.port: "4001"
      prometheus.path: "/metrics"
      prometheus.job: "erpc"
    mem_limit: 192m
    networks:
      coolify:
        aliases:
          - stockchain-erpc

networks:
  coolify:
    external: true
```

1. Deploy your private `stocks-erpc` app in Coolify (without Goldsky Boost; `ALCHEMY_API_KEY` as paid-only failover).
2. Switch the existing `platform` resource in Coolify from `/infra/coolify/platform.compose.yml` to **`/infra/coolify/cloudflared-only.compose.yml`** and redeploy — `stockchain-api` and `stockchain-indexer` keep hitting `http://stockchain-erpc:4000/main/evm` with zero code changes, and Prometheus scrapes the private container via its Docker labels.
3. For Solana, vet free candidates privately with `node scripts/vet-solana-rpc.mjs candidates.txt` and store passing endpoints in GitHub Secret **`SOLANA_FREE_RPC_URLS`** (paid failover automatically uses **`SOLANA_PAID_RPC_URL`** or derives Alchemy Solana from **`ALCHEMY_API_KEY`**).
