#!/usr/bin/env bash
# ==============================================================================
# Off-Site Encrypted Backup Script (`scripts/backup-offsite.sh`)
# ==============================================================================
# Orchestrates:
#   1. Nightly maintenance + hot SQLite snapshot (`VACUUM INTO`) via `scripts/maintenance.ts`
#   2. Encrypted off-site Restic backup of the verified SQLite snapshots and media folder
#   3. Restic retention pruning (7 daily, 4 weekly, 12 monthly)
#   4. Dead-man's switch heartbeat ping (e.g. Healthchecks.io)
#
# Required environment variables for Restic:
#   RESTIC_REPOSITORY   (e.g. s3:https://s3.us-west-004.backblazeb2.com/my-archive-backup)
#   RESTIC_PASSWORD     (strong encryption passphrase stored in your root cron / systemd env)
# Optional:
#   BACKUP_DIR          (defaults to ./data/backups)
#   MEDIA_DIR           (defaults to ./data/media)
#   HEALTHCHECKS_PING_URL (e.g. https://hc-ping.com/<uuid>)
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${PROJECT_ROOT}"

BACKUP_DIR="${BACKUP_DIR:-${PROJECT_ROOT}/data/backups}"
MEDIA_DIR="${MEDIA_DIR:-${PROJECT_ROOT}/data/media}"

echo "[1/4] Running maintenance and creating hot SQLite VACUUM INTO snapshot..."
npx tsx scripts/maintenance.ts

if [[ -z "${RESTIC_REPOSITORY:-}" || -z "${RESTIC_PASSWORD:-}" ]]; then
  echo "[WARN] RESTIC_REPOSITORY or RESTIC_PASSWORD is not set. Local snapshot succeeded in ${BACKUP_DIR}; skipping off-site Restic upload."
  exit 0
fi

if ! command -v restic >/dev/null 2>&1; then
  echo "[ERROR] restic binary not found on PATH." >&2
  exit 1
fi

echo "[2/4] Uploading encrypted snapshot & media to Restic repository (${RESTIC_REPOSITORY})..."
restic backup "${BACKUP_DIR}" "${MEDIA_DIR}" \
  --tag "my-archive-nightly" \
  --exclude "${BACKUP_DIR}/restore-drill"

echo "[3/4] Applying Restic retention policy (7 daily, 4 weekly, 12 monthly)..."
restic forget \
  --tag "my-archive-nightly" \
  --keep-daily 7 \
  --keep-weekly 4 \
  --keep-monthly 12 \
  --prune

if [[ -n "${HEALTHCHECKS_PING_URL:-}" ]]; then
  echo "[4/4] Sending heartbeat ping to ${HEALTHCHECKS_PING_URL}..."
  curl -fsS -m 10 --retry 3 "${HEALTHCHECKS_PING_URL}" >/dev/null
fi

echo "[OK] Nightly maintenance and off-site Restic backup complete."
