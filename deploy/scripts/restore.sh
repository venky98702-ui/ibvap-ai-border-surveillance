#!/usr/bin/env bash
set -euo pipefail

# IBVAP Database Restore Script
if [ $# -lt 1 ]; then
    echo "Usage: $0 <path-to-backup.sql.gz>"
    exit 1
fi

BACKUP_FILE="$1"
if [ ! -f "$BACKUP_FILE" ]; then
    echo "Error: Backup file $BACKUP_FILE does not exist."
    exit 1
fi

# Verify checksum if present
if [ -f "$BACKUP_FILE.sha256" ]; then
    echo "Verifying SHA-256 checksum..."
    sha256sum -c "$BACKUP_FILE.sha256"
fi

DB_HOST="${DB_HOST:-localhost}"
DB_PORT="${DB_PORT:-5432}"
DB_NAME="${DB_NAME:-ibvap}"
DB_USER="${DB_USER:-ibvap_owner}"
: "${PGPASSWORD:?Set PGPASSWORD to the database user's password before running restore}"
export PGPASSWORD

echo "Restoring $BACKUP_FILE into $DB_NAME on $DB_HOST:$DB_PORT..."
gunzip -c "$BACKUP_FILE" | psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME"

echo "Verifying audit log integrity after restore..."
psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -c "select ibvap.verify_audit_chain();"

echo "✓ Restore completed successfully."
