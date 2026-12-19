#!/usr/bin/env bash
set -euo pipefail

# Idempotent Cloudflare API provisioning for Stocks 0nchain on Hetzner CX23 + Coolify:
#   1. Creates/reuses Cloudflare Tunnel (config_src=cloudflare) + sets ingress rules
#   2. Upserts 3 proxied CNAME records -> <tunnel_id>.cfargotunnel.com
#   3. Creates/reuses Cloudflare Access Service Token (for GitHub Actions CD)
#   4. Creates/reuses Access Self-Hosted apps for Coolify & Grafana + human/CI policies
#   5. Syncs WAF Custom Rule enforcing x-origin-secret on ORIGIN_API_HOSTNAME
#
# Print a prefilled one-click Cloudflare Account API Token URL with the exact 6 scopes:
#   ./infra/cloudflare/setup-hetzner-edge.sh --token-url
#
# Run provisioning:
#   CLOUDFLARE_API_TOKEN=... \
#   CLOUDFLARE_ZONE_NAME=0nchain.dev \
#   ADMIN_EMAIL=you@example.com \
#   OUTPUT_ENV_FILE=/tmp/stockchain-cloudflare.env \
#   ./infra/cloudflare/setup-hetzner-edge.sh
#
# Optional env:
#   CLOUDFLARE_ACCOUNT_ID=...     (auto-discovered from zone if unset)
#   TUNNEL_NAME=stockchain-hetzner-prod
#   COOLIFY_HOSTNAME=ops-coolify.<zone>
#   GRAFANA_HOSTNAME=ops-grafana.<zone>
#   ORIGIN_API_HOSTNAME=origin-api-<12-hex>.<zone>
#   ORIGIN_SHARED_SECRET=<32-byte-hex>
#   SERVICE_TOKEN_NAME=stockchain-github-cd
#   ADMIN_ALLOW_IPS=203.0.113.10/32,198.51.100.2/32   (applied ONLY to human policy, never CI service token)
#   CLOUDFLARE_API_BASE=https://api.cloudflare.com/client/v4

if [ "${1:-}" = "--token-url" ]; then
  python3 - <<'PY'
import json, urllib.parse

perms = [
    {"key": "c07321b023e944ff818fec44d8203567", "type": "edit"},  # Account: Cloudflare Tunnel: Edit
    {"key": "1e13c5124ca64b72b1969a67e8829049", "type": "edit"},  # Account: Access: Apps and Policies: Edit
    {"key": "a1c0fec57cf94af79479a6d827fa518c", "type": "edit"},  # Account: Access: Service Tokens: Edit
    {"key": "c8fed203ed3043cba015a93ad1616f1f", "type": "read"},  # Zone: Zone: Read
    {"key": "4755a26eedb94da69e1066d98aa820be", "type": "edit"},  # Zone: DNS: Edit
    {"key": "fb6778dc191143babbfaa57993f1d275", "type": "edit"},  # Zone: Zone WAF: Edit
]

encoded = urllib.parse.quote(json.dumps(perms, separators=(",", ":")), safe="")
name = urllib.parse.quote_plus("Stocks 0nchain Hetzner Edge Setup")
url = f"https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys={encoded}&name={name}"

print("Prefilled Cloudflare Account API Token URL:")
print(url)
print()
print("Verify these 6 scopes in the Cloudflare UI before clicking Create Token:")
print("  1. Account -> Cloudflare Tunnel -> Edit")
print("  2. Account -> Access: Apps and Policies -> Edit")
print("  3. Account -> Access: Service Tokens -> Edit")
print("  4. Zone    -> Zone -> Read (scope to 0nchain.dev)")
print("  5. Zone    -> DNS -> Edit (scope to 0nchain.dev)")
print("  6. Zone    -> Zone WAF -> Edit (scope to 0nchain.dev)")
print("Tip: Set a short TTL (e.g. 24h-7d) because this token is only needed for setup/updates.")
PY
  exit 0
fi

: "${CLOUDFLARE_API_TOKEN:?Set CLOUDFLARE_API_TOKEN before running (run with --token-url for the prefilled link)}"
: "${CLOUDFLARE_ZONE_NAME:?Set CLOUDFLARE_ZONE_NAME before running (e.g. 0nchain.dev)}"
: "${ADMIN_EMAIL:?Set ADMIN_EMAIL before running (allowed into Coolify & Grafana via Cloudflare Access)}"

exec python3 - <<'PY'
import json
import os
import secrets
import subprocess
import sys
import tempfile
import urllib.parse

API_BASE = os.environ.get("CLOUDFLARE_API_BASE", "https://api.cloudflare.com/client/v4").rstrip("/")
API_TOKEN = os.environ["CLOUDFLARE_API_TOKEN"].strip()
ZONE_NAME = os.environ["CLOUDFLARE_ZONE_NAME"].strip()
ADMIN_EMAIL = os.environ["ADMIN_EMAIL"].strip()

TUNNEL_NAME = os.environ.get("TUNNEL_NAME", "stockchain-hetzner-prod").strip()
COOLIFY_HOSTNAME = os.environ.get("COOLIFY_HOSTNAME", f"ops-coolify.{ZONE_NAME}").strip()
GRAFANA_HOSTNAME = os.environ.get("GRAFANA_HOSTNAME", f"ops-grafana.{ZONE_NAME}").strip()
ORIGIN_API_HOSTNAME = os.environ.get("ORIGIN_API_HOSTNAME", "").strip()
ORIGIN_SHARED_SECRET = os.environ.get("ORIGIN_SHARED_SECRET", "").strip()
SERVICE_TOKEN_NAME = os.environ.get("SERVICE_TOKEN_NAME", "stockchain-github-cd").strip()
ADMIN_ALLOW_IPS_RAW = os.environ.get("ADMIN_ALLOW_IPS", "").strip()
OUTPUT_ENV_FILE = os.environ.get("OUTPUT_ENV_FILE", "").strip()

GENERATED_ORIGIN_HOST = False
GENERATED_ORIGIN_SECRET = False

if not ORIGIN_API_HOSTNAME:
    ORIGIN_API_HOSTNAME = f"origin-api-{secrets.token_hex(6)}.{ZONE_NAME}"
    GENERATED_ORIGIN_HOST = True
if not ORIGIN_SHARED_SECRET:
    ORIGIN_SHARED_SECRET = secrets.token_hex(32)
    GENERATED_ORIGIN_SECRET = True

ADMIN_ALLOW_IPS = [c.strip() for c in ADMIN_ALLOW_IPS_RAW.split(",") if c.strip()]


def cf_request(method: str, path: str, body=None, allow_404: bool = False):
    url = f"{API_BASE}{path}"
    payload_bytes = json.dumps(body).encode("utf-8") if body is not None else None
    escaped_token = API_TOKEN.replace("\\", "\\\\").replace('"', '\\"')
    cfg_fd, cfg_path = tempfile.mkstemp(prefix="cf-hdr-", suffix=".cfg")
    try:
        with os.fdopen(cfg_fd, "w", encoding="utf-8") as cfg_file:
            cfg_file.write(f'header = "Authorization: Bearer {escaped_token}"\n')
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
        raise RuntimeError(f"Cloudflare API {method} {path} curl error ({proc.returncode}): {err}")

    out = proc.stdout.decode("utf-8", errors="replace")
    raw, sep, code_str = out.rpartition("\n")
    if not sep or not code_str.isdigit():
        raise RuntimeError(f"Cloudflare API {method} {path} returned unexpected response format")
    status = int(code_str)
    if allow_404 and status == 404:
        return None
    if status >= 400:
        raise RuntimeError(f"Cloudflare API {method} {path} returned HTTP {status}: {raw}")
    payload = json.loads(raw) if raw.strip() else {}
    if not payload.get("success", False):
        raise RuntimeError(f"Cloudflare API {method} {path} failed: {json.dumps(payload.get('errors', payload))}")
    return payload.get("result")


# 1. Zone lookup & auto-discover Account ID
zones = cf_request("GET", f"/zones?name={urllib.parse.quote(ZONE_NAME)}") or []
if not zones:
    raise SystemExit(f"Zone not found: {ZONE_NAME}")
zone = zones[0]
ZONE_ID = zone["id"]
ACCOUNT_ID = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip() or zone["account"]["id"]
print(f"==> Zone: {ZONE_NAME} ({ZONE_ID}) | Account: {ACCOUNT_ID}")

# 2. Cloudflare Tunnel (create or reuse)
tunnels = cf_request(
    "GET",
    f"/accounts/{ACCOUNT_ID}/cfd_tunnel?name={urllib.parse.quote(TUNNEL_NAME)}&is_deleted=false",
) or []
if tunnels:
    tunnel_id = tunnels[0]["id"]
    print(f"==> Reusing tunnel {TUNNEL_NAME} ({tunnel_id})")
else:
    created = cf_request(
        "POST",
        f"/accounts/{ACCOUNT_ID}/cfd_tunnel",
        {"name": TUNNEL_NAME, "config_src": "cloudflare"},
    )
    tunnel_id = created["id"]
    print(f"==> Created tunnel {TUNNEL_NAME} ({tunnel_id})")

tunnel_token = cf_request("GET", f"/accounts/{ACCOUNT_ID}/cfd_tunnel/{tunnel_id}/token")
if not isinstance(tunnel_token, str) or not tunnel_token:
    raise SystemExit(f"Failed to retrieve token for tunnel {tunnel_id}")

# 3. Tunnel ingress configuration
ingress_config = {
    "config": {
        "ingress": [
            {
                "hostname": COOLIFY_HOSTNAME,
                "service": "https://coolify-proxy:443",
                "originRequest": {"noTLSVerify": True},
            },
            {
                "hostname": GRAFANA_HOSTNAME,
                "service": "http://coolify-proxy:80",
            },
            {
                "hostname": ORIGIN_API_HOSTNAME,
                "service": "http://coolify-proxy:80",
            },
            {"service": "http_status:404"},
        ]
    }
}
cf_request("PUT", f"/accounts/{ACCOUNT_ID}/cfd_tunnel/{tunnel_id}/configurations", ingress_config)
print(f"==> Synced tunnel ingress routes ({COOLIFY_HOSTNAME}, {GRAFANA_HOSTNAME}, <origin-api>)")

# 4. Proxied DNS CNAME records -> <tunnel_id>.cfargotunnel.com
cname_target = f"{tunnel_id}.cfargotunnel.com"
for host in (COOLIFY_HOSTNAME, GRAFANA_HOSTNAME, ORIGIN_API_HOSTNAME):
    existing_records = cf_request(
        "GET", f"/zones/{ZONE_ID}/dns_records?name={urllib.parse.quote(host)}"
    ) or []
    record_body = {
        "type": "CNAME",
        "name": host,
        "content": cname_target,
        "proxied": True,
        "ttl": 1,
    }
    if existing_records:
        rec_id = existing_records[0]["id"]
        cf_request("PUT", f"/zones/{ZONE_ID}/dns_records/{rec_id}", record_body)
        action = "Updated"
    else:
        cf_request("POST", f"/zones/{ZONE_ID}/dns_records", record_body)
        action = "Created"
    label = "<origin-api>" if host == ORIGIN_API_HOSTNAME else host
    print(f"==> {action} proxied CNAME for {label} -> {cname_target}")

# 5. Cloudflare Access Service Token (for GitHub Actions CD)
service_tokens = cf_request("GET", f"/accounts/{ACCOUNT_ID}/access/service_tokens") or []
existing_st = next((t for t in service_tokens if t.get("name") == SERVICE_TOKEN_NAME), None)
cf_access_client_secret = ""
if existing_st:
    service_token_id = existing_st["id"]
    cf_access_client_id = existing_st["client_id"]
    print(f"==> Reusing Access Service Token {SERVICE_TOKEN_NAME} ({service_token_id})")
    print("    NOTE: client_secret is only returned when a service token is first created.")
else:
    created_st = cf_request(
        "POST",
        f"/accounts/{ACCOUNT_ID}/access/service_tokens",
        {"name": SERVICE_TOKEN_NAME, "duration": "8760h"},
    )
    service_token_id = created_st["id"]
    cf_access_client_id = created_st["client_id"]
    cf_access_client_secret = created_st.get("client_secret", "")
    print(f"==> Created Access Service Token {SERVICE_TOKEN_NAME} ({service_token_id})")

# 6. Access Self-Hosted Apps & Policies
def upsert_access_app(name: str, domain: str) -> str:
    apps = cf_request("GET", f"/accounts/{ACCOUNT_ID}/access/apps") or []
    existing = next((a for a in apps if a.get("domain") == domain or a.get("name") == name), None)
    body = {
        "name": name,
        "domain": domain,
        "type": "self_hosted",
        "session_duration": "24h",
        "auto_redirect_to_identity": False,
    }
    if existing:
        app_id = existing["id"]
        cf_request("PUT", f"/accounts/{ACCOUNT_ID}/access/apps/{app_id}", body)
        print(f"==> Updated Access app '{name}' ({domain})")
    else:
        created = cf_request("POST", f"/accounts/{ACCOUNT_ID}/access/apps", body)
        app_id = created["id"]
        print(f"==> Created Access app '{name}' ({domain})")
    return app_id


def upsert_app_policy(app_id: str, policy_body: dict) -> None:
    policies = cf_request("GET", f"/accounts/{ACCOUNT_ID}/access/apps/{app_id}/policies") or []
    existing = next((p for p in policies if p.get("name") == policy_body["name"]), None)
    if existing:
        cf_request(
            "PUT",
            f"/accounts/{ACCOUNT_ID}/access/apps/{app_id}/policies/{existing['id']}",
            policy_body,
        )
    else:
        cf_request("POST", f"/accounts/{ACCOUNT_ID}/access/apps/{app_id}/policies", policy_body)


human_require = [{"ip": {"ip": cidr}} for cidr in ADMIN_ALLOW_IPS]
human_policy = {
    "name": "Admin Allow",
    "decision": "allow",
    "precedence": 2,
    "include": [{"email": {"email": ADMIN_EMAIL}}],
    "exclude": [],
    "require": human_require,
}
ci_service_token_policy = {
    "name": "GitHub Actions CD Service Token",
    "decision": "non_identity",
    "precedence": 1,
    "include": [{"service_token": {"token_id": service_token_id}}],
    "exclude": [],
    "require": [],
}

coolify_app_id = upsert_access_app("Stocks 0nchain Coolify", COOLIFY_HOSTNAME)
upsert_app_policy(coolify_app_id, ci_service_token_policy)
upsert_app_policy(coolify_app_id, human_policy)

grafana_app_id = upsert_access_app("Stocks 0nchain Grafana", GRAFANA_HOSTNAME)
upsert_app_policy(grafana_app_id, human_policy)
print(
    f"==> Synced Access policies (human email + {'IP allowlist' if human_require else 'no IP restriction'}; "
    "CI service token on Coolify only)"
)

# 7. Origin shared-secret WAF Custom Rule (matches infra/cloudflare/setup.sh description exactly)
waf_desc = "Stocks 0nchain require x-origin-secret on origin API"
existing_ruleset = cf_request(
    "GET",
    f"/zones/{ZONE_ID}/rulesets/phases/http_request_firewall_custom/entrypoint",
    allow_404=True,
) or {}
rules = [r for r in (existing_ruleset.get("rules") or []) if r.get("description") != waf_desc]
escaped_host = ORIGIN_API_HOSTNAME.replace("\\", "\\\\").replace('"', '\\"')
escaped_secret = ORIGIN_SHARED_SECRET.replace("\\", "\\\\").replace('"', '\\"')
rules.append(
    {
        "action": "block",
        "description": waf_desc,
        "enabled": True,
        "expression": (
            f'(http.host eq "{escaped_host}" and '
            f'not any(http.request.headers["x-origin-secret"][*] eq "{escaped_secret}"))'
        ),
    }
)
ruleset_body = {
    "description": existing_ruleset.get("description") or "Custom WAF rules",
    "rules": rules,
}
ruleset_id = existing_ruleset.get("id")
if ruleset_id:
    cf_request("PUT", f"/zones/{ZONE_ID}/rulesets/{ruleset_id}", ruleset_body)
else:
    cf_request(
        "PUT",
        f"/zones/{ZONE_ID}/rulesets/phases/http_request_firewall_custom/entrypoint",
        ruleset_body,
    )
print("==> Synced WAF custom rule requiring x-origin-secret on origin API hostname")

# 8. Persist secrets safely
env_lines = [
    f"CLOUDFLARE_ACCOUNT_ID={ACCOUNT_ID}",
    f"CLOUDFLARE_ZONE_ID={ZONE_ID}",
    f"TUNNEL_ID={tunnel_id}",
    f"TUNNEL_TOKEN={tunnel_token}",
    f"COOLIFY_DOMAIN={COOLIFY_HOSTNAME}",
    f"GRAFANA_DOMAIN={GRAFANA_HOSTNAME}",
    f"ORIGIN_API_HOSTNAME={ORIGIN_API_HOSTNAME}",
    f"ORIGIN_SHARED_SECRET={ORIGIN_SHARED_SECRET}",
    f"CF_ACCESS_CLIENT_ID={cf_access_client_id}",
]
if cf_access_client_secret:
    env_lines.append(f"CF_ACCESS_CLIENT_SECRET={cf_access_client_secret}")

if OUTPUT_ENV_FILE:
    fd = os.open(OUTPUT_ENV_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write("\n".join(env_lines) + "\n")
    os.chmod(OUTPUT_ENV_FILE, 0o600)
    print("")
    print(f"Done! Wrote secrets (chmod 600) to: {OUTPUT_ENV_FILE}")
    print("  - Copy values into Coolify env vars & GitHub Secrets, then delete that file.")
    if GENERATED_ORIGIN_HOST or GENERATED_ORIGIN_SECRET:
        print("  - Auto-generated ORIGIN_API_HOSTNAME / ORIGIN_SHARED_SECRET are saved inside that file.")
    if not cf_access_client_secret:
        print("  - CF_ACCESS_CLIENT_SECRET was omitted (existing service token reused).")
else:
    print("")
    print("Done! (Re-run with OUTPUT_ENV_FILE=/tmp/stockchain-cloudflare.env to export secrets cleanly without printing them.)")
    print(f"  COOLIFY_DOMAIN={COOLIFY_HOSTNAME}")
    print(f"  GRAFANA_DOMAIN={GRAFANA_HOSTNAME}")
    print(f"  TUNNEL_ID={tunnel_id}")
    print(f"  CF_ACCESS_CLIENT_ID={cf_access_client_id}")
PY
