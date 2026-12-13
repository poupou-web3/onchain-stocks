#!/usr/bin/env bash
set -euo pipefail

# Idempotent GCP bootstrap for Stocks 0nchain production.
# Usage:
#   PROJECT_ID=my-gcp-project GITHUB_REPO=owner/repo REGION=europe-west1 ./infra/gcp/bootstrap.sh

: "${PROJECT_ID:?Set PROJECT_ID before running}"
: "${GITHUB_REPO:?Set GITHUB_REPO (owner/repo) before running}"
REGION="${REGION:-europe-west1}"
AR_REPO="${AR_REPO:-stockchain}"
ANALYTICS_BUCKET="${ANALYTICS_BUCKET:-${PROJECT_ID}-analytics}"
PUBSUB_TOPIC="${PUBSUB_TOPIC:-stockchain-api-events}"
PUBSUB_SUB="${PUBSUB_SUB:-stockchain-api-events-to-gcs}"
WIF_POOL="${WIF_POOL:-github-pool}"
WIF_PROVIDER="${WIF_PROVIDER:-github-provider}"
WIF_REF="${WIF_REF:-refs/heads/prod}"

echo "==> Bootstrapping GCP project ${PROJECT_ID} in ${REGION}"
gcloud config set project "${PROJECT_ID}" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"

echo "==> Enabling required GCP APIs"
gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  pubsub.googleapis.com \
  cloudscheduler.googleapis.com \
  secretmanager.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com \
  storage.googleapis.com \
  --project="${PROJECT_ID}"

echo "==> Ensuring Artifact Registry repository (${AR_REPO})"
if ! gcloud artifacts repositories describe "${AR_REPO}" --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud artifacts repositories create "${AR_REPO}" \
    --repository-format=docker \
    --location="${REGION}" \
    --description="Stocks 0nchain backend Docker images" \
    --project="${PROJECT_ID}"
fi

# Keep only the 5 newest versions per package so storage stays inside Artifact Registry free tier (0.5 GB)
CLEANUP_POLICY="$(mktemp)"
cat <<'EOF' > "${CLEANUP_POLICY}"
[
  {
    "name": "keep-recent-versions",
    "action": { "type": "Keep" },
    "mostRecentVersions": { "keepCount": 5 }
  },
  {
    "name": "delete-older-untagged",
    "action": { "type": "Delete" },
    "condition": { "tagState": "ANY", "olderThan": "604800s" }
  }
]
EOF
gcloud artifacts repositories set-cleanup-policies "${AR_REPO}" \
  --location="${REGION}" \
  --policy="${CLEANUP_POLICY}" \
  --project="${PROJECT_ID}" >/dev/null
rm -f "${CLEANUP_POLICY}"

echo "==> Ensuring GCS analytics bucket (gs://${ANALYTICS_BUCKET})"
GCLOUD_TOKEN="$(gcloud auth print-access-token)"
BUCKET_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' \
  -H "Authorization: Bearer ${GCLOUD_TOKEN}" \
  "https://storage.googleapis.com/storage/v1/b/${ANALYTICS_BUCKET}")"
if [ "${BUCKET_STATUS}" != "200" ]; then
  curl -sS --fail -X POST \
    -H "Authorization: Bearer ${GCLOUD_TOKEN}" \
    -H "Content-Type: application/json" \
    --data "{\"name\":\"${ANALYTICS_BUCKET}\",\"location\":\"${REGION}\",\"storageClass\":\"STANDARD\",\"iamConfiguration\":{\"uniformBucketLevelAccess\":{\"enabled\":true}}}" \
    "https://storage.googleapis.com/storage/v1/b?project=${PROJECT_ID}" >/dev/null
  echo "Created bucket gs://${ANALYTICS_BUCKET} in ${REGION}"
fi

echo "==> Ensuring Pub/Sub topic (${PUBSUB_TOPIC}) and native GCS subscription (${PUBSUB_SUB})"
if ! gcloud pubsub topics describe "${PUBSUB_TOPIC}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud pubsub topics create "${PUBSUB_TOPIC}" --project="${PROJECT_ID}"
fi

PUBSUB_SA="service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com"
# Ensure the Pub/Sub service identity exists
gcloud beta services identity create --service=pubsub.googleapis.com --project="${PROJECT_ID}" >/dev/null 2>&1 || true

# Grant Pub/Sub service agent GCS write + bucket read via JSON API (avoids Python 3.13 gcloud storage bug)
GCLOUD_TOKEN="$(gcloud auth print-access-token)"
CUR_IAM="$(curl -sS --fail -H "Authorization: Bearer ${GCLOUD_TOKEN}" "https://storage.googleapis.com/storage/v1/b/${ANALYTICS_BUCKET}/iam")"
UPDATED_IAM="$(printf '%s' "${CUR_IAM}" | python3 -c "
import sys, json
policy = json.load(sys.stdin)
member = 'serviceAccount:${PUBSUB_SA}'
bindings = policy.setdefault('bindings', [])
for role in ('roles/storage.objectCreator', 'roles/storage.legacyBucketReader'):
    b = next((x for x in bindings if x.get('role') == role), None)
    if b is None:
        bindings.append({'role': role, 'members': [member]})
    elif member not in b.get('members', []):
        b['members'].append(member)
print(json.dumps(policy))
")"
curl -sS --fail -X PUT \
  -H "Authorization: Bearer ${GCLOUD_TOKEN}" \
  -H "Content-Type: application/json" \
  --data "${UPDATED_IAM}" \
  "https://storage.googleapis.com/storage/v1/b/${ANALYTICS_BUCKET}/iam" >/dev/null

if ! gcloud pubsub subscriptions describe "${PUBSUB_SUB}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud pubsub subscriptions create "${PUBSUB_SUB}" \
    --topic="${PUBSUB_TOPIC}" \
    --cloud-storage-bucket="${ANALYTICS_BUCKET}" \
    --cloud-storage-file-prefix="api_events/" \
    --cloud-storage-file-suffix=".jsonl" \
    --cloud-storage-file-datetime-format="YYYY-MM-DD/hh_mm_ss" \
    --cloud-storage-output-format="text" \
    --cloud-storage-max-duration="10m" \
    --cloud-storage-max-bytes="10485760" \
    --project="${PROJECT_ID}"
fi

ensure_sa() {
  local name="$1"
  local display="$2"
  local email="${name}@${PROJECT_ID}.iam.gserviceaccount.com"
  if ! gcloud iam service-accounts describe "${email}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    gcloud iam service-accounts create "${name}" --display-name="${display}" --project="${PROJECT_ID}"
  fi
}

echo "==> Ensuring least-privilege Service Accounts"
ensure_sa "stockchain-runtime" "Stocks 0nchain Cloud Run Runtime"
ensure_sa "stockchain-scheduler" "Stocks 0nchain Cloud Scheduler Invoker"
ensure_sa "github-deployer" "Stocks 0nchain GitHub Actions Deployer"

RUNTIME_SA="stockchain-runtime@${PROJECT_ID}.iam.gserviceaccount.com"
SCHEDULER_SA="stockchain-scheduler@${PROJECT_ID}.iam.gserviceaccount.com"
DEPLOYER_SA="github-deployer@${PROJECT_ID}.iam.gserviceaccount.com"

# Runtime SA: publish to Pub/Sub analytics topic
gcloud pubsub topics add-iam-policy-binding "${PUBSUB_TOPIC}" \
  --member="serviceAccount:${RUNTIME_SA}" \
  --role="roles/pubsub.publisher" \
  --project="${PROJECT_ID}" >/dev/null

# Scheduler SA: invoke Cloud Run Jobs
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SCHEDULER_SA}" \
  --role="roles/run.invoker" \
  --condition=None >/dev/null

# GitHub deployer SA: push Docker images, deploy Cloud Run Services/Jobs, sync schedulers, actAs runtime/scheduler SAs
for role in roles/artifactregistry.writer roles/run.admin roles/cloudscheduler.admin; do
  gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${DEPLOYER_SA}" \
    --role="${role}" \
    --condition=None >/dev/null
done
for target_sa in "${RUNTIME_SA}" "${SCHEDULER_SA}"; do
  gcloud iam service-accounts add-iam-policy-binding "${target_sa}" \
    --member="serviceAccount:${DEPLOYER_SA}" \
    --role="roles/iam.serviceAccountUser" \
    --project="${PROJECT_ID}" >/dev/null
done

echo "==> Ensuring Secret Manager secrets"
for secret_name in \
  supabase-database-url-tx \
  supabase-database-url-session \
  origin-shared-secret \
  turnstile-secret-key \
  uniswap-api-key; do
  if ! gcloud secrets describe "${secret_name}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    gcloud secrets create "${secret_name}" \
      --replication-policy="user-managed" \
      --locations="${REGION}" \
      --project="${PROJECT_ID}"
  fi
  gcloud secrets add-iam-policy-binding "${secret_name}" \
    --member="serviceAccount:${RUNTIME_SA}" \
    --role="roles/secretmanager.secretAccessor" \
    --project="${PROJECT_ID}" >/dev/null
done

echo "==> Ensuring Workload Identity Federation for GitHub (${GITHUB_REPO})"
if ! gcloud iam workload-identity-pools describe "${WIF_POOL}" \
  --location="global" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools create "${WIF_POOL}" \
    --location="global" \
    --display-name="GitHub Actions Pool" \
    --project="${PROJECT_ID}"
fi

WIF_CONDITION="assertion.repository == '${GITHUB_REPO}' && assertion.ref == '${WIF_REF}'"
if ! gcloud iam workload-identity-pools providers describe "${WIF_PROVIDER}" \
  --workload-identity-pool="${WIF_POOL}" \
  --location="global" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers create-oidc "${WIF_PROVIDER}" \
    --location="global" \
    --workload-identity-pool="${WIF_POOL}" \
    --display-name="GitHub Actions OIDC" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.actor=assertion.actor,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
    --attribute-condition="${WIF_CONDITION}" \
    --project="${PROJECT_ID}"
else
  gcloud iam workload-identity-pools providers update-oidc "${WIF_PROVIDER}" \
    --location="global" \
    --workload-identity-pool="${WIF_POOL}" \
    --attribute-condition="${WIF_CONDITION}" \
    --project="${PROJECT_ID}" >/dev/null
fi

WIF_POOL_ID="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${WIF_POOL}"
WIF_PROVIDER_NAME="${WIF_POOL_ID}/providers/${WIF_PROVIDER}"

gcloud iam service-accounts add-iam-policy-binding "${DEPLOYER_SA}" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/${WIF_POOL_ID}/attribute.repository/${GITHUB_REPO}" \
  --project="${PROJECT_ID}" >/dev/null

echo ""
echo "Bootstrap complete!"
echo "  PROJECT_ID:       ${PROJECT_ID}"
echo "  REGION:           ${REGION}"
echo "  AR_IMAGE_BASE:    ${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/backend"
echo "  ANALYTICS_BUCKET: gs://${ANALYTICS_BUCKET}/api_events/"
echo "  PUBSUB_TOPIC:     projects/${PROJECT_ID}/topics/${PUBSUB_TOPIC}"
echo "  RUNTIME_SA:       ${RUNTIME_SA}"
echo "  SCHEDULER_SA:     ${SCHEDULER_SA}"
echo "  DEPLOYER_SA:      ${DEPLOYER_SA}"
echo "  WIF_PROVIDER:     ${WIF_PROVIDER_NAME}"
echo ""
echo "Optional Cloud Logging cost guard (run later if switching to warning-only request logs):"
echo "  gcloud logging sinks update _Default --add-exclusion='name=drop-cloudrun-2xx,description=Drop 2xx Cloud Run request logs (captured by Pub/Sub analytics),filter=resource.type=\"cloud_run_revision\" AND httpRequest.status>=200 AND httpRequest.status<400' --project=${PROJECT_ID}"
