#!/usr/bin/env bash
# Redeploys the Coolify `monitoring` stack when infra/monitoring differs from the commit it runs.
# Comparing with the running commit (not the last push) also picks up rollouts that failed earlier.
#
# Required: COOLIFY_DOMAIN, COOLIFY_API_TOKEN, GITHUB_SHA, and a checkout with full history.
# Optional: CF_ACCESS_CLIENT_ID + CF_ACCESS_CLIENT_SECRET, FORCE=true,
#           GRAFANA_ADMIN_PASSWORD (without it, the variables stored in Coolify are kept as they are).
set -euo pipefail

: "${COOLIFY_DOMAIN:?}" "${COOLIFY_API_TOKEN:?}" "${GITHUB_SHA:?}"
CONFIG_DIR="infra/monitoring"
POLL_SECONDS="${POLL_SECONDS:-5}"

coolify() {
  local method="$1" path="$2" body="${3:-}"
  local -a args=(--silent --show-error --fail --max-time 60 -X "${method}"
    -H "Authorization: Bearer ${COOLIFY_API_TOKEN}"
    -H "Accept: application/json"
    -H "Content-Type: application/json")
  if [ -n "${CF_ACCESS_CLIENT_ID:-}" ] && [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
    args+=(-H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}"
      -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}")
  fi
  if [ -n "${body}" ]; then
    curl "${args[@]}" --data-binary @- "https://${COOLIFY_DOMAIN}/api/v1${path}" <<< "${body}"
  else
    curl "${args[@]}" "https://${COOLIFY_DOMAIN}/api/v1${path}"
  fi
}

uuid="$(coolify GET /applications | jq -r '[.[] | select(.name == "monitoring") | .uuid][0] // empty')"
if [ -z "${uuid}" ]; then
  echo "::error::No Coolify app named 'monitoring' found"
  exit 1
fi
echo "::add-mask::${uuid}"

running="$(coolify GET "/deployments/applications/${uuid}?take=20" \
  | jq -r '[.deployments[] | select(.status == "finished") | .commit][0] // empty')"

if [ "${FORCE:-false}" = "true" ]; then
  echo "==> Redeploying monitoring: requested with sync_infra"
elif [ -z "${running}" ] || ! git cat-file -e "${running}^{commit}" 2>/dev/null; then
  echo "==> Redeploying monitoring: the running commit is unknown (${running:-none})"
elif git diff --quiet "${running}" "${GITHUB_SHA}" -- "${CONFIG_DIR}"; then
  echo "==> Monitoring is up to date (running ${running:0:7})"
  exit 0
else
  echo "==> Redeploying monitoring: ${CONFIG_DIR} changed since ${running:0:7}"
  git diff --stat "${running}" "${GITHUB_SHA}" -- "${CONFIG_DIR}"
fi

if [ -n "${GRAFANA_ADMIN_PASSWORD:-}" ]; then
  echo "==> Syncing environment variables"
  envs="$(jq -n '
    ["GRAFANA_DOMAIN", "GRAFANA_ADMIN_USER", "GRAFANA_ADMIN_PASSWORD", "SITE_URL",
     "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"]
    | map({key: ., value: (env[.] // ""), is_literal: true, is_multiline: false, is_preview: false})
    | {data: map(select(.value != ""))}')"
  coolify PATCH "/applications/${uuid}/envs/bulk" "${envs}" >/dev/null
fi

deployment="$(coolify POST "/deploy?uuid=${uuid}&force=false" \
  | jq -r '.deployments[0].deployment_uuid // .deployment_uuid // empty')"
if [ -z "${deployment}" ]; then
  echo "::error::Coolify did not return a deployment id for monitoring"
  exit 1
fi

for attempt in $(seq 1 60); do
  status="$(coolify GET "/deployments/${deployment}" | jq -r '.status // empty')"
  echo "    attempt ${attempt}/60 status=${status:-unknown}"
  case "${status}" in
    finished)
      echo "==> Monitoring deployed"
      exit 0
      ;;
    failed | cancelled | cancelled-by-user | error)
      echo "::error::Monitoring deployment ended with status=${status}"
      exit 1
      ;;
  esac
  sleep "${POLL_SECONDS}"
done
echo "::error::Timed out waiting for the monitoring deployment"
exit 1
