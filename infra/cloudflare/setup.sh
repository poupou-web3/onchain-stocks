#!/usr/bin/env bash
set -euo pipefail

# Idempotent Cloudflare setup for Stocks 0nchain:
# - Creates/reuses Managed Turnstile widget for APP_HOSTNAME
# - Creates/reuses Cloudflare Web Analytics (RUM) site for APP_HOSTNAME
# - Ensures a WAF rate-limit rule on swap POST endpoints
#
# Required env:
#   CLOUDFLARE_API_TOKEN=...
#   CLOUDFLARE_ZONE_NAME=example.com
#   APP_HOSTNAME=stocks.example.com
# Optional env:
#   CLOUDFLARE_ACCOUNT_ID=... (auto-discovered if unset)
#   RATE_LIMIT_PERIOD=10
#   RATE_LIMIT_REQUESTS=15
#   ORIGIN_API_HOSTNAME=... (enables WAF rule requiring x-origin-secret header)
#   ORIGIN_SHARED_SECRET=... (required when ORIGIN_API_HOSTNAME is set)
#   OPS_GRAFANA_HOSTNAME=... (optional IP allowlist WAF rule for human-only Grafana host)
#   OPS_ALLOW_IPS=... (comma-separated CIDRs, e.g. Tailscale Exit Node public IP/32)
#     NOTE: Never apply IP-only WAF rules to ops-coolify.0nchain.dev if GitHub Actions calls it
#           via Cloudflare Access Service Token — put human IP rules in the Access Policy instead.

: "${CLOUDFLARE_API_TOKEN:?Set CLOUDFLARE_API_TOKEN before running}"
: "${CLOUDFLARE_ZONE_NAME:?Set CLOUDFLARE_ZONE_NAME before running}"
: "${APP_HOSTNAME:?Set APP_HOSTNAME before running}"
ZONE_NAME="${CLOUDFLARE_ZONE_NAME}"
RATE_LIMIT_PERIOD="${RATE_LIMIT_PERIOD:-10}"
RATE_LIMIT_REQUESTS="${RATE_LIMIT_REQUESTS:-15}"

cf_api() {
  local method="$1"
  local path="$2"
  local data="${3:-}"
  if [ -n "${data}" ]; then
    curl -sS -X "${method}" \
      -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
      -H "Content-Type: application/json" \
      --data "${data}" \
      "https://api.cloudflare.com/client/v4${path}"
  else
    curl -sS -X "${method}" \
      -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
      "https://api.cloudflare.com/client/v4${path}"
  fi
}

ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-$(cf_api GET "/accounts" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['result'][0]['id'])")}"
ZONE_ID="$(cf_api GET "/zones?name=${ZONE_NAME}" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['result'][0]['id'])")"

echo "CLOUDFLARE_ACCOUNT_ID=${ACCOUNT_ID}"
echo "CLOUDFLARE_ZONE_ID=${ZONE_ID}"

# 1. Turnstile Widget (Managed)
EXISTING_SITEKEY="$(cf_api GET "/accounts/${ACCOUNT_ID}/challenges/widgets" | python3 -c "
import sys, json
d = json.load(sys.stdin)
for w in d.get('result') or []:
    if '${APP_HOSTNAME}' in (w.get('domains') or []):
        print(w.get('sitekey', ''))
        break
")"

if [ -n "${EXISTING_SITEKEY}" ]; then
  echo "Reusing Turnstile widget for ${APP_HOSTNAME}: ${EXISTING_SITEKEY}"
  WIDGET_JSON="$(cf_api GET "/accounts/${ACCOUNT_ID}/challenges/widgets/${EXISTING_SITEKEY}")"
else
  echo "Creating Managed Turnstile widget for ${APP_HOSTNAME}"
  WIDGET_JSON="$(cf_api POST "/accounts/${ACCOUNT_ID}/challenges/widgets" "{\"name\":\"Stocks 0nchain (${APP_HOSTNAME})\",\"domains\":[\"${APP_HOSTNAME}\"],\"mode\":\"managed\"}")"
fi

TURNSTILE_SITE_KEY="$(printf '%s' "${WIDGET_JSON}" | python3 -c "import sys,json; print(json.load(sys.stdin)['result']['sitekey'])")"
TURNSTILE_SECRET_KEY="$(printf '%s' "${WIDGET_JSON}" | python3 -c "import sys,json; print(json.load(sys.stdin)['result']['secret'])")"
echo "TURNSTILE_SITE_KEY=${TURNSTILE_SITE_KEY}"

# 2. Cloudflare Web Analytics (RUM)
RUM_TOKEN="$(cf_api GET "/accounts/${ACCOUNT_ID}/rum/site_info/list" | python3 -c "
import sys, json
d = json.load(sys.stdin)
for s in d.get('result') or []:
    if s.get('host') == '${APP_HOSTNAME}':
        print(s.get('site_token', ''))
        break
")"

if [ -z "${RUM_TOKEN}" ]; then
  echo "Creating Cloudflare Web Analytics site for ${APP_HOSTNAME}"
  RUM_RESP="$(cf_api POST "/accounts/${ACCOUNT_ID}/rum/site_info" "{\"host\":\"${APP_HOSTNAME}\",\"zone_tag\":\"${ZONE_ID}\",\"auto_install\":false}")"
  RUM_TOKEN="$(printf '%s' "${RUM_RESP}" | python3 -c "import sys,json; r=json.load(sys.stdin); print((r.get('result') or {}).get('site_token', ''))")"
fi
echo "CF_WEB_ANALYTICS_TOKEN=${RUM_TOKEN}"

# 3. WAF Rate Limit rule on /api/v1/uniswap/*
EXISTING_RL_ID="$(cf_api GET "/zones/${ZONE_ID}/rulesets/phases/http_ratelimit/entrypoint" | python3 -c "
import sys, json
d = json.load(sys.stdin)
print((d.get('result') or {}).get('id', ''))
")"

RL_RULE_PAYLOAD="{\"description\":\"Rate limit Stocks 0nchain swap endpoints\",\"rules\":[{\"action\":\"block\",\"description\":\"Stocks 0nchain swap quote/build rate limit\",\"enabled\":true,\"expression\":\"(http.host eq \\\"${APP_HOSTNAME}\\\" and starts_with(http.request.uri.path, \\\"/api/v1/uniswap/\\\") and http.request.method eq \\\"POST\\\")\",\"ratelimit\":{\"characteristics\":[\"ip.src\"],\"period\":${RATE_LIMIT_PERIOD},\"requests_per_period\":${RATE_LIMIT_REQUESTS},\"mitigation_timeout\":${RATE_LIMIT_PERIOD}}}]}"

if [ -n "${EXISTING_RL_ID}" ]; then
  cf_api PUT "/zones/${ZONE_ID}/rulesets/${EXISTING_RL_ID}" "${RL_RULE_PAYLOAD}" >/dev/null || true
else
  cf_api PUT "/zones/${ZONE_ID}/rulesets/phases/http_ratelimit/entrypoint" "${RL_RULE_PAYLOAD}" >/dev/null || true
fi
echo "WAF rate limit rule synced for https://${APP_HOSTNAME}/api/v1/uniswap/*"

# 4. Optional WAF Custom Rules (Origin shared secret + human-only Grafana IP allowlist)
if [ -n "${ORIGIN_API_HOSTNAME:-}" ] || [ -n "${OPS_GRAFANA_HOSTNAME:-}" ]; then
  if [ -n "${ORIGIN_API_HOSTNAME:-}" ] && [ -z "${ORIGIN_SHARED_SECRET:-}" ]; then
    echo "Error: ORIGIN_SHARED_SECRET must be set when ORIGIN_API_HOSTNAME is provided" >&2
    exit 1
  fi
  if [ -n "${OPS_GRAFANA_HOSTNAME:-}" ] && [ -z "${OPS_ALLOW_IPS:-}" ]; then
    echo "Error: OPS_ALLOW_IPS must be set when OPS_GRAFANA_HOSTNAME is provided" >&2
    exit 1
  fi

  CUR_CUSTOM_RULESET="$(cf_api GET "/zones/${ZONE_ID}/rulesets/phases/http_request_firewall_custom/entrypoint")"
  CUSTOM_PAYLOAD="$(CUR_RULESET="${CUR_CUSTOM_RULESET}" \
    ORIGIN_API_HOSTNAME="${ORIGIN_API_HOSTNAME:-}" \
    ORIGIN_SHARED_SECRET="${ORIGIN_SHARED_SECRET:-}" \
    OPS_GRAFANA_HOSTNAME="${OPS_GRAFANA_HOSTNAME:-}" \
    OPS_ALLOW_IPS="${OPS_ALLOW_IPS:-}" \
    python3 -c '
import json, os

existing = json.loads(os.environ["CUR_RULESET"]).get("result") or {}
rules = [r for r in (existing.get("rules") or [])]

managed_descs = set()
origin_host = os.environ.get("ORIGIN_API_HOSTNAME", "").strip()
origin_secret = os.environ.get("ORIGIN_SHARED_SECRET", "").strip()
if origin_host and origin_secret:
    desc = "Stocks 0nchain require x-origin-secret on origin API"
    managed_descs.add(desc)
    escaped_host = origin_host.replace("\\", "\\\\").replace("\"", "\\\"")
    escaped_secret = origin_secret.replace("\\", "\\\\").replace("\"", "\\\"")
    rules = [r for r in rules if r.get("description") != desc]
    rules.append({
        "action": "block",
        "description": desc,
        "enabled": True,
        "expression": f"(http.host eq \"{escaped_host}\" and not any(http.request.headers[\"x-origin-secret\"][*] eq \"{escaped_secret}\"))",
    })

grafana_host = os.environ.get("OPS_GRAFANA_HOSTNAME", "").strip()
ops_ips_raw = os.environ.get("OPS_ALLOW_IPS", "").strip()
if grafana_host and ops_ips_raw:
    desc = "Stocks 0nchain restrict Grafana to allowed public IPs"
    managed_descs.add(desc)
    cidrs = [c.strip() for c in ops_ips_raw.split(",") if c.strip()]
    escaped_host = grafana_host.replace("\\", "\\\\").replace("\"", "\\\"")
    ip_list = " ".join(cidrs)
    rules = [r for r in rules if r.get("description") != desc]
    rules.append({
        "action": "block",
        "description": desc,
        "enabled": True,
        "expression": f"(http.host eq \"{escaped_host}\" and not ip.src in {{{ip_list}}})",
    })

print(json.dumps({
    "id": existing.get("id", ""),
    "payload": {
        "description": existing.get("description") or "Custom WAF rules",
        "rules": rules,
    },
}))
')"

  CUSTOM_RULESET_ID="$(printf '%s' "${CUSTOM_PAYLOAD}" | python3 -c "import sys,json; print(json.load(sys.stdin)['id'])")"
  CUSTOM_RULESET_BODY="$(printf '%s' "${CUSTOM_PAYLOAD}" | python3 -c "import sys,json; print(json.dumps(json.load(sys.stdin)['payload']))")"

  if [ -n "${CUSTOM_RULESET_ID}" ]; then
    cf_api PUT "/zones/${ZONE_ID}/rulesets/${CUSTOM_RULESET_ID}" "${CUSTOM_RULESET_BODY}" >/dev/null
  else
    cf_api PUT "/zones/${ZONE_ID}/rulesets/phases/http_request_firewall_custom/entrypoint" "${CUSTOM_RULESET_BODY}" >/dev/null
  fi
  echo "WAF custom rules synced (${ORIGIN_API_HOSTNAME:+origin-secret}${ORIGIN_API_HOSTNAME:+ }${OPS_GRAFANA_HOSTNAME:+grafana-ip-allowlist})"
fi

if [ -n "${OUTPUT_ENV_FILE:-}" ]; then
  umask 077
  cat <<EOF > "${OUTPUT_ENV_FILE}"
CLOUDFLARE_ACCOUNT_ID=${ACCOUNT_ID}
CLOUDFLARE_ZONE_ID=${ZONE_ID}
TURNSTILE_SITE_KEY=${TURNSTILE_SITE_KEY}
TURNSTILE_SECRET_KEY=${TURNSTILE_SECRET_KEY}
CF_WEB_ANALYTICS_TOKEN=${RUM_TOKEN}
EOF
fi
