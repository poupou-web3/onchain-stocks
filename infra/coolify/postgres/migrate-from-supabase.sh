#!/bin/sh
set -eu

# Idempotent, atomic, verified data migration from Supabase PostgreSQL -> local PostgreSQL 17.
# Runs inside postgres:17-alpine (POSIX BusyBox sh).
#
# No-op (exit 0) when MIGRATE_FROM_SUPABASE_URL is empty.
#
# Expected env:
#   MIGRATE_FROM_SUPABASE_URL   Supabase session pooler URL (:5432; :6543 rejected)
#   POSTGRES_USER               Local PG user (default: stocks)
#   POSTGRES_DB                 Local PG database (default: tokenized_stocks)
#   POSTGRES_PASSWORD           Local PG password (required when migrating)
#   PGHOST / PGPORT             Local PG host/port (default: postgres / 5432)
#   MIGRATION_RUN_ID            Unique run identifier for idempotency marker
#   MIGRATION_ALLOW_OVERWRITE   Must be "true" to overwrite an already-populated target DB
#   MIGRATION_STATE_DIR         Directory for migrated.json (default: /var/lib/migration-state)

SRC_URL="${MIGRATE_FROM_SUPABASE_URL:-}"
if [ -z "${SRC_URL}" ]; then
  echo "[supabase-migrator] MIGRATE_FROM_SUPABASE_URL is unset; skipping data import."
  exit 0
fi

# Reject Supabase transaction pooler (:6543) — pg_dump requires a session-level connection.
case "${SRC_URL}" in
  *:6543/*|*:6543\?*|*:6543)
    echo "[supabase-migrator] ERROR: MIGRATE_FROM_SUPABASE_URL uses port 6543 (transaction pooler)." >&2
    echo "[supabase-migrator] Use the Supabase session pooler URL on port 5432 for pg_dump." >&2
    exit 1
    ;;
esac

LOCAL_HOST="${PGHOST:-postgres}"
LOCAL_PORT="${PGPORT:-5432}"
LOCAL_USER="${POSTGRES_USER:-stocks}"
LOCAL_DB="${POSTGRES_DB:-tokenized_stocks}"
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD must be set when migrating}"

RUN_ID="${MIGRATION_RUN_ID:-manual-$(date -u +%Y%m%dT%H%M%SZ)}"
ALLOW_OVERWRITE="${MIGRATION_ALLOW_OVERWRITE:-false}"
STATE_DIR="${MIGRATION_STATE_DIR:-/var/lib/migration-state}"
STATE_FILE="${STATE_DIR}/migrated.json"

mkdir -p "${STATE_DIR}"

DUMP_FILE="/tmp/supabase-data.sql"
RESTORE_FILE="/tmp/restore.sql"
TABLES_FILE="/tmp/tables.txt"
trap 'rm -f "${DUMP_FILE}" "${RESTORE_FILE}" "${TABLES_FILE}"' EXIT

local_psql() {
  PGHOST="${LOCAL_HOST}" \
  PGPORT="${LOCAL_PORT}" \
  PGUSER="${LOCAL_USER}" \
  PGDATABASE="${LOCAL_DB}" \
  PGPASSWORD="${POSTGRES_PASSWORD}" \
  psql -v ON_ERROR_STOP=1 "$@"
}

src_psql() {
  env -u PGHOST -u PGPORT -u PGUSER -u PGDATABASE -u PGPASSWORD \
    psql "${SRC_URL}" -v ON_ERROR_STOP=1 "$@"
}

echo "[supabase-migrator] Verifying local PostgreSQL extension pg_stat_statements..."
local_psql -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;" >/dev/null

# Idempotency check against previous completed run ID
if [ -f "${STATE_FILE}" ] && [ -n "${MIGRATION_RUN_ID:-}" ]; then
  if grep -Fq "\"run_id\": \"${MIGRATION_RUN_ID}\"" "${STATE_FILE}"; then
    echo "[supabase-migrator] Run ID '${MIGRATION_RUN_ID}' already completed (found in ${STATE_FILE}); skipping."
    exit 0
  fi
fi

# Overwrite safety guard (check state file and non-seed production tables;
# chains & issuers are seeded by 0002_seed_chains_and_issuers.sql on a fresh DB).
if [ "${ALLOW_OVERWRITE}" != "true" ]; then
  if [ -f "${STATE_FILE}" ]; then
    echo "[supabase-migrator] ERROR: ${STATE_FILE} already exists and MIGRATION_ALLOW_OVERWRITE != true." >&2
    exit 1
  fi
  existing_rows=0
  for tbl in underlyings token_deployments dex_pools market_snapshots x402_payments; do
    exists="$(local_psql -Atc "SELECT to_regclass('public.${tbl}') IS NOT NULL;")"
    if [ "${exists}" = "t" ]; then
      cnt="$(local_psql -Atc "SELECT count(*) FROM public.\"${tbl}\";")"
      if [ "${cnt}" -gt 0 ]; then
        echo "[supabase-migrator] Target table public.${tbl} already has ${cnt} row(s)." >&2
        existing_rows=$((existing_rows + cnt))
      fi
    fi
  done
  if [ "${existing_rows}" -gt 0 ]; then
    echo "[supabase-migrator] ERROR: Refusing to overwrite populated target database (MIGRATION_ALLOW_OVERWRITE != true)." >&2
    exit 1
  fi
fi

echo "[supabase-migrator] Discovering public application tables (excluding _sqlx_migrations)..."
local_psql -Atc "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_sqlx_migrations' ORDER BY tablename;" > "${TABLES_FILE}"

if [ ! -s "${TABLES_FILE}" ]; then
  echo "[supabase-migrator] ERROR: No tables found in local public schema. Ensure db-migrate ran first." >&2
  exit 1
fi

# Build positional args for pg_dump and comma-separated TRUNCATE list.
set --
TRUNCATE_LIST=""
TABLE_COUNT=0
while IFS= read -r tbl; do
  [ -n "${tbl}" ] || continue
  set -- "$@" "--table=public.${tbl}"
  if [ -z "${TRUNCATE_LIST}" ]; then
    TRUNCATE_LIST="public.\"${tbl}\""
  else
    TRUNCATE_LIST="${TRUNCATE_LIST}, public.\"${tbl}\""
  fi
  TABLE_COUNT=$((TABLE_COUNT + 1))
done < "${TABLES_FILE}"

echo "[supabase-migrator] Dumping ${TABLE_COUNT} table(s) (data-only) from Supabase session pooler..."
env -u PGHOST -u PGPORT -u PGUSER -u PGDATABASE -u PGPASSWORD \
  pg_dump "${SRC_URL}" \
    --data-only \
    --no-owner \
    --no-privileges \
    --disable-triggers \
    "$@" \
    -f "${DUMP_FILE}"

DUMP_BYTES="$(wc -c < "${DUMP_FILE}" | tr -d ' ')"
echo "[supabase-migrator] Dump complete (${DUMP_BYTES} bytes). Preparing atomic restore..."

cat <<EOF > "${RESTORE_FILE}"
SET lock_timeout = 0;
SET statement_timeout = 0;
TRUNCATE TABLE ${TRUNCATE_LIST} RESTART IDENTITY CASCADE;
\i ${DUMP_FILE}
EOF

echo "[supabase-migrator] Restoring inside a single transaction..."
local_psql --single-transaction -f "${RESTORE_FILE}" >/dev/null

echo "[supabase-migrator] Running ANALYZE to warm planner statistics..."
local_psql -c "ANALYZE;" >/dev/null

echo "[supabase-migrator] Verifying row-count parity across all ${TABLE_COUNT} table(s)..."
MISMATCHES=0
COUNTS_JSON=""
while IFS= read -r tbl; do
  [ -n "${tbl}" ] || continue
  src_cnt="$(src_psql -Atc "SELECT count(*) FROM public.\"${tbl}\";")"
  dst_cnt="$(local_psql -Atc "SELECT count(*) FROM public.\"${tbl}\";")"
  if [ "${src_cnt}" = "${dst_cnt}" ]; then
    echo "  OK   ${tbl}: source=${src_cnt} target=${dst_cnt}"
  else
    echo "  FAIL ${tbl}: source=${src_cnt} target=${dst_cnt}" >&2
    MISMATCHES=$((MISMATCHES + 1))
  fi
  entry="    \"${tbl}\": ${dst_cnt}"
  if [ -z "${COUNTS_JSON}" ]; then
    COUNTS_JSON="${entry}"
  else
    COUNTS_JSON="${COUNTS_JSON},
${entry}"
  fi
done < "${TABLES_FILE}"

if [ "${MISMATCHES}" -gt 0 ]; then
  echo "[supabase-migrator] ERROR: ${MISMATCHES} table(s) failed row-count parity check!" >&2
  exit 1
fi

MIGRATED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
TMP_STATE="${STATE_FILE}.tmp"
cat <<EOF > "${TMP_STATE}"
{
  "run_id": "${RUN_ID}",
  "migrated_at": "${MIGRATED_AT}",
  "tables": {
${COUNTS_JSON}
  }
}
EOF
mv "${TMP_STATE}" "${STATE_FILE}"
chmod 600 "${STATE_FILE}"

echo "[supabase-migrator] SUCCESS: Migrated and verified ${TABLE_COUNT} table(s) (run_id=${RUN_ID})."
