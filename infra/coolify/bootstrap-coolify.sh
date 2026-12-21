#!/usr/bin/env bash
set -euo pipefail

# Idempotent 1-command Coolify v4 REST API bootstrapper for Stocks 0nchain.
# Creates/reuses the project and all 6 resources (platform, erpc, postgres, monitoring,
# stockchain-api, stockchain-indexer), applies memory limits & preserve-repository settings,
# and syncs any provided environment variables so you never have to configure anything in Coolify's UI.
#
# Required env:
#   COOLIFY_URL=https://ops-coolify.0nchain.dev   (or http://127.0.0.1:8000 via SSH forward)
#   COOLIFY_API_TOKEN=<token with read + write + deploy permissions>
#
# Optional env:
#   CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET (when Coolify sits behind Cloudflare Access)
#   GIT_REPOSITORY=https://github.com/poupou-web3/onchain-stocks
#   GIT_BRANCH=main
#   IMAGE_PREFIX=ghcr.io/poupou-web3/onchain-stocks
#   IMAGE_TAG=prod
#   PROJECT_NAME="Stocks 0nchain"
#   ENVIRONMENT_NAME=production
#   DEPLOY_NOW=false
#   OUTPUT_ENV_FILE=/tmp/stockchain-coolify.env    (chmod 600; exports the 4 resource UUIDs)
#
# Optional app env vars synced via PATCH /envs/bulk when provided:
#   platform:           TUNNEL_TOKEN, ALCHEMY_API_KEY, DRPC_API_KEY
#   postgres:           POSTGRES_PASSWORD, BACKUP_S3_*, BACKUP_GCS_*,
#                       GCP_SERVICE_ACCOUNT_JSON_B64, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
#   monitoring:         GRAFANA_DOMAIN, GRAFANA_ADMIN_USER, GRAFANA_ADMIN_PASSWORD,
#                       TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, SITE_URL
#   stockchain-api:     POSTGRES_PASSWORD (or DATABASE_URL / SUPABASE_DATABASE_URL_SESSION),
#                       ORIGIN_API_HOSTNAME, ORIGIN_SHARED_SECRET, TREASURY_ADDRESS,
#                       TURNSTILE_SECRET_KEY, UNISWAP_API_KEY, PUBSUB_TOPIC (or GCP_PUBSUB_TOPIC),
#                       GCP_SERVICE_ACCOUNT_JSON_B64, SOLANA_RPC_URL, RUST_LOG
#   stockchain-indexer: POSTGRES_PASSWORD (or DATABASE_URL / SUPABASE_DATABASE_URL_SESSION),
#                       SOLANA_RPC_URL, RUST_LOG

: "${COOLIFY_URL:?Set COOLIFY_URL (e.g. https://ops-coolify.0nchain.dev or http://127.0.0.1:8000)}"
: "${COOLIFY_API_TOKEN:?Set COOLIFY_API_TOKEN before running}"

exec python3 - <<'PY'
import json
import os
import subprocess
import tempfile
import urllib.parse

BASE_URL = (
    os.environ.get("COOLIFY_API_BASE", "").strip()
    or f"{os.environ['COOLIFY_URL'].strip().rstrip('/')}/api/v1"
).rstrip("/")
API_TOKEN = os.environ["COOLIFY_API_TOKEN"].strip()
CF_ID = os.environ.get("CF_ACCESS_CLIENT_ID", "").strip()
CF_SECRET = os.environ.get("CF_ACCESS_CLIENT_SECRET", "").strip()

GIT_REPO = os.environ.get("GIT_REPOSITORY", "https://github.com/poupou-web3/onchain-stocks").strip()
GIT_BRANCH = os.environ.get("GIT_BRANCH", "main").strip()
IMAGE_PREFIX = os.environ.get("IMAGE_PREFIX", "ghcr.io/poupou-web3/onchain-stocks").strip().rstrip("/")
IMAGE_TAG = os.environ.get("IMAGE_TAG", "prod").strip()
PROJECT_NAME = os.environ.get("PROJECT_NAME", "Stocks 0nchain").strip()
ENVIRONMENT_NAME = os.environ.get("ENVIRONMENT_NAME", "production").strip()
SITE_URL = os.environ.get("SITE_URL", "https://stocks.0nchain.dev").strip()
RUST_LOG = os.environ.get("RUST_LOG", "info").strip()
DEPLOY_NOW = os.environ.get("DEPLOY_NOW", "false").strip().lower() in ("1", "true", "yes")
OUTPUT_ENV_FILE = os.environ.get("OUTPUT_ENV_FILE", "").strip()

POSTGRES_PASSWORD = os.environ.get("POSTGRES_PASSWORD", "").strip()
USE_HETZNER_DB = bool(POSTGRES_PASSWORD)
if USE_HETZNER_DB:
    encoded_pg_pw = urllib.parse.quote(POSTGRES_PASSWORD, safe="")
    DATABASE_URL = f"postgres://stocks:{encoded_pg_pw}@stockchain-postgres:5432/tokenized_stocks"
    LOCAL_DATABASE_URL = f"postgres://stocks:{encoded_pg_pw}@postgres:5432/tokenized_stocks"
else:
    DATABASE_URL = (
        os.environ.get("DATABASE_URL", "").strip()
        or os.environ.get("SUPABASE_DATABASE_URL_SESSION", "").strip()
    )
    LOCAL_DATABASE_URL = ""
PUBSUB_TOPIC = (
    os.environ.get("PUBSUB_TOPIC", "").strip()
    or os.environ.get("GCP_PUBSUB_TOPIC", "").strip()
)
ORIGIN_HOST = (
    os.environ.get("ORIGIN_API_HOSTNAME", "")
    .strip()
    .removeprefix("https://")
    .removeprefix("http://")
    .rstrip("/")
)


def curl_api(method: str, path: str, body=None, allow_error: bool = False):
    url = f"{BASE_URL}{path}"
    payload_bytes = json.dumps(body).encode("utf-8") if body is not None else None
    esc_token = API_TOKEN.replace("\\", "\\\\").replace('"', '\\"')
    cfg_fd, cfg_path = tempfile.mkstemp(prefix="coolify-hdr-", suffix=".cfg")
    try:
        with os.fdopen(cfg_fd, "w", encoding="utf-8") as fh:
            fh.write(f'header = "Authorization: Bearer {esc_token}"\n')
            if CF_ID and CF_SECRET:
                esc_id = CF_ID.replace("\\", "\\\\").replace('"', '\\"')
                esc_sec = CF_SECRET.replace("\\", "\\\\").replace('"', '\\"')
                fh.write(f'header = "CF-Access-Client-Id: {esc_id}"\n')
                fh.write(f'header = "CF-Access-Client-Secret: {esc_sec}"\n')
        os.chmod(cfg_path, 0o600)
        cmd = [
            "curl",
            "-sS",
            "--max-time",
            "30",
            "-X",
            method,
            "-K",
            cfg_path,
            "-H",
            "Accept: application/json",
            "-H",
            "Content-Type: application/json",
            "-w",
            "\n%{http_code}",
        ]
        if payload_bytes is not None:
            cmd.extend(["--data-binary", "@-"])
        cmd.append(url)
        proc = subprocess.run(cmd, input=payload_bytes, capture_output=True, check=False)
    finally:
        try:
            os.unlink(cfg_path)
        except OSError:
            pass

    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        if allow_error:
            return None
        raise RuntimeError(f"Coolify API {method} {path} curl error ({proc.returncode}): {err}")

    out = proc.stdout.decode("utf-8", errors="replace")
    raw, sep, code_str = out.rpartition("\n")
    if not sep or not code_str.isdigit():
        if allow_error:
            return None
        raise RuntimeError(f"Coolify API {method} {path} returned unexpected response format")
    status = int(code_str)
    if status >= 400:
        if allow_error:
            return None
        raise RuntimeError(f"Coolify API {method} {path} returned HTTP {status}: {raw}")
    return json.loads(raw) if raw.strip() else {}


def env_payload(pairs):
    return {
        "data": [
            {
                "key": k,
                "value": v,
                "is_literal": True,
                "is_multiline": False,
                "is_preview": False,
            }
            for k, v in pairs
        ]
    }


# 1. Server lookup
servers = curl_api("GET", "/servers") or []
if not servers:
    raise SystemExit("No servers registered in Coolify.")
server = next((s for s in servers if s.get("name") == "localhost"), servers[0])
server_uuid = server["uuid"]
print(f"==> Server: {server.get('name')} ({server_uuid})")

# 2. Project lookup / create
projects = curl_api("GET", "/projects") or []
project = next((p for p in projects if p.get("name") == PROJECT_NAME), None)
if project:
    project_uuid = project["uuid"]
    print(f"==> Reusing project '{PROJECT_NAME}' ({project_uuid})")
else:
    created = curl_api("POST", "/projects", {"name": PROJECT_NAME, "description": "Stocks 0nchain"})
    project_uuid = created["uuid"]
    print(f"==> Created project '{PROJECT_NAME}' ({project_uuid})")

# 3. Existing applications index
apps = curl_api("GET", "/applications") or []
apps_by_name = {a.get("name"): a for a in apps if a.get("name")}


def ensure_compose_app(name: str, compose_path: str, ports_exposes: str) -> str:
    existing = apps_by_name.get(name)
    if existing:
        uuid = existing["uuid"]
        print(f"==> Reusing compose app '{name}' ({uuid})")
    else:
        created = curl_api(
            "POST",
            "/applications/public",
            {
                "project_uuid": project_uuid,
                "server_uuid": server_uuid,
                "environment_name": ENVIRONMENT_NAME,
                "name": name,
                "git_repository": GIT_REPO,
                "git_branch": GIT_BRANCH,
                "build_pack": "dockercompose",
                "base_directory": "/",
                "docker_compose_location": compose_path,
                "ports_exposes": ports_exposes,
                "instant_deploy": False,
            },
        )
        uuid = created["uuid"]
        print(f"==> Created compose app '{name}' ({uuid})")

    patch_res = curl_api(
        "PATCH",
        f"/applications/{uuid}",
        {
            "git_branch": GIT_BRANCH,
            "base_directory": "/",
            "docker_compose_location": compose_path,
            "is_preserve_repository_enabled": True,
        },
        allow_error=True,
    )
    if patch_res is None:
        print(f"    NOTE: Could not patch is_preserve_repository_enabled on '{name}'; verify manually if needed.")
    return uuid


def ensure_image_app(name: str, image: str, ports_exposes: str, patch_extra: dict) -> str:
    existing = apps_by_name.get(name)
    if existing:
        uuid = existing["uuid"]
        print(f"==> Reusing image app '{name}' ({uuid})")
    else:
        body = {
            "project_uuid": project_uuid,
            "server_uuid": server_uuid,
            "environment_name": ENVIRONMENT_NAME,
            "name": name,
            "docker_registry_image_name": image,
            "docker_registry_image_tag": IMAGE_TAG,
            "ports_exposes": ports_exposes,
            "instant_deploy": False,
        }
        if "domains" in patch_extra:
            body["domains"] = patch_extra["domains"]
        created = curl_api("POST", "/applications/dockerimage", body)
        uuid = created["uuid"]
        print(f"==> Created image app '{name}' ({uuid})")

    patch = {
        "docker_registry_image_name": image,
        "docker_registry_image_tag": IMAGE_TAG,
        "ports_exposes": ports_exposes,
        **patch_extra,
    }
    curl_api("PATCH", f"/applications/{uuid}", patch)
    return uuid


# 4. Provision all 6 resources
platform_uuid = ensure_compose_app("platform", "/infra/coolify/platform.compose.yml", "20241")
erpc_uuid = ensure_compose_app("erpc", "/infra/coolify/erpc.compose.yml", "4000")
postgres_uuid = ensure_compose_app("postgres", "/infra/coolify/postgres.compose.yml", "9187")
monitoring_uuid = ensure_compose_app("monitoring", "/infra/monitoring/docker-compose.yml", "3000")

api_patch = {
    "limits_memory": "512m",
    "limits_memory_reservation": "128m",
    "health_check_enabled": False,
}
if ORIGIN_HOST:
    api_patch["domains"] = f"http://{ORIGIN_HOST}"
api_uuid = ensure_image_app("stockchain-api", f"{IMAGE_PREFIX}/backend", "8080", api_patch)

indexer_uuid = ensure_image_app(
    "stockchain-indexer",
    f"{IMAGE_PREFIX}/indexer",
    "9746",
    {
        "limits_memory": "512m",
        "limits_memory_reservation": "64m",
        "health_check_enabled": False,
    },
)

# 5. Sync env vars whenever inputs are provided
tunnel_token = os.environ.get("TUNNEL_TOKEN", "").strip()
if tunnel_token:
    pairs = [("TUNNEL_TOKEN", tunnel_token)]
    curl_api("PATCH", f"/applications/{platform_uuid}/envs/bulk", env_payload(pairs))
    print(f"==> Synced {len(pairs)} env var(s) to platform")

erpc_pairs = []
for k in ("ERPC_BUNDLE_B64", "ALCHEMY_API_KEY", "DRPC_API_KEY"):
    val = os.environ.get(k, "").strip()
    if val:
        erpc_pairs.append((k, val))
if erpc_pairs:
    curl_api("PATCH", f"/applications/{erpc_uuid}/envs/bulk", env_payload(erpc_pairs))
    print(f"==> Synced {len(erpc_pairs)} env var(s) to erpc")

if POSTGRES_PASSWORD:
    pg_pairs = [
        ("POSTGRES_USER", "stocks"),
        ("POSTGRES_PASSWORD", POSTGRES_PASSWORD),
        ("POSTGRES_DB", "tokenized_stocks"),
        ("LOCAL_DATABASE_URL", LOCAL_DATABASE_URL),
        ("INDEXER_IMAGE_TAG", IMAGE_TAG),
    ]
    for k in (
        "BACKUP_S3_BUCKET",
        "BACKUP_S3_ENDPOINT",
        "BACKUP_S3_ACCESS_KEY_ID",
        "BACKUP_S3_SECRET_ACCESS_KEY",
        "BACKUP_S3_PROVIDER",
        "BACKUP_S3_REGION",
        "BACKUP_S3_PREFIX",
        "BACKUP_GCS_BUCKET",
        "BACKUP_GCS_SA_JSON_B64",
        "BACKUP_GCS_PREFIX",
        "GCP_SERVICE_ACCOUNT_JSON_B64",
        "TELEGRAM_BOT_TOKEN",
        "TELEGRAM_CHAT_ID",
    ):
        val = os.environ.get(k, "").strip()
        if val:
            pg_pairs.append((k, val))
    curl_api("PATCH", f"/applications/{postgres_uuid}/envs/bulk", env_payload(pg_pairs))
    print(f"==> Synced {len(pg_pairs)} env var(s) to postgres")

grafana_pw = os.environ.get("GRAFANA_ADMIN_PASSWORD", "").strip()
if grafana_pw:
    pairs = [
        ("GRAFANA_DOMAIN", os.environ.get("GRAFANA_DOMAIN", "ops-grafana.0nchain.dev").strip()),
        ("GRAFANA_ADMIN_USER", os.environ.get("GRAFANA_ADMIN_USER", "admin").strip()),
        ("GRAFANA_ADMIN_PASSWORD", grafana_pw),
        ("SITE_URL", SITE_URL),
    ]
    for k in ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"):
        val = os.environ.get(k, "").strip()
        if val:
            pairs.append((k, val))
    curl_api("PATCH", f"/applications/{monitoring_uuid}/envs/bulk", env_payload(pairs))
    print(f"==> Synced {len(pairs)} env var(s) to monitoring")

if DATABASE_URL:
    api_pairs = [
        ("DATABASE_URL", DATABASE_URL),
        ("SERVICE_MODE", "all"),
        ("SITE_URL", SITE_URL),
        ("TRUST_PROXY", "true"),
        ("ENABLE_BACKGROUND_SYNC", "false"),
        ("SKIP_MIGRATIONS", "false" if USE_HETZNER_DB else "true"),
        ("DB_MAX_CONNECTIONS", "10" if USE_HETZNER_DB else "5"),
        ("METRICS_PORT", "9091"),
        ("ERPC_BASE_URL", "http://stockchain-erpc:4000/main/evm"),
        ("LOG_FORMAT", "json"),
        ("RUST_LOG", RUST_LOG),
    ]
    origin_secret = os.environ.get("ORIGIN_SHARED_SECRET", "").strip()
    if origin_secret:
        api_pairs.append(("ORIGIN_SHARED_SECRET", origin_secret))
    treasury = os.environ.get("TREASURY_ADDRESS", "").strip()
    if treasury:
        api_pairs.append(("SWAP_FEE_RECIPIENT", treasury))
        api_pairs.append(("X402_PAY_TO", treasury))
    for k, target in [
        ("SWAP_FEE_BPS", "SWAP_FEE_BPS"),
        ("X402_MODE", "X402_MODE"),
        ("TURNSTILE_SECRET_KEY", "TURNSTILE_SECRET_KEY"),
        ("UNISWAP_API_KEY", "UNISWAP_API_KEY"),
        ("GCP_SERVICE_ACCOUNT_JSON_B64", "GCP_SERVICE_ACCOUNT_JSON_B64"),
        ("SOLANA_RPC_URL", "SOLANA_RPC_URL"),
        ("SOLANA_FREE_RPC_URLS", "SOLANA_FREE_RPC_URLS"),
    ]:
        val = os.environ.get(k, "").strip()
        if val:
            api_pairs.append((target, val))
    solana_paid = os.environ.get("SOLANA_PAID_RPC_URL", "").strip()
    if not solana_paid:
        alchemy_key = os.environ.get("ALCHEMY_API_KEY", "").strip()
        if alchemy_key:
            solana_paid = f"https://solana-mainnet.g.alchemy.com/v2/{alchemy_key}"
    if solana_paid:
        api_pairs.append(("SOLANA_PAID_RPC_URL", solana_paid))
    if PUBSUB_TOPIC:
        api_pairs.append(("PUBSUB_TOPIC", PUBSUB_TOPIC))
    curl_api("PATCH", f"/applications/{api_uuid}/envs/bulk", env_payload(api_pairs))
    print(f"==> Synced {len(api_pairs)} env var(s) to stockchain-api")

    idx_pairs = [
        ("DATABASE_URL", DATABASE_URL),
        ("SKIP_MIGRATIONS", "true"),
        ("DB_MAX_CONNECTIONS", "4" if USE_HETZNER_DB else "2"),
        ("ERPC_BASE_URL", "http://stockchain-erpc:4000/main/evm"),
        ("LOG_FORMAT", "json"),
        ("RUST_LOG", RUST_LOG),
    ]
    for k, target in [
        ("SOLANA_RPC_URL", "SOLANA_RPC_URL"),
        ("SOLANA_FREE_RPC_URLS", "SOLANA_FREE_RPC_URLS"),
    ]:
        val = os.environ.get(k, "").strip()
        if val:
            idx_pairs.append((target, val))
    if solana_paid:
        idx_pairs.append(("SOLANA_PAID_RPC_URL", solana_paid))
    curl_api("PATCH", f"/applications/{indexer_uuid}/envs/bulk", env_payload(idx_pairs))
    print(f"==> Synced {len(idx_pairs)} env var(s) to stockchain-indexer")

# 6. Optional deploy trigger in dependency order
if DEPLOY_NOW:
    for label, uuid in [
        ("platform", platform_uuid),
        ("erpc", erpc_uuid),
        ("postgres", postgres_uuid),
        ("monitoring", monitoring_uuid),
        ("stockchain-api", api_uuid),
        ("stockchain-indexer", indexer_uuid),
    ]:
        curl_api("POST", f"/deploy?uuid={uuid}&force=false")
        print(f"==> Triggered deploy for {label} ({uuid})")

# 7. Persist UUIDs
out_lines = [
    f"COOLIFY_PLATFORM_UUID={platform_uuid}",
    f"COOLIFY_ERPC_UUID={erpc_uuid}",
    f"COOLIFY_POSTGRES_UUID={postgres_uuid}",
    f"COOLIFY_MONITORING_UUID={monitoring_uuid}",
    f"COOLIFY_API_UUID={api_uuid}",
    f"COOLIFY_INDEXER_UUID={indexer_uuid}",
]
if OUTPUT_ENV_FILE:
    fd = os.open(OUTPUT_ENV_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out_lines) + "\n")
    os.chmod(OUTPUT_ENV_FILE, 0o600)
    print(f"\nDone! Saved Coolify UUIDs (chmod 600) to: {OUTPUT_ENV_FILE}")
else:
    print("\nDone! Coolify resource UUIDs:")
    for line in out_lines:
        print(f"  {line}")
PY
