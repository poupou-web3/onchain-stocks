#!/usr/bin/env bash
set -euo pipefail

# Idempotently creates the Cloud Scheduler jobs targeting Stocks 0nchain's indexer Cloud Run Jobs.
# Run once after the indexer Cloud Run Jobs exist (or re-run safely anytime).
# Usage:
#   PROJECT_ID=my-gcp-project REGION=europe-west1 ./infra/gcp/setup-schedulers.sh

: "${PROJECT_ID:?Set PROJECT_ID before running}"
REGION="${REGION:-europe-west1}"
SCHEDULER_SA="${SCHEDULER_SA:-stockchain-scheduler@${PROJECT_ID}.iam.gserviceaccount.com}"

upsert_schedule() {
  local sched_name="$1"
  local schedule="$2"
  local job_name="$3"
  local uri="https://${REGION}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${PROJECT_ID}/jobs/${job_name}:run"

  if gcloud scheduler jobs describe "${sched_name}" --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    gcloud scheduler jobs update http "${sched_name}" \
      --location="${REGION}" \
      --schedule="${schedule}" \
      --uri="${uri}" \
      --http-method=POST \
      --oauth-service-account-email="${SCHEDULER_SA}" \
      --project="${PROJECT_ID}" >/dev/null
    echo "Updated Cloud Scheduler job ${sched_name} (${schedule}) -> ${job_name}"
  else
    gcloud scheduler jobs create http "${sched_name}" \
      --location="${REGION}" \
      --schedule="${schedule}" \
      --uri="${uri}" \
      --http-method=POST \
      --oauth-service-account-email="${SCHEDULER_SA}" \
      --project="${PROJECT_ID}" >/dev/null
    echo "Created Cloud Scheduler job ${sched_name} (${schedule}) -> ${job_name}"
  fi
}

# 1. DEX pool refresh every 15 min (in-place updates, 0 DB storage growth)
upsert_schedule "stockchain-indexer-dex" "*/15 * * * *" "indexer-dex"

# 2. Historical snapshots every 2 hours
upsert_schedule "stockchain-indexer-snapshots" "5 */2 * * *" "indexer-snapshots"

# 3. Catalog + on-chain refresh + 45-day snapshot pruning every 4 hours
upsert_schedule "stockchain-indexer-maintenance" "20 */4 * * *" "indexer-maintenance"
