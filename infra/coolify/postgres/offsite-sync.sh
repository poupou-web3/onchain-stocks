#!/bin/sh
set -eu

# Periodic offsite backup sync for /backups using rclone.
# Supports either:
#   1. Cloudflare R2 / S3: BACKUP_S3_BUCKET, BACKUP_S3_ENDPOINT,
#      BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY
#   2. Google Cloud Storage: BACKUP_GCS_BUCKET and
#      (BACKUP_GCS_SA_JSON_B64 or GCP_SERVICE_ACCOUNT_JSON_B64)
#
# If neither target is configured, logs a warning and stays idle cleanly
# (local daily backups continue in pg_backups).

INITIAL_DELAY="${BACKUP_INITIAL_DELAY_SECS:-300}"
INTERVAL="${BACKUP_SYNC_INTERVAL_SECS:-21600}"
BACKUP_DIR="${BACKUP_DIR:-/backups}"
GCS_SA_FILE="/tmp/gcs-sa.json"

trap 'rm -f "${GCS_SA_FILE}"' EXIT

send_telegram_alert() {
  msg="$1"
  if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ]; then
    wget -qO- --timeout=10 \
      --post-data="chat_id=${TELEGRAM_CHAT_ID}&parse_mode=HTML&disable_web_page_preview=true&text=${msg}" \
      "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" >/dev/null 2>&1 || \
      echo "[offsite-backup] WARN: Failed to send Telegram failure alert." >&2
  fi
}

TARGET_DESC=""
DEST=""

if [ -n "${BACKUP_S3_BUCKET:-}" ] && \
   [ -n "${BACKUP_S3_ENDPOINT:-}" ] && \
   [ -n "${BACKUP_S3_ACCESS_KEY_ID:-}" ] && \
   [ -n "${BACKUP_S3_SECRET_ACCESS_KEY:-}" ]; then
  export RCLONE_CONFIG_OFFSITE_TYPE="s3"
  export RCLONE_CONFIG_OFFSITE_PROVIDER="${BACKUP_S3_PROVIDER:-Cloudflare}"
  export RCLONE_CONFIG_OFFSITE_ENDPOINT="${BACKUP_S3_ENDPOINT}"
  export RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID="${BACKUP_S3_ACCESS_KEY_ID}"
  export RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY="${BACKUP_S3_SECRET_ACCESS_KEY}"
  export RCLONE_CONFIG_OFFSITE_REGION="${BACKUP_S3_REGION:-auto}"
  export RCLONE_CONFIG_OFFSITE_NO_CHECK_BUCKET="true"
  PREFIX="${BACKUP_S3_PREFIX:-stockchain-postgres}"
  DEST="offsite:${BACKUP_S3_BUCKET}/${PREFIX}"
  TARGET_DESC="S3/R2 (${BACKUP_S3_BUCKET}/${PREFIX})"
elif [ -n "${BACKUP_GCS_BUCKET:-}" ] && \
     { [ -n "${BACKUP_GCS_SA_JSON_B64:-}" ] || [ -n "${GCP_SERVICE_ACCOUNT_JSON_B64:-}" ]; }; then
  SA_B64="${BACKUP_GCS_SA_JSON_B64:-${GCP_SERVICE_ACCOUNT_JSON_B64}}"
  umask 077
  printf '%s' "${SA_B64}" | base64 -d > "${GCS_SA_FILE}"
  chmod 600 "${GCS_SA_FILE}"
  export RCLONE_CONFIG_OFFSITE_TYPE="google cloud storage"
  export RCLONE_CONFIG_OFFSITE_SERVICE_ACCOUNT_FILE="${GCS_SA_FILE}"
  export RCLONE_CONFIG_OFFSITE_BUCKET_POLICY_ONLY="true"
  PREFIX="${BACKUP_GCS_PREFIX:-stockchain-postgres}"
  DEST="offsite:${BACKUP_GCS_BUCKET}/${PREFIX}"
  TARGET_DESC="GCS (${BACKUP_GCS_BUCKET}/${PREFIX})"
fi

if [ -z "${DEST}" ]; then
  echo "[offsite-backup] WARN: Offsite backup target not configured; local daily backups continue in ${BACKUP_DIR}."
  echo "[offsite-backup] Set BACKUP_S3_* (R2/S3) or BACKUP_GCS_BUCKET + BACKUP_GCS_SA_JSON_B64 (GCS) to enable offsite sync."
  while true; do
    sleep 3600
  done
fi

echo "[offsite-backup] Enabled -> ${TARGET_DESC} (initial delay=${INITIAL_DELAY}s, interval=${INTERVAL}s)"
sleep "${INITIAL_DELAY}"

while true; do
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "[offsite-backup] ${ts} Starting rclone sync to ${TARGET_DESC}..."
  if rclone sync "${BACKUP_DIR}" "${DEST}" \
      --exclude "*-latest.*" \
      --exclude "*.tmp" \
      --stats-one-line \
      --log-level INFO; then
    echo "[offsite-backup] $(date -u +%Y-%m-%dT%H:%M:%SZ) Sync succeeded."
  else
    rc=$?
    echo "[offsite-backup] ERROR: rclone sync failed with exit code ${rc}." >&2
    send_telegram_alert "<b>BACKUP FAILED</b>%0AOffsite PostgreSQL backup sync to <code>${TARGET_DESC}</code> failed (exit ${rc})."
  fi
  sleep "${INTERVAL}"
done
