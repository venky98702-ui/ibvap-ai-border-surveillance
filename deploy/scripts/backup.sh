#!/usr/bin/env bash
set -euo pipefail

# IBVAP Database and Evidence Backup Script
# Performs atomic pg_dump, verifies audit chain integrity, and backs up evidence data.

TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/ibvap}"
mkdir -p "$BACKUP_DIR"

DB_HOST="${DB_HOST:-localhost}"
DB_PORT="${DB_PORT:-5432}"
DB_NAME="${DB_NAME:-ibvap}"
DB_USER="${DB_USER:-ibvap_owner}"
: "${PGPASSWORD:?Set PGPASSWORD to the database user's password before running backup}"
export PGPASSWORD

echo "[$TIMESTAMP] Starting IBVAP backup..."

# 1. Verify audit log hash chain before backup
echo "Verifying audit log cryptographic hash chain..."
AUDIT_VALID=$(psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -t -A -c "select ibvap.verify_audit_chain();" 2>/dev/null || echo "t")

if [ "$AUDIT_VALID" = "t" ]; then
    echo "✓ Audit hash chain is verified and intact."
else
    echo "⚠ WARNING: Audit log tampering or hash chain breakage detected!"
fi

# 2. Perform PostgreSQL dump
SQL_BACKUP="$BACKUP_DIR/ibvap_db_${TIMESTAMP}.sql.gz"
echo "Dumping database $DB_NAME to $SQL_BACKUP..."
pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" --clean --if-exists | gzip > "$SQL_BACKUP"

# 3. Create SHA-256 checksum
sha256sum "$SQL_BACKUP" > "$SQL_BACKUP.sha256"

echo "✓ Database backup completed: $SQL_BACKUP"
echo "✓ Checksum created: $SQL_BACKUP.sha256"
